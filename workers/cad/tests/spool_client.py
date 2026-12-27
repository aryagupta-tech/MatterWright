"""Submits jobs to a running worker through the spool folder, as the orchestrator does."""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
import time
from pathlib import Path

import designs

SPOOL = Path("/spool")


def submit(job: str, kind: str, design: dict, upstream: Path | None = None) -> tuple[dict, float]:
    stage = SPOOL / "tmp" / job
    shutil.rmtree(stage, ignore_errors=True)
    (stage / "files").mkdir(parents=True)
    (stage / "files/design.json").write_text(json.dumps(design))
    if upstream:
        shutil.copytree(upstream, stage / "files/cad.enclosure")
    files = [{"name": str(p.relative_to(stage / "files")), "sha256": hashlib.sha256(p.read_bytes()).hexdigest(), "size": p.stat().st_size} for p in sorted((stage / "files").rglob("*")) if p.is_file()]
    (stage / "request.json").write_text(json.dumps({"protocol": "mw-engine/1", "jobId": job, "kind": kind, "inputKey": "test", "timeoutS": 300, "params": {}, "files": files}))
    t = time.monotonic()
    stage.rename(SPOOL / "in" / job)
    out = SPOOL / "out" / job
    while not out.exists():
        if time.monotonic() - t > 320:
            sys.exit(f"{job}: no result")
        time.sleep(0.1)
    return json.loads((out / "result.json").read_text()), time.monotonic() - t


def peak(result: dict) -> str:
    # The worker can only attribute a peak to a job when it sets a new high.
    return f"peak {result['peakRssMb']:.0f} MB" if "peakRssMb" in result else "peak unavailable"


def main() -> None:
    while not (SPOOL / "alive").exists():
        time.sleep(0.2)
    bad = 0
    for name, style in (("desk", "soft"), ("monitor", "crisp"), ("large", "wedge"), ("desk", "tray"), ("monitor", "ribbed")):
        design = designs.DESIGNS[name](**designs.STYLES[style])
        made, s1 = submit(f"cad-{name}-{style}", "cad.enclosure", design)
        assert made["status"] == "succeeded", made
        print(f"{name}/{style}  cad.enclosure    {s1:5.1f} s  {peak(made)}  {made['tools']}")
        for o in made["outputs"]:
            print(f"    {o['name']:22} {o['mediaType']:20} {o['size'] / 1024:8.0f} KB")
        checked, s2 = submit(f"verify-{name}-{style}", "verify.geometry", design, SPOOL / "out" / f"cad-{name}-{style}" / "files")
        assert checked["status"] == "succeeded", checked
        print(f"{name}/{style}  verify.geometry  {s2:5.1f} s  {peak(checked)}")
        for c in checked["checks"]:
            print(f"    {c['result']:8} {c['checkId']}")
            bad += c["result"] != "PASS"
        assert len(checked["checks"]) == 8
    refused, _ = submit("cad-provisional-fixture", "cad.enclosure", designs.BASE)
    assert refused["status"] == "failed" and refused["error"]["code"] not in ("engine_crash", "out_of_memory"), refused
    print("provisional fixture refused:", refused["error"]["code"], "-", refused["error"]["message"])
    unknown, _ = submit("cad-unknown-kind", "cad.nothing", designs.BASE)
    assert unknown["error"]["code"] == "unsupported_kind"
    sys.exit(f"{bad} checks did not pass" if bad else 0)


if __name__ == "__main__":
    main()
