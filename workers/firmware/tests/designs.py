"""Synthetic designs for the tests: firmware section and nets that belong together.

Part entries hold only what the firmware engine reads. They are not catalog data.
"""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
from typing import Any

FIXTURE = Path(os.environ.get("MW_FIXTURE") or Path(__file__).resolve().parents[2] / "common/fixtures/desk-controller.design.json")
Design = dict[str, Any]

PICO = [0, 1, None, 2, 3, 4, 5, None, 6, 7, 8, 9, None, 10, 11, 12, 13, None, 14, 15, 16, 17, None, 18, 19, 20, 21, None, 22, None, 26, 27, None, 28, None, None, None, None, None, None]
XIAO = [26, 27, 28, 29, 6, 7, 0, 1, 2, 4, 3, None, None, None]
MEDIA = ["mute", "play_pause", "next", "previous", "stop", "volume_up", "volume_down"]


def desk() -> Design:
    """The fixture shared by all engines, with the pulse data the real catalog entry has."""
    d = json.loads(FIXTURE.read_text())
    d["parts"]["alps-ec11e"]["firmware"] = {"params": {"pulsesPerTurn": 15, "detents": 30}}
    return d


def part(category: str, pins: list[str], **more: Any) -> dict[str, Any]:
    return {"category": category, "pins": [{"number": str(i + 1), "name": n} for i, n in enumerate(pins)], **more}


def make(board: str, buttons: list[Any], *, gpios: list[int], knobs: list[dict[str, Any]] = [], leds: list[tuple[str, int]] = [], sensors: list[int] = [], light: int | None = None, buzzer: int | None = None,
         display: dict[str, Any] | None = None, i2c: tuple[int, int, int, int] | None = None, detents: int = 30, hid: bool = True, name: str = "Test device", debounce: int = 8) -> Design:
    """gpios: one per button, then A, B and switch of every knob. i2c: instance, sda, scl, hz."""
    order = PICO if board == "pico" else XIAO
    pin_of = {g: str(i + 1) for i, g in enumerate(order) if g is not None}
    parts = {
        "mcu": {"category": "mcu-module", "pins": [{"number": str(i + 1), "name": f"P{i + 1}", **({} if g is None else {"gpio": g})} for i, g in enumerate(order)]},
        "switch": part("switch", ["1", "2"]), "led": part("led", ["K", "A"]), "resistor": part("resistor", ["1", "2"]),
        "knob": part("encoder", ["A", "B", "C", "S1", "S2"], firmware={"params": {"pulsesPerTurn": 15, "detents": detents}}),
        "display": part("display", ["GND", "VCC", "SCL", "SDA"]), "sensor": part("sensor", ["SDA", "SCL", "VDD", "VSS"]),
    }
    components = [{"ref": "U1", "partId": "mcu"}]
    nets: dict[str, dict[str, Any]] = {"GND": {"name": "GND", "class": "ground", "pins": []}, "+3V3": {"name": "+3V3", "class": "power", "pins": []}}
    pins, bindings, free = [], [], list(gpios)

    def join(net: str, *ends: tuple[str, str]) -> None:
        nets.setdefault(net, {"name": net, "class": "signal", "pins": []})["pins"] += [{"ref": r, "pin": p} for r, p in ends]

    def signal(role: str, gpio: int, *ends: tuple[str, str]) -> None:
        pins.append({"role": role, "gpio": gpio, "net": role})
        join(role, ("U1", pin_of[gpio]), *ends)

    for i, action in enumerate(buttons):
        ref = f"SW{i + 1}"
        components.append({"ref": ref, "partId": "switch"})
        signal(ref, free.pop(0), (ref, "1"))
        join("GND", (ref, "2"))
        bindings.append({"ref": ref, "event": "press", "action": action})
    for i, actions in enumerate(knobs):
        ref = f"ENC{i + 1}"
        components.append({"ref": ref, "partId": "knob"})
        for role, pin in (("A", "1"), ("B", "2"), ("SW", "4")):
            signal(f"{ref}_{role}", free.pop(0), (ref, pin))
        join("GND", (ref, "3"), (ref, "5"))
        bindings += [{"ref": ref, "event": e, "action": a} for e, a in actions.items()]
    for i, (mode, gpio) in enumerate(leds):
        ref, r = f"LED{i + 1}", f"R{i + 11}"
        components += [{"ref": ref, "partId": "led"}, {"ref": r, "partId": "resistor"}]
        signal(ref, gpio, (r, "1"))
        join(f"{ref}_A", (r, "2"), (ref, "2"))
        join("GND", (ref, "1"))
    if i2c:
        signal("I2C_SDA", i2c[1])
        signal("I2C_SCL", i2c[2])
    if display:
        components.append({"ref": "DS1", "partId": "display"})
        join("GND", ("DS1", "1")); join("+3V3", ("DS1", "2")); join("I2C_SCL", ("DS1", "3")); join("I2C_SDA", ("DS1", "4"))
    for i, _ in enumerate(sensors):
        ref = f"U{i + 2}"
        components.append({"ref": ref, "partId": "sensor"})
        join("I2C_SDA", (ref, "1")); join("I2C_SCL", (ref, "2")); join("+3V3", (ref, "3")); join("GND", (ref, "4"))
    if light is not None:
        ref = f"U{len(sensors) + 2}"
        components.append({"ref": ref, "partId": "sensor"})
        join("I2C_SDA", (ref, "1")); join("I2C_SCL", (ref, "2")); join("+3V3", (ref, "3")); join("GND", (ref, "4"))
    if buzzer is not None:
        parts["buzzer"] = part("buzzer", ["1", "2"], firmware={"params": {"toneHz": 4000}})
        components += [{"ref": "BZ1", "partId": "buzzer"}, {"ref": "R21", "partId": "resistor"}]
        signal("BZ1", buzzer, ("R21", "1"))
        join("BZ1_A", ("R21", "2"), ("BZ1", "1"))
        join("GND", ("BZ1", "2"))
    return {
        "parts": parts, "components": components, "nets": list(nets.values()),
        "firmware": {
            "platform": "rp2040", "sdkBoard": board, "usb": {"hid": hid, "productName": name}, "pins": pins, "bindings": bindings, "debounceMs": debounce,
            **({"i2c": {"instance": i2c[0], "hz": i2c[3]}} if i2c else {}),
            **({"display": {"ref": "DS1", "driver": "ssd1306", "width": 128, "height": 64, "address": 0x3C, "title": name[:16], **display}} if display else {}),
            "sensors": [{"ref": f"U{i + 2}", "driver": "sht4x", "address": a, "periodMs": 2000} for i, a in enumerate(sensors)]
            + ([{"ref": f"U{len(sensors) + 2}", "driver": "bh1750", "address": light, "periodMs": 1000}] if light is not None else []),
            **({"buzzer": {"ref": "BZ1", "toneHz": 4000, "beepMs": 60}} if buzzer is not None else {}),
            "leds": [{"ref": f"LED{i + 1}", "mode": m} for i, (m, _) in enumerate(leds)],
        },
    }


