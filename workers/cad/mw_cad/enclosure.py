"""Builds the two shells from a resolved plan."""
from __future__ import annotations

import math

from mw_engine import EngineError

from .kernel import cq
from .layout import BOSS_GAP, LIP_BOARD_GAP, LIP_HEIGHT, SCREW_RUNOUT, SEAM_FIT, Plan, Shape2, air, overlap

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


def flare(s: Shape2, d: float, z: float) -> cq.Solid:
    """45 degree break of an opening's outside edge, ending at height z."""
    over = 0.2          # past the face, so no zero-thickness skin is left
    big = s.grown(d + over)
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


def _top(p: Plan) -> cq.Solid:
    cx, cy = p.center
    ow, oh = p.outer
    w, soft, crisp = p.wall, p.mech["style"] != "crisp", p.mech["style"] == "crisp"
    body = prism(outline(cx, cy, ow, oh, p.r_out, p.seam, soft), p.plane - p.seam)
    rim = [e for e in body.Edges() if e.BoundingBox().zmin > p.plane - 1e-3]
    if p.edge_r > 0.2:
        body = body.chamfer(min(p.edge_r, 0.9), None, rim) if crisp else body.fillet(p.edge_r, rim)
    foot = [e for e in body.Edges() if e.BoundingBox().zmax < p.seam + 1e-3]
    body = body.chamfer(0.4, None, foot)
    cavity = prism(outline(cx, cy, ow - 2 * w, oh - 2 * w, p.r_in, p.seam - 1, soft), p.under - p.seam + 1)
    if not crisp and p.edge_r - w > 0.4:
        cavity = cavity.fillet(p.edge_r - w, [e for e in cavity.Edges() if e.BoundingBox().zmin > p.under - 1e-3])
    shell = body.cut(cavity)

    adds, cuts = [], []
    f = p.mech["fastener"]
    pilot = f["pilotDiameterMm"] / 2
    rib_t = max(1.6, p.mech["process"]["minWallMm"])
    x0, x1, y0, y1 = -p.c, p.W + p.c, -p.H - p.c, p.c
    for h in p.holes:
        x, y = h["x"], -h["y"]
        adds.append(cylinder(x, y, p.boss_r, BOSS_GAP, p.under + 0.5))
        # Two short ribs tie the boss to the nearest walls.
        for rib in (Shape2("rect", (x + (x0 if x - x0 < x1 - x else x1)) / 2, y, min(x - x0, x1 - x) + 0.6, rib_t),
                    Shape2("rect", x, (y + (y0 if y - y0 < y1 - y else y1)) / 2, rib_t, min(y - y0, y1 - y) + 0.6)):
            clear = not any(overlap(rib, i.body, air(p.mech) + 0.2) for i in p.items) and not any(overlap(rib, s, 0.8) for q in p.cuts for s in [*q.shapes, *([q.pocket] if q.pocket else [])])
            if max(rib.w, rib.h) < 14 and clear and p.under > 3:
                adds.append(block(rib, 2.0, p.under + 0.5))
        tip = p.grip + SCREW_RUNOUT
        cuts.append(cylinder(x, y, pilot, -1, tip))
        cuts.append(cone(x, y, pilot + 0.5, pilot, BOSS_GAP - 0.01, BOSS_GAP + 0.5))
    for q in p.cuts:
        if q.frame:
            adds.append(block(q.frame, q.frame_z, p.under + 0.5).intersect(prism(outline(cx, cy, ow - w, oh - w, p.r_in + w / 2, p.seam, soft), p.under + 0.5 - p.seam)))
    shell = shell.fuse(*[s for a in adds for s in a.Solids()])
    for q in p.cuts:
        face = p.plane - (q.recess_depth if q.recess else 0)
        for s in q.shapes:
            cuts.append(block(s, p.under - 3 if q.purpose != "vent" else p.under - 0.5, p.plane + 1))
            if q.funnel:
                cuts.append(flare(s, q.funnel, p.plane))
            elif q.chamfer and len(q.shapes) == 1:
                cuts.append(flare(s, q.chamfer, face))
        if q.recess:
            cuts.append(block(q.recess, face, p.plane + 1))
        if q.pocket:
            cuts.append(block(q.pocket, p.under - 1, q.pocket_top))
    cuts += [_port_cut(port, p) for port in p.ports]
    return one_solid(shell.cut(*cuts).clean(), "top shell")


