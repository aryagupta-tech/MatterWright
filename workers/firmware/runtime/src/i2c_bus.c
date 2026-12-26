#include "i2c_bus.h"

#include "hardware/gpio.h"
#include "hardware/i2c.h"
#include "hardware/irq.h"
#include "hardware/sync.h"
#include "log.h"
#include "mw_config.h"
#include "pico/time.h"

static i2c_inst_t *bus;
static mw_i2c_xfer_t *volatile current;
static volatile uint16_t queued;
static volatile bool nacked;
static absolute_time_t deadline;

static void fill(void) {
    i2c_hw_t *hw = i2c_get_hw(bus);
    mw_i2c_xfer_t *x = current;
    uint16_t len = x->rx ? x->rx_len : x->tx_len;
    while (queued < len && (hw->status & I2C_IC_STATUS_TFNF_BITS)) {
        uint32_t cmd = x->rx ? I2C_IC_DATA_CMD_CMD_BITS : x->tx[queued];
        queued++;
        if (queued == len) cmd |= I2C_IC_DATA_CMD_STOP_BITS;
        hw->data_cmd = cmd;
    }
    if (queued == len) hw->intr_mask = I2C_IC_INTR_MASK_M_STOP_DET_BITS | I2C_IC_INTR_MASK_M_TX_ABRT_BITS;
}

static void on_irq(void) {
    i2c_hw_t *hw = i2c_get_hw(bus);
    uint32_t why = hw->intr_stat;
    mw_i2c_xfer_t *x = current;
    if (!x) {
        hw->intr_mask = 0;
        return;
    }
    if (why & I2C_IC_INTR_STAT_R_TX_ABRT_BITS) {
        // The controller flushed its queue and sends STOP by itself.
        nacked = true;
        hw->intr_mask = I2C_IC_INTR_MASK_M_STOP_DET_BITS;
        (void)hw->clr_tx_abrt;
    } else if (why & I2C_IC_INTR_STAT_R_TX_EMPTY_BITS) {
        fill();
    }
    if (why & I2C_IC_INTR_STAT_R_STOP_DET_BITS) {
        (void)hw->clr_stop_det;
        hw->intr_mask = 0;
        uint8_t got = 0;
        if (x->rx && !nacked)
            while (got < x->rx_len && hw->rxflr) x->rx[got++] = (uint8_t)hw->data_cmd;
        current = NULL;
        x->state = nacked || (x->rx && got < x->rx_len) ? MW_I2C_NACK : MW_I2C_OK;
    }
}

// A device reset in the middle of a read can hold SDA low. Nine clocks and a
// STOP release it. Lines are only ever pulled low, never driven high.
static void free_bus(void) {
    const uint sda = mw_config.i2c_sda, scl = mw_config.i2c_scl;
    gpio_init(sda);
    gpio_init(scl);
    gpio_pull_up(sda);
    gpio_pull_up(scl);
    busy_wait_us(5);
    for (int i = 0; i < 9 && !gpio_get(sda); i++) {
        gpio_set_dir(scl, GPIO_OUT);
        busy_wait_us(5);
        gpio_set_dir(scl, GPIO_IN);
        busy_wait_us(5);
    }
    gpio_set_dir(sda, GPIO_OUT);
    busy_wait_us(5);
    gpio_set_dir(sda, GPIO_IN);
    busy_wait_us(5);
}

static void bring_up(void) {
    free_bus();
    i2c_init(bus, mw_config.i2c_hz);
    i2c_get_hw(bus)->intr_mask = 0;
    gpio_set_function(mw_config.i2c_sda, GPIO_FUNC_I2C);
    gpio_set_function(mw_config.i2c_scl, GPIO_FUNC_I2C);
    irq_set_enabled(I2C0_IRQ + mw_config.i2c_instance, true);
}

void mw_i2c_init(void) {
    bus = i2c_get_instance(mw_config.i2c_instance);
    irq_set_exclusive_handler(I2C0_IRQ + mw_config.i2c_instance, on_irq);
    bring_up();
}

bool mw_i2c_start(mw_i2c_xfer_t *x) {
    if (current) return false;
    i2c_hw_t *hw = i2c_get_hw(bus);
    uint32_t bytes = 2u + (x->rx ? x->rx_len : x->tx_len);
    // Four times the time on the wire, plus room for clock stretching.
    deadline = make_timeout_time_us(5000u + bytes * 9u * 4u * (1000000u / (mw_config.i2c_hz / 1000u)) / 1000u);
    nacked = false;
    queued = 0;
    x->state = MW_I2C_BUSY;
    current = x;
    hw->enable = 0;
    hw->tar = x->address;
    hw->tx_tl = 4;
    hw->enable = 1;
    (void)hw->clr_intr;
    uint32_t irq = save_and_disable_interrupts();
    hw->intr_mask = I2C_IC_INTR_MASK_M_STOP_DET_BITS | I2C_IC_INTR_MASK_M_TX_ABRT_BITS | I2C_IC_INTR_MASK_M_TX_EMPTY_BITS;
    fill();
    restore_interrupts(irq);
    return true;
}

void mw_i2c_task(void) {
    mw_i2c_xfer_t *x = current;
    if (!x || !time_reached(deadline)) return;
    irq_set_enabled(I2C0_IRQ + mw_config.i2c_instance, false);
    if (current) {
        current = NULL;
        x->state = MW_I2C_TIMEOUT;
        mw_log("ev=i2c_timeout addr=0x%02x", x->address);
        i2c_deinit(bus);
        bring_up();
    }
    irq_set_enabled(I2C0_IRQ + mw_config.i2c_instance, true);
}
