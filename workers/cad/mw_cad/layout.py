"""Turns the IR into a resolved enclosure plan. Pure numbers, no geometry kernel.

Frames
  IR board frame: origin at the board's top-left corner, x right, y DOWN,
  rotation counter-clockwise on screen (KiCad).
  Mechanical frame, used everywhere in this package: same x, y = -y_IR, z up
  from the PCB top face. A rotation that is counter-clockwise on screen stays
  counter-clockwise here, because flipping y and looking from above cancel out.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field, replace
from typing import Any

from mw_engine import EngineError

from . import styles

GAP = 0.3               # least air between a component and any plastic
BEZEL_DEPTH = 0.6
BEZEL_MARGIN = 2.6
LIGHT_DISH = 3.6        # width of the dish around an indicator light
BUTTON_ROOM = 14.4      # widest flange of a printed button
KNOB_GAP = 0.8          # knob underside to shell
SHAFT_GRIP = 5.0        # least shaft length that must enter the knob
SEAM_FIT = 0.2          # lip to wall, per side
LIP_HEIGHT = 2.8
LIP_BOARD_GAP = 0.6
BOSS_GAP = 0.1          # top boss to PCB, so the seam closes before the board is squeezed
BLIND = 1.0             # plastic left above a pilot hole
SCREW_RUNOUT = 0.5
# Cable plug overmould the opening must admit. USB-C allows 12.35 x 6.5 mm; most micro-B plugs are smaller.
PLUG_W, PLUG_H = 12.4, 6.6
# Cherry MX: 4.0 mm total travel. Keycap envelope for a 1u cap when the design brings no keycap geometry.
MX_TRAVEL = 4.0
CAP_W, CAP_H = 18.0, 8.0
CAP_BELOW_HOUSING = 0.5
BUTTON_FLANGE = 1.2
BUTTON_PLAY = 0.25
BUTTON_FIT = 0.3
BUTTON_PROUD = 1.4


@dataclass(frozen=True)
class Shape2:
    """Rectangle or circle in the mechanical frame. rot is counter-clockwise in degrees."""
    kind: str
    x: float
    y: float
    w: float
    h: float
    rot: float = 0.0
    r: float = 0.0      # corner radius of a rectangle

    def grown(self, d: float) -> "Shape2":
        return replace(self, w=self.w + 2 * d, h=self.h + 2 * d, r=max(0.0, self.r + d) if self.r else self.r)

    @property
    def box(self) -> tuple[float, float, float, float]:
        a = math.radians(self.rot)
        c, s = abs(math.cos(a)), abs(math.sin(a))
        if self.kind == "circle":
            c, s = 1.0, 0.0
        hw, hh = (self.w * c + self.h * s) / 2, (self.w * s + self.h * c) / 2
        return self.x - hw, self.y - hh, self.x + hw, self.y + hh


def air(m: dict[str, Any]) -> float:
    """Distance kept between component bodies and plastic."""
    return max(GAP, min(m["boardClearanceMm"], m["openingClearanceMm"]))


def _snap(v: float) -> float:
    return round(v, 6) + 0.0


def rotate_ccw(x: float, y: float, deg: float) -> tuple[float, float]:
    """Counter-clockwise rotation in a y-up frame, exact at right angles."""
    quarter = {0: (1, 0), 90: (0, 1), 180: (-1, 0), 270: (0, -1)}.get(deg % 360)
    c, s = quarter or (math.cos(math.radians(deg)), math.sin(math.radians(deg)))
    return x * c - y * s, x * s + y * c


def to_mech(placement: dict[str, Any], x: float, y: float) -> tuple[float, float]:
    """Footprint-frame point (y down) of a placed part -> mechanical frame (y up)."""
    rx, ry = rotate_ccw(x, -y, placement["rotation"])
    return _snap(placement["x"] + rx), _snap(-placement["y"] + ry)


def place(placement: dict[str, Any], rect: dict[str, Any], kind: str = "rect", r: float = 0.0) -> Shape2:
    x, y = to_mech(placement, rect["x"], rect["y"])
    w, h, rot = rect["w"], rect["h"], placement["rotation"] % 360
    if rot % 90 == 0:       # keep axis-aligned rectangles axis-aligned
        if rot % 180 == 90:
            w, h = h, w
        rot = 0.0
    return Shape2(kind, x, y, w, h, rot, r)


def overlap(a: Shape2, b: Shape2, gap: float = 0.0) -> bool:
    """Bounding boxes, except circle-to-circle and circle-to-rectangle, which are exact."""
    if a.kind == b.kind == "circle":
        return math.hypot(a.x - b.x, a.y - b.y) < (a.w + b.w) / 2 + gap - 1e-9
    if a.kind == "circle" or b.kind == "circle":
        c, q = (a, b) if a.kind == "circle" else (b, a)
        x0, y0, x1, y1 = q.box
        return math.hypot(max(x0 - c.x, 0, c.x - x1), max(y0 - c.y, 0, c.y - y1)) < c.w / 2 + gap - 1e-9
    p, q2 = a.box, b.box
    return p[0] < q2[2] + gap - 1e-9 and q2[0] < p[2] + gap - 1e-9 and p[1] < q2[3] + gap - 1e-9 and q2[1] < p[3] + gap - 1e-9


@dataclass
class Item:
    ref: str
    part_id: str
    role: str           # module, keyswitch, button, encoder, screen, light, window, vent, other
    category: str
    label: str
    value: str
    footprint: str
    placement: dict[str, Any]
    mech: dict[str, Any]
    body: Shape2
    body_z: float
    opening: Shape2 | None
    purpose: str | None
    panel_z: float | None
    accessory: dict[str, Any] = field(default_factory=dict)   # keycap or knob envelope


@dataclass
class Port:
    ref: str
    side: str           # left right front rear, in the mechanical frame
    x: float            # mouth centre
    y: float
    z: float
    w: float            # connector
    h: float
    open_w: float       # hole in the shell
    open_h: float
    inset: float        # mouth behind the board edge (+) or beyond it (-)


@dataclass
class Cut:
    refs: list[str]
    purpose: str
    shapes: list[Shape2]            # through the plate
    chamfer: float = 0.0
    recess: Shape2 | None = None    # shallow outer step with sloped sides; its outline on the face
    recess_depth: float = 0.0
    recess_min: float = 0.0         # drop the step rather than make it narrower than this
    pocket: Shape2 | None = None    # relief on the inside
    pocket_top: float = 0.0
    funnel: float = 0.0             # depth of sloped sides leading down to the window
    run: float = 0.0                # their width
    frame: Shape2 | None = None     # thickened plate around the window
    frame_z: float = 0.0            # its underside


@dataclass
class Bound:
    ref: str
    kind: str           # min or max
    z: float
    why: str


@dataclass
class Plan:
    W: float
    H: float
    t: float
    board_r: float
    mech: dict[str, Any]
    items: list[Item]
    ports: list[Port]
    holes: list[dict[str, float]]
    c: float                # board edge to inner wall
    r_out: float
    r_in: float
    plane: float
    key_mode: str | None
    bounds: list[Bound]
    under: float            # plate underside
    seam: float
    floor: float            # outer floor height at the front edge
    seat: float             # screw head seat depth below the PCB
    grip: float             # thread engagement
    cuts: list[Cut]
    notes: list[str]
    assumptions: list[str]
    caps: dict[str, dict[str, float]]
    look: styles.Look
    boss_r: float
    column_r: float
    well_r: float
    feet: list[Shape2]
    foot_depth: float

    @property
    def wall(self) -> float:
        return self.mech["wallMm"]

    @property
    def tilt(self) -> float:
        return self.mech["tiltDeg"]

    @property
    def center(self) -> tuple[float, float]:
        return self.W / 2, -self.H / 2

    @property
    def outer(self) -> tuple[float, float]:
        d = 2 * (self.c + self.wall)
        return self.W + d, self.H + d

    @property
    def front(self) -> float:
        """y of the shell's front face (nearest the user)."""
        return -self.H - self.c - self.wall

    def floor_at(self, y: float) -> float:
        """Outer floor height under y. The floor drops towards the rear when tilted."""
        return self.floor - (y - self.front) * math.tan(math.radians(self.tilt))


