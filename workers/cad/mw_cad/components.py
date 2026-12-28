"""Parametric component bodies for the assembly model.

Outlines and heights come from the part's mechanical data. Details inside that
envelope (chips, connector shells, knurls) are illustrative, never vendor CAD.
Everything is modelled around the body centre with z = 0 on the PCB top face
and y pointing away from the user before the placement rotation is applied.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

from .enclosure import cone, cylinder, outline, prism
from .kernel import cq
from .layout import CAP_BELOW_HOUSING, CAP_H, CAP_W, KNOB_GAP, Item, Plan, shaft_of

V = cq.Vector

# Fixed neutral palette. `body`, `base` and `accent` are the names the studio recolours; the
# design's own colours are deliberately not read here, so a recolour never needs a rebuild.
PALETTE: dict[str, tuple[str, float, float]] = {        # colour, metallic, roughness
    "body": ("#e2dfd8", 0.0, 0.62), "base": ("#393b3e", 0.0, 0.7), "accent": ("#c4573c", 0.0, 0.48),
    "keycap": ("#3b3c40", 0.0, 0.58), "pcb": ("#123c2e", 0.0, 0.42), "fr4": ("#b9a878", 0.0, 0.8), "gold": ("#d9b45b", 1.0, 0.3),
    "steel": ("#c9ccd0", 1.0, 0.34), "tin": ("#aeb2b5", 1.0, 0.5), "plastic_black": ("#17181a", 0.0, 0.5), "plastic_white": ("#eceae4", 0.0, 0.5),
    "chip": ("#202124", 0.0, 0.4), "glass": ("#07080a", 0.0, 0.06), "screen": ("#020304", 0.0, 0.15), "module": ("#14532d", 0.0, 0.45),
    "module_dark": ("#16181d", 0.0, 0.45), "stem_red": ("#c4232b", 0.0, 0.45), "stem_brown": ("#7a4b2a", 0.0, 0.45), "stem_blue": ("#2b6cb8", 0.0, 0.45),
    "resistor": ("#cfae7c", 0.0, 0.6), "band_black": ("#1a1a1a", 0.0, 0.6), "band_brown": ("#6b3a1e", 0.0, 0.6), "band_red": ("#c0261f", 0.0, 0.6),
    "band_orange": ("#e07b1c", 0.0, 0.6), "band_yellow": ("#e6c21f", 0.0, 0.6), "band_green": ("#2f8f3a", 0.0, 0.6), "band_blue": ("#2559b5", 0.0, 0.6),
    "band_violet": ("#7a3fa0", 0.0, 0.6), "band_grey": ("#8a8a8a", 0.0, 0.6), "band_white": ("#f0f0f0", 0.0, 0.6), "band_gold": ("#c79a3a", 0.8, 0.4),
    "lens_red": ("#ff3b30", 0.0, 0.2), "lens_green": ("#34d058", 0.0, 0.2), "lens_blue": ("#3b82f6", 0.0, 0.2), "lens_yellow": ("#facc15", 0.0, 0.2), "lens_white": ("#f4f6fb", 0.0, 0.2),
}
SEE_THROUGH = {k: 0.82 for k in PALETTE if k.startswith("lens_")}


def _linear(hex_: str) -> list[float]:
    out = []
    for i in (1, 3, 5):
        c = int(hex_[i:i + 2], 16) / 255
        out.append(round(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4, 5))
    return out


def gltf_materials(used: list[str]) -> list[dict]:
    out = []
    for name in used:
        colour, metal, rough = PALETTE[name]
        m: dict = {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*_linear(colour), SEE_THROUGH.get(name, 1.0)], "metallicFactor": metal, "roughnessFactor": rough}}
        if name in SEE_THROUGH:
            m["alphaMode"] = "BLEND"
        out.append(m)
    return out


@dataclass
class Body:
    """One named item: solids with materials, in the mechanical frame relative to `origin`."""
    name: str
    kind: str
    label: str
    ref: str = ""
    part_id: str = ""
    origin: tuple[float, float, float] = (0, 0, 0)
    solids: list[tuple[cq.Shape, str]] = field(default_factory=list)
    quad: tuple[float, float, float] | None = None      # width, height, rotation of a flat textured face
    mesh_key: str = ""
    layer: float = 0.0                                  # exploded-view offset along the board normal, in steps
    modelled: str = "parametric shape from the part's mechanical data, not vendor CAD"


def box(x: float, y: float, w: float, h: float, z0: float, z1: float, r: float = 0.0) -> cq.Solid:
    return prism(outline(x, y, w, h, r, z0, False), z1 - z0)


def loft(sections: list[tuple[float, float, float, float, float]], ruled: bool = False) -> cq.Solid:
    """sections: width, depth, corner radius, y shift, z"""
    return cq.Solid.makeLoft([outline(0, s, w, h, r, z, False) for w, h, r, s, z in sections], ruled)


def top_edges(s: cq.Shape, z: float) -> list[cq.Edge]:
    return [e for e in s.Edges() if e.BoundingBox().zmin > z - 1e-3]


def _usb(i: Item, depth: float, corner: float) -> list[tuple[cq.Shape, str]]:
    """Connector shell placed from the part's own connector data."""
    e, b = i.mech.get("edgeConnector"), i.mech["body"]
    if not e or e["dir"] != "up":
        return []
    x, y = e["x"] - b["x"], b["y"] - e["y"]
    shell = box(x, 0, e["w"], e["h"], 0, depth, corner)         # modelled upright, then laid down
    shell = shell.cut(box(x, 0, e["w"] - 0.7, e["h"] - 0.7, depth - 3.5, depth + 1, max(corner - 0.35, 0)))
    tongue = box(x, 0, e["w"] * 0.62, 0.7, depth - 4, depth - 0.8)
    lay = lambda s: s.rotate(V(0, 0, 0), V(1, 0, 0), -90).translate(V(0, y - depth, e["zCenter"]))      # noqa: E731
    return [(lay(shell), "steel"), (lay(tongue), "plastic_black")]


