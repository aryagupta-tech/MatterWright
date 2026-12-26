"""Small helper API for engine handlers."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Callable


class EngineError(Exception):
    def __init__(self, code: str, message: str, detail: str = "") -> None:
        super().__init__(message)
        self.code, self.message, self.detail = code, message, detail


class Job:
    def __init__(self, workdir: str) -> None:
        self.dir = Path(workdir)
        self.request: dict[str, Any] = json.loads((self.dir / "request.json").read_text())
        self.kind: str = self.request["kind"]
        self.params: dict[str, Any] = self.request.get("params", {})
        self.files = self.dir / "files"
        self.out = self.dir / "out"
        self.out.mkdir(exist_ok=True)
        self.outputs: list[dict[str, str]] = []
        self.checks: list[dict[str, Any]] = []
        self.metrics: dict[str, Any] = {}
        self.tools: list[dict[str, str]] = []

    @property
    def design(self) -> dict[str, Any]:
        return json.loads((self.files / "design.json").read_text())

    def upstream(self, node: str, name: str) -> Path:
        """Upstream artifacts are staged at files/<node>/<name>, e.g. files/eda.pcb/board.kicad_pcb"""
        p = self.files / node / name
        if not p.is_file():
            raise EngineError("missing_input", f"{node}/{name} was not provided")
        return p

    def progress(self, pct: int, message: str) -> None:
        with (self.dir / "progress.jsonl").open("a") as f:
            f.write(json.dumps({"pct": pct, "message": message}) + "\n")

    def tool(self, name: str, version: str) -> None:
        if {"name": name, "version": version} not in self.tools:
            self.tools.append({"name": name, "version": version})

    def output(self, name: str, kind: str, media: str = "") -> Path:
        p = self.out / name
        p.parent.mkdir(parents=True, exist_ok=True)
        self.outputs.append({"name": name, "kind": kind, **({"mediaType": media} if media else {})})
        return p

    def check(self, check_id: str, title: str, result: str, method: str, explanation: str, **extra: Any) -> None:
        assert result in ("PASS", "FAIL", "NOT_RUN", "UNSUPPORTED", "REVIEW_REQUIRED")
        self.checks.append({"checkId": check_id, "title": title, "result": result, "method": method, "explanation": explanation, **extra})

    def finish(self, status: str = "succeeded", error: dict[str, str] | None = None) -> None:
        doc: dict[str, Any] = {"status": status, "tools": self.tools, "outputs": self.outputs, "metrics": self.metrics, "checks": self.checks}
        if error:
            doc["error"] = error
        (self.dir / "result.partial.json").write_text(json.dumps(doc))


def main(handlers: dict[str, Callable[[Job], None]]) -> None:
    job = Job(sys.argv[1])
    handler = handlers.get(job.kind)
    try:
        if handler is None:
            raise EngineError("unsupported_kind", f"this engine does not implement {job.kind}")
        handler(job)
        job.finish()
    except EngineError as e:
        job.finish("failed", {"code": e.code, "message": e.message, "detail": e.detail[-4000:]})
