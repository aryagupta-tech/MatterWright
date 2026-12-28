"""Synthetic designs for engine tests. Part data here is provisional and must never reach a release."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
FIXTURE = next(p for p in (Path(os.environ.get("MW_FIXTURE", "/nonexistent")), Path("/app/fixtures/desk-controller.design.json"), HERE.parents[1] / "common/fixtures/desk-controller.design.json") if p.is_file())


def pins(*rows: tuple[str, str, str]) -> list[dict[str, Any]]:
    return [{"number": n, "name": name, "type": t, "functions": []} for n, name, t in rows]


def part(pid: str, category: str, symbol: str, footprint: str, pin_rows: list[dict[str, Any]], body: tuple[float, ...], court: tuple[float, ...], electrical: dict[str, Any] | None = None, **extra: Any) -> dict[str, Any]:
    box = lambda t: dict(zip("xywhz", t))
    return {"id": pid, "status": "REVIEW_REQUIRED", "category": category, "manufacturer": "Synthetic", "mpn": pid.upper(), "name": pid.replace("-", " "), "description": "synthetic test part", "lifecycle": "unknown", "onBoard": True, "tags": [],
            "pins": pin_rows, "electrical": electrical or {}, "mechanical": {"body": box(body), "courtyard": box(court)}, "kicad": {"symbol": symbol, "footprint": footprint, "custom": False}, "assembly": "smd", "pricing": [], "alternatives": [], "evidence": [], "provenance": {}, "notes": [], **extra}


TWO = [("1", "1", "passive"), ("2", "2", "passive")]
XIAO_GPIO = {"1": 26, "2": 27, "3": 28, "4": 29, "5": 6, "6": 7, "7": 0, "8": 1, "9": 2, "10": 4, "11": 3}
PARTS = {
    "led-3mm": part("led-3mm", "led", "Device:LED", "LED_THT:LED_D3.0mm", pins(("1", "K", "passive"), ("2", "A", "passive")), (1.27, 0, 3.5, 3.5, 5), (1.27, 0, 5, 4.5), {"forwardVoltageV": 2.0, "currentMaxMa": 20}, value="Red"),
    "res-470": part("res-470", "resistor", "Device:R", "Resistor_SMD:R_0805_2012Metric", pins(*TWO), (0, 0, 2, 1.25, 0.6), (0, 0, 3.4, 2), {"resistanceOhm": 470, "toleranceRatio": 0.01}, value="470"),
    "res-2k2": part("res-2k2", "resistor", "Device:R", "Resistor_SMD:R_0805_2012Metric", pins(*TWO), (0, 0, 2, 1.25, 0.6), (0, 0, 3.4, 2), {"resistanceOhm": 2200, "toleranceRatio": 0.01}, value="2.2k"),
    "cap-100n": part("cap-100n", "capacitor", "Device:C", "Capacitor_SMD:C_0805_2012Metric", pins(*TWO), (0, 0, 2, 1.25, 1.25), (0, 0, 3.4, 2), {"capacitanceF": 1e-7}, value="100n"),
    "sht4x": part("sht4x", "sensor", "Sensor_Humidity:SHT4x", "Sensor_Humidity:Sensirion_DFN-4_1.5x1.5mm_P0.8mm_SHT4x_NoCentralPad", pins(("1", "SDA", "io"), ("2", "SCL", "input"), ("3", "VDD", "power_in"), ("4", "VSS", "ground")), (0, 0, 1.5, 1.5, 0.5), (0, 0, 2.5, 2.1),
                  {"supplyMinV": 1.08, "supplyMaxV": 3.6, "i2cAddresses": [0x44], "hasI2cPullups": False}),
    "synthetic-xiao": part("synthetic-xiao", "mcu-module", "Synthetic_Module:Synthetic_XIAO", "Synthetic_Module:Synthetic_XIAO",
                           [{"number": n, "name": f"GPIO{g}", "type": "io", "gpio": g, "functions": []} for n, g in XIAO_GPIO.items()] + pins(("12", "3V3", "power_out"), ("13", "GND", "ground"), ("14", "5V", "power_out")),
                           (7.62, 7.62, 17.8, 21, 4), (7.62, 7.62, 19, 22), {"ioVoltage": 3.3, "outputs3v3MaxMa": 500}),
}


def fixture() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text())


def blank(name: str, summary: str, width: float, height: float) -> dict[str, Any]:
    d = fixture()
    d["product"].update(name=name, summary=summary)
    d["components"], d["nets"], d["board"]["placements"] = [], [], []
    d["architecture"].update(blocks=[], interfaces=[])
    d["parts"] = {**{k: v for k, v in d["parts"].items()}, **copy.deepcopy(PARTS)}
    d["board"].update(widthMm=width, heightMm=height, mountingHoles=[])
    d["firmware"].update(pins=[], bindings=[], leds=[], sensors=[])
    d["firmware"].pop("display", None), d["firmware"].pop("i2c", None)
    return d


def put(d: dict[str, Any], ref: str, pid: str, block: str, x: float, y: float, rot: float = 0, label: str = "") -> None:
    p = d["parts"][pid]
    d["components"].append({"ref": ref, "partId": pid, "block": block, "value": p.get("value") or p["mpn"], **({"label": label} if label else {})})
    d["board"]["placements"].append({"ref": ref, "x": x, "y": y, "rotation": rot, "side": "top"})
    b = next((b for b in d["architecture"]["blocks"] if b["id"] == block), None)
    if b is None:
        kind, title = {"controller": ("controller", "Controller"), "buttons": ("button", "Buttons"), "lights": ("led", "Lights"), "sensor": ("env-sensor", "Temperature and humidity"), "display": ("display", "Display"), "knob": ("encoder", "Knob")}[block]
        b = {"id": block, "kind": kind, "module": "synthetic", "label": title, "refs": [], "satisfies": []}
        d["architecture"]["blocks"].append(b)
    b["refs"].append(ref)


def net(d: dict[str, Any], name: str, cls: str, *where: str) -> None:
    n = next((n for n in d["nets"] if n["name"] == name), None)
    if n is None:
        n = {"name": name, "class": cls, "pins": []}
        d["nets"].append(n)
    n["pins"] += [dict(zip(("ref", "pin"), w.split("."))) for w in where]


def finish(d: dict[str, Any]) -> dict[str, Any]:
    used = {c["partId"] for c in d["components"]}
    d["parts"] = {k: v for k, v in d["parts"].items() if k in used}
    return d


PICO_GND = [f"U1.{n}" for n in (3, 8, 13, 18, 23, 28, 33, 38)]


def desk() -> dict[str, Any]:
    """The shared fixture with the mounting hole moved off the controller's pads."""
    d = fixture()
    d["board"]["mountingHoles"][0].update(x=4, y=30)
    return d


