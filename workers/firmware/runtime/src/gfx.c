#include "gfx.h"

#include <string.h>

uint8_t gfx_frame[GFX_W * GFX_H / 8];
uint32_t gfx_version;

void gfx_clear(void) { memset(gfx_frame, 0, sizeof gfx_frame); }

static void pixel(int x, int y, bool on) {
    if (x < 0 || y < 0 || x >= GFX_W || y >= GFX_H) return;
    uint8_t *b = &gfx_frame[(y >> 3) * GFX_W + x], m = (uint8_t)(1u << (y & 7));
    *b = on ? *b | m : *b & (uint8_t)~m;
}

void gfx_rect(int x, int y, int w, int h, bool on) {
    for (int j = 0; j < h; j++)
        for (int i = 0; i < w; i++) pixel(x + i, y + j, on);
}

void gfx_invert(int x, int y, int w, int h) {
    for (int j = y < 0 ? 0 : y; j < y + h && j < GFX_H; j++)
        for (int i = x < 0 ? 0 : x; i < x + w && i < GFX_W; i++) gfx_frame[(j >> 3) * GFX_W + i] ^= (uint8_t)(1u << (j & 7));
}

void gfx_icon(gfx_icon_t icon, int x, int y) {
    for (int j = 0; j < 16; j++)
        for (int i = 0; i < 16; i++)
            if (gfx_icons[icon][j] >> (15 - i) & 1) pixel(x + i, y + j, true);
}

static const gfx_glyph_t *glyph(const gfx_font_t *f, char ch) {
    uint8_t c = (uint8_t)ch;
    if (c >= 0x20 && c <= 0x7e) return &f->glyphs[c - 0x20];
    if (c >= 0xa0) return &f->glyphs[c - 0xa0 + 95];
    return &f->glyphs['?' - 0x20];
}

// Extra space before `g` so that at least one dark column separates it from the letter before.
static int gap(const gfx_glyph_t *before, const gfx_glyph_t *g) {
    if (!before) return 0;
    int dark = before->advance - (before->x + before->w) + g->x;
    return dark < 1 ? 1 - dark : 0;
}

int gfx_text_width(const gfx_font_t *f, const char *s) {
    int w = 0;
    for (const gfx_glyph_t *before = NULL; *s; s++) {
        const gfx_glyph_t *g = glyph(f, *s);
        w += gap(before, g) + g->advance;
        before = g;
    }
    return w;
}

int gfx_text(const gfx_font_t *f, int x, int y, int max_x, const char *s) {
    for (const gfx_glyph_t *before = NULL; *s; s++) {
        const gfx_glyph_t *g = glyph(f, *s);
        x += gap(before, g);
        if (x + g->x + g->w > max_x) break; // whole letters only
        const uint8_t *row = f->bitmap + g->offset;
        for (int j = 0; j < g->h; j++, row += (g->w + 7) >> 3)
            for (int i = 0; i < g->w; i++)
                if (row[i >> 3] >> (7 - (i & 7)) & 1) pixel(x + g->x + i, y - g->y + j, true);
        x += g->advance;
        before = g;
    }
    return x;
}