def _pico(i: Item) -> list[tuple[cq.Shape, str]]:
    w, h, z = i.mech["body"]["w"], i.mech["body"]["h"], i.body_z
    pcb0 = max(0.0, z - 3.73)
    out: list[tuple[cq.Shape, str]] = []
    if pcb0 > 0.5:
        for sx in (-1, 1):
            out.append((box(sx * 8.89, 0, 2.5, h - 0.6, 0, pcb0), "plastic_black"))
    board = box(0, 0, w, h, pcb0, pcb0 + 1.0, 0.6)
    p = pcb0 + 1.0
    pads = [box(sx * (w / 2 - 0.85), 24.13 - 2.54 * k, 1.7, 1.6, pcb0 + 0.02, p + 0.04) for k in range(20) for sx in (-1, 1)] if h > 50 else []
    out += [(board.cut(*pads) if pads else board, "module")]
    if pads:
        out.append((cq.Compound.makeCompound(pads), "gold"))
    out += _usb(i, 5.6, 0.7)
    out += [(box(0, 0.8, 7, 7, p, p + 0.9), "chip"), (box(-3.6, 12.3, 5, 4, p, p + 0.8), "chip"), (box(3.4, 12.4, 3, 3, p, p + 0.9), "chip"),
            (box(-6.1, 6.3, 3.4, 4.2, p, p + 0.8), "steel"), (cylinder(-6.1, 6.3, 1.1, p + 0.8, p + 1.5), "plastic_white"), (box(4.6, -8, 3.2, 2.5, p, p + 0.7), "steel")]
    return out


def _xiao(i: Item) -> list[tuple[cq.Shape, str]]:
    w, h, z = i.mech["body"]["w"], i.mech["body"]["h"], i.body_z
    pcb0 = max(0.0, z - 4.41)
    top = pcb0 + 1.2
    out: list[tuple[cq.Shape, str]] = []
    if pcb0 > 0.5:
        out += [(box(sx * 7.62, 0, 2.5, min(17.6, h - 0.5), 0, pcb0), "plastic_black") for sx in (-1, 1)]
    pads = [box(sx * (w / 2 - 0.9), 7.62 - 2.54 * k, 1.8, 1.7, pcb0 + 0.02, top + 0.04) for k in range(7) for sx in (-1, 1)]
    out += [(box(0, 0, w, h, pcb0, top, 1.8).cut(*pads), "module_dark"), (cq.Compound.makeCompound(pads), "gold"),
            *_usb(i, 7.3, 1.2), (box(0, -1.2, 7, 7, top, top + 0.9), "chip"), (box(4.6, -7.4, 2, 3, top, top + 0.6), "chip"),
            (box(-5.6, 5.3, 2.4, 3, top, top + 1), "steel"), (box(5.6, 5.3, 2.4, 3, top, top + 1), "steel")]
    return out


