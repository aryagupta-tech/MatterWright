#pragma once
#include <stdbool.h>
#include <stdint.h>

// Sends whatever changed in the frame buffer, a page at a time, in the
// background. A display that is missing or unplugged is retried. `version` must
// change whenever the frame does.
void mw_display_task(const uint8_t *frame, uint32_t version);
bool mw_display_ready(void);
void mw_display_set_dimmed(bool dimmed);
