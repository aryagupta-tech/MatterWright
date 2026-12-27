"""cad.enclosure: design in, printable shells, assembly model and geometry report out."""
from __future__ import annotations

import itertools
import json
import math
import re
from pathlib import Path
from typing import Any

import numpy as np
from mw_engine import EngineError, Job

from . import components, enclosure, keyplate
from .kernel import cq, tool_versions
from .layout import Plan, plan
from .mesh import Glb, Mesh, shaded, tessellate, transformed, volume, write_stl

STL_TOL, STL_ANGLE = 0.04, 0.18
GLB_TOL, GLB_ANGLE = 0.06, 0.3
DENSITY = {"fdm-pla": 1.24, "fdm-petg": 1.27, "sls-pa12": 0.95, "mjf-pa12": 1.01}     # g/cm3, typical printed values
FLOW_MM3_S = 6.0        # average deposition of a 0.4 mm nozzle at 0.2 mm layers, including travel


def rx(deg: float) -> np.ndarray:
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    m = np.eye(4)
    m[1, 1], m[1, 2], m[2, 1], m[2, 2] = c, -s, s, c
    return m


def onto_bed(mesh: Mesh, turn: np.ndarray) -> np.ndarray:
    """Turn, then centre on the bed with the lowest point at z = 0."""
    v = transformed(mesh, turn).v
    lo, hi = v.min(0), v.max(0)
    m = np.eye(4)
    m[:3, 3] = [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]]
    return m @ turn


def _entity(n: int, body: str) -> str:
    return "\n".join(re.findall(r".{1,78}(?:,|$)|.+", f"#{n} = {body};")) + "\n"


def _ordered_colours(text: str) -> str:
    """Colours come last in the file, one block per part, in an order that follows memory addresses.
    Put the blocks in the order of the shapes they colour, and number them again."""
    start = text.find(" = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION(")
    end = text.rfind("ENDSEC;")
    if start < 0:
        return text
    start = text.rfind("#", 0, start)
    entities = {int(n): " ".join(body.split()) for n, body in re.findall(r"#(\d+) = (.*?);\n", text[start:end], re.S)}
    first = min(entities)
    refs = lambda body: [int(n) for n in re.findall(r"#(\d+)", body)]        # noqa: E731
    shapes = lambda n: refs(entities[n])[-1]                                 # noqa: E731
    out: list[str] = []
    number: dict[int, int] = {}
    colours: dict[str, int] = {}

    def emit(n: int) -> int:
        """Writes what an entity refers to first, then the entity, and returns its new number."""
        if n < first:
            return n
        if n not in number:
            body = entities[n]
            inner = refs(body)
            if body.startswith("MECHANICAL"):
                inner = sorted(inner[:-1], key=shapes) + inner[-1:]
                body = "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(" + ",".join(f"#{emit(i)}" for i in inner[:-1]) + f"),#{emit(inner[-1])})"
            else:
                body = re.sub(r"#(\d+)", lambda m: f"#{emit(int(m[1]))}", body)
            if body.startswith("COLOUR_RGB") and body in colours:
                number[n] = colours[body]
                return number[n]
            number[n] = first + len(out)
            out.append(_entity(number[n], body))
            if body.startswith("COLOUR_RGB"):
                colours[body] = number[n]
        return number[n]

    for n in sorted((n for n, b in entities.items() if b.startswith("MECHANICAL")), key=lambda n: (min(shapes(i) for i in refs(entities[n])[:-1]), shapes(n))):
        emit(n)
    if len(number) != len(entities):
        raise EngineError("step_colours", "The STEP file has an unexpected form")
    return text[:start] + "".join(out) + text[end:]


def normalise_step(path: Path) -> None:
    """Take out what differs from run to run: the header time, a running count of assembly links, rounding noise and the order of the colours."""
    text = path.read_text()
    text, n = re.subn(r"(FILE_NAME\('[^']*',\s*)'\d{4}-\d\d-\d\dT[\d:]+'", r"\1'2025-01-01T00:00:00'", text, count=1)
    if n != 1:
        raise EngineError("step_header", "The STEP header has an unexpected form")
    count = itertools.count(1)
    text = re.sub(r"#(\d+) = (NEXT_ASSEMBLY_USAGE_OCCURRENCE)\('\d+',(.*?);\n", lambda m: _entity(int(m[1]), f"{m[2]}('{next(count)}',{' '.join(m[3].split())}"), text, flags=re.S)
    # Rounding noise around zero, far below anything that can be measured.
    text = re.sub(r"(?:CARTESIAN_POINT|DIRECTION)\([^;]*;", lambda m: re.sub(r"-?\d\.\d*E-(?:1[2-9]|[2-9]\d)\b", "0.", m[0]), text)
    path.write_text(_ordered_colours(text))


