"""Extra geometry checks for a keyboard: the key plate and what holds it up.

Like verify.py this reads the exported files and the design, never the generator.
"""
from __future__ import annotations

import json
import math
from typing import Any

import numpy as np
import trimesh
from OCP.BRep import BRep_Tool
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.TopAbs import TopAbs_ShapeEnum

from . import verify as v

GRIP_SHARE = 0.6            # least part of the switch collar that must rest on the plate
SUPPORT_REACH = 15.0        # mm from the middle of a key to the nearest support
PRESS_N = 5.0               # a hard keystroke
BOARD_E = 18_000.0          # N/mm2, low end for FR-4 laminate
BEND_LIMIT = 0.2            # mm
TOUCH = 0.05                # surfaces this close count as resting on each other, mm


def _switches(c: v.Context) -> list[dict[str, Any]]:
    keys = {k["ref"] for k in c.design["firmware"]["matrix"]["keys"]} if c.design["firmware"].get("matrix") else set()
    return [p for p in c.parts if p["ref"] in keys]


def _placed_mesh(c: v.Context) -> tuple[trimesh.Trimesh, trimesh.Trimesh]:
    """The printable plate as it lies on the bed, and moved back to its place on the board."""
    bed = trimesh.load(str(c.job.upstream("cad.enclosure", "key-plate.stl")), file_type="stl", process=False)
    bed.merge_vertices(digits_vertex=4)
    m = np.array(json.loads(c.job.upstream("cad.enclosure", "geometry.json").read_text())["print"]["key-plate"]["boardToPrint"], dtype=float)
    if m.shape != (4, 4) or not np.allclose(m[:3, :3] @ m[:3, :3].T, np.eye(3), atol=1e-6) or np.linalg.det(m[:3, :3]) < 0:
        raise ValueError("the print orientation of the key plate is not a rigid move")
    back = bed.copy()
    back.apply_transform(np.linalg.inv(m))
    return bed, back