def media(usage: str) -> dict[str, str]:
    return {"type": "media", "usage": usage}


def key(name: str, *mods: str) -> dict[str, Any]:
    return {"type": "key", "key": name, "mods": list(mods)}


VOLUME = {"cw": media("volume_up"), "ccw": media("volume_down"), "press": media("mute")}
PAGES = {"cw": key("RIGHT"), "ccw": key("LEFT"), "press": {"type": "next_page"}}


def full_pico() -> Design:
    """The most of everything: 12 buttons, 2 knobs, 6 lights, a display and a sensor. That takes every GPIO on the header."""
    return make(
        "pico",
        [key("c", "ctrl"), key("v", "ctrl"), key("Z", "ctrl", "shift"), key("F13"), key("ENTER"), key("PAGEDOWN"), media("previous"), media("play_pause"), media("next"), {"type": "led_toggle", "ref": "LED4"}, {"type": "led_toggle", "ref": "LED1"}, {"type": "none"}],
        gpios=[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 21, 27, 28],
        knobs=[VOLUME, PAGES], leds=[("on", 16), ("breathe", 17), ("keypress", 18), ("toggle", 19), ("breathe", 22), ("keypress", 26)],
        sensors=[0x44], display={"title": "Studio console"}, i2c=(0, 0, 1, 400_000), name="Studio console",
    )


def twelve_keys() -> Design:
    return make("pico", [key(k) for k in "ABCDEF"] + [key(str(n), "alt") for n in range(1, 7)], gpios=[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 26, 27], knobs=[VOLUME, PAGES], detents=15, name="Twelve keys", debounce=20)


def small_xiao() -> Design:
    return make(
        "seeed_xiao_rp2040", [media("mute"), {"type": "next_page"}], gpios=[26, 27, 28, 29, 0], knobs=[VOLUME],
        leds=[("breathe", 1), ("toggle", 2)], sensors=[0x44], display={"height": 32, "address": 0x3D, "title": "Air"}, i2c=(1, 6, 7, 100_000), name="Air monitor",
    )


def silent() -> Design:
    """No keyboard: a room climate display that only shows a serial port to the computer."""
    return make("pico", [{"type": "next_page"}], gpios=[15], sensors=[0x44, 0x45], display={"title": "Room climate"}, i2c=(1, 26, 27, 1_000_000), hid=False, name="Room climate")


def light_meter() -> Design:
    """Room brightness on a display, no keyboard."""
    return make("pico", [{"type": "next_page"}], gpios=[15], light=0x23, display={"title": "Room light"}, i2c=(1, 26, 27, 400_000), hid=False, name="Room light")


def everything_new() -> Design:
    """Both sensors on one page, a buzzer next to a light on the neighbouring PWM slice, keys and a knob."""
    return make("pico", [media("mute"), key("C", "ctrl")], gpios=[2, 3, 4, 5, 6], knobs=[PAGES], leds=[("breathe", 16)], sensors=[0x44], light=0x5C, buzzer=18, display={"title": "Desk"}, i2c=(0, 0, 1, 400_000), name="Desk")


def beeping_keys() -> Design:
    return make("seeed_xiao_rp2040", [media("mute"), key("C", "ctrl")], gpios=[26, 27], buzzer=3, name="Beeping keys")


def changed(design: Design, **sections: Any) -> Design:
    d = copy.deepcopy(design)
    d["firmware"].update(copy.deepcopy(sections))
    return d


def number_pad() -> Design:
    """The shared fixture with a key matrix: 20 keys, a knob, a Shift key and one layer."""
    return json.loads(FIXTURE.with_name("number-pad.json" if FIXTURE.name == "desk.json" else "number-pad.design.json").read_text())


def room_display() -> Design:
    """The shared fixture with a screen, a climate sensor, a light sensor and a buzzer, as the engine laid it out."""
    return json.loads(FIXTURE.with_name("room-display.json" if FIXTURE.name == "desk.json" else "room-display.design.json").read_text())


def reversed_diode(design: Design, ref: str) -> Design:
    """The same design with one diode turned round on the board."""
    d = copy.deepcopy(design)
    for net in d["nets"]:
        for p in net["pins"]:
            if p["ref"] == ref:
                p["pin"] = "2" if p["pin"] == "1" else "1"
    return d
