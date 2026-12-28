from __future__ import annotations

import json
import re
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from conftest import run_job
from designs import DESIGNS, STYLES

CHECKS = ["mech.solid_valid", "mech.mesh", "mech.interference", "mech.clearance", "mech.openings", "mech.min_wall", "mech.build_volume", "mech.assembly_access"]
CASES = [("desk", "soft"), ("desk", "crisp"), ("desk", "wedge"), ("keypad", "wedge"), ("monitor", "soft"), ("monitor", "crisp"), ("tacts", "soft"), ("tacts", "wedge"), ("tiny", "soft"), ("large", "crisp"),
         ("desk", "tray"), ("tacts", "tray"), ("large", "tray"), ("tacts", "ribbed"), ("keypad", "ribbed"), ("monitor", "ribbed"),
         ("room_display", "soft"), ("room_display", "wedge"), ("room_display", "ribbed")]


def read_glb(path: Path) -> tuple[dict, bytes]:
    raw = path.read_bytes()
    magic, ver, total, n = struct.unpack_from("<IIII", raw)
    assert (magic, ver, total) == (0x46546C67, 2, len(raw))
    return json.loads(raw[20:20 + n]), raw[28 + n:]


def positions(doc: dict, blob: bytes, mesh: int) -> np.ndarray:
    out = []
    for p in doc["meshes"][mesh]["primitives"]:
        a = doc["accessors"][p["attributes"]["POSITION"]]
        out.append(np.frombuffer(blob, "<f4", a["count"] * 3, doc["bufferViews"][a["bufferView"]]["byteOffset"]).reshape(-1, 3))
    return np.vstack(out)


@pytest.mark.parametrize("name,style", CASES)
def test_generated_enclosures_pass_independent_checks(built, verify, name, style):
    design, out = built(name, style)
    checks = verify(design, out)
    assert list(checks) == CHECKS
    assert {k: v["findings"] for k, v in checks.items() if v["result"] != "PASS"} == {}


@pytest.mark.parametrize("name,style", [("desk", "soft"), ("tacts", "wedge"), ("monitor", "crisp")])
def test_glb_nodes(built, name, style):
    design, out = built(name, style)
    doc, blob = read_glb(out / "assembly.glb")
    assert (out / "assembly.glb").stat().st_size < 3_000_000
    root = doc["nodes"][doc["scenes"][0]["nodes"][0]]
    nodes = {doc["nodes"][i]["name"]: doc["nodes"][i] for i in root["children"]}
    want = {"enclosure_top", "enclosure_base", "pcb"} | {f"screw_{i + 1}" for i in range(len(design["board"]["mountingHoles"]))}
    for c in design["components"]:
        cat = design["parts"][c["partId"]]["category"]
        want |= {c["ref"]} | {f"{c['ref']}_{s}" for s in {"switch": ["cap"], "encoder": ["knob"], "display": ["screen"], "led": ["lens"]}.get(cat, [])}
    assert set(nodes) == want
    for n in nodes.values():
        e = n["extras"]
        assert {"ref", "partId", "label", "explode", "kind"} <= set(e) and len(e["explode"]) == 3
        if e["kind"] == "component":
            assert "not vendor CAD" in e["modelled"]
    by = lambda n: {doc["materials"][p["material"]]["name"] for p in doc["meshes"][nodes[n]["mesh"]]["primitives"]}     # noqa: E731
    assert by("enclosure_top") == {"body"} and by("enclosure_base") == {"base"}
    # The whole device: metres, y up, resting on y = 0, centred.
    x, _, _, w = root["rotation"]
    R = np.array([[1, 0, 0], [0, 1 - 2 * x * x, -2 * x * w], [0, 2 * x * w, 1 - 2 * x * x]])
    shell = np.vstack([positions(doc, blob, nodes[n]["mesh"]) + nodes[n]["translation"] for n in ("enclosure_top", "enclosure_base")]) @ R.T + root["translation"]
    size = json.loads((out / "geometry.json").read_text())["outerMm"]
    assert shell.min(0)[1] == pytest.approx(0, abs=2e-5)
    assert np.ptp(shell, axis=0) * 1000 == pytest.approx([size["width"], size["height"], size["depth"]], abs=0.05)
    assert (shell.min(0) + shell.max(0))[[0, 2]] == pytest.approx([0, 0], abs=5e-5)
    for a in doc["accessors"]:
        if a["type"] == "VEC3" and "min" not in a:
            v = np.frombuffer(blob, "<f4", a["count"] * 3, doc["bufferViews"][a["bufferView"]]["byteOffset"]).reshape(-1, 3)
            assert np.linalg.norm(v, axis=1) == pytest.approx(1, abs=1e-3)