def _module(i: Item) -> list[tuple[cq.Shape, str]]:
    """Any controller module that states its header rows and its own circuit board."""
    b, rows, carrier = i.mech["body"], i.mech["headerRows"], i.mech["carrier"]
    w, h, n, pitch = b["w"], b["h"], rows["perRow"], rows["pitch"]
    z0, top = carrier["z"], carrier["z"] + carrier["thickness"]
    middle = b["y"] - rows["y"] - pitch * (n - 1) / 2
    out: list[tuple[cq.Shape, str]] = []
    if z0 > 0.5:
        out += [(box(sx * rows["x"] - b["x"], middle, 2.5, pitch * n - 0.1, 0, z0), "plastic_black") for sx in (-1, 1)]
    pads = [cylinder(sx * rows["x"] - b["x"], b["y"] - rows["y"] - pitch * k, 0.8, z0 + 0.02, top + 0.04) for k in range(n) for sx in (-1, 1)]
    out += [(box(0, 0, w, h, z0, top, 0.8).cut(*pads), "module_dark"), (cq.Compound.makeCompound(pads), "gold")]
    out += _usb(i, 7.3, 1.2)
    side = min(7.0, w - 9)
    return [*out, (box(0, -h * 0.08, side, side, top, top + 0.9), "chip")]


def _mx(i: Item) -> list[tuple[cq.Shape, str]]:
    z, w = i.body_z, i.mech["body"]["w"]
    lower = box(0, 0, 14, 14, 0, 5.0, 0.6)
    flange = box(0, 0, w, w, 5.0, 6.0, 0.8)
    upper = loft([(14.6, 14.6, 1.2, 0, 6.0), (11.2, 10.6, 1.4, 0, z)], True)
    stem = "stem_blue" if "blue" in i.part_id else "stem_brown" if "brown" in i.part_id else "stem_red"
    cross = box(0, 0, 4.0, 1.2, z, z + 3.6).fuse(box(0, 0, 1.2, 4.0, z, z + 3.6))
    return [(lower.fuse(flange), "plastic_black"), (upper, "plastic_black"), (box(0, 0, 7, 5.4, z, z + 0.5, 0.5).fuse(cross), stem)]


def _tact(i: Item) -> list[tuple[cq.Shape, str]]:
    b = i.mech["body"]
    h = i.body_z * 0.59             # housing below the plunger, about right for 6 and 12 mm switches
    d = min(3.8, b["w"] * 0.55)
    cover = box(0, 0, b["w"] - 0.4, b["h"] - 0.4, h - 0.4, h, 0.3)
    studs = [cylinder(sx * (b["w"] / 2 - 0.9), sy * (b["h"] / 2 - 0.9), 0.45, h - 0.1, h + 0.12) for sx in (-1, 1) for sy in (-1, 1)]
    return [(box(0, 0, b["w"], b["h"], 0, h - 0.4, 0.3), "plastic_black"), (cover, "steel"), (cq.Compound.makeCompound(studs), "plastic_black"), (cylinder(0, 0, d / 2, h, i.body_z), "plastic_black")]


def _encoder(i: Item) -> list[tuple[cq.Shape, str]]:
    b = i.mech["body"]
    housing, top, _ = shaft_of(i)
    o = i.mech.get("panelOpening") or b
    x, y = o["x"] - b["x"], b["y"] - o["y"]
    shaft = cylinder(x, y, 3.0, housing, top - 0.01)
    flat = cq.Solid.makeBox(8, 4, 7, V(x - 4, y + 1.5, top - 7))
    bush = min(housing + 7, top - 6)
    return [(box(0, 0, b["w"], b["h"], 0, 1.8, 0.3), "plastic_black"), (box(0, 0, b["w"] - 0.1, b["h"] - 0.6, 1.8, housing, 0.4), "tin"), (cylinder(x, y, 3.45, housing, bush), "tin"), (shaft.cut(flat), "steel")]


