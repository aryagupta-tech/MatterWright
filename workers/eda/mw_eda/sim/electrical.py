"""sim.electrical: small ngspice circuits built from IR values.

User text never reaches a netlist: node names are fixed and every number is
formatted here. Each check says what it assumed and what it cannot show.
"""
from __future__ import annotations

import math
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

from mw_engine import EngineError, Job

from ..common import check_design, run

RP2040 = "RP2040 datasheet, digital IO characteristics table"
PULLUP_OHM = (50e3, 80e3)      # RP2040 internal pull-up range
VIH = 2.0                      # RP2040 input high level at 3.3 V supply
GPIO_DEFAULT_MA = 4.0          # RP2040 default drive strength
GPIO_TOTAL_MA = 50.0           # RP2040 limit for all outputs together
RISE_LIMIT_NS = ((100_000, 1000.0), (400_000, 300.0), (1_000_000, 120.0))  # NXP UM10204
SINK_LIMIT_MA = 3.0            # NXP UM10204, standard and fast mode
PIN_F, WIRE_F = 10e-12, 50e-12
BUTTON_F = 100e-12
MODULE_PULLUP = 10e3
VIL = 0.8                      # RP2040 input low level at 3.3 V supply
OUT_LOW = (0.5, 12.0)          # RP2040 output low: at most 0.5 V at the 12 mA setting
OUT_HIGH = (3.3 - 2.62, 4.0)   # RP2040 output high: at least 2.62 V at the default 4 mA setting
PRECHARGE_US = 1.0             # the firmware drives the read lines high for at least this long
TRACK_PF_PER_CM = 1.5          # rough upper value for a narrow track on a two-layer board
KEY_PADS_F = 3e-12             # pads of one switch and one diode on a line
VT = 0.02585                   # thermal voltage at 27 C


def f(v: float) -> str:
    if not math.isfinite(v):
        raise EngineError("bad_value", "A part value is not a finite number. Correct the part's electrical data.")
    return f"{v:.6g}"


class Circuit:
    def __init__(self, d: dict[str, Any]) -> None:
        self.d = d
        self.parts = {c["ref"]: d["parts"][c["partId"]] for c in d["components"]}
        self.net_of = {(p["ref"], p["pin"]): n for n in d["nets"] for p in n["pins"]}
        self.nets = {n["name"]: n for n in d["nets"]}
        self.mcu = next((r for r, p in self.parts.items() if p["category"] == "mcu-module"), None)
        self.domains = {p["net"]: p for p in d.get("architecture", {}).get("powerDomains", [])}

    def el(self, ref: str) -> dict[str, Any]:
        return self.parts[ref].get("electrical", {})

    def is_gpio(self, net: dict[str, Any]) -> bool:
        gp = {p["number"] for p in self.parts[self.mcu]["pins"] if p["type"] in ("io", "output")} if self.mcu else set()
        return any(p["ref"] == self.mcu and p["pin"] in gp for p in net["pins"])

    def volts(self, net: str, which: str = "nominalV") -> float | None:
        return self.domains[net][which] if net in self.domains else None

    def logic(self, which: str = "nominalV") -> float:
        """Supply of the controller's outputs."""
        io = self.el(self.mcu).get("ioVoltage", 3.3) if self.mcu else 3.3
        near = [p for p in self.domains.values() if abs(p["nominalV"] - io) < 0.35]
        return near[0][which] if near else io

    def other_net(self, ref: str, net: str) -> dict[str, Any] | None:
        pins = [p["number"] for p in self.parts[ref]["pins"]]
        others = [self.net_of[(ref, p)] for p in pins if (ref, p) in self.net_of and self.net_of[(ref, p)]["name"] != net]
        return others[0] if len(others) == 1 else None

    def resistors(self, net: str) -> list[tuple[str, dict[str, Any]]]:
        out = []
        for ref in dict.fromkeys(p["ref"] for p in self.nets[net]["pins"]):
            if self.parts[ref]["category"] == "resistor" and (o := self.other_net(ref, net)):
                out.append((ref, o))
        return out

    def ohms(self, ref: str) -> tuple[float, float]:
        r = self.el(ref).get("resistanceOhm")
        if not r or r <= 0:
            raise EngineError("missing_value", f"Resistor {ref} has no resistance in its part data. Add electrical.resistanceOhm to part {self.parts[ref]['id']}.")
        return r, self.el(ref).get("toleranceRatio", 0.05)


