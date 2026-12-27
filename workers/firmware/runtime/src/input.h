#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef enum { MW_EV_PRESS, MW_EV_RELEASE, MW_EV_CW, MW_EV_CCW } mw_event_type_t;
typedef struct {
    uint8_t type;
    uint8_t index; // into mw_config.buttons, then mw_config.keys, or into mw_config.encoders
} mw_event_t;

void mw_input_init(void);
bool mw_input_next(mw_event_t *ev);
// Events that did not fit in the queue since the last call.
uint32_t mw_input_dropped(void);
