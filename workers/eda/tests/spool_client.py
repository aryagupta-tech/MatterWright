"""Submits every job kind to a running worker through the spool and checks the answers. Runs on the host."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tests import designs  # noqa: E402

SPOOL = Path(sys.argv[1])
CHECKS = {"verify.erc": ["sch.erc"], "verify.drc": ["pcb.drc", "pcb.unconnected", "pcb.parity"], "verify.netlist": ["pcb.copper_connectivity", "pcb.shorts", "pcb.components"], "sim.electrical": ["sim.i2c_rise", "sim.led_current", "sim.button_settle"]}


def submit(kind: str, design: dict, upstream: dict[str, Path], timeout: int = 300) -> tuple[dict, Path]:
    jid = f"t-{uuid.uuid4().hex[:12]}"
    tmp = SPOOL / "tmp" / jid
    (tmp / "files").mkdir(parents=True)
    (tmp / "files/design.json").write_text(json.dumps(design))
    for node, folder in upstream.items():
        shutil.copytree(folder, tmp / "files" / node)
    files = [{"name": str(p.relative_to(tmp / "files")), "sha256": hashlib.sha256(p.read_bytes()).hexdigest(), "size": p.stat().st_size} for p in sorted((tmp / "files").rglob("*")) if p.is_file()]
    (tmp / "request.json").write_text(json.dumps({"protocol": "mw-engine/1", "jobId": jid, "kind": kind, "inputKey": "test", "timeoutS": timeout, "params": {}, "files": files}))
    for p in [tmp, *tmp.rglob("*")]:
        os.chmod(p, 0o777 if p.is_dir() else 0o666)
    tmp.rename(SPOOL / "in" / jid)
    end = time.monotonic() + timeout + 30
    while not (SPOOL / "out" / jid / "result.json").exists():
        if time.monotonic() > end:
            raise SystemExit(f"{kind}: no answer from the worker")
        time.sleep(0.1)
    return json.loads((SPOOL / "out" / jid / "result.json").read_text()), SPOOL / "out" / jid / "files"


def main() -> None:
    end = time.monotonic() + 60
    while not (SPOOL / "alive").exists():
        if time.monotonic() > end:
            raise SystemExit("the worker did not start")
        time.sleep(0.2)
    bad = 0
    print(f"{'design':<9} {'kind':<15} {'status':<10} {'s':>6} {'peak MB':>8}  checks")
    for name in ("desk", "monitor"):
        d, up = designs.ALL[name](), {}
        for kind, needs in (("eda.schematic", []), ("verify.erc", ["eda.schematic"]), ("eda.pcb", ["eda.schematic"]), ("verify.drc", ["eda.schematic", "eda.pcb"]), ("verify.netlist", ["eda.pcb"]), ("eda.fab", ["eda.pcb"]), ("sim.electrical", [])):
            t = time.monotonic()
            r, files = submit(kind, d, {n: up[n] for n in needs})
            took = time.monotonic() - t
            got = {c["checkId"]: c["result"] for c in r["checks"]}
            ok = r["status"] == "succeeded" and sorted(got) == sorted(CHECKS.get(kind, [])) and set(got.values()) <= {"PASS", "NOT_RUN"} and bool(r["tools"])
            ok = ok and all(hashlib.sha256((files / o["name"]).read_bytes()).hexdigest() == o["sha256"] for o in r["outputs"])
            bad += not ok
            up[kind] = files
            print(f"{name:<9} {kind:<15} {r['status']:<10} {took:>6.1f} {r.get('peakRssMb', 0):>8.0f}  {' '.join(f'{k}={v}' for k, v in got.items())}{'' if ok else '  <-- ' + json.dumps(r.get('error'))}")
    r, _ = submit("eda.unknown", designs.desk(), {})
    bad += (r.get("error") or {}).get("code") != "unsupported_kind"
    print("spool run:", "failed" if bad else "passed")
    raise SystemExit(bool(bad))


if __name__ == "__main__":
    main()
