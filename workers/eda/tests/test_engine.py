"""Engine tests. Run inside the container: python3 -m unittest discover -s /app/eda -t /app/eda"""
from __future__ import annotations

import ast
import copy
import json
import math
import re
import unittest
import zipfile
from functools import lru_cache
from pathlib import Path

from mw_eda.common import clean, csv_cell, quote, slug
from mw_eda.gen.sexp import parse
from mw_eda.verify import copper
from tests import designs
from tests.helpers import Run, blocks, edited, insert, job

HOSTILE = 'Evil "; (kicad_pcb) ${KIPRJMOD} \\ \n.include /etc/passwd ../../x =cmd|\' \u202e'


@lru_cache(maxsize=None)
def flow(name: str) -> dict:
    d = designs.ALL[name]()
    sch = job("eda.schematic", d)
    assert sch.status == "succeeded", sch.r.get("error")
    return {"d": d, "sch": sch, "pcb": job("eda.pcb", d, eda_schematic=sch)}


def drc(f: dict, board) -> Run:
    return job("verify.drc", f["d"], eda_pcb=board, eda_schematic=f["sch"])


def trace(f: dict, board) -> Run:
    return job("verify.netlist", f["d"], eda_pcb=board)


class Success(unittest.TestCase):
    def test_every_design_passes_every_check(self):
        for name in designs.ALL:
            with self.subTest(name):
                f = flow(name)
                self.assertEqual(f["pcb"].status, "succeeded", f["pcb"].r.get("error"))
                self.assertEqual(json.loads(f["pcb"].text("route-report.json"))["unrouted"], 0)
                checks = {**job("verify.erc", f["d"], eda_schematic=f["sch"]).checks, **drc(f, f["pcb"]).checks, **trace(f, f["pcb"]).checks}
                self.assertEqual(sorted(checks), ["pcb.components", "pcb.copper_connectivity", "pcb.drc", "pcb.parity", "pcb.shorts", "pcb.unconnected", "sch.erc"])
                for c in checks.values():
                    self.assertEqual(c["result"], "PASS", c)

    def test_schematic_content(self):
        f = flow("desk")
        self.assertEqual({"desk-controller.kicad_sch", "desk-controller.kicad_pro", "netlist.net", "schematic.svg", "schematic.pdf", "bom.csv"}, set(f["sch"].names))
        tree = parse(f["sch"].text("desk-controller.kicad_sch"))
        heads = [n[0] for n in tree if isinstance(n, list)]
        self.assertEqual(heads.count("rectangle"), 4)
        self.assertGreater(heads.count("no_connect"), 10)
        net = f["sch"].text("netlist.net")
        got = {re.search(r'\(name "([^"]*)"', b)[1]: {tuple(m) for m in re.findall(r'\(node\s*\(ref "([^"]+)"\)\s*\(pin "([^"]+)"\)', b)} for b in re.split(r"\(net\s", net)[1:]}
        for n in f["d"]["nets"]:
            self.assertEqual(got[n["name"]], {(p["ref"], p["pin"]) for p in n["pins"]}, n["name"])

    def test_fabrication_package(self):
        f = flow("lamp")
        r = job("eda.fab", f["d"], eda_pcb=f["pcb"])
        self.assertEqual(r.status, "succeeded", r.r.get("error"))
        with zipfile.ZipFile(r.dir / "fabrication.zip") as z:
            kinds = {Path(n).suffix for n in z.namelist()}
        self.assertLessEqual({".gtl", ".gbl", ".gts", ".gbs", ".gto", ".gm1", ".drl", ".gbrjob"}, kinds)
        self.assertEqual(len(r.text("placement.csv").splitlines()), 1 + len(f["d"]["components"]))
        self.assertTrue((r.dir / "board.step").stat().st_size > 1000 and (r.dir / "board.glb").stat().st_size > 1000)

    def test_simulation_values(self):
        r = job("sim.electrical", designs.lamp())
        led = r.checks["sim.led_current"]
        typical = next(m["value"] for m in led["measurements"] if m["name"] == "D1 current, typical")
        self.assertAlmostEqual(typical, (3.3 - 2.0) / 470 * 1000, delta=0.5)
        self.assertEqual((led["result"], r.checks["sim.i2c_rise"]["result"], r.checks["sim.button_settle"]["result"]), ("PASS", "NOT_RUN", "PASS"))
        rise = job("sim.electrical", designs.monitor()).checks["sim.i2c_rise"]
        row = {m["name"]: m["value"] for m in rise["measurements"]}
        self.assertAlmostEqual(row["I2C_SDA rise time"], math.log(7 / 3) * 2200 * 1.01 * 80e-12 * 1e9, delta=3)


