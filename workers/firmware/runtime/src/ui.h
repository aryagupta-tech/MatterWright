#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "mw_config.h"

void mw_ui_init(void);
// Remembers the last action. `ref` is the control that caused it, `text` what it did.
void mw_ui_action(const char *ref, const mw_action_t *action, const char *text);
void mw_ui_next_page(void);
void mw_ui_touch(void);
// Redraws into gfx_frame when something it shows has changed.
void mw_ui_task(void);
