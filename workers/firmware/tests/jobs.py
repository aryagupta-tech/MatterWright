"""Runs jobs in two ways: through the spool of the hardened worker, and directly for tests that need a changed runtime."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

SPOOL = Path(os.environ.get("MW_SPOOL", "/spool"))
KEEP = SPOOL / "keep"
TIMES: list[str] = []


class Result:
    def __init__(self, files: Path, doc: dict[str, Any]) -> None:
        self.files, self.doc = files, doc
        self.checks = {c["checkId"]: c for c in doc["checks"]}

    def outcome(self) -> dict[str, str]:
        return {k: c["result"] for k, c in self.checks.items()}

    def why(self) -> str:
        return json.dumps({"error": self.doc.get("error"), "findings": {k: [f["message"] for f in c.get("findings", [])] for k, c in self.checks.items()}}, indent=1)

    def failed(self) -> set[str]:
        return {k for k, c in self.checks.items() if c["result"] == "FAIL"}


def stage(folder: Path, kind: str, design: dict[str, Any], uf2: bytes | None, timeout: int) -> None:
    files = {"design.json": json.dumps(design).encode(), **({"fw.build/firmware.uf2": uf2} if uf2 is not None else {})}
    for name, data in files.items():
        (folder / "files" / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / "files" / name).write_bytes(data)
    (folder / "request.json").write_text(json.dumps({
        "protocol": "mw-engine/1", "jobId": folder.name, "kind": kind, "inputKey": "test", "timeoutS": timeout, "params": {},
        "files": [{"name": n, "sha256": hashlib.sha256(b).hexdigest(), "size": len(b)} for n, b in files.items()],
    }))


def spool(kind: str, design: dict[str, Any], uf2: bytes | None = None, *, label: str = "", timeout: int = 240) -> Result:
    job = f"t-{uuid.uuid4()}"
    stage(SPOOL / "tmp" / job, kind, design, uf2, timeout)
    began = time.monotonic()
    (SPOOL / "tmp" / job).rename(SPOOL / "in" / job)
    out = SPOOL / "out" / job
    while not out.exists():
        if time.monotonic() - began > timeout + 30:
            raise AssertionError(f"{kind} gave no result")
        time.sleep(0.1)
    doc = json.loads((out / "result.json").read_text())
    for o in doc["outputs"]:
        assert hashlib.sha256((out / "files" / o["name"]).read_bytes()).hexdigest() == o["sha256"], o["name"]
    if label:
        TIMES.append(f"{label:<14} {kind:<16} {doc['status']:<10} {time.monotonic() - began:5.1f} s   largest process {doc.get('peakRssMb')} MB")
        shutil.copytree(out / "files", KEEP / label / kind, dirs_exist_ok=True)
        (KEEP / label / kind / "result.json").write_text(json.dumps(doc, indent=1))
    return Result(out / "files", doc)


def direct(kind: str, design: dict[str, Any], uf2: bytes | None = None, runtime: Path | None = None) -> Result:
    folder = Path(tempfile.mkdtemp(prefix="direct-"))
    stage(folder, kind, design, uf2, 240)
    (folder / "scratch").mkdir()
    env = {**os.environ, "HOME": str(folder / "scratch"), "SOURCE_DATE_EPOCH": "1735689600", **({"MW_RUNTIME": str(runtime)} if runtime else {})}
    p = subprocess.run([sys.executable, "-m", "mw_fw.handler", str(folder)], cwd=folder / "scratch", env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    shutil.rmtree(folder / "scratch")
    assert p.returncode == 0, p.stdout[-3000:]
    return Result(folder / "out", json.loads((folder / "result.partial.json").read_text()))


def broken_runtime(file: str, old: str, new: str) -> Path:
    """A copy of the C runtime with one deliberate mistake."""
    target = Path(tempfile.mkdtemp(prefix="runtime-")) / "runtime"
    shutil.copytree("/app/workers/firmware/runtime", target)
    text = (target / "src" / file).read_text()
    assert text.count(old) == 1, f"{old!r} occurs {text.count(old)} times in {file}"
    (target / "src" / file).write_text(text.replace(old, new))
    return target
