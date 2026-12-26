#include "log.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "pico/time.h"
#include "tusb.h"

#define RING 4096u // power of two

// Found by its magic value. `head` counts every byte ever written.
static struct {
    char magic[8];
    uint32_t size;
    volatile uint32_t head;
    char data[RING];
} mw_trace __attribute__((aligned(16)));

static uint32_t sent;

void mw_log_init(void) {
    mw_trace.size = RING;
    mw_trace.head = 0;
    // Written last and piecewise so the marker exists only once in RAM.
    static const char magic[] = "MWTRACE1";
    for (int i = 7; i >= 0; i--) mw_trace.magic[i] = magic[i];
}

void mw_log(const char *fmt, ...) {
    char line[160];
    int n = snprintf(line, sizeof line, "t=%lu ", (unsigned long)to_ms_since_boot(get_absolute_time()));
    va_list ap;
    va_start(ap, fmt);
    int m = vsnprintf(line + n, sizeof line - (size_t)n - 1, fmt, ap);
    va_end(ap);
    if (m < 0) return;
    n += m;
    if (n > (int)sizeof line - 2) n = (int)sizeof line - 2;
    line[n++] = '\n';
    uint32_t h = mw_trace.head;
    for (int i = 0; i < n; i++) mw_trace.data[(h + (uint32_t)i) & (RING - 1)] = line[i];
    __compiler_memory_barrier();
    mw_trace.head = h + (uint32_t)n;
}

void mw_log_task(void) {
    uint32_t head = mw_trace.head;
    if (head == sent || !tud_cdc_connected()) return;
    if (head - sent > RING) sent = head - RING; // the oldest text is gone
    while (sent != head) {
        uint32_t at = sent & (RING - 1);
        uint32_t run = head - sent;
        if (run > RING - at) run = RING - at;
        uint32_t room = tud_cdc_write_available();
        if (run > room) run = room;
        if (!run) break;
        sent += tud_cdc_write(&mw_trace.data[at], run);
    }
    tud_cdc_write_flush();
}
