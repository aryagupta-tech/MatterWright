"""Runs engine jobs the way the runner does, and edits boards for negative tests."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent


def both_libraries() -> Path:
    """The parts library that ships with the engine, and the made-up one these tests add to it."""
    both = Path(tempfile.mkdtemp(prefix="lib"))
    for name, src in (("real", Path(__file__).resolve().parent.parent / "lib"), ("synthetic", HERE / "lib")):
        shutil.copytree(src, both / name)
    return both


LIB = both_libraries()


class Run:
    def __init__(self, folder: Path, result: dict[str, Any]) -> None:
        self.dir, self.r = folder, result
        self.status = result["status"]
        self.checks = {c["checkId"]: c for c in result["checks"]}
        self.names = [o["name"] for o in result["outputs"]]

    def text(self, name: str) -> str:
        return (self.dir / name).read_text(encoding="utf-8")

    def one(self, suffix: str) -> Path:
        return next(self.dir / n for n in self.names if n.endswith(suffix))


def job(kind: str, design: dict[str, Any], timeout: int = 300, **upstream: Any) -> Run:
    """upstream: node name with '_' for '.', e.g. eda_pcb=<Run or folder>"""
    w = Path(tempfile.mkdtemp(prefix="mwt-"))
    (w / "files").mkdir()
    (w / "tmp").mkdir()
    (w / "files/design.json").write_text(json.dumps(design))
    for node, src in upstream.items():
        shutil.copytree(src.dir if isinstance(src, Run) else src, w / "files" / node.replace("_", ".", 1))
    (w / "request.json").write_text(json.dumps({"kind": kind, "params": {}, "timeoutS": timeout}))
    env = {**os.environ, "HOME": str(w / "tmp"), "TMPDIR": str(w / "tmp"), "MW_EDA_LIB": str(LIB), "PYTHONHASHSEED": "0", "SOURCE_DATE_EPOCH": "1735689600", "TZ": "UTC"}
    p = subprocess.run([sys.executable, "-m", "mw_eda.handler", str(w)], cwd=w / "tmp", env=env, capture_output=True, text=True, timeout=timeout)
    part = w / "result.partial.json"
    if p.returncode or not part.exists():
        raise AssertionError(f"{kind} crashed ({p.returncode}):\n{p.stderr[-3000:]}")
    shutil.rmtree(w / "tmp", ignore_errors=True)
    result = json.loads(part.read_text())
    for o in result["outputs"]:
        assert (w / "out" / o["name"]).is_file(), f"{o['name']} declared but not written"
    return Run(w / "out", result)


def edited(board: Run, change: Callable[[str], str]) -> Path:
    """Copy of a board job's outputs with the board file changed."""
    d = Path(tempfile.mkdtemp(prefix="mwe-"))
    for n in board.names:
        if n.endswith((".kicad_pcb", ".kicad_pro")):
            shutil.copyfile(board.dir / n, d / n)
    f = next(d.glob("*.kicad_pcb"))
    before = f.read_text(encoding="utf-8")
    after = change(before)
    assert after != before, "the edit changed nothing"
    f.write_text(after, encoding="utf-8")
    return d


def blocks(text: str, head: str, depth: int = 1) -> list[tuple[int, int]]:
    """Spans of top-level items such as '(segment' in a KiCad file."""
    out, i = [], 0
    mark = "\n" + "\t" * depth + "(" + head
    while (i := text.find(mark, i)) >= 0:
        end = text.index("\n" + "\t" * depth + ")", i + 1) + depth + 2
        out.append((i, end))
        i = end
    return out


def insert(text: str, item: str) -> str:
    end = text.rstrip().rindex(")")
    return text[:end] + item + "\n)\n"
