"""Turns KiCad rule-check reports into findings. Used by verification only."""
from __future__ import annotations

import re
from typing import Any

REFS = re.compile(r"\b(?:of|Symbol|Footprint)\s+([A-Z]+[0-9]+)\b")


def finding(v: dict[str, Any], scale: float = 1.0) -> dict[str, Any]:
    items = v.get("items", [])
    refs = sorted({r for i in items for r in REFS.findall(i.get("description", ""))})
    detail = "; ".join(i.get("description", "") for i in items[:2])
    out: dict[str, Any] = {"message": f"{v['description']} ({detail})" if detail else v["description"], "severity": "error" if v["severity"] == "error" else "warning", "refs": refs}
    where = next((i["pos"] for i in items if "pos" in i and "Edge.Cuts" not in i.get("description", "")), None)
    if where:
        out["at"] = {"x": round(where["x"] * scale, 3), "y": round(where["y"] * scale, 3)}
    return out


def tally(vs: list[dict[str, Any]]) -> tuple[int, int]:
    errors = sum(v["severity"] == "error" for v in vs)
    return errors, len(vs) - errors


def plural(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")