def tilted(p: Plan, shape: cq.Shape) -> cq.Shape:
    """Put something modelled on a flat floor (z = 0 at the front edge) onto the tilted underside."""
    a = V(0, p.front, 0)
    return shape.rotate(a, a + V(1, 0, 0), -p.tilt).translate(V(0, 0, p.floor))


def _base(p: Plan) -> cq.Solid:
    cx, cy = p.center
    ow, oh = p.outer
    w, soft = p.wall, p.mech["style"] != "crisp"
    inset = min(1.0, w - 0.8)
    low = p.floor_at(cy + oh / 2) - 5
    lip_t = max(p.mech["process"]["minWallMm"] + 0.1, 1.4)       # the two corner curves are not exact offsets of each other
    lip_h = min(LIP_HEIGHT, -p.t - LIP_BOARD_GAP - p.seam)
    iw, ih, ir = ow - 2 * (w + SEAM_FIT), oh - 2 * (w + SEAM_FIT), max(p.r_in - SEAM_FIT, 0.6)

    body = prism(outline(cx, cy, ow - 2 * inset, oh - 2 * inset, max(p.r_out - inset, 0.8), low, soft), p.seam - low)
    big = 4 * (ow + oh)
    under = tilted(p, cq.Solid.makeBox(big, big, big, V(cx - big / 2, cy - big / 2, -big)))
    body = one_solid(body.cut(under), "base")
    slope = math.tan(math.radians(p.tilt))
    rim = [e for e in body.Edges() if all(abs(v.Z - (p.floor - (v.Y - p.front) * slope)) < 1e-3 for v in e.Vertices())]
    body = body.chamfer(1.2 if soft else 0.8, None, rim)
    lip = prism(outline(cx, cy, iw, ih, ir, p.seam - 0.6, soft), lip_h + 0.6)
    lip = lip.chamfer(0.4, None, [e for e in lip.Edges() if e.BoundingBox().zmin > p.seam + lip_h - 1e-3])
    envelope = body.fuse(lip)
    cavity = prism(outline(cx, cy, iw - 2 * lip_t, ih - 2 * lip_t, max(ir - lip_t, 0.6), low, soft), p.seam + lip_h + 1 - low)
    cavity = cavity.cut(under.translate(V(0, 0, w / math.cos(math.radians(p.tilt)))))
    shell = envelope.cut(cavity)

    seat_z = -p.t - p.seat
    wide_top = min(seat_z + max(p.mech["process"]["minWallMm"], 1.2), -p.t - 1.0)
    limits = prism(outline(cx, cy, iw, ih, ir, low, soft), -p.t - low).fuse(body).cut(under)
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
    reach = 0.9
    for horizontal, length in ((True, p.W), (False, p.H)):
        if length < 60:
            continue
        for sign in (-1, 1):
            if horizontal:
                edge = 0.0 if sign > 0 else -p.H
                s = Shape2("rect", p.W / 2, edge + sign * (p.c - reach) / 2, 10, p.c + reach)
            else:
                edge = p.W if sign > 0 else 0.0
                s = Shape2("rect", edge + sign * (p.c - reach) / 2, -p.H / 2, p.c + reach, 10)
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
    cuts += [_port_cut(port, p) for port in p.ports if port.z - port.open_h / 2 < p.seam + lip_h + 0.5]
    return one_solid(shell.cut(*cuts).clean(), "base")


def build(p: Plan) -> tuple[cq.Solid, cq.Solid]:
    try:
        return _top(p), _base(p)
    except EngineError:
        raise
    except Exception as e:  # OCCT reports failures as untyped exceptions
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