def role_of(category: str, purpose: str | None, body: dict[str, Any], opening: dict[str, Any] | None) -> str:
    if category == "mcu-module":
        return "module"
    if category == "switch":
        return "keyswitch" if opening and opening["w"] >= 13 and body["w"] >= 13 else "button"
    if category == "encoder" or purpose == "shaft":
        return "encoder"
    if category == "display" or purpose == "screen":
        return "screen"
    if category == "sensor" and purpose == "light":
        return "window"     # a light sensor: a hole over the chip, but the module stays under the plate
    if category == "led" or purpose == "light":
        return "light"
    if purpose == "vent" or category == "sensor":
        return "vent"
    return "other"


def shaft_of(item: Item) -> tuple[float, float, bool]:
    """(housing height, shaft top, shaft length is assumed) of a rotary encoder.

    The catalog's convention: H20mm in the footprint name is the shaft length above the housing.
    """
    m = re.search(r"_H(\d+(?:\.\d+)?)mm", item.footprint)
    return item.body_z, item.body_z + (float(m.group(1)) if m else 15.0), m is None


def _items(design: dict[str, Any], notes: list[str]) -> list[Item]:
    placements = {p["ref"]: p for p in design["board"]["placements"]}
    parts = design["parts"]
    extra: dict[str, dict[str, Any]] = {}
    for a in design.get("accessories", []):
        part = parts.get(a["partId"], {})
        cat, m = part.get("category"), part.get("mechanical") or {}
        if cat in ("keycap", "knob"):
            env: dict[str, Any] = {"partId": a["partId"]}
            if m.get("body"):
                env.update(w=m["body"]["w"], h=m["body"]["h"], z=m["body"]["z"])
            extra.setdefault(a.get("forRef") or cat, env)
    items: list[Item] = []
    for comp in design["components"]:
        part, pl = parts[comp["partId"]], placements.get(comp["ref"])
        m = part.get("mechanical")
        if not part.get("onBoard", True):
            continue
        if pl is None or m is None:
            raise EngineError("missing_geometry", f"{comp['ref']} ({comp['partId']}) has no {'placement' if pl is None else 'mechanical data'}")
        if pl["side"] != "top":
            raise EngineError("unsupported_side", f"{comp['ref']} is on the bottom side; the enclosure supports parts on the top side only")
        op = m.get("panelOpening")
        purpose = op["purpose"] if op else None
        role = role_of(part["category"], purpose, m["body"], op)
        acc = extra.get(comp["ref"]) or extra.get({"keyswitch": "keycap", "encoder": "knob"}.get(role, "")) or {}
        items.append(Item(
            ref=comp["ref"], part_id=comp["partId"], role=role, category=part["category"],
            label=comp.get("label") or comp["ref"], value=comp.get("value", ""), footprint=(part.get("kicad") or {}).get("footprint", ""),
            placement=pl, mech=m, body=place(pl, m["body"]), body_z=m["body"]["z"],
            opening=place(pl, op, op["shape"]) if op else None, purpose=purpose, panel_z=m.get("panelZ"), accessory=dict(acc)))
    items.sort(key=lambda i: (re.sub(r"\d", "", i.ref), int(re.sub(r"\D", "", i.ref) or 0)))
    return items


