// ROHM BH1750FVI: command 0x20 (one measurement at 1 lux resolution), wait, read
// one 16-bit word. The sensor sleeps in between, and a sensor that was unplugged
// works again at the next period, because every period starts with the command.
// The protocol has no checksum.
#include "bh1750.h"

#include "mw_config.h"

#if MW_LIGHT_COUNT
#include "i2c_bus.h"
#include "log.h"
#include "pico/time.h"

#define MEASURE_MS 185 // datasheet maximum for this mode is 180 ms
#define START_MS 25
#define STALE_AFTER 3 // failed periods before the old value is withdrawn

typedef enum { UNKNOWN, OK, MISSING } health_t;

static enum { REST, ASKING, MEASURING, READING } step;
static mw_i2c_xfer_t xfer;
static uint8_t frame[2];
static uint32_t next_ms, asked_ms;
static uint8_t failures, last_health;
static mw_light_t value;

const mw_light_t *mw_light(void) { return &value; }

static void done(uint32_t now, health_t health) {
    static const char *const name[] = {"unknown", "ok", "missing"};
    step = REST;
    next_ms += mw_config.light.period_ms;
    if ((int32_t)(now - next_ms) > 0) next_ms = now + mw_config.light.period_ms;
    if (health == OK) {
        failures = 0;
        mw_log("ev=light ref=%s lux_x10=%lu", mw_config.light.ref, (unsigned long)value.lux_x10);
    } else if (++failures >= STALE_AFTER) {
        failures = STALE_AFTER;
        value.valid = false;
    }
    if (health != last_health) mw_log("ev=sensor ref=%s addr=0x%02x state=%s", mw_config.light.ref, mw_config.light.address, name[health]);
    last_health = (uint8_t)health;
}

void mw_light_task(void) {
    static const uint8_t measure = 0x20;
    uint32_t now = to_ms_since_boot(get_absolute_time());
    switch (step) {
    case REST:
        if (!next_ms) next_ms = START_MS;
        if ((int32_t)(now - next_ms) < 0) break;
        xfer = (mw_i2c_xfer_t){.address = mw_config.light.address, .tx = &measure, .tx_len = 1};
        if (mw_i2c_start(&xfer)) step = ASKING;
        break;
    case ASKING:
        if (xfer.state == MW_I2C_BUSY) break;
        if (xfer.state != MW_I2C_OK) {
            done(now, MISSING);
            break;
        }
        asked_ms = now;
        step = MEASURING;
        break;
    case MEASURING:
        if (now - asked_ms <= MEASURE_MS) break;
        xfer = (mw_i2c_xfer_t){.address = mw_config.light.address, .rx = frame, .rx_len = 2};
        if (mw_i2c_start(&xfer)) step = READING;
        break;
    case READING: {
        if (xfer.state == MW_I2C_BUSY) break;
        if (xfer.state != MW_I2C_OK) {
            done(now, MISSING);
            break;
        }
        uint32_t raw = (uint32_t)frame[0] << 8 | frame[1];
        value.lux_x10 = (raw * 25u + 1u) / 3u; // datasheet: lux = raw / 1.2
        value.valid = true;
        value.count++;
        done(now, OK);
        break;
    }
    }
}
#endif
