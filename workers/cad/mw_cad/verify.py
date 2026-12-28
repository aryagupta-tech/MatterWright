"""verify.geometry: independent checks of the exported enclosure.

Nothing here imports the generator. The shells are read back from the exported
STEP and STL files, component volumes are rebuilt from the IR with this file's
own coordinate handling, and STEP work goes straight to Open CASCADE.

Frame: millimetres, x right, y away from the user (IR y negated), z up from the
PCB top face.
"""
from __future__ import annotations

import json
import math
from importlib.metadata import version
from typing import Any, Callable

import numpy as np
import trimesh
from mw_engine import EngineError, Job
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeVertex, BRepBuilderAPI_Transform
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_ReturnStatus
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_ShapeEnum
from OCP.TopExp import TopExp
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.TopTools import TopTools_IndexedMapOfShape

PLUG = (12.35, 6.5)             # largest USB-C overmould allowed by the cable specification, mm
TOL = 0.02                      # comparisons of distances, mm
VOLUME_TOL = 0.05               # shared volume that counts as touching, mm3
SAMPLES = 9000                  # wall-thickness rays per shell
KERNEL = "geometry-kernel"
COMMON_LIMITS = ["Checks nominal geometry. Printing tolerance, warping and shrinkage are not modelled.",
                 "Component bodies are boxes (round for LEDs) from the part data; leads, solder joints and wires are not modelled."]

Box = tuple[np.ndarray, np.ndarray]


# Geometry from the IR ------------------------------------------------------------------------

def on_board(placement: dict[str, Any], x: float, y: float) -> np.ndarray:
    """Footprint point -> board point in the IR frame (y down), KiCad rotation, then y negated."""
    a = math.radians(placement["rotation"])
    down = np.array([placement["x"] + x * math.cos(a) + y * math.sin(a), placement["y"] - x * math.sin(a) + y * math.cos(a)])
    return np.array([down[0], -down[1]])


def footprint_corners(placement: dict[str, Any], r: dict[str, Any], grow: float = 0.0) -> list[np.ndarray]:
    w, h = r["w"] / 2 + grow, r["h"] / 2 + grow
    return [on_board(placement, r["x"] + sx * w, r["y"] + sy * h) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


def column(points: list[np.ndarray], z0: float, z1: float) -> TopoDS_Shape:
    poly = BRepBuilderAPI_MakePolygon()
    area = sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(points, points[1:] + points[:1]))
    for p in points if area > 0 else points[::-1]:
        poly.Add(gp_Pnt(float(p[0]), float(p[1]), z0))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, 0, z1 - z0)).Shape()


def rod(x: float, y: float, r: float, z0: float, z1: float) -> TopoDS_Shape:
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(float(x), float(y), z0), gp_Dir(0, 0, 1)), r, z1 - z0).Shape()


def pcb_solid(board: dict[str, Any], z0: float, z1: float, holes: bool = True) -> TopoDS_Shape:
    W, H, r = board["widthMm"], board["heightMm"], board["cornerRadiusMm"]
    s = column([np.array(p) for p in ((0.0, -H), (W, -H), (W, 0.0), (0.0, 0.0))], z0, z1)
    if r > 0.01:
        mk = BRepFilletAPI_MakeFillet(s)
        for e in explore(s, TopAbs_ShapeEnum.TopAbs_EDGE):
            lo, hi = bounds(e)
            if hi[2] - lo[2] > (z1 - z0) * 0.99 and hi[0] - lo[0] < 0.01 and hi[1] - lo[1] < 0.01:
                mk.Add(r, TopoDS.Edge_s(e))
        s = mk.Shape()
    if holes:
        for h in board["mountingHoles"]:
            s = BRepAlgoAPI_Cut(s, rod(h["x"], -h["y"], h["drillMm"] / 2, z0 - 1, z1 + 1)).Shape()
    return s


# Kernel helpers ------------------------------------------------------------------------------

