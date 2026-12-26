"""verify.netlist: does the copper on the board realise the IR's netlist?"""
from __future__ import annotations

import json
from collections import defaultdict

from mw_engine import EngineError, Job

from ..common import single
from .copper import islands, load
from .report import plural

TOOL = "MatterWright copper reader"
VERSION = "1.0.0"


def netlist(job: Job) -> None:
    job.tool(TOOL, VERSION)
    src = single(job.files / "eda.pcb", "*.kicad_pcb", "board")
    d = job.design
    job.progress(10, "Reading copper")
    try:
        board = load(src.read_text(encoding="utf-8"))
    except (ValueError, IndexError, TypeError) as e:
        raise EngineError("unreadable_board", f"The board file could not be read ({type(e).__name__}). Build the board again.", str(e)) from None
    job.progress(40, "Tracing connections")
    group, cut = islands(board)
    comps = {c["ref"]: c for c in d["components"] if d["parts"][c["partId"]].get("onBoard", True)}
    want = {(p["ref"], p["pin"]): n["name"] for n in d["nets"] for p in n["pins"] if p["ref"] in comps}

    # -- components and pads
    issues: list[dict] = []
    def issue(message: str, refs: list[str], at: tuple[float, float] | None = None, severity: str = "error") -> dict:
        return {"message": message, "severity": severity, "refs": refs, **({"at": {"x": round(at[0], 3), "y": round(at[1], 3)}} if at else {})}

    by_ref = defaultdict(list)
    for p in board.parts:
        by_ref[p.ref].append(p)
    for ref, c in comps.items():
        found = by_ref.get(ref, [])
        if len(found) != 1:
            issues.append(issue(f"{ref} is missing from the board" if not found else f"{ref} is on the board {len(found)} times", [ref]))
            continue
        expected = d["parts"][c["partId"]]["kicad"]["footprint"]
        if found[0].lib_id != expected:
            issues.append(issue(f"{ref} uses footprint {found[0].lib_id}, the design asks for {expected}", [ref], found[0].at))
    for ref, found in by_ref.items():
        if ref not in comps and not (found[0].board_only and not any(p.pads for p in found)):
            issues.append(issue(f"{ref or 'A part without a reference'} is on the board but not in the design", [ref] if ref else [], found[0].at))
    pads = defaultdict(list)
    for i, c in enumerate(board.copper):
        if c.kind == "pad":
            pads[(c.ref, c.pin)].append(i)
    for (ref, pin), net in want.items():
        if len(by_ref.get(ref, [])) != 1:
            continue
        if not pads[(ref, pin)]:
            issues.append(issue(f"{ref} pad {pin} is missing", [ref]))
        for i in pads[(ref, pin)]:
            if board.copper[i].net != net:
                issues.append(issue(f"{ref} pad {pin} is labelled {board.copper[i].net or 'no net'}, the design says {net}", [ref], board.copper[i].at))
    for (ref, pin), idx in pads.items():
        label = board.copper[idx[0]].net
        if ref in comps and (ref, pin) not in want and label and not label.startswith("unconnected-("):
            issues.append(issue(f"{ref} pad {pin} is labelled {label}, the design leaves it unused", [ref], board.copper[idx[0]].at))

    # -- opens: every net is one island
    opens: list[dict] = []
    nets = []
    for n in d["nets"]:
        members = [(p["ref"], p["pin"], i) for p in n["pins"] if p["ref"] in comps for i in pads.get((p["ref"], p["pin"]), [])]
        gone = sorted({f"{p['ref']}.{p['pin']}" for p in n["pins"] if p["ref"] in comps and not pads.get((p["ref"], p["pin"]))})
        parts = defaultdict(list)
        for ref, pin, i in members:
            parts[group[i]].append((ref, pin, i))
        split = sorted(parts.values(), key=len, reverse=True)
        nets.append({"net": n["name"], "pads": len(members), "islands": [sorted({f"{r}.{p}" for r, p, _ in s}) for s in split], "missingPads": gone})
        for s in split[1:]:
            names = sorted({f"{r}.{p}" for r, p, _ in s})
            opens.append(issue(f"{n['name']}: {', '.join(names)} {'is' if len(names) == 1 else 'are'} not joined to the rest of the net", sorted({r for r, _, _ in s}), board.copper[s[0][2]].at))
        if gone:
            opens.append(issue(f"{n['name']}: {', '.join(gone)} {'has' if len(gone) == 1 else 'have'} no copper", sorted({g.split('.')[0] for g in gone})))
    for i in cut:
        opens.append(issue(f"A hole cuts through a {board.copper[i].net or 'stray'} track", [], board.copper[i].at))

    # -- shorts: no island holds pads of two nets, or an unused pad plus anything else
    shorts: list[dict] = []
    owner = defaultdict(lambda: defaultdict(list))
    for (ref, pin), idx in pads.items():
        for i in idx:
            owner[group[i]][want.get((ref, pin)) or f"unused pad {ref}.{pin}"].append(i)
    for names in owner.values():
        if len(names) > 1:
            some = [i for idx in names.values() for i in idx]
            shorts.append(issue(f"{', '.join(sorted(names))} are joined by copper", sorted({board.copper[i].ref for i in some}), board.copper[some[0]].at))
    for i, c in enumerate(board.copper):  # label mistakes that are not electrical shorts
        held = owner.get(group[i])
        if c.kind in ("track", "via", "pour") and held and len(held) == 1 and c.net not in held:
            shorts.append(issue(f"A {c.kind} labelled {c.net or 'no net'} touches only {next(iter(held))}", [], c.at, "warning"))

    job.progress(80, "Writing evidence")
    counts = defaultdict(int)
    for c in board.copper:
        counts[c.kind] += 1
    evidence = {"tool": TOOL, "version": VERSION, "copperItems": dict(counts), "bareHoles": len(board.bare_holes), "nets": nets, "componentIssues": issues, "opens": opens, "shorts": shorts, "unsupported": board.unsupported}
    job.output("connectivity.json", "connectivity-report", "application/json").write_text(json.dumps(evidence, indent=2) + "\n")

    def verdict(bad: list[dict]) -> str:
        return "FAIL" if any(f["severity"] == "error" for f in bad) else "REVIEW_REQUIRED" if board.unsupported else "PASS"

    extra = [issue(f"Not analysed: {u}", [], None, "warning") for u in board.unsupported]
    common = {
        "evidenceFiles": ["connectivity.json"],
        "assumptions": ["Copper that overlaps or touches on the same layer conducts", "Plated holes and vias join both layers"],
        "limitations": ["Works from the board file, not from a manufactured board", "Does not judge how wide a joint is or whether it can carry the current; the design rule check covers track width"],
    }
    broken = sum(1 for n in nets if len(n["islands"]) != 1 or n["missingPads"])
    job.check("pcb.copper_connectivity", "Every net is joined in copper", verdict(opens), "static-analysis",
              f"The copper shapes were read straight from the board file. {len(nets) - broken} of {plural(len(nets), 'net')} form one connected piece of copper.",
              measurements=[{"name": "Nets not fully joined", "value": broken, "unit": "count", "op": "==", "threshold": 0}], findings=opens + extra, **common,
              **({"suggestion": "Route the listed connections again."} if opens else {}))
    hard = [s for s in shorts if s["severity"] == "error"]
    job.check("pcb.shorts", "No two nets touch", verdict(shorts), "static-analysis",
              f"{plural(len(hard), 'place')} where separate nets are joined by copper." if hard else "No copper joins two different nets, and unused pads touch nothing else.",
              measurements=[{"name": "Shorted groups", "value": len(hard), "unit": "count", "op": "==", "threshold": 0}], findings=shorts + extra, **common,
              **({"suggestion": "Move the tracks or parts at the listed positions apart, then route again."} if hard else {}))
    wrong = len(issues)
    job.check("pcb.components", "Every part and pad is present", "FAIL" if wrong else "PASS", "static-analysis",
              f"{plural(len(comps), 'part')} and {plural(len(want), 'connected pad')} in the design were looked up on the board. {'All are present with the right footprint and net.' if not wrong else plural(wrong, 'problem') + ' found.'}",
              measurements=[{"name": "Problems", "value": wrong, "unit": "count", "op": "==", "threshold": 0}, {"name": "Parts", "value": len(comps), "unit": "count"}, {"name": "Connected pads", "value": len(want), "unit": "count"}], findings=issues,
              evidenceFiles=["connectivity.json"], limitations=["Positions are not compared with the design here"], **({"suggestion": "Build the board again from this revision."} if wrong else {}))
    job.metrics.update(nets=len(nets), openNets=broken, shorts=len(hard), componentIssues=wrong, copperItems=len(board.copper))
    job.progress(100, "Connections traced")
