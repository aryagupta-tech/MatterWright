#pragma once
#include <stdbool.h>
#include <stdint.h>

void mw_leds_init(void);
void mw_leds_task(void);
void mw_leds_keypress(void);
// Flips an LED and returns whether it is enabled now.
bool mw_leds_toggle(uint8_t index);
