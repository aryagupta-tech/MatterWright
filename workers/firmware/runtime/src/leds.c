// Every LED has its own PWM output (the generator rejects two LEDs that would
// share one), dimmed on a square-law curve that looks even to the eye.
#include "leds.h"

#include "hardware/clocks.h"
#include "hardware/gpio.h"
#include "hardware/pwm.h"
#include "mw_config.h"
#include "pico/time.h"

#define WRAP 4095u
#define PWM_HZ 1000u
#define FRAME_MS 10u
#define BREATHE_MS 4000u
#define FADE_MS 350u

static bool enabled[MW_MAX_LEDS];
static uint32_t pressed_ms;
static bool ever_pressed;
static uint32_t frame_ms;

void mw_leds_init(void) {
    for (uint i = 0; i < mw_config.led_count; i++) {
        uint gpio = mw_config.leds[i].gpio;
        enabled[i] = mw_config.leds[i].mode != MW_LED_TOGGLE;
        pwm_config c = pwm_get_default_config();
        pwm_config_set_wrap(&c, WRAP);
        pwm_config_set_clkdiv_int_frac4(&c, clock_get_hz(clk_sys) / (PWM_HZ * (WRAP + 1u)), 0);
        pwm_set_gpio_level(gpio, 0);
        pwm_init(pwm_gpio_to_slice_num(gpio), &c, true);
        gpio_set_function(gpio, GPIO_FUNC_PWM);
    }
}

bool mw_leds_toggle(uint8_t index) { return enabled[index] = !enabled[index]; }

void mw_leds_keypress(void) {
    pressed_ms = to_ms_since_boot(get_absolute_time());
    ever_pressed = true;
}

static uint32_t brightness(uint8_t mode, uint32_t now) { // 0..WRAP before the curve
    switch (mode) {
    case MW_LED_BREATHE: {
        uint32_t t = now % BREATHE_MS;
        uint32_t up = t < BREATHE_MS / 2 ? t : BREATHE_MS - t;
        return 400u + (WRAP - 400u) * up / (BREATHE_MS / 2);
    }
    case MW_LED_KEYPRESS: {
        uint32_t age = now - pressed_ms;
        return ever_pressed && age < FADE_MS ? WRAP - WRAP * age / FADE_MS : 0;
    }
    default:
        return WRAP;
    }
}

void mw_leds_task(void) {
    uint32_t now = to_ms_since_boot(get_absolute_time());
    if (!mw_config.led_count || now - frame_ms < FRAME_MS) return;
    frame_ms = now;
    for (uint i = 0; i < mw_config.led_count; i++) {
        uint32_t v = enabled[i] ? brightness(mw_config.leds[i].mode, now) : 0;
        // WRAP + 1 keeps the output high for the whole period
        pwm_set_gpio_level(mw_config.leds[i].gpio, (uint16_t)((v * v + WRAP - 1u) / WRAP + (v == WRAP)));
    }
}
