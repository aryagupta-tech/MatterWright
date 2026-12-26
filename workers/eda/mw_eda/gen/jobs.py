"""Job handlers for eda.schematic and eda.pcb."""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

from mw_engine import EngineError, Job

from ..common import check_design, kicad_version, run, write_csv
from .model import Model
from .project import project_json

SCH_TIME = 90
EPOCH_TEXT = "2025-01-01T00:00:00"  # SOURCE_DATE_EPOCH: exported files carry no wall-clock time


def workspace(name: str) -> Path:
    d = Path(os.environ.get("TMPDIR", "/tmp")) / name
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    return d


def schematic(job: Job) -> None:
    from .schematic import BOM_HEADER, bom_rows, render

    d = job.design
    check_design(d)
    m = Model(d, job.params)
    job.progress(5, "Reading symbols")
    job.tool("KiCad", kicad_version())
    text, info = render(m)
    job.progress(35, "Drawing schematic")
    w = workspace("sch")
    sch, pro = w / f"{m.slug}.kicad_sch", w / f"{m.slug}.kicad_pro"
    sch.write_text(text, encoding="utf-8")
    pro.write_text(project_json(m), encoding="utf-8")
    shutil.copyfile(sch, job.output(sch.name, "schematic-source", "application/x-kicad-schematic"))
    shutil.copyfile(pro, job.output(pro.name, "project", "application/json"))
    write_csv(job.output("bom.csv", "bom", "text/csv"), BOM_HEADER, bom_rows(m))
    hint = "The generated schematic could not be opened by KiCad. Check the parts' symbol names."
    job.progress(50, "Exporting netlist")
    run(["kicad-cli", "sch", "export", "netlist", "--format", "kicadsexpr", "-o", str(w / "netlist.net"), str(sch)], SCH_TIME, code="schematic_invalid", hint=hint)
    net = (w / "netlist.net").read_text(encoding="utf-8")
    net = re.sub(r'\(date "[^"]*"\)', f'(date "{EPOCH_TEXT}")', net, count=1).replace(str(w) + "/", "")
    job.output("netlist.net", "netlist", "text/plain").write_text(net, encoding="utf-8")
    job.progress(65, "Exporting drawings")
    run(["kicad-cli", "sch", "export", "svg", "--no-background-color", "-o", str(w / "svg"), str(sch)], SCH_TIME, code="schematic_invalid", hint=hint)
    svgs = sorted((w / "svg").glob("*.svg"))
    if len(svgs) != 1:
        raise EngineError("schematic_invalid", "KiCad did not export exactly one schematic page. " + hint)
    job.output("schematic.svg", "schematic-svg", "image/svg+xml").write_text(strip_dates(svgs[0].read_text(encoding="utf-8")), encoding="utf-8")
    run(["kicad-cli", "sch", "export", "pdf", "-o", str(w / "schematic.pdf"), str(sch)], SCH_TIME, code="schematic_invalid", hint=hint)
    pdf = re.sub(rb"/CreationDate \(D:[^)]*\)", lambda k: b"/CreationDate (D:20250101000000".ljust(len(k[0]) - 1) + b")", (w / "schematic.pdf").read_bytes())
    job.output("schematic.pdf", "schematic-pdf", "application/pdf").write_bytes(pdf)
    job.metrics.update(info, nets=len(d["nets"]), revisionLabel=m.revision)
    job.progress(100, "Schematic ready")


def strip_dates(svg: str) -> str:
    return re.sub(r"<desc>[^<]*</desc>|<title>[^<]*</title>", "", svg)


def open_pins(netlist: Path) -> dict[tuple[str, str], str]:
    """Names KiCad gave to unused pins, from the schematic's netlist."""
    from .sexp import child, children, parse

    if not netlist.is_file():
        return {}
    out = {}
    for net in children(child(parse(netlist.read_text(encoding="utf-8")), "nets") or [], "net"):
        name = child(net, "name")[1]
        if name.startswith("unconnected-("):
            out.update({(child(n, "ref")[1], child(n, "pin")[1]): name for n in children(net, "node")})
    return out


def pcb(job: Job) -> None:
    import json

    import pcbnew

    from .pcb import BoardBuilder
    from .render import board_svg
    from .route import NONDETERMINISM, route

    d = job.design
    check_design(d)
    m = Model(d, job.params)
    job.tool("KiCad", kicad_version())
    job.progress(5, "Placing parts")
    w = workspace("pcb")
    bb = BoardBuilder(m, w, open_pins(job.files / "eda.schematic" / "netlist.net"))
    bb.add_outline(0.0)
    bb.add_nets()
    bb.add_parts()
    bb.add_holes()
    job.progress(20, "Printing labels")
    bb.silkscreen()
    job.progress(30, "Routing tracks")
    # Leave room in the job's own time limit to save a partial board.
    info = route(bb, w, max(20.0, job.request.get("timeoutS", 420) * 0.75))
    job.tool("Freerouting", info["version"])
    bb.trim_escapes()
    job.progress(75, "Pouring ground copper")
    bb.add_pours()
    open_count = bb.unrouted()
    bb.save()
    job.progress(85, "Drawing board")
    shutil.copyfile(bb.path, job.output(bb.path.name, "board", "application/x-kicad-pcb"))
    shutil.copyfile(bb.path.with_suffix(".kicad_pro"), job.output(f"{m.slug}.kicad_pro", "project", "application/json"))
    b = d["board"]
    for name, back in (("board.svg", False), ("board-bottom.svg", True)):
        side = "bottom" if back else "top"
        job.output(name, f"board-{side}-svg", "image/svg+xml").write_text(board_svg(bb.board, b["widthMm"], b["heightMm"], b["cornerRadiusMm"], back, f"{m.name}, {side} side"), encoding="utf-8")
    nets = bb.net_report()
    vias = sum(1 for t in bb.board.GetTracks() if t.Type() == pcbnew.PCB_VIA_T)
    length = round(sum(n["trackMm"] for n in nets), 1)
    report = {"router": info, "unrouted": open_count, "vias": vias, "trackMm": length, "nets": nets, "ruleProfile": b["ruleProfile"]["id"], "designRules": b["ruleProfile"]["design"], "notes": bb.notes, "determinism": NONDETERMINISM, "revisionLabel": m.revision}
    job.output("route-report.json", "route-report", "application/json").write_text(json.dumps(report, indent=2) + "\n")
    job.metrics.update(unrouted=open_count, vias=vias, trackMm=length, routerPasses=info["passes"], revisionLabel=m.revision)
    if open_count:
        late = " The router ran out of time." if info["timedOut"] else ""
        raise EngineError("unrouted", f"{open_count} connection{'s' if open_count > 1 else ''} could not be routed.{late} Give the parts more room, or enlarge the board. The partial board is attached.")
    job.progress(100, "Board ready")
