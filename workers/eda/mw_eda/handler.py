"""Entry point: python -m mw_eda.handler <workdir>. One function per job kind."""
from __future__ import annotations

from mw_engine import Job, main


def _lazy(module: str, fn: str):
    def call(job: Job) -> None:
        import importlib
        getattr(importlib.import_module(f"mw_eda.{module}"), fn)(job)
    return call


HANDLERS = {
    "eda.schematic": _lazy("gen.jobs", "schematic"),
    "eda.pcb": _lazy("gen.jobs", "pcb"),
    "eda.fab": _lazy("gen.fab", "fab"),
    "verify.erc": _lazy("verify.erc", "erc"),
    "verify.drc": _lazy("verify.drc", "drc"),
    "verify.netlist": _lazy("verify.netlist", "netlist"),
    "sim.electrical": _lazy("sim.electrical", "electrical"),
}

if __name__ == "__main__":
    main(HANDLERS)
