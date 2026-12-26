#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef struct {
    bool valid;        // a checked measurement no older than a few periods
    int32_t temp_c100; // hundredths of a degree Celsius
    int32_t rh_c100;   // hundredths of a percent
    uint32_t count;    // changes with every accepted measurement
} mw_climate_t;

void mw_sensor_task(void);
const mw_climate_t *mw_climate(uint8_t index);
