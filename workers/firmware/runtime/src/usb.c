// USB composite device: HID (keyboard and media keys) plus a serial port that
// carries the log. Without HID bindings only the serial port is offered.
#include "usb.h"

#include <string.h>

#include "log.h"
#include "pico/bootrom.h"
#include "pico/unique_id.h"
#include "tusb.h"

// pid.codes identifiers reserved for private testing. A product that is sold
// or given away needs its own.
#define USB_VID 0x1209
#define USB_PID_HID 0x0001
#define USB_PID_LOG_ONLY 0x0002

enum { REPORT_KEYBOARD = 1, REPORT_CONSUMER = 2 };
enum { STR_LANG, STR_MANUFACTURER, STR_PRODUCT, STR_SERIAL, STR_HID, STR_CDC, STR_COUNT };
enum { ITF_CDC, ITF_CDC_DATA, ITF_HID };
enum { EP_CDC_NOTIFY = 0x81, EP_CDC_OUT = 0x02, EP_CDC_IN = 0x82, EP_HID = 0x83 };

// --- descriptors --------------------------------------------------------------

static const uint8_t report_descriptor[] = {
    TUD_HID_REPORT_DESC_KEYBOARD(HID_REPORT_ID(REPORT_KEYBOARD)),
    TUD_HID_REPORT_DESC_CONSUMER(HID_REPORT_ID(REPORT_CONSUMER)),
};

#define LEN_LOG_ONLY (TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN)
#define LEN_FULL (LEN_LOG_ONLY + TUD_HID_DESC_LEN)
#define CONFIG_MA 200

static const uint8_t config_full[] = {
    TUD_CONFIG_DESCRIPTOR(1, 3, 0, LEN_FULL, TUSB_DESC_CONFIG_ATT_REMOTE_WAKEUP, CONFIG_MA),
    TUD_CDC_DESCRIPTOR(ITF_CDC, STR_CDC, EP_CDC_NOTIFY, 8, EP_CDC_OUT, EP_CDC_IN, 64),
    TUD_HID_DESCRIPTOR(ITF_HID, STR_HID, HID_ITF_PROTOCOL_NONE, sizeof report_descriptor, EP_HID, CFG_TUD_HID_EP_BUFSIZE, 2),
};
static const uint8_t config_log_only[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, LEN_LOG_ONLY, 0, CONFIG_MA),
    TUD_CDC_DESCRIPTOR(ITF_CDC, STR_CDC, EP_CDC_NOTIFY, 8, EP_CDC_OUT, EP_CDC_IN, 64),
};

const uint8_t *tud_descriptor_device_cb(void) {
    static tusb_desc_device_t d;
    d = (tusb_desc_device_t){
        .bLength = sizeof(tusb_desc_device_t),
        .bDescriptorType = TUSB_DESC_DEVICE,
        .bcdUSB = 0x0200,
        .bDeviceClass = TUSB_CLASS_MISC,
        .bDeviceSubClass = MISC_SUBCLASS_COMMON,
        .bDeviceProtocol = MISC_PROTOCOL_IAD,
        .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
        .idVendor = USB_VID,
        .idProduct = mw_config.hid ? USB_PID_HID : USB_PID_LOG_ONLY,
        .bcdDevice = 0x0100,
        .iManufacturer = STR_MANUFACTURER,
        .iProduct = STR_PRODUCT,
        .iSerialNumber = STR_SERIAL,
        .bNumConfigurations = 1,
    };
    return (const uint8_t *)&d;
}

const uint8_t *tud_descriptor_configuration_cb(uint8_t index) {
    (void)index;
    return mw_config.hid ? config_full : config_log_only;
}

const uint8_t *tud_hid_descriptor_report_cb(uint8_t instance) {
    (void)instance;
    return report_descriptor;
}

const uint16_t *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
    (void)langid;
    static uint16_t d[1 + 64];
    uint n = 0;
    const char *ascii = NULL;
    char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
    switch (index) {
    case STR_LANG: d[1] = 0x0409; n = 1; break;
    case STR_MANUFACTURER: ascii = "MatterWright"; break;
    case STR_PRODUCT:
        n = mw_config.product_len < 64 ? mw_config.product_len : 64;
        memcpy(&d[1], mw_config.product, n * 2);
        break;
    case STR_SERIAL:
        pico_get_unique_board_id_string(serial, sizeof serial);
        ascii = serial;
        break;
    case STR_HID: ascii = "Keys"; break;
    case STR_CDC: ascii = "Log"; break;
    default: return NULL;
    }
    if (ascii)
        for (; ascii[n] && n < 64; n++) d[1 + n] = (uint8_t)ascii[n];
    d[0] = (uint16_t)(TUSB_DESC_STRING << 8 | (2 * n + 2));
    return d;
}

// --- HID reports --------------------------------------------------------------

#define OUTBOX 32u // power of two

typedef struct {
    uint8_t id;
    uint8_t len;
    uint8_t data[8];
} report_t;

static report_t outbox[OUTBOX];
static uint8_t out_head, out_tail;
static bool resync; // reports were lost: send the present state once there is room
static const mw_action_t *held[MW_MAX_SOURCES];
static uint32_t held_order[MW_MAX_SOURCES]; // higher is newer
static uint32_t order;

static uint8_t room(void) { return (uint8_t)(OUTBOX - 1u - ((out_head - out_tail) & (OUTBOX - 1u))); }

