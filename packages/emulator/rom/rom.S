// Vector table and entry points of the replacement boot ROM. The addresses
// 0x10..0x19 are the interface the pico-sdk uses to find ROM functions.
.syntax unified
.cpu cortex-m0plus
.thumb

.section .vectors, "ax"
    .word 0x20041f00            // stack, below the copy of boot stage 2
    .word rom_reset + 1
    .word rom_trap + 1          // NMI
    .word rom_trap + 1          // hard fault
    .byte 'M', 'u', 1, 3        // magic, then ROM version 3 (what a B2 chip reports)
    .hword func_table
    .hword data_table
    .hword rom_lookup + 1
    .hword 0

.text
.thumb_func
.global rom_reset
rom_reset:
    bl rom_load_stage2          // returns its address, or 0 when the checksum is wrong
    cmp r0, #0
    beq rom_bootsel
    movs r1, #0
    mov lr, r1                  // tells stage 2 it was started by the ROM
    adds r0, #1
    bx r0

.thumb_func
rom_trap:
    bkpt #0xfa
    b rom_trap

// Where a chip without valid firmware, or one asked to update, waits for a UF2.
.thumb_func
.global rom_bootsel
rom_bootsel:
    bkpt #0xb0
    b rom_bootsel

.macro entry a, b, fn
    .byte \a, \b
    .hword \fn + 1
.endm

.section .rodata.tables, "a"
.balign 4
func_table:
    entry 'P', '3', rom_popcount32
    entry 'R', '3', rom_reverse32
    entry 'L', '3', rom_clz32
    entry 'T', '3', rom_ctz32
    entry 'M', 'S', rom_memset
    entry 'S', '4', rom_memset
    entry 'M', 'C', rom_memcpy
    entry 'C', '4', rom_memcpy
    entry 'I', 'F', rom_nothing     // flash setup: flash is always mapped here
    entry 'E', 'X', rom_nothing
    entry 'F', 'C', rom_nothing
    entry 'C', 'X', rom_nothing
    entry 'U', 'B', rom_bootsel
    .hword 0
data_table:
    .hword 0
