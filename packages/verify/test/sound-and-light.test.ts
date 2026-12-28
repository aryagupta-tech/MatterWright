import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { Design, type CheckOutcome } from "@matterwright/ir";
import { checkElectrical, checkRequirements, mandatoryChecks, testPlan } from "../src/index.ts";

// The fixture the engines are tested with: screen, climate sensor, light sensor and buzzer from the real catalog.
const base = Design.parse(JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/room-display.design.json", import.meta.url), "utf8")));
const partOf = (d: Design, ref: string) => d.parts[d.components.find((c) => c.ref === ref)!.partId]!;
const get = (list: CheckOutcome[], id: string) => list.find((c) => c.checkId === id)!;
const without = (ref: string) => { const d = structuredClone(base); d.components = d.components.filter((c) => c.ref !== ref); return d; };

test("the design is sound as drawn", () => assert.deepEqual(checkElectrical(base).filter((c) => c.result !== "PASS"), []));

test("the peak pin current is worked out from the resistor and its tolerance", () => {
  const m = get(checkElectrical(base), "elec.buzzer").measurements!.find((x) => x.name === "peak_pin_current")!;
  assert.deepEqual([m.value, m.threshold], [10.6, 12]);
});

describe("faults around the buzzer", () => {
  const fault = (name: string, says: RegExp, f: (d: Design) => void) => test(name, () => {
    const d = structuredClone(base); f(d); const r = get(checkElectrical(d), "elec.buzzer");
    assert.equal(r.result, "FAIL"); assert.match(r.findings.map((x) => x.message).join(" "), says);
  });
  fault("a resistor that is too small", /above the 12 mA/, (d) => { partOf(d, "R21").electrical.resistanceOhm = 100; });
  fault("a buzzer that takes less than the pin gives", /at most 3 V/, (d) => { partOf(d, "BZ1").electrical.supplyMaxV = 3; });
  fault("no path to ground", /one side on ground/, (d) => { const g = d.nets.find((n) => n.name === "GND")!; g.pins = g.pins.filter((p) => p.ref !== "BZ1"); });
  fault("no resistor", /through a series resistor/, (d) => {
    const pin = d.nets.find((n) => n.name === "BZ1")!, inner = d.nets.find((n) => n.name === "BZ1_A")!;
    pin.pins = [...pin.pins.filter((p) => p.ref !== "R21"), ...inner.pins.filter((p) => p.ref !== "R21")];
    d.nets = d.nets.filter((n) => n !== inner);
  });
});

test("without a limit in the catalog the buzzer check does not run", () => {
  for (const f of [(d: Design) => { delete partOf(d, "BZ1").electrical.supplyMaxV; }, (d: Design) => { delete partOf(d, "U1").electrical.gpioDriveMaxMa; }]) {
    const d = structuredClone(base); f(d);
    assert.equal(get(checkElectrical(d), "elec.buzzer").result, "NOT_RUN");
  }
});

test("a light sensor at the address of the display or the climate sensor is caught", () => {
  const display = base.firmware.display!.address, climate = base.firmware.sensors.find((s) => s.ref === "U2")!.address;
  assert.equal(new Set([display, climate, base.firmware.sensors.find((s) => s.ref === "U3")!.address]).size, 3);
  for (const address of [display, climate]) {
    const d = structuredClone(base);
    d.firmware.sensors.find((s) => s.ref === "U3")!.address = address;
    partOf(d, "U3").electrical.i2cAddresses = [address];
    assert.equal(get(checkElectrical(d), "elec.i2c").result, "FAIL");
  }
  const d = structuredClone(base);
  d.firmware.sensors.find((s) => s.ref === "U3")!.address = 0x24;
  assert.equal(get(checkElectrical(d), "elec.i2c").result, "FAIL", "an address the sensor does not have");
});

describe("the I2C check follows each target pin on a shared bus", () => {
  const line = (d: Design, name: string) => d.nets.find((n) => n.name === name)!;
  const check = (d: Design) => get(checkElectrical(Design.parse(d)), "elec.i2c");
  test("firmware must map every I2C device once with the catalog driver", () => {
    for (const fault of ["missing part", "duplicate", "wrong driver"]) {
      const d = structuredClone(base), sensor = d.firmware.sensors.find((s) => s.ref === "U3")!;
      if (fault === "wrong driver") sensor.driver = "sht4x";
      else d.firmware.sensors.push({ ...sensor, ref: fault === "duplicate" ? sensor.ref : "U99" });
      assert.equal(check(d).result, "FAIL", fault);
    }
  });
  for (const ref of ["DS1", "U2", "U3"]) for (const name of ["I2C_SDA", "I2C_SCL"]) {
    test(`${ref} disconnected from ${name} while the other devices remain connected`, () => {
      const d = structuredClone(base), n = line(d, name);
      n.pins = n.pins.filter((p) => p.ref !== ref);
      const r = check(d);
      assert.equal(r.result, "FAIL");
      assert.ok(r.findings.some((f) => f.refs.includes(ref) && f.message.includes(name)));
    });
  }
  test("the light sensor clock and data wires are crossed", () => {
    const d = structuredClone(base);
    const pin = (name: string) => line(d, name).pins.find((p) => p.ref === "U3")!;
    const a = pin("I2C_SDA"), b = pin("I2C_SCL");
    [a.pin, b.pin] = [b.pin, a.pin];
    assert.equal(check(d).result, "FAIL");
  });
  test("dropping the firmware bus cannot remove either mandatory check", () => {
    const d = structuredClone(base);
    delete d.firmware.i2c;
    const ids = mandatoryChecks(d).map((m) => m.checkId);
    assert.ok(ids.includes("elec.i2c") && ids.includes("sim.i2c_rise"));
    assert.equal(check(d).result, "FAIL");
  });
  test("the rise-time model must cover both wires at the firmware clock rate", () => {
    for (const fault of ["wire", "clock"]) {
      const d = structuredClone(base), bus = d.architecture.interfaces.find((i) => i.type === "i2c")!;
      if (fault === "wire") bus.nets.pop(); else bus.params.hz = 100000;
      assert.equal(check(d).result, "FAIL", fault);
    }
  });
  test("a resistor to ground cannot serve as the data pull-up", () => {
    const d = structuredClone(base);
    for (const p of Object.values(d.parts)) delete p.electrical.hasI2cPullups;
    const rail = line(d, "+3V3");
    line(d, "GND").pins.push(...rail.pins.splice(rail.pins.findIndex((p) => p.ref === "R1"), 1));
    assert.equal(check(d).result, "FAIL");
  });
});

test("the parts are counted, and a light sensor does not count as a climate sensor", () => {
  const count = (d: Design, name: string) => get(checkRequirements(d, null), `req.${d.requirements.find((r) => r.metric?.name === name)!.id}`).result;
  for (const n of ["light_sensor_count", "buzzer_count", "temperature_sensor_count"]) assert.equal(count(base, n), "PASS", n);
  assert.equal(count(without("U3"), "light_sensor_count"), "FAIL");
  assert.equal(count(without("BZ1"), "buzzer_count"), "FAIL");
  assert.equal(count(without("U2"), "temperature_sensor_count"), "FAIL");
});

test("the release gate and the test plan ask for each part only when it is there", () => {
  const ids = (d: Design) => mandatoryChecks(d).map((m) => m.checkId), steps = (d: Design) => testPlan(d).map((p) => p.id);
  for (const id of ["elec.buzzer", "fw.buzzer", "fw.light_sensor", "fw.sensor", "elec.i2c", "mech.openings"]) assert.ok(ids(base).includes(id), id);
  assert.ok(!ids(without("U3")).includes("fw.light_sensor") && ids(without("U3")).includes("fw.sensor"));
  assert.ok(!ids(without("U2")).includes("fw.sensor") && ids(without("U2")).includes("fw.light_sensor"));
  assert.ok(!ids(without("BZ1")).some((id) => /buzzer/.test(id)));
  assert.ok(steps(base).includes("brightness") && steps(base).includes("sound"));
  assert.ok(!steps(without("U3")).includes("brightness") && !steps(without("BZ1")).includes("sound"));
});
