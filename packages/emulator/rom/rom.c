// Replacement for the RP2040 boot ROM, written from the interface documented in
// the RP2040 datasheet (section 2.8). It exists because the original contains
// floating point code licensed for use on RP2040 chips only, which rules out
// shipping it inside an emulator.
#include <stdint.h>

typedef uint32_t __attribute__((may_alias)) word_t;

void *rom_memcpy(uint8_t *d, const uint8_t *s, uint32_t n) {
    uint8_t *r = d;
    if (!(((uintptr_t)d | (uintptr_t)s) & 3))
        for (; n >= 4; n -= 4, d += 4, s += 4) *(word_t *)d = *(const word_t *)s;
    while (n--) *d++ = *s++;
    return r;
}

void *rom_memset(uint8_t *d, uint8_t c, uint32_t n) {
    uint8_t *r = d;
    for (; n && ((uintptr_t)d & 3); n--) *d++ = c;
    uint32_t w = c | (uint32_t)c << 8;
    w |= w << 16;
    for (; n >= 4; n -= 4, d += 4) *(word_t *)d = w;
    while (n--) *d++ = c;
    return r;
}

uint32_t rom_popcount32(uint32_t x) {
    x -= x >> 1 & 0x55555555u;
    x = (x & 0x33333333u) + (x >> 2 & 0x33333333u);
    x = (x + (x >> 4)) & 0x0f0f0f0fu;
    return x * 0x01010101u >> 24;
}

uint32_t rom_reverse32(uint32_t x) {
    x = (x >> 1 & 0x55555555u) | (x & 0x55555555u) << 1;
    x = (x >> 2 & 0x33333333u) | (x & 0x33333333u) << 2;
    x = (x >> 4 & 0x0f0f0f0fu) | (x & 0x0f0f0f0fu) << 4;
    x = (x >> 8 & 0x00ff00ffu) | (x & 0x00ff00ffu) << 8;
    return x >> 16 | x << 16;
}

uint32_t rom_clz32(uint32_t x) {
    if (!x) return 32;
    uint32_t n = 0;
    if (!(x >> 16)) n += 16, x <<= 16;
    if (!(x >> 24)) n += 8, x <<= 8;
    if (!(x >> 28)) n += 4, x <<= 4;
    if (!(x >> 30)) n += 2, x <<= 2;
    if (!(x >> 31)) n += 1;
    return n;
}

uint32_t rom_ctz32(uint32_t x) { return x ? 31 - rom_clz32(x & -x) : 32; }

uint32_t rom_nothing(void) { return 0; }

// Finds a function or data pointer by its two-letter code.
uint32_t rom_lookup(const uint16_t *table, uint32_t code) {
    for (; *table; table += 2)
        if (*table == code) return table[1];
    return 0;
}

// Copies the first 256 bytes of flash to RAM and checks their CRC-32, as the
// chip does before it runs them.
uint32_t rom_load_stage2(void) {
    uint8_t *ram = (uint8_t *)0x20041f00;
    rom_memcpy(ram, (const uint8_t *)0x10000000, 256);
    uint32_t crc = 0xffffffffu;
    for (int i = 0; i < 252; i++) {
        crc ^= (uint32_t)ram[i] << 24;
        for (int b = 0; b < 8; b++) crc = crc & 0x80000000u ? crc << 1 ^ 0x04c11db7u : crc << 1;
    }
    return crc == *(word_t *)(ram + 252) ? (uint32_t)ram : 0;
}
