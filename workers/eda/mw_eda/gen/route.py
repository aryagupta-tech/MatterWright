"""Freerouting through Specctra DSN/SES."""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Any

import pcbnew
from mw_engine import EngineError

from .pcb import BoardBuilder

VERSION = "2.6.0"
ROUNDING_UM = 10
NONDETERMINISM = [
    "Freerouting runs on one thread and gives the same tracks for the same input and version on the same processor type",
    "A different KiCad or Freerouting version, or another processor type, can choose different tracks",
    "The time limit is wall-clock: a run that is cut short can end with fewer tracks than one that finished",
]


def route(bb: BoardBuilder, folder: Path, budget: float) -> dict[str, Any]:
    """Route every net, ground included, so no connection depends on the pour."""
    dsn, ses = folder / "board.dsn", folder / "board.ses"
    clearance = bb.rules["design"]["clearanceMm"]
    # The router keeps only its normal clearance to the outline, so it is shown a smaller board.
    bb.add_outline(max(0.0, bb.edge_gap() - clearance))
    bb.escapes()
    # Specctra has no way to escape a quote, so user text stays out of the file.
    values = {ref: fp.GetValue() for ref, fp in bb.fps.items()}
    for ref, fp in bb.fps.items():
        fp.SetValue(ref)
    ok = pcbnew.ExportSpecctraDSN(bb.board, str(dsn))
    for ref, fp in bb.fps.items():
        fp.SetValue(values[ref])
    bb.add_outline(0.0)
    if not ok or not dsn.exists():
        raise EngineError("dsn_export", "KiCad could not export the board for routing. Check that the outline is closed and every footprint has its own reference.")
    text = dsn.read_text(encoding="utf-8")
    text = re.sub(r"\(pcb \S+", "(pcb board.dsn", text, count=1)
    # The router rounds diagonal tracks and can land a few micrometres inside the rule, so it is given a stricter one.
    text = re.sub(r"\(clearance (\d+(?:\.\d+)?)", lambda m: f"(clearance {float(m[1]) + ROUNDING_UM:g}" if abs(float(m[1]) - clearance * 1000) < 0.5 else m[0], text)
    dsn.write_text(text, encoding="utf-8")
    # Where a wide supply track does not fit, the router narrows it. Left to itself it goes down to 0.15 mm, whatever the board's own limit is.
    neck = max(bb.rules["design"]["trackMm"], bb.rules["minTrackMm"]) * 1000
    env = dict(os.environ, HOME=str(folder), XDG_CONFIG_HOME=str(folder / "fr"), XDG_STATE_HOME=str(folder / "fr"))
    cmd = ["freerouting-cli", "-de", str(dsn), "-do", str(ses), "--router.max_threads=1", "--router.autorouter.max_passes=100",
           "--router.optimizer.improvement_threshold=0.001", f"--router.neck_width_um={neck:g}", "--usage_and_diagnostic_data.disable_analytics=true"]
    timed_out = False
    try:
        p = subprocess.run(cmd, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=budget, text=True, errors="replace")
        log = p.stdout
    except subprocess.TimeoutExpired as e:
        log, timed_out = (e.stdout.decode("utf-8", "replace") if isinstance(e.stdout, bytes) else e.stdout or ""), True
    if ses.exists():
        if not pcbnew.ImportSpecctraSES(bb.board, str(ses)):
            raise EngineError("ses_import", "KiCad could not read the router's result.", log[-3000:])
    elif not timed_out:
        raise EngineError("router_failed", "The router stopped without a result. Check that no two parts overlap and all pads are inside the board.", log[-3000:])
    m = re.findall(r"Auto-routing pass #(\d+)", log)
    v = re.search(r"Freerouting CLI v([\d.]+)", log)
    return {"tool": "Freerouting", "version": v[1] if v else VERSION, "passes": max(map(int, m), default=0), "timedOut": timed_out, "budgetS": round(budget)}
