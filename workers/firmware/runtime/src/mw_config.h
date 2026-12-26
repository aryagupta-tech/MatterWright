// Types of the generated configuration. The runtime is the same for every
// device; config.c (generated from the Hardware IR) is the only thing that differs.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define MW_RUNTIME_VERSION "1"

#define MW_MAX_BUTTONS 14 // 12 keys plus the push switches of 2 knobs
#define MW_MAX_ENCODERS 2
#define MW_MAX_LEDS 6
#define MW_MAX_SENSORS 2

typedef enum { MW_ACT_NONE = 0, MW_ACT_KEY, MW_ACT_MEDIA, MW_ACT_LED_TOGGLE, MW_ACT_NEXT_PAGE } mw_action_type_t;

typedef struct {
    uint8_t type;      // mw_action_type_t
    uint8_t mods;      // HID modifier bits, for MW_ACT_KEY
    uint16_t code;     // HID keyboard usage, HID consumer usage, or index into leds[]
    const char *text;  // shown on the display, e.g. "Ctrl+Z"
    const char *id;    // written to the log, e.g. "key:ctrl+z"
} mw_action_t;

typedef struct {
    char ref[8];
    uint8_t gpio;      // switch to ground, uses the internal pull-up
    mw_action_t press;
} mw_button_t;

typedef struct {
    char ref[8];
    uint8_t gpio_a, gpio_b;
    uint8_t edges_per_detent; // quadrature transitions between two detents: 4 * pulses / detents
    mw_action_t cw, ccw;
} mw_encoder_t;

typedef enum { MW_LED_ON = 0, MW_LED_BREATHE, MW_LED_KEYPRESS, MW_LED_TOGGLE } mw_led_mode_t;

typedef struct {
    char ref[8];
    uint8_t gpio;      // drives resistor and LED to ground: high is lit
    uint8_t mode;
} mw_led_t;

typedef struct {
    char ref[8];
    uint8_t address;
    uint32_t period_ms;
} mw_sensor_t;

typedef struct {
    const char *config_id;       // first 12 hex digits of the configuration's SHA-256
    const char *board;
    bool hid;
    const uint16_t *product;     // UTF-16 code units for the USB product string
    uint8_t product_len;
    uint8_t debounce_ms;

    uint8_t button_count, encoder_count, led_count, sensor_count;
    mw_button_t buttons[MW_MAX_BUTTONS];
    mw_encoder_t encoders[MW_MAX_ENCODERS];
    mw_led_t leds[MW_MAX_LEDS];
    mw_sensor_t sensors[MW_MAX_SENSORS];

    bool has_i2c;
    uint8_t i2c_instance, i2c_sda, i2c_scl;
    uint32_t i2c_hz;

    bool has_display;
    struct {
        char ref[8];
        uint8_t address, width, height;
        const char *title;       // Latin-1
    } display;
} mw_config_t;

extern const mw_config_t mw_config;
