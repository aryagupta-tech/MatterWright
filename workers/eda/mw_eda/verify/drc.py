"""verify.drc: KiCad's design rule check with rules rebuilt from the IR profile.

The project file that came with the board is ignored. Everything that could
relax a rule there (limits, severities, exclusions) is written again from here.
"""
from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from mw_engine import EngineError, Job

from ..common import kicad_version, run, single
from .report import finding, plural, tally

HOLE_TO_COPPER = 0.25
ERRORS = [
    "annular_width", "clearance", "connection_width", "copper_edge_clearance", "copper_sliver", "courtyards_overlap", "creepage", "diff_pair_gap_out_of_range", "diff_pair_uncoupled_length_too_long",
    "drill_out_of_range", "duplicate_footprints", "extra_footprint", "footprint_symbol_mismatch", "hole_clearance", "hole_near_hole", "holes_co_located", "hole_to_hole", "invalid_outline", "item_on_disabled_layer",
    "items_not_allowed", "length_out_of_range", "malformed_courtyard", "microvia_drill_out_of_range", "missing_footprint", "net_conflict", "padstack", "padstack_invalid", "shorting_items", "skew_out_of_range",
    "solder_mask_bridge", "starved_thermal", "too_many_vias", "track_angle", "track_segment_length", "track_width", "tracks_crossing", "unconnected_items", "unresolved_variable", "via_diameter", "zones_intersect",
]
WARNINGS = [
    "assertion_failure", "footprint", "footprint_filters_mismatch", "footprint_type_mismatch", "isolated_copper", "lib_footprint_issues", "lib_footprint_mismatch", "mirrored_text_on_front_layer", "missing_courtyard",
    "nonmirrored_text_on_back_layer", "npth_inside_courtyard", "pth_inside_courtyard", "silk_edge_clearance", "silk_over_copper", "silk_overlap", "text_height", "text_on_edge_cuts", "text_thickness", "track_dangling", "via_dangling",
]


def project(r: dict[str, Any]) -> dict[str, Any]:
    """KiCad project built from the profile's minimums."""
    netclass = {"name": "Default", "priority": 2147483647, "clearance": r["minClearanceMm"], "track_width": r["design"]["trackMm"], "via_diameter": r["design"]["viaDiameterMm"], "via_drill": r["design"]["viaDrillMm"],
                "microvia_diameter": 0.3, "microvia_drill": 0.1, "diff_pair_gap": 0.25, "diff_pair_via_gap": 0.25, "diff_pair_width": 0.2, "wire_width": 6, "bus_width": 12, "line_style": 0}
    return {
        "meta": {"version": 3},
        "board": {"design_settings": {
            "meta": {"version": 2}, "drc_exclusions": [],
            "rule_severities": {**{k: "error" for k in ERRORS}, **{k: "warning" for k in WARNINGS}},
            "rules": {
                "min_clearance": r["minClearanceMm"], "min_track_width": r["minTrackMm"], "min_via_diameter": r["minViaDiameterMm"], "min_via_annular_width": r["minAnnularMm"],
                "min_through_hole_diameter": min(r["minHoleMm"], r["minViaDrillMm"]), "min_hole_to_hole": r["minHoleToHoleMm"], "min_copper_edge_clearance": r["minEdgeClearanceMm"],
                "min_hole_clearance": HOLE_TO_COPPER, "min_connection": 0.0, "min_silk_clearance": 0.0, "min_text_height": 0.8, "min_text_thickness": 0.08, "min_resolved_spokes": 1, "min_microvia_diameter": 0.2, "min_microvia_drill": 0.1,
            }}},
        "net_settings": {"classes": [netclass], "meta": {"version": 4}, "netclass_assignments": None, "netclass_patterns": []},
    }


def custom_rules(r: dict[str, Any]) -> str:
    """The two hole limits that KiCad's board settings cannot tell apart."""
    return (f"(version 1)\n(rule \"MatterWright via drill\" (condition \"A.Type == 'Via'\") (constraint hole_size (min {r['minViaDrillMm']}mm)))\n"
            f"(rule \"MatterWright pad hole\" (condition \"A.Type == 'Pad'\") (constraint hole_size (min {r['minHoleMm']}mm)))\n")


