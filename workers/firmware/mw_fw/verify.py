"""verify.firmware: run the compiled UF2 in the emulator.

The checks live in workers/firmware/verify and derive what to expect from the
design's nets and bindings. Nothing from the generator is imported there.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from mw_engine import EngineError, Job

SCRIPT = Path("/app/workers/firmware/verify/main.ts")


def verify(job: Job) -> None:
    uf2 = job.upstream("fw.build", "firmware.uf2")
    results = Path.cwd() / "results"
    results.mkdir()
    job.progress(5, "starting the emulator")
    env = {"PATH": os.environ["PATH"], "HOME": str(Path.cwd()), "LANG": "C.UTF-8", "NODE_OPTIONS": "--max-old-space-size=700"}
    proc = subprocess.Popen(["node", str(SCRIPT), str(job.files / "design.json"), str(uf2), str(results)], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    assert proc.stdout
    tail: list[str] = []
    for line in proc.stdout:
        if line.startswith("progress "):
            _, pct, message = line.rstrip("\n").split(" ", 2)
            job.progress(int(pct), message)
        else:
            print(line, end="", flush=True)
            tail = [*tail[-60:], line]
    if proc.wait() != 0:
        raise EngineError("emulator_failed", "The emulator stopped before the checks were done", "".join(tail))

    doc = json.loads((results / "results.json").read_text())
    kinds = {".png": ("oled-screenshot", "image/png"), ".json": ("emulation-trace", "application/json")}
    for name in doc["files"]:
        kind, media = kinds[Path(name).suffix]
        shutil.copyfile(results / name, job.output(name, kind, media))
    for c in doc["checks"]:
        job.check(c.pop("checkId"), c.pop("title"), c.pop("result"), c.pop("method"), c.pop("explanation"), **c)
    for t in doc["tools"]:
        job.tool(t["name"], t["version"])
    job.metrics.update(doc["metrics"])
