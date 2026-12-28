"""Builds and checks real firmware. Runs inside the test container next to the hardened worker, see test.sh."""
import copy
import json
import os
import struct
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

import designs
from designs import changed, desk, key, media
from jobs import TIMES, broken_runtime, direct, spool

BUILT: dict[str, bytes] = {}


def uf2_of(label: str) -> bytes:
    if label not in BUILT:
        BUILT[label] = (direct("fw.build", getattr(designs, label)()).files / "firmware.uf2").read_bytes()
    return BUILT[label]


class Good(unittest.TestCase):
    """Correct designs, through the spool of the hardened worker."""

    maxDiff = None

    def both(self, label, expected=None):
        d = getattr(designs, label)()
        b = spool("fw.build", d, label=label)
        self.assertEqual(b.doc["status"], "succeeded", b.why())
        self.assertEqual(b.outcome(), {"fw.compiled": "PASS"})
        self.assertEqual({o["name"] for o in b.doc["outputs"]}, {"firmware.uf2", "firmware.elf", "firmware.bin", "firmware-source.zip", "config.h", "build-report.json"})
        BUILT[label] = (b.files / "firmware.uf2").read_bytes()
        v = spool("verify.firmware", d, BUILT[label], label=label)
        self.assertEqual(v.doc["status"], "succeeded", v.why())
        want = dict.fromkeys(["fw.boot", "fw.pin_map", "fw.buttons", "fw.encoder", "fw.display", "fw.sensor", "fw.leds", "fw.usb_descriptors"], "PASS") | (expected or {})  # checks for rare parts are listed only when the design has them
        self.assertEqual(v.outcome(), want, v.why())
        for c in v.checks.values():
            self.assertEqual(c["method"], "firmware-emulation")
            if c["result"] != "NOT_RUN":
                self.assertTrue(any("not hardware testing" in x for x in c["limitations"]))
                self.assertIn("emulation-trace.json", c["evidenceFiles"])
        return b, v

    def test_desk_controller(self):
        b, v = self.both("desk", {"fw.sensor": "NOT_RUN", "fw.leds": "NOT_RUN"})
        report = json.loads((b.files / "build-report.json").read_text())
        self.assertEqual(report["reproducible"], {"method": "compiled twice in different folders", "uf2": True, "elf": True, "bin": True})
        self.assertEqual(report["sdk"]["commit"], "079c6f39023649b154152db30f1d781e884879bc")
        self.assertIn("oled.png", [o["name"] for o in v.doc["outputs"]])
        # Another run of the job, and a build of the zip as a user would do it, give the same bytes.
        self.assertEqual((direct("fw.build", desk()).files / "firmware.uf2").read_bytes(), BUILT["desk"])
        with tempfile.TemporaryDirectory() as t:
            zipfile.ZipFile(b.files / "firmware-source.zip").extractall(t)
            project = Path(t) / "firmware"
            self.assertNotIn("{{", (project / "README.md").read_text())
            env = {**os.environ, "PICO_SDK_PATH": "/opt/pico-sdk", "picotool_DIR": "/opt/picotool", "HOME": t}
            for cmd in (["cmake", "-S", str(project), "-B", str(project / "build"), "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release"], ["ninja", "-C", str(project / "build"), "-j3"]):
                p = subprocess.run(cmd, env=env, capture_output=True, text=True)
                self.assertEqual(p.returncode, 0, p.stdout[-2000:] + p.stderr[-2000:])
            self.assertEqual((project / "build/firmware.uf2").read_bytes(), BUILT["desk"])

    def test_full_pico(self):
        self.both("full_pico")

    def test_twelve_keys(self):
        self.both("twelve_keys", {"fw.sensor": "NOT_RUN", "fw.leds": "NOT_RUN", "fw.display": "NOT_RUN"})

    def test_small_xiao(self):
        self.both("small_xiao", {"fw.leds": "REVIEW_REQUIRED"})  # its second light waits for a control that is not there

    def test_silent(self):
        self.both("silent", {"fw.encoder": "NOT_RUN", "fw.leds": "NOT_RUN"})

    def test_number_pad(self):
        b, v = self.both("number_pad", {"fw.sensor": "NOT_RUN", "fw.leds": "NOT_RUN", "fw.display": "NOT_RUN", "fw.matrix": "PASS"})
        n = {m["name"]: m["value"] for m in v.checks["fw.matrix"]["measurements"]}
        self.assertGreaterEqual(n["Corner combinations held"], 20)
        self.assertGreaterEqual(n["Keys held together"], 6)
        self.assertEqual(n["Presses on layers"], 19)  # every key but the one that holds the layer

    def test_light_meter(self):
        self.both("light_meter", {"fw.encoder": "NOT_RUN", "fw.leds": "NOT_RUN", "fw.sensor": "NOT_RUN", "fw.light_sensor": "PASS"})

    def test_everything_new(self):
        self.both("everything_new", {"fw.light_sensor": "PASS", "fw.buzzer": "PASS"})

    def test_room_display(self):
        self.both("room_display", {"fw.encoder": "NOT_RUN", "fw.leds": "NOT_RUN", "fw.light_sensor": "PASS", "fw.buzzer": "PASS"})

    def test_beeping_keys(self):
        self.both("beeping_keys", {"fw.encoder": "NOT_RUN", "fw.leds": "NOT_RUN", "fw.sensor": "NOT_RUN", "fw.display": "NOT_RUN", "fw.buzzer": "PASS"})

    def test_hostile_text_is_only_text(self):
        d = desk()
        d["firmware"]["usb"]["productName"] = '"; #error \\ */ ??/ %n é'
        d["firmware"]["display"]["title"] = '\\"); /* %s é'
        b = direct("fw.build", d)
        self.assertEqual(b.doc["status"], "succeeded", b.why())
        v = direct("verify.firmware", d, (b.files / "firmware.uf2").read_bytes())
        self.assertEqual(v.failed(), set(), v.why())