SIDES = {(0, 1): "rear", (0, -1): "front", (1, 0): "right", (-1, 0): "left"}


def _port(item: Item, W: float, H: float, clearance: float) -> Port | None:
    e = item.mech.get("edgeConnector")
    if not e:
        return None
    x, y = to_mech(item.placement, e["x"], e["y"])
    dx, dy = {"left": (-1, 0), "right": (1, 0), "up": (0, 1), "down": (0, -1)}[e["dir"]]
    rx, ry = rotate_ccw(dx, dy, item.placement["rotation"])
    side = SIDES.get((round(rx), round(ry)))
    if side is None or abs(abs(rx) + abs(ry) - 1) > 1e-6:
        raise EngineError("connector_angle", f"The connector of {item.ref} does not face a board edge squarely")
    inset = {"rear": -y, "front": y + H, "left": x, "right": W - x}[side]
    if inset > 3.0:
        raise EngineError("connector_not_at_edge", f"The connector of {item.ref} is {inset:.1f} mm inside the {side} board edge; a cable plug needs it within 3.0 mm")
    return Port(item.ref, side, x, y, e["zCenter"], e["w"], e["h"], max(PLUG_W, e["w"]) + 2 * clearance, max(PLUG_H, e["h"]) + 2 * clearance, _snap(inset))