def key_plate(c: v.Context) -> v.Outcome:
    ms: list[dict[str, Any]] = []
    fs: list[dict[str, Any]] = []
    plate = v.read_step(str(c.job.upstream("cad.enclosure", "key-plate.step")))
    solids, shells = v.explore(plate, TopAbs_ShapeEnum.TopAbs_SOLID), v.explore(plate, TopAbs_ShapeEnum.TopAbs_SHELL)
    size = v.volume(plate)
    if len(solids) != 1 or len(shells) != 1 or not all(BRep_Tool.IsClosed_s(s) for s in shells) or not BRepCheck_Analyzer(plate).IsValid() or size <= 0:
        fs.append(v.finding("The key plate is not one valid closed solid"))
    bed, mesh = _placed_mesh(c)
    if not bed.is_watertight or not bed.is_winding_consistent or abs(bed.volume - size) > 0.005 * size:
        fs.append(v.finding("The printable mesh of the key plate has holes or does not match its STEP solid"))
    off = float(np.abs(np.array(mesh.bounds) - np.array(v.bounds(plate))).max())
    ms.append(v.measure("key plate mesh against STEP, largest difference of the outline", off, "mm", "<=", 0.1))
    if off > 0.1:
        fs.append(v.finding("The printable mesh of the key plate is not where its STEP solid is"))

    # Printing
    need, limit = c.mech["process"]["minWallMm"], c.mech["process"]["maxPartMm"]
    ext = np.ptp(bed.vertices, axis=0)
    flat, room = sorted(ext[:2]), sorted(limit[:2])
    ms += [v.measure("key plate longer side", flat[1], "mm", "<=", room[1]), v.measure("key plate shorter side", flat[0], "mm", "<=", room[0])]
    if flat[0] > room[0] or flat[1] > room[1] or ext[2] > limit[2]:
        fs.append(v.finding(f"The key plate is {ext[0]:.0f} x {ext[1]:.0f} mm and does not fit the {limit[0]:g} x {limit[1]:g} mm build space"))
    if abs(bed.vertices[:, 2].min()) > 0.01:
        fs.append(v.finding("The key plate does not sit on the print bed"))
    walls, at = v.thickness(mesh, v.SAMPLES, max(4 * need, 6.0))
    if len(walls) < 200:
        raise RuntimeError(f"only {len(walls)} usable wall samples on the key plate")
    ms.append(v.measure("key plate thinnest sampled wall", walls.min(), "mm", ">=", need - 0.05))
    if walls.min() < need - 0.05:
        fs.append(v.finding(f"The key plate is {walls.min():.2f} mm thick at its thinnest sample, less than {need:g} mm", at=at[int(walls.argmin())]))

    # Every switch: its lower housing passes, its collar rests on the plate, the plate has the thickness the clips are made for.
    switches = _switches(c)
    worst_overlap, least_grip, thick = 0.0, math.inf, []
    tris = np.asarray(mesh.triangles)
    box = v.bounds(plate)
    for p in switches:
        cut, body = p["mech"].get("plateCutout"), p["mech"]["body"]
        ref, centre = p["ref"], v.on_board(p["at"], body["x"], body["y"])
        if not cut:
            fs.append(v.finding(f"The part data of {ref} does not say what plate it clips into", [ref]))
            continue
        lower = v.column(v.footprint_corners(p["at"], cut, -0.01), 0.0, cut["topZ"])
        upper = v.column(v.footprint_corners(p["at"], body), cut["topZ"], body["z"])
        overlap = v.shared(plate, lower, box) + v.shared(plate, upper, box)
        worst_overlap = max(worst_overlap, overlap)
        if overlap > v.VOLUME_TOL:
            fs.append(v.finding(f"{ref} does not fit its cutout: {overlap:.1f} mm3 of the plate is in the way", [ref], at=centre))
            continue
        ring = v.shared(plate, v.column(v.footprint_corners(p["at"], body), cut["topZ"] - 0.2, cut["topZ"]), box)
        grip = ring / ((body["w"] * body["h"] - cut["w"] * cut["h"]) * 0.2)
        least_grip = min(least_grip, grip)
        if grip < GRIP_SHARE:
            fs.append(v.finding(f"Only {grip * 100:.0f}% of the collar of {ref} rests on the plate", [ref], at=centre))
        # MX clips are on the front and rear side of the housing. Measure the plate just beyond the cutout there.
        for side in (-1, 1):
            q = v.on_board(p["at"], cut["x"] + 0.021, cut["y"] + side * (cut["h"] / 2 + 0.4))
            z = v.crossings(tris, float(q[0]), float(q[1]))
            t = float(z[-1] - z[-2]) if len(z) >= 2 else 0.0
            thick.append(t)
            if abs(t - cut["plateMm"]) > 0.1 + v.TOL:
                fs.append(v.finding(f"The plate is {t:.2f} mm thick at a clip of {ref}, but the switch is made for {cut['plateMm']:g} mm", [ref], at=q))
    if not switches:
        fs.append(v.finding("No switch was found for the key plate"))
    ms += [v.measure("switches checked", len(switches), "count", ">=", 1), v.measure("largest overlap of a switch and the plate", worst_overlap, "mm3", "<=", v.VOLUME_TOL)]
    if thick:
        ms += [v.measure("least share of a switch collar on the plate", least_grip if math.isfinite(least_grip) else 0.0, "ratio", ">=", GRIP_SHARE), v.measure("plate thickness at the clips, thinnest", min(thick), "mm"), v.measure("plate thickness at the clips, thickest", max(thick), "mm")]

    # Nothing else may touch it.
    keyed = {p["ref"] for p in switches}
    gap = (math.inf, "")
    for label, refs, s in [(v.SHELL[n], ["enclosure"], s) for n, s in c.shell.items()] + [(p["ref"], [p["ref"]], p["solid"]) for p in c.parts if p["ref"] not in keyed]:
        d, spot = v.distance(plate, s)
        gap = min(gap, (d, label))
        if d < 0.3 - v.TOL:
            fs.append(v.finding(f"The key plate is {d:.2f} mm from the {label}, less than 0.3 mm", refs, at=spot))
    into = v.shared(plate, c.pcb, box)
    if into > v.VOLUME_TOL:
        fs.append(v.finding(f"The key plate reaches {into:.1f} mm3 into the board", ["pcb"]))
    ms.append(v.measure(f"key plate to the closest other part ({gap[1]})", gap[0], "mm", ">=", 0.3))
    return f"All {len(switches)} switches pass their cutouts and rest on a plate of the right thickness" if not fs else "The key plate does not fit", ms, fs, {
        "limitations": ["The cutout is checked at its nominal size. Printers often make holes a little small, so print one test cutout first.", "How firmly the clips hold in printed plastic is not known until it is tried."]}