def spice(job: Job, name: str, lines: list[str]) -> dict[str, float]:
    """Run one netlist; returns its .meas results."""
    net = job.output(f"sim/{name}.cir", "spice-netlist", "text/plain")
    net.write_text("\n".join([f"* MatterWright {name}", *lines, ".end", ""]))
    log = run(["ngspice", "-b", "-n", str(net)], 60, ok=(0, 1), code="simulation_failed")
    job.output(f"sim/{name}.log", "spice-log", "text/plain").write_text(log.replace(str(job.dir), ""))
    out = {m[1].lower(): float(m[2]) for m in re.finditer(r"^\s*(\w+)\s*=\s*([-+0-9.eE]+)", log, re.M)}
    if re.search(r"(?i)\bfatal|simulation\(s\) aborted|singular matrix", log):
        raise EngineError("simulation_failed", f"ngspice could not solve {name}. Check the part values it uses.", log[-3000:])
    return out


def need(res: dict[str, float], key: str, name: str) -> float:
    if key not in res:
        raise EngineError("simulation_failed", f"ngspice gave no result for {name}. Check the part values it uses.")
    return res[key]


def not_run(job: Job, cid: str, title: str, why: str) -> None:
    job.check(cid, title, "NOT_RUN", "circuit-simulation", why)


