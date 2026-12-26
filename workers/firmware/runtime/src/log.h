#pragma once
#include <stdint.h>

// One line per event, "t=<ms> ev=<name> key=value ...". Lines go to a RAM ring
// buffer (readable by a debugger or emulator) and to the USB serial port when a
// program has it open. No GPIO is ever used for logging.
void mw_log_init(void);
void mw_log(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
// Copies pending text into the USB serial buffer without blocking.
void mw_log_task(void);