class Determinism(unittest.TestCase):
    def test_same_design_same_bytes(self):
        f = flow("lamp")
        again = job("eda.schematic", f["d"])
        for n in f["sch"].names:
            self.assertEqual((again.dir / n).read_bytes(), (f["sch"].dir / n).read_bytes(), n)
        board = job("eda.pcb", f["d"], eda_schematic=again)
        for n in f["pcb"].names:
            self.assertEqual((board.dir / n).read_bytes(), (f["pcb"].dir / n).read_bytes(), n)
        a, b = job("eda.fab", f["d"], eda_pcb=board), job("eda.fab", f["d"], eda_pcb=f["pcb"])
        for n in a.names:
            self.assertEqual((a.dir / n).read_bytes(), (b.dir / n).read_bytes(), n)


class VerifierMustFail(unittest.TestCase):
    """Damage a good board; the independent checks have to notice."""

    def setUp(self):
        self.f = flow("lamp")

    def assertFails(self, run: Run, *ids: str) -> None:
        for i in ids:
            self.assertEqual(run.checks[i]["result"], "FAIL", i)
            self.assertTrue(run.checks[i]["findings"], i)

    def track(self, net: str, x0: float, y0: float, x1: float, y1: float, layer: str = "F.Cu", width: float = 0.25) -> str:
        return f'\t(segment (start {x0} {y0}) (end {x1} {y1}) (width {width}) (layer "{layer}") (net {net}) (uuid "00000000-0000-4000-8000-000000000001"))'

    def code(self, text: str, name: str) -> str:
        return re.search(rf'\(net (\d+) "{re.escape(name)}"\)', text)[1]

    def test_deleted_track(self):
        def cut(t: str) -> str:
            code = self.code(t, "SW1")
            for a, b in reversed(blocks(t, "segment")):
                if f"(net {code})" in t[a:b]:
                    t = t[:a] + t[b:]
            return t
        bad = edited(self.f["pcb"], cut)
        self.assertFails(trace(self.f, bad), "pcb.copper_connectivity")
        self.assertFails(drc(self.f, bad), "pcb.unconnected")

    def test_short_between_nets(self):
        # Bridge controller pads 1 and 2 (LED1 and LED2).
        bad = edited(self.f["pcb"], lambda t: insert(t, self.track(self.code(t, "LED1"), 10, 4, 10, 6.54)))
        self.assertFails(trace(self.f, bad), "pcb.shorts")
        self.assertFails(drc(self.f, bad), "pcb.drc")

    def test_clearance_violation(self):
        # A track 0.1 mm from pad 1: no contact, but closer than the 0.15 mm limit.
        edge = 10 - 0.8 - 0.1 - 0.125
        bad = edited(self.f["pcb"], lambda t: insert(t, self.track(self.code(t, "SW1"), edge, 3.6, edge, 4.4)))
        self.assertFails(drc(self.f, bad), "pcb.drc")
        self.assertEqual(trace(self.f, bad).checks["pcb.shorts"]["result"], "PASS")

    def test_wrong_net_on_pad(self):
        def swap(t: str) -> str:
            a, b = self.code(t, "LED1"), self.code(t, "LED2")
            return t.replace(f'(net {a} "LED1")', "(net @)").replace(f'(net {b} "LED2")', f'(net {a} "LED1")').replace("(net @)", f'(net {b} "LED2")').replace(f'\n\t(net {b} "LED2")', "", 0)
        bad = edited(self.f["pcb"], swap)
        self.assertFails(trace(self.f, bad), "pcb.components")
        self.assertFails(drc(self.f, bad), "pcb.parity")

    def test_missing_component(self):
        def drop(t: str) -> str:
            a, b = next(s for s in blocks(t, "footprint") if '"Reference" "R1"' in t[s[0]:s[1]])
            return t[:a] + t[b:]
        bad = edited(self.f["pcb"], drop)
        self.assertFails(trace(self.f, bad), "pcb.components", "pcb.copper_connectivity")
        self.assertFails(drc(self.f, bad), "pcb.parity")

    def test_wrong_footprint(self):
        bad = edited(self.f["pcb"], lambda t: t.replace('"LED_THT:LED_D3.0mm"', '"LED_THT:LED_D5.0mm"', 1))
        self.assertFails(trace(self.f, bad), "pcb.components")

    def test_via_drill_limit_comes_from_the_ir(self):
        d = copy.deepcopy(self.f["d"])
        d["board"]["ruleProfile"].update(minViaDrillMm=0.5, minHoleMm=0.3)
        r = job("verify.drc", d, eda_pcb=self.f["pcb"], eda_schematic=self.f["sch"])
        self.assertFails(r, "pcb.drc")
        self.assertTrue(any("drill" in x["message"].lower() or "hole" in x["message"].lower() for x in r.checks["pcb.drc"]["findings"]))

    def test_relaxed_project_file_is_ignored(self):
        bad = edited(self.f["pcb"], lambda t: insert(t, self.track(self.code(t, "SW1"), 10, 4, 10, 6.54)))
        pro = next(bad.glob("*.kicad_pro"))
        doc = json.loads(pro.read_text())
        doc["board"]["design_settings"]["rule_severities"] = {k: "ignore" for k in ("shorting_items", "clearance", "tracks_crossing", "solder_mask_bridge")}
        pro.write_text(json.dumps(doc))
        self.assertFails(drc(self.f, bad), "pcb.drc")

    def test_hole_through_track(self):
        # A bare hole on the middle of the SW1 track severs it.
        def drill(t: str) -> str:
            code = self.code(t, "SW1")
            segs = [t[a:b] for a, b in blocks(t, "segment") if f"(net {code})" in t[a:b]]
            pts = [[tuple(map(float, re.search(rf"\({k} ([-\d.]+) ([-\d.]+)\)", s).groups())) for k in ("start", "end")] for s in segs]
            a, b = max(pts, key=lambda p: math.dist(*p))
            x, y = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
            return insert(t, f'\t(footprint "X:Hole" (layer "F.Cu") (uuid "00000000-0000-4000-8000-000000000002") (at {x} {y}) (property "Reference" "H9" (at 0 0 0) (layer "F.Fab")) (attr board_only)\n\t\t(pad "" np_thru_hole circle (at 0 0) (size 1 1) (drill 1) (layers "*.Cu" "*.Mask") (uuid "00000000-0000-4000-8000-000000000003")))')
        self.assertFails(trace(self.f, edited(self.f["pcb"], drill)), "pcb.copper_connectivity")

    def test_copper_text_is_not_silently_passed(self):
        note = '\t(gr_text "x" (at 30 30 0) (layer "F.Cu") (uuid "00000000-0000-4000-8000-000000000004") (effects (font (size 1 1) (thickness 0.15))))'
        self.assertEqual(trace(self.f, edited(self.f["pcb"], lambda t: insert(t, note))).checks["pcb.shorts"]["result"], "REVIEW_REQUIRED")

    def test_erc_conflict(self):
        d = designs.lamp()
        d["nets"].append({"name": "+5V", "class": "power", "pins": [{"ref": "U1", "pin": "12"}, {"ref": "U1", "pin": "14"}]})  # 3V3 and 5V outputs joined
        r = job("verify.erc", d, eda_schematic=job("eda.schematic", d))
        self.assertEqual(r.checks["sch.erc"]["result"], "FAIL")
        self.assertFalse([a for a in r.checks["sch.erc"]["assumptions"] if a.startswith("Not counted")])