# -- I2C ----------------------------------------------------------------------
def i2c(job: Job, c: Circuit) -> None:
    title = "I2C signal rise time"
    buses = [i for i in c.d["architecture"]["interfaces"] if i["type"] == "i2c"]
    if not buses:
        return not_run(job, "sim.i2c_rise", title, "This design has no I2C bus.")
    rows, finds, files, assume, limits = [], [], [], [], []
    verdict = "PASS"
    for bi, bus in enumerate(buses):
        hz = float(bus["params"].get("hz") or bus["params"].get("speedHz") or 100_000)
        limit = next((ns for top, ns in RISE_LIMIT_NS if hz <= top), None)
        if limit is None:
            return not_run(job, "sim.i2c_rise", title, f"The bus runs at {hz / 1000:g} kHz, above the 1 MHz this model covers.")
        for li, line in enumerate(n for n in bus["nets"] if n in c.nets):
            pulls = [(r, o) for r, o in c.resistors(line) if o["class"] == "power"]
            refs = [r for r, _ in pulls]
            slow = [c.ohms(r)[0] * (1 + c.ohms(r)[1]) for r in refs]
            fast = [c.ohms(r)[0] * (1 - c.ohms(r)[1]) for r in refs]
            devices = sorted({p["ref"] for p in c.nets[line]["pins"] if c.parts[p["ref"]]["category"] != "resistor"})
            modules = [r for r in devices if c.el(r).get("hasI2cPullups")]
            if not slow and modules:
                known = [c.el(r).get("i2cPullupOhm") for r in modules]
                slow = fast = [k or MODULE_PULLUP for k in known]
                refs = modules
                if not all(known):
                    verdict = "REVIEW_REQUIRED" if verdict == "PASS" else verdict
                    assume.append(f"{', '.join(modules)} carries its own pull-ups; their value is not in the part data, so {MODULE_PULLUP / 1000:g} kOhm is assumed")
            elif modules:
                stated = {r: c.el(r)["i2cPullupOhm"] for r in modules if c.el(r).get("i2cPullupOhm")}
                slow += [o * 1.05 for o in stated.values()]
                fast += [o * 0.95 for o in stated.values()]
                if stated:
                    assume.append(f"Pull-ups inside {', '.join(stated)} act in parallel, with 5% tolerance")
                left = [r for r in modules if r not in stated]
                if left:
                    assume.append(f"Pull-ups of unknown value inside {', '.join(left)} are left out; they would make the line faster")
            if not slow:
                verdict = "FAIL"
                finds.append({"message": f"{line} has no pull-up resistor to a supply", "severity": "error", "refs": devices})
                continue
            v = c.volts(pulls[0][1]["name"]) if pulls else None
            vdd = v or c.logic()
            cap = PIN_F * len(devices) + WIRE_F
            rp = 1 / sum(1 / r for r in slow)
            tau = rp * cap
            name = f"i2c-{bi}-{li}"
            res = spice(job, name, [f"Vdd vdd 0 DC {f(vdd)}", f"Rp vdd bus {f(rp)}", f"Cb bus 0 {f(cap)} IC=0", f".tran {f(tau / 500)} {f(tau * 8)} UIC",
                                    f".meas tran rise TRIG v(bus) VAL={f(0.3 * vdd)} RISE=1 TARG v(bus) VAL={f(0.7 * vdd)} RISE=1"])
            ns = need(res, "rise", line) * 1e9
            sink = vdd * sum(1 / r for r in fast) * 1000
            files += [f"sim/{name}.cir", f"sim/{name}.log"]
            rows += [{"name": f"{line} rise time", "value": round(ns, 1), "unit": "ns", "op": "<=", "threshold": limit}, {"name": f"{line} pull-up current", "value": round(sink, 2), "unit": "mA", "op": "<=", "threshold": SINK_LIMIT_MA},
                     {"name": f"{line} pull-up resistance", "value": round(rp, 1), "unit": "Ohm"}, {"name": f"{line} assumed capacitance", "value": round(cap * 1e12, 1), "unit": "pF"},
                     {"name": f"{line} largest capacitance that still passes", "value": round(limit * 1e-9 / (rp * math.log(7 / 3)) * 1e12, 1), "unit": "pF"}]
            for bad, msg in ((ns > limit, f"{line} rises in {ns:.0f} ns, slower than the {limit:g} ns limit at {hz / 1000:g} kHz"), (sink > SINK_LIMIT_MA, f"{line} pull-ups draw {sink:.1f} mA, above the {SINK_LIMIT_MA:g} mA a device must sink")):
                if bad:
                    verdict = "FAIL"
                    finds.append({"message": msg, "severity": "error", "refs": refs})
    ok = {"PASS": "Every line rises within the limit for its speed.", "FAIL": "At least one line is outside its limits.", "REVIEW_REQUIRED": "The limits are met only with an assumed pull-up value."}[verdict]
    job.check("sim.i2c_rise", title, verdict, "circuit-simulation", f"ngspice released each I2C line from 0 V and timed it from 30% to 70% of the supply. {ok}", measurements=rows, findings=finds, evidenceFiles=files,
              assumptions=[f"Bus capacitance: {PIN_F * 1e12:g} pF for each connected device plus {WIRE_F * 1e12:g} pF for tracks and module wiring", "Resistors at the slow end of their tolerance", "Rise time and sink current limits: NXP UM10204", *dict.fromkeys(assume)],
              limitations=["Model: ideal supply, one resistor and one capacitor per line", "The real bus capacitance has not been measured", "Crosstalk and cable effects are not included"],
              **({"suggestion": "Use pull-ups between about 2.2 kOhm and 4.7 kOhm to the 3.3 V supply, or lower the bus speed."} if verdict == "FAIL" else {}))