def macropad(n: int) -> dict[str, Any]:
    """Pico with 1 to 9 keys."""
    cols = min(3, n)
    rows = -(-n // cols)
    w, h = 28 + max(2, cols) * 19.05 + 6, max(58, rows * 19.05 + 12)
    d = blank(f"Macropad {n}", f"{n} keys over USB", w, h)
    put(d, "U1", "raspberry-pi-pico", "controller", 3.5, 3.5)
    net(d, "GND", "ground", *PICO_GND)
    gpio = [1, 2, 4, 5, 6, 7, 9, 10, 11]
    for i in range(n):
        cx, cy = 28 + 9.525 + (i % cols) * 19.05, 9.525 + 4 + (i // cols) * 19.05
        put(d, f"SW{i + 1}", "cherry-mx-red", "buttons", cx + 2.54, cy - 5.08, label=f"Key {i + 1}")
        net(d, f"SW{i + 1}", "signal", f"U1.{gpio[i]}", f"SW{i + 1}.1")
        net(d, "GND", "ground", f"SW{i + 1}.2")
        d["firmware"]["pins"].append({"role": f"SW{i + 1}", "gpio": gpio[i], "net": f"SW{i + 1}"})
    d["board"]["mountingHoles"] = [{"x": x, "y": h - 4, "drillMm": 2.7, "keepoutMm": 6} for x in ((4, w - 4) if h > 62 else (w - 4,))]
    return finish(d)


def lamp() -> dict[str, Any]:
    """XIAO-sized controller, three LEDs with 0805 resistors, one button."""
    d = blank("Status light", "Three lights and a key", 64, 46)
    put(d, "U1", "synthetic-xiao", "controller", 10, 4)
    net(d, "GND", "ground", "U1.13")
    for i, name in enumerate(("Busy", "Away", "Free")):
        x = 33 + i * 11
        put(d, f"D{i + 1}", "led-3mm", "lights", x - 1.27, 8, label=name)
        put(d, f"R{i + 1}", "res-470", "lights", x, 16, 90)
        net(d, f"LED{i + 1}", "signal", f"U1.{i + 1}", f"R{i + 1}.1")
        net(d, f"LED{i + 1}_A", "signal", f"R{i + 1}.2", f"D{i + 1}.2")
        net(d, "GND", "ground", f"D{i + 1}.1")
    put(d, "SW1", "cherry-mx-red", "buttons", 46.54, 27.5, label="Next")
    net(d, "SW1", "signal", "U1.8", "SW1.1")
    net(d, "GND", "ground", "SW1.2")
    d["board"]["mountingHoles"] = [{"x": x, "y": 42, "drillMm": 2.7, "keepoutMm": 6} for x in (4, 60)]
    d["firmware"]["sdkBoard"] = "seeed_xiao_rp2040"
    return finish(d)


def monitor() -> dict[str, Any]:
    """Pico, OLED, SHT4x, 0805 passives."""
    d = blank("Room monitor", "Temperature and humidity on a small screen", 72, 62)
    put(d, "U1", "raspberry-pi-pico", "controller", 3.5, 3.5)
    put(d, "DS1", "oled-096-i2c", "display", 40, 9)
    put(d, "R1", "res-2k2", "display", 30, 14, 90)
    put(d, "R2", "res-2k2", "display", 33, 14, 90)
    put(d, "U2", "sht4x", "sensor", 62, 52)
    put(d, "C1", "cap-100n", "sensor", 57, 52, 90)
    net(d, "GND", "ground", *PICO_GND, "DS1.1", "U2.4", "C1.2")
    net(d, "+3V3", "power", "U1.36", "DS1.2", "R1.1", "R2.1", "U2.3", "C1.1")
    net(d, "I2C_SDA", "i2c", "U1.21", "DS1.4", "R1.2", "U2.1")
    net(d, "I2C_SCL", "i2c", "U1.22", "DS1.3", "R2.2", "U2.2")
    d["architecture"]["interfaces"] = [{"id": "i2c0", "type": "i2c", "nets": ["I2C_SDA", "I2C_SCL"], "controllerRef": "U1", "params": {"hz": 400000}}]
    d["board"]["mountingHoles"] = [{"x": 68, "y": 4, "drillMm": 2.7, "keepoutMm": 6}, {"x": 68, "y": 58, "drillMm": 2.7, "keepoutMm": 6}]
    return finish(d)


def number_pad() -> dict[str, Any]:
    """The shared fixture with a key matrix, as the engine laid it out."""
    return json.loads((FIXTURE.parent / "number-pad.design.json").read_text())


def room_display() -> dict[str, Any]:
    """The shared fixture with a light sensor module, a climate sensor and a buzzer, as the engine laid it out."""
    return json.loads((FIXTURE.parent / "room-display.design.json").read_text())


def room_monitor() -> dict[str, Any]:
    """The router has to narrow a supply track here; by itself it went below the board's own limit."""
    return json.loads((FIXTURE.parent / "room-monitor.design.json").read_text())


ALL = {"number_pad": number_pad, "room_display": room_display, "room_monitor": room_monitor, "desk": desk, "macropad1": lambda: macropad(1), "macropad9": lambda: macropad(9), "lamp": lamp, "monitor": monitor}
