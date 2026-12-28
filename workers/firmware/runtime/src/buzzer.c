// A piezo sounder on its own PWM slice (the generator rejects a slice shared with
// a light, because the frequency belongs to the slice). Between beeps the pin
// stays low, so there is no steady voltage across the element.
#include "buzzer.h"

#include "mw_config.h"

#if MW_BUZZER_COUNT
#include "hardware/clocks.h"
#include "hardware/gpio.h"
#include "hardware/pwm.h"
#include "log.h"
#include "pico/time.h"

static uint32_t period, started_ms;
static bool sounding;

void mw_buzzer_init(void) {
    const uint gpio = mw_config.buzzer.gpio;
    const uint32_t cycles = clock_get_hz(clk_sys) / mw_config.buzzer.tone_hz;
    const uint32_t div = cycles / 65536u + 1u;
    period = cycles / div;
    pwm_config c = pwm_get_default_config();
    pwm_config_set_wrap(&c, (uint16_t)(period - 1u));
    pwm_config_set_clkdiv_int_frac4(&c, div, 0);
    pwm_set_gpio_level(gpio, 0);
    pwm_init(pwm_gpio_to_slice_num(gpio), &c, true);
    gpio_set_function(gpio, GPIO_FUNC_PWM);
}

void mw_buzzer_beep(void) {
    started_ms = to_ms_since_boot(get_absolute_time());
    sounding = true;
    pwm_set_gpio_level(mw_config.buzzer.gpio, (uint16_t)(period / 2u));
    mw_log("ev=beep ref=%s", mw_config.buzzer.ref);
}

void mw_buzzer_task(void) {
    if (!sounding || to_ms_since_boot(get_absolute_time()) - started_ms < mw_config.buzzer.beep_ms) return;
    sounding = false;
    pwm_set_gpio_level(mw_config.buzzer.gpio, 0);
}
#endif
