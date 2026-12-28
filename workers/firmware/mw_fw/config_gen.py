"""Design.firmware -> config.h and config.c.

The design is untrusted input. Text never reaches the compiler as text: strings
are written as numbers or as escaped literals of a fixed alphabet, every other
value is an integer that passed a range check, and references are matched
against a strict pattern before they are used as identifiers.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from mw_engine import EngineError

from .keys import KEYS, MEDIA, MODS, key_name

REF = re.compile(r"[A-Z]{1,5}[0-9]{1,2}\Z")
MAX_BUTTONS, MAX_ENCODERS, MAX_LEDS, MAX_SENSORS = 12, 2, 6, 2
MAX_KEYS, MAX_ROWS, MAX_COLS, MAX_LAYERS = 60, 8, 16, 4  # layers include the base layer

# One entry per Pico SDK board name. `headerGpio` lists the GPIOs on header pins; `onModule`
# says what the others are wired to. A new board is a new entry here, no code.
BOARDS = {
    name: {"pins": set(b["headerGpio"]), "flash": b["flashBytes"], "boot": b["bootButton"]}
    for name, b in json.loads(Path(__file__).with_name("boards.json").read_text()).items()
}


@dataclass
class Config:
    header: str
    source: str
    board: str
    config_id: str
    assumptions: list[str] = field(default_factory=list)


class Problems(list):
    def check(self, ok: bool, message: str) -> bool:
        if not ok:
            self.append(message)
        return ok


def integer(v: Any) -> bool:
    return (isinstance(v, int) and not isinstance(v, bool)) or (isinstance(v, float) and v.is_integer())


def show(v: Any) -> str:
    """Untrusted value for an error message."""
    return json.dumps(v)[:60]


def c_string(s: str) -> str:
    """Latin-1 text as a C literal: everything but letters, digits and spaces is a three-digit octal escape."""
    return '"' + "".join(ch if ch.isascii() and (ch.isalnum() or ch == " ") else f"\\{ord(ch):03o}" for ch in s) + '"'


def printable(s: Any) -> bool:
    """No control or format characters, no lone surrogates."""
    import unicodedata
    return isinstance(s, str) and all(unicodedata.category(ch) not in ("Cc", "Cf", "Cs", "Cn", "Co", "Zl", "Zp") for ch in s)


def latin1(s: str) -> bool:
    return all(0x20 <= ord(ch) <= 0x7E or 0xA0 <= ord(ch) <= 0xFF for ch in s)


def action(p: Problems, where: str, a: Any, hid: bool, leds: list[str], layers: int = 0) -> str:
    """C initialiser for a mw_action_t."""
    none = '{MW_ACT_NONE, 0, 0, "None", "none"}'
    kind = a.get("type") if isinstance(a, dict) else None
    if kind == "none":
        return none
    if kind == "next_page":
        return '{MW_ACT_NEXT_PAGE, 0, 0, "Next page", "next_page"}'
    if kind == "led_toggle":
        ref = a.get("ref")
        if not p.check(ref in leds, f"{where} toggles {show(ref)}, which is not one of the lights"):
            return none
        return f'{{MW_ACT_LED_TOGGLE, 0, {leds.index(ref)}, "{ref}", "led_toggle:{ref}"}}'
    if kind == "media":
        usage = a.get("usage")
        if not p.check(isinstance(usage, str) and usage in MEDIA, f"{where} uses an unknown media key {show(usage)}"):
            return none
        p.check(hid, f"{where} sends a media key, but the USB keyboard is turned off")
        code, text = MEDIA[usage]
        return f'{{MW_ACT_MEDIA, 0, 0x{code:02x}, {c_string(text)}, "media:{usage}"}}'
    if kind == "key":
        key, mods = a.get("key"), a.get("mods", [])
        name = key_name(key) if isinstance(key, str) else None
        ok = p.check(name is not None, f"{where} uses an unknown key {show(key)}")
        ok &= p.check(isinstance(mods, list) and all(isinstance(m, str) and m in MODS for m in mods), f"{where} uses an unknown modifier in {show(mods)}")
        p.check(hid, f"{where} sends a key, but the USB keyboard is turned off")
        if not ok or name is None:
            return none
        code, text = KEYS[name]
        held = [m for m in MODS if m in mods]
        bits = sum(MODS[m][0] for m in held)
        return f'{{MW_ACT_KEY, 0x{bits:02x}, 0x{code:02x}, {c_string("+".join([*(MODS[m][1] for m in held), text]))}, "key:{"+".join([*held, name.lower()])}"}}'
    if kind == "modifier" and layers:
        mod = a.get("mod")
        if not p.check(isinstance(mod, str) and mod in MODS, f"{where} uses an unknown modifier {show(mod)}"):
            return none
        p.check(hid, f"{where} sends a key, but the USB keyboard is turned off")
        return f'{{MW_ACT_KEY, 0x{MODS[mod][0]:02x}, 0, "{MODS[mod][1]}", "mod:{mod}"}}'
    if kind == "layer" and layers:
        n, mode = a.get("layer"), a.get("mode")
        if not p.check(integer(n) and 1 <= n < layers and mode in ("hold", "toggle"), f"{where} switches to layer {show(n)}, which does not exist"):
            return none
        return f'{{MW_ACT_LAYER_{mode.upper()}, 0, {int(n)}, "Layer {int(n)}", "layer_{mode}:{int(n)}"}}'
    p.append(f"{where} has an unknown action {show(kind)}")
    return none


def matrix(p: Problems, fw: dict[str, Any], pins: dict[str, int], hid: bool, leds: list[str]) -> dict[str, Any] | None:
    """Scan table and layers of a keyboard, or None for a device whose buttons have pins of their own."""
    m = fw.get("matrix")
    if m is None:
        p.check(not fw.get("layers"), "Layers need a key matrix")
        return None
    rows, cols, keys, layers = m["rows"], m["cols"], m["keys"], fw.get("layers") or []
    for lines, what, limit in ((rows, "ROW", MAX_ROWS), (cols, "COL", MAX_COLS)):
        p.check(0 < len(lines) <= limit, f"A key matrix has 1 to {limit} {what} lines")
        for line in lines:
            p.check(isinstance(line, str) and bool(re.fullmatch(what + "[0-9]{1,2}", line)) and line in pins, f"The matrix line {show(line)} has no pin")
        p.check(len(set(map(str, lines))) == len(lines), f"A {what} line is listed twice")
    p.check(m["diodes"] in ("col2row", "row2col"), f"Unknown diode direction {show(m['diodes'])}")
    settle = m["settleUs"]
    p.check(integer(settle) and 1 <= settle <= 50, "The matrix must settle for 1 to 50 microseconds")
    p.check(0 < len(keys) <= MAX_KEYS, f"At most {MAX_KEYS} keys are supported")
    p.check(len(layers) < MAX_LAYERS, f"At most {MAX_LAYERS - 1} layers above the base layer are supported")
    at: dict[str, tuple[int, int]] = {}
    for k in keys:
        ref, row, col = k["ref"], k["row"], k["col"]
        if not p.check(isinstance(ref, str) and bool(REF.match(ref)) and ref not in at and ref not in pins, f"The key {show(ref)} is listed twice, or also has a pin of its own"):
            continue
        p.check(integer(row) and 0 <= row < len(rows) and integer(col) and 0 <= col < len(cols), f"{ref} is on a row or column that does not exist")
        p.check((row, col) not in at.values(), f"{ref} shares its row and column with another key")
        at[ref] = (row, col)
    if p:
        return None
    count = len(layers) + 1
    base = {b["ref"]: b.get("action") for b in fw.get("bindings") or [] if b.get("event") == "press"}
    tables = [{ref: action(p, f"{ref} press", base[ref], hid, leds, count) for ref in at if ref in base}]
    for n, layer in enumerate(layers, 1):
        table: dict[str, str] = {}
        for b in layer["bindings"]:
            ref = b["ref"]
            if p.check(isinstance(ref, str) and ref in at and ref not in table, f"Layer {n} binds {show(ref)} twice, or it is not a key"):
                table[ref] = action(p, f"{ref} on layer {n}", b.get("action"), hid, leds, count)
        tables.append(table)
    none = action(p, "", {"type": "none"}, hid, leds)
    below = '{MW_ACT_BELOW, 0, 0, "", "below"}'
    # The cathode side of the diodes is pulled low, the anode side is read.
    by_row = m["diodes"] == "col2row"
    entries = []
    for ref, (row, col) in at.items():
        drive, sense = (row, col) if by_row else (col, row)
        presses = [t.get(ref, below if n else none) for n, t in enumerate(tables)]
        entries.append(f'{{"{ref}", {int(drive)}, {int(sense)}, {{{", ".join(presses)}}}}}')
    return {"keys": at, "rows": entries, "row_count": len(rows), "col_count": len(cols), "layer_count": count, "settle_us": int(settle), "drive": rows if by_row else cols, "sense": cols if by_row else rows}


def edges_per_detent(design: dict[str, Any], ref: str) -> tuple[int | None, str]:
    """Quadrature transitions between two detents, from the encoder's catalog entry."""
    part_id = next((c.get("partId") for c in design.get("components", []) if c.get("ref") == ref), None)
    part = design.get("parts", {}).get(part_id, {}) if part_id else {}
    params = (part.get("firmware") or {}).get("params") or {}
    pulses, detents = params.get("pulsesPerTurn"), params.get("detents")
    if pulses is None or detents is None:
        return None, f"the catalog entry for {ref} does not state pulsesPerTurn and detents"
    if not (integer(pulses) and integer(detents) and pulses > 0 and detents > 0) or 4 * pulses / detents not in (2, 4):
        raise EngineError("invalid_firmware", f"{ref} has {show(pulses)} pulses and {show(detents)} detents per turn. Only one or two detents per pulse are supported.")
    return int(4 * pulses / detents), ""