def test_screen_quad_is_upright(built):
    _, out = built("desk", "soft")
    doc, blob = read_glb(out / "assembly.glb")
    node = next(n for n in doc["nodes"] if n["name"] == "DS1_screen")
    p = doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]
    acc = lambda k, n: np.frombuffer(blob, "<f4", 4 * n, doc["bufferViews"][doc["accessors"][p[k]]["bufferView"]]["byteOffset"]).reshape(4, n)     # noqa: E731
    pos, uv = acc("POSITION", 3), acc("TEXCOORD_0", 2)
    first = pos[(uv == [0, 0]).all(1)][0]           # glTF: the image's top-left pixel
    assert first[0] < 0 and first[2] < 0            # left, and away from the user
    assert np.ptp(pos[:, 0]) == pytest.approx(2 * np.ptp(pos[:, 2]), rel=1e-4)


def test_report_and_names(built):
    _, out = built("tacts", "soft")
    g = json.loads((out / "geometry.json").read_text())
    assert g["print"]["enclosure-top"]["basis"] == "estimate"
    assert {p["node"] for p in g["parts"]} >= {"pcb", "SW1", "SW1_cap", "D1_lens", "screw_4"}
    assert any(o["purpose"] == "cable" and o["side"] == "rear" for o in g["openings"])
    assert (out / "button-caps.stl").is_file()


def test_colours_do_not_change_any_file(tmp_path):
    a = DESIGNS["tiny"](**STYLES["crisp"])
    b = json.loads(json.dumps(a))
    b["mechanical"].update(color={"body": "#112233", "base": "#445566", "accent": "#778899"}, finish="satin")
    x, y = run_job(tmp_path / "a", "cad.enclosure", a), run_job(tmp_path / "b", "cad.enclosure", b)
    for f in x.out.iterdir():
        assert f.read_bytes() == (y.out / f.name).read_bytes(), f.name


@pytest.mark.parametrize("name,style", [("tacts", "wedge"), ("desk", "soft"), ("tiny", "tray"), ("tiny", "ribbed")])
def test_same_input_gives_identical_bytes(tmp_path, name, style):
    design = DESIGNS[name](**STYLES[style])
    outs = []
    for k in ("a", "b"):            # separate processes, as in production
        w = tmp_path / k
        (w / "files").mkdir(parents=True)
        (w / "files/design.json").write_text(json.dumps(design))
        (w / "request.json").write_text(json.dumps({"kind": "cad.enclosure"}))
        subprocess.run([sys.executable, "-m", "mw_cad.handler", str(w)], check=True)
        assert json.loads((w / "result.partial.json").read_text())["status"] == "succeeded"
        outs.append(w / "out")
    names = sorted(p.name for p in outs[0].iterdir())
    assert names == sorted(p.name for p in outs[1].iterdir())
    for n in names:
        assert (outs[0] / n).read_bytes() == (outs[1] / n).read_bytes(), n
    assert re.search(r"FILE_NAME\('[^']*',\s*'2025-01-01T00:00:00'", (outs[0] / "assembly.step").read_text())


def test_verifier_does_not_import_the_generator():
    code = "import sys, mw_cad.verify; bad = [m for m in sys.modules if m.startswith('mw_cad.') and m != 'mw_cad.verify']; sys.exit(str(bad) if bad else 0)"
    subprocess.run([sys.executable, "-c", code], check=True)