class Bad(unittest.TestCase):
    """Firmware that does not match the design must fail, and in the right place."""

    def judge(self, design, firmware, *failing, runtime=None, only=False):
        """Builds `firmware` (a changed design) and checks it against `design`."""
        b = direct("fw.build", firmware, runtime=runtime)
        self.assertEqual(b.doc["status"], "succeeded", b.why())
        v = direct("verify.firmware", design, (b.files / "firmware.uf2").read_bytes())
        self.assertEqual(v.doc["status"], "succeeded", v.why())
        self.assertLessEqual(set(failing), v.failed(), v.why())
        if only:
            self.assertEqual(set(failing), v.failed(), v.why())

    def swapped(self, design, a, b):
        d = copy.deepcopy(design)
        pins = {p["role"]: p for p in d["firmware"]["pins"]}
        pins[a]["gpio"], pins[b]["gpio"] = pins[b]["gpio"], pins[a]["gpio"]
        return d

    def test_swapped_button_pins(self):
        self.judge(desk(), self.swapped(desk(), "SW1", "SW2"), "fw.pin_map", "fw.buttons")

    def test_wrong_pins_in_the_design_itself(self):
        d = self.swapped(desk(), "SW1", "SW2")  # firmware section and binary agree, the nets do not
        self.judge(d, d, "fw.pin_map", "fw.buttons")

    def test_swapped_encoder_pins(self):
        self.judge(desk(), self.swapped(desk(), "ENC1_A", "ENC1_B"), "fw.encoder", only=True)

    def test_new_parts_that_do_not_do_their_job(self):
        d = designs.everything_new()
        self.judge(d, changed(d, buzzer={"ref": "BZ1", "toneHz": 2000, "beepMs": 60}), "fw.buzzer", only=True)
        self.judge(d, changed(d, buzzer={"ref": "BZ1", "toneHz": 4000, "beepMs": 500}), "fw.buzzer", only=True)
        quiet = copy.deepcopy(d)
        del quiet["firmware"]["buzzer"]
        quiet["firmware"]["pins"] = [p for p in quiet["firmware"]["pins"] if p["role"] != "BZ1"]
        self.judge(d, quiet, "fw.buzzer", "fw.pin_map")
        blind = copy.deepcopy(d)
        blind["firmware"]["sensors"][1]["address"] = 0x23
        self.judge(d, blind, "fw.light_sensor", only=True)

    def test_wrong_detents(self):
        d = desk()
        d["parts"]["alps-ec11e"]["firmware"]["params"]["detents"] = 15
        self.judge(desk(), d, "fw.encoder", only=True)

    def test_wrong_binding(self):
        d = desk()
        d["firmware"]["bindings"][0]["action"] = media("stop")
        self.judge(desk(), d, "fw.buttons")
        d = desk()
        d["firmware"]["bindings"][2]["action"] = key("Z", "ctrl", "shift")
        self.judge(desk(), d, "fw.buttons", only=True)

    def test_wrong_display(self):
        d = desk()
        d["firmware"]["display"]["title"] = "Dask controller"
        self.judge(desk(), d, "fw.display", only=True)
        d = desk()
        d["firmware"]["display"]["address"] = 0x3D
        self.judge(desk(), d, "fw.display", only=True)

    def test_wrong_lights(self):
        d = designs.full_pico()
        d["firmware"]["leds"][1]["mode"] = "on"
        self.judge(designs.full_pico(), d, "fw.leds", only=True)

    def test_wrong_usb(self):
        self.judge(desk(), changed(desk(), usb={"hid": True, "productName": "Other"}), "fw.usb_descriptors", only=True)

    def test_no_debounce(self):
        self.judge(desk(), changed(desk(), debounceMs=1), "fw.buttons", only=True)

    def test_matrix_faults_on_the_board(self):
        pad = designs.number_pad()
        self.judge(designs.reversed_diode(pad, "D6"), pad, "fw.matrix")
        self.judge(pad, self.swapped(pad, "ROW1", "ROW2"), "fw.buttons", "fw.matrix")
        moved = copy.deepcopy(pad)
        next(k for k in moved["firmware"]["layers"][0]["bindings"] if k["ref"] == "SW6")["action"] = media("stop")
        self.judge(pad, moved, "fw.matrix")

    def test_mistakes_in_the_matrix_scan(self):
        pad = designs.number_pad()
        for name, change in (
            ("rows stay low after they were read", ("input.c", "        gpio_set_dir_in_masked(line);\n", "")),
            ("only five keys in a report", ("usb.c", "return older < 6;", "return older < 5;")),
            ("a layer key does nothing", ("input.c", "        sample(mw_config.button_count + k, !(seen[key->row] >> mw_config.sense[key->col] & 1u));", "        if (k != 15) sample(mw_config.button_count + k, !(seen[key->row] >> mw_config.sense[key->col] & 1u));")),
        ):
            with self.subTest(name):
                self.judge(pad, pad, "fw.matrix", runtime=broken_runtime(*change))

    def test_mistakes_in_the_runtime(self):
        room = designs.silent()
        for name, design, failing, change in (
            ("checksum ignored", room, "fw.sensor", ("sht4x.c", "if (crc8(f) != f[2] || crc8(f + 3) != f[5]) {", "if (0 && crc8(f)) {")),
            ("wrong conversion", room, "fw.sensor", ("sht4x.c", "-4500 + (17500 * t", "-4000 + (17500 * t")),
            ("release not sent", desk(), "fw.buttons", ("input.c", "push(down ? MW_EV_PRESS : MW_EV_RELEASE, (uint8_t)i);", "if (down) push(MW_EV_PRESS, (uint8_t)i);")),
            ("crash after start", desk(), "fw.boot", ("input.c", "uint32_t levels = gpio_get_all();\n    for (uint i = 0; i < mw_config.button_count", "uint32_t levels = gpio_get_all();\n    if (time_us_32() > 900000) *(volatile uint32_t *)0xfffffffc = 1;\n    for (uint i = 0; i < mw_config.button_count")),
        ):
            with self.subTest(name):
                self.judge(design, design, failing, runtime=broken_runtime(*change))