# -- LEDs ---------------------------------------------------------------------
def leds(job: Job, c: Circuit) -> None:
    title = "LED current"
    refs = [r for r, p in c.parts.items() if p["category"] == "led"]
    if not refs:
        return not_run(job, "sim.led_current", title, "This design has no LEDs.")
    rows, finds, files, assume = [], [], [], []
    verdict, total = "PASS", 0.0
    gpio_max = c.el(c.mcu).get("gpioDriveMaxMa") if c.mcu else None
    if gpio_max is None:
        gpio_max = GPIO_DEFAULT_MA
        assume.append(f"The controller part gives no output limit, so the {GPIO_DEFAULT_MA:g} mA default drive strength is used ({RP2040})")

    def walk(ref: str, start: dict[str, Any]) -> tuple[str, dict[str, Any], list[str]]:
        net, seen, came = start, [], ref
        while True:
            if net["class"] in ("power", "ground"):
                return net["class"], net, seen
            if c.is_gpio(net):
                return "gpio", net, seen
            step = [(r, o) for r, o in c.resistors(net["name"]) if r != came and r not in seen]
            if len(step) != 1:
                return "open", net, seen
            came = step[0][0]
            seen.append(came)
            net = step[0][1]

    def fail(msg: str, r: list[str]) -> None:
        nonlocal verdict
        verdict = "FAIL"
        finds.append({"message": msg, "severity": "error", "refs": r})

    for i, ref in enumerate(refs):
        el = c.el(ref)
        vf = el.get("forwardVoltageV")
        side = {"a": None, "k": None}
        for p in c.parts[ref]["pins"]:
            key = {"a": "a", "k": "k", "c": "k", "+": "a", "-": "k"}.get(p["name"][:1].lower())
            if key and (ref, p["number"]) in c.net_of:
                side[key] = c.net_of[(ref, p["number"])]
        if not side["a"] or not side["k"]:
            fail(f"{ref} is not connected on both sides", [ref])
            continue
        if not vf:
            verdict = "REVIEW_REQUIRED" if verdict == "PASS" else verdict
            finds.append({"message": f"{ref} has no forward voltage in its part data, so its current was not simulated", "severity": "warning", "refs": [ref]})
            continue
        (ka, na, ra), (kk, nk, rk) = walk(ref, side["a"]), walk(ref, side["k"])
        series = ra + rk
        if ka == "open" or kk == "open" or ka == "ground" or kk == "power" and ka != "power":
            fail(f"{ref} has no working path from a supply or output to ground", [ref])
            continue
        if not series:
            fail(f"{ref} has no series resistor, so nothing limits its current", [ref])
            continue
        top = (lambda which: c.volts(na["name"], which) or c.logic(which)) if ka == "power" else c.logic
        amps = {}
        for case, volt, k, dv in (("typical", top("nominalV"), 0, 0.0), ("worst", top("maxV") if c.domains else top("nominalV") * 1.05, -1, -0.2)):
            r = sum(c.ohms(x)[0] * (1 + k * c.ohms(x)[1]) for x in series)
            drop = max(0.5, vf + dv)
            i0 = (el.get("currentTypMa") or 10.0) / 1000
            isat = i0 / (math.exp(drop / (2 * VT)) - 1)
            name = f"led-{i}-{case}"
            res = spice(job, name, [f"Vs src 0 DC {f(volt)}", f"Rs src anode {f(r)}", "D1 anode 0 LEDX", f".model LEDX D(IS={isat:.6e} N=2 TNOM=27)", ".op", ".control", "run", "let iled = -i(Vs)", "print iled", ".endc"])
            amps[case] = need(res, "iled", ref) * 1000
            files += [f"sim/{name}.cir", f"sim/{name}.log"]
        lit = "gpio" in (ka, kk)
        total += amps["worst"] if lit else 0
        rows.append({"name": f"{ref} current, typical", "value": round(amps["typical"], 2), "unit": "mA"})
        led_max = el.get("currentMaxMa")
        caps = [(led_max, "the LED's own limit")] * bool(led_max) + [(gpio_max, "the controller output limit")] * lit
        low = min(caps, default=(None, ""))
        rows.append({"name": f"{ref} current, worst case", "value": round(amps["worst"], 2), "unit": "mA", **({"op": "<=", "threshold": low[0]} if low[0] else {})})
        for cap, what in caps:
            if amps["worst"] > cap:
                fail(f"{ref} can draw {amps['worst']:.1f} mA, above {what} of {cap:g} mA", [ref, *series])
        if not led_max:
            verdict = "REVIEW_REQUIRED" if verdict == "PASS" else verdict
            finds.append({"message": f"{ref} has no maximum current in its part data", "severity": "warning", "refs": [ref]})
        if amps["typical"] < 0.2:
            finds.append({"message": f"{ref} gets only {amps['typical']:.2f} mA and may look dark", "severity": "warning", "refs": [ref]})
    if total:
        rows.append({"name": "All LED outputs together", "value": round(total, 2), "unit": "mA", "op": "<=", "threshold": GPIO_TOTAL_MA})
        if total > GPIO_TOTAL_MA:
            fail(f"The LEDs draw {total:.0f} mA from the controller outputs together, above {GPIO_TOTAL_MA:g} mA", refs)
    ok = {"PASS": "All stay within the LED and output limits.", "FAIL": "At least one is outside its limits.", "REVIEW_REQUIRED": "Some limits are missing from the part data."}[verdict]
    job.check("sim.led_current", title, verdict, "circuit-simulation", f"ngspice solved the steady current through {'the LED' if len(refs) == 1 else f'each of {len(refs)} LEDs'}. {ok}", measurements=rows, findings=finds, evidenceFiles=files,
              assumptions=["Diode model fitted to the forward voltage in the part data, at its typical current or 10 mA when none is given, with emission coefficient 2", "Worst case: highest supply, resistor at the low end of its tolerance, forward voltage 0.2 V lower",
                           "Controller outputs are treated as ideal, which gives the highest current", f"Total output limit {GPIO_TOTAL_MA:g} mA: {RP2040}", *assume],
              limitations=["Steady state at 27 degrees C", "Brightness and heating are not simulated"],
              **({"suggestion": "Use a larger series resistor for the listed LEDs."} if verdict == "FAIL" else {}))


