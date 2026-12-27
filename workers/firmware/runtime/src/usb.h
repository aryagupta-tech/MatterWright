#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "mw_config.h"

void mw_usb_init(void);
void mw_usb_task(void);
bool mw_usb_mounted(void);

// `source` is the button or key index. The key stays down until the button is released.
void mw_hid_hold(uint8_t source, const mw_action_t *action);
void mw_hid_release(uint8_t source);
// Down and up again, for encoder detents.
void mw_hid_tap(const mw_action_t *action);