def drc(job: Job) -> None:
    job.tool("KiCad", kicad_version())
    pcb_src = single(job.files / "eda.pcb", "*.kicad_pcb", "board")
    sch_src = single(job.files / "eda.schematic", "*.kicad_sch", "schematic")
    r = job.design["board"]["ruleProfile"]
    w = Path(tempfile.mkdtemp(dir=os.environ.get("TMPDIR")))
    pcb = w / "check.kicad_pcb"
    shutil.copyfile(pcb_src, pcb)
    shutil.copyfile(sch_src, w / "check.kicad_sch")
    rules = json.dumps(project(r), indent=2, sort_keys=True)
    pcb.with_suffix(".kicad_pro").write_text(rules)
    pcb.with_suffix(".kicad_dru").write_text(custom_rules(r))
    job.output("drc-rules.json", "drc-rules", "application/json").write_text(rules + "\n")
    job.output("drc-rules.kicad_dru", "drc-rules", "text/plain").write_text(custom_rules(r))
    job.progress(20, "Checking design rules")
    report = job.output("drc.json", "drc-report", "application/json")
    log = run(["kicad-cli", "pcb", "drc", "--severity-all", "--severity-exclusions", "--schematic-parity", "--all-track-errors", "--format", "json", "--units", "mm", "-o", str(report), str(pcb)], 160, code="drc_failed", hint="KiCad could not check the board. Build it again.")
    data = json.loads(report.read_text())
    if "schematic_parity" not in data or "Failed to" in log and "parity" in log.lower():
        raise EngineError("drc_failed", "KiCad did not compare the board with the schematic. Build the schematic again.", log)
    files = ["drc.json", "drc-rules.json", "drc-rules.kicad_dru"]
    assume = [f"Limits come from rule profile {r['id']} ({r['name']}), not from the board's own project file",
              f"The profile gives no hole-to-copper limit, so {HOLE_TO_COPPER} mm is used"]
    limits = [f"{k} {r[f]} mm" for k, f in (("track", "minTrackMm"), ("clearance", "minClearanceMm"), ("board edge", "minEdgeClearanceMm"))]
    errors, warnings = tally(data["violations"])
    job.check(
        "pcb.drc", "PCB design rule check", "FAIL" if errors else "PASS", "eda-rule-check",
        f"KiCad checked the board against the {r['name']} limits ({', '.join(limits)}). {'No errors' if not errors else plural(errors, 'error')} and {plural(warnings, 'warning') if warnings else 'no warnings'} found.",
        measurements=[{"name": "Errors", "value": errors, "unit": "count", "op": "==", "threshold": 0}, {"name": "Warnings", "value": warnings, "unit": "count"}],
        findings=[finding(v) for v in sorted(data["violations"], key=lambda v: v["severity"] != "error")], assumptions=assume,
        limitations=["Copper pours are checked as stored in the board file", "Solderability and part heights are not covered"], evidenceFiles=files,
        **({"suggestion": "Move the listed parts or tracks apart, or enlarge the board, then route again."} if errors else {}))
    n = len(data["unconnected_items"])
    job.check(
        "pcb.unconnected", "Unconnected items", "FAIL" if n else "PASS", "eda-rule-check", f"KiCad found {plural(n, 'missing connection')} on the board." if n else "KiCad found no missing connections on the board.",
        measurements=[{"name": "Missing connections", "value": n, "unit": "count", "op": "==", "threshold": 0}], findings=[finding({**v, "severity": "error"}) for v in data["unconnected_items"]],
        evidenceFiles=["drc.json"], **({"suggestion": "Give the parts more room and route the board again."} if n else {}))
    par = data["schematic_parity"]
    # Any difference counts, whatever severity KiCad gives it.
    job.check(
        "pcb.parity", "Board matches schematic", "FAIL" if par else "PASS", "eda-rule-check", f"KiCad compared parts, pads and nets with the schematic and found {plural(len(par), 'difference')}." if par else "KiCad compared parts, pads and nets with the schematic and found no differences.",
        measurements=[{"name": "Differences", "value": len(par), "unit": "count", "op": "==", "threshold": 0}], findings=[finding({**v, "severity": "error"}) for v in par],
        assumptions=["Mounting holes exist only on the board and are marked that way"], evidenceFiles=["drc.json"], **({"suggestion": "Build the schematic and the board again from the same revision."} if par else {}))
    job.metrics.update(errors=errors, warnings=warnings, unconnected=n, parity=len(par))
    job.progress(100, "Design rules checked")
