from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path
from typing import Any, Callable

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from designs import DESIGNS, STYLES  # noqa: E402
from mw_engine import Job  # noqa: E402

_cache: dict[tuple[str, str], tuple[dict[str, Any], Path]] = {}


def run_job(root: Path, kind: str, design: dict[str, Any], upstream: Path | None = None) -> Job:
    shutil.rmtree(root, ignore_errors=True)
    (root / "files").mkdir(parents=True)
    (root / "files/design.json").write_text(json.dumps(design))
    (root / "request.json").write_text(json.dumps({"kind": kind}))
    if upstream:
        shutil.copytree(upstream, root / "files/cad.enclosure")
    job = Job(str(root))
    if kind == "cad.enclosure":
        from mw_cad.generate import run
    else:
        from mw_cad.verify import run
    run(job)
    return job


@pytest.fixture(scope="session")
def built(tmp_path_factory: pytest.TempPathFactory) -> Callable[[str, str], tuple[dict[str, Any], Path]]:
    """(design, output folder) of a generated enclosure, built once per session."""
    def get(name: str, style: str) -> tuple[dict[str, Any], Path]:
        if (name, style) not in _cache:
            design = DESIGNS[name](**STYLES[style])
            job = run_job(tmp_path_factory.mktemp(f"{name}-{style}") / "job", "cad.enclosure", design)
            _cache[name, style] = design, job.out
        return _cache[name, style]
    return get


@pytest.fixture
def verify(tmp_path: Path) -> Callable[..., dict[str, dict[str, Any]]]:
    def go(design: dict[str, Any], out: Path) -> dict[str, dict[str, Any]]:
        job = run_job(tmp_path / "verify", "verify.geometry", design, out)
        return {c["checkId"]: c for c in job.checks}
    return go