class SimulationMustFail(unittest.TestCase):
    def test_weak_pullup(self):
        d = designs.monitor()
        d["parts"]["res-2k2"]["electrical"]["resistanceOhm"] = 10000
        self.assertEqual(job("sim.electrical", d).checks["sim.i2c_rise"]["result"], "FAIL")

    def test_no_pullup(self):
        d = designs.monitor()
        for n in d["nets"]:
            n["pins"] = [p for p in n["pins"] if p["ref"] not in ("R1", "R2")]
        self.assertEqual(job("sim.electrical", d).checks["sim.i2c_rise"]["result"], "FAIL")

    def test_led_overcurrent_and_missing_resistor(self):
        d = designs.lamp()
        d["parts"]["res-470"]["electrical"]["resistanceOhm"] = 47
        self.assertEqual(job("sim.electrical", d).checks["sim.led_current"]["result"], "FAIL")
        d = designs.lamp()
        for n in d["nets"]:
            n["pins"] = [p for p in n["pins"] if p["ref"] != "R1"]
        next(n for n in d["nets"] if n["name"] == "LED1")["pins"].append({"ref": "D1", "pin": "2"})
        d["nets"] = [n for n in d["nets"] if n["name"] != "LED1_A"]
        self.assertEqual(job("sim.electrical", d).checks["sim.led_current"]["result"], "FAIL")

    def test_key_matrix(self):
        def result(change=lambda d: None):
            d = designs.number_pad()
            change(d)
            return job("sim.electrical", d).checks["sim.matrix_scan"]["result"]
        diode, switch = "diode-1n4148w", "cherry-mx2a-red"
        self.assertEqual(result(), "PASS")
        self.assertEqual(result(lambda d: d["parts"][diode]["electrical"].update(diodeForwardMaxV=1.1)), "FAIL")
        self.assertEqual(result(lambda d: d["parts"][switch]["electrical"].update(contactResistanceMaxOhm=5000)), "FAIL")
        self.assertEqual(result(lambda d: d["parts"][diode]["electrical"].pop("diodeForwardMaxV")), "NOT_RUN")
        self.assertNotIn("sim.matrix_scan", job("sim.electrical", designs.monitor()).checks)

    def test_missing_forward_voltage_is_not_a_pass(self):
        d = designs.lamp()
        del d["parts"]["led-3mm"]["electrical"]["forwardVoltageV"]
        self.assertEqual(job("sim.electrical", d).checks["sim.led_current"]["result"], "REVIEW_REQUIRED")

    def test_slow_button_line(self):
        d = designs.lamp()
        d["parts"]["cap-1u"] = {**copy.deepcopy(designs.PARTS["cap-100n"]), "id": "cap-1u"}
        d["parts"]["cap-1u"]["electrical"]["capacitanceF"] = 1e-6
        d["components"].append({"ref": "C1", "partId": "cap-1u", "block": "buttons", "value": "1u"})
        next(n for n in d["nets"] if n["name"] == "SW1")["pins"].append({"ref": "C1", "pin": "1"})
        next(n for n in d["nets"] if n["name"] == "GND")["pins"].append({"ref": "C1", "pin": "2"})
        self.assertEqual(job("sim.electrical", d).checks["sim.button_settle"]["result"], "FAIL")


