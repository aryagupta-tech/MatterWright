"""eda.fab: Gerber, drill, placement, netlist and bare-board models from the routed board."""
from __future__ import annotations

import csv
import re
import shutil
import zipfile
from pathlib import Path

from mw_engine import EngineError, Job

from ..common import kicad_version, run, single, write_csv
from .jobs import EPOCH_TEXT, workspace

LAYERS = "F.Cu,B.Cu,F.Mask,B.Mask,F.SilkS,B.SilkS,F.Paste,B.Paste,Edge.Cuts"
STAMP = re.compile(r"\d{4}-\d{2}-\d{2}([T ])\d{2}:\d{2}:\d{2}([+-]\d{2}:?\d{2}|Z)?")
HINT = "Build the board again before exporting."


def undate(path: Path) -> None:
    """KiCad stamps the current time into comments; replace it so identical boards give identical files."""
    head, tail = path.read_text(encoding="utf-8", errors="surrogateescape"), ""
    if len(head) > 4000:
        head, tail = head[:4000], head[4000:]
    head = STAMP.sub(lambda m: EPOCH_TEXT.replace("T", m[1]) + (m[2] and "+00:00" or ""), head)
    path.write_text(head + tail, encoding="utf-8", errors="surrogateescape")


def fab(job: Job) -> None:
    job.tool("KiCad", kicad_version())
    src = single(job.files / "eda.pcb", "*.kicad_pcb", "board")
    w = workspace("fab")
    pcb = w / src.name
    shutil.copyfile(src, pcb)
    project = src.with_suffix(".kicad_pro")
    if project.is_file():
        shutil.copyfile(project, pcb.with_suffix(".kicad_pro"))
    export = ["kicad-cli", "pcb", "export"]
    g = w / "gerbers"
    job.progress(10, "Exporting Gerber files")
    run([*export, "gerbers", "-l", LAYERS, "--use-drill-file-origin", "--subtract-soldermask", "-o", f"{g}/", str(pcb)], 90, code="gerber_failed", hint=HINT)
    run([*export, "drill", "--format", "excellon", "--drill-origin", "plot", "--excellon-separate-th", "-u", "mm", "-o", f"{g}/", str(pcb)], 60, code="drill_failed", hint=HINT)
    files = sorted(p for p in g.iterdir() if p.is_file())
    need = {".gtl", ".gbl", ".gts", ".gbs", ".gm1", ".drl", ".gbrjob"}
    if missing := need - {p.suffix for p in files}:
        raise EngineError("gerber_failed", f"The export left out {', '.join(sorted(missing))} files. {HINT}")
    with zipfile.ZipFile(job.output("fabrication.zip", "fabrication-package", "application/zip"), "w", zipfile.ZIP_DEFLATED) as z:
        for p in files:
            undate(p)
            info = zipfile.ZipInfo(p.name, (2025, 1, 1, 0, 0, 0))
            info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
            z.writestr(info, p.read_bytes())
            kind = {".drl": "drill", ".gbrjob": "gerber-job"}.get(p.suffix, "gerber")
            shutil.copyfile(p, job.output(f"gerbers/{p.name}", kind, "application/json" if kind == "gerber-job" else "application/vnd.gerber" if kind == "gerber" else "text/plain"))
    job.progress(45, "Writing placement and netlist")
    run([*export, "pos", "--format", "csv", "--units", "mm", "--side", "both", "--use-drill-file-origin", "-o", str(w / "pos.csv"), str(pcb)], 60, code="placement_failed", hint=HINT)
    with (w / "pos.csv").open(newline="", encoding="utf-8") as f:
        rows = [[r["Ref"], r["Val"], r["Package"], *(round(float(r[k]), 3) for k in ("PosX", "PosY", "Rot")), r["Side"]] for r in csv.DictReader(f)]
    write_csv(job.output("placement.csv", "placement", "text/csv"), ["Designator", "Value", "Package", "X (mm)", "Y (mm)", "Rotation", "Side"], rows)
    out = job.output("ipcd356.net", "ipc-d-356", "text/plain")
    run([*export, "ipcd356", "-o", str(out), str(pcb)], 60, code="netlist_failed", hint=HINT)
    job.progress(65, "Building board model")
    step = job.output("board.step", "board-step", "model/step")
    run([*export, "step", "--force", "--user-origin", "0x0mm", "-o", str(step), str(pcb)], 120, code="step_failed", hint=HINT)
    undate(step)
    glb = job.output("board.glb", "board-glb", "model/gltf-binary")
    run([*export, "glb", "--force", "--include-tracks", "--include-pads", "--include-soldermask", "--include-silkscreen", "--user-origin", "0x0mm", "-o", str(glb), str(pcb)], 120, code="glb_failed", hint=HINT)
    # Same-length replacement keeps the binary layout intact.
    glb.write_bytes(re.sub(rb'("generated_at":")\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d', rb"\g<1>" + EPOCH_TEXT.encode(), glb.read_bytes(), count=1))
    job.metrics.update(gerbers=sum(p.suffix not in (".drl", ".gbrjob") for p in files), drillFiles=sum(p.suffix == ".drl" for p in files), placements=len(rows),
                       coordinateOrigin="bottom-left corner of the board, y up", boardModel="bare board without part bodies")
    job.progress(100, "Fabrication files ready")
