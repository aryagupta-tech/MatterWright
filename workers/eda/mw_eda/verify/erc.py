"""verify.erc: KiCad's electrical rule check on the generated schematic."""
from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

from mw_engine import EngineError, Job

from ..common import kicad_version, run, single
from .report import finding, plural, tally

PIN = re.compile(r"^Symbol (\S+) Pin (\S+) \[")


def excluded(v: dict[str, Any], ground: set[tuple[str, str]]) -> str | None:
    """The only exclusion: several ground pins of ONE part that its symbol marks as outputs."""
    if v["type"] != "pin_to_pin" or "Power output and Power output" not in v["description"]:
        return None
    pins = [PIN.match(i["description"]) for i in v["items"]]
    if len(pins) != 2 or not all(pins) or pins[0][1] != pins[1][1] or not {(p[1], p[2]) for p in pins} <= ground:
        return None
    return f"Not counted: {pins[0][1]} pins {pins[0][2]} and {pins[1][2]} touch. KiCad's symbol calls both power outputs, but the part data lists both as ground pins of the same module."


def erc(job: Job) -> None:
    job.tool("KiCad", kicad_version())
    src = single(job.files / "eda.schematic", "*.kicad_sch", "schematic")
    d = job.design
    ground = {(c["ref"], p["number"]) for c in d["components"] for p in d["parts"][c["partId"]].get("pins", []) if p["type"] == "ground"}
    w = Path(tempfile.mkdtemp(dir=os.environ.get("TMPDIR")))
    sch = w / src.name
    shutil.copyfile(src, sch)
    # A fresh project: exclusions or relaxed severities stored next to the schematic have no effect.
    sch.with_suffix(".kicad_pro").write_text(json.dumps({"meta": {"version": 3}, "erc": {"erc_exclusions": [], "meta": {"version": 0}}}))
    job.progress(20, "Checking electrical rules")
    report = job.output("erc.json", "erc-report", "application/json")
    run(["kicad-cli", "sch", "erc", "--severity-all", "--format", "json", "--units", "mm", "-o", str(report), str(sch)], 100, code="erc_failed", hint="KiCad could not read the schematic. Build it again.")
    data = json.loads(report.read_text())
    if not data.get("sheets"):
        raise EngineError("erc_failed", "KiCad's report lists no schematic page. Build the schematic again.")
    allv = [v for s in data["sheets"] for v in s["violations"]]
    reasons = [(v, excluded(v, ground)) for v in allv]
    counted = [v for v, r in reasons if r is None]
    errors, warnings = tally(counted)
    skipped = sorted({r for _, r in reasons if r})
    found = "No errors" if not errors else plural(errors, "error")
    job.check(
        "sch.erc", "Electrical rule check", "FAIL" if errors else "PASS", "eda-rule-check",
        f"KiCad checked every pin and wire in the schematic. {found} and {plural(warnings, 'warning') if warnings else 'no warnings'} found.",
        measurements=[{"name": "Errors", "value": errors, "unit": "count", "op": "==", "threshold": 0}, {"name": "Warnings", "value": warnings, "unit": "count"}, {"name": "Violations not counted", "value": len(allv) - len(counted), "unit": "count"}],
        findings=[finding(v, 100.0) for v in counted],  # KiCad 9 writes schematic positions in units of 100 mm
        assumptions=["KiCad's default pin conflict table and severities are used", *skipped],
        limitations=["Checks pin types and connections, not circuit values or part ratings"],
        evidenceFiles=["erc.json"], **({"suggestion": "Look at the listed pins and correct their nets or pin types in the design."} if errors else {}))
    job.metrics.update(errors=errors, warnings=warnings, notCounted=len(allv) - len(counted))
    job.progress(100, "Electrical rules checked")