def generate(design: dict[str, Any]) -> Config:
    try:
        return _generate(design)
    except (AttributeError, KeyError, TypeError, ValueError) as e:  # a list where an object belongs, and the like
        raise EngineError("invalid_firmware", "The firmware section is malformed", f"{type(e).__name__}: {e}") from e


def _generate(design: dict[str, Any]) -> Config:
    fw = design.get("firmware")
    if not isinstance(fw, dict):
        raise EngineError("invalid_firmware", "The design has no firmware section")
    p = Problems()
    assumptions: list[str] = []

    board = fw.get("sdkBoard")
    if fw.get("platform") != "rp2040" or board not in BOARDS:
        raise EngineError("invalid_firmware", f"Unsupported controller board {show(board)}")
    usb = fw.get("usb") if isinstance(fw.get("usb"), dict) else {}
    hid = usb.get("hid") is True
    product = usb.get("productName")
    if not p.check(printable(product) and 0 < len(product) <= 30, "The product name must be 1 to 30 printable characters"):
        product = "Device"
    debounce = fw.get("debounceMs")
    if not p.check(integer(debounce) and 1 <= debounce <= 50, "Debounce time must be 1 to 50 ms"):
        debounce = 8

    # --- pins ---
    pins: dict[str, int] = {}
    seen: dict[int, str] = {}
    for pin in fw.get("pins") if isinstance(fw.get("pins"), list) else []:
        role, gpio = (pin.get("role"), pin.get("gpio")) if isinstance(pin, dict) else (None, None)
        if not p.check(isinstance(role, str) and bool(re.fullmatch(r"I2C_(SDA|SCL)|ENC[0-9]{1,2}_(A|B|SW)|[A-Z]{1,5}[0-9]{1,2}", role)), f"Unknown pin role {show(role)}"):
            continue
        if not p.check(integer(gpio) and int(gpio) in BOARDS[board]["pins"], f"{role} uses GPIO {show(gpio)}, which is not on a header pin of the {board} board"):
            continue
        gpio = int(gpio)
        p.check(role not in pins, f"{role} is assigned twice")
        p.check(gpio not in seen, f"GPIO {gpio} is used by both {seen.get(gpio)} and {role}")
        pins[role], seen[gpio] = gpio, role

    # --- lights ---
    modes = {"on": "MW_LED_ON", "breathe": "MW_LED_BREATHE", "keypress": "MW_LED_KEYPRESS", "toggle": "MW_LED_TOGGLE"}
    leds: list[str] = []
    led_rows: list[str] = []
    outputs: dict[int, str] = {}
    for led in fw.get("leds") or []:
        ref, mode = led.get("ref"), led.get("mode")
        if not p.check(isinstance(ref, str) and bool(REF.match(ref)) and ref in pins and ref not in leds, f"Light {show(ref)} has no pin of its own"):
            continue
        p.check(mode in modes, f"{ref} has an unknown mode {show(mode)}")
        slot = pins[ref] % 16
        p.check(slot not in outputs, f"{ref} and {outputs.get(slot)} share a PWM output. Two lights need GPIO numbers that differ by something other than 16.")
        outputs[slot] = ref
        leds.append(ref)
        led_rows.append(f'{{"{ref}", MW_{ref}_GPIO, {modes.get(mode, "MW_LED_ON")}}}')
    p.check(len(leds) <= MAX_LEDS, f"At most {MAX_LEDS} lights are supported")

    # --- key matrix ---
    keyboard = matrix(p, fw, pins, hid, leds)
    keys = keyboard["keys"] if keyboard else {}
    lines = {*keyboard["drive"], *keyboard["sense"]} if keyboard else set()

    # --- buzzer ---
    buzzer, buzzer_ref, buzzer_row = fw.get("buzzer"), None, ""
    if buzzer is not None:
        ref, tone, beep = buzzer.get("ref"), buzzer.get("toneHz"), buzzer.get("beepMs")
        ok = p.check(isinstance(ref, str) and bool(REF.match(ref)) and ref in pins and ref not in leds, f"The buzzer {show(ref)} has no pin of its own")
        ok &= p.check(integer(tone) and 100 <= tone <= 10_000, "The buzzer tone must be 100 to 10000 Hz")
        ok &= p.check(integer(beep) and 10 <= beep <= 1000, "A beep must last 10 to 1000 ms")
        if ok:
            buzzer_ref = ref
            slice_ = pins[ref] >> 1 & 7
            shared = [r for r in leds if pins[r] >> 1 & 7 == slice_]
            p.check(not shared, f"{ref} and {', '.join(shared)} share a PWM slice, which has one frequency only")
            buzzer_row = f'{{"{ref}", MW_{ref}_GPIO, {int(tone)}, {int(beep)}}}'

    # --- controls ---
    encoders = sorted({r.split("_")[0] for r in pins if r.startswith("ENC")}, key=lambda r: int(r[3:]))
    buttons = sorted((r for r in pins if REF.match(r) and r not in leds and r not in lines and r != buzzer_ref and not r.startswith("ENC")), key=lambda r: (re.sub(r"\d", "", r), int(re.sub(r"\D", "", r))))
    p.check(len(buttons) <= MAX_BUTTONS, f"At most {MAX_BUTTONS} buttons are supported")
    p.check(len(encoders) <= MAX_ENCODERS, f"At most {MAX_ENCODERS} knobs are supported")
    for e in encoders:
        p.check(f"{e}_A" in pins and f"{e}_B" in pins, f"{e} needs both an A and a B pin")

    bound: dict[tuple[str, str], str] = {}
    for b in fw.get("bindings") or []:
        ref, event = b.get("ref"), b.get("event")
        if event == "press" and isinstance(ref, str) and ref in keys:
            p.check((ref, event) not in bound, f"{ref} {event} is bound twice")
            bound[ref, event] = ""  # already in the key table
            continue
        is_press = event == "press" and isinstance(ref, str) and (ref in buttons or (ref in encoders and f"{ref}_SW" in pins))
        is_turn = event in ("cw", "ccw") and isinstance(ref, str) and ref in encoders
        if not p.check(is_press or is_turn, f"The binding for {show(ref)} {show(event)} has no matching control"):
            continue
        p.check((ref, event) not in bound, f"{ref} {event} is bound twice")
        bound[ref, event] = action(p, f"{ref} {event}", b.get("action"), hid, leds)
    none = action(p, "", {"type": "none"}, hid, leds)

    button_rows = [f'{{"{r}", MW_{r}_GPIO, {bound.get((r, "press"), none)}}}' for r in buttons]
    button_rows += [f'{{"{e}", MW_{e}_SW_GPIO, {bound.get((e, "press"), none)}}}' for e in encoders if f"{e}_SW" in pins]
    encoder_rows = []
    for e in encoders:
        edges, missing = edges_per_detent(design, e)
        if edges is None:
            edges = 4
            assumptions.append(f"{e} is treated as one pulse per detent, because {missing}.")
        encoder_rows.append(f'{{"{e}", MW_{e}_A_GPIO, MW_{e}_B_GPIO, {edges}, {bound.get((e, "cw"), none)}, {bound.get((e, "ccw"), none)}}}')

    # --- I2C devices ---
    i2c, display, sensors = fw.get("i2c"), fw.get("display"), fw.get("sensors") or []
    lights = [s for s in sensors if s.get("driver") == "bh1750"]
    sensors = [s for s in sensors if s.get("driver") != "bh1750"]
    has_i2c = isinstance(i2c, dict)
    p.check(has_i2c or not (display or sensors or lights), "A display or sensor needs the I2C bus")
    p.check(has_i2c == ("I2C_SDA" in pins) == ("I2C_SCL" in pins), "The I2C bus needs exactly one SDA and one SCL pin")
    instance, hz = 0, 100_000
    if has_i2c:
        instance, hz = i2c.get("instance"), i2c.get("hz")
        if p.check(integer(instance) and instance in (0, 1), "The I2C instance must be 0 or 1") and "I2C_SDA" in pins and "I2C_SCL" in pins:
            sda, scl = pins["I2C_SDA"], pins["I2C_SCL"]
            p.check(sda % 4 == 2 * instance, f"GPIO {sda} cannot be SDA of I2C{int(instance)}")
            p.check(scl % 4 == 2 * instance + 1, f"GPIO {scl} cannot be SCL of I2C{int(instance)}")
        p.check(integer(hz) and 10_000 <= hz <= 1_000_000, "The I2C clock must be 10 kHz to 1 MHz")
    addresses: dict[int, str] = {}

    def device(d: Any, what: str, driver: str, allowed: set[int]) -> str | None:
        ref, address = d.get("ref"), d.get("address")
        if not p.check(isinstance(ref, str) and bool(REF.match(ref)), f"{what} has an invalid reference {show(ref)}"):
            return None
        p.check(d.get("driver") == driver, f"{ref} needs an unsupported driver {show(d.get('driver'))}")
        if p.check(integer(address) and address in allowed, f"{ref} has address {show(address)}, expected one of {', '.join(hex(a) for a in sorted(allowed))}"):
            p.check(address not in addresses, f"{ref} and {addresses.get(int(address))} have the same I2C address")
            addresses[int(address)] = ref
        return ref

    display_row = "{0}"
    if display:
        ref = device(display, "The display", "ssd1306", {0x3C, 0x3D})
        width, height, title = display.get("width"), display.get("height"), display.get("title")
        p.check(width == 128 and height in (32, 64), f"The display must be 128 by 64 or 128 by 32 pixels, not {show(width)} by {show(height)}")
        p.check(printable(title) and len(title) <= 16, "The display title must be at most 16 printable characters")
        p.check(isinstance(title, str) and latin1(title), "The display font has Latin letters only. Choose a display title in Latin letters.")
        if ref and not p:
            display_row = f'{{"{ref}", 0x{int(display["address"]):02x}, {int(width)}, {int(height)}, {c_string(title)}}}'
    sensor_rows = []
    p.check(len(sensors) <= MAX_SENSORS, f"At most {MAX_SENSORS} climate sensors are supported")
    for s in sensors:
        ref = device(s, "A sensor", "sht4x", {0x44, 0x45, 0x46})
        period = s.get("periodMs")
        p.check(integer(period) and 100 <= period <= 600_000, f"{show(s.get('ref'))} must be read every 0.1 to 600 seconds")
        if ref and not p:
            sensor_rows.append(f'{{"{ref}", 0x{int(s["address"]):02x}, {int(period)}}}')

    light_row = ""
    p.check(len(lights) <= 1, "At most one light sensor is supported")
    for s in lights[:1]:
        ref = device(s, "The light sensor", "bh1750", {0x23, 0x5C})
        period = s.get("periodMs")
        p.check(integer(period) and 250 <= period <= 600_000, f"{show(s.get('ref'))} must be read every 0.25 to 600 seconds")
        if ref and not p:
            light_row = f'{{"{ref}", 0x{int(s["address"]):02x}, {int(period)}}}'

    used = {*buttons, *([buzzer_ref] if buzzer_ref else []), *leds, *lines, "I2C_SDA", "I2C_SCL", *(f"{e}_{x}" for e in encoders for x in ("A", "B", "SW"))}
    if p:
        raise EngineError("invalid_firmware", "; ".join(p[:6]), "\n".join(p))
    assert set(pins) <= used

    config_id = hashlib.sha256(json.dumps([fw, encoder_rows], sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:12]
    units = product.encode("utf-16-le")
    words = [f"0x{units[i] | units[i + 1] << 8:04x}" for i in range(0, len(units), 2)]

    header = "\n".join([
        "// Generated from the Hardware IR by MatterWright. Pin map of this device.",
        "#pragma once", "",
        f'#define MW_CONFIG_ID "{config_id}"',
        f'#define MW_BOARD "{board}"',
        f"#define MW_USB_HID {int(hid)}",
        f"#define MW_DEBOUNCE_MS {int(debounce)}", "",
        *(f"#define MW_{role}_GPIO {gpio}" for role, gpio in sorted(pins.items(), key=lambda x: x[1])), "",
        f"#define MW_BUTTON_COUNT {len(button_rows)} // includes the push switch of a knob",
        f"#define MW_ENCODER_COUNT {len(encoders)}",
        f"#define MW_LED_COUNT {len(leds)}",
        f"#define MW_SENSOR_COUNT {len(sensor_rows)}",
        *([f"#define MW_KEY_COUNT {len(keyboard['rows'])} // on the matrix"] if keyboard else []),
        # Named only when present, so the configuration of every other device keeps its text.
        *(["#define MW_LIGHT_COUNT 1"] if light_row else []),
        *(["#define MW_BUZZER_COUNT 1"] if buzzer_row else []),
        *([f"#define MW_I2C_INSTANCE {int(instance)}", f"#define MW_I2C_HZ {int(hz)}"] if has_i2c else []), "",
    ])

    def table(name: str, rows: list[str]) -> list[str]:
        return [f"    .{name} = {{", *(f"        {r}," for r in rows), "    },"] if rows else []

    def matrix_fields(k: dict[str, Any]) -> list[str]:
        gpios = lambda roles: "{" + ", ".join(f"MW_{r}_GPIO" for r in roles) + "}"
        return [
            "    .key_count = MW_KEY_COUNT,", *(f"    .{f} = {k[f]}," for f in ("row_count", "col_count", "layer_count", "settle_us")),
            f"    .drive = {gpios(k['drive'])},", f"    .sense = {gpios(k['sense'])},", f"    .drive_count = {len(k['drive'])},", f"    .sense_count = {len(k['sense'])},",
            *table("keys", k["rows"]),
        ]

    source = "\n".join([
        "// Generated from the Hardware IR by MatterWright. Text is escaped, see README.md.",
        '#include "config.h"', '#include "mw_config.h"', "",
        "_Static_assert(MW_BUTTON_COUNT <= MW_MAX_BUTTONS && MW_ENCODER_COUNT <= MW_MAX_ENCODERS, \"too many controls\");",
        "_Static_assert(MW_LED_COUNT <= MW_MAX_LEDS && MW_SENSOR_COUNT <= MW_MAX_SENSORS, \"too many outputs\");", "",
        f"static const uint16_t product[] = {{{', '.join(words)}}};", "",
        "const mw_config_t mw_config = {",
        "    .config_id = MW_CONFIG_ID,",
        "    .board = MW_BOARD,",
        "    .hid = MW_USB_HID,",
        "    .product = product,",
        f"    .product_len = {len(words)},",
        "    .debounce_ms = MW_DEBOUNCE_MS,",
        "    .button_count = MW_BUTTON_COUNT,",
        "    .encoder_count = MW_ENCODER_COUNT,",
        "    .led_count = MW_LED_COUNT,",
        "    .sensor_count = MW_SENSOR_COUNT,",
        *table("buttons", button_rows), *table("encoders", encoder_rows), *table("leds", led_rows), *table("sensors", sensor_rows),
        *(matrix_fields(keyboard) if keyboard else []),
        *(["    .has_i2c = true,", "    .i2c_instance = MW_I2C_INSTANCE,", "    .i2c_sda = MW_I2C_SDA_GPIO,", "    .i2c_scl = MW_I2C_SCL_GPIO,", "    .i2c_hz = MW_I2C_HZ,"] if has_i2c else []),
        *(["    .has_display = true,", f"    .display = {display_row},"] if display else []),
        *([f"    .light = {light_row},"] if light_row else []),
        *([f"    .buzzer = {buzzer_row},"] if buzzer_row else []),
        "};", "",
    ])
    return Config(header, source, board, config_id, assumptions)