static void put(report_t r) {
    outbox[out_head] = r;
    out_head = (uint8_t)((out_head + 1u) & (OUTBOX - 1u));
}

static uint sources(void) { return mw_config.button_count + mw_config.key_count; }

// Six keys fit in a report. A seventh must not push out one that is still held.
static bool among_oldest_six(uint source) {
    uint older = 0;
    for (uint i = 0; i < sources(); i++)
        if (held[i] && held[i]->type == MW_ACT_KEY && held[i]->code && held_order[i] < held_order[source]) older++;
    return older < 6;
}

static report_t keyboard_state(const mw_action_t *extra) {
    report_t r = {.id = REPORT_KEYBOARD, .len = 8};
    uint n = 2; // modifiers, reserved byte, six keys
    const uint count = sources();
    for (uint i = 0; i <= count; i++) {
        const mw_action_t *a = i < count ? held[i] : extra;
        if (!a || a->type != MW_ACT_KEY) continue;
        r.data[0] |= a->mods;
        if (!a->code || (i < count && !among_oldest_six(i))) continue;
        if (!memchr(r.data + 2, a->code, 6) && n < 8) r.data[n++] = (uint8_t)a->code;
    }
    return r;
}

static report_t consumer_state(const mw_action_t *extra) {
    report_t r = {.id = REPORT_CONSUMER, .len = 2};
    const mw_action_t *a = extra;
    uint32_t newest = 0; // orders start at 1
    for (uint i = 0; !extra && i < sources(); i++)
        if (held[i] && held[i]->type == MW_ACT_MEDIA && held_order[i] > newest) newest = held_order[i], a = held[i];
    if (a) r.data[0] = (uint8_t)a->code, r.data[1] = (uint8_t)(a->code >> 8);
    return r;
}

static bool sends_report(const mw_action_t *a) { return a->type == MW_ACT_KEY || a->type == MW_ACT_MEDIA; }

static void put_state(uint8_t type) {
    if (!tud_mounted()) return;
    if (!room()) {
        resync = true;
        return;
    }
    put(type == MW_ACT_KEY ? keyboard_state(NULL) : consumer_state(NULL));
}

static void wake_host(void) {
    if (tud_suspended()) tud_remote_wakeup();
}

void mw_hid_hold(uint8_t source, const mw_action_t *a) {
    if (!sends_report(a)) return;
    held[source] = a;
    held_order[source] = ++order;
    wake_host();
    put_state(a->type);
}

void mw_hid_release(uint8_t source) {
    const mw_action_t *a = held[source];
    if (!a) return;
    held[source] = NULL;
    put_state(a->type);
}

void mw_hid_tap(const mw_action_t *a) {
    if (!sends_report(a)) return;
    wake_host();
    if (!tud_mounted() || room() < 2) return; // a whole tap or none of it
    put(a->type == MW_ACT_KEY ? keyboard_state(a) : consumer_state(a));
    put(a->type == MW_ACT_KEY ? keyboard_state(NULL) : consumer_state(NULL));
}

bool mw_usb_mounted(void) { return tud_mounted() && !tud_suspended(); }

void mw_usb_init(void) { tusb_init(); }

void mw_usb_task(void) {
    static bool was_mounted;
    tud_task();
    bool mounted = tud_mounted();
    if (mounted != was_mounted) {
        was_mounted = mounted;
        out_head = out_tail = 0;
        resync = mounted; // a key may already be down
        mw_log("ev=usb state=%s", mounted ? "mounted" : "unmounted");
    }
    if (!mw_config.hid) return;
    if (resync && room() >= 2) {
        resync = false;
        put(keyboard_state(NULL));
        put(consumer_state(NULL));
    }
    if (out_tail != out_head && tud_hid_ready()) {
        const report_t *r = &outbox[out_tail];
        if (tud_hid_report(r->id, r->data, r->len)) out_tail = (uint8_t)((out_tail + 1u) & (OUTBOX - 1u));
    }
}

// --- TinyUSB callbacks ----------------------------------------------------------

uint16_t tud_hid_get_report_cb(uint8_t instance, uint8_t id, hid_report_type_t type, uint8_t *buffer, uint16_t len) {
    (void)instance;
    if (type != HID_REPORT_TYPE_INPUT || (id != REPORT_KEYBOARD && id != REPORT_CONSUMER)) return 0;
    report_t r = id == REPORT_KEYBOARD ? keyboard_state(NULL) : consumer_state(NULL);
    if (len > r.len) len = r.len;
    memcpy(buffer, r.data, len);
    return len;
}

// Num lock and caps lock state: nothing on the device shows it.
void tud_hid_set_report_cb(uint8_t instance, uint8_t id, hid_report_type_t type, const uint8_t *buffer, uint16_t len) {
    (void)instance, (void)id, (void)type, (void)buffer, (void)len;
}

// The log port ignores what it receives.
void tud_cdc_rx_cb(uint8_t itf) {
    (void)itf;
    tud_cdc_read_flush();
}

// Opening and closing the port at 1200 baud restarts into the USB bootloader,
// so new firmware can be loaded without opening the case.
void tud_cdc_line_state_cb(uint8_t itf, bool dtr, bool rts) {
    (void)itf, (void)rts;
    cdc_line_coding_t coding;
    tud_cdc_get_line_coding(&coding);
    if (!dtr && coding.bit_rate == 1200) rom_reset_usb_boot(0, 0);
}
