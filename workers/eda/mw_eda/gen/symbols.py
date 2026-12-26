"""Reads schematic symbols from the KiCad libraries and flattens inheritance."""
from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

from mw_engine import EngineError

from ..common import split_lib_id, symbol_file
from .sexp import Sym, child, children, parse


@dataclass
class SymPin:
    number: str
    name: str
    type: str
    x: float  # symbol frame, y UP
    y: float
    angle: int  # direction from the connection point towards the body
    hidden: bool


@dataclass
class Symbol:
    lib_id: str
    node: list[Any]  # ready to embed in lib_symbols
    pins: list[SymPin] = field(default_factory=list)
    box: tuple[float, float, float, float] = (0, 0, 0, 0)  # body, y UP
    props: dict[str, str] = field(default_factory=dict)


@lru_cache(maxsize=None)
def _raw(lib: str, name: str) -> list[Any] | None:
    """Parse one symbol without parsing the whole (large) library file."""
    f = symbol_file(lib)
    if f is None:
        return None
    text = f.read_text(encoding="utf-8")
    m = re.search(r'\(symbol\s+"' + re.escape(name) + r'"', text)
    if not m:
        return None
    depth, i, in_str = 0, m.start(), False
    while i < len(text):
        c = text[i]
        if in_str:
            if c == "\\":
                i += 1
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return parse(text[m.start(): i + 1])
        i += 1
    return None


def _flatten(lib: str, name: str) -> list[Any] | None:
    node = _raw(lib, name)
    if node is None:
        return None
    node = copy.deepcopy(node)
    ext = child(node, "extends")
    if ext is None:
        return node
    base = _flatten(lib, ext[1])
    if base is None:
        return None
    own = {p[1]: p for p in children(node, "property")}
    out: list[Any] = [Sym("symbol"), name]
    for c in base[2:]:
        if isinstance(c, list) and c[0] == "property" and c[1] in own:
            out.append(own.pop(c[1]))
        elif isinstance(c, list) and c[0] == "symbol":
            out += list(own.values())
            own = {}
            c[1] = name + c[1][len(ext[1]):]
            out.append(c)
        else:
            out.append(c)
    return out


def _points(node: list[Any]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for c in node:
        if not isinstance(c, list) or not c:
            continue
        if c[0] in ("start", "end", "mid", "xy"):
            pts.append((float(c[1]), float(c[2])))
        elif c[0] == "circle":
            cen, r = child(c, "center"), float(child(c, "radius")[1])
            pts += [(float(cen[1]) - r, float(cen[2]) - r), (float(cen[1]) + r, float(cen[2]) + r)]
        elif c[0] not in ("pin", "text", "property"):
            pts += _points(c)
    return pts


@lru_cache(maxsize=None)
def load_symbol(lib_id: str, part_id: str) -> Symbol:
    lib, name = split_lib_id(lib_id, "symbol", part_id)
    node = _flatten(lib, name)
    if node is None:
        raise EngineError("missing_symbol", f"Symbol {lib_id} for part {part_id} is not in the KiCad libraries. Correct the part's symbol name or add the symbol to workers/eda/lib.")
    node[1] = lib_id
    sym = Symbol(lib_id, node)
    units = set()
    for sub in children(node, "symbol"):
        unit, style = (int(v) for v in sub[1].rsplit("_", 2)[1:])
        if style > 1:
            continue
        units.add(unit)
        for p in children(sub, "pin"):
            at = child(p, "at")
            hide = child(p, "hide")
            sym.pins.append(SymPin(child(p, "number")[1], child(p, "name")[1], str(p[1]), float(at[1]), float(at[2]), int(float(at[3])) % 360, bool(hide and hide[1] == "yes") or "hide" in p[2:]))
    if len(units - {0}) > 1:
        raise EngineError("multi_unit_symbol", f"Symbol {lib_id} for part {part_id} has several units, which is not supported. Use a single-unit symbol.")
    pts = [q for sub in children(node, "symbol") for q in _points(sub)] or [(0.0, 0.0)]
    sym.box = (min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts))
    sym.props = {p[1]: p[2] for p in children(node, "property")}
    return sym


def has_symbol(lib: str, name: str) -> bool:
    return _raw(lib, name) is not None
