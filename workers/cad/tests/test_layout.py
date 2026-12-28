"""Coordinate handling and height rules. No geometry kernel needed."""
from __future__ import annotations

import copy

import designs
import pytest
from mw_engine import EngineError

from mw_cad import layout
from mw_cad.verify import on_board

# A footprint point 3 mm right of and 1 mm above the anchor (y down: -1), anchor at (10, 20).
# KiCad turns counter-clockwise on screen: right -> up -> left -> down.
ROTATED = {0: (13.0, -19.0), 90: (9.0, -17.0), 180: (7.0, -21.0), 270: (11.0, -23.0)}


@pytest.mark.parametrize("rot,want", ROTATED.items())
def test_rotation_matches_kicad(rot, want):
    pl = {"x": 10, "y": 20, "rotation": rot}
    assert layout.to_mech(pl, 3, -1) == pytest.approx(want)
    assert tuple(on_board(pl, 3, -1)) == pytest.approx(want)        # the verifier's own transform agrees


@pytest.mark.parametrize("rot", [0, 37, 90, 145, 180, 270, 315])
def test_generator_and_verifier_transforms_agree(rot):
    pl = {"x": 31.5, "y": 12.25, "rotation": rot}
    for p in ((0, 0), (8.89, 24.13), (-2.54, 5.08)):
        assert tuple(on_board(pl, *p)) == pytest.approx(layout.to_mech(pl, *p), abs=1e-5)


@pytest.mark.parametrize("rot,w,h", [(0, 21, 51), (90, 51, 21), (180, 21, 51), (270, 51, 21)])
def test_rectangles_swap_sides_at_right_angles(rot, w, h):
    s = layout.place({"x": 0, "y": 0, "rotation": rot}, {"x": 0, "y": 0, "w": 21, "h": 51})
    assert (s.w, s.h, s.rot) == (w, h, 0)


@pytest.mark.parametrize("rot,side,at", [(0, "rear", (40, 1)), (90, "left", (1, 30)), (180, "front", (40, 59)), (270, "right", (79, 30))])
def test_connector_side_follows_rotation(rot, side, at):
    d = designs.make(80, 60, [("U1", "xiao-rp2040", 40, 30, rot, "XIAO")])
    e = d["parts"]["xiao-rp2040"]["mechanical"]["edgeConnector"]
    pl = d["board"]["placements"][0]
    mx, my = layout.to_mech(pl, e["x"], e["y"])
    pl["x"], pl["y"] = round(pl["x"] + at[0] - mx, 4), round(pl["y"] + at[1] + my, 4)
    port = layout.plan(d).ports[0]
    assert port.side == side
    assert port.inset == pytest.approx(1.0, abs=1e-3)


def test_plane_clears_every_part():
    p = layout.plan(designs.desk())
    assert p.key_mode == "well"
    for i in p.items:
        if i.role in ("module", "other", "vent"):
            assert i.body_z + layout.GAP <= p.under + 1e-6
    lows = [b.z for b in p.bounds if b.kind == "min"]
    highs = [b.z for b in p.bounds if b.kind == "max"]
    assert max(lows) - 1e-6 <= p.plane <= min(highs) + 1e-6


@pytest.mark.parametrize("style", designs.STYLES)
def test_light_sensor_and_buzzer_stay_under_the_plate_with_an_opening_over_each(style):
    d = designs.room_display(**designs.STYLES[style])
    p = layout.plan(d)
    items = {i.ref: i for i in p.items}
    assert items["U3"].role == "window" and items["BZ1"].role == "vent"
    for ref in ("U3", "BZ1"):
        assert items[ref].body_z + layout.GAP <= p.under + 1e-6
    window, = [c for c in p.cuts if c.refs == ["U3"]]
    want = d["parts"]["adafruit-bh1750-4681"]["mechanical"]["panelOpening"]
    assert window.purpose == "light" and len(window.shapes) == 1
    hole = window.shapes[0]
    at = next(x for x in d["board"]["placements"] if x["ref"] == "U3")
    assert (hole.x, hole.y) == pytest.approx(layout.to_mech(at, want["x"], want["y"]))
    assert hole.w == pytest.approx(want["w"] + 2 * d["mechanical"]["openingClearanceMm"])      # over the chip only, not the whole module
    sound, = [c for c in p.cuts if c.refs == ["BZ1"]]
    assert sound.purpose == "vent" and len(sound.shapes) % 2 == 1      # one slot runs over the sound hole


def test_the_plate_rises_for_a_tall_light_sensor_module():
    d = designs.room_display()
    d["parts"]["adafruit-bh1750-4681"]["mechanical"]["body"]["z"] = 12
    p = layout.plan(d)
    assert p.under >= 12 + layout.GAP - 1e-6
    assert any(b.ref == "U3" and b.kind == "min" for b in p.bounds)


def test_caps_hover_over_a_low_plate_when_nothing_is_taller():
    d = designs.keypad()
    d["parts"]["xiao-rp2040"]["mechanical"].pop("edgeConnector")
    d["parts"]["xiao-rp2040"]["mechanical"]["body"]["z"] = 1.0
    p = layout.plan(d)
    assert p.key_mode == "cover" and p.plane == 5.1                 # 2.5 mm screws need a hair more than the 5.0 mm panelZ of the part
    assert all(len(c.refs) == 1 for c in p.cuts if c.purpose == "keycap")


def test_infeasible_height_names_parts_and_numbers():
    d = designs.desk()
    d["parts"]["oled-096-i2c"]["mechanical"]["body"]["z"] = 17
    with pytest.raises(EngineError) as e:
        layout.plan(d)
    assert e.value.code == "infeasible_height"
    assert "DS1" in e.value.message and "SW1" in e.value.message and "15.1" in e.value.message        # a pressed keycap is the lower limit


def _broken(change, base=designs.monitor):
    d = copy.deepcopy(base())
    change(d)
    with pytest.raises(EngineError) as e:
        layout.plan(d)
    return e.value


def test_plain_errors():
    assert _broken(lambda d: d["board"].update(mountingHoles=[])).code == "no_mounting_holes"
    assert _broken(lambda d: d["mechanical"].update(wallMm=1.2)).code == "wall_too_thin"
    assert _broken(lambda d: d["mechanical"]["fastener"].update(lengthMm=4)).code == "fastener_too_short"
    assert _broken(lambda d: d["mechanical"]["fastener"].update(lengthMm=25)).code == "fastener_too_long"
    assert _broken(lambda d: d["board"]["placements"][0].update(side="bottom")).code == "unsupported_side"
    assert _broken(lambda d: d["board"]["placements"][0].update(y=30)).code == "connector_not_at_edge"
    e = _broken(lambda d: d["board"]["mountingHoles"][0].update(x=30, y=40))
    assert e.code == "boss_collision" and "DS1" in e.message


def test_the_provisional_fixture_is_refused_with_a_reason():
    with pytest.raises(EngineError) as e:
        layout.plan(designs.BASE)
    assert e.value.code in ("boss_collision", "infeasible_height", "openings_too_close", "opening_at_edge")