# -- buttons ------------------------------------------------------------------
def buttons(job: Job, c: Circuit) -> None:
    title = "Button line settles before debounce"
    lines: dict[str, list[str]] = defaultdict(list)
    for ref, p in c.parts.items():
        if p["category"] in ("switch", "encoder"):
            for pin in p["pins"]:
                n = c.net_of.get((ref, pin["number"]))
                if n and n["class"] == "signal" and c.is_gpio(n) and ref not in lines[n["name"]]:
                    lines[n["name"]].append(ref)
    lines = {k: v for k, v in lines.items() if v}
    if not lines:
        return not_run(job, "sim.button_settle", title, "This design has no buttons or encoders wired to the controller.")
    window = float(c.d["firmware"]["debounceMs"]) * 1000
    vdd = c.logic("nominalV")
    groups: dict[tuple[float, float], list[str]] = defaultdict(list)
    external = []
    for net in lines:
        pulls = [r for r, o in c.resistors(net) if o["class"] == "power"]
        caps = sum(c.el(p["ref"]).get("capacitanceF") or 0 for p in c.nets[net]["pins"] if c.parts[p["ref"]]["category"] == "capacitor")
        if pulls:
            external.append(net)
        g = 1 / PULLUP_OHM[1] + sum(1 / (c.ohms(r)[0] * (1 + c.ohms(r)[1])) for r in pulls)
        groups[(round(1 / g, 3), BUTTON_F + caps * 1.2)].append(net)
    rows, finds, files = [], [], []
    for i, ((r, cap), nets) in enumerate(sorted(groups.items())):
        result = {}
        cases = (("slowest", r), ("fastest", PULLUP_OHM[0])) if r == PULLUP_OHM[1] else (("slowest", r),)
        for case, ohm in cases:
            tau = ohm * cap
            name = f"button-{i}-{case}"
            res = spice(job, name, [f"Vdd vdd 0 DC {f(vdd)}", f"Rp vdd line {f(ohm)}", f"Cl line 0 {f(cap)} IC=0", f".tran {f(tau / 500)} {f(tau * 8)} UIC", f".meas tran settle WHEN v(line)={f(VIH * vdd / 3.3)} RISE=1"])
            result[case] = need(res, "settle", nets[0]) * 1e6
            files += [f"sim/{name}.cir", f"sim/{name}.log"]
        who = ", ".join(nets)
        rows.append({"name": f"{who} settle time, slowest", "value": round(result["slowest"], 2), "unit": "us", "op": "<=", "threshold": window})
        if "fastest" in result:
            rows.append({"name": f"{who} settle time, fastest", "value": round(result["fastest"], 2), "unit": "us"})
        if result["slowest"] > window:
            finds.append({"message": f"{who} needs {result['slowest'] / 1000:.1f} ms to read as released, longer than the {window / 1000:g} ms debounce time", "severity": "error", "refs": sorted({x for n in nets for x in lines[n]})})
    every = "The line settles" if len(lines) == 1 else f"All {len(lines)} lines settle"
    job.check("sim.button_settle", title, "FAIL" if finds else "PASS", "circuit-simulation",
              f"ngspice released each button line and timed how long it takes to read as high. {'At least one line is slower than the debounce time.' if finds else f'{every} well inside the {window / 1000:g} ms debounce time.' if max(r['value'] for r in rows) < window / 2 else f'{every} inside the {window / 1000:g} ms debounce time.'}",
              measurements=rows, findings=finds, evidenceFiles=files,
              assumptions=[f"Internal pull-up between {PULLUP_OHM[0] / 1000:g} and {PULLUP_OHM[1] / 1000:g} kOhm, input high at {VIH:g} V with a 3.3 V supply: {RP2040}", f"{BUTTON_F * 1e12:g} pF of track, pin and switch capacitance on each line", "Firmware turns on the internal pull-ups",
                           *([f"External pull-ups on {', '.join(external)} work together with the internal ones"] if external else [])],
              limitations=["Contact bounce of the switch is not simulated; the debounce time has to be longer than the bounce time in the switch data sheet", "Interference picked up by long wires is not included"],
              **({"suggestion": "Raise the debounce time, or use a smaller capacitor or a stronger pull-up on the listed lines."} if finds else {}))


