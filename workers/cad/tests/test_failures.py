"""Damaged enclosures must be caught by the verifier."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
import pytest

from mw_cad.kernel import cq
from mw_cad.mesh import tessellate, transformed, write_stl


@pytest.fixture
def damaged(built, tmp_path):
    design, src = built("desk", "crisp")
    out = tmp_path / "out"
    shutil.copytree(src, out)
    return json.loads(json.dumps(design)), out


def load(out: Path, name: str) -> cq.Shape:
    return cq.importers.importStep(str(out / f"enclosure-{name}.step")).val()


def store(out: Path, name: str, shape: cq.Shape) -> None:
    shape.exportStep(str(out / f"enclosure-{name}.step"))
    t = np.array(json.loads((out / "geometry.json").read_text())["print"][f"enclosure-{name}"]["boardToPrint"])
    write_stl(out / f"enclosure-{name}.stl", transformed(tessellate(shape, 0.04, 0.18), t), name)


def failed(checks) -> set[str]:
    return {k for k, v in checks.items() if v["result"] == "FAIL"}


def box(x, y, z, w, d, h) -> cq.Solid:
    return cq.Solid.makeBox(w, d, h, cq.Vector(x - w / 2, y - d / 2, z))


def test_undamaged_reference_passes(damaged, verify):
    design, out = damaged
    assert failed(verify(design, out)) == set()


def test_shell_moved_into_parts(damaged, verify):
    design, out = damaged
    store(out, "top", load(out, "top").translate(cq.Vector(0, 0, -5)))
    checks = verify(design, out)
    assert {"mech.interference", "mech.clearance"} <= failed(checks)
    assert "DS1" in {r for f in checks["mech.interference"]["findings"] for r in f["refs"]}


def test_shell_moved_sideways(damaged, verify):
    design, out = damaged
    store(out, "top", load(out, "top").translate(cq.Vector(0.6, 0, 0)))
    assert {"mech.clearance", "mech.openings"} <= failed(verify(design, out))


def test_blocked_window(damaged, verify):
    design, out = damaged
    store(out, "top", load(out, "top").fuse(box(52, -16.4, 9.5, 30, 3, 2)))
    checks = verify(design, out)
    assert "mech.openings" in failed(checks)
    assert checks["mech.openings"]["findings"][0]["refs"] == ["DS1"]


def test_blocked_cable(damaged, verify):
    design, out = damaged
    store(out, "top", load(out, "top").fuse(box(19.5, 2, 4.2, 20, 2, 3)))
    checks = verify(design, out)
    assert "mech.openings" in failed(checks)
    assert ["U1"] in [f["refs"] for f in checks["mech.openings"]["findings"]]


def test_part_moved_after_the_shell_was_made(damaged, verify):
    design, out = damaged
    next(p for p in design["board"]["placements"] if p["ref"] == "ENC1")["x"] += 1.5
    checks = verify(design, out)
    assert "mech.openings" in failed(checks)


def test_thin_wall(damaged, verify):
    design, out = damaged
    # Hollow the front wall from the inside until 0.6 mm is left.
    store(out, "top", load(out, "top").cut(box(60, -57 - 0.8 - 0.9, 0, 40, 1.8, 6)))
    checks = verify(design, out)
    assert failed(checks) == {"mech.min_wall"}
    assert checks["mech.min_wall"]["measurements"][0]["value"] == pytest.approx(0.6, abs=0.05)


def test_open_mesh(damaged, verify):
    design, out = damaged
    p = out / "enclosure-top.stl"
    raw = p.read_bytes()
    n = int.from_bytes(raw[80:84], "little") - 12
    p.write_bytes(raw[:80] + n.to_bytes(4, "little") + raw[84:84 + 50 * n])
    checks = verify(design, out)
    assert "mech.mesh" in failed(checks)
    assert any("holes" in f["message"] for f in checks["mech.mesh"]["findings"])


def test_mesh_from_another_shape(damaged, verify):
    design, out = damaged
    p = out / "enclosure-base.stl"
    raw = bytearray(p.read_bytes())
    rec = np.frombuffer(raw, dtype=[("n", "<f4", 3), ("p", "<f4", (3, 3)), ("a", "<u2")], offset=84)
    rec["p"][..., 2] *= 1.05
    p.write_bytes(raw)
    assert "mech.mesh" in failed(verify(design, out))


def test_two_pieces(damaged, verify):
    design, out = damaged
    cq.Compound.makeCompound([load(out, "base"), box(60, -30, -4, 5, 5, 1)]).exportStep(str(out / "enclosure-base.step"))
    assert "mech.solid_valid" in failed(verify(design, out))


def test_plugged_screw_hole(damaged, verify):
    design, out = damaged
    store(out, "base", load(out, "base").fuse(box(4, -4, -8.5, 7, 7, 1.7)))
    checks = verify(design, out)
    assert "mech.assembly_access" in failed(checks)
    assert ["screw_1"] in [f["refs"] for f in checks["mech.assembly_access"]["findings"]]


def test_undercut_blocks_assembly(damaged, verify):
    design, out = damaged
    # A hook under the Pico would need the board to pass through it.
    store(out, "top", load(out, "top").fuse(box(19.5, -57 - 0.8 + 2, -3.4, 12, 5, 1.6)))
    assert "mech.assembly_access" in failed(verify(design, out))


def test_too_big_for_the_printer(damaged, verify):
    design, out = damaged
    design["mechanical"]["process"]["maxPartMm"] = [100, 100, 100]
    assert failed(verify(design, out)) == {"mech.build_volume"}


def test_a_check_that_cannot_finish_is_not_a_pass(damaged, verify, monkeypatch):
    design, out = damaged
    from mw_cad import verify as v

    def boom(_):
        raise RuntimeError("kernel gave up")
    monkeypatch.setattr(v, "CHECKS", [(a, b, boom if a == "mech.interference" else f, m, t) for a, b, f, m, t in v.CHECKS])
    assert verify(design, out)["mech.interference"]["result"] == "NOT_RUN"
