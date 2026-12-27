"""Builds the two shells from a resolved plan."""
from __future__ import annotations

import math
from dataclasses import replace

from mw_engine import EngineError

from .kernel import cq
from .layout import BOSS_GAP, GAP, LIP_BOARD_GAP, LIP_HEIGHT, SCREW_RUNOUT, SEAM_FIT, Plan, Shape2, air, overlap
from .styles import EMBED, FLUTE

V = cq.Vector
UP = V(0, 0, 1)


def outline(cx: float, cy: float, w: float, h: float, r: float, z: float, soft: bool) -> cq.Wire:
    """Closed rounded rectangle. `soft` corners ease in and out of the curve instead of starting abruptly."""
    r = min(r, w / 2 - 0.01, h / 2 - 0.01)
    if r < 0.05:
        p = [V(cx + sx * w / 2, cy + sy * h / 2, z) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        return cq.Wire.assembleEdges([cq.Edge.makeLine(p[i], p[(i + 1) % 4]) for i in range(4)])
    reach = min(1.5 * r, w / 2 - 0.005, h / 2 - 0.005) if soft else r
    handle = (2.3431 * r - reach) / 3
    corners = [(1, -1), (1, 1), (-1, 1), (-1, -1)]      # counter-clockwise from front right
    edges, ends = [], []
    for sx, sy in corners:
        x, y = cx + sx * w / 2, cy + sy * h / 2
        along_x = lambda d: V(x - sx * d, y, z)         # noqa: E731, B023
        along_y = lambda d: V(x, y - sy * d, z)         # noqa: E731, B023
        first, second = (along_x, along_y) if sx * sy < 0 else (along_y, along_x)
        a, b = first(reach), second(reach)
        if soft:
            corner = cq.Edge.makeBezier([a, first(handle), second(handle), b])
        else:
            k = r * (1 - math.sqrt(0.5))
            corner = cq.Edge.makeThreePointArc(a, V(x - sx * k, y - sy * k, z), b)
        ends.append((a, b))
        edges.append(corner)
    out = []
    for i, e in enumerate(edges):
        out.append(e)
        a, b = ends[i][1], ends[(i + 1) % 4][0]
        if (b - a).Length > 1e-6:
            out.append(cq.Edge.makeLine(a, b))
    return cq.Wire.assembleEdges(out)


def prism(wire: cq.Wire, height: float) -> cq.Solid:
    return cq.Solid.extrudeLinear(wire, [], V(0, 0, height))


def cylinder(x: float, y: float, r: float, z0: float, z1: float) -> cq.Solid:
    return cq.Solid.makeCylinder(r, z1 - z0, V(x, y, z0), UP)


def cone(x: float, y: float, r0: float, r1: float, z0: float, z1: float) -> cq.Solid:
    return cq.Solid.makeCone(r0, r1, z1 - z0, V(x, y, z0), UP)


def wire2(s: Shape2, z: float) -> cq.Wire:
    if s.kind == "circle":
        return cq.Wire.makeCircle(s.w / 2, V(s.x, s.y, z), UP)
    w = outline(s.x, s.y, s.w, s.h, s.r, z, False)
    return w.rotate(V(s.x, s.y, z), V(s.x, s.y, z + 1), s.rot) if s.rot else w


def block(s: Shape2, z0: float, z1: float) -> cq.Solid:
    return prism(wire2(s, z0), z1 - z0)


def flare(s: Shape2, d: float, z: float, run: float = 0.0) -> cq.Solid:
    """Sloped edge of an opening: d deep, ending at height z, widening by `run` per side (45 degrees when it is 0)."""
    over = 0.2          # past the face, so no zero-thickness skin is left
    big = s.grown((run or d) * (d + over) / d)
    if s.kind == "circle":
        return cone(s.x, s.y, s.w / 2, big.w / 2, z - d, z + over)
    return cq.Solid.makeLoft([wire2(s, z - d), wire2(big, z + over)], True)


def one_solid(shape: cq.Shape, name: str) -> cq.Solid:
    solids = shape.Solids()
    if len(solids) != 1 or not solids[0].isValid():
        raise EngineError("geometry_failed", f"The {name} did not come out as one valid solid ({len(solids)} pieces)")
    return solids[0]


def _port_cut(p, plan: Plan, z0: float | None = None) -> cq.Solid:
    """Rounded slot through the wall in front of a connector, from just behind its mouth outward."""
    far = plan.c + plan.wall + 6
    r = min(p.open_h / 2 - 0.05, 3.2)
    s = outline(0, 0, p.open_w, p.open_h, r, 0, False)
    rim = plan.c + plan.wall            # outer face, measured from the board edge
    slot = prism(s, far + 0.1).moved(cq.Location(V(0, 0, 0)))
    mouth = cq.Solid.makeLoft([outline(0, 0, p.open_w, p.open_h, r, rim - 0.7, False), outline(0, 0, p.open_w + 1.8, p.open_h + 1.8, r + 0.9, rim + 0.2, False)], True)
    tool = slot.fuse(mouth)
    # Local x runs along the wall, local y up, local z outward.
    edge = {"rear": (p.x, 0.0, (-1, 0, 0), (0, 1, 0)), "front": (p.x, -plan.H, (1, 0, 0), (0, -1, 0)),
            "right": (plan.W, p.y, (0, 1, 0), (1, 0, 0)), "left": (0.0, p.y, (0, -1, 0), (-1, 0, 0))}[p.side]
    frame = cq.Plane(origin=(edge[0], edge[1], p.z), xDir=edge[2], normal=edge[3])
    return tool.moved(frame.location)


def fluted(cx: float, cy: float, w: float, h: float, r: float, z: float, ports: list) -> cq.Wire:
    """The outline of a case with sharp-start corners, with grooves let into it. Plain beside a cable opening and beside a tight corner."""
    pitch, land = 3.2, 1.0
    r = min(r, w / 2 - 0.01, h / 2 - 0.01)
    # Runs in order: start, unit direction, length, and for corners the centre.
    X, Y = w / 2 - r, h / 2 - r
    sides = [("front", (-X, -h / 2), (1, 0), 2 * X), ("right", (w / 2, -Y), (0, 1), 2 * Y), ("rear", (X, h / 2), (-1, 0), 2 * X), ("left", (-w / 2, Y), (0, -1), 2 * Y)]
    centres = [(X, -Y), (X, Y), (-X, Y), (-X, -Y)]
    edges = []

    def run(length: float, at, clear) -> None:
        """at(s) gives a point and its inward normal. Grooves are centred on the run."""
        n = int(length / pitch)
        step = length / n if n else length
        here = 0.0
        put = lambda s, inward=0.0: V(cx + at(s)[0][0] + at(s)[1][0] * inward, cy + at(s)[0][1] + at(s)[1][1] * inward, z)        # noqa: E731

        def plain(a: float, b: float) -> None:
            if b - a > 1e-6:
                straight = (put(a) + put(b)) * 0.5
                edges.append(cq.Edge.makeLine(put(a), put(b)) if (straight - put((a + b) / 2)).Length < 1e-7 else cq.Edge.makeThreePointArc(put(a), put((a + b) / 2), put(b)))
        for k in range(n):
            a, b = k * step + land / 2, (k + 1) * step - land / 2
            if not clear(a, b):
                continue
            plain(here, a)
            edges.append(cq.Edge.makeThreePointArc(put(a), put((a + b) / 2, FLUTE), put(b)))
            here = b
        plain(here, length)

    for (side, (x, y), (dx, dy), length), (ax, ay) in zip(sides, centres):
        blocked = [((q.x if dx else q.y) - ((cx if dx else cy)), q.open_w / 2 + 2.0) for q in ports if q.side == side]
        if length > 1e-6:
            run(length, lambda s: ((x + dx * s, y + dy * s), (-dy, dx)),                                # noqa: B023
                lambda a, b: a >= 3 - r and length - b >= 3 - r and all(abs((x + dx * (a + b) / 2 if dx else y + dy * (a + b) / 2) - m) > half + (b - a) / 2 for m, half in blocked))        # noqa: B023
        start = math.atan2(-dx, dy)
        turn = lambda s: (math.cos(start + s / r), math.sin(start + s / r))                             # noqa: E731, B023
        if r > 0.05:
            run(math.pi / 2 * r, lambda s: ((ax + r * turn(s)[0], ay + r * turn(s)[1]), (-turn(s)[0], -turn(s)[1])), lambda a, b: r >= 3)        # noqa: B023
    return cq.Wire.assembleEdges(edges)


def _block(cx: float, cy: float, w: float, h: float, r: float, z0: float, z1: float, eased: bool, edge: float, rolled: bool, foot=None) -> cq.Shape:
    """Rounded block whose top edge is rolled or cut at 45 degrees. `foot` shapes the lower edge."""
    body = prism(outline(cx, cy, w, h, r, z0, eased), z1 - z0)
    if foot:
        body = foot(body, [e for e in body.Edges() if e.BoundingBox().zmax < z0 + 1e-3])
    if edge > 0.05:
        rim = [e for e in body.Edges() if e.BoundingBox().zmin > z1 - 1e-3]
        body = body.fillet(edge, rim) if rolled else body.chamfer(edge, None, rim)
    return body


def _tabs(p: Plan) -> list[Shape2]:
    """Where tongues can reach down from the lid into the tray: up to two a side, clear of every part."""
    t = max(p.mech["process"]["minWallMm"] + 0.1, 1.4)
    out: list[Shape2] = []
    x0, x1, y0, y1 = -p.c, p.W + p.c, -p.H - p.c, p.c
    busy = [i.body for i in p.items] + [Shape2("circle", k["x"], k["y"], k["d"] + 2.4, k["d"] + 2.4) for k in p.caps.values()]
    busy += [q.pocket or q.frame or q.shapes[0] for q in p.cuts]
    busy += [Shape2("rect", q.x, q.y, *((q.open_w + 4, 8) if q.side in ("front", "rear") else (8, q.open_w + 4))) for q in p.ports]
    for flat, at, a, b in ((True, y0, x0, x1), (True, y1, x0, x1), (False, x0, y0, y1), (False, x1, y0, y1)):
        run = b - a - 2 * (1.5 * p.r_in + 0.5)
        size = min(12.0, run * 0.3)
        if size < 4:
            continue
        inward = 1 if at in (x0, y0) else -1
        found = 0
        for k in (0.2, 0.8, 0.35, 0.65, 0.5):
            along, across = (a + b) / 2 + (k - 0.5) * (run - size), at + inward * (SEAM_FIT + t / 2)
            s = Shape2("rect", along, across, size, t) if flat else Shape2("rect", across, along, t, size)
            if found < 2 and not any(overlap(s, o, max(air(p.mech), GAP) + 0.1) for o in busy) and not any(overlap(s, o, 1.0) for o in out):
                out.append(s)
                found += 1
    return out


def _to_wall(p: Plan, s: Shape2) -> Shape2:
    """The strip between a tongue and the wall it hangs from."""
    x0, x1, y0, y1 = -p.c, p.W + p.c, -p.H - p.c, p.c
    if s.w > s.h:
        out = y0 if s.y < (y0 + y1) / 2 else y1
        return replace(s, y=(s.y + out + math.copysign(EMBED, out - s.y)) / 2, h=abs(out - s.y) + EMBED)
    out = x0 if s.x < (x0 + x1) / 2 else x1
    return replace(s, x=(s.x + out + math.copysign(EMBED, out - s.x)) / 2, w=abs(out - s.x) + EMBED)


def _top(p: Plan, edge: float) -> cq.Solid:
    cx, cy = p.center
    ow, oh = p.outer
    w, st, look = p.wall, p.look.style, replace(p.look, edge=edge)
    # The lower edge turns under, so the seam and the base behind it stay in shadow.
    body = _block(cx, cy, ow, oh, p.r_out, p.seam, p.plane, p.look.eased, edge, st.round,
                  lambda b, foot: b.fillet(look.foot, foot) if look.foot_round else b.chamfer(look.foot, None, foot))
    if st.fluted:
        body = body.intersect(prism(fluted(cx, cy, ow, oh, p.r_out, p.seam, p.ports), p.plane - p.seam))
    # The inside follows the edge, so the wall keeps its thickness all the way round.
    cavity = _block(cx, cy, ow - 2 * w, oh - 2 * w, p.r_in, p.seam - 1, p.under, p.look.eased, look.inner_edge(w), st.round)
    shell = body.cut(cavity)

    adds, cuts = [], []
    f = p.mech["fastener"]
    pilot = f["pilotDiameterMm"] / 2
    rib_t = max(1.6, p.mech["process"]["minWallMm"])
    x0, x1, y0, y1 = -p.c, p.W + p.c, -p.H - p.c, p.c
    for h in p.holes:
        x, y = h["x"], -h["y"]
        adds.append(cylinder(x, y, p.boss_r, BOSS_GAP, p.under + EMBED))
        # Two short ribs tie the boss to the nearest walls.
        for rib in (Shape2("rect", (x + (x0 if x - x0 < x1 - x else x1)) / 2, y, min(x - x0, x1 - x) + 0.6, rib_t),
                    Shape2("rect", x, (y + (y0 if y - y0 < y1 - y else y1)) / 2, rib_t, min(y - y0, y1 - y) + 0.6)):
            clear = not any(overlap(rib, i.body, air(p.mech) + 0.2) for i in p.items) and not any(overlap(rib, s, 0.8) for q in p.cuts for s in [*q.shapes, *([q.pocket] if q.pocket else [])])
            if max(rib.w, rib.h) < 14 and clear and p.under > max(3, p.seam + 1):
                adds.append(block(rib, max(2.0, p.seam + EMBED), p.under + EMBED))
        tip = p.grip + SCREW_RUNOUT
        cuts.append(cylinder(x, y, pilot, -1, tip))
        cuts.append(cone(x, y, pilot + 0.5, pilot, BOSS_GAP - 0.01, BOSS_GAP + 0.5))
    for q in p.cuts:
        if q.frame:
            adds.append(block(q.frame, q.frame_z, p.under + EMBED).intersect(prism(outline(cx, cy, ow - 2 * (w - EMBED), oh - 2 * (w - EMBED), p.r_in + EMBED, p.seam, p.look.eased), p.under + EMBED - p.seam)))
    if st.tray:
        tabs = _tabs(p)
        for s in tabs:
            adds.append(block(s, 0.5, min(p.seam + 3, p.under + EMBED)))
            adds.append(block(_to_wall(p, s), p.seam + EMBED, min(p.seam + 3, p.under + EMBED)))
        if len(tabs) < 2:
            p.notes.append("No room for tongues between lid and tray; the screws alone line them up")
    shell = shell.fuse(*[s for a in adds for s in a.Solids()])
    for q in p.cuts:
        face = p.plane - (q.recess_depth if q.recess else 0)
        for s in q.shapes:
            cuts.append(block(s, p.under - 3 if q.purpose != "vent" else p.under - 0.5, p.plane + 1))
            if q.funnel:
                cuts.append(flare(s, q.funnel, p.plane, q.run))
            elif q.chamfer and len(q.shapes) == 1:
                cuts.append(flare(s, q.chamfer, face))
        if q.recess:
            cuts.append(flare(q.recess.grown(-q.recess_depth), q.recess_depth, p.plane))
        if q.pocket:
            cuts.append(block(q.pocket, p.under - 1, q.pocket_top))
    cuts += [_port_cut(port, p) for port in p.ports]
    return one_solid(shell.cut(*cuts).clean(), "top shell")


def tilted(p: Plan, shape: cq.Shape) -> cq.Shape:
    """Put something modelled on a flat floor (z = 0 at the front edge) onto the tilted underside."""
    a = V(0, p.front, 0)
    return shape.rotate(a, a + V(1, 0, 0), -p.tilt).translate(V(0, 0, p.floor))


def _base(p: Plan, edge: float) -> cq.Solid:
    cx, cy = p.center
    ow, oh = p.outer
    w, st, inset = p.wall, p.look.style, p.look.inset
    low = p.floor_at(cy + oh / 2) - 5

    body = prism(outline(cx, cy, ow - 2 * inset, oh - 2 * inset, max(p.r_out - inset, 0.8) if inset else p.r_out, low, p.look.eased), p.seam - low)
    big = 4 * (ow + oh)
    under = tilted(p, cq.Solid.makeBox(big, big, big, V(cx - big / 2, cy - big / 2, -big)))
    body = one_solid(body.cut(under), "base")
    slope = math.tan(math.radians(p.tilt))
    rim = [e for e in body.Edges() if all(abs(v.Z - (p.floor - (v.Y - p.front) * slope)) < 1e-3 for v in e.Vertices())]
    if edge > 0.2:
        body = body.chamfer(edge, None, rim)
    raised = under.translate(V(0, 0, w / math.cos(math.radians(p.tilt))))
    if st.tray:         # the wall goes up past the board; tongues on the lid drop inside it
        body = body.chamfer(0.4, None, [e for e in body.Edges() if e.BoundingBox().zmin > p.seam - 1e-3])
        reach = p.seam
        shell = body.cut(prism(outline(cx, cy, ow - 2 * w, oh - 2 * w, p.r_in, low, p.look.eased), p.seam + 1 - low).cut(raised))
        limits = prism(outline(cx, cy, ow - 2 * (w - EMBED), oh - 2 * (w - EMBED), p.r_in + EMBED, low, p.look.eased), -p.t - low).cut(under)
    else:
        lip_t = max(p.mech["process"]["minWallMm"] + 0.1, 1.4)       # the two corner curves are not exact offsets of each other
        lip_h = min(LIP_HEIGHT, -p.t - LIP_BOARD_GAP - p.seam)
        reach = p.seam + lip_h
        iw, ih, ir = ow - 2 * (w + SEAM_FIT), oh - 2 * (w + SEAM_FIT), max(p.r_in - SEAM_FIT, 0.6)
        lip = prism(outline(cx, cy, iw, ih, ir, p.seam - 0.6, p.look.eased), lip_h + 0.6)
        lip = lip.chamfer(0.4, None, [e for e in lip.Edges() if e.BoundingBox().zmin > reach - 1e-3])
        cavity = prism(outline(cx, cy, iw - 2 * lip_t, ih - 2 * lip_t, max(ir - lip_t, 0.6), low, p.look.eased), reach + 1 - low)
        shell = body.fuse(lip).cut(cavity.cut(raised))
        limits = prism(outline(cx, cy, iw, ih, ir, low, p.look.eased), -p.t - low).fuse(body).cut(under)

    seat_z = -p.t - p.seat
    wide_top = min(seat_z + max(p.mech["process"]["minWallMm"], 1.2), -p.t - 1.0)
    adds, cuts = [], []
    f = p.mech["fastener"]
    post_r = min(p.boss_r + 0.3, min(h["keepoutMm"] for h in p.holes) / 2)
    for h in p.holes:
        x, y = h["x"], -h["y"]
        column = cylinder(x, y, p.column_r, low, wide_top).fuse(cylinder(x, y, post_r, wide_top - 0.5, -p.t))
        adds.append(column)
        cuts.append(cylinder(x, y, f["screwDiameterMm"] / 2 + 0.2, low - 1, 1))
        cuts.append(cylinder(x, y, p.well_r, low - 1, seat_z))
    # Rests under the middle of each long side stop the board flexing when a key is pressed.
    # The lip fit takes a little off their back, and what is left must still be a full wall.
    hold = max(0.9, max(p.mech["process"]["minWallMm"], 1.2) + SEAM_FIT + 0.05 - p.c)
    for horizontal, length in ((True, p.W), (False, p.H)):
        if length < 60:
            continue
        for sign in (-1, 1):
            if horizontal:
                edge = 0.0 if sign > 0 else -p.H
                s = Shape2("rect", p.W / 2, edge + sign * (p.c - hold) / 2, 10, p.c + hold)
            else:
                edge = p.W if sign > 0 else 0.0
                s = Shape2("rect", edge + sign * (p.c - hold) / 2, -p.H / 2, p.c + hold, 10)
            adds.append(block(s, low, -p.t))
    if p.mech.get("keyPlate"):
        from .keyplate import posts
        adds += posts(p, low)
    adds = [a.intersect(limits) for a in adds]
    shell = shell.fuse(*[s for a in adds for s in a.Solids()])
    for s in p.feet:
        # Feet sit square to the desk; place them by their position on the tilted plane.
        along = p.front + (s.y - p.front) / math.cos(math.radians(p.tilt))
        cuts.append(tilted(p, cylinder(s.x, along, s.w / 2, -1, p.foot_depth)))
    cuts += [_port_cut(port, p) for port in p.ports if port.z - port.open_h / 2 < reach + 0.5]
    return one_solid(shell.cut(*cuts).clean(), "base")


EDGE_STEPS = (1.0, 0.75, 0.5, 0.0)


def _stepped(make, notes: list[str], size: float, what: str):
    """Build with the planned edge. When the kernel cannot, use 75%, then 50% of it, then a plain corner.
    The order is fixed, so the same design always gets the same shape, and the report says when this happened."""
    for k in EDGE_STEPS:
        try:
            solid = make(round(size * k, 3))
        except Exception:       # OCCT reports failures as untyped exceptions
            if k == EDGE_STEPS[-1]:
                raise
            continue
        if k < 1:
            notes.append(f"The {what} edge was built at {k:.0%} of its planned size because the geometry kernel could not make the full one here")
        return solid, round(size * k, 3)
    raise AssertionError("unreachable")


def build(p: Plan) -> tuple[cq.Solid, cq.Solid]:
    try:
        top, p.look.edge = _stepped(lambda e: _top(p, e), p.notes, p.look.edge, "top")
        base, p.look.base_edge = _stepped(lambda e: _base(p, e), p.notes, p.look.base_edge, "lower")
        return top, base
    except EngineError:
        raise
    except Exception as e:
        raise EngineError("geometry_failed", "The geometry kernel could not build this combination of radii, wall and openings", f"{type(e).__name__}: {e}") from e


def button_cap(c: dict[str, float]) -> cq.Solid:
    """Printed cap held captive under the plate by its flange; the stem rests on the switch actuator."""
    from .layout import BUTTON_FLANGE
    r, x, y = c["d"] / 2, c["x"], c["y"]
    head = cylinder(x, y, r, c["flange_top"] - BUTTON_FLANGE, c["top"])
    head = head.fillet(0.7, [e for e in head.Edges() if e.BoundingBox().zmin > c["top"] - 1e-3])
    parts = [cylinder(x, y, r + 1.2, c["flange_top"] - BUTTON_FLANGE, c["flange_top"])]
    if c["flange_top"] - BUTTON_FLANGE - c["z0"] > 0.05:
        parts.append(cylinder(x, y, min(2.5, r), c["z0"], c["flange_top"]))
    solid = head.fuse(*parts).clean()
    dish = cq.Solid.makeSphere(26, V(0, 0, 0), UP, -90, 90, 360).translate(V(x, y, c["top"] + 26 - 0.45))
    return one_solid(solid.cut(dish), "button cap")

