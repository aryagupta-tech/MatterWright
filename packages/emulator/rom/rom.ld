MEMORY { ROM (rx) : ORIGIN = 0, LENGTH = 16K }
SECTIONS {
  .text 0 : { *(.vectors) *(.text*) *(.rodata*) } > ROM
  /DISCARD/ : { *(.ARM.*) *(.comment) *(.data*) *(.bss*) }
}
