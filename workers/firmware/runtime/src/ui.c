// The first page shows the climate on a device with a sensor, otherwise the last
// action. The pages after it list the controls. They exist only when some
// control is bound to "next page", because nothing else could reach them.
#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "bh1750.h"
#include "gfx.h"
#include "log.h"
#include "pico/time.h"
#include "sht4x.h"
#include "ssd1306.h"
#include "usb.h"

#define TOAST_MS 1500u
#define DIM_AFTER_MS 120000u // slows OLED wear, any control brightens it again
#define FRAME_MS 30u

typedef enum { PAGE_HOME, PAGE_CLIMATE, PAGE_CONTROLS, PAGE_LIGHT } page_kind_t;

static uint8_t page, page_count, rows_per_page;
static bool dirty = true, has_action;
static char action_ref[8];
static char action_text[32];
static gfx_icon_t action_icon;
static uint32_t action_ms, touched_ms;

static uint32_t now_ms(void) { return to_ms_since_boot(get_absolute_time()); }

static gfx_icon_t icon_of(const mw_action_t *a) {
    switch (a->type) {
    case MW_ACT_KEY: return ICON_KEY;
    case MW_ACT_LED_TOGGLE: return ICON_LIGHT;
    case MW_ACT_MEDIA:
        switch (a->code) {
        case 0xe9: return ICON_VOLUME_UP;
        case 0xea: return ICON_VOLUME_DOWN;
        case 0xe2: return ICON_MUTE;
        case 0xcd: return ICON_PLAY_PAUSE;
        case 0xb5: return ICON_NEXT;
        case 0xb6: return ICON_PREVIOUS;
        case 0xb7: return ICON_STOP;
        }
        return ICON_KEY;
    default: return ICON_READY;
    }
}

// Row `n` of the control list. Returns false past the end.
static bool control(uint8_t n, const char **ref, const char **how, const mw_action_t **action) {
    for (uint8_t i = 0; i < mw_config.encoder_count; i++) {
        const mw_encoder_t *e = &mw_config.encoders[i];
        if (e->cw.type != MW_ACT_NONE && n-- == 0) return *ref = e->ref, *how = " right", *action = &e->cw, true;
        if (e->ccw.type != MW_ACT_NONE && n-- == 0) return *ref = e->ref, *how = " left", *action = &e->ccw, true;
    }
    for (uint8_t i = 0; i < mw_config.button_count; i++) {
        const mw_button_t *b = &mw_config.buttons[i];
        if (b->press.type != MW_ACT_NONE && n-- == 0) return *ref = b->ref, *how = b->ref[0] == 'E' ? " press" : "", *action = &b->press, true;
    }
    return false;
}

static page_kind_t kind_of(uint8_t p) {
    return p ? PAGE_CONTROLS : mw_config.sensor_count ? PAGE_CLIMATE : MW_LIGHT_COUNT ? PAGE_LIGHT : PAGE_HOME;
}

void mw_ui_init(void) {
    const char *ref, *how;
    const mw_action_t *a;
    uint8_t count = 0;
    bool can_turn = false;
    for (; control(count, &ref, &how, &a); count++) can_turn |= a->type == MW_ACT_NEXT_PAGE;
    rows_per_page = mw_config.display.height > 32 ? 4 : 2;
    page_count = can_turn ? (uint8_t)(1 + (count + rows_per_page - 1) / rows_per_page) : 1;
}

void mw_ui_touch(void) { touched_ms = now_ms(); }

void mw_ui_action(const char *ref, const mw_action_t *a, const char *text) {
    snprintf(action_ref, sizeof action_ref, "%s", ref);
    snprintf(action_text, sizeof action_text, "%s", text);
    action_icon = icon_of(a);
    action_ms = now_ms();
    has_action = dirty = true;
}

void mw_ui_next_page(void) {
    page = (uint8_t)((page + 1) % page_count);
    if (kind_of(page) != PAGE_HOME) action_ms = now_ms() - TOAST_MS; // no old message on a new page
    dirty = true;
    mw_log("ev=page n=%u of=%u", page + 1u, page_count);
}

static const gfx_font_t *small_fitting(const char *s, int room) {
    if (gfx_text_width(&font_small_bold, s) <= room) return &font_small_bold;
    if (gfx_text_width(&font_small, s) <= room) return &font_small;
    return &font_tiny;
}

static const gfx_font_t *fitting(const char *s, int room, bool large) {
    if (large && gfx_text_width(&font_large, s) <= room) return &font_large;
    if (gfx_text_width(&font_medium, s) <= room) return &font_medium;
    return small_fitting(s, room);
}

