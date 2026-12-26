#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Interrupt-driven I2C controller. Nothing here blocks: a device that is
// missing, silent or holding the bus costs a deadline, never the main loop.
typedef enum { MW_I2C_IDLE, MW_I2C_BUSY, MW_I2C_OK, MW_I2C_NACK, MW_I2C_TIMEOUT } mw_i2c_state_t;

typedef struct {
    uint8_t address;
    const uint8_t *tx; // must stay valid until the transfer ends
    uint16_t tx_len;
    uint8_t *rx;       // a transfer either writes or reads
    uint8_t rx_len;    // at most 16
    volatile uint8_t state;
} mw_i2c_xfer_t;

void mw_i2c_init(void);
// Returns false while another transfer is running.
bool mw_i2c_start(mw_i2c_xfer_t *x);
// Ends transfers that passed their deadline and frees the bus.
void mw_i2c_task(void);
