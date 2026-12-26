"""Engine runner shared by every worker container.

Watches a spool directory, claims one job at a time, runs the engine's handler
in a fresh resource-limited subprocess, and publishes the result atomically.
The container has no network, a read-only root and no credentials. See
packages/ir/src/engine-protocol.ts for the contract.

Usage: python runner.py <python-module-with-main>   (e.g. mw_eda.handler)
The handler process is started as:  python -m <module> <workdir>
It reads request.json and files/, writes result.partial.json and outputs in out/.
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
import resource
import shutil
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

PROTOCOL = "mw-engine/1"
SPOOL = Path(os.environ.get("MW_SPOOL", "/spool"))
SCRATCH = Path(os.environ.get("MW_SCRATCH", "/tmp"))
MEM_MB = int(os.environ.get("MW_JOB_MEM_MB", "0"))          # RLIMIT_AS; 0 = rely on the cgroup limit (JVM, V8)
FILE_MB = int(os.environ.get("MW_JOB_FILE_MB", "128"))
OUT_MB = int(os.environ.get("MW_JOB_OUTPUT_MB", "256"))
MAX_ATTEMPTS = 2
SAFE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*){0,4}$")
JOB = re.compile(r"^[a-z0-9-]{8,64}$")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path: Path, value: object) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value))
    tmp.rename(path)


def limits(timeout: int):
    def apply() -> None:
        os.setsid()
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_MB << 20, FILE_MB << 20))
        resource.setrlimit(resource.RLIMIT_CPU, (timeout * 4, timeout * 4 + 5))
        if MEM_MB:
            resource.setrlimit(resource.RLIMIT_AS, (MEM_MB << 20, MEM_MB << 20))
    return apply


def kill(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()


def publish(job: str, work: Path, result: dict) -> None:
    """Copy declared outputs only, hash them, and rename the folder into place."""
    staging = SPOOL / "tmp" / f"out-{job}"
    shutil.rmtree(staging, ignore_errors=True)
    (staging / "files").mkdir(parents=True)
    outputs, total = [], 0
    for item in result.get("outputs", []):
        name = item["name"]
        src = work / "out" / name
        if not SAFE.match(name) or src.is_symlink() or not src.is_file() or not src.resolve().is_relative_to((work / "out").resolve()):
            result.update(status="failed", error={"code": "bad_output", "message": f"declared output {name!r} is missing or unsafe"})
            continue
        size = src.stat().st_size
        total += size
        if total > OUT_MB << 20:
            result.update(status="failed", error={"code": "output_too_large", "message": f"outputs exceed {OUT_MB} MB"})
            break
        dst = staging / "files" / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        media = item.get("mediaType") or mimetypes.guess_type(name)[0] or "application/octet-stream"
        outputs.append({"name": name, "kind": item["kind"], "mediaType": media, "sha256": sha256(dst), "size": size})
    result["outputs"] = outputs
    write_json(staging / "result.json", result)
    target = SPOOL / "out" / job
    shutil.rmtree(target, ignore_errors=True)
    staging.rename(target)


def run(module: str, job: str) -> None:
    work = SPOOL / "work" / job
    base = {"protocol": PROTOCOL, "jobId": job, "status": "failed", "tools": [], "outputs": [], "metrics": {}, "checks": [], "startedAt": now(), "logTail": ""}
    try:
        req = json.loads((work / "request.json").read_text())
        assert req["protocol"] == PROTOCOL and req["jobId"] == job
        for f in req["files"]:
            p = work / "files" / f["name"]
            if not SAFE.match(f["name"]) or p.is_symlink() or sha256(p) != f["sha256"]:
                raise ValueError(f"input {f['name']!r} failed its hash check")
    except Exception as e:  # malformed request: report, never crash the loop
        publish(job, work, {**base, "error": {"code": "bad_request", "message": str(e)[:500]}, "finishedAt": now()})
        return

    (work / "out").mkdir(exist_ok=True)
    scratch = SCRATCH / job
    shutil.rmtree(scratch, ignore_errors=True)
    scratch.mkdir(parents=True)
    # Minimal environment: nothing from the container's own environment leaks in.
    env = {"PATH": os.environ["PATH"], "HOME": str(scratch), "TMPDIR": str(scratch), "LANG": "C.UTF-8", "PYTHONPATH": os.environ.get("PYTHONPATH", ""),
           "PYTHONDONTWRITEBYTECODE": "1", "PYTHONHASHSEED": "0", "SOURCE_DATE_EPOCH": "1735689600", "TZ": "UTC"}
    env.update({k[7:]: v for k, v in os.environ.items() if k.startswith("MW_ENV_")})
    log = work / "log.txt"
    cancel = SPOOL / "cancel" / job
    started = time.monotonic()
    error = None
    peak_before = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    with log.open("wb") as out:
        proc = subprocess.Popen([sys.executable, "-m", module, str(work)], cwd=scratch, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, preexec_fn=limits(req["timeoutS"]))
        while proc.poll() is None:
            (work / "heartbeat").touch()
            if cancel.exists():
                kill(proc)
                error = {"code": "cancelled", "message": "Cancelled by request"}
            elif time.monotonic() - started > req["timeoutS"]:
                kill(proc)
                error = {"code": "timeout", "message": f"Exceeded the {req['timeoutS']} s limit"}
            time.sleep(0.1)
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # stray grandchildren
    except (ProcessLookupError, PermissionError):
        pass
    cancel.unlink(missing_ok=True)
    tail = log.read_bytes()[-8000:].decode("utf-8", "replace")
    partial = work / "result.partial.json"
    if error is None and proc.returncode == 0 and partial.exists():
        result = {**base, **json.loads(partial.read_text())}
    else:
        if error is None:
            oom = proc.returncode == -signal.SIGKILL
            error = {"code": "out_of_memory" if oom else "engine_crash", "message": "Killed, most likely by the memory limit" if oom else f"Engine exited with code {proc.returncode}", "detail": tail[-3000:]}
        result = {**base, "error": error}
    result.update(protocol=PROTOCOL, jobId=job, startedAt=base["startedAt"], finishedAt=now(), logTail=tail[-4000:])
    # The kernel reports the largest child so far, so it is this job's figure only when it rose.
    peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    if peak > peak_before:
        result["peakRssMb"] = round(peak / 1024, 1)
    publish(job, work, result)
    shutil.rmtree(scratch, ignore_errors=True)


def recover() -> None:
    """After a restart, requeue interrupted jobs a bounded number of times."""
    for work in sorted((SPOOL / "work").iterdir()):
        marker = work / "attempts"
        attempts = int(marker.read_text()) if marker.exists() else 1
        if attempts >= MAX_ATTEMPTS:
            publish(work.name, work, {"protocol": PROTOCOL, "jobId": work.name, "status": "failed", "tools": [], "outputs": [], "metrics": {}, "checks": [], "startedAt": now(), "finishedAt": now(), "logTail": "",
                                      "error": {"code": "interrupted", "message": f"Worker stopped {attempts} times while running this job"}})
            shutil.rmtree(work, ignore_errors=True)
            continue
        for leftover in ("out", "log.txt", "result.partial.json", "progress.jsonl", "heartbeat"):
            p = work / leftover
            shutil.rmtree(p, ignore_errors=True) if p.is_dir() else p.unlink(missing_ok=True)
        marker.write_text(str(attempts + 1))
        work.rename(SPOOL / "in" / work.name)
        print(json.dumps({"event": "requeued", "job": work.name, "attempt": attempts + 1}), flush=True)


def identity(module: str) -> str:
    """Digest of everything under the app directory: a changed engine invalidates cached results by itself."""
    h = hashlib.sha256(os.environ.get("MW_TOOLCHAIN", "").encode())
    root = Path(__file__).resolve().parent
    for p in sorted(q for q in root.rglob("*") if q.is_file() and "__pycache__" not in q.parts and "tests" not in q.parts):
        h.update(str(p.relative_to(root)).encode() + b"\0" + sha256(p).encode())
    return f"{module}@{h.hexdigest()[:16]}"


def main() -> None:
    module = sys.argv[1]
    for d in ("in", "work", "out", "cancel", "tmp"):
        (SPOOL / d).mkdir(parents=True, exist_ok=True)
    write_json(SPOOL / "engine.json", {"engine": module, "version": identity(module), "startedAt": now()})
    recover()
    stop = False

    def on_term(*_: object) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, on_term)
    print(json.dumps({"event": "ready", "module": module}), flush=True)
    while not stop:
        (SPOOL / "alive").touch()
        jobs = sorted((p for p in (SPOOL / "in").iterdir() if JOB.match(p.name)), key=lambda p: p.stat().st_mtime)
        if not jobs:
            time.sleep(0.2)
            continue
        job = jobs[0].name
        try:
            jobs[0].rename(SPOOL / "work" / job)
        except FileNotFoundError:
            continue
        t = time.monotonic()
        run(module, job)
        shutil.rmtree(SPOOL / "work" / job, ignore_errors=True)
        print(json.dumps({"event": "done", "job": job, "seconds": round(time.monotonic() - t, 1)}), flush=True)


if __name__ == "__main__":
    main()