def write_step(path: Path, shape: Any, name: str, colour: str) -> None:
    a = cq.Assembly(name=name)
    a.add(shape, name=f"{name}-solid", color=_colour(colour))
    a.export(str(path))
    normalise_step(path)


def _colour(name: str) -> Any:
    r, g, b = components._linear(components.PALETTE[name][0])
    return cq.Color(r, g, b, 1)


def _assembly_step(path: Path, name: str, shells: list[tuple[str, Any, str]], items: list[components.Body]) -> None:
    a = cq.Assembly(name=name)
    for n, s, c in shells:
        a.add(s, name=n, color=_colour(c))
    for b in items:
        if not b.solids:
            continue
        sub = cq.Assembly(name=b.name)
        for k, (s, c) in enumerate(b.solids):
            sub.add(s, name=f"{b.name}-{k}", color=_colour(c))
        a.add(sub, name=b.name, loc=cq.Location(cq.Vector(*b.origin)))
    a.export(str(path))
    normalise_step(path)


def _glb(path: Path, p: Plan, shells: list[tuple[str, Any, str]], items: list[components.Body], desk: np.ndarray) -> dict[str, list[float]]:
    used = {"screen"} | {c for *_, c in shells} | {m for b in items for _, m in b.solids} | {"fr4"}
    glb = Glb(components.gltf_materials([m for m in components.PALETTE if m in used]))
    cx, cy = p.center
    step = min(45.0, max(24.0, 0.28 * max(p.outer)))        # exploded-view step in mm
    # Board frame (mm, z up) -> glTF (m, y up): x right, y along the board normal, z towards the user.
    axes = np.array([[1e-3, 0, 0], [0, 0, 1e-3], [0, -1e-3, 0]])
    cache: dict[str, int] = {}
    where: dict[str, list[float]] = {}

    def primitive(shape: Any, material: str) -> list[dict[str, Any]]:
        pos, nrm, idx = shaded(shape, GLB_TOL, GLB_ANGLE)
        groups = [(material, np.ones(len(idx), bool))]
        if material == "pcb":           # bare laminate shows on the board's edges
            flat = np.abs(nrm[idx][:, :, 2]).min(1) > 0.9
            groups = [("pcb", flat), ("fr4", ~flat)]
        out = []
        for mat, mask in groups:
            keep, local = np.unique(idx[mask], return_inverse=True)
            out.append(glb.primitive(pos[keep] @ axes.T, nrm[keep] @ (axes.T * 1e3), local, mat))
        return out

    def add(name: str, mesh: int, origin: tuple[float, float, float], extras: dict[str, Any]) -> None:
        t = axes @ (np.array(origin) - [cx, cy, 0])
        where[name] = [round(float(v), 6) + 0.0 for v in t]
        glb.node(name, mesh, where[name], extras)

    for name, shape, material in shells:
        layer = 1.35 if name == "enclosure_top" else -0.95
        mesh = glb.mesh(name, primitive(shape.translate(cq.Vector(-cx, -cy, 0)), material))
        add(name, mesh, (cx, cy, 0), {"ref": "", "partId": "", "label": "Top shell" if layer > 0 else "Base", "kind": "shell", "explode": [0.0, round(layer * step / 1000, 5), 0.0], "modelled": "exact printed shape"})
    for b in items:
        key = b.mesh_key or b.name
        if b.quad:
            w, h, rot = b.quad
            a = math.radians(rot)
            c, s = math.cos(a), math.sin(a)
            quad = np.array([(-w / 2, h / 2), (w / 2, h / 2), (w / 2, -h / 2), (-w / 2, -h / 2)])
            pos = np.array([(x * c - y * s, x * s + y * c, 0) for x, y in quad])
            uv = np.array([(0, 0), (1, 0), (1, 1), (0, 1)], float)       # glTF convention: v = 0 is the top row
            mesh = glb.mesh(b.name, [glb.primitive(pos @ axes.T, np.tile([0, 1.0, 0], (4, 1)), np.array([[0, 3, 1], [1, 3, 2]]), "screen", uv)])
        elif key in cache:
            mesh = cache[key]
        else:
            by: dict[str, list[Any]] = {}
            for s, m in b.solids:
                by.setdefault(m, []).append(s)
            mesh = cache[key] = glb.mesh(key, [q for m, ss in by.items() for q in primitive(ss[0] if len(ss) == 1 else cq.Compound.makeCompound(ss), m)])
        add(b.name, mesh, b.origin, {"ref": b.ref, "partId": b.part_id, "label": b.label, "kind": b.kind, "explode": [0.0, round(b.layer * step / 1000, 5), 0.0], "modelled": b.modelled})
    a = math.radians(p.tilt)
    # `desk` maps the board frame onto the desk (z up, mm); the root carries the same motion for the centred nodes.
    offset = axes @ (desk[:3, :3] @ np.array([cx, cy, 0]) + desk[:3, 3])
    root = {"name": "device", "translation": [round(float(v), 7) + 0.0 for v in offset], "rotation": [round(math.sin(a / 2), 8), 0.0, 0.0, round(math.cos(a / 2), 8)],
            "extras": {"kind": "device", "units": "m", "restsOn": "y = 0", "tiltDeg": p.tilt, "recolour": ["body", "base", "accent"]}}
    glb.write(path, root, {"note": "Component bodies are parametric shapes, not vendor CAD. Colours are neutral defaults; recolour the materials body, base and accent."})
    return where


