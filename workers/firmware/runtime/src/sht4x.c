// Sensirion SHT4x: command 0xFD (high precision), wait, read two 16-bit words,
// each followed by a CRC-8 (polynomial 0x31, start value 0xFF).
#include "sht4x.h"

#include "i2c_bus.h"
#include "log.h"
#include "mw_config.h"
#include "pico/time.h"

#define MEASURE_MS 10 // datasheet maximum for high precision is 8.3 ms
#define START_MS 20
#define STALE_AFTER 3 // failed periods before the old value is withdrawn

typedef enum { UNKNOWN, OK, MISSING, BAD_CRC } health_t;

static struct {
    enum { REST, ASKING, MEASURING, READING } step;
    mw_i2c_xfer_t xfer;
    uint8_t frame[6];
    uint32_t next_ms;
    uint8_t failures;
    uint8_t health;
    mw_climate_t value;
} s[MW_MAX_SENSORS];

const mw_climate_t *mw_climate(uint8_t index) { return &s[index].value; }

static uint8_t crc8(const uint8_t *p) {
    uint8_t crc = 0xff;
    for (int i = 0; i < 2; i++) {
        crc ^= p[i];
        for (int b = 0; b < 8; b++) crc = (uint8_t)(crc & 0x80 ? (crc << 1) ^ 0x31 : crc << 1);
    }
    return crc;
}

static void done(uint8_t i, health_t health) {
    const mw_sensor_t *cfg = &mw_config.sensors[i];
    static const char *const name[] = {"unknown", "ok", "missing", "bad_crc"};
    s[i].step = REST;
    s[i].next_ms += cfg->period_ms;
    uint32_t now = to_ms_since_boot(get_absolute_time());
    if ((int32_t)(now - s[i].next_ms) > 0) s[i].next_ms = now + cfg->period_ms;
    if (health == OK) {
        s[i].failures = 0;
        mw_log("ev=climate ref=%s t_c100=%ld rh_c100=%ld", cfg->ref, (long)s[i].value.temp_c100, (long)s[i].value.rh_c100);
    } else if (++s[i].failures >= STALE_AFTER) {
        s[i].failures = STALE_AFTER;
        s[i].value.valid = false;
    }
    if (health != s[i].health || health == BAD_CRC) mw_log("ev=sensor ref=%s addr=0x%02x state=%s", cfg->ref, cfg->address, name[health]);
    s[i].health = (uint8_t)health;
}

void mw_sensor_task(void) {
    static const uint8_t measure = 0xfd;
    uint32_t now = to_ms_since_boot(get_absolute_time());
    for (uint8_t i = 0; i < mw_config.sensor_count; i++) {
        uint8_t st = s[i].xfer.state;
        switch (s[i].step) {
        case REST:
            if (!s[i].next_ms) s[i].next_ms = START_MS;
            if ((int32_t)(now - s[i].next_ms) < 0) break;
            s[i].xfer = (mw_i2c_xfer_t){.address = mw_config.sensors[i].address, .tx = &measure, .tx_len = 1};
            if (mw_i2c_start(&s[i].xfer)) s[i].step = ASKING;
            break;
        case ASKING:
            if (st == MW_I2C_BUSY) break;
            if (st != MW_I2C_OK) {
                done(i, MISSING);
                break;
            }
            s[i].next_ms = now; // the period runs from the measurement
            s[i].step = MEASURING;
            break;
        case MEASURING:
            if (now - s[i].next_ms <= MEASURE_MS) break;
            s[i].xfer = (mw_i2c_xfer_t){.address = mw_config.sensors[i].address, .rx = s[i].frame, .rx_len = 6};
            if (mw_i2c_start(&s[i].xfer)) s[i].step = READING;
            break;
        case READING: {
            if (st == MW_I2C_BUSY) break;
            if (st != MW_I2C_OK) {
                done(i, MISSING);
                break;
            }
            const uint8_t *f = s[i].frame;
            if (crc8(f) != f[2] || crc8(f + 3) != f[5]) {
                done(i, BAD_CRC);
                break;
            }
            int32_t t = f[0] << 8 | f[1], rh = f[3] << 8 | f[4];
            // Datasheet: T = -45 + 175 * raw / 65535, RH = -6 + 125 * raw / 65535, cropped to 0..100
            s[i].value.temp_c100 = -4500 + (17500 * t + 32767) / 65535;
            rh = -600 + (12500 * rh + 32767) / 65535;
            s[i].value.rh_c100 = rh < 0 ? 0 : rh > 10000 ? 10000 : rh;
            s[i].value.valid = true;
            s[i].value.count++;
            done(i, OK);
            break;
        }
        }
    }
}