def _oled(i: Item) -> list[tuple[cq.Shape, str]]:
    b, z = i.mech["body"], i.body_z
    glass, pcb = 1.5, 1.2
    p0 = z - glass - pcb
    w, h = b["w"], b["h"]
    holes = [cylinder(sx * (w / 2 - 2.2), sy * (h / 2 - 2.2), 1.0, p0 - 1, p0 + 3) for sx in (-1, 1) for sy in (-1, 1)]
    out: list[tuple[cq.Shape, str]] = [(box(0, 0, w, h, p0, p0 + pcb, 1.0).cut(*holes), "module_dark")]
    o = i.mech.get("panelOpening") or b
    gh = min(h - 6.5, o["h"] + 7.0)
    out.append((box(0, max(-h / 2 + gh / 2 + 1.2, min(h / 2 - gh / 2 - 1.2, b["y"] - o["y"] - 2.0)), min(w - 0.4, o["w"] + 4), gh, p0 + pcb, z, 0.3), "glass"))
    row = b["y"]                                        # the header sits at the footprint anchor
    if abs(row) < h / 2 and p0 > 1:
        n = max(4, round(2 * b["x"] / 2.54) + 1)        # pins run from the anchor to the mirrored position
        out.append((box(-b["x"] + 1.27 * (n - 1), row, 2.54 * n, 2.5, 0, min(p0, 2.54)), "plastic_black"))
        out.append((cq.Compound.makeCompound([box(-b["x"] + 2.54 * k, row, 0.64, 0.64, 0.01, z - 0.4) for k in range(n)]), "gold"))
    return out


DIGITS = ["black", "brown", "red", "orange", "yellow", "green", "blue", "violet", "grey", "white"]


def _bands(value: str) -> list[str]:
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*([kKmMrR]?)\D*", value)
    if not m or float(m.group(1)) <= 0:
        return []
    ohm = float(m.group(1)) * {"k": 1e3, "m": 1e6}.get(m.group(2).lower(), 1)
    exp = math.floor(math.log10(ohm) + 1e-9) - 1
    two = round(ohm / 10 ** exp)
    if exp < 0 or not 10 <= two <= 99:
        return []
    return [f"band_{DIGITS[two // 10]}", f"band_{DIGITS[two % 10]}", f"band_{DIGITS[exp]}", "band_gold"]


def _axial(i: Item) -> list[tuple[cq.Shape, str]]:
    b = i.mech["body"]
    L, r = b["w"], min(b["h"], i.body_z) / 2
    X = V(1, 0, 0)
    turn = lambda x, rad, ln: cq.Solid.makeCylinder(rad, ln, V(x, 0, r), X)      # noqa: E731
    body = turn(-L / 2, r * 0.86, L).fuse(turn(-L / 2, r, L * 0.24), turn(L / 2 - L * 0.24, r, L * 0.24))
    out: list[tuple[cq.Shape, str]] = [(body, "resistor")]
    for k, band in enumerate(_bands(i.value)):
        x = (-0.36, -0.15, 0.02, 0.3)[k] * L
        out.append((turn(x, (r if k in (0, 3) else r * 0.86) + 0.02, 0.09 * L), band))
    m = re.search(r"_P(\d+(?:\.\d+)?)mm", i.footprint)
    half = float(m.group(1)) / 2 if m else L / 2 + 2
    if half > L / 2 + 0.3:
        leads = [turn(-half, 0.3, half - L / 2 + 0.1), turn(L / 2 - 0.1, 0.3, half - L / 2 + 0.1)] + [cylinder(s * half, 0, 0.3, 0, r + 0.29) for s in (-1, 1)]
        out.append((cq.Compound.makeCompound(leads), "tin"))
    return out


def _sensor(i: Item) -> list[tuple[cq.Shape, str]]:
    b, z = i.mech["body"], i.body_z
    if min(b["w"], b["h"]) < 5:
        return [(box(0, 0, b["w"], b["h"], 0, z, 0.1), "chip"), (cylinder(0, 0, min(b["w"], b["h"]) * 0.22, z - 0.05, z + 0.01), "plastic_white")]
    chip = 0.9 if z > 1.5 else z * 0.5
    o = i.mech.get("panelOpening")
    x, y = (o["x"] - b["x"], b["y"] - o["y"]) if o else (0, 0)
    out: list[tuple[cq.Shape, str]] = [(box(0, 0, b["w"], b["h"], z - chip - min(1.0, z - chip), z - chip, 0.8), "module_dark"), (box(x, y, 1.6, 1.6, z - chip, z), "chip"), (cylinder(x, y, 0.4, z - 0.02, z + 0.01), "plastic_white")]
    if z - chip > 1.4:
        out.append((box(0, 0, b["w"] - 1, 2.4, 0, z - chip - 1.0), "plastic_black"))
    return out


