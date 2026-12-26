#pragma once
#include <stdbool.h>
#include <stdint.h>

#define GFX_W 128
#define GFX_H 64

typedef struct {
    uint16_t offset; // into the font's bitmap
    uint8_t advance, w, h;
    int8_t x, y;     // y: rows between the baseline and the glyph's top edge
} gfx_glyph_t;

typedef struct {
    const gfx_glyph_t *glyphs; // Latin-1: 0x20..0x7e then 0xa0..0xff
    const uint8_t *bitmap;     // rows, most significant bit first, padded to bytes
    uint8_t ascent;            // height of a capital letter
} gfx_font_t;

extern const gfx_font_t font_tiny, font_small, font_small_bold, font_medium, font_large;

typedef enum {
    ICON_NONE, ICON_VOLUME_UP, ICON_VOLUME_DOWN, ICON_MUTE, ICON_PLAY_PAUSE, ICON_NEXT, ICON_PREVIOUS, ICON_STOP,
    ICON_KEY, ICON_LIGHT, ICON_READY, ICON_USB, ICON_COUNT
} gfx_icon_t;
extern const uint16_t gfx_icons[ICON_COUNT][16]; // most significant bit is the left column

// SSD1306 layout: one byte is eight rows, least significant bit on top.
extern uint8_t gfx_frame[GFX_W * GFX_H / 8];
extern uint32_t gfx_version; // changes with every redraw

void gfx_clear(void);
void gfx_rect(int x, int y, int w, int h, bool on);
void gfx_invert(int x, int y, int w, int h);
void gfx_icon(gfx_icon_t icon, int x, int y);
int gfx_text_width(const gfx_font_t *f, const char *s);
// Text is set with the font's own spacing, widened where two letters would touch.
// Draws with the baseline at y, stops before max_x, and returns the next x.
int gfx_text(const gfx_font_t *f, int x, int y, int max_x, const char *s);
