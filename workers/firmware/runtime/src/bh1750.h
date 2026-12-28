#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef struct {
    bool valid;       // a measurement no older than a few periods
    uint32_t lux_x10; // tenths of a lux
    uint32_t count;   // changes with every accepted measurement
} mw_light_t;

void mw_light_task(void);
const mw_light_t *mw_light(void);
