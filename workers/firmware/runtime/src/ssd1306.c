#include "ssd1306.h"

#include <string.h>

#include "i2c_bus.h"
#include "log.h"
#include "mw_config.h"
#include "pico/time.h"

#define POWER_UP_MS 60 // the module's own reset circuit needs a moment after power on
#define RETRY_MS 2000
#define PING_MS 1000
#define CTRL_COMMANDS 0x00
#define CTRL_DATA 0x40
#define CONTRAST 0xcf
#define CONTRAST_DIM 0x10

static enum { WAIT, INIT, READY, WINDOW, DATA, SETTING } step = WAIT;
static mw_i2c_xfer_t xfer;
static uint8_t out[1 + 128];
static uint8_t shadow[128 * 8]; // what the panel shows
static bool shadow_valid;
static bool known, present;     // last state that was logged
static uint32_t next_ms;
static uint8_t page, first, last;
static bool want_dim, is_dim;

bool mw_display_ready(void) { return present; }
void mw_display_set_dimmed(bool dimmed) { want_dim = dimmed; }

static uint32_t now_ms(void) { return to_ms_since_boot(get_absolute_time()); }

static bool send(uint8_t len) {
    xfer = (mw_i2c_xfer_t){.address = mw_config.display.address, .tx = out, .tx_len = len};
    return mw_i2c_start(&xfer);
}

static void report(bool ok) {
    if (known && ok == present) return;
    known = true;
    present = ok;
    mw_log("ev=display ref=%s addr=0x%02x state=%s", mw_config.display.ref, mw_config.display.address, ok ? "ready" : "missing");
}

static bool start_init(void) {
    const bool tall = mw_config.display.height > 32;
    const uint8_t cmds[] = {
        CTRL_COMMANDS,
        0xae,                                 // off while it is set up
        0xd5, 0x80,                           // clock: default ratio
        0xa8, (uint8_t)(mw_config.display.height - 1),
        0xd3, 0x00, 0x40,                     // no vertical offset
        0x8d, 0x14,                           // charge pump on: the module has no other panel supply
        0x20, 0x00,                           // horizontal addressing
        0xa1, 0xc8,                           // connector edge at the top
        0xda, tall ? 0x12 : 0x02,             // how the rows are wired
        0x81, CONTRAST, 0xd9, 0xf1, 0xdb, 0x40,
        0xa4, 0xa6, 0x2e,
    };
    memcpy(out, cmds, sizeof cmds);
    return send(sizeof cmds);
}

// Next page that differs from the panel, with the columns that changed.
static bool find_change(const uint8_t *frame) {
    const uint8_t pages = mw_config.display.height / 8;
    for (uint8_t n = 0; n < pages; n++) {
        uint8_t p = (uint8_t)((page + n) % pages);
        const uint8_t *a = frame + p * 128, *b = shadow + p * 128;
        int lo = 0, hi = 127;
        if (shadow_valid) {
            while (lo < 128 && a[lo] == b[lo]) lo++;
            if (lo == 128) continue;
            while (a[hi] == b[hi]) hi--;
        }
        page = p;
        first = (uint8_t)lo;
        last = (uint8_t)hi;
        return true;
    }
    return false;
}

void mw_display_task(const uint8_t *frame, uint32_t version) {
    static bool lit;
    static uint32_t synced; // the panel shows this version
    static uint8_t full_pages;
    if (xfer.state == MW_I2C_BUSY) return;
    if (xfer.state == MW_I2C_NACK || xfer.state == MW_I2C_TIMEOUT) {
        xfer.state = MW_I2C_IDLE;
        report(false);
        shadow_valid = lit = false;
        next_ms = now_ms() + RETRY_MS;
        step = WAIT;
        return;
    }
    switch (step) {
    case WAIT:
        if ((int32_t)(now_ms() - (next_ms ? next_ms : POWER_UP_MS)) < 0) return;
        if (start_init()) step = INIT;
        return;
    case INIT:
        page = 0;
        full_pages = 0;
        is_dim = false;
        step = READY;
        return;
    case READY: {
        if (shadow_valid && !lit) { // light the panel only once it holds a real picture
            out[0] = CTRL_COMMANDS;
            out[1] = 0xaf;
            if (send(2)) lit = true, step = SETTING;
            return;
        }
        if (lit && want_dim != is_dim) {
            out[0] = CTRL_COMMANDS;
            out[1] = 0x81;
            out[2] = want_dim ? CONTRAST_DIM : CONTRAST;
            if (send(3)) is_dim = want_dim, step = SETTING;
            return;
        }
        if (shadow_valid && synced == version) {
            // Ask now and then whether the display is still there: "display on" is harmless.
            if (now_ms() - next_ms < PING_MS) return;
            next_ms = now_ms();
            out[0] = CTRL_COMMANDS;
            out[1] = 0xaf;
            if (send(2)) step = SETTING;
            return;
        }
        if (!find_change(frame)) {
            synced = version;
            return;
        }
        const uint8_t window[] = {CTRL_COMMANDS, 0x21, first, last, 0x22, page, page};
        memcpy(out, window, sizeof window);
        if (send(sizeof window)) step = WINDOW;
        return;
    }
    case WINDOW: {
        uint8_t n = (uint8_t)(last - first + 1);
        out[0] = CTRL_DATA;
        memcpy(out + 1, frame + page * 128 + first, n);
        if (!send((uint8_t)(n + 1))) return;
        // Record exactly what was sent: the frame may change again meanwhile.
        memcpy(shadow + page * 128 + first, out + 1, n);
        step = DATA;
        return;
    }
    case DATA:
        page = (uint8_t)((page + 1) % (mw_config.display.height / 8));
        if (!shadow_valid && ++full_pages == mw_config.display.height / 8) shadow_valid = true;
        step = READY;
        return;
    case SETTING:
        report(true);
        step = READY;
        return;
    }
}