# -- key matrix ---------------------------------------------------------------
def matrix_keys(c: Circuit) -> list[tuple[str, str, str, str]]:
    """(switch, diode, line at the anode side, line at the cathode side), read from the nets."""
    found = []
    for ref, p in c.parts.items():
        if p["category"] != "switch":
            continue
        sides = [c.net_of.get((ref, pin["number"])) for pin in p["pins"]]
        near = next((n for n in sides if n and n["class"] == "signal" and c.is_gpio(n)), None)
        inner = next((n for n in sides if n and n["class"] == "signal" and not c.is_gpio(n)), None)
        end = next((x for x in inner["pins"] if c.parts[x["ref"]]["category"] == "diode"), None) if near and inner else None
        far = c.other_net(end["ref"], inner["name"]) if end else None
        if not end or not far or not c.is_gpio(far):
            continue
        name = next(x["name"] for x in c.parts[end["ref"]]["pins"] if x["number"] == end["pin"])
        found.append((ref, end["ref"], near["name"], far["name"]) if name == "A" else (ref, end["ref"], far["name"], near["name"]))
    return found


def matrix(job: Job, c: Circuit) -> None:
    """Two worst moments of a scan, with every limit of the data sheets at its bad end."""
    title = "Key matrix is read right within the scan time"
    keys, m = matrix_keys(c), c.d["firmware"]["matrix"]
    switches = [r for r, p in c.parts.items() if p["category"] == "switch"]
    if not keys:
        return not_run(job, "sim.matrix_scan", title, "No switch sits between two controller lines with a diode.")
    sense: dict[str, list[str]] = defaultdict(list)
    drive: dict[str, list[str]] = defaultdict(list)
    for ref, _, a, k in keys:
        sense[a].append(ref)
        drive[k].append(ref)
    dio, sw = c.el(keys[0][1]), c.el(keys[0][0])
    missing = [n for n, v in (("diodeForwardMaxV", dio.get("diodeForwardMaxV")), ("diodeForwardAtMa", dio.get("diodeForwardAtMa")), ("diodeCapacitanceMaxPf", dio.get("diodeCapacitanceMaxPf")), ("contactResistanceOhm", sw.get("contactResistanceOhm"))) if not v]
    if missing:
        return not_run(job, "sim.matrix_scan", title, f"The part data has no {', '.join(missing)}.")
    settle = float(m["settleUs"])
    board = c.d["board"]
    track = (board["widthMm"] + board["heightMm"]) / 10 * TRACK_PF_PER_CM * 1e-12
    per_key = dio["diodeCapacitanceMaxPf"] * 1e-12 + KEY_PADS_F
    rows_on, cols_on = max(map(len, sense.values())), max(map(len, drive.values()))  # keys on the fullest line of each kind
    c_sense, c_drive = PIN_F + track + rows_on * per_key, PIN_F + track + cols_on * per_key
    contact = float(sw["contactResistanceOhm"])
    low, high = OUT_LOW[0] / OUT_LOW[1] * 1000, OUT_HIGH[0] / OUT_HIGH[1] * 1000
    # Emission coefficient 1 loses the least voltage below the current in the data sheet, so the drop stays on the high side.
    isat = dio["diodeForwardAtMa"] / 1000 / (math.exp(dio["diodeForwardMaxV"] / VT) - 1)
    model = [f".model DX D(IS={isat:.6e} N=1 CJO={dio['diodeCapacitanceMaxPf']}p EG=1.11 TNOM=27)", ".model SX SW(VT=0.5 VH=0.1 RON=1m ROFF=1G)"]
    files: list[str] = []

    def solve(name: str, lines: list[str], temp: int) -> dict[str, float]:
        files.extend([f"sim/{name}.cir", f"sim/{name}.log"])
        end = PRECHARGE_US + settle
        return spice(job, name, [f".options TEMP={temp}", *model, *lines, f".tran 5n {f(end + 1)}u UIC", f".meas tran level FIND v(sense) AT={f(end)}u"])

    # 1. A key on the row before is held, with every other key of its column. The next row must read "not pressed".
    vdd, pull = c.logic("minV") if c.domains else c.logic() * 0.95, PULLUP_OHM[1]
    others = max(0, rows_on - 2)
    lines = [
        f"Vdd vdd 0 DC {f(vdd)}", f"Rp vdd sense {f(pull)}", f"Cs sense 0 {f(c_sense)} IC=0.6",
        f"Vpre pre 0 PWL(0 1 {f(PRECHARGE_US)}u 1 {f(PRECHARGE_US + 0.005)}u 0)", f"Rh vdd hi {f(high)}", "Sh hi sense pre 0 SX",
        f"Rk1 sense k1 {f(contact)}", "D1 k1 prev DX", f"Rp1 vdd prev {f(pull)}", f"Cp1 prev 0 {f(c_drive)} IC=0",
    ]
    if others:
        lines += [f"Rk2 sense k2 {f(contact / others)}", f"D2 k2 rest DX AREA={others}", f"Rp2 vdd rest {f(pull / others)}", f"Cp2 rest 0 {f(c_drive * others)} IC=0"]
    released = need(solve("matrix-released", lines, 40), "level", "the released level")

    # 2. A whole row is held. Its own line sinks the pull-ups of every column and must still read low.
    vdd, pull = c.logic("maxV") if c.domains else c.logic() * 1.05, PULLUP_OHM[0]
    lines = [
        f"Vdd vdd 0 DC {f(vdd)}", f"Rp vdd sense {f(pull)}", f"Cs sense 0 {f(c_sense)} IC={f(vdd)}",
        f"Von on 0 PWL(0 0 {f(PRECHARGE_US)}u 0 {f(PRECHARGE_US + 0.005)}u 1)", f"Rl lo 0 {f(low)}", "Sl line lo on 0 SX", f"Cl line 0 {f(c_drive)} IC={f(vdd)}",
        f"Rk1 sense k1 {f(contact)}", "D1 k1 line DX",
    ]
    if cols_on > 1:
        n = cols_on - 1
        lines += [f"Rp2 vdd more {f(pull / n)}", f"Cs2 more 0 {f(c_sense * n)} IC={f(vdd)}", f"Rk2 more k2 {f(contact / n)}", f"D2 k2 line DX AREA={n}"]
    pressed = need(solve("matrix-pressed", lines, 0), "level", "the pressed level")

    finds = []
    refs = [k[0] for k in keys]
    if len(keys) != len([r for r in switches if r in {x["ref"] for x in m["keys"]}]):
        finds.append({"message": "Some keys of the matrix have no diode between two controller lines", "severity": "error", "refs": sorted({x["ref"] for x in m["keys"]} - set(refs))})
    if released < VIH:
        finds.append({"message": f"A column is only at {released:.2f} V when the next row is read, so a key can look pressed there. {VIH:g} V are needed", "severity": "error", "refs": refs[:1]})
    if pressed > VIL:
        finds.append({"message": f"A pressed key leaves its column at {pressed:.2f} V, above the {VIL:g} V that read as low", "severity": "error", "refs": refs[:1]})
    job.check("sim.matrix_scan", title, "FAIL" if finds else "PASS", "circuit-simulation",
              "ngspice ran the two worst moments of a scan: a row that is read right after a row with a held key, and a row with every key held. " + ("At least one reads the wrong way." if finds else f"Released keys read high with {released - VIH:.2f} V to spare and pressed keys read low with {VIL - pressed:.2f} V to spare."),
              measurements=[{"name": "Level of a released key", "value": round(released, 3), "unit": "V", "op": ">=", "threshold": VIH}, {"name": "Level of a pressed key, whole row held", "value": round(pressed, 3), "unit": "V", "op": "<=", "threshold": VIL},
                            {"name": "Settling time given to each row", "value": settle, "unit": "us"}],
              findings=finds, evidenceFiles=files,
              assumptions=[f"Input low below {VIL:g} V and high above {VIH:g} V, outputs with at most 0.5 V at 12 mA low and at least 2.62 V at 4 mA high, internal pull-up between 50 and 80 kOhm: {RP2040}",
                           f"The firmware charges the columns for at least {PRECHARGE_US:g} us before each row and drives the rows at the 12 mA setting",
                           f"Diode at the largest drop in its data sheet with the least favourable fit, at 0 degrees C, and {contact:g} Ohm per contact",
                           f"{c_sense * 1e12:.0f} pF on a column and {c_drive * 1e12:.0f} pF on a row, estimated from the board size at {TRACK_PF_PER_CM:g} pF per cm of track"],
              limitations=["Switch contact resistance is a stated value, not a guaranteed maximum", "The line capacitance is an estimate, not taken from the routed copper", "Interference picked up by long tracks is not included"],
              **({"suggestion": "Give each row more time to settle, or use a diode with a lower forward voltage."} if finds else {}))


def electrical(job: Job) -> None:
    d = job.design
    check_design(d)
    version = re.search(r"ngspice-([\w.+-]+)", run(["ngspice", "--version"], 30))
    job.tool("ngspice", version[1] if version else "unknown")
    c = Circuit(d)
    for pct, msg, fn in ((10, "Simulating I2C lines", i2c), (40, "Simulating LEDs", leds), (70, "Simulating buttons", buttons)):
        job.progress(pct, msg)
        fn(job, c)
    if d["firmware"].get("matrix"):
        job.progress(85, "Simulating the key matrix")
        matrix(job, c)
    job.progress(100, "Simulation finished")
