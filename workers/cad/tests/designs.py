"""Synthetic test designs. Dimensions are test inputs, not catalog facts."""
from __future__ import annotations

import copy
import json
import math
import os
from pathlib import Path
from typing import Any

FIXTURES = Path(os.environ.get("MW_FIXTURES", Path(__file__).parents[2] / "common/fixtures"))
BASE = json.loads((FIXTURES / "desk-controller.design.json").read_text())


def part(pid: str, category: str, body: tuple, court: tuple | None = None, opening: tuple | None = None, connector: dict | None = None, footprint: str = "", **mech: Any) -> dict:
    x, y, w, h, z = body
    m: dict[str, Any] = {"body": dict(x=x, y=y, w=w, h=h, z=z), "courtyard": dict(zip("xywh", court or (x, y, w + 0.5, h + 0.5))), **mech}
    if opening:
        m["panelOpening"] = dict(zip(("shape", "x", "y", "w", "h", "purpose"), opening))
    if connector:
        m["edgeConnector"] = connector
    return {"id": pid, "category": category, "onBoard": True, "mechanical": m, "kicad": {"symbol": "", "footprint": footprint, "custom": False}}


PARTS = {p["id"]: p for p in [
    part("raspberry-pi-pico", "mcu-module", (8.89, 24.13, 21, 51, 3.7), connector=dict(dir="up", x=8.89, y=-2.67, w=8, h=2.7, zCenter=2.35)),
    part("xiao-rp2040", "mcu-module", (7.62, 7.62, 17.8, 21, 4.4), connector=dict(dir="up", x=7.62, y=-4.4, w=9, h=3.3, zCenter=2.8)),
    part("cherry-mx-red", "switch", (-2.54, 5.08, 15.6, 15.6, 11.6), (-2.54, 5.08, 19.05, 19.05), ("rect", -2.54, 5.08, 14, 14, "keycap"), panelZ=5),
    part("tact-6x6-5mm", "switch", (3.25, 2.25, 6, 6, 5.0), (3.25, 2.25, 8, 7), ("circle", 3.25, 2.25, 3.5, 3.5, "keycap")),
    part("alps-ec11e", "encoder", (7.5, 2.5, 12, 13.2, 6.5), (7.5, 2.5, 18, 17), ("circle", 7.5, 2.5, 7.4, 7.4, "shaft"), footprint="Rotary_Encoder:RotaryEncoder_Alps_EC11E-Switch_Vertical_H20mm", accessoryDiameter=16),
    part("oled-096-i2c", "display", (3.81, 12.4, 27.3, 27.8, 7.5), (3.81, 12.4, 28, 29), ("rect", 3.81, 13, 23, 12, "screen")),
    part("res-4k7-axial", "resistor", (5.08, 0, 6.3, 2.5, 2.5), (5.08, 0, 12.4, 3), footprint="Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal"),
    part("led-3mm", "led", (1.27, 0, 3.8, 3.8, 5.3), None, ("circle", 1.27, 0, 3, 3, "light")),
    part("led-5mm", "led", (1.27, 0, 5.8, 5.8, 8.6), None, ("circle", 1.27, 0, 5, 5, "light")),
    part("sht4x-breakout", "sensor", (0, 0, 10, 10, 2.6), None, ("rect", 0, 0, 6, 6, "vent")),
]}


def at(pid: str, cx: float, cy: float, rot: float = 0) -> dict[str, float]:
    """Anchor that puts the body centre at (cx, cy) on the board."""
    b = PARTS[pid]["mechanical"]["body"]
    a = math.radians(rot)
    c, s = round(math.cos(a), 12), round(math.sin(a), 12)
    return {"x": round(cx - (b["x"] * c + b["y"] * s), 4), "y": round(cy - (-b["x"] * s + b["y"] * c), 4), "rotation": rot, "side": "top"}


def make(w: float, h: float, comps: list[tuple], holes: list[tuple] | None = None, parts: dict | None = None, **mech: Any) -> dict[str, Any]:
    d = copy.deepcopy(BASE)
    lib = copy.deepcopy({**PARTS, **(parts or {})})
    holes = holes or [(4, 4), (w - 4, 4), (4, h - 4), (w - 4, h - 4)]
    d["board"].update(widthMm=w, heightMm=h, mountingHoles=[dict(x=x, y=y, drillMm=2.7, keepoutMm=6.4) for x, y in holes],
                      placements=[{"ref": c[0], **at(c[1], *c[2:5])} for c in comps])
    d["components"] = [{"ref": c[0], "partId": c[1], "block": "b", "value": c[5] if len(c) > 5 else "", "label": c[6] if len(c) > 6 else c[0]} for c in comps]
    d["parts"] = {c[1]: lib[c[1]] for c in comps}
    d["mechanical"].update(dict(boardClearanceMm=0.8, cornerRadiusMm=6), **mech)
    d["mechanical"]["process"]["minWallMm"] = 1.6
    return d


