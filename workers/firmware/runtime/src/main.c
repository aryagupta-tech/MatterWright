#include <stdio.h>

#include "bh1750.h"
#include "buzzer.h"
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

static uint8_t layer_holds[MW_MAX_LAYERS]; // keys that hold each layer down
static bool layer_on[MW_MAX_LAYERS];       // switched on by a toggle
static const mw_action_t *key_action[MW_MAX_KEYS]; // decided when the key went down

// What a key does now: the highest active layer that has something to say about it.
static const mw_action_t *resolve(const mw_key_t *key) {
    for (uint l = mw_config.layer_count; l-- > 1;)
        if ((layer_holds[l] || layer_on[l]) && key->press[l].type != MW_ACT_BELOW) return &key->press[l];
    return &key->press[0];
}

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

static void handle_key(const mw_event_t *ev) {
    uint n = ev->index - mw_config.button_count;
    const mw_key_t *key = &mw_config.keys[n];
    if (ev->type == MW_EV_RELEASE) {
        // Letting go ends what the press started, whichever layer is active by now.
        const mw_action_t *a = key_action[n];
        mw_log("ev=release ref=%s", key->ref);
        if (a && a->type == MW_ACT_LAYER_HOLD && layer_holds[a->code]) layer_holds[a->code]--;
        key_action[n] = NULL;
        mw_hid_release(ev->index);
        return;
    }
    const mw_action_t *a = key_action[n] = resolve(key);
    mw_log("ev=press ref=%s act=%s", key->ref, a->id);
    mw_leds_keypress();
#if MW_BUZZER_COUNT
    mw_buzzer_beep();
#endif
    if (a->type == MW_ACT_LAYER_HOLD) layer_holds[a->code]++;
    else if (a->type == MW_ACT_LAYER_TOGGLE) layer_on[a->code] = !layer_on[a->code];
    mw_hid_hold(ev->index, a);
    act(key->ref, a);
}

static void handle(const mw_event_t *ev) {
    mw_ui_touch();
    if (ev->type <= MW_EV_RELEASE && ev->index >= mw_config.button_count) {
        handle_key(ev);
        return;
    }
    if (ev->type == MW_EV_PRESS || ev->type == MW_EV_RELEASE) {
        const mw_button_t *b = &mw_config.buttons[ev->index];
        if (ev->type == MW_EV_RELEASE) {
            mw_log("ev=release ref=%s", b->ref);
            mw_hid_release(ev->index);
            return;
        }
        mw_log("ev=press ref=%s act=%s", b->ref, b->press.id);
        mw_leds_keypress();
#if MW_BUZZER_COUNT
        mw_buzzer_beep();
#endif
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
    if (mw_config.key_count) mw_log("ev=input type=matrix keys=%u drive=%u sense=%u layers=%u", mw_config.key_count, mw_config.drive_count, mw_config.sense_count, mw_config.layer_count);
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        const mw_encoder_t *e = &mw_config.encoders[i];
        mw_log("ev=input type=encoder ref=%s a=%u b=%u edges=%u", e->ref, e->gpio_a, e->gpio_b, e->edges_per_detent);
    }
    for (uint i = 0; i < mw_config.led_count; i++) mw_log("ev=output type=led ref=%s gpio=%u", mw_config.leds[i].ref, mw_config.leds[i].gpio);
#if MW_BUZZER_COUNT
    mw_log("ev=output type=buzzer ref=%s gpio=%u hz=%u", mw_config.buzzer.ref, mw_config.buzzer.gpio, mw_config.buzzer.tone_hz);
#endif
}

int main(void) {
    mw_log_init();
    log_setup();
    mw_input_init();
    mw_leds_init();
#if MW_BUZZER_COUNT
    mw_buzzer_init();
#endif
    if (mw_config.has_i2c) mw_i2c_init();
    mw_ui_init();
    mw_usb_init();
    watchdog_enable(WATCHDOG_MS, true);
    mw_log("ev=ready");
#if MW_BUZZER_COUNT
    mw_buzzer_beep();
#endif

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
#if MW_LIGHT_COUNT
            mw_light_task();
#endif
        }
        if (mw_config.has_display) {
            mw_ui_task();
            mw_display_task(gfx_frame, gfx_version);
        }
        mw_leds_task();
#if MW_BUZZER_COUNT
        mw_buzzer_task();
#endif
        mw_log_task();
        __wfi();
    }
}