def _plane(items: list[Item], ports: list[Port], m: dict[str, Any], notes: list[str], assumptions: list[str]) -> tuple[float, str | None, list[Bound]]:
    """Choose one height for the top face that every part can live with."""
    w, min_wall, gap = m["wallMm"], m["process"]["minWallMm"], air(m)
    skin = min(w, max(min_wall, 1.2))       # plate over an inside relief
    f = m["fastener"]
    bounds = [Bound("screws", "min", 1.2 * f["screwDiameterMm"] + SCREW_RUNOUT + max(BLIND, min_wall), "thread engagement in the top bosses")]
    keys = [i for i in items if i.role == "keyswitch"]
    for i in items:
        lo = lambda z, why: bounds.append(Bound(i.ref, "min", _snap(z), why))        # noqa: E731, B023
        hi = lambda z, why: bounds.append(Bound(i.ref, "max", _snap(z), why))        # noqa: E731, B023
        if i.role in ("keyswitch", "light"):
            pass
        elif i.role == "encoder":
            housing, top, assumed = shaft_of(i)
            lo(housing + gap + skin, f"housing top at {housing:g} mm plus {gap:g} mm air and a {skin:g} mm plate")
            hi(top - SHAFT_GRIP - KNOB_GAP, f"shaft ends at {top:g} mm and the knob needs {SHAFT_GRIP:g} mm of it")
            if assumed:
                assumptions.append(f"{i.ref}: shaft assumed to end 15 mm above the housing because the footprint name does not state it")
        elif i.role == "screen":
            lo(i.body_z + gap + skin + 0.4, f"module top at {i.body_z:g} mm plus {gap:g} mm air, a {skin:g} mm window frame and the bezel step")
            hi(i.body_z + 9, f"the screen would sit more than 9 mm deep (module top at {i.body_z:g} mm)")
        elif i.role == "button":
            lo(i.body_z + BUTTON_FLANGE + BUTTON_PLAY + w, f"actuator at {i.body_z:g} mm plus the printed button's flange and the plate")
            hi(i.body_z + 14, f"the printed button would be longer than 14 mm (actuator at {i.body_z:g} mm)")
        else:
            lo(i.body_z + gap + w, f"body top at {i.body_z:g} mm plus {gap:g} mm air and the {w:g} mm plate")
    for p in ports:
        bounds.append(Bound(p.ref, "min", _snap(p.z + p.open_h / 2 + max(min_wall, 1.6) + 0.8), f"cable plug opening reaches {p.z + p.open_h / 2:.1f} mm and needs plastic above it"))
    low = max((b for b in bounds if b.kind == "min"), key=lambda b: b.z)
    highs = [b for b in bounds if b.kind == "max"]
    cover_max = min((i.body_z - CAP_BELOW_HOUSING - MX_TRAVEL - 0.5 for i in keys), default=None)
    if keys:
        i = min(keys, key=lambda k: k.body_z + k.accessory.get("z", CAP_H))
        top = i.body_z - CAP_BELOW_HOUSING + i.accessory.get("z", CAP_H)
        highs.append(Bound(i.ref, "max", _snap(top - MX_TRAVEL), f"a pressed keycap ends {top - MX_TRAVEL:.1f} mm above the PCB and must not sink below the face"))
        bounds.append(highs[-1])
    high = min(highs, key=lambda b: b.z, default=None)
    if high and low.z > high.z + 1e-9:
        raise EngineError("infeasible_height",
                          f"No single top face fits every part: {low.ref} needs it at {low.z:.1f} mm or higher, {high.ref} needs it at {high.z:.1f} mm or lower (above the PCB)",
                          f"{low.ref}: {low.why}\n{high.ref}: {high.why}")
    want = max((i.panel_z for i in items if i.panel_z is not None and i.role != "keyswitch"), default=0.0)
    mode = None
    if keys:
        flat = max((k.panel_z for k in keys if k.panel_z is not None), default=5.0)
        if max(low.z, want, flat) <= cover_max + 1e-9 and not m.get("keyPlate"):     # a keyboard has its own plate under the face
            return _snap(max(low.z, want, flat)), "cover", bounds
        mode = "well"       # caps sit in an opening; hide the switch housing when nothing else decides
        want = max(want, min(k.body_z for k in keys))
    z = max(low.z, want)
    if high:
        z = min(z, high.z)
    return _snap(math.ceil(z * 20 - 1e-9) / 20 if not high or math.ceil(z * 20 - 1e-9) / 20 <= high.z else z), mode, bounds


def _gap(a: Shape2, b: Shape2) -> float:
    p, q = a.box, b.box
    return math.hypot(max(p[0] - q[2], q[0] - p[2], 0), max(p[1] - q[3], q[1] - p[3], 0))