def desk(**mech: Any) -> dict[str, Any]:
    """Four keys, knob and display: the reference desk controller."""
    keys = [(f"SW{i + 1}", "cherry-mx-red", 40.5 + 19.05 * i, 43, 0, "MX", n) for i, n in enumerate(("Mute", "Play", "Back", "Next"))]
    return make(115.5, 57, [("U1", "raspberry-pi-pico", 19.5, 26.8, 0, "Pico"), *keys, ("ENC1", "alps-ec11e", 92, 17, 0, "EC11", "Volume"), ("DS1", "oled-096-i2c", 52, 17, 0, "SSD1306", "Display"),
                             ("R1", "res-4k7-axial", 76, 10, 90, "4.7k"), ("R2", "res-4k7-axial", 80, 10, 90, "4.7k")], **mech)


def keypad(**mech: Any) -> dict[str, Any]:
    """Two by three keys with a XIAO at the rear."""
    keys = [(f"SW{r * 3 + c + 1}", "cherry-mx-red", 20 + 19.05 * c, 38 + 19.05 * r, 0, "MX") for r in range(2) for c in range(3)]
    return make(78, 72, [("U1", "xiao-rp2040", 39, 10.6, 0, "XIAO"), *keys], **mech)


def monitor(**mech: Any) -> dict[str, Any]:
    """Small climate display: screen, sensor, LED."""
    return make(80, 60, [("U1", "xiao-rp2040", 20, 10.6, 0, "XIAO"), ("DS1", "oled-096-i2c", 30, 40, 0, "SSD1306"), ("U2", "sht4x-breakout", 62, 40, 0, "SHT40"), ("D1", "led-3mm", 62, 18, 0, "red")], **mech)


def tacts(**mech: Any) -> dict[str, Any]:
    keys = [(f"SW{i + 1}", "tact-6x6-5mm", 16 + 16 * i, 40, 0, "Tact") for i in range(3)]
    return make(64, 52, [("U1", "xiao-rp2040", 32, 10.6, 0, "XIAO"), *keys, ("D1", "led-5mm", 52, 22, 0, "red")], **mech)


def tiny(**mech: Any) -> dict[str, Any]:
    return make(40, 40, [("U1", "xiao-rp2040", 20, 10.6, 0, "XIAO"), ("D1", "led-5mm", 20, 30, 0, "red")], **mech)


def large(**mech: Any) -> dict[str, Any]:
    keys = [(f"SW{r * 7 + c + 1}", "cherry-mx-red", 22 + 19.05 * c, 66 + 19.05 * r, 0, "MX") for r in range(2) for c in range(7)]
    return make(160, 100, [("U1", "raspberry-pi-pico", 24, 26.8, 0, "Pico"), *keys, ("DS1", "oled-096-i2c", 80, 22, 0, "SSD1306"), ("ENC1", "alps-ec11e", 125, 25, 0, "EC11")],
                holes=[(4, 4), (156, 4), (4, 96), (156, 96), (80, 4), (45, 30)], **mech)


def number_pad(**mech: Any) -> dict[str, Any]:
    """The shared keyboard fixture, as the engine laid it out: a key matrix with a separate key plate."""
    d = json.loads((Path(__file__).resolve().parents[2] / "common/fixtures/number-pad.design.json").read_text())
    d["mechanical"].update(mech)
    return d


def room_display(**mech: Any) -> dict[str, Any]:
    """The shared fixture with a light sensor module and a buzzer, as the engine laid it out."""
    d = json.loads((Path(__file__).resolve().parents[2] / "common/fixtures/room-display.design.json").read_text())
    d["mechanical"].update(mech)
    return d


DESIGNS = {"number_pad": number_pad, "room_display": room_display, "desk": desk, "keypad": keypad, "monitor": monitor, "tacts": tacts, "tiny": tiny, "large": large}
STYLES = {"soft": dict(style="soft", cornerRadiusMm=8, tiltDeg=0), "crisp": dict(style="crisp", cornerRadiusMm=3, tiltDeg=0), "wedge": dict(style="wedge", cornerRadiusMm=6, tiltDeg=6),
          "tray": dict(style="tray", cornerRadiusMm=6, tiltDeg=0), "ribbed": dict(style="ribbed", cornerRadiusMm=6, tiltDeg=0)}
