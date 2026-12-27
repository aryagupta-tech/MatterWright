"""Case styles: real geometry, at every size, with the walls and clearances the checks ask for."""
from __future__ import annotations

import json
import re

import designs
import numpy as np
import pytest
from conftest import run_job
from mw_engine import EngineError

from mw_cad import enclosure, layout, styles

ALL = list(designs.STYLES)
PETG = {"id": "fdm-petg", "minWallMm": 1.6, "minFeatureMm": 0.8, "maxPartMm": [220, 220, 220], "source": "synthetic"}
MJF = {"id": "mjf-pa12", "minWallMm": 1.2, "minFeatureMm": 0.6, "maxPartMm": [360, 270, 360], "source": "synthetic"}
# Limits of the design format: thinnest and thickest wall, least (with a screw head in the floor) and most space below the board, sharpest and roundest corners, most tilt.
EXTREMES = {
    "thin": dict(wallMm=1.2, underBoardMm=4, cornerRadiusMm=0.5, process=MJF),
    "thin-round": dict(wallMm=1.6, underBoardMm=5, cornerRadiusMm=20, process=PETG),
    "thick": dict(wallMm=5, underBoardMm=12, cornerRadiusMm=12, process=PETG),
}


def with_style(name: str, style: str, **more) -> dict:
    process = more.pop("process", None)
    d = designs.DESIGNS[name](**{**designs.STYLES[style], **more})
    if process:
        d["mechanical"]["process"] = process
        d["mechanical"]["fastener"]["lengthMm"] = more.get("screw", d["mechanical"]["fastener"]["lengthMm"])
    return d


def failures(checks: dict) -> dict:
    return {k: v["findings"] or v["result"] for k, v in checks.items() if v["result"] != "PASS"}


@pytest.mark.parametrize("style", ALL)
@pytest.mark.parametrize("name", ["tiny", "large"])
def test_smallest_and_largest(tmp_path, verify, name, style):
    d = with_style(name, style)
    job = run_job(tmp_path / "job", "cad.enclosure", d)
    assert failures(verify(d, job.out)) == {}
    assert not [n for n in json.loads((job.out / "geometry.json").read_text())["notes"] if "geometry kernel" in n]


@pytest.mark.parametrize("style", ALL)
@pytest.mark.parametrize("limit", EXTREMES)
def test_ends_of_every_setting(tmp_path, verify, limit, style):
    d = with_style("tiny" if limit == "thin" else "monitor", style, **EXTREMES[limit], tiltDeg=15 if style == "wedge" else 0)
    try:
        job = run_job(tmp_path / "job", "cad.enclosure", d)
    except EngineError as e:
        assert e.code in ("fastener_too_short", "fastener_too_long")        # another screw is the answer, and the message says which
        d["mechanical"]["fastener"]["lengthMm"] = int(re.search(r"at (?:least|most) (\d+)", e.message)[1])
        job = run_job(tmp_path / "job", "cad.enclosure", d)
    assert failures(verify(d, job.out)) == {}


def test_a_style_changes_only_the_skin():
    """Board, connector, screws, openings and outside size are the same whichever shape a person picks."""
    seen = []
    for style in ALL:
        p = layout.plan(with_style("desk", style, cornerRadiusMm=6, tiltDeg=0))
        seen.append((p.plane, p.floor, p.outer, p.c, p.seat, p.grip, [(q.x, q.y, q.z, q.open_w, q.open_h) for q in p.ports], [s for q in p.cuts for s in q.shapes], p.caps))
    assert all(s == seen[0] for s in seen)
    assert len({(p.look.edge, p.seam, p.look.style.fluted) for p in (layout.plan(with_style("desk", s, cornerRadiusMm=6)) for s in ALL)}) == len(ALL)


@pytest.mark.parametrize("style", ALL)
@pytest.mark.parametrize("wall", [1.6, 2.4, 3.6])
def test_inside_of_the_edge_keeps_the_wall(style, wall):
    p = layout.plan(with_style("monitor", style, wallMm=wall, cornerRadiusMm=8))
    w, look = p.wall, p.look
    a = look.inner_edge(w)
    # Walk along the inside of the edge and measure to the outside.
    if look.style.round:
        inner = [(w + a - a * np.sin(t), w + a - a * np.cos(t)) for t in np.linspace(0, np.pi / 2, 9)]
    else:
        inner = [(w + a * k, w + a * (1 - k)) for k in np.linspace(0, 1, 9)]
    assert min(styles.depth_in(look.edge, look.style.round, d, below) for d, below in inner) >= w - 1e-6


def test_wall_grows_when_grooves_would_thin_it():
    style = "ribbed"
    p = layout.plan(with_style("monitor", style, wallMm=1.6))
    assert p.wall == pytest.approx(1.6 + styles.FLUTE) and any("Wall raised from 1.6 to 2.4 mm" in n for n in p.notes)
    assert layout.plan(with_style("monitor", style, wallMm=3)).wall == 3


@pytest.mark.parametrize("style", ["soft", "crisp", "tray", "ribbed"])
def test_kernel_refusal_steps_down_in_a_fixed_order(monkeypatch, style):
    p = layout.plan(with_style("tiny", style))
    planned, real, tried = p.look.edge, enclosure._top, []

    def fussy(plan, edge):
        tried.append(edge)
        if edge > planned * 0.6:
            raise RuntimeError("the kernel gave up")
        return real(plan, edge)
    monkeypatch.setattr(enclosure, "_top", fussy)
    top, base = enclosure.build(p)
    assert [round(e / planned, 2) for e in tried] == [1.0, 0.75, 0.5]
    assert top.isValid() and base.isValid()
    assert p.look.edge == tried[-1] and any("built at 50%" in n for n in p.notes)


@pytest.mark.parametrize("r", [3, 6, 8, 12])
@pytest.mark.parametrize("style", ALL)
def test_inside_corner_clears_the_board(style, r):
    """The planned corner keeps the asked-for air, measured on the outline that is really built."""
    p = layout.plan(with_style("desk", style, cornerRadiusMm=r, boardClearanceMm=0.8))
    cx, cy = p.center
    inside = enclosure.outline(cx, cy, p.outer[0] - 2 * p.wall, p.outer[1] - 2 * p.wall, p.r_in, 0, p.look.eased)
    board = enclosure.outline(cx, cy, p.W, p.H, p.board_r, 0, False)
    assert inside.distance(board) >= 0.8 - 1e-3


def test_tray_wraps_the_sides_in_the_base_colour(built):
    d, out = built("monitor", "tray")
    g = json.loads((out / "geometry.json").read_text())
    assert g["stack"]["seamZ"] > 0 > g["stack"]["undersideFrontZ"]       # the base passes the board; other styles meet below it
    assert layout.plan(with_style("monitor", "soft")).seam < -d["board"]["thicknessMm"]


def test_screen_frame_slopes_down_to_the_module():
    p = layout.plan(designs.monitor())
    c = next(c for c in p.cuts if c.purpose == "screen")
    assert c.funnel or c.recess


def test_style_ids_match_the_shared_table():
    assert set(styles.STYLES) == set(ALL)