class BadInput(unittest.TestCase):
    def expect(self, code: str, kind: str, d: dict, **up) -> dict:
        r = job(kind, d, **up)
        self.assertEqual((r.status, r.r["error"]["code"]), ("failed", code), r.r.get("error"))
        return r.r["error"]

    def test_unroutable_board_is_reported_and_kept(self):
        d = designs.lamp()
        # R1 fenced in by a keep-out on both layers: its nets cannot leave.
        d["board"]["mountingHoles"].append({"x": 33, "y": 15, "drillMm": 0.5, "keepoutMm": 7})
        f = {"sch": job("eda.schematic", d)}
        r = job("eda.pcb", d, timeout=60, eda_schematic=f["sch"])
        self.assertEqual((r.status, r.r["error"]["code"]), ("failed", "unrouted"))
        self.assertGreater(r.r["metrics"]["unrouted"], 0)
        self.assertLessEqual({"status-light.kicad_pcb", "route-report.json", "board.svg"}, set(r.names))

    def test_messages_name_the_problem(self):
        d = designs.lamp()
        d["parts"]["led-3mm"]["kicad"]["footprint"] = "LED_THT:Nope"
        self.assertIn("LED_THT:Nope", self.expect("missing_footprint", "eda.pcb", d)["message"])
        d = designs.lamp()
        d["parts"]["led-3mm"]["kicad"]["symbol"] = "../../etc:passwd"
        self.expect("bad_library_id", "eda.schematic", d)
        d = designs.lamp()
        d["board"]["placements"].pop()
        self.assertIn("SW1", self.expect("unplaced", "eda.pcb", d)["message"])
        d = designs.lamp()
        d["nets"][0]["pins"].append({"ref": "SW1", "pin": "9"})
        self.expect("pin_mismatch", "eda.schematic", d)
        d = designs.lamp()
        d["nets"][0]["name"] = 'GND") (evil'
        self.expect("bad_net_name", "eda.schematic", d)
        d = designs.lamp()
        d["board"]["ruleProfile"]["design"]["clearanceMm"] = 0.05
        self.expect("rule_profile", "eda.pcb", d)

    def test_hostile_text(self):
        d = designs.lamp()
        d["product"].update(name=HOSTILE, summary=HOSTILE)
        for c in d["components"]:
            c["label"] = HOSTILE
            c["value"] = HOSTILE
        for b in d["architecture"]["blocks"]:
            b["label"] = HOSTILE
        for p in d["parts"].values():
            p.update(name=HOSTILE, mpn=HOSTILE, manufacturer="=cmd()")
        sch = job("eda.schematic", d)
        self.assertEqual(sch.status, "succeeded", sch.r.get("error"))
        pcb = job("eda.pcb", d, eda_schematic=sch)
        self.assertEqual(pcb.status, "succeeded", pcb.r.get("error"))
        f = {"d": d, "sch": sch}
        for c in {**job("verify.erc", d, eda_schematic=sch).checks, **trace(f, pcb).checks, **drc(f, pcb).checks}.values():
            self.assertEqual(c["result"], "PASS", c)
        self.assertNotIn("${KIPRJMOD}", sch.one(".kicad_sch").read_text())
        for n in sch.names + pcb.names:
            self.assertRegex(n, r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
        for line in sch.text("bom.csv").splitlines()[1:]:
            self.assertNotRegex(line, r"(^|,)\"?=")
        import xml.dom.minidom
        for svg in (sch.dir / "schematic.svg", pcb.dir / "board.svg"):
            xml.dom.minidom.parse(str(svg))
        self.assertEqual(job("eda.fab", d, eda_pcb=pcb).status, "succeeded")
        for c in job("sim.electrical", d).checks.values():
            self.assertIn(c["result"], ("PASS", "NOT_RUN"))


class Units(unittest.TestCase):
    def test_text_helpers(self):
        self.assertEqual(slug("Désk  Côntroller!"), "desk-controller")
        self.assertEqual(slug("डेस्क"), "board")
        self.assertEqual(quote('a"b\\c'), '"a\\"b\\\\c"')
        self.assertEqual(clean("a\u202eb${X}\x00"), "ab$(X)")
        self.assertEqual(csv_cell("=1+1"), "'=1+1")

    def test_verification_never_imports_the_generator(self):
        root = Path(__file__).resolve().parent.parent / "mw_eda"
        for f in (*(root / "verify").glob("*.py"), root / "sim/electrical.py", root / "common.py"):
            for node in ast.walk(ast.parse(f.read_text())):
                names = [node.module or ""] + [a.name for a in node.names] if isinstance(node, ast.ImportFrom) else [a.name for a in node.names] if isinstance(node, ast.Import) else []
                self.assertFalse([n for n in names if n == "gen" or n.startswith("gen.") or ".gen" in n or n == "pcbnew"], f.name)

    def test_pad_geometry_agrees_with_kicad(self):
        """Pad areas and corners from our reader against KiCad's own polygons, at several rotations."""
        import pcbnew
        for lib, name in (("Module", "RaspberryPi_Pico_Common_THT"), ("Rotary_Encoder", "RotaryEncoder_Alps_EC11E-Switch_Vertical_H20mm"), ("LED_SMD", "LED_0805_2012Metric"), ("Sensor_Humidity", "Sensirion_DFN-4_1.5x1.5mm_P0.8mm_SHT4x_NoCentralPad")):
            for rot in (0, 30, 90):
                b = pcbnew.BOARD()
                fp = pcbnew.FootprintLoad(f"/usr/share/kicad/footprints/{lib}.pretty", name)
                b.Add(fp)
                fp.SetPosition(pcbnew.VECTOR2I(50_000_000, 40_000_000)), fp.SetOrientationDegrees(rot)
                path = f"/tmp/geom-{name}-{rot}.kicad_pcb"
                pcbnew.SaveBoard(path, b)
                ours = [c for c in copper.load(Path(path).read_text()).copper if c.kind == "pad"]
                theirs = [p for p in fp.Pads() if p.IsOnLayer(pcbnew.F_Cu) and not (p.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH)]
                self.assertEqual(len(ours), len(theirs))
                for p in theirs:
                    poly = pcbnew.SHAPE_POLY_SET()
                    p.TransformShapeToPolygon(poly, pcbnew.F_Cu, 0, 1000, pcbnew.ERROR_INSIDE)
                    bb = poly.BBox()
                    want = [v / 1e6 for v in (bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom())]
                    at = (p.GetPosition().x / 1e6, p.GetPosition().y / 1e6)
                    mine = min((c for c in ours if c.pin == p.GetNumber()), key=lambda c: math.dist(c.at, at)).layers["F.Cu"]
                    got = [min(s.box[0] for s in mine), min(s.box[1] for s in mine), max(s.box[2] for s in mine), max(s.box[3] for s in mine)]
                    for a, w in zip(got, want):
                        self.assertAlmostEqual(a, w, delta=0.01, msg=f"{name} pad {p.GetNumber()} at {rot}")


if __name__ == "__main__":
    unittest.main()
