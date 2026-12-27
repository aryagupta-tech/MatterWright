// Buttons are sampled every millisecond and accepted once the level has been
// stable for debounce_ms. Encoders are counted on every edge, so a fast spin is
// not missed, and turned into detents once the contacts are quiet.
//
// A key matrix is scanned in the same tick. One line on the cathode side is
// pulled low at a time, and the lines on the anode side are read through their
// pull-ups. The diode in series with every switch keeps a pressed key from
// passing the low level on to other lines, so no combination looks like a key
// that is not pressed.
#include "input.h"

#include "hardware/gpio.h"
#include "hardware/sync.h"
#include "mw_config.h"
#include "pico/time.h"

#define QUEUE 64u // power of two
#define SPIN_MS 10 // contacts bounce for less than this, so longer movement is a fast spin

static mw_event_t queue[QUEUE];
static volatile uint8_t q_head, q_tail;
static volatile uint32_t q_dropped;

static struct {
    uint8_t stable; // milliseconds the raw level has differed from `down`
    bool down;
} button[MW_MAX_SOURCES];

static struct {
    uint8_t phase;          // 0..3 clockwise: AB = 11, 01, 00, 10 (A leads B)
    int8_t last_dir;
    volatile int32_t pos;   // quadrature transitions; pos & 3 == phase
    volatile uint8_t edges; // changes on every edge
    int32_t detent;
    uint8_t seen_edges;
    uint8_t moving_ms;
} enc[MW_MAX_ENCODERS];

static struct repeating_timer tick_timer;

// Called from interrupts of one priority only, so there is a single producer.
static void push(uint8_t type, uint8_t index) {
    uint8_t next = (uint8_t)((q_head + 1u) & (QUEUE - 1u));
    if (next == q_tail) {
        q_dropped++;
        return;
    }
    queue[q_head] = (mw_event_t){type, index};
    __dmb();
    q_head = next;
}

bool mw_input_next(mw_event_t *ev) {
    if (q_tail == q_head) return false;
    __dmb();
    *ev = queue[q_tail];
    q_tail = (uint8_t)((q_tail + 1u) & (QUEUE - 1u));
    return true;
}

uint32_t mw_input_dropped(void) {
    uint32_t irq = save_and_disable_interrupts();
    uint32_t n = q_dropped;
    q_dropped = 0;
    restore_interrupts(irq);
    return n;
}

static uint8_t phase_of(const mw_encoder_t *e, uint32_t levels) {
    static const uint8_t phase[4] = {2, 3, 1, 0}; // index: B << 1 | A
    return phase[((levels >> e->gpio_b & 1u) << 1) | (levels >> e->gpio_a & 1u)];
}

static void on_edge(uint gpio, uint32_t events) {
    (void)events;
    uint32_t levels = gpio_get_all();
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        const mw_encoder_t *e = &mw_config.encoders[i];
        if (gpio != e->gpio_a && gpio != e->gpio_b) continue;
        uint8_t now = phase_of(e, levels);
        uint8_t delta = (uint8_t)((now - enc[i].phase) & 3u);
        enc[i].edges++;
        if (!delta) continue; // the contact bounced back before we looked
        if (delta == 1) enc[i].last_dir = 1;
        else if (delta == 3) enc[i].last_dir = -1;
        // delta == 2: one edge was missed, keep going the same way
        enc[i].pos += delta == 2 ? 2 * enc[i].last_dir : enc[i].last_dir;
        enc[i].phase = now;
    }
}

// Which detent a position belongs to, given the current one.
static int32_t detent_of(const mw_encoder_t *e, int32_t pos, int32_t current) {
    if (e->edges_per_detent == 2) {
        // Alternate detents rest with A open and A closed. B may sit on an edge
        // at rest, so only A decides: it changes between even and odd positions.
        return (pos + 1) >> 1;
    }
    // Every detent rests with both contacts open (position 4n). Accept one
    // quarter step early, which leaves two quarters of hysteresis.
    int32_t off = pos - 4 * current;
    if (off >= 3) return (pos + 1) >> 2;
    if (off <= -3) return (pos + 2) >> 2;
    return current;
}

