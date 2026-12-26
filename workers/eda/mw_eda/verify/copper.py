"""An independent reading of a .kicad_pcb file.

Nothing here uses pcbnew, the generator, or the net labels KiCad stores on
tracks to decide what is connected: islands come from copper geometry alone.
Millimetres throughout, y down.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Iterator

Pt = tuple[float, float]
EPS = 1e-4
LAYERS = ("F.Cu", "B.Cu")


# -- file reader --------------------------------------------------------------
def read_tree(text: str) -> list[Any]:
    """Tiny S-expression reader. Strings and bare words both become str."""
    root: list[Any] = []
    stack = [root]
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in " \t\r\n":
            i += 1
        elif c == "(":
            new: list[Any] = []
            stack[-1].append(new)
            stack.append(new)
            i += 1
        elif c == ")":
            stack.pop()
            if not stack:
                raise ValueError("unexpected closing bracket")
            i += 1
        elif c == '"':
            out = []
            i += 1
            while text[i] != '"':
                if text[i] == "\\":
                    i += 1
                    out.append({"n": "\n", "t": "\t"}.get(text[i], text[i]))
                else:
                    out.append(text[i])
                i += 1
            stack[-1].append("".join(out))
            i += 1
        else:
            j = i
            while j < n and text[j] not in ' \t\r\n()"':
                j += 1
            stack[-1].append(text[i:j])
            i = j
    if len(stack) != 1 or len(root) != 1:
        raise ValueError("file is cut short")
    return root[0]


def every(node: list[Any], *names: str) -> Iterator[list[Any]]:
    for c in node:
        if isinstance(c, list) and c and c[0] in names:
            yield c


def first(node: list[Any], name: str) -> list[Any] | None:
    return next(every(node, name), None)


def nums(node: list[Any] | None, default: tuple[float, ...] = ()) -> tuple[float, ...]:
    return tuple(float(v) for v in node[1:] if not isinstance(v, list)) if node else default


# -- shapes: a core (point, segment or polygon) grown by a radius -------------
@dataclass
class Shape:
    pts: list[Pt]
    r: float
    closed: bool = False
    box: tuple[float, float, float, float] = field(init=False)

    def __post_init__(self) -> None:
        xs, ys = [p[0] for p in self.pts], [p[1] for p in self.pts]
        self.box = (min(xs) - self.r, min(ys) - self.r, max(xs) + self.r, max(ys) + self.r)

    def edges(self) -> Iterator[tuple[Pt, Pt]]:
        p = self.pts
        if len(p) == 1:
            yield p[0], p[0]
            return
        for a, b in zip(p, p[1:]):
            yield a, b
        if self.closed:
            yield p[-1], p[0]


def point_seg(p: Pt, a: Pt, b: Pt) -> float:
    dx, dy = b[0] - a[0], b[1] - a[1]
    q = dx * dx + dy * dy
    t = 0.0 if q == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / q))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def seg_seg(a: Pt, b: Pt, c: Pt, d: Pt) -> float:
    def side(p: Pt, q: Pt, r: Pt) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    if side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0:
        return 0.0
    return min(point_seg(a, c, d), point_seg(b, c, d), point_seg(c, a, b), point_seg(d, a, b))


def inside(p: Pt, poly: list[Pt]) -> bool:
    x, y = p
    hit = False
    j = len(poly) - 1
    for i in range(len(poly)):
        (xi, yi), (xj, yj) = poly[i], poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def touching(s: Shape, t: Shape) -> bool:
    reach = s.r + t.r + EPS
    if s.box[0] > t.box[2] + EPS or s.box[2] < t.box[0] - EPS or s.box[1] > t.box[3] + EPS or s.box[3] < t.box[1] - EPS:
        return False
    if s.closed and inside(t.pts[0], s.pts) or t.closed and inside(s.pts[0], t.pts):
        return True
    small, big = (s, t) if len(s.pts) <= len(t.pts) else (t, s)
    x0, y0, x1, y1 = small.box
    pad = big.r + EPS
    near = [(a, b) for a, b in big.edges() if min(a[0], b[0]) <= x1 + pad and max(a[0], b[0]) >= x0 - pad and min(a[1], b[1]) <= y1 + pad and max(a[1], b[1]) >= y0 - pad]
    return any(seg_seg(a, b, c, d) <= reach for c, d in small.edges() for a, b in near)


def turn(p: Pt, deg: float) -> Pt:
    """KiCad rotation: counter-clockwise on screen with y down."""
    a = math.radians(deg)
    return (p[0] * math.cos(a) + p[1] * math.sin(a), -p[0] * math.sin(a) + p[1] * math.cos(a))


def arc_points(a: Pt, m: Pt, b: Pt, tol: float = 0.002) -> list[Pt]:
    d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]))
    if abs(d) < 1e-12:
        return [a, b]
    sq = [p[0] ** 2 + p[1] ** 2 for p in (a, m, b)]
    cx = (sq[0] * (m[1] - b[1]) + sq[1] * (b[1] - a[1]) + sq[2] * (a[1] - m[1])) / d
    cy = (sq[0] * (b[0] - m[0]) + sq[1] * (a[0] - b[0]) + sq[2] * (m[0] - a[0])) / d
    r = math.hypot(a[0] - cx, a[1] - cy)
    t0, tm, t1 = (math.atan2(p[1] - cy, p[0] - cx) for p in (a, m, b))
    sweep = (t1 - t0) % math.tau
    if (tm - t0) % math.tau > sweep:
        sweep -= math.tau
    steps = max(2, math.ceil(abs(sweep) / (2 * math.acos(max(0.0, 1 - tol / max(r, tol))))))
    return [(cx + r * math.cos(t0 + sweep * k / steps), cy + r * math.sin(t0 + sweep * k / steps)) for k in range(steps + 1)]


def outline_points(pts: list[Any]) -> list[Pt]:
    out: list[Pt] = []
    for c in pts[1:]:
        if c[0] == "xy":
            out.append((float(c[1]), float(c[2])))
        elif c[0] == "arc":
            out += arc_points(*(nums(first(c, k))[:2] for k in ("start", "mid", "end")))
    return out


def graphic(g: list[Any]) -> list[Shape]:
    """Drawn copper: line, rectangle, circle, arc, polygon."""
    kind = g[0].split("_", 1)[1]
    stroke = first(g, "stroke")
    w = nums(first(stroke, "width") if stroke else first(g, "width"), (0.0,))[0] / 2
    fill = first(g, "fill")
    solid = bool(fill) and fill[1] in ("yes", "solid")
    at = lambda k: nums(first(g, k))[:2]
    if kind == "line":
        return [Shape([at("start"), at("end")], w)]
    if kind == "rect":
        (x0, y0), (x1, y1) = at("start"), at("end")
        ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        return [Shape(ring, w, True)] if solid else [Shape(ring + ring[:1], w)]
    if kind == "circle":
        c, e = at("center"), at("end")
        r = math.dist(c, e)
        ring = [(c[0] + r * math.cos(k * math.tau / 72), c[1] + r * math.sin(k * math.tau / 72)) for k in range(73)]
        return [Shape([c], r + w)] if solid else [Shape(ring, w)]
    if kind == "arc":
        return [Shape(arc_points(at("start"), at("mid"), at("end")), w)]
    if kind == "poly":
        ring = outline_points(first(g, "pts"))
        return [Shape(ring, w, True)] if solid else [Shape(ring + ring[:1], w)]
    raise ValueError(kind)


def pad_shapes(p: list[Any], centre: Pt, angle: float) -> list[Shape]:
    kind = p[3]
    w, h = nums(first(p, "size"))[:2]
    drill = first(p, "drill")
    offset = nums(first(drill, "offset")) if drill and first(drill, "offset") else (0.0, 0.0)

    def put(q: Pt) -> Pt:
        x, y = turn((q[0] + offset[0], q[1] + offset[1]), angle)
        return (centre[0] + x, centre[1] + y)

    if kind == "circle":
        return [Shape([put((0, 0))], w / 2)]
    if kind == "oval":
        d, r = abs(w - h) / 2, min(w, h) / 2
        return [Shape([put((-d, 0)), put((d, 0))] if w > h else [put((0, -d)), put((0, d))], r)]
    x, y = w / 2, h / 2
    if kind == "rect":
        return [Shape([put(q) for q in ((-x, -y), (x, -y), (x, y), (-x, y))], 0, True)]
    if kind == "trapezoid":
        dy, dx = nums(first(p, "rect_delta"), (0.0, 0.0))[:2]
        return [Shape([put(q) for q in ((-x + dx / 2, -y - dy / 2), (x - dx / 2, -y + dy / 2), (x + dx / 2, y - dy / 2), (-x - dx / 2, y + dy / 2))], 0, True)]
    if kind == "roundrect":
        r = nums(first(p, "roundrect_rratio"), (0.25,))[0] * min(w, h)
        cut = nums(first(p, "chamfer_ratio"), (0.0,))[0] * min(w, h)
        flat = set((first(p, "chamfer") or [""])[1:])
        ring: list[Pt] = []
        for name, sx, sy, a0 in (("top_left", -1, -1, 180), ("top_right", 1, -1, 270), ("bottom_right", 1, 1, 0), ("bottom_left", -1, 1, 90)):
            if name in flat and cut > 0:
                two = [(sx * (x - cut), sy * y), (sx * x, sy * (y - cut))]
                ring += two if sx == sy * -1 else two[::-1]
            else:
                ring += [(sx * (x - r) + r * math.cos(math.radians(a0 + k * 7.5)), sy * (y - r) + r * math.sin(math.radians(a0 + k * 7.5))) for k in range(13)]
        return [Shape([put(q) for q in ring], 0, True)]
    if kind == "custom":
        opt = first(p, "options")
        anchor = first(opt, "anchor")[1] if opt and first(opt, "anchor") else "circle"
        out = [Shape([put((0, 0))], w / 2)] if anchor == "circle" else [Shape([put(q) for q in ((-x, -y), (x, -y), (x, y), (-x, y))], 0, True)]
        for g in first(p, "primitives") or []:
            if isinstance(g, list) and g[0].startswith("gr_"):
                out += [Shape([put(q) for q in s.pts], s.r, s.closed) for s in graphic(g)]
        return out
    raise ValueError(f"pad shape {kind}")


# -- board model --------------------------------------------------------------
@dataclass
class Copper:
    kind: str  # pad, track, via, pour, drawing
    layers: dict[str, list[Shape]]
    net: str
    at: Pt
    ref: str = ""
    pin: str = ""


@dataclass
class Part:
    ref: str
    lib_id: str
    at: Pt
    board_only: bool
    pads: list[Copper] = field(default_factory=list)


@dataclass
class BoardFile:
    parts: list[Part]
    copper: list[Copper]
    bare_holes: list[Shape]
    unsupported: list[str]


def cu_layers(names: list[str]) -> list[str]:
    out = []
    for n in names:
        if n in ("*.Cu", "F&B.Cu"):
            out += LAYERS
        elif n.endswith(".Cu"):
            out.append(n)
    return sorted(set(out))


def load(text: str) -> BoardFile:
    tree = read_tree(text)
    if tree[0] != "kicad_pcb":
        raise ValueError("not a KiCad board")
    code = {n[1]: n[2] for n in every(tree, "net") if len(n) > 2}

    def net_of(item: list[Any]) -> str:
        n = first(item, "net")
        return "" if not n else n[2] if len(n) > 2 else code.get(n[1], n[1])

    b = BoardFile([], [], [], [])

    def drawings(node: list[Any], prefix: str, place: Any, owner: str) -> None:
        for g in node:
            if not isinstance(g, list) or not g or not isinstance(g[0], str) or not g[0].startswith(prefix):
                continue
            lay = first(g, "layer") or first(g, "layers")
            for layer in cu_layers(lay[1:] if lay else []):
                try:
                    shapes = [Shape([place(q) for q in s.pts], s.r, s.closed) for s in graphic(g)]
                except (ValueError, TypeError, IndexError):
                    b.unsupported.append(f"{g[0]} on {layer}" + (f" in {owner}" if owner else ""))
                    continue
                b.copper.append(Copper("drawing", {layer: shapes}, net_of(g), shapes[0].pts[0], owner))

    for f in every(tree, "footprint"):
        x, y, *rot = nums(first(f, "at"))
        angle = rot[0] if rot else 0.0
        props = {p[1]: p[2] for p in every(f, "property")}
        attrs = first(f, "attr") or []
        part = Part(props.get("Reference", ""), f[1], (x, y), "board_only" in attrs)

        def place(q: Pt) -> Pt:
            dx, dy = turn(q, angle)
            return (x + dx, y + dy)

        for p in every(f, "pad"):
            px, py, *pr = nums(first(p, "at"))
            centre, pa = place((px, py)), pr[0] if pr else 0.0
            drill = first(p, "drill")
            if first(p, "remove_unused_layers") and first(p, "remove_unused_layers")[1:] != ["no"]:
                b.unsupported.append(f"pad {p[1]} of {part.ref} has layers removed")
            if p[2] == "np_thru_hole":
                size = nums(first(p, "size"))
                if drill:
                    d = [v for v in (first(p, "drill") or [])[1:] if not isinstance(v, list) and v != "oval"]
                    dw, dh = float(d[0]), float(d[-1])
                    k = abs(dw - dh) / 2
                    ends = [(-k, 0.0), (k, 0.0)] if dw > dh else [(0.0, -k), (0.0, k)]
                    b.bare_holes.append(Shape([(centre[0] + turn(e, pa)[0], centre[1] + turn(e, pa)[1]) for e in ends], min(dw, dh) / 2))
                    if size and max(size) <= max(dw, dh) + EPS:
                        continue
            layers = cu_layers(first(p, "layers")[1:])
            if not layers:
                continue
            shapes = pad_shapes(p, centre, pa)
            c = Copper("pad", {k: shapes for k in layers}, net_of(p), centre, part.ref, p[1])
            part.pads.append(c)
            b.copper.append(c)
        drawings(f, "fp_", place, part.ref)
        b.parts.append(part)
    for t in every(tree, "segment", "arc"):
        s, e, w = nums(first(t, "start"))[:2], nums(first(t, "end"))[:2], nums(first(t, "width"))[0]
        pts = [s, e] if t[0] == "segment" else arc_points(s, nums(first(t, "mid"))[:2], e)
        b.copper.append(Copper("track", {first(t, "layer")[1]: [Shape(pts, w / 2)]}, net_of(t), s))
    for v in every(tree, "via"):
        at = nums(first(v, "at"))[:2]
        shape = [Shape([at], nums(first(v, "size"))[0] / 2)]
        b.copper.append(Copper("via", {k: shape for k in cu_layers(first(v, "layers")[1:])}, net_of(v), at))
    for z in every(tree, "zone"):
        if first(z, "keepout"):
            continue
        legacy = first(z, "filled_areas_thickness")
        r = 0.0 if legacy and legacy[1] == "no" else nums(first(z, "min_thickness"), (0.0,))[0] / 2
        for fp in every(z, "filled_polygon"):
            pts = outline_points(first(fp, "pts"))
            if len(pts) > 2:
                b.copper.append(Copper("pour", {first(fp, "layer")[1]: [Shape(pts, r, True)]}, net_of(z), pts[0]))
    drawings(tree, "gr_", lambda q: q, "")
    return b


def islands(b: BoardFile) -> tuple[list[int], list[int]]:
    """Group touching copper. Returns an island number per item and the items a bare hole cuts through."""
    cut = [i for i, c in enumerate(b.copper) if c.kind == "track" and any(touching(Shape(s.pts, 0.0), h) for shapes in c.layers.values() for s in shapes for h in b.bare_holes)]
    parent = list(range(len(b.copper)))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    dead = set(cut)
    for layer in LAYERS:
        # Sweep by left edge so only overlapping boxes are compared.
        items = sorted((s.box[0], i, k) for i, c in enumerate(b.copper) if i not in dead for k, s in enumerate(c.layers.get(layer, [])))
        shapes = [(i, b.copper[i].layers[layer][k]) for _, i, k in items]
        active: list[tuple[int, Shape]] = []
        for i, s in shapes:
            active = [(j, t) for j, t in active if t.box[2] >= s.box[0] - EPS]
            for j, t in active:
                if root(i) != root(j) and touching(s, t):
                    parent[root(i)] = root(j)
            active.append((i, s))
    return [root(i) for i in range(len(b.copper))], cut