def explore(s: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> list[TopoDS_Shape]:
    """Distinct sub-shapes of one kind."""
    found = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(s, kind, found)
    return [found.FindKey(i) for i in range(1, found.Extent() + 1)]


def bounds(s: TopoDS_Shape) -> Box:
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(s, b, False, False)
    if b.IsVoid():
        return np.full(3, np.inf), np.full(3, -np.inf)
    v = b.Get()
    return np.array(v[:3]), np.array(v[3:])


def volume(s: TopoDS_Shape) -> float:
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(s, g)
    return g.Mass()


def shared(a: TopoDS_Shape, b: TopoDS_Shape, box_a: Box | None = None, box_b: Box | None = None) -> float:
    """Volume two solids have in common. Pass the exact box of a shape that is tested often: on a whole shell, measuring it can cost more than the boolean."""
    (al, ah), (bl, bh) = box_a or bounds(a), box_b or bounds(b)
    if np.any(al >= bh) or np.any(bl >= ah):
        return 0.0
    op = BRepAlgoAPI_Common(a, b)
    if not op.IsDone():
        raise RuntimeError("the boolean operation did not finish")
    return abs(volume(op.Shape()))


def distance(a: TopoDS_Shape, b: TopoDS_Shape) -> tuple[float, np.ndarray]:
    d = BRepExtrema_DistShapeShape(a, b)
    if not d.IsDone() or d.NbSolution() < 1:
        raise RuntimeError("the distance query did not finish")
    p = d.PointOnShape1(1)
    return d.Value(), np.array([p.X(), p.Y(), p.Z()])


def read_step(path: str) -> TopoDS_Shape:
    r = STEPControl_Reader()
    if r.ReadFile(path) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise EngineError("unreadable_step", f"{path.rsplit('/', 1)[-1]} is not a readable STEP file")
    r.TransferRoots()
    return r.OneShape()


# Mesh helpers --------------------------------------------------------------------------------

def crossings(tris: np.ndarray, x: float, y: float) -> np.ndarray:
    """Sorted heights at which a vertical line meets a mesh."""
    a, b, c = tris[:, 0, :2], tris[:, 1, :2], tris[:, 2, :2]
    w = np.stack([(q[:, 0] - o[:, 0]) * (y - o[:, 1]) - (q[:, 1] - o[:, 1]) * (x - o[:, 0]) for o, q in ((b, c), (c, a), (a, b))], 1)
    s = w.sum(1)
    ok = (np.abs(s) > 1e-9) & (np.all(w >= 0, 1) | np.all(w <= 0, 1))
    z = (w[ok] * tris[ok, :, 2]).sum(1) / s[ok]
    z = np.sort(z)
    return z[np.r_[True, np.diff(z) > 1e-4]] if len(z) else z


def height_maps(tris: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Lowest and highest material over a grid of vertical lines (inf / -inf where there is none)."""
    low, high = np.full((len(xs), len(ys)), np.inf), np.full((len(xs), len(ys)), -np.inf)
    lo, hi = tris[:, :, :2].min(1), tris[:, :, :2].max(1)
    i0, i1 = np.searchsorted(xs, lo[:, 0]), np.searchsorted(xs, hi[:, 0], "right")
    j0, j1 = np.searchsorted(ys, lo[:, 1]), np.searchsorted(ys, hi[:, 1], "right")
    for k in np.flatnonzero((i1 > i0) & (j1 > j0)):
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = tris[k]
        det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(det) < 1e-9:
            continue
        gx, gy = xs[i0[k]:i1[k], None], ys[None, j0[k]:j1[k]]
        u = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / det
        v = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) / det
        inside = (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
        if inside.any():
            z = u * az + v * bz + (1 - u - v) * cz
            sl = (slice(i0[k], i1[k]), slice(j0[k], j1[k]))
            low[sl] = np.where(inside, np.minimum(low[sl], z), low[sl])
            high[sl] = np.where(inside, np.maximum(high[sl], z), high[sl])
    return low, high


def thickness(mesh: trimesh.Trimesh, n: int, reach: float) -> tuple[np.ndarray, np.ndarray]:
    """Plastic thickness behind area-weighted surface samples, where the far side faces away from the near side."""
    tris, normals, areas = mesh.triangles, mesh.face_normals, mesh.area_faces
    rng = np.random.default_rng(20250101)
    pick = np.searchsorted(np.cumsum(areas) / areas.sum(), rng.random(n)).clip(0, len(areas) - 1)
    r1, r2 = np.sqrt(rng.random(n)), rng.random(n)
    t = tris[pick]
    pts = t[:, 0] * (1 - r1)[:, None] + t[:, 1] * (r1 * (1 - r2))[:, None] + t[:, 2] * (r1 * r2)[:, None]
    direction = -normals[pick]
    cell = np.floor((pts - pts.min(0)) / 8).astype(int)
    order = np.lexsort(cell.T)
    e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    tlo, thi = tris.min(1), tris.max(1)
    best, facing = np.full(n, np.inf), np.zeros(n)
    for chunk in np.array_split(order, max(1, n // 48)):
        o, d = pts[chunk], direction[chunk]
        ends = np.stack([o, o + d * reach])
        lo, hi = ends.min((0, 1)) - 1e-3, ends.max((0, 1)) + 1e-3
        near = np.flatnonzero(np.all(tlo <= hi, 1) & np.all(thi >= lo, 1))
        if not len(near):
            continue
        p = np.cross(d[:, None], e2[near][None])
        det = np.einsum("ijk,jk->ij", p, e1[near])
        with np.errstate(divide="ignore", invalid="ignore"):
            inv = 1 / det
            s = o[:, None] - tris[near, 0][None]
            u = np.einsum("ijk,ijk->ij", s, p) * inv
            q = np.cross(s, e1[near][None])
            v = np.einsum("ijk,ik->ij", q, d) * inv
            dist = np.einsum("ijk,jk->ij", q, e2[near]) * inv
            hit = (np.abs(det) > 1e-12) & (u >= 0) & (v >= 0) & (u + v <= 1) & (dist > 1e-3) & (dist <= reach)
        dist = np.where(hit, dist, np.inf)
        k = dist.argmin(1)
        best[chunk] = dist[np.arange(len(chunk)), k]
        facing[chunk] = np.einsum("ij,ij->i", normals[near[k]], d)
    keep = np.isfinite(best) & (facing > math.cos(math.radians(25)))
    return best[keep], pts[keep]


# Context -------------------------------------------------------------------------------------

class Context:
    def __init__(self, job: Job) -> None:
        self.job, self.design = job, job.design
        self.board, self.mech = self.design["board"], self.design["mechanical"]
        self.t = self.board["thicknessMm"]
        placed = {p["ref"]: p for p in self.board["placements"]}
        self.parts: list[dict[str, Any]] = []
        for c in self.design["components"]:
            part = self.design["parts"][c["partId"]]
            if part.get("onBoard", True) and part.get("mechanical") and c["ref"] in placed:
                m, pl = part["mechanical"], placed[c["ref"]]
                b = m["body"]
                # A light-emitting diode is a round body; everything else is checked as a box.
                round_ = part["category"] == "led" and abs(b["w"] - b["h"]) < 0.05
                body = rod(*on_board(pl, b["x"], b["y"]), max(b["w"], b["h"]) / 2, 0.0, b["z"]) if round_ else column(footprint_corners(pl, b), 0.0, b["z"])
                self.parts.append({"ref": c["ref"], "category": part["category"], "mech": m, "at": pl, "solid": body, "round": round_})
        self.pcb = pcb_solid(self.board, -self.t, 0.0)
        self.shell: dict[str, TopoDS_Shape] = {}
        self.box: dict[str, Box] = {}
        for name in ("top", "base"):
            self.shell[name] = read_step(str(job.upstream("cad.enclosure", f"enclosure-{name}.step")))
            self.box[name] = bounds(self.shell[name])
        caps = job.files / "cad.enclosure" / "button-caps.step"
        self.caps = explore(read_step(str(caps)), TopAbs_ShapeEnum.TopAbs_SOLID) if caps.is_file() else []
        self.print = json.loads(job.upstream("cad.enclosure", "geometry.json").read_text())["print"]
        self.mesh: dict[str, trimesh.Trimesh] = {}          # as printed
        self.placed: dict[str, trimesh.Trimesh] = {}        # moved back to the board frame
        for name in ("top", "base"):
            path = job.upstream("cad.enclosure", f"enclosure-{name}.stl")
            m = trimesh.load(str(path), file_type="stl", process=False)
            m.merge_vertices(digits_vertex=4)
            self.mesh[name] = m
            back = m.copy()
            back.apply_transform(np.linalg.inv(self.to_print(name)))
            self.placed[name] = back
        self._maps: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        self._outer: dict[str, float] | None = None
        lo, hi = np.minimum(self.box["top"][0], self.box["base"][0]), np.maximum(self.box["top"][1], self.box["base"][1])
        self.xs, self.ys = np.arange(lo[0] + 0.137, hi[0], 0.4), np.arange(lo[1] + 0.171, hi[1], 0.4)

    def to_print(self, name: str) -> np.ndarray:
        m = np.array(self.print[f"enclosure-{name}"]["boardToPrint"], dtype=float)
        if m.shape != (4, 4) or not np.allclose(m[:3, :3] @ m[:3, :3].T, np.eye(3), atol=1e-6) or np.linalg.det(m[:3, :3]) < 0:
            raise EngineError("bad_transform", f"The print orientation of enclosure-{name} is not a rigid move")
        return m

    def outer(self) -> dict[str, float]:
        if self._outer is None:
            self._outer = outer_size(self)
        return self._outer

    def maps(self, name: str) -> tuple[np.ndarray, np.ndarray]:
        if name not in self._maps:
            self._maps[name] = height_maps(np.asarray(self.placed[name].triangles), self.xs, self.ys)
        return self._maps[name]


def measure(name: str, value: float, unit: str, op: str | None = None, threshold: float | None = None) -> dict[str, Any]:
    m: dict[str, Any] = {"name": name, "value": round(float(value), 4) + 0.0, "unit": unit}
    if op:
        m.update(op=op, threshold=round(float(threshold), 4))      # type: ignore[arg-type]
    return m


def finding(message: str, refs: list[str] | None = None, severity: str = "error", at: np.ndarray | None = None) -> dict[str, Any]:
    f: dict[str, Any] = {"message": message, "severity": severity, "refs": refs or []}
    if at is not None:
        f["at"] = {"x": round(float(at[0]), 2) + 0.0, "y": round(-float(at[1]), 2) + 0.0}      # back to the IR frame
    return f


Outcome = tuple[str, list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]
SHELL = {"top": "top shell", "base": "base"}


# Checks --------------------------------------------------------------------------------------

def outer_size(c: Context) -> dict[str, float]:
    """Outside size of the two shells as they stand on the desk, without keycaps, knobs, feet or cables."""
    level = gp_Trsf()
    level.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), math.radians(c.mech["tiltDeg"]))
    boxes = [bounds(BRepBuilderAPI_Transform(s, level, True).Shape()) for s in c.shell.values()]
    size = np.max([b[1] for b in boxes], axis=0) - np.min([b[0] for b in boxes], axis=0)
    return {k: round(float(v), 2) for k, v in zip(("widthMm", "depthMm", "heightMm"), size)}


def solid_valid(c: Context) -> Outcome:
    size = c.outer()
    ms, fs = [measure("Width", size["widthMm"], "mm"), measure("Depth", size["depthMm"], "mm"), measure("Height without knobs and keycaps", size["heightMm"], "mm")], []
    for name, s in [*c.shell.items(), *((f"button cap {i + 1}", s) for i, s in enumerate(c.caps))]:
        solids = explore(s, TopAbs_ShapeEnum.TopAbs_SOLID)
        shells = explore(s, TopAbs_ShapeEnum.TopAbs_SHELL)
        label = SHELL.get(name, name)
        if name in SHELL:
            ms += [measure(f"{name} solids", len(solids), "count", "==", 1), measure(f"{name} volume", volume(s), "mm3", ">=", 1)]
        if len(solids) != 1:
            fs.append(finding(f"The {label} has {len(solids)} solids instead of one"))
        if len(shells) != 1 or not all(BRep_Tool.IsClosed_s(x) for x in shells):
            fs.append(finding(f"The {label} is not one closed surface"))
        if not BRepCheck_Analyzer(s).IsValid():
            fs.append(finding(f"The {label} has invalid topology"))
        if volume(s) <= 0:
            fs.append(finding(f"The {label} has no positive volume"))
    return "Both shells read back from STEP as one valid closed solid" if not fs else "At least one shell is not a sound solid", ms, fs, {}


def mesh(c: Context) -> Outcome:
    ms, fs = [], []
    for name, m in c.mesh.items():
        label = SHELL[name]
        v, step_v = m.volume, volume(c.shell[name])
        error = abs(v - step_v) / step_v * 100
        ms.append(measure(f"{name} open edges", int(sum(np.unique(m.edges_sorted, axis=0, return_counts=True)[1] != 2)), "count", "==", 0))
        ms.append(measure(f"{name} volume difference to STEP", error, "%", "<=", 0.5))
        if not m.is_watertight:
            fs.append(finding(f"The {label} mesh has holes"))
        if not m.is_winding_consistent:
            fs.append(finding(f"The {label} mesh has triangles facing the wrong way"))
        if v <= 0 or error > 0.5:
            fs.append(finding(f"The {label} mesh encloses {v:.0f} mm3 but the STEP solid has {step_v:.0f} mm3"))
        lo, hi = c.box[name]
        off = float(np.abs(np.array(c.placed[name].bounds) - np.array([lo, hi])).max())
        pts = c.placed[name].vertices
        pick = pts[np.linspace(0, len(pts) - 1, 150).astype(int)]
        skin = [s for s in explore(c.shell[name], TopAbs_ShapeEnum.TopAbs_SHELL)]
        far = max(BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*map(float, p))).Vertex(), skin[0]).Value() for p in pick) if skin else 99.0
        ms.append(measure(f"{name} largest distance to STEP surface", max(far, off), "mm", "<=", 0.1))
        if max(far, off) > 0.1:
            fs.append(finding(f"The {label} mesh deviates {max(far, off):.2f} mm from the STEP surface"))
    return "The printable meshes are closed, consistent and match the STEP solids" if not fs else "A printable mesh is not usable as it is", ms, fs, {"limitations": ["Surface distance is sampled at 150 vertices per shell."]}


def interference(c: Context) -> Outcome:
    ms, fs = [], []
    # Every solid with its exact box, measured once and used for all its pairs.
    shells = {name: (s, c.box[name]) for name, s in c.shell.items()}
    pcb = (c.pcb, bounds(c.pcb))
    parts = [(p["ref"], (p["solid"], bounds(p["solid"]))) for p in c.parts]
    pairs = [("top shell and base", ["enclosure"], shells["top"], shells["base"])]
    for name, s in shells.items():
        pairs.append((f"{SHELL[name]} and PCB", ["pcb"], s, pcb))
        pairs += [(f"{SHELL[name]} and {ref}", [ref], s, part) for ref, part in parts]
    for i, solid in enumerate(c.caps, 1):
        cap = (solid, bounds(solid))
        pairs += [(f"button cap {i} and {SHELL[n]}", ["enclosure"], cap, s) for n, s in shells.items()]
        pairs += [(f"button cap {i} and {ref}", [ref], cap, part) for ref, part in parts]
    worst = 0.0
    for label, refs, (a, box_a), (b, box_b) in pairs:
        v = shared(a, b, box_a, box_b)
        worst = max(worst, v)
        if v > VOLUME_TOL:
            fs.append(finding(f"{label[0].upper()}{label[1:]} overlap by {v:.2f} mm3", refs))
    ms += [measure("largest shared volume", worst, "mm3", "<=", VOLUME_TOL), measure("pairs checked", len(pairs), "count")]
    return f"No overlap in {len(pairs)} pairs of solids" if not fs else f"{len(fs)} pairs of solids overlap", ms, fs, {"limitations": COMMON_LIMITS}


def clearance(c: Context) -> Outcome:
    ms, fs = [], []
    need = c.mech["boardClearanceMm"]
    z0, z1 = -c.t + 0.05, -0.05
    slab_board = pcb_solid(c.board, z0, z1, holes=False)
    W, H = c.board["widthMm"], c.board["heightMm"]
    big = column([np.array(p) for p in ((-60.0, -H - 60), (W + 60, -H - 60), (W + 60, 60.0), (-60.0, 60.0))], z0, z1)
    best = math.inf
    for name, s in c.shell.items():
        ring = BRepAlgoAPI_Common(s, big).Shape()
        if volume(ring) < 1e-3:
            continue
        d, at = distance(slab_board, ring)
        best = min(best, d)
        if d < need - TOL:
            fs.append(finding(f"The board edge is {d:.2f} mm from the {SHELL[name]}, less than {need:g} mm", ["pcb"], at=at))
    if math.isinf(best):
        fs.append(finding("No wall was found beside the board edge", ["pcb"]))
        best = 0.0
    ms.append(measure("board edge to wall", best, "mm", ">=", need))
    part_need = min(need, c.mech["openingClearanceMm"])
    low = (math.inf, "")
    for p in c.parts:
        for name, s in c.shell.items():
            d, at = distance(p["solid"], s)
            low = min(low, (d, p["ref"]))
            if d < part_need - TOL:
                fs.append(finding(f"{p['ref']} is {d:.2f} mm from the {SHELL[name]}, less than {part_need:g} mm", [p["ref"]], at=at))
    if c.parts:
        ms.append(measure(f"closest part to shell ({low[1]})", low[0], "mm", ">=", part_need))
    return "The board and every part keep their distance from the shells" if not fs else "Something sits too close to a shell", ms, fs, {
        "assumptions": ["The board rests on its standoffs by design; only its edge is measured against boardClearanceMm.", "Parts are measured against the smaller of boardClearanceMm and openingClearanceMm."], "limitations": COMMON_LIMITS}


def openings(c: Context) -> Outcome:
    ms, fs = [], []
    margin_need, sky = c.mech["openingClearanceMm"], 150.0
    margins: list[float] = []
    count = 0
    for p in c.parts:
        o = p["mech"].get("panelOpening")
        if not o and p["category"] == "sensor":        # a climate sensor needs air even if its part data names no opening
            o = {**p["mech"]["body"], "w": 6.0, "h": 6.0, "shape": "rect", "purpose": "vent"}
        if o:
            count += 1
            centre = on_board(p["at"], o["x"], o["y"])
            if o["purpose"] == "vent":
                low, _ = c.maps("top")
                corners = np.array(footprint_corners(p["at"], o))
                ix = (c.xs >= corners[:, 0].min()) & (c.xs <= corners[:, 0].max())
                iy = (c.ys >= corners[:, 1].min()) & (c.ys <= corners[:, 1].max())
                free = np.isinf(low[np.ix_(ix, iy)])
                share = float(free.mean()) if free.size else 0.0
                hit = len(crossings(np.asarray(c.placed["top"].triangles), centre[0] + 0.013, centre[1] + 0.017)) > 0
                ms.append(measure(f"{p['ref']} open share of vent area", share, "ratio", ">=", 0.25))
                if share < 0.25 or hit:
                    fs.append(finding(f"The vent above {p['ref']} is {'blocked over the sensor' if hit else f'only {share * 100:.0f}% open'}", [p["ref"]], at=centre))
                continue
            shape = rod(centre[0], centre[1], o["w"] / 2, 0.2, sky) if o["shape"] == "circle" else column(footprint_corners(p["at"], o), 0.2, sky)
            blocked = shared(c.shell["top"], shape, c.box["top"])
            if blocked > VOLUME_TOL:
                fs.append(finding(f"The {o['purpose']} opening for {p['ref']} is blocked by {blocked:.1f} mm3 of plastic", [p["ref"]], at=centre))
                margins.append(0.0)
                continue
            d, at = distance(shape, c.shell["top"])
            margins.append(d)
            if d < margin_need - TOL:
                fs.append(finding(f"The {o['purpose']} opening for {p['ref']} leaves {d:.2f} mm on one side, less than {margin_need:g} mm; it is off centre or too small", [p["ref"]], at=at))
        elif p["category"] in ("switch", "encoder", "display", "led"):
            fs.append(finding(f"{p['ref']} has no panel opening in its part data, so access was not checked", [p["ref"]], "warning"))
        e = p["mech"].get("edgeConnector")
        if e:
            count += 1
            mouth = on_board(p["at"], e["x"], e["y"])
            ux, uy = {"left": (-1, 0), "right": (1, 0), "up": (0, -1), "down": (0, 1)}[e["dir"]]
            out = on_board(p["at"], e["x"] + ux, e["y"] + uy) - mouth
            side = np.array([-out[1], out[0]])
            w, h = max(PLUG[0], e["w"]) / 2, max(PLUG[1], e["h"]) / 2
            path = column([mouth + out * a + side * b * w for a, b in ((0.05, -1), (60, -1), (60, 1), (0.05, 1))], e["zCenter"] - h, e["zCenter"] + h)
            # The corners of a plug are round; cut the envelope back to an octagon-like section.
            blocked = 0.0
            for name, s in c.shell.items():
                hull = path
                bevel = min(h, 1.9)
                for sb in (-1, 1):
                    for sz in (-1, 1):
                        wedge = _corner_wedge(mouth, out, side, sb * w, e["zCenter"] + sz * h, sb, sz, bevel)
                        hull = BRepAlgoAPI_Cut(hull, wedge).Shape()
                v = shared(s, hull, c.box[name])
                blocked += v
                if v > VOLUME_TOL:
                    fs.append(finding(f"A {2 * w:.1f} x {2 * h:.1f} mm cable plug for {p['ref']} hits {v:.1f} mm3 of the {SHELL[name]}", [p["ref"]], at=mouth))
            ms.append(measure(f"{p['ref']} plastic in the cable path", blocked, "mm3", "<=", VOLUME_TOL))
            reach = column([mouth + out * a + side * b * w for a, b in ((1.0, -1), (60, -1), (60, 1), (1.0, 1))], e["zCenter"] - h, e["zCenter"] + h)
            touch = shared(c.pcb, reach)
            if touch > VOLUME_TOL:
                fs.append(finding(f"The connector of {p['ref']} is set back so far that a full-size plug body would meet the board edge", [p["ref"]], "warning", mouth))
    if margins:
        ms.insert(0, measure("smallest margin around an opening", min(margins), "mm", ">=", margin_need))
    ms.append(measure("openings checked", count, "count"))
    bad = any(f["severity"] == "error" for f in fs)
    return f"All {count} openings are clear and aligned with their parts" if not bad else "At least one opening is blocked or misaligned", ms, fs, {
        "assumptions": [f"Cable plug body taken as {PLUG[0]} x {PLUG[1]} mm with rounded corners, the largest a USB-C cable may have."], "limitations": ["A sensor without its own opening is tested over 6 x 6 mm above it.", "Does not check that an illuminated or displayed area can be read from every angle."]}


def _corner_wedge(mouth: np.ndarray, out: np.ndarray, side: np.ndarray, b: float, z: float, sb: int, sz: int, bevel: float) -> TopoDS_Shape:
    """Triangular bar along the cable direction that removes one corner of the plug envelope."""
    poly = BRepBuilderAPI_MakePolygon()
    start = mouth - out
    for db, dz in ((0.01 * sb, 0.01 * sz), (-sb * bevel, 0.01 * sz), (0.01 * sb, -sz * bevel)):
        q = start + side * (b + db)
        poly.Add(gp_Pnt(float(q[0]), float(q[1]), float(z + dz)))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(float(out[0]) * 70, float(out[1]) * 70, 0)).Shape()


def min_wall(c: Context) -> Outcome:
    ms, fs = [], []
    need = c.mech["process"]["minWallMm"]
    for name, m in c.placed.items():
        t, at = thickness(m, SAMPLES, max(4 * need, 6.0))
        if len(t) < 200:
            raise RuntimeError(f"only {len(t)} usable samples on the {SHELL[name]}")
        thin = t < need - 0.05
        ms += [measure(f"{name} thinnest sampled wall", t.min(), "mm", ">=", need - 0.05), measure(f"{name} samples", len(t), "count")]
        if thin.any():
            k = int(t.argmin())
            fs.append(finding(f"The {SHELL[name]} is {t.min():.2f} mm thick at its thinnest sample ({int(thin.sum())} of {len(t)} samples are under {need:g} mm)", ["enclosure"], at=at[k]))
    return f"Every sampled wall is at least {need:g} mm thick" if not fs else f"Some walls are thinner than {need:g} mm", ms, fs, {
        "limitations": [f"Sampled at {SAMPLES} random surface points per shell with a fixed seed; a thin spot smaller than about 1 mm2 can be missed.", "Edges that taper to a chamfer are not counted as walls. Says nothing about strength."]}


def build_volume(c: Context) -> Outcome:
    ms, fs = [], []
    limit = c.mech["process"]["maxPartMm"]
    for name, m in c.mesh.items():
        size = np.ptp(m.vertices, axis=0)
        flat, room = sorted(size[:2]), sorted(limit[:2])
        ms += [measure(f"{name} longer side", flat[1], "mm", "<=", room[1]), measure(f"{name} shorter side", flat[0], "mm", "<=", room[0]), measure(f"{name} print height", size[2], "mm", "<=", limit[2])]
        if flat[0] > room[0] or flat[1] > room[1] or size[2] > limit[2]:
            fs.append(finding(f"The {SHELL[name]} is {size[0]:.0f} x {size[1]:.0f} x {size[2]:.0f} mm and does not fit the {limit[0]:g} x {limit[1]:g} x {limit[2]:g} mm build space", ["enclosure"]))
        if abs(m.vertices[:, 2].min()) > 0.01:
            fs.append(finding(f"The {SHELL[name]} does not sit on the print bed", ["enclosure"]))
    return f"Both shells fit the {c.mech['process']['id']} build space" if not fs else "A shell cannot be printed as exported", ms, fs, {"limitations": ["Does not simulate supports, bed adhesion or print time."]}


def assembly_access(c: Context) -> Outcome:
    ms, fs = [], []
    # The base, board and parts slide up into the top shell. That works exactly when, on every
    # vertical line, nothing that moves ends above the lowest plastic of the top shell.
    low, _ = c.maps("top")
    moving = c.maps("base")[1]
    who = np.zeros_like(moving, dtype=int)
    gx, gy = np.meshgrid(c.xs, c.ys, indexing="ij")
    W, H = c.board["widthMm"], c.board["heightMm"]
    r = c.board["cornerRadiusMm"]
    past = np.hypot(np.maximum(np.maximum(r - gx, gx - (W - r)), 0), np.maximum(np.maximum(r + gy, -H + r - gy), 0))
    on = (gx > 0) & (gx < W) & (gy < 0) & (gy > -H) & (past <= max(r, 1e-6)) & (moving < 0)
    moving, who = np.where(on, 0.0, moving), np.where(on, 1, who)
    for i, p in enumerate(c.parts, 2):
        q = np.array(footprint_corners(p["at"], p["mech"]["body"]))
        inside = np.ones_like(on)
        area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(q, np.roll(q, -1, 0)))
        for a, b in zip(q, np.roll(q, -1, 0)):
            inside &= ((b[0] - a[0]) * (gy - a[1]) - (b[1] - a[1]) * (gx - a[0])) * np.sign(area) >= 0
        if p["round"]:
            mid = q.mean(0)
            inside = np.hypot(gx - mid[0], gy - mid[1]) <= max(p["mech"]["body"]["w"], p["mech"]["body"]["h"]) / 2
        over = inside & (moving < p["mech"]["body"]["z"])
        moving, who = np.where(over, p["mech"]["body"]["z"], moving), np.where(over, i, who)
    clash = np.where(np.isfinite(low) & np.isfinite(moving), moving - low, -np.inf)
    worst = float(clash.max())
    ms.append(measure("largest overlap along the insertion path", max(worst, 0.0), "mm", "<=", TOL))
    names = ["base", "pcb", *(p["ref"] for p in c.parts)]
    for k in sorted({int(x) for x in who[clash > TOL]}):
        spot = np.unravel_index(np.where(who == k, clash, -np.inf).argmax(), clash.shape)
        fs.append(finding(f"{names[k]} catches on the top shell when the base is pushed up ({clash[spot]:.1f} mm)", [names[k]], at=np.array([c.xs[spot[0]], c.ys[spot[1]]])))

    f = c.mech["fastener"]
    d, head, L = f["screwDiameterMm"], f["headDiameterMm"], f["lengthMm"]
    base, top = np.asarray(c.placed["base"].triangles), np.asarray(c.placed["top"].triangles)
    ring = lambda r, x, y: [(x + r * math.cos(a), y + r * math.sin(a)) for a in np.linspace(0.11, 0.11 + 2 * math.pi, 9)[:-1]]     # noqa: E731
    grips = []
    for n, h in enumerate(c.board["mountingHoles"], 1):
        x, y, ref, at = h["x"], -h["y"], [f"screw_{n}"], np.array([h["x"], -h["y"]])
        if h["drillMm"] < d:
            fs.append(finding(f"Screw {n} ({d:g} mm) does not pass its {h['drillMm']:g} mm board hole", ref, at=at))
        shank = [crossings(base, *q) for q in [(x + 0.007, y + 0.011), *ring(d / 2, x, y)]]
        if any(len(z) for z in shank):
            fs.append(finding(f"The path of screw {n} through the base is blocked", ref, at=at))
            continue
        seats = [z[0] if len(z) else math.inf for z in (crossings(base, *q) for q in ring(head / 2 - 0.1, x, y))]
        outer = [z[0] if len(z) else math.inf for z in (crossings(base, *q) for q in ring(head / 2 + 0.05, x, y))]
        seat = min(seats)
        if math.isinf(max(seats)):
            fs.append(finding(f"The head of screw {n} has nothing to rest on", ref, at=at))
            continue
        if min(outer) < seat - 0.05:
            fs.append(finding(f"The {head:g} mm head of screw {n} does not fit its recess from below", ref, at=at))
        around = [z[0] for z in (crossings(base, *q) for q in ring(head / 2 + 0.9, x, y)) if len(z)]
        if around and seat - f["headHeightMm"] < max(around) - 0.02:
            fs.append(finding(f"The head of screw {n} would stand proud of the underside", ref, at=at))
        blind = crossings(top, x + 0.007, y + 0.011)
        wall = [crossings(top, *q) for q in ring(f["pilotDiameterMm"] / 2 + 0.2, x, y)]
        tip = seat + L
        grip = min((min(tip, z[1]) - max(seat, z[0]) if len(z) > 1 else 0.0) for z in wall)
        grips.append(grip)
        if len(blind) and tip > blind[0] + 0.02:
            fs.append(finding(f"Screw {n} is {tip - blind[0]:.1f} mm too long for its hole", ref, at=at))
        if grip < d:
            fs.append(finding(f"Screw {n} bites only {max(grip, 0):.1f} mm into the top shell", ref, at=at))
    ms.append(measure("screws checked", len(c.board["mountingHoles"]), "count", ">=", 2))
    if len(c.board["mountingHoles"]) < 2:
        fs.append(finding("Fewer than two screws hold the enclosure together"))
    if grips:
        ms.append(measure("least thread engagement", min(grips), "mm", ">=", d))
    return "The base goes straight in from below and every screw is reachable" if not fs else "The enclosure cannot be assembled as designed", ms, fs, {
        "assumptions": ["Keycaps and knobs go on after the shells are joined; printed button caps are laid into the top shell first."], "limitations": ["Insertion is tested on a 0.4 mm grid of vertical lines.", "Does not calculate screw torque or thread strength."]}


CHECKS: list[tuple[str, str, Callable[[Context], Outcome], str, str]] = [
    ("mech.solid_valid", "Shells are sound solids", solid_valid, KERNEL, "Checking the solids"),
    ("mech.mesh", "Printable meshes are closed and exact", mesh, KERNEL, "Checking the print meshes"),
    ("mech.interference", "Nothing overlaps", interference, KERNEL, "Looking for overlaps"),
    ("mech.clearance", "Board and parts have room", clearance, KERNEL, "Measuring clearances"),
    ("mech.openings", "Openings are clear and aligned", openings, KERNEL, "Testing every opening"),
    ("mech.min_wall", "Walls are thick enough to print", min_wall, KERNEL, "Sampling wall thickness"),
    ("mech.build_volume", "Shells fit the printer", build_volume, KERNEL, "Checking the build space"),
    ("mech.assembly_access", "It can be put together", assembly_access, KERNEL, "Testing assembly from below"),
]
FIXES = {
    "mech.interference": "Move the named part or raise the top face, then rebuild the enclosure.",
    "mech.clearance": "Increase the board clearance or move the part away from the wall.",
    "mech.openings": "Check the part's panel opening and placement, then rebuild the enclosure.",
    "mech.min_wall": "Increase the wall thickness or choose a process with a smaller minimum.",
    "mech.build_volume": "Make the board smaller or choose a process with a larger build space.",
    "mech.assembly_access": "Check screw length, hole positions and parts that overhang the board.",
}


def run(job: Job) -> None:
    job.tool("opencascade", ".".join(version("cadquery-ocp-novtk").split(".")[:3]))
    job.tool("trimesh", version("trimesh"))
    job.progress(5, "Reading the exported files")
    c = Context(job)
    report = "geometry-checks.json"
    checks = list(CHECKS)
    if c.mech.get("keyPlate") or c.design["firmware"].get("matrix"):
        from .verify_keys import CHECKS as KEY_CHECKS
        checks += KEY_CHECKS
    for i, (check_id, title, fn, method, message) in enumerate(checks):
        job.progress(10 + 88 * i // len(checks), message)
        try:
            text, ms, fs, extra = fn(c)
            result = "FAIL" if any(f["severity"] == "error" for f in fs) else "PASS"
            if result == "FAIL" and check_id in FIXES:
                extra = {**extra, "suggestion": FIXES[check_id]}
            job.check(check_id, title, result, method, text + ".", measurements=ms, findings=fs, evidenceFiles=[report], **extra)
        except Exception as e:      # an unfinished check is reported as not run, never as a pass
            job.check(check_id, title, "NOT_RUN", method, f"The check could not be completed: {type(e).__name__}: {e}", findings=[finding(str(e)[:300])])
    path = job.output(report, "report", "application/json")
    path.write_text(json.dumps({"schema": "matterwright.geometry-checks/1", "outerMm": c.outer(), "checks": job.checks}, indent=1))
    job.metrics.update(passed=sum(x["result"] == "PASS" for x in job.checks), failed=sum(x["result"] == "FAIL" for x in job.checks), notRun=sum(x["result"] == "NOT_RUN" for x in job.checks))
    job.progress(100, "Checks finished")
