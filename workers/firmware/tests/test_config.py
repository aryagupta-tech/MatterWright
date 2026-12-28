"""The generator on its own: what it accepts, what it refuses, and that text cannot become code."""
import copy
import re
import unittest

from mw_engine import EngineError
from mw_fw.config_gen import c_string, generate

import designs
from designs import changed, desk, key, media

HOSTILE = ['"; system("rm -rf /"); //', "a\\", "x\n#include <a.h>", "*/ int x; /*", "??/??'", "%s%n%x", '"""', "\\x41\\101", "\u202e evil", "{{BOARD}}", "é ü ß", "a\0b"]


class Config(unittest.TestCase):
    def refused(self, design, *words):
        with self.assertRaises(EngineError) as e:
            generate(design)
        self.assertEqual(e.exception.code, "invalid_firmware")
        for w in words:
            self.assertIn(w, e.exception.message)

    def test_accepts_every_test_design(self):
        for make in (desk, designs.full_pico, designs.twelve_keys, designs.small_xiao, designs.silent, designs.light_meter, designs.everything_new, designs.beeping_keys, designs.number_pad, designs.room_display):
            with self.subTest(make.__name__):
                self.assertEqual(generate(make()).assumptions, [])

    def test_same_design_same_text(self):
        self.assertEqual(generate(desk()), generate(desk()))

    def test_new_parts_leave_other_configurations_alone(self):
        for make in (desk, designs.full_pico):
            c = generate(make())
            for word in ("LIGHT_COUNT", "BUZZER", "buzzer", ".light"):
                self.assertNotIn(word, c.header + c.source)

    def test_buzzer_and_light_sensor_limits(self):
        d = designs.everything_new()
        for field, bad in (("toneHz", 50), ("toneHz", "4000"), ("beepMs", 5000), ("ref", "BZ2"), ("ref", 'x"')):
            self.refused(changed(d, buzzer={**d["firmware"]["buzzer"], field: bad}))
        same_slice = copy.deepcopy(d)
        next(p for p in same_slice["firmware"]["pins"] if p["role"] == "BZ1")["gpio"] = 17
        self.refused(same_slice, "PWM slice")
        wrong = copy.deepcopy(d)
        wrong["firmware"]["sensors"][1]["address"] = 0x44
        self.refused(wrong, "0x23")

    def test_every_board_has_what_the_build_needs(self):
        from mw_fw.config_gen import BOARDS
        for name, b in BOARDS.items():
            self.assertRegex(name, r"\A[a-z0-9_]+\Z")
            self.assertTrue(b["pins"] <= set(range(30)) and b["boot"] and b["flash"] >= 2 * 1024 * 1024)

    def test_hostile_text_cannot_leave_its_literal(self):
        for text in HOSTILE:
            with self.subTest(repr(text)):
                literal = c_string("".join(ch for ch in text if ord(ch) < 256))
                self.assertRegex(literal, r'\A"(?:[A-Za-z0-9 ]|\\[0-3][0-7]{2})*"\Z')
                d = desk()
                d["firmware"]["usb"]["productName"] = text[:30]
                d["firmware"]["display"]["title"] = text[:16]
                try:
                    c = generate(d)
                except EngineError as e:
                    self.assertEqual(e.code, "invalid_firmware")
                    continue
                rest = re.sub(r'"(?:[A-Za-z0-9 _:+/]|\\[0-3][0-7]{2})*"', "", c.source.split("mw_config = {")[1])
                self.assertRegex(rest, r"\A[A-Za-z0-9_{}=,.;\s]*\Z")
                self.assertNotIn(text, c.header)

    def test_hostile_text_everywhere_else_is_refused(self):
        bad = '1"; evil(); "'
        self.refused(changed(desk(), sdkBoard=bad))
        for where in ("pins", "bindings", "leds"):
            for field in {"pins": ("role", "gpio"), "bindings": ("ref", "event"), "leds": ("ref", "mode")}[where]:
                with self.subTest(f"{where}.{field}"):
                    d = designs.full_pico()
                    d["firmware"][where][0][field] = bad
                    self.refused(d)
        for action in ({"type": bad}, key(bad), key("A", bad), media(bad), {"type": "led_toggle", "ref": bad}, None, "x"):
            with self.subTest(action):
                d = desk()
                d["firmware"]["bindings"][0]["action"] = action
                self.refused(d)
        for field in ("ref", "driver", "width", "height", "address"):
            with self.subTest(f"display.{field}"):
                d = desk()
                d["firmware"]["display"][field] = bad
                self.refused(d)

    def test_malformed_sections_are_refused_cleanly(self):
        for sections in ({"leds": ["x"]}, {"bindings": [1]}, {"display": []}, {"sensors": [None]}, {"pins": None}, {"i2c": [], "display": None}, {"usb": 3}, {"pins": [{"role": "ENC1", "gpio": 1}]}):
            with self.subTest(sections):
                d = changed(desk(), **sections)
                if sections == {"display": []}:
                    generate(d)  # an empty value means no display
                else:
                    self.refused(d)
        self.refused({})

    def test_ranges(self):
        for value in (0, 51, 8.5, True, "8", None, 10**30):
            self.refused(changed(desk(), debounceMs=value), "Debounce")
        for hz in (0, 9_999, 1_000_001, float("inf"), float("nan"), -1):
            self.refused(changed(desk(), i2c={"instance": 0, "hz": hz}))
        for product in ("", "x" * 31, "tab\t", "\ud800"):
            self.refused(changed(desk(), usb={"hid": True, "productName": product}), "product name")
        d = desk()
        d["firmware"]["display"]["title"] = "नमस्ते"
        self.refused(d, "Latin letters")

    def test_pins(self):
        def with_pin(design, role, gpio):
            for p in design["firmware"]["pins"]:
                if p["role"] == role:
                    p["gpio"] = gpio
            return design
        for gpio in (23, 24, 25, 29, 30, -1, 2.5):
            self.refused(with_pin(desk(), "SW1", gpio), "header pin")
        for gpio in (5, 11, 12, 16, 17, 25):
            self.refused(with_pin(designs.small_xiao(), "SW1", gpio), "header pin")
        self.refused(with_pin(desk(), "SW1", 3), "used by both")
        self.refused(with_pin(desk(), "I2C_SDA", 18), "cannot be SDA")
        self.refused(with_pin(designs.full_pico(), "SW1", 16))
        d = designs.make("pico", [], gpios=[], leds=[("on", 0), ("breathe", 16)])
        self.refused(d, "share a PWM output")

    def test_keyboard_actions_need_the_keyboard(self):
        self.refused(changed(desk(), usb={"hid": False, "productName": "X"}), "turned off")

    def test_matrix(self):
        def bad(change, *words):
            d = designs.number_pad()
            change(d["firmware"])
            self.refused(d, *words)
        bad(lambda f: f["matrix"]["rows"].append("ROW1"), "listed twice")
        bad(lambda f: f["matrix"]["rows"].append('ROW9"; #error'), "has no pin")
        bad(lambda f: f["matrix"].update(diodes="sideways"), "diode direction")
        bad(lambda f: f["matrix"].update(settleUs=0), "microseconds")
        bad(lambda f: f["matrix"]["keys"].append({**f["matrix"]["keys"][0]}), "listed twice")
        bad(lambda f: f["matrix"]["keys"][1].update(col=f["matrix"]["keys"][0]["col"], row=f["matrix"]["keys"][0]["row"]), "shares its row and column")
        bad(lambda f: f["matrix"]["keys"][0].update(row=7), "does not exist")
        bad(lambda f: f["layers"][0]["bindings"].append({"ref": "SW99", "action": key("A")}), "not a key")
        bad(lambda f: f["bindings"][0].update(action={"type": "layer", "layer": 3, "mode": "hold"}), "ayer")
        bad(lambda f: f["bindings"][0].update(action={"type": "modifier", "mod": "hyper"}))
        bad(lambda f: f.pop("matrix"))

    def test_a_design_without_a_matrix_mentions_none(self):
        text = generate(desk()).header + generate(desk()).source
        self.assertNotIn("KEY_COUNT", text)
        self.assertNotIn("drive", text)

    def test_encoder_data(self):
        d = desk()
        d["parts"]["alps-ec11e"]["firmware"] = None
        self.assertEqual(len(generate(d).assumptions), 1)
        d["parts"]["alps-ec11e"]["firmware"] = {"params": {"pulsesPerTurn": 15, "detents": 20}}
        self.refused(d, "detents per turn")


if __name__ == "__main__":
    unittest.main()