def _merge(shapes: list[tuple[str, Shape2]], web: float) -> list[tuple[list[str], list[Shape2]]]:
    """Join rectangles whose separating web would be too thin to print."""
    left, out = list(shapes), []
    while left:
        group = [left.pop(0)]
        grew = True
        while grew:
            near = [s for s in left if any(overlap(s[1], g[1], web) for g in group)]
            grew = bool(near)
            group += near
            left = [s for s in left if s not in near]
        rects = [g[1] for g in group]
        if len(rects) > 1:
            boxes = [r.box for r in rects]
            x0, y0, x1, y1 = min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
            n = 24
            pts = [(x0 + (x1 - x0) * (i + .5) / n, y0 + (y1 - y0) * (j + .5) / n) for i in range(n) for j in range(n)]
            m = web / 2 + 0.05
            if all(any(b[0] - m <= x <= b[2] + m and b[1] - m <= y <= b[3] + m for b in boxes) for x, y in pts):
                rects = [Shape2("rect", (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, 0, rects[0].r)]
            else:               # keep the outline honest: bridge each neighbouring pair
                bridges = []
                for a in range(len(boxes)):
                    for b in range(a):
                        p, q = boxes[a], boxes[b]
                        ox = (max(p[0], q[0]), min(p[2], q[2]))
                        oy = (max(p[1], q[1]), min(p[3], q[3]))
                        if ox[1] - ox[0] > 4 and 0 <= oy[0] - oy[1] < web:
                            bridges.append(Shape2("rect", sum(ox) / 2, sum(oy) / 2, ox[1] - ox[0] - 2 * rects[0].r, oy[0] - oy[1] + 2, 0, 0))
                        if oy[1] - oy[0] > 4 and 0 <= ox[0] - ox[1] < web:
                            bridges.append(Shape2("rect", sum(ox) / 2, sum(oy) / 2, ox[0] - ox[1] + 2, oy[1] - oy[0] - 2 * rects[0].r, 0, 0))
                rects += bridges
        out.append((sorted(g[0] for g in group), rects))
    return out


def _vent(item: Item, clearance: float, min_feature: float) -> list[Shape2]:
    """Rounded slots centred on the sensor, covering at least its opening."""
    base = item.opening or item.body
    slot, pitch = max(1.6, 2 * min_feature), max(1.6, 2 * min_feature) + max(1.8, 2 * min_feature)
    field_w, field_h = max(base.w + 2 * clearance, 13.0), max(base.h + 2 * clearance, 9.0)
    n = max(1, int(math.floor(field_h / pitch / 2)))
    return [Shape2("rect", item.body.x if not item.opening else base.x, base.y + k * pitch, field_w - 3.0 * (abs(k) == n and n > 1), slot, 0, slot / 2 - 1e-3) for k in range(-n, n + 1)]


def _funnel(c: Cut, i: Item, items: list[Item], plane: float, under: float, skin: float, limit: float, gap: float) -> None:
    """Bring a window down to a part that sits below the plate, with sides that slope from the face to the part."""
    low = _snap(i.body_z + gap)
    deep = _snap(min(limit, plane - low - skin))
    tall = [Shape2("circle", o.body.x, o.body.y, BUTTON_ROOM, BUTTON_ROOM) if o.role == "button" else o.body for o in items if o is not i and (o.role == "button" or o.body_z + gap > low)]
    run = deep
    while run >= 1.0:           # 45 degrees, or steeper where a neighbour is close
        frame = c.shapes[0].grown(run + skin * 0.8)
        if not any(overlap(o, frame, gap) for o in tall):
            c.funnel, c.run = deep, run
            if low < plane - skin - deep + 1e-6 and low < under:
                c.frame, c.frame_z = frame, low
            return
        run = _snap(run - 0.2)


def _cuts(items: list[Item], plane: float, under: float, mode: str | None, m: dict[str, Any], notes: list[str], caps: dict[str, dict[str, float]]) -> list[Cut]:
    oc, min_wall, gap = m["openingClearanceMm"], m["process"]["minWallMm"], air(m)
    skin = min(m["wallMm"], max(min_wall, 1.2))
    web = max(min_wall, 1.6)
    cuts: list[Cut] = []
    wells: list[tuple[str, Shape2]] = []
    for i in items:
        pokes = i.body_z + gap > under
        if i.role == "keyswitch":
            assert i.opening
            if mode == "well":
                # The part data states the room a keycap needs; a narrow cap does not shrink it.
                cw, ch = max(i.accessory.get("w", CAP_W), i.opening.w), max(i.accessory.get("h", CAP_W), i.opening.h)
                turned = i.placement["rotation"] % 180 == 90
                s = Shape2("rect", i.body.x, i.body.y, ch if turned else cw, cw if turned else ch, i.body.rot, 0.4).grown(max(oc, 0.6))
            else:
                s = replace(i.opening, w=max(i.opening.w, i.body.w), h=max(i.opening.h, i.body.h)).grown(oc)
                s = replace(s, r=min(oc, 1.0))
            wells.append((i.ref, s))
        elif i.role == "button":
            near = min((math.hypot(i.body.x - o.body.x, i.body.y - o.body.y) for o in items if o is not i and o.role == "button"), default=99.0)
            least = max(i.opening.w, i.opening.h) if i.opening else 0.0
            d = max(min(12.0, near - 2 * BUTTON_FIT - 2.4 - max(web, 1.8)), least, 6.0)
            x, y = (i.opening.x, i.opening.y) if i.opening else (i.body.x, i.body.y)
            caps[i.ref] = {"x": x, "y": y, "d": _snap(d), "z0": i.body_z, "flange_top": _snap(under - BUTTON_PLAY), "top": _snap(plane + BUTTON_PROUD)}
            cuts.append(Cut([i.ref], "button", [Shape2("circle", x, y, d + 2 * BUTTON_FIT, d + 2 * BUTTON_FIT)], 0.4))
        elif i.opening is None and i.role != "vent":
            continue
        elif i.role == "encoder":
            housing = shaft_of(i)[0]
            c = Cut([i.ref], "shaft", [replace(i.opening, kind="circle", w=max(i.opening.w, i.opening.h), h=max(i.opening.w, i.opening.h)).grown(oc)])
            if housing + gap > under:
                c.pocket, c.pocket_top = replace(i.body.grown(max(oc, 0.4)), r=0.4), _snap(housing + gap)
            d = i.accessory.get("w") or i.mech.get("accessoryDiameter") or 16.0
            if plane - BEZEL_DEPTH - max(c.pocket_top, under) >= skin - 1e-9 and d:
                c.recess, c.recess_depth, c.recess_min = Shape2("circle", i.opening.x, i.opening.y, d + 3.6, d + 3.6), BEZEL_DEPTH, d + 2.4
            cuts.append(c)
        elif i.role == "screen":
            # Rounded window corners must keep the opening clearance too, so the window grows a little.
            soft = max(oc, 1 - (1 - oc) * math.sqrt(0.5)) if i.opening.kind == "rect" else oc
            window = replace(i.opening, w=i.opening.w + 2 * soft, h=i.opening.h + 2 * soft, r=max(1.0, oc) if i.opening.kind == "rect" else 0.0)
            c = Cut([i.ref], "screen", [window], 0.4)
            top = under
            if pokes:
                c.pocket, c.pocket_top = replace(i.body.grown(max(oc, 0.5)), r=0.4), _snap(i.body_z + gap)
                top = c.pocket_top
            depth = _snap(min(BEZEL_DEPTH, plane - top - skin))
            _funnel(c, i, items, plane, under, skin, 4.0, gap)
            if not c.funnel and depth >= 0.3:
                c.recess, c.recess_depth = replace(c.shapes[0], r=2.0).grown(BEZEL_MARGIN + depth), depth
            cuts.append(c)
        elif i.role == "vent":
            cuts.append(Cut([i.ref], "vent", _vent(i, oc, m["process"]["minFeatureMm"])))
        else:
            s = i.opening
            if pokes and (s.w < i.body.w or s.h < i.body.h):
                s = replace(s, w=max(s.w, i.body.w), h=max(s.h, i.body.h))
            cuts.append(Cut([i.ref], i.purpose or "opening", [s.grown(oc)], 0.6 if i.role in ("light", "window") else 0.4))
            if i.role == "window":
                _funnel(cuts[-1], i, items, plane, under, skin, 3.0, gap)
            if i.role == "light" and not pokes:
                _funnel(cuts[-1], i, items, plane, under, skin, 3.0, gap)
                if not cuts[-1].funnel and m["wallMm"] - BEZEL_DEPTH >= skin - 1e-9:
                    hole = cuts[-1].shapes[0]
                    cuts[-1].recess, cuts[-1].recess_depth, cuts[-1].recess_min = hole.grown(LIGHT_DISH), BEZEL_DEPTH, hole.w + 5.0
            if i.role == "light" and 2.5 < i.body_z < under - 3:
                notes.append(f"{i.ref} ends {plane - i.body_z:.1f} mm below the top face; raise it on its leads so the light reaches the opening")
    groups = _merge(wells, web)
    for refs, shapes in groups:
        # A break of the outside edge must leave some flat on the web to the next key.
        room = min((_gap(a, b) for r2, q in groups if r2 != refs for a in shapes for b in q), default=9.0)
        cuts.append(Cut(refs, "keycap", shapes, max(0.0, _snap(min(0.5 if mode == "well" else 0.3, (room - 1.0) / 2)))))
    return cuts


def plan(design: dict[str, Any]) -> Plan:
    board, m = design["board"], design["mechanical"]
    W, H, t, br = board["widthMm"], board["heightMm"], board["thicknessMm"], board["cornerRadiusMm"]
    w, min_wall, f, gap = m["wallMm"], m["process"]["minWallMm"], m["fastener"], air(m)
    notes: list[str] = []
    assumptions: list[str] = []
    if w < min_wall:
        raise EngineError("wall_too_thin", f"Wall {w:g} mm is thinner than the {min_wall:g} mm the {m['process']['id']} process needs")
    m = styles.prepared(m, notes)
    w = m["wallMm"]
    holes = board["mountingHoles"]
    if len(holes) < 2:
        raise EngineError("no_mounting_holes", f"The enclosure is held by screws through the board; it needs at least 2 mounting holes, found {len(holes)}")
    items = _items(design, notes)
    ports = [p for p in (_port(i, W, H, m["openingClearanceMm"]) for i in items) if p]

    # Side gap. Grow it where a large outer radius or an overhanging connector needs it.
    c = m["boardClearanceMm"]
    r_out = m["cornerRadiusMm"]
    r_in = max(r_out - w, 0.8)
    if r_in > br + c:
        c = _snap((m["boardClearanceMm"] + (r_in - br) * (math.sqrt(2) - 1)) / math.sqrt(2) + 0.02)
    while styles.corner_gap(r_in, br, c) < m["boardClearanceMm"] - 1e-3:
        c = _snap(c + 0.02)         # an eased corner cuts in a little further than a plain arc
    if c > m["boardClearanceMm"]:
        notes.append(f"Side gap grown from {m['boardClearanceMm']:g} to {c:.2f} mm so the {r_out:g} mm corner clears the board corner")
    for p in ports:
        if -p.inset + gap > c:
            c = _snap(-p.inset + gap)
            notes.append(f"Side gap grown to {c:.2f} mm because the connector of {p.ref} overhangs the board by {-p.inset:.2f} mm")
        if p.inset > 1.0 and p.z - p.open_h / 2 < 0:
            notes.append(f"The connector of {p.ref} sits {p.inset:.1f} mm behind the board edge; a thick cable plug may touch the board. Keep it within 1.0 mm of the edge or overhanging")
    for i in items:
        x0, y0, x1, y1 = i.body.box
        out = max(-x0, x1 - W, y1, -y0 - H)
        if out > c - gap + 1e-6 and not any(p.ref == i.ref for p in ports):
            raise EngineError("part_overhang", f"{i.ref} extends {out:.1f} mm beyond the board edge and would touch the wall")
        if out > c - gap + 1e-6:
            c = _snap(out + gap)


    plane, mode, bounds = _plane(items, ports, m, notes, assumptions)
    under = _snap(plane - w)
    if mode == "well":
        notes.append("Keycaps sit in one opening. The switches clip into a separate plate below it" if m.get("keyPlate") else "Keycaps sit in a shared opening because another part or the cable plug needs a higher top face")
    caps: dict[str, dict[str, float]] = {}
    cuts = _cuts(items, plane, under, mode, m, notes, caps)
    if any(i.role == "keyswitch" and "w" not in i.accessory for i in items):
        assumptions.append(f"Keycaps modelled as nominal 1u caps, {CAP_W:g} x {CAP_W:g} x {CAP_H:g} mm, because the design carries no keycap geometry")
    if any(i.role == "keyswitch" for i in items):
        assumptions.append(f"Key travel taken as {MX_TRAVEL:g} mm, keycap skirt {CAP_BELOW_HOUSING:g} mm below the top of the switch housing")

    # Vertical stack below the board.
    floor = _snap(-t - m["underBoardMm"] - w)
    seam = _snap(styles.seam_height(m["style"], floor, plane, -t - LIP_BOARD_GAP - 2.0))
    d, head_d, head_h, L = f["screwDiameterMm"], f["headDiameterMm"], f["headHeightMm"], f["lengthMm"]
    deepest = -floor - t - head_h - 0.6             # seat depth that still sinks the head at the front edge
    s_min = max(min_wall, 1.6)
    grip_max = plane - max(BLIND, min_wall) - SCREW_RUNOUT
    seat = max(s_min, L - t - min(grip_max, 2.4 * d))
    if seat > deepest:
        seat = deepest
    grip = _snap(L - t - seat)
    if seat < s_min - 1e-9 or grip > grip_max + 1e-9:
        raise EngineError("fastener_too_long", f"A {L:g} mm screw would come through the top face or stand out below; use at most {t + deepest + grip_max:.1f} mm")
    if grip < 1.2 * d - 1e-9:
        raise EngineError("fastener_too_short", f"A {L:g} mm screw leaves {max(grip, 0):.1f} mm of thread in the top shell; use at least {math.ceil(1.2 * d + t + s_min)} mm")
    if grip < 2 * d - 1e-9:
        notes.append(f"Screws engage {grip:.1f} mm of plastic; {2 * d:g} mm or more is better for repeated opening")
    keepout = min(h["keepoutMm"] for h in holes)
    boss_r = max(keepout / 2, f["pilotDiameterMm"] / 2 + max(min_wall, 1.2))
    boss_r = min(boss_r, f["pilotDiameterMm"] / 2 + 2.4)
    well_r = head_d / 2 + 0.3
    column_r = well_r + max(min_wall, 1.2)
    for n, h in enumerate(holes, 1):
        hx, hy = h["x"], -h["y"]
        if min(hx, W - hx, -hy, H + hy) < d / 2 + 0.5:
            raise EngineError("hole_at_edge", f"Mounting hole {n} is too close to the board edge")
        if h["drillMm"] < d:
            raise EngineError("hole_too_small", f"Mounting hole {n} is {h['drillMm']:g} mm; the {d:g} mm screw does not pass")
        boss = Shape2("circle", hx, hy, 2 * boss_r, 2 * boss_r)
        for i in items:
            if overlap(boss, i.body, gap):
                raise EngineError("boss_collision", f"Mounting hole {n} at ({h['x']:g}, {h['y']:g}) has no room for a screw boss: {i.ref} is in the way")
        for q in cuts:
            for s in [*q.shapes, *([q.recess] if q.recess else [])]:
                if overlap(boss, s, 0.0) and s is not q.recess:
                    raise EngineError("boss_collision", f"The opening for {', '.join(q.refs)} cuts into the screw boss at mounting hole {n}")

    x0, y0, x1, y1 = -c - w, -H - c - w, W + c + w, c + w
    # Openings against the shell edge and each other; recesses give way first.
    margin = 99.0
    for q in cuts:
        others = [s for o in cuts if o is not q for s in o.shapes]
        if q.recess:
            room = q.recess
            slopes = [o.shapes[0].grown(o.run) for o in cuts if o is not q and o.funnel]
            while room.w > q.shapes[0].w + 1.0 and (any(overlap(room, o, min_wall) for o in [*others, *slopes]) or min(room.box[0] - x0, room.box[1] - y0, x1 - room.box[2], y1 - room.box[3]) < w + 1.2):
                room = room.grown(-0.2)
            q.recess = room if room.w > max(q.shapes[0].w + 1.6 + 2 * q.recess_depth, q.recess_min) else None
        for s in q.shapes:
            b = s.box
            edge = min(b[0] - x0, b[1] - y0, x1 - b[2], y1 - b[3])
            if edge < w + 0.4:
                raise EngineError("opening_at_edge", f"The opening for {', '.join(q.refs)} is {max(edge, 0):.1f} mm from the outside of the enclosure and would cut the side wall")
            for o in others:
                if overlap(s, o, min_wall):
                    names = next(p for p in cuts if o in p.shapes).refs
                    raise EngineError("openings_too_close", f"The openings for {', '.join(q.refs)} and {', '.join(names)} leave less than {min_wall:g} mm between them")
        if q.funnel:
            wide = q.shapes[0].grown(q.run)
            b = wide.box
            while any(overlap(wide, o, 1.0) for o in others) or min(b[0] - x0, b[1] - y0, x1 - b[2], y1 - b[3]) < w + 0.8:
                q.run = _snap(q.run - 0.2)      # keep the frame and the depth, make the slope steeper
                wide = q.shapes[0].grown(max(q.run, 0))
                b = wide.box
                if q.run < 0.5:
                    q.funnel, q.chamfer = 0.0, 0.0
                    break
        for s in [*q.shapes, *([q.recess] if q.recess else []), *([q.shapes[0].grown(q.run)] if q.funnel else [])]:
            b = s.box
            margin = min(margin, b[0] - x0, b[1] - y0, x1 - b[2], y1 - b[3])
    def to_wall(x: float, y: float) -> float:
        """Distance to the inner wall, seen from above."""
        qx, qy = abs(x - W / 2) - (W / 2 + c - r_in), abs(y + H / 2) - (H / 2 + c - r_in)
        return r_in - math.hypot(max(qx, 0), max(qy, 0)) - min(max(qx, qy), 0)

    look = styles.resolve(m, gap=gap, plane=plane, floor=floor, seam=seam, r_out=r_out, margin=margin, tip=grip + SCREW_RUNOUT,
                          inside=[(min(to_wall(x, y) for x in i.body.box[::2] for y in i.body.box[1::2]), i.body_z) for i in items]
                          + [(to_wall(k["x"], k["y"]) - k["d"] / 2 - 1.2, k["flange_top"]) for k in caps.values()],
                          screws=[to_wall(h["x"], -h["y"]) + w - f["pilotDiameterMm"] / 2 for h in holes],
                          ports=[p.z + p.open_h / 2 for p in ports])

    # Rubber foot recesses, clear of the screw wells.
    foot_depth = _snap(min(1.0, w - min_wall))
    feet: list[Shape2] = []
    if foot_depth >= 0.4:
        fr = 5.2
        ex = x0 + max(r_out * 0.35, 1.0) + 2.0 + fr
        ey = y0 + max(r_out * 0.35, 1.0) + 2.0 + fr
        for sx in (0, 1):
            for sy in (0, 1):
                best = None
                for k in range(0, 60):
                    for ax, ay in ((k, 0), (0, k), (k, k)):
                        fx, fy = ex + ax * 0.5, ey + ay * 0.5
                        s = Shape2("circle", fx if sx == 0 else W - fx, fy if sy == 0 else -H - fy, 2 * fr, 2 * fr)
                        if abs(s.x - W / 2) < fr + 1 or abs(s.y + H / 2) < fr + 1:
                            continue
                        if not any(math.hypot(s.x - q["x"], s.y + q["y"]) < fr + well_r + max(min_wall, 1.2) for q in holes):
                            best = s
                            break
                    if best:
                        break
                if best:
                    feet.append(best)
        if len(feet) < 4:
            feet = []
            notes.append("No room for foot recesses beside the screws; stick feet on the flat base")
    if max(W, H) / 2 > 55 and len(holes) <= 4:
        notes.append("The board spans more than 110 mm between corner screws; a mounting hole near the middle of each long side would stiffen the controls")
    return Plan(W, H, t, br, m, items, ports, holes, c, r_out, r_in, plane, mode, bounds, under, seam, floor, _snap(seat), grip, cuts, notes, assumptions, caps, look, boss_r, column_r, well_r, feet, foot_depth)