def _buzzer(i: Item) -> list[tuple[cq.Shape, str]]:
    """Round piezo case with its sound hole. The catalog gives no hole size, so this one is only drawn."""
    b, z = i.mech["body"], i.body_z
    r = min(b["w"], b["h"]) / 2
    return [(cylinder(0, 0, r, 0, z).cut(cylinder(0, 0, r * 0.2, z - 1.0, z + 1)), "plastic_black")]


def _chip(i: Item) -> list[tuple[cq.Shape, str]]:
    b, z = i.mech["body"], i.body_z
    end = b["w"] * 0.2
    ends = cq.Compound.makeCompound([box(s * (b["w"] - end) / 2, 0, end, b["h"], 0, z) for s in (-1, 1)])
    return [(box(0, 0, b["w"] - 2 * end, b["h"] - 0.04, 0, z - 0.02), "chip" if i.category == "resistor" else "resistor"), (ends, "tin")]


def _generic(i: Item) -> list[tuple[cq.Shape, str]]:
    b = i.mech["body"]
    r = min(b["w"], b["h"]) * (0.48 if i.category == "capacitor" else 0.08)
    return [(box(0, 0, b["w"], b["h"], 0, i.body_z, r), "resistor" if i.category == "capacitor" else "plastic_black")]


def _led(i: Item) -> tuple[list[tuple[cq.Shape, str]], list[tuple[cq.Shape, str]]]:
    b, z = i.mech["body"], i.body_z
    o = i.mech.get("panelOpening") or b
    r = min(o["w"], b["w"]) / 2
    colour = next((c for c in ("red", "green", "blue", "yellow", "white") if c in f"{i.value} {i.part_id}".lower()), "white")
    if z < 2.5:             # surface-mount package: white frame, flat window
        return [(box(0, 0, b["w"], b["h"], 0, z - 0.05, 0.2), "plastic_white")], [(cylinder(0, 0, r, z - 0.05, z), f"lens_{colour}")]
    dome = cylinder(0, 0, r, 0.6, z - r).fuse(cq.Solid.makeSphere(r, V(0, 0, 0), V(0, 0, 1), 0, 90, 360).translate(V(0, 0, z - r)), cylinder(0, 0, min(b["w"], b["h"]) / 2, 0.6, 1.6))
    legs = [box(s * 1.27, 0, 0.5, 0.5, 0, 0.6) for s in (-1, 1)] + [box(-0.7, 0, 0.9, 0.5, 0.65, z - r - 0.4), box(0.6, 0, 0.6, 0.5, 0.65, z - r - 0.1)]
    return [(cq.Compound.makeCompound(legs), "tin")], [(dome, f"lens_{colour}")]


def _keycap(w: float, h: float, z: float) -> cq.Shape:
    """Low sculpted 1u cap: tapered sides, cylindrical dish, soft top edge, hollow underneath."""
    tw, th = w - 4.6, h - 4.0
    cap = loft([(w, h, 1.2, 0, 0), (tw, th, 2.4, 0.7, z)], True)
    dish = cq.Solid.makeCylinder(24, 60, V(0, -30, z + 24 - 1.0), V(0, 1, 0))
    cap = cap.cut(dish)
    try:
        cap = cap.fillet(0.8, [e for e in cap.Edges() if e.BoundingBox().zmin > z - 1.3])
    except Exception:       # a sharper cap is still a correct envelope
        pass
    hollow = loft([(w - 2.6, h - 2.6, 1.0, 0, -0.5), (tw - 1.0, th - 1.0, 1.6, 0.5, z - 2.4)], True)
    post = cylinder(0, 0, 2.75, 0.6, z - 2.2).cut(box(0, 0, 4.1, 1.3, 0, 4.4), box(0, 0, 1.3, 4.1, 0, 4.4))
    return cap.cut(hollow).fuse(post)