static void sample(uint i, bool down) {
    if (down == button[i].down) {
        button[i].stable = 0;
    } else if (++button[i].stable >= mw_config.debounce_ms) {
        button[i].stable = 0;
        button[i].down = down;
        push(down ? MW_EV_PRESS : MW_EV_RELEASE, (uint8_t)i);
    }
}

static uint32_t sense_mask;

static void scan_matrix(void) {
    uint32_t seen[MW_MAX_ROWS > MW_MAX_COLS ? MW_MAX_ROWS : MW_MAX_COLS];
    for (uint r = 0; r < mw_config.drive_count; r++) {
        uint32_t line = 1u << mw_config.drive[r];
        // The pull-ups alone would need tens of microseconds to lift a line that
        // the row before pulled low, so charge the lines first.
        gpio_set_mask(sense_mask);
        gpio_set_dir_out_masked(sense_mask);
        busy_wait_us_32(2); // at least one whole microsecond
        gpio_set_dir_in_masked(sense_mask);
        gpio_clr_mask(line);
        gpio_set_dir_out_masked(line);
        busy_wait_us_32(mw_config.settle_us + 1u); // the first tick may come at once
        seen[r] = gpio_get_all();
        gpio_set_dir_in_masked(line);
    }
    for (uint k = 0; k < mw_config.key_count; k++) {
        const mw_key_t *key = &mw_config.keys[k];
        sample(mw_config.button_count + k, !(seen[key->row] >> mw_config.sense[key->col] & 1u));
    }
}

static bool on_tick(struct repeating_timer *t) {
    (void)t;
    uint32_t levels = gpio_get_all();
    for (uint i = 0; i < mw_config.button_count; i++) sample(i, !(levels >> mw_config.buttons[i].gpio & 1u));
    if (mw_config.key_count) scan_matrix();
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        uint8_t edges = enc[i].edges;
        bool quiet = edges == enc[i].seen_edges;
        enc[i].seen_edges = edges;
        if (!quiet && ++enc[i].moving_ms < SPIN_MS) continue;
        if (!enc[i].moving_ms) continue;
        enc[i].moving_ms = 0;
        int32_t target = detent_of(&mw_config.encoders[i], enc[i].pos, enc[i].detent);
        while (enc[i].detent < target) enc[i].detent++, push(MW_EV_CW, (uint8_t)i);
        while (enc[i].detent > target) enc[i].detent--, push(MW_EV_CCW, (uint8_t)i);
    }
    return true;
}

static void input_pin(uint gpio) {
    gpio_init(gpio);
    gpio_set_dir(gpio, GPIO_IN);
    gpio_pull_up(gpio);
}

void mw_input_init(void) {
    for (uint i = 0; i < mw_config.button_count; i++) input_pin(mw_config.buttons[i].gpio);
    for (uint i = 0; i < mw_config.drive_count; i++) {
        input_pin(mw_config.drive[i]);
        // One line may sink the pull-ups of every column at once. A strong output keeps the level low.
        gpio_set_drive_strength(mw_config.drive[i], GPIO_DRIVE_STRENGTH_12MA);
    }
    for (uint i = 0; i < mw_config.sense_count; i++) {
        input_pin(mw_config.sense[i]);
        sense_mask |= 1u << mw_config.sense[i];
    }
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        input_pin(mw_config.encoders[i].gpio_a);
        input_pin(mw_config.encoders[i].gpio_b);
    }
    sleep_us(50); // let the pull-ups charge the wiring

    uint32_t levels = gpio_get_all();
    for (uint i = 0; i < mw_config.encoder_count; i++) {
        const mw_encoder_t *e = &mw_config.encoders[i];
        enc[i].phase = phase_of(e, levels);
        enc[i].pos = enc[i].phase;
        enc[i].detent = e->edges_per_detent == 2 ? (enc[i].pos + 1) >> 1 : (enc[i].pos + 2) >> 2;
        gpio_set_irq_enabled_with_callback(e->gpio_a, GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL, true, on_edge);
        gpio_set_irq_enabled_with_callback(e->gpio_b, GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL, true, on_edge);
    }
    add_repeating_timer_us(-1000, on_tick, NULL, &tick_timer);
}