static void draw_header(void) {
    const char *title = mw_config.display.title;
    bool icon = mw_usb_mounted();
    int room = icon ? 128 - 17 : 128;
    const gfx_font_t *f = small_fitting(title, room);
    if (gfx_text_width(f, title) > room) room = 128, icon = false; // a long title matters more
    gfx_text(f, 0, 8, room, title);
    if (icon) gfx_icon(ICON_USB, 114, 0);
    if (mw_config.display.height > 32) gfx_rect(0, 11, 128, 1, true);
}

static void draw_home(void) {
    const bool tall = mw_config.display.height > 32;
    const char *text = has_action ? action_text : "Ready";
    char sub[24];
    if (has_action) snprintf(sub, sizeof sub, "%s", action_ref);
    else if (mw_config.encoder_count && mw_config.button_count > mw_config.encoder_count)
        snprintf(sub, sizeof sub, "%u keys, %u knob%s", mw_config.button_count - mw_config.encoder_count, mw_config.encoder_count, mw_config.encoder_count > 1 ? "s" : "");
    else if (mw_config.button_count) snprintf(sub, sizeof sub, "%u key%s", mw_config.button_count, mw_config.button_count > 1 ? "s" : "");
    else sub[0] = 0;
    gfx_icon(has_action ? action_icon : ICON_READY, 4, tall ? 23 : 14);
    const gfx_font_t *f = fitting(text, 128 - 27, tall);
    if (tall) {
        gfx_text(f, 27, 34, 128, text);
        gfx_text(&font_small, 27, 47, 128, sub);
    } else {
        gfx_text(f, 27, 27, 128, text);
    }
}

static void draw_value(int x, int y, int max_x, const char *value, const char *unit) {
    x = gfx_text(&font_large, x, y, max_x, value);
    gfx_text(&font_medium, x + 1, y, max_x, unit);
}

#if MW_LIGHT_COUNT
static void lux_text(char *s, size_t room) {
    if (mw_light()->valid) snprintf(s, room, "%lu", (unsigned long)((mw_light()->lux_x10 + 5u) / 10u));
    else snprintf(s, room, "-");
}

static void draw_light(void) {
    const bool tall = mw_config.display.height > 32;
    if (!mw_light()->valid) {
        gfx_text(&font_medium, 0, tall ? 38 : 27, 128, now_ms() < 1000 ? "Measuring" : "No sensor data");
        return;
    }
    char lux[12];
    lux_text(lux, sizeof lux);
    if (tall) gfx_text(&font_small, 1, 23, 128, "Room light");
    draw_value(0, tall ? 43 : 28, 128, lux, " lux");
}
#endif

#if MW_LIGHT_COUNT
// Two sensors share the page: climate above, light below.
static bool draw_climate_and_light(const mw_climate_t *c) {
    if (!c->valid && !mw_light()->valid) return false;
    const bool tall = mw_config.display.height > 32;
    const int y = tall ? 30 : 21;
    char t[16] = "-", h[12] = "-", lux[12], line[24];
    if (c->valid) {
        int32_t t10 = (c->temp_c100 + (c->temp_c100 < 0 ? -5 : 5)) / 10, abs10 = t10 < 0 ? -t10 : t10;
        snprintf(t, sizeof t, "%s%ld.%ld", t10 < 0 ? "-" : "", (long)(abs10 / 10), (long)(abs10 % 10));
        snprintf(h, sizeof h, "%ld", (long)((c->rh_c100 + 50) / 100));
    }
    lux_text(lux, sizeof lux);
    snprintf(line, sizeof line, "%s lux", lux);
    gfx_text(&font_medium, gfx_text(&font_medium, 0, y, 76, t) + 1, y, 76, "\xb0" "C");
    gfx_text(&font_medium, gfx_text(&font_medium, 77, y, 128, h) + 1, y, 128, "%");
    gfx_text(tall ? &font_medium : &font_small, 0, tall ? 50 : 32, 128, line);
    return true;
}
#endif