def _knob(d: float, h: float) -> list[tuple[cq.Shape, str]]:
    """Turned knob: plain foot, fine knurl, bright shoulder, shallow dish with an inlaid pointer line that runs over the edge."""
    r, n = d / 2, max(28, int(round(d * 2.4)))
    core = cylinder(0, 0, r - 0.45, 0, h)
    core = core.fillet(min(1.4, h * 0.14), top_edges(core, h))
    band = cylinder(0, 0, r, 1.4, h - 2.6)
    band = band.chamfer(0.35, None, [e for e in band.Edges() if e.geomType() == "CIRCLE"])
    grooves = [cylinder(math.cos(2 * math.pi * k / n) * (r + 0.28), math.sin(2 * math.pi * k / n) * (r + 0.28), 0.62, 1, h - 2) for k in range(n)]
    foot = cylinder(0, 0, r, 0, 0.9)
    foot = foot.chamfer(0.25, None, [e for e in foot.Edges() if e.geomType() == "CIRCLE"])
    knob = core.fuse(band.cut(*grooves), foot)
    dish = cq.Solid.makeSphere(r * 4, V(0, 0, 0), V(0, 0, 1), -90, 90, 360).translate(V(0, 0, h + r * 4 - 0.5))
    rim = cylinder(0, 0, r - 2.2, h - 2, h + 1)
    bore = cylinder(0, 0, 3.05, -1, h - 1.6)
    knob = knob.cut(dish.intersect(rim), bore)
    # Points away from the user, like a knob at rest.
    slot = box(0, r * 0.66, 1.2, r * 0.7, h - 2.4, h + 1)
    inlay = knob.intersect(slot).translate(V(0, -0.12, -0.12)).intersect(slot)
    return [(knob.cut(slot), "accent"), (inlay, "base")]


def _screw(p: Plan) -> list[tuple[cq.Shape, str]]:
    f = p.mech["fastener"]
    r, hr, hh = f["screwDiameterMm"] / 2, f["headDiameterMm"] / 2, f["headHeightMm"]
    head = cylinder(0, 0, hr - 0.05, -hh, 0)
    head = head.fillet(min(0.7, hh * 0.4), [e for e in head.Edges() if e.BoundingBox().zmax < -hh + 1e-3])
    slot = box(0, 0, hr * 1.1, 0.7, -hh - 1, -hh * 0.45).fuse(box(0, 0, 0.7, hr * 1.1, -hh - 1, -hh * 0.45))
    core = r * 0.82
    threads = [cone(0, 0, core, r, z, z + 0.3).fuse(cone(0, 0, r, core, z + 0.3, z + 0.6)) for z in [0.6 + 0.75 * k for k in range(int((f["lengthMm"] - 1.8) / 0.75))]]
    shank = cylinder(0, 0, core, -0.1, f["lengthMm"] - 0.8).fuse(cone(0, 0, core, 0.3, f["lengthMm"] - 0.8, f["lengthMm"]))
    return [(head.cut(slot).fuse(shank, *threads), "steel")]