def _r(v: Any, n: int = 3) -> Any:
    if isinstance(v, dict):
        return {k: _r(x, n) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_r(x, n) for x in v]
    return round(float(v), n) + 0.0 if isinstance(v, (float, np.floating)) else v


def _shape(s: Any) -> dict[str, Any]:
    return {"shape": s.kind, "x": s.x, "y": s.y, "w": s.w, "h": s.h, "rotation": s.rot, "cornerRadius": s.r}


def _print(name: str, mesh: Mesh, vol: float, process: dict[str, Any], turn: np.ndarray) -> dict[str, Any]:
    size = np.ptp(transformed(mesh, turn).v, axis=0)
    fits = all(a <= b for a, b in zip(sorted(size[:2]), sorted(process["maxPartMm"][:2]))) and size[2] <= process["maxPartMm"][2]
    mass = vol / 1000 * DENSITY[process["id"]]
    est: dict[str, Any] = {"basis": "estimate", "massG": mass, "massFormula": f"solid volume x {DENSITY[process['id']]} g/cm3"}
    if process["id"].startswith("fdm"):
        est.update(hours=vol / FLOW_MM3_S / 3600, hoursFormula=f"volume / {FLOW_MM3_S:g} mm3/s average flow, without supports")
    return {"file": f"{name}.stl", "sizeMm": list(size), "fitsProcess": bool(fits), "boardToPrint": [[round(float(x), 9) + 0.0 for x in row] for row in turn], **est}