def key_support(c: v.Context) -> v.Outcome:
    """Where the plate stands on the board and the base stands under the same spot, read from the printable meshes."""
    fs: list[dict[str, Any]] = []
    _, mesh = _placed_mesh(c)
    low, _ = v.height_maps(np.asarray(mesh.triangles), c.xs, c.ys)
    _, high = c.maps("base")
    stands = np.abs(low) <= TOUCH
    held = np.abs(high + c.t) <= TOUCH
    both = stands & held
    gx, gy = np.meshgrid(c.xs, c.ys, indexing="ij")
    pts, legs = np.c_[gx[both], gy[both]], np.c_[gx[stands], gy[stands]]
    if not len(pts):
        return "Nothing holds the key plate up", [v.measure("supported area", 0, "mm2", ">", 0)], [v.finding("The key plate does not stand on the board above any post of the base")], {}
    loose = [q for q in legs if np.hypot(*(pts - q).T).min() > 2.0]
    if loose:
        fs.append(v.finding(f"The key plate has a leg that no post of the base backs up ({len(loose)} sample points)", at=loose[0]))
    far = (0.0, "")
    switches = _switches(c)
    for p in switches:
        body = p["mech"]["body"]
        centre = v.on_board(p["at"], body["x"], body["y"])
        d = float(np.hypot(*(pts - centre).T).min())
        far = max(far, (d, p["ref"]))
        if d > SUPPORT_REACH:
            fs.append(v.finding(f"{p['ref']} is {d:.1f} mm from the nearest support, more than {SUPPORT_REACH:g} mm", [p["ref"]], at=centre))
    # A strip of bare board one key wide, resting at that distance on both sides, pressed in the middle.
    width = min((p["mech"]["body"]["w"] for p in switches), default=15.0)
    bend = PRESS_N * (2 * far[0]) ** 3 / (48 * BOARD_E * width * c.t ** 3 / 12)
    if bend > BEND_LIMIT:
        fs.append(v.finding(f"A hard keystroke on {far[1]} would bend the board by about {bend:.2f} mm, more than {BEND_LIMIT:g} mm", [far[1]]))
    return f"Every key is within {far[0]:.1f} mm of a point where the plate, the board and the base stand on each other" if not fs else "Part of the key plate is left hanging", [
        v.measure(f"farthest key from a support ({far[1]})", far[0], "mm", "<=", SUPPORT_REACH), v.measure("estimated bend under a 5 N keystroke", bend, "mm", "<=", BEND_LIMIT), v.measure("area where plate, board and base meet", len(pts) * 0.16, "mm2")], fs, {
        "assumptions": [f"Bend calculated for a strip of the board alone, {width:g} mm wide with {BOARD_E / 1000:g} kN/mm2, resting on two supports. The plate adds stiffness that is not counted."], "limitations": ["A beam formula, not a simulation or a measurement."]}


CHECKS = [
    ("mech.key_plate", "Switches fit the key plate", key_plate, v.KERNEL, "Checking the key plate"),
    ("mech.key_support", "The key plate is held up everywhere", key_support, v.KERNEL, "Checking the support under the keys"),
]