static void draw_climate(void) {
    const bool tall = mw_config.display.height > 32;
    const mw_climate_t *c = mw_climate(0);
    for (uint8_t i = 1; !c->valid && i < mw_config.sensor_count; i++) c = mw_climate(i);
#if MW_LIGHT_COUNT
    if (draw_climate_and_light(c)) return;
#endif
    if (!c->valid) {
        gfx_text(&font_medium, 0, tall ? 38 : 27, 128, to_ms_since_boot(get_absolute_time()) < 1000 ? "Measuring" : "No sensor data");
        return;
    }
    char t[16], h[12];
    int32_t t10 = (c->temp_c100 + (c->temp_c100 < 0 ? -5 : 5)) / 10; // round half away from zero
    int32_t abs10 = t10 < 0 ? -t10 : t10;
    snprintf(t, sizeof t, "%s%ld.%ld", t10 < 0 ? "-" : "", (long)(abs10 / 10), (long)(abs10 % 10));
    snprintf(h, sizeof h, "%ld", (long)((c->rh_c100 + 50) / 100));
    if (tall) {
        gfx_text(&font_small, 1, 23, 70, "Temperature");
        gfx_text(&font_small, 78, 23, 128, "Humidity");
    }
    draw_value(0, tall ? 43 : 28, 76, t, "\xb0" "C");
    draw_value(77, tall ? 43 : 28, 128, h, "%");
}

static void draw_controls(uint8_t first) {
    const int top = mw_config.display.height > 32 ? 22 : 19, step = 11;
    for (uint8_t i = 0; i < rows_per_page; i++) {
        const char *ref, *how;
        const mw_action_t *a;
        if (!control((uint8_t)(first + i), &ref, &how, &a)) return;
        char left[16];
        snprintf(left, sizeof left, "%s%s", ref, how);
        int y = top + i * step;
        const gfx_font_t *lf = &font_small, *f;
        int x = gfx_text_width(lf, left) + 5;
        if (x + gfx_text_width(&font_small, a->text) > 128) lf = &font_tiny, x = gfx_text_width(lf, left) + 5;
        gfx_text(lf, 0, y, 128, left);
        f = small_fitting(a->text, 128 - x);
        int w = gfx_text_width(f, a->text);
        gfx_text(f, x + w <= 128 ? 128 - w : x, y, 128, a->text);
    }
}

static void draw_dots(void) {
    if (page_count < 2 || mw_config.display.height <= 32) return;
    int x = 64 - (page_count * 6 - 3) / 2;
    for (uint8_t i = 0; i < page_count; i++, x += 6) {
        if (i == page) gfx_rect(x, 60, 3, 3, true);
        else gfx_rect(x + 1, 61, 1, 1, true);
    }
}

static void draw_toast(void) {
    const int h = 14, y = mw_config.display.height - h;
    gfx_rect(0, y, 128, h, false);
    int x = gfx_text(&font_small, 3, y + 10, 128, action_ref) + 5;
    gfx_text(small_fitting(action_text, 126 - x), x, y + 10, 126, action_text);
    gfx_invert(0, y, 128, h);
}

void mw_ui_task(void) {
    static uint32_t drawn_ms, climate_count;
    static bool was_mounted, had_toast, was_valid;
    uint32_t now = now_ms();
    if (now - drawn_ms < FRAME_MS) return;
    mw_display_set_dimmed(now - touched_ms > DIM_AFTER_MS);

    page_kind_t kind = kind_of(page);
    bool toast = has_action && kind != PAGE_HOME && now - action_ms < TOAST_MS;
    uint32_t count = 0;
    bool valid = false;
    for (uint8_t i = 0; i < mw_config.sensor_count; i++) count += mw_climate(i)->count, valid |= mw_climate(i)->valid;
    if (mw_usb_mounted() != was_mounted || toast != had_toast || count != climate_count || valid != was_valid) dirty = true;
#if MW_LIGHT_COUNT
    static uint32_t light_count;
    static bool light_valid;
    if (mw_light()->count != light_count || mw_light()->valid != light_valid) dirty = true;
    light_count = mw_light()->count;
    light_valid = mw_light()->valid;
    if (kind == PAGE_LIGHT && !light_valid && now >= 1000 && drawn_ms < 1000) dirty = true;
#endif
    if (kind == PAGE_CLIMATE && !valid && now >= 1000 && drawn_ms < 1000) dirty = true;
    if (!dirty) return;
    dirty = false;
    was_mounted = mw_usb_mounted();
    had_toast = toast;
    climate_count = count;
    was_valid = valid;
    drawn_ms = now;

    gfx_clear();
    draw_header();
    if (kind == PAGE_HOME) draw_home();
    else if (kind == PAGE_CLIMATE) draw_climate();
#if MW_LIGHT_COUNT
    else if (kind == PAGE_LIGHT) draw_light();
#endif
    else draw_controls((uint8_t)((page - 1) * rows_per_page));
    draw_dots();
    if (toast) draw_toast();
    gfx_version++;
}