def run(job: Job) -> None:
    for n, v in tool_versions():
        job.tool(n, v)
    design = job.design
    job.progress(5, "Working out heights and openings")
    p = plan(design)
    job.progress(15, "Modelling the top shell and base")
    top, base = enclosure.build(p)
    plate = keyplate.plate(p)
    job.progress(45, "Modelling the parts inside")
    try:
        items = components.bodies(p)
    except EngineError:
        raise
    except Exception as e:
        raise EngineError("geometry_failed", "A component body could not be modelled from its dimensions", f"{type(e).__name__}: {e}") from e
    if plate:
        cx, cy = p.center
        items.append(components.Body("key_plate", "plate", "Key plate", origin=(cx, cy, 0.0), solids=[(plate.translate(cq.Vector(-cx, -cy, 0)), "base")], mesh_key="key_plate", layer=1.0, modelled="exact printed shape"))
    shells = [("enclosure_top", top, "body"), ("enclosure_base", base, "base")]

    job.progress(60, "Writing STEP files")
    write_step(job.output("enclosure-top.step", "enclosure.step", "model/step"), top, "enclosure-top", "body")
    write_step(job.output("enclosure-base.step", "enclosure.step", "model/step"), base, "enclosure-base", "base")
    _assembly_step(job.output("assembly.step", "assembly.step", "model/step"), "assembly", shells, items)

    job.progress(75, "Meshing for print")
    process, prints, meshes = p.mech["process"], {}, {}
    for name, shape, turn in (("enclosure-top", top, rx(180)), ("enclosure-base", base, rx(p.tilt))):
        mesh = tessellate(shape, STL_TOL, STL_ANGLE)
        t = onto_bed(mesh, turn)
        write_stl(job.output(f"{name}.stl", "enclosure.stl", "model/stl"), transformed(mesh, t), name)
        prints[name], meshes[name] = _print(name, mesh, shape.Volume(), process, t), mesh
    buttons = [b for b in items if b.kind == "button"]
    if buttons:
        solids = [b.solids[0][0].translate(cq.Vector(*b.origin)) for b in buttons]
        write_step(job.output("button-caps.step", "enclosure.step", "model/step"), cq.Compound.makeCompound(solids), "button-caps", "accent")
        mesh = tessellate(cq.Compound.makeCompound(solids), STL_TOL, STL_ANGLE)
        t = onto_bed(mesh, rx(180))
        write_stl(job.output("button-caps.stl", "enclosure.stl", "model/stl"), transformed(mesh, t), "button-caps")
        prints["button-caps"] = _print("button-caps", mesh, volume(mesh), process, t)

    if plate:
        write_step(job.output("key-plate.step", "enclosure.step", "model/step"), plate, "key-plate", "base")
        mesh = tessellate(plate, STL_TOL, STL_ANGLE)
        t = onto_bed(mesh, rx(180))         # flat face down, legs up
        write_stl(job.output("key-plate.stl", "enclosure.stl", "model/stl"), transformed(mesh, t), "key-plate")
        prints["key-plate"] = _print("key-plate", mesh, plate.Volume(), process, t)

    # Resting on the desk: underside flat, lowest point at z = 0, centred in plan.
    desk = onto_bed(Mesh(np.vstack([m.v for m in meshes.values()]), np.empty((0, 3), int)), rx(p.tilt))
    shell_v = np.vstack([transformed(m, desk).v for m in meshes.values()])
    size = np.ptp(shell_v, axis=0)

    job.progress(88, "Building the 3D preview")
    glb = job.output("assembly.glb", "assembly.glb", "model/gltf-binary")
    where = _glb(glb, p, shells, items, desk)
    tallest = size[2]
    for b in items:
        if b.kind in ("keycap", "knob", "button", "lens", "component") and b.solids:
            for s, _ in b.solids:
                bb = s.BoundingBox()
                for x in (bb.xmin, bb.xmax):
                    for y in (bb.ymin, bb.ymax):
                        q = desk @ np.array([x + b.origin[0], y + b.origin[1], bb.zmax + b.origin[2], 1])
                        tallest = max(tallest, float(q[2]))

    f = p.mech["fastener"]
    if p.look.edge > 1.5 and p.look.style.round and process["id"].startswith("fdm"):
        p.notes.append("The top shell prints face down; its top edge starts as a steep overhang. Use a brim or 0.12 mm layers for the first 2 mm")
    report = {
        "schema": "matterwright.geometry/1",
        "frame": "Board frame of the design with y negated: millimetres, x right, y away from the user, z up from the PCB top face. STEP files use it. STL files are turned for printing by boardToPrint.",
        "outerMm": {"width": size[0], "depth": size[1], "height": size[2], "heightWithControls": tallest, "note": "Resting on the desk, without rubber feet or cables"},
        "volumesMm3": {"enclosure-top": top.Volume(), "enclosure-base": base.Volume(), **({"key-plate": plate.Volume()} if plate else {})},
        "stack": {"topFaceZ": p.plane, "plateUndersideZ": p.under, "seamZ": p.seam, "undersideFrontZ": p.floor, "boardToWallMm": p.c, "style": p.mech["style"], "topEdgeMm": p.look.edge, "topEdgeRolled": p.look.style.round, "keycapMode": p.key_mode, "tiltDeg": p.tilt},
        "heightBounds": [{"ref": b.ref, "kind": b.kind, "z": b.z, "why": b.why} for b in p.bounds],
        "parts": [{"ref": b.ref, "node": b.name, "kind": b.kind, "partId": b.part_id, "label": b.label, "originMm": list(b.origin), "gltfTranslation": where[b.name]} for b in items],
        "openings": [{"refs": q.refs, "purpose": q.purpose, "shapes": [_shape(s) for s in q.shapes], "recess": {**_shape(q.recess), "depthMm": q.recess_depth} if q.recess else None} for q in p.cuts]
        + [{"refs": [q.ref], "purpose": "cable", "side": q.side, "x": q.x, "y": q.y, "z": q.z, "w": q.open_w, "h": q.open_h, "connectorBehindBoardEdgeMm": q.inset} for q in p.ports],
        "screws": {"partId": f["partId"], "count": len(p.holes), "threadEngagementMm": p.grip, "headSeatZ": -p.t - p.seat, "positions": [{"n": n, "x": h["x"], "y": -h["y"]} for n, h in enumerate(p.holes, 1)]},
        "feet": {"recessDiameterMm": 2 * 5.2, "recessDepthMm": p.foot_depth if p.feet else 0.0, "positions": [{"x": s.x, "y": s.y} for s in p.feet]},
        "print": prints,
        "notes": p.notes,
        "assumptions": p.assumptions,
    }
    job.output("geometry.json", "geometry", "application/json").write_text(json.dumps(_r(report, 4) | {"print": prints}, indent=1, default=float))
    job.metrics.update(widthMm=round(float(size[0]), 2), depthMm=round(float(size[1]), 2), heightMm=round(float(size[2]), 2), heightWithControlsMm=round(float(tallest), 2),
                       topFaceZ=p.plane, printMassG=round(sum(x["massG"] for x in prints.values()), 1), printMassBasis="estimate", glbBytes=glb.stat().st_size, notes=len(p.notes))
    job.progress(100, "Enclosure ready")

