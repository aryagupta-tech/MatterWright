"""S-expression reader and writer used by the generator."""
from __future__ import annotations

import re
from typing import Any, Iterator

from ..common import quote


class Sym(str):
    """An unquoted token."""


_TOKEN = re.compile(r'\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))', re.S)
_UNESC = {"n": "\n", "t": "\t", "r": "\r"}


def parse(text: str) -> list[Any]:
    stack: list[list[Any]] = [[]]
    for m in _TOKEN.finditer(text):
        if m[1]:
            stack.append([])
        elif m[2]:
            done = stack.pop()
            stack[-1].append(done)
        elif m[4] is not None:
            stack[-1].append(Sym(m[4]))
        else:
            stack[-1].append(re.sub(r"\\(.)", lambda e: _UNESC.get(e[1], e[1]), m[3], flags=re.S))
    if len(stack) != 1 or not stack[0]:
        raise ValueError("unbalanced S-expression")
    return stack[0][0]


def num(v: float) -> str:
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def dump(node: Any, depth: int = 0) -> str:
    if isinstance(node, Sym):
        return str(node)
    if isinstance(node, bool):
        return "yes" if node else "no"
    if isinstance(node, (int, float)):
        return num(node)
    if isinstance(node, str):
        return quote(node)
    if not any(isinstance(c, list) for c in node):
        return "(" + " ".join(dump(c) for c in node) + ")"
    head, rest = [], []
    for c in node:
        (rest if rest or isinstance(c, list) else head).append(c)
    pad = "\n" + "\t" * (depth + 1)
    return "(" + " ".join(dump(c) for c in head) + "".join(pad + dump(c, depth + 1) for c in rest) + "\n" + "\t" * depth + ")"


def S(name: str, *args: Any) -> list[Any]:
    return [Sym(name), *args]


def children(node: list[Any], name: str) -> Iterator[list[Any]]:
    return (c for c in node if isinstance(c, list) and c and c[0] == name)


def child(node: list[Any], name: str) -> list[Any] | None:
    return next(children(node, name), None)