def bodies(p: Plan) -> list[Body]:
    """Every item except the two shells, in a stable order."""
    out: list[Body] = []
    cx, cy = p.center
    board = prism(outline(cx, cy, p.W, p.H, p.board_r, -p.t, False), p.t).cut(*[cylinder(h["x"], -h["y"], h["drillMm"] / 2, -p.t - 1, 1) for h in p.holes])
    out.append(Body("pcb", "board", "Circuit board", solids=[(board.translate(V(-cx, -cy, 0)), "pcb")], origin=(cx, cy, 0), modelled="board outline, thickness and mounting holes from the design"))
    made: dict[str, tuple[list[tuple[cq.Shape, str]], list[tuple[cq.Shape, str]] | None]] = {}
    caps: dict[str, list[tuple[cq.Shape, str]]] = {}
    for i in p.items:
        rot = i.placement["rotation"] % 360
        lens = None
        key = f"{i.part_id}|{i.value}|{rot:g}"
        turn = lambda ss: [(s.rotate(V(0, 0, 0), V(0, 0, 1), rot) if rot else s, m) for s, m in ss]       # noqa: E731, B023
        if key in made:
            solids, lens = made[key]
        elif i.role == "module":
            solids = _module(i) if "headerRows" in i.mech and "carrier" in i.mech else _pico(i) if "pico" in i.part_id else _xiao(i) if "xiao" in i.part_id else [(box(0, 0, i.mech["body"]["w"], i.mech["body"]["h"], 0, 1.2, 0.8), "module"), (box(0, 0, i.mech["body"]["w"] * 0.5, i.mech["body"]["h"] * 0.4, 1.2, i.body_z), "chip")]
        elif i.role == "light":
            solids, lens = _led(i)
        elif i.category == "resistor" and i.mech["body"]["w"] > 4:
            solids = _axial(i)
        elif i.category in ("resistor", "capacitor") and i.mech["body"]["w"] <= 4:
            solids = _chip(i)
        elif i.category == "buzzer":
            solids = _buzzer(i)
        else:
            solids = {"keyswitch": _mx, "button": _tact, "encoder": _encoder, "screen": _oled, "vent": _sensor, "window": _sensor}.get(i.role, _generic)(i)
        if key not in made:         # identical parts share one shape in the STEP file and one mesh in the GLB
            solids, lens = made[key] = turn(solids), turn(lens) if lens else None
        origin = (i.body.x, i.body.y, 0.0)
        out.append(Body(i.ref, "component", i.label, i.ref, i.part_id, origin, solids, mesh_key=key, layer=0.55))
        if lens:
            out.append(Body(f"{i.ref}_lens", "lens", i.label, i.ref, i.part_id, origin, lens, mesh_key=f"{key}|lens", layer=0.55))
        if i.role == "screen" and i.opening:
            o = i.mech["panelOpening"]
            sw = min(o["w"] - 0.6, 2 * (o["h"] - 0.6))      # 128 x 64 picture inside the window
            out.append(Body(f"{i.ref}_screen", "screen", i.label, i.ref, i.part_id, (i.opening.x, i.opening.y, i.body_z + 0.03), quad=(sw, sw / 2, rot), layer=0.55, modelled="2:1 picture area centred in the panel opening"))
        if i.role == "keyswitch":
            w, h, z = i.accessory.get("w", CAP_W), i.accessory.get("h", CAP_W), i.accessory.get("z", CAP_H)
            cap = f"cap|{w}|{h}|{z}|{rot:g}"
            if cap not in caps:
                caps[cap] = turn([(_keycap(w, h, z), "keycap")])
            out.append(Body(f"{i.ref}_cap", "keycap", i.label, i.ref, i.accessory.get("partId", ""), (i.body.x, i.body.y, i.body_z - CAP_BELOW_HOUSING), caps[cap], mesh_key=cap, layer=2.5))
        if i.role == "encoder" and i.opening:
            cut = next(q for q in p.cuts if i.ref in q.refs)
            z0 = p.plane - (cut.recess_depth if cut.recess else 0) + KNOB_GAP
            d = i.accessory.get("w") or i.mech.get("accessoryDiameter") or 16.0
            h = i.accessory.get("z") or max(12.0, shaft_of(i)[1] + 1.5 - z0)
            z0 = max(z0, shaft_of(i)[1] + 1.5 - h)      # a bought knob stops when the shaft reaches its top
            out.append(Body(f"{i.ref}_knob", "knob", i.label, i.ref, i.accessory.get("partId", ""), (i.opening.x, i.opening.y, z0), _knob(d, h), mesh_key=f"knob|{d}|{h}", layer=2.5))
        if i.ref in p.caps:
            from .enclosure import button_cap
            c = p.caps[i.ref]
            out.append(Body(f"{i.ref}_cap", "button", i.label, i.ref, "printed-button-cap", (c["x"], c["y"], 0.0), [(button_cap({**c, "x": 0.0, "y": 0.0}), "accent")], mesh_key=f"button|{c['d']}|{c['z0']}", layer=2.5, modelled="printed part of this enclosure"))
    screw = _screw(p)
    for n, h in enumerate(p.holes, 1):
        out.append(Body(f"screw_{n}", "fastener", f"Screw {n}", part_id=p.mech["fastener"]["partId"], origin=(h["x"], -h["y"], -p.t - p.seat), solids=screw, mesh_key="screw", layer=-1.9))
    return out
