"""Entry point: python -m mw_cad.handler <workdir>"""
from __future__ import annotations

from mw_engine import Job, main


def enclosure(job: Job) -> None:
    from .generate import run
    run(job)


def geometry(job: Job) -> None:
    from .verify import run        # deliberately shares no code with the generator
    run(job)


if __name__ == "__main__":
    main({"cad.enclosure": enclosure, "verify.geometry": geometry})