class Errors(unittest.TestCase):
    def test_compile_error_is_reported(self):
        r = direct("fw.build", desk(), runtime=broken_runtime("main.c", "int main(void)", "int main(void) { return missing_name; }\nint other(void)"))
        self.assertEqual((r.doc["status"], r.doc["error"]["code"]), ("failed", "compile_error"))
        self.assertIn("missing_name", r.doc["error"]["message"])
        self.assertEqual(r.doc["checks"], [])

    def test_invalid_design(self):
        r = spool("fw.build", changed(desk(), debounceMs=0))
        self.assertEqual((r.doc["status"], r.doc["error"]["code"]), ("failed", "invalid_firmware"))

    def test_missing_and_damaged_firmware(self):
        r = spool("verify.firmware", desk())
        self.assertEqual((r.doc["status"], r.doc["error"]["code"]), ("failed", "missing_input"))
        good = uf2_of("desk")
        for name, uf2 in {"empty": b"", "noise": b"not a uf2" * 200, "cut off": good[:512 * 40], "no program": struct.pack("<8I", 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000, 256, 0, 1, 0xE48BFF56).ljust(508, b"\0") + struct.pack("<I", 0x0AB16F30)}.items():
            with self.subTest(name):
                r = spool("verify.firmware", desk(), uf2)
                self.assertEqual(r.doc["status"], "succeeded", r.why())
                self.assertEqual(r.checks["fw.boot"]["result"], "FAIL")
                self.assertNotIn("PASS", r.outcome().values())

    def test_unknown_kind(self):
        self.assertEqual(spool("fw.flash", desk()).doc["error"]["code"], "unsupported_kind")


def tearDownModule():
    print("\n" + "\n".join(TIMES))


if __name__ == "__main__":
    unittest.main()
