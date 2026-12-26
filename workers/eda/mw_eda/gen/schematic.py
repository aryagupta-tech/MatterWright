"""Hardware IR -> human-readable KiCad schematic.

Each architecture block becomes a titled frame. Within a frame, parts sit in
cells: short wires lead to net labels or power symbols, and a resistor that
feeds an LED is drawn in line with it. Everything is on KiCad's 1.27 mm grid.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

from mw_engine import EngineError

from ..common import clean
from .model import Model
from .sexp import S, Sym, dump
from .symbols import Symbol, SymPin, has_symbol, load_symbol

GRID = 2.54
CHAR = 1.12  # mean glyph advance at 1.27 mm text
PAPERS = [("A4", 297.0, 210.0), ("A3", 420.0, 297.0), ("A2", 594.0, 420.0), ("A1", 841.0, 594.0)]
PASSIVE = ("resistor", "capacitor")
Dir = tuple[int, int]  # page direction, y down
RIGHT, LEFT, UP, DOWN = (1, 0), (-1, 0), (0, -1), (0, 1)


def snap(v: float, up: bool = False) -> float:
    n = v / GRID
    return round((math.ceil(n - 1e-6) if up else round(n)) * GRID, 4)


def text_w(s: str, size: float = 1.27) -> float:
    return len(s) * CHAR * size / 1.27


@dataclass
class Cell:
    """Drawing items in local page coordinates."""
    refs: list[str]
    parts: list[tuple[dict[str, Any], Symbol, float, float, int, dict[str, tuple]]] = field(default_factory=list)
    wires: list[tuple[float, float, float, float]] = field(default_factory=list)
    labels: list[tuple[str, float, float, Dir, str]] = field(default_factory=list)
    powers: list[tuple[str, str, float, float, Dir]] = field(default_factory=list)
    ncs: list[tuple[float, float]] = field(default_factory=list)
    box: list[float] = field(default_factory=lambda: [1e9, 1e9, -1e9, -1e9])

    def grow(self, x0: float, y0: float, x1: float, y1: float) -> None:
        b = self.box
        b[0], b[1], b[2], b[3] = min(b[0], x0, x1), min(b[1], y0, y1), max(b[2], x0, x1), max(b[3], y0, y1)

    def wire(self, x0: float, y0: float, x1: float, y1: float) -> None:
        self.wires.append((x0, y0, x1, y1))
        self.grow(x0, y0, x1, y1)

    def label(self, net: str, x: float, y: float, d: Dir, shape: str) -> None:
        self.labels.append((net, x, y, d, shape))
        w = text_w(net) + 3.2
        self.grow(x - 1.3 * abs(d[1]), y - 1.3 * abs(d[0]), x + d[0] * w + 1.3 * abs(d[1]), y + d[1] * w + 1.3 * abs(d[0]))

    def power(self, kind: str, net: str, x: float, y: float, d: Dir) -> None:
        self.powers.append((kind, net, x, y, d))
        reach = 3.4 + (text_w(net) if d[0] else 1.4)
        half = 1.3 if d[0] else max(1.3, text_w(net) / 2)
        self.grow(x - half * abs(d[1]), y - half * abs(d[0]), x + d[0] * reach + half * abs(d[1]), y + d[1] * reach + half * abs(d[0]))


def rotate(x: float, y: float, rot: int) -> tuple[float, float]:
    """Symbol frame (y up) -> page offset (y down) for a KiCad rotation."""
    c, s = {0: (1, 0), 90: (0, 1), 180: (-1, 0), 270: (0, -1)}[rot]
    return round(x * c - y * s, 4), round(-(x * s + y * c), 4)


def outward(pin: SymPin, rot: int) -> Dir:
    a = (pin.angle + 180 + rot) % 360
    return {0: RIGHT, 90: UP, 180: LEFT, 270: DOWN}[a]


class Drawer:
    def __init__(self, m: Model) -> None:
        self.m = m
        self.symbols: dict[str, Symbol] = {}
        self.sym_of = {c["ref"]: self._load(c) for c in m.comps}
        self._check_pins()

    def _load(self, c: dict[str, Any]) -> Symbol:
        part = self.m.parts[c["partId"]]
        return self.use(part["kicad"]["symbol"], part["id"])

    def use(self, lib_id: str, part_id: str = "power") -> Symbol:
        self.symbols[lib_id] = load_symbol(lib_id, part_id)
        return self.symbols[lib_id]

    def _check_pins(self) -> None:
        for (ref, pin), net in self.m.pin_net.items():
            if ref in self.sym_of and pin not in {p.number for p in self.sym_of[ref].pins}:
                have = ", ".join(sorted({p.number for p in self.sym_of[ref].pins}, key=lambda s: (len(s), s))[:12])
                raise EngineError("pin_mismatch", f"Net {net['name']} uses pin {pin} of {ref}, but symbol {self.sym_of[ref].lib_id} has pins {have}. Make the part's pin numbers match its symbol.")

    def net(self, ref: str, pin: str) -> dict[str, Any] | None:
        return self.m.pin_net.get((ref, pin))

    def shape(self, c: dict[str, Any], pin: str) -> str:
        types = {p["number"]: p["type"] for p in self.m.parts[c["partId"]]["pins"]}
        return {"io": "bidirectional", "input": "input", "output": "output"}.get(types.get(pin, ""), "passive")

    # -- cells ---------------------------------------------------------------
    def terminate(self, cell: Cell, c: dict[str, Any], pin: str, net: dict[str, Any], x: float, y: float, d: Dir, passive: bool) -> None:
        x1, y1 = x + d[0] * GRID, y + d[1] * GRID
        cell.wire(x, y, x1, y1)
        if net["class"] in ("ground", "power"):
            cell.power(net["class"], net["name"], x1, y1, d)
        else:
            cell.label(net["name"], x1, y1, RIGHT if passive and d[1] else d, self.shape(c, pin))

    def add(self, cell: Cell, c: dict[str, Any], x: float, y: float, rot: int, skip: frozenset[str] = frozenset()) -> dict[str, tuple[float, float, Dir]]:
        """Place one symbol; returns connection points of the pins left open."""
        sym = self.sym_of[c["ref"]]
        spots: dict[tuple[float, float], list[SymPin]] = {}
        for p in sym.pins:
            spots.setdefault((p.x, p.y), []).append(p)
        body = [rotate(px, py, rot) for px in sym.box[0::2] for py in sym.box[1::2]]
        x0, x1 = x + min(b[0] for b in body), x + max(b[0] for b in body)
        y0, y1 = y + min(b[1] for b in body), y + max(b[1] for b in body)
        cell.grow(x0, y0, x1, y1)
        two = len(sym.pins) == 2
        open_pins: dict[str, tuple[float, float, Dir]] = {}
        for (px, py), pins in spots.items():
            ox, oy = rotate(px, py, rot)
            wx, wy, d = x + ox, y + oy, outward(pins[0], rot)
            cell.grow(wx, wy, wx, wy)
            nets = {n["name"]: n for n in (self.net(c["ref"], p.number) for p in pins) if n}
            missing = [p.number for p in pins if not self.net(c["ref"], p.number)]
            if len(nets) > 1 or (nets and missing):
                listed = ", ".join(p.number for p in pins)
                raise EngineError("stacked_pins", f"Pins {listed} of {c['ref']} share one point in the schematic symbol, so they must all be on the same net. Put {'them' if len(nets) > 1 else 'pins ' + ', '.join(missing)} on {next(iter(nets))}.")
            if not nets:
                cell.ncs.append((wx, wy))
                cell.grow(wx - 1, wy - 1, wx + 1, wy + 1)
            elif next(iter(nets)) in skip:
                open_pins[next(iter(nets))] = (wx, wy, d)
            else:
                self.terminate(cell, c, pins[0].number, next(iter(nets.values())), wx, wy, d, two)
        cell.parts.append((c, sym, x, y, rot, self.fields(c, sym, x, y, rot, (x0, y0, x1, y1), cell)))
        return open_pins

    def fields(self, c: dict[str, Any], sym: Symbol, x: float, y: float, rot: int, body: tuple[float, float, float, float], cell: Cell) -> dict[str, tuple]:
        """field name -> (page x, page y, horizontal justification)"""
        ref, value, label = c["ref"], clean(c["value"], 24), clean(c.get("label") or "", 24)
        x0, y0, x1, y1 = body
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        out: dict[str, tuple] = {}

        def put(name: str, text: str, px: float, py: float, just: str = "") -> None:
            out[name] = (round(px, 2), round(py, 2), just)
            w = text_w(text)
            left = px if just == "left" else px - w if just == "right" else px - w / 2
            cell.grow(left, py - 1, left + w, py + 1)

        if len(sym.pins) == 2 and abs(outward(sym.pins[0], rot)[1]):  # upright: text to the right
            put("Reference", ref, x1 + 1.0, cy - 1.27, "left")
            put("Value", value, x1 + 1.0, cy + 1.27, "left")
        elif len(sym.pins) == 2:
            put("Reference", ref, cx, y0 - 1.6)
            below = y1 + 1.8
            if label:
                put("Label", label, cx, below)
                below += 2.2
            put("Value", value, cx, below)
        else:
            top_busy = [p for p in sym.pins if outward(p, rot) == UP]
            put("Reference", ref, x0, y0 - 1.6, "left")
            if label:
                put("Label", label, x0 + text_w(ref) + 2, y0 - 1.6, "left")
            busy_below = [p for p in sym.pins if outward(p, rot) == DOWN]
            if not busy_below:
                put("Value", value, x0, y1 + 1.8, "left")
            else:  # beside the lowest pins, or on top when the body is tall
                right = max((rotate(p.x, p.y, rot)[0] + x for p in top_busy), default=x0)
                put("Value", value, max(right + 3, x1 - text_w(value)) if top_busy else x1, y0 - 1.6, "left" if top_busy else "right")
        return out

    def rotation(self, sym: Symbol, first: str, want: Dir) -> int:
        """Rotation that points pin `first` in the wanted page direction."""
        pin = next(p for p in sym.pins if p.number == first)
        return next(r for r in (0, 90, 180, 270) if outward(pin, r) == want)

    def two_pin(self, c: dict[str, Any]) -> tuple[str, str]:
        """(lead, tail): the tail goes towards ground, the lead towards supply."""
        rank = {"power": 0, "signal": 1, "i2c": 1, None: 1, "ground": 2}
        a, b = self.sym_of[c["ref"]].pins
        ka, kb = (rank[(self.net(c["ref"], p.number) or {}).get("class")] for p in (a, b))
        return (a.number, b.number) if ka <= kb else (b.number, a.number)

    def cells(self, comps: list[dict[str, Any]]) -> list[Cell]:
        done: set[str] = set()
        out: list[Cell] = []
        by_ref = {c["ref"]: c for c in comps}
        two = {r for r in by_ref if len(self.sym_of[r].pins) == 2}
        for net in self.m.d["nets"]:  # series pairs, e.g. resistor and LED
            refs = [p["ref"] for p in net["pins"]]
            if net["class"] in ("power", "ground") or len(refs) != 2 or refs[0] == refs[1] or not set(refs) <= two - done:
                continue
            pair = [by_ref[r] for r in refs]
            tail = {r: (self.net(r, self.two_pin(by_ref[r])[1]) or {}).get("class") for r in refs}
            pair.sort(key=lambda c: tail[c["ref"]] == "ground")
            out.append(self.series(pair, net))
            done |= set(refs)
        for c in comps:
            if c["ref"] in done:
                continue
            cell, sym, rot = Cell([c["ref"]]), self.sym_of[c["ref"]], 0
            if c["ref"] in two:
                lead, _ = self.two_pin(c)
                upright = self.m.parts[c["partId"]]["category"] in PASSIVE
                rot = self.rotation(sym, lead, UP if upright else LEFT)
            self.add(cell, c, 0, 0, rot)
            out.append(cell)
        order = {c["ref"]: i for i, c in enumerate(comps)}
        passive = lambda cell: len(cell.refs) == 1 and self.m.parts[by_ref[cell.refs[0]]["partId"]]["category"] in PASSIVE
        return sorted(out, key=lambda cell: (passive(cell), min(order[r] for r in cell.refs)))

    def series(self, pair: list[dict[str, Any]], net: dict[str, Any]) -> Cell:
        cell = Cell([c["ref"] for c in pair])
        joint = {p["ref"]: p["pin"] for p in net["pins"]}
        a, b = pair
        ra = self.rotation(self.sym_of[a["ref"]], joint[a["ref"]], RIGHT)
        rb = self.rotation(self.sym_of[b["ref"]], joint[b["ref"]], LEFT)
        only = frozenset([net["name"]])
        ax, ay, _ = self.add(cell, a, 0, 0, ra, only)[net["name"]]
        gap = snap(max(10.16, text_w(net["name"]) + 7), True)
        probe = next(p for p in self.sym_of[b["ref"]].pins if p.number == joint[b["ref"]])
        ox, oy = rotate(probe.x, probe.y, rb)
        self.add(cell, b, ax + gap - ox, ay - oy, rb, only)
        cell.wire(ax, ay, ax + GRID, ay)
        cell.wire(ax + GRID, ay, ax + gap, ay)
        cell.wire(ax + GRID, ay, ax + GRID, ay - GRID)
        cell.label(net["name"], ax + GRID, ay - GRID, RIGHT, "passive")
        return cell

    def flags(self) -> list[Cell]:
        """PWR_FLAG only on supply nets that some pin consumes and no symbol drives."""
        out = []
        for net in self.m.d["nets"]:
            types = {p.type for q in net["pins"] if q["ref"] in self.sym_of for p in self.sym_of[q["ref"]].pins if p.number == q["pin"]}
            if net["class"] not in ("power", "ground") or "power_out" in types:
                continue
            cell = Cell([f"flag:{net['name']}"])
            cell.power(net["class"], net["name"], 0, 0, DOWN if net["class"] == "ground" else UP)
            cell.power("flag", "PWR_FLAG", 7.62, 0, UP)
            cell.wire(0, 0, 7.62, 0)
            out.append(cell)
        return out


# -- page layout --------------------------------------------------------------
@dataclass
class Frame:
    title: str
    cells: list[tuple[Cell, float, float]]
    w: float
    h: float
    key: str


def frame(key: str, title: str, cells: list[Cell], width: float) -> Frame:
    pad, head, gap = 3.81, 7.62, 3.81
    sizes = [(c.box[2] - c.box[0], c.box[3] - c.box[1]) for c in cells]
    alike = len(cells) > 2 and all(max(s[i] for s in sizes) - min(s[i] for s in sizes) < 10 for i in (0, 1))
    cw = max(s[0] for s in sizes)
    if alike:
        width = min(width, 2 * pad + math.ceil(math.sqrt(len(cells))) * (cw + gap))
    placed, x, y, row, right = [], pad, head, 0.0, 0.0
    for c, (w, h) in zip(cells, sizes):
        slot = cw if alike else w
        if x > pad and x + slot > width - pad + 1e-6:
            x, y, row = pad, y + row + gap, 0.0
        placed.append((c, snap(x - c.box[0], True), snap(y - c.box[1], True)))
        right, row = max(right, placed[-1][1] + c.box[2]), max(row, h + GRID)
        x += slot + gap
    bottom = max(dy + c.box[3] for c, _, dy in placed)
    return Frame(title, placed, snap(max(right + pad, text_w(title, 2.0) + 8), True), snap(bottom + pad, True), key)


def pack(frames: list[Frame]) -> tuple[tuple[str, float, float], dict[str, tuple[float, float]]]:
    """First-fit on a coarse grid, on the smallest sheet that holds everything."""
    for paper in PAPERS:
        _, W, H = paper
        x0, y0, x1, y1 = 15.24, 15.24, W - 14, H - 14
        taken = [(W - 122, H - 46, W, H)]  # title block
        spots: dict[str, tuple[float, float]] = {}
        for f in frames:
            free = [(max((x + f.w - x0) / (x1 - x0), (y + f.h - y0) / (y1 - y0)), y, x) for x in _steps(x0, x1 - f.w) for y in _steps(y0, y1 - f.h)
                    if not any(x < t[2] + GRID and x + f.w > t[0] - GRID and y < t[3] + GRID and y + f.h > t[1] - GRID for t in taken)]
            spot = min(free)[:0:-1] if free else None  # grow evenly in both directions, then top-left
            if spot is None:
                break
            spots[f.key] = spot
            taken.append((spot[0], spot[1], spot[0] + f.w, spot[1] + f.h))
        else:
            return paper, spots
    raise EngineError("schematic_too_large", "The schematic does not fit on an A1 sheet. Split the design into fewer parts per board.")


def _steps(a: float, b: float) -> list[float]:
    return [round(a + i * GRID, 4) for i in range(int((b - a) / GRID + 1e-6) + 1)] if b >= a else []


# -- S-expression output ------------------------------------------------------
def font(size: float = 1.27, bold: bool = False, just: str = "", hide: bool = False, color: tuple | None = None) -> list[Any]:
    f = S("font", S("size", size, size))
    if bold:
        f.append(S("bold", Sym("yes")))
    if color:
        f.append(S("color", *color))
    e = S("effects", f)
    if just:
        e.append(S("justify", *(Sym(j) for j in just.split())))
    if hide:
        e.append(S("hide", Sym("yes")))
    return e


def prop(name: str, value: str, x: float, y: float, rot: int, just: str = "", hide: bool = False, bold: bool = False) -> list[Any]:
    # KiCad turns field text with its symbol, so undo that to keep it horizontal.
    if just and rot in (90, 180):
        just = {"left": "right", "right": "left"}[just]
    return S("property", name, value, S("at", x, y, 90 if rot in (90, 270) else 0), font(just=just, hide=hide, bold=bold))


def render(m: Model) -> tuple[str, dict[str, Any]]:
    dr = Drawer(m)
    blocks = {b["id"]: b for b in m.d["architecture"]["blocks"]}
    order: list[str] = []
    for c in sorted(m.comps, key=lambda c: blocks.get(c["block"], {}).get("kind") != "controller"):
        if c["block"] not in order:
            order.append(c["block"])
    frames = []
    flags = dr.flags()
    for i, b in enumerate(order):
        cells = dr.cells([c for c in m.comps if c["block"] == b])
        if len(cells) and i == 0:
            cells += flags
        widest = max(c.box[2] - c.box[0] for c in cells)
        frames.append(frame(b, clean(blocks.get(b, {}).get("label", b), 40), cells, max(140.0, widest + 9)))
    if not frames:
        raise EngineError("empty_design", "The design has no parts on the board. Add at least one component.")
    paper, spots = pack(frames)

    body: list[Any] = []
    counters = {"#PWR": 0, "#FLG": 0}
    project = m.slug

    def symbol(lib_id: str, sym: Symbol, key: str, ref: str, x: float, y: float, rot: int, props: list[Any], bom: bool, pins: list[str]) -> None:
        node = S("symbol", S("lib_id", lib_id), S("at", x, y, rot), S("unit", 1), S("exclude_from_sim", Sym("no")), S("in_bom", bom), S("on_board", True), S("dnp", Sym("no")), S("uuid", m.uid("sym", key)))
        node += props
        node += [S("pin", p, S("uuid", m.uid("pin", key, p))) for p in pins]
        node.append(S("instances", S("project", project, S("path", "/" + m.root, S("reference", ref), S("unit", 1)))))
        body.append(node)

    def wire(x0: float, y0: float, x1: float, y1: float, key: str) -> None:
        body.append(S("wire", S("pts", S("xy", x0, y0), S("xy", x1, y1)), S("stroke", S("width", 0), S("type", Sym("default"))), S("uuid", m.uid("wire", key))))

    for f in frames:
        fx, fy = spots[f.key]
        body.append(S("rectangle", S("start", fx, fy), S("end", fx + f.w, fy + f.h), S("stroke", S("width", 0.2), S("type", Sym("default")), S("color", 120, 130, 145, 1)), S("fill", S("type", Sym("none"))), S("uuid", m.uid("frame", f.key))))
        body.append(S("text", f.title, S("exclude_from_sim", Sym("no")), S("at", fx + 3.0, fy + 3.6, 0), font(2.0, bold=True, just="left", color=(60, 70, 85, 1)), S("uuid", m.uid("title", f.key))))
        for cell, cx, cy in f.cells:
            X, Y = fx + cx, fy + cy
            key = cell.refs[0]
            for c, sym, x, y, rot, spots_ in cell.parts:
                part = m.parts[c["partId"]]
                extra = m.fields(c)
                hidden = lambda n, v: prop(n, v, X + x, Y + y, rot, hide=True)
                shown = lambda n, v, bold=False: prop(n, v, X + spots_[n][0], Y + spots_[n][1], rot, spots_[n][2], bold=bold) if n in spots_ else hidden(n, v)
                props = [shown("Reference", c["ref"], True), shown("Value", clean(c["value"], 24)), hidden("Footprint", part["kicad"]["footprint"]),
                         hidden("Datasheet", clean(sym.props.get("Datasheet", ""), 200)), hidden("Description", clean(part["name"], 120))]
                props += [shown(n, v) if n == "Label" else hidden(n, v) for n, v in extra.items()]
                symbol(sym.lib_id, sym, c["ref"], c["ref"], X + x, Y + y, rot, props, True, [p.number for p in sym.pins])
            for i, w in enumerate(cell.wires):
                wire(X + w[0], Y + w[1], X + w[2], Y + w[3], f"{key}/{i}")
            for i, (net, x, y, d, shape) in enumerate(cell.labels):
                ang, just = {RIGHT: (0, "left"), LEFT: (180, "right"), UP: (90, "left"), DOWN: (270, "right")}[d]
                body.append(S("global_label", net, S("shape", Sym(shape)), S("at", X + x, Y + y, ang), S("fields_autoplaced", Sym("yes")), font(just=just), S("uuid", m.uid("label", key, i)),
                              S("property", "Intersheetrefs", "${INTERSHEET_REFS}", S("at", X + x, Y + y, 0), font(just="left", hide=True))))
            for i, (x, y) in enumerate(cell.ncs):
                body.append(S("no_connect", S("at", X + x, Y + y), S("uuid", m.uid("nc", key, i))))
            for i, (kind, net, x, y, d) in enumerate(cell.powers):
                if kind == "flag":
                    lib_id, rot, prefix = "power:PWR_FLAG", {UP: 0, LEFT: 90, DOWN: 180, RIGHT: 270}[d], "#FLG"
                elif kind == "ground":
                    lib_id, rot, prefix = "power:GND", {DOWN: 0, RIGHT: 90, UP: 180, LEFT: 270}[d], "#PWR"
                else:
                    lib_id = f"power:{net}" if has_symbol("power", net) else "power:VCC"
                    rot, prefix = {UP: 0, LEFT: 90, DOWN: 180, RIGHT: 270}[d], "#PWR"
                sym = dr.use(lib_id)
                counters[prefix] += 1
                ref = f"{prefix}{counters[prefix]:02d}"
                far = 3.3 if d[0] else 3.9
                px, py = X + x + d[0] * far, Y + y + d[1] * far
                just = {RIGHT: "left", LEFT: "right"}.get(d, "")
                props = [prop("Reference", ref, X + x, Y + y, rot, hide=True), prop("Value", net, px, py, rot, just),
                         prop("Footprint", "", X + x, Y + y, rot, hide=True), prop("Datasheet", "", X + x, Y + y, rot, hide=True), prop("Description", "", X + x, Y + y, rot, hide=True)]
                symbol(lib_id, sym, f"{key}/pwr{i}", ref, X + x, Y + y, rot, props, True, [p.number for p in sym.pins])

    # Junctions where three wires meet.
    ends: dict[tuple[float, float], int] = {}
    for w in (n for n in body if n[0] == "wire"):
        for p in w[1][1:]:
            ends[(round(p[1], 3), round(p[2], 3))] = ends.get((round(p[1], 3), round(p[2], 3)), 0) + 1
    body += [S("junction", S("at", *k), S("diameter", 0), S("color", 0, 0, 0, 0), S("uuid", m.uid("junction", *k))) for k, n in sorted(ends.items()) if n > 2]

    doc = S("kicad_sch", S("version", 20250114), S("generator", "matterwright"), S("generator_version", "1.0"), S("uuid", m.root), S("paper", paper[0]),
            S("title_block", S("title", m.name), S("rev", m.revision), S("company", "Generated by MatterWright"), S("comment", 1, "Labels with the same name are connected"), S("comment", 2, clean(m.d["product"]["summary"], 70))),
            S("lib_symbols", *(s.node for _, s in sorted(dr.symbols.items()))), *body,
            S("sheet_instances", S("path", "/", S("page", "1"))), S("embedded_fonts", Sym("no")))
    return dump(doc) + "\n", {"paper": paper[0], "frames": len(frames), "symbols": len(m.comps), "powerFlags": len(flags)}


def bom_rows(m: Model) -> list[list[Any]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for c in m.comps:
        groups.setdefault((c["partId"], c["value"]), []).append(c)
    rows = []
    for (pid, value), cs in groups.items():
        p = m.parts[pid]
        rows.append([" ".join(c["ref"] for c in cs), len(cs), value, p["name"], p["manufacturer"], p["mpn"], p["kicad"]["footprint"], p.get("assembly", "")])
    return rows


BOM_HEADER = ["References", "Quantity", "Value", "Description", "Manufacturer", "Manufacturer part number", "Footprint", "Assembly"]
