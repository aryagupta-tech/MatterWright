#include <stdio.h>

#include "gfx.h"
#include "hardware/sync.h"
#include "hardware/watchdog.h"
#include "i2c_bus.h"
#include "input.h"
#include "leds.h"
#include "log.h"
#include "mw_config.h"
#include "pico/stdlib.h"
#include "sht4x.h"
#include "ssd1306.h"
#include "ui.h"
#include "usb.h"

#define WATCHDOG_MS 2000

static void act(const char *ref, const mw_action_t *a) {
    char text[32];
    switch (a->type) {
    case MW_ACT_NEXT_PAGE:
        mw_ui_next_page();
        return;
    case MW_ACT_LED_TOGGLE: {
        bool on = mw_leds_toggle((uint8_t)a->code);
        mw_log("ev=led ref=%s on=%d", mw_config.leds[a->code].ref, on);
        snprintf(text, sizeof text, "%s %s", a->text, on ? "on" : "off");
        mw_ui_action(ref, a, text);
        return;
    }
    default:
        mw_ui_action(ref, a, a->text);
    }
}

static void handle(const mw_event_t *ev) {
    mw_ui_touch();
    if (ev->type == MW_EV_PRESS || ev->type == MW_EV_RELEASE) {
        const mw_button_t *b = &mw_config.buttons[ev->index];
        if (ev->type == MW_EV_RELEASE) {
            mw_log("ev=release ref=%s", b->ref);
            mw_hid_release(ev->index);
            return;
        }
        mw_log("ev=press ref=%s act=%s", b->ref, b->press.id);
        mw_leds_keypress();
        mw_hid_hold(ev->index, &b->press);
        act(b->ref, &b->press);
        return;
    }
    const mw_encoder_t *e = &mw_config.encoders[ev->index];
    const mw_action_t *a = ev->type == MW_EV_CW ? &e->cw : &e->ccw;
    mw_log("ev=turn ref=%s dir=%s act=%s", e->ref, ev->type == MW_EV_CW ? "cw" : "ccw", a->id);
    mw_leds_keypress();
    mw_hid_tap(a);
    act(e->ref, a);
}

static void log_setup(void) {
    mw_log("ev=boot runtime=%s config=%s board=%s hid=%d reset=%s", MW_RUNTIME_VERSION, mw_config.config_id, mw_config.board,
           mw_config.hid, watchdog_enable_caused_reboot() ? "watchdog" : "power");
    for (uint i = 0; i < mw_config.button_count; i++) mw_log("ev=input type=button ref=%s gpio=%u", mw_config.buttons[i].ref, mw_config.buttons[i].gpio);
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        const mw_encoder_t *e = &mw_config.encoders[i];
        mw_log("ev=input type=encoder ref=%s a=%u b=%u edges=%u", e->ref, e->gpio_a, e->gpio_b, e->edges_per_detent);
    }
    for (uint i = 0; i < mw_config.led_count; i++) mw_log("ev=output type=led ref=%s gpio=%u", mw_config.leds[i].ref, mw_config.leds[i].gpio);
}

int main(void) {
    mw_log_init();
    log_setup();
    mw_input_init();
    mw_leds_init();
    if (mw_config.has_i2c) mw_i2c_init();
    mw_ui_init();
    mw_usb_init();
    watchdog_enable(WATCHDOG_MS, true);
    mw_log("ev=ready");

    // Every task returns quickly. The 1 ms input timer wakes the loop.
    while (true) {
        watchdog_update();
        mw_usb_task();
        mw_event_t ev;
        while (mw_input_next(&ev)) handle(&ev);
        uint32_t dropped = mw_input_dropped();
        if (dropped) mw_log("ev=dropped n=%lu", (unsigned long)dropped);
        if (mw_config.has_i2c) {
            mw_i2c_task();
            mw_sensor_task();
        }
        if (mw_config.has_display) {
            mw_ui_task();
            mw_display_task(gfx_frame, gfx_version);
        }
        mw_leds_task();
        mw_log_task();
        __wfi();
    }
}
