import type { Action, CheckOutcome, Design } from "@matterwright/ir";
import { type BuzzerEvent, type Device, type HidEvent, type LogEvent, type MatrixKey, crc8, createDevice } from "../../../packages/emulator/src/index.ts";
import { describe, expectedUsages } from "./expect.ts";
import { checkMatrix } from "./matrix.ts";
import { findText, toPng } from "./screen.ts";
import { type Wire, type Wiring, readWiring } from "./wiring.ts";

type Finding = { message: string; severity: "error" | "warning" | "info"; refs: string[] };
type Outcome = Omit<CheckOutcome, "method" | "assumptions" | "limitations" | "findings" | "measurements" | "evidenceFiles"> &
  Partial<Pick<CheckOutcome, "assumptions" | "limitations" | "measurements" | "evidenceFiles">> & { findings?: Finding[] };

const TITLES = {
  "fw.boot": "Firmware starts and keeps running",
  "fw.pin_map": "Pins match the schematic",
  "fw.buttons": "Buttons send what they are bound to",
  "fw.matrix": "Many keys at once, layers and diodes",
  "fw.encoder": "Knob sends one report per detent",
  "fw.display": "Display shows the right text",
  "fw.sensor": "Climate readings are right",
  "fw.light_sensor": "Room brightness reading is right",
  "fw.leds": "Lights follow their mode",
  "fw.buzzer": "Buzzer beeps at every press",
  "fw.usb_descriptors": "Computer recognises the USB device",
} as const;
type CheckId = keyof typeof TITLES;
/** Listed only when the design has the part. */
const RARE: ReadonlySet<CheckId> = new Set(["fw.matrix", "fw.light_sensor", "fw.buzzer"]);

const LIMITS = [
  "Emulation is not hardware testing. The compiled program ran on an emulated RP2040 (rp2040js) with modelled parts, not on a real board.",
];
const USB_LIMIT = "The USB host is emulated at the level of whole transfers. Signalling, cables, hubs and operating system drivers are not covered.";
const TRACE = "emulation-trace.json";

export interface Report { checks: CheckOutcome[]; screens: Map<string, Uint8Array>; trace: unknown; metrics: Record<string, number | string | boolean> }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const usagesOf = (e: HidEvent) => [...new Set(e.usages.map((u) => `${u.page}:${u.usage}`))].sort();
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function verify(design: Design, uf2: Uint8Array, progress: (pct: number, message: string) => void): Report {
  const fw = design.firmware;
  const wiring = readWiring(design);
  const outcomes = new Map<CheckId, Outcome>();
  const screens = new Map<string, Uint8Array>();
  const byKind = (...kinds: Wire["kind"][]) => wiring.wires.filter((w) => kinds.includes(w.kind));
  const switches = byKind("button", "encoder_switch");
  /** Everything that can be pressed: switches with a pin of their own, and keys on the matrix. */
  const pressable: { ref: string }[] = [...switches, ...wiring.keys];
  const hasMatrix = wiring.keys.length > 0 || !!fw.matrix;
  const knobs = [...new Set(byKind("encoder_a", "encoder_b").map((w) => w.ref))];
  const lights = byKind("led");
  const sounders = byKind("buzzer");
  const climates = fw.sensors.filter((s) => s.driver === "sht4x"), meters = fw.sensors.filter((s) => s.driver === "bh1750");
  const rare: Partial<Record<CheckId, boolean>> = { "fw.matrix": hasMatrix, "fw.light_sensor": meters.length > 0, "fw.buzzer": !!fw.buzzer || sounders.length > 0 };
  const listed = (Object.keys(TITLES) as CheckId[]).filter((id) => !RARE.has(id) || rare[id]);
  const bound = (ref: string, event: "press" | "cw" | "ccw"): Action | undefined => fw.bindings.find((b) => b.ref === ref && b.event === event)?.action;

  // --- physical facts about the knobs ---
  const edges: Record<string, 2 | 4> = {}, unknownKnobs: string[] = [];
  for (const ref of knobs) {
    const params = design.parts[design.components.find((c) => c.ref === ref)!.partId]?.firmware?.params ?? {};
    const ratio = (4 * Number(params.pulsesPerTurn)) / Number(params.detents);
    if (ratio === 2 || ratio === 4) edges[ref] = ratio;
    else { edges[ref] = 4; unknownKnobs.push(ref); }
  }

  /** A device wired the way the nets say, not the way the firmware section says. */
  const powerOn = (matrix: MatrixKey[] = wiring.keys) => {
    const logs: LogEvent[] = [], hid: HidEvent[] = [], states: string[] = [], tones: BuzzerEvent[] = [];
    let serial = "";
    const pins = [...new Map(wiring.wires.map((w) => [w.role, { role: w.role, gpio: w.gpio, net: w.net }])).values()];
    const device = createDevice({ uf2, firmware: { ...fw, pins, i2c: fw.i2c ?? { instance: 0, hz: 100000 } }, edgesPerDetent: edges, matrix });
    device.on("log", (e) => { logs.push(e); });
    device.on("hid", (e) => { hid.push(e); });
    device.on("buzzer", (e) => { tones.push(e); });
    device.on("state", (e) => { states.push(`${e.state}: ${e.reason}`); });
    device.on("serial", (e) => { serial += e.text; });
    return { device, logs, hid, states, tones, serial: () => serial };
  };
  type Rig = ReturnType<typeof powerOn>;
  const logged = (r: Rig, since: number, ev: string, fields: Record<string, string> = {}) =>
    r.logs.slice(since).filter((l) => l.fields.ev === ev && Object.entries(fields).every(([k, v]) => l.fields[k] === v));
  const shot = (r: Rig, name: string) => {
    if (r.device.display && !screens.has(name)) screens.set(name, toPng(r.device.framebuffer(), fw.display!.width, fw.display!.height));
  };
  const shows = (r: Rig, text: string) => (fw.display ? findText(r.device.framebuffer(), fw.display.width, fw.display.height, text) : null);

  // A measurement with a value that is easy to tell apart from any default.
  const rawT = 0x6a3d, rawH = 0x7b15;
  const frame = [rawT >> 8, rawT & 255, crc8(rawT >> 8, rawT & 255), rawH >> 8, rawH & 255, crc8(rawH >> 8, rawH & 255)];
  const wantT = -45 + (175 * rawT) / 65535, wantH = -6 + (125 * rawH) / 65535;

  // The light sensor answers with a plain count. The datasheet makes 1.2 counts one lux.
  const rawL = 0x0a3d, wantL = rawL / 1.2;

  // === fw.boot ===========================================================
  progress(10, "starting the firmware");
  let main: Rig;
  try {
    main = powerOn();
  } catch (e) {
    return unreadable(e instanceof Error ? e.message : String(e), listed);
  }
  const { device } = main;
  device.setSensorFrame(frame);
  device.setLightCounts(rawL);
  const ready = device.runUntil(() => logged(main, 0, "ready").length > 0, 1000);
  const readyMs = device.time;
  device.runUntil(() => device.usb !== null || device.usbError !== null, 1500);
  const usbMs = device.time;
  device.step(400);
  const bootFindings = (r: Rig): Finding[] => [
    ...r.states.map((s) => ({ message: s, severity: "error" as const, refs: [wiring.controller] })),
    ...(r.logs.filter((l) => l.fields.ev === "boot").length > 1 ? [{ message: "The firmware restarted by itself", severity: "error" as const, refs: [wiring.controller] }] : []),
    ...r.device.diagnostics.slice(0, 5).map((m) => ({ message: `Emulated chip: ${m}`, severity: "error" as const, refs: [wiring.controller] })),
  ];
  const alive = ready && device.state === "running" && !!wiring.controller;
  shot(main, "oled-start.png");

  if (alive) {
    progress(20, "comparing pins with the nets");
    outcomes.set("fw.pin_map", pinMap());
    progress(30, "pressing every button");
    if (pressable.length) outcomes.set("fw.buttons", buttons());
    if (hasMatrix) {
      progress(38, "pressing many keys at once");
      outcomes.set("fw.matrix", matrix());
    }
    progress(45, "turning the knobs");
    if (knobs.length) outcomes.set("fw.encoder", encoders());
    progress(55, "watching the lights");
    if (fw.leds.length || lights.length) outcomes.set("fw.leds", leds());
    progress(65, "reading the display");
    if (climates.length) outcomes.set("fw.sensor", sensors());
    if (meters.length) outcomes.set("fw.light_sensor", brightness());
    if (fw.buzzer || sounders.length) outcomes.set("fw.buzzer", buzzer());
    if (fw.display) outcomes.set("fw.display", display());
    outcomes.set("fw.usb_descriptors", usb());
    progress(90, "letting it run");
    device.step(3000); // longer than the firmware's watchdog
  }
  const troubles = bootFindings(main);
  outcomes.set("fw.boot", {
    checkId: "fw.boot", title: TITLES["fw.boot"], result: ready && !troubles.length ? "PASS" : "FAIL",
    explanation: ready && !troubles.length
      ? `The compiled firmware started in ${readyMs.toFixed(0)} ms and ran for ${(device.time / 1000).toFixed(0)} s of emulated time without a crash or restart.`
      : ready ? "The firmware started, but it crashed, restarted or touched memory it should not." : "The firmware did not report that it was ready within one second.",
    findings: troubles,
    measurements: [{ name: "Time to ready", value: Number(readyMs.toFixed(1)), unit: "ms", op: "<=", threshold: 1000 }, { name: "Time emulated", value: Math.round(device.time), unit: "ms" }],
    limitations: ["The chip's own boot ROM is replaced by a compatible one, so the first instructions after power on are not the original ones."],
  });

  // === fw.pin_map ========================================================
  function pinMap(): Outcome {
    const findings: Finding[] = wiring.problems.map((p) => ({ ...p, severity: "error" as const }));
    const wired = new Map(wiring.wires.map((w) => [w.gpio, w]));
    // A scan pulls one matrix line low for a few microseconds. Look between two scans.
    let states = device.pins();
    for (let i = 0; i < 100 && states.some((s) => s.output && wired.get(s.gpio)?.kind === "matrix"); i++) { device.step(0.02); states = device.pins(); }
    for (const w of wiring.wires) {
      const s = states[w.gpio]!, at = `GPIO ${w.gpio} (${w.role})`;
      const fail = (message: string) => findings.push({ message, severity: "error", refs: [w.ref] });
      if (w.kind === "i2c_sda" || w.kind === "i2c_scl") {
        if (s.function !== "i2c") fail(`${at} is not connected to the I2C controller`);
      } else if (w.kind === "led") {
        if (!s.output || (s.function !== "pwm" && s.function !== "sio")) fail(`${at} is not an output`);
      } else if (w.kind === "buzzer") {
        if (!s.output || s.function !== "pwm") fail(`${at} is not a tone output`);
      } else {
        if (s.function !== "sio" || s.output) fail(`${at} is not set up as an input`);
        else if (s.pull !== "up") fail(`${at} has no pull-up, so an open switch would float`);
      }
    }
    for (const s of states) {
      if (!wired.has(s.gpio) && (s.function !== "none" || s.output)) findings.push({ message: `The firmware uses GPIO ${s.gpio}, but the schematic connects nothing to it`, severity: "error", refs: [wiring.controller] });
    }
    // Pull every pin low in turn: only the control on that net may answer.
    let reacted = 0;
    for (const s of states) {
      const w = wired.get(s.gpio);
      if (w && (w.kind === "led" || w.kind === "buzzer" || w.kind === "i2c_sda" || w.kind === "i2c_scl" || w.kind === "encoder_a" || w.kind === "encoder_b" || w.kind === "matrix")) continue; // matrix lines carry many keys, see fw.buttons and fw.matrix
      const from = main.logs.length;
      device.setPin(s.gpio, 0);
      device.step(fw.debounceMs + 25);
      device.setPin(s.gpio, null);
      device.step(fw.debounceMs + 25);
      const heard = logged(main, from, "press").map((l) => l.fields.ref ?? "?");
      if (!w && heard.length) findings.push({ message: `GPIO ${s.gpio} is not connected, but pulling it low acts as ${heard.join(", ")}`, severity: "error", refs: heard });
      if (w && !(heard.length === 1 && heard[0] === w.ref)) findings.push({ message: `Closing ${w.ref} on GPIO ${s.gpio} was ${heard.length ? `taken for ${heard.join(", ")}` : "not noticed"}`, severity: "error", refs: [w.ref] });
      else if (w) reacted++;
    }
    const known = new Set(wiring.wires.map((w) => `${w.role}@${w.gpio}`));
    for (const p of fw.pins) if (!known.has(`${p.role}@${p.gpio}`)) findings.push({ message: `The firmware section puts ${p.role} on GPIO ${p.gpio}, the nets do not`, severity: "error", refs: [wiring.controller] });
    const bad = findings.length > 0;
    return {
      checkId: "fw.pin_map", title: TITLES["fw.pin_map"], result: bad ? "FAIL" : "PASS", findings,
      explanation: bad ? "The pins the running firmware uses do not match the nets of the design." : `All ${plural(wiring.wires.length, "connected pin")} are configured for what the nets connect to them, ${reacted || !hasMatrix ? `${plural(reacted, "switch", "switches")} answered on the right pin, ` : ""}and no unconnected pin is used.`,
      measurements: [{ name: "Pins connected", value: wiring.wires.length, unit: "count" }, { name: "Pins that disagree", value: findings.length, unit: "count", op: "==", threshold: 0 }],
    };
  }

  // === fw.buttons ========================================================
  function buttons(): Outcome {
    const findings: Finding[] = [];
    const bounce = Math.min(5, fw.debounceMs), settle = fw.debounceMs + bounce + 30;
    let presses = 0;
    const check = (w: { ref: string }, how: string, act: () => void, times: number) => {
      const action = bound(w.ref, "press"), want = expectedUsages(action);
      const h = main.hid.length, l = main.logs.length;
      act();
      const reports = main.hid.slice(h).map(usagesOf), n = logged(main, l, "press", { ref: w.ref }).length, up = logged(main, l, "release", { ref: w.ref }).length;
      const expected = want && fw.usb.hid ? Array.from({ length: times }, () => [want, [] as string[]]).flat() : [];
      if (n !== times || up !== times) findings.push({ message: `${w.ref}: ${how} counted as ${plural(n, "press", "presses")} and ${plural(up, "release")}, expected ${times}`, severity: "error", refs: [w.ref] });
      if (reports.length !== expected.length || !reports.every((r, i) => same(r, expected[i]!))) {
        findings.push({ message: `${w.ref} should send ${describe(action)} on ${how}, but the computer received ${main.hid.slice(h).map((e) => (e.keys.length ? e.keys.join("+") : "release")).join(", ") || "nothing"}`, severity: "error", refs: [w.ref] });
      }
      presses += times;
    };
    for (const w of pressable) {
      check(w, "a clean press", () => { device.press(w.ref); device.step(settle); device.release(w.ref); device.step(settle); }, 1);
      check(w, "a press with contact bounce", () => { device.press(w.ref, { bounceMs: bounce }); device.step(settle); device.release(w.ref, { bounceMs: bounce }); device.step(settle); }, 1);
      check(w, "a held press", () => { device.press(w.ref); device.step(600); device.release(w.ref); device.step(settle); }, 1);
      if (fw.debounceMs >= 3) check(w, "a pulse shorter than the debounce time", () => { device.press(w.ref); device.step(fw.debounceMs - 2); device.release(w.ref); device.step(settle); }, 0);
      const action = bound(w.ref, "press");
      if (action?.type === "layer" && action.mode === "toggle") { device.press(w.ref); device.step(settle); device.release(w.ref); device.step(settle); } // an odd number of presses left the layer on
    }
    // Two keys at once: both must reach the computer, and both must be released.
    const keys = pressable.filter((w) => bound(w.ref, "press")?.type === "key").slice(0, 2);
    if (keys.length === 2 && fw.usb.hid) {
      const [a, b] = keys as [{ ref: string }, { ref: string }], h = main.hid.length;
      device.press(a.ref); device.step(settle); device.press(b.ref); device.step(settle);
      const both = main.hid.at(-1), want = [...new Set([...expectedUsages(bound(a.ref, "press"))!, ...expectedUsages(bound(b.ref, "press"))!])].sort();
      device.release(a.ref); device.step(settle); device.release(b.ref); device.step(settle);
      if (!both || !same(usagesOf(both), want) || main.hid.length - h !== 4 || main.hid.at(-1)!.keys.length) findings.push({ message: `Holding ${a.ref} and ${b.ref} together did not reach the computer as both keys`, severity: "error", refs: [a.ref, b.ref] });
    }
    const unbound = pressable.filter((w) => !bound(w.ref, "press")).map((w) => w.ref);
    for (const ref of unbound) findings.push({ message: `${ref} has no action bound to it`, severity: "info", refs: [ref] });
    const bad = findings.some((f) => f.severity === "error");
    return {
      checkId: "fw.buttons", title: TITLES["fw.buttons"], result: bad ? "FAIL" : "PASS", findings, limitations: fw.usb.hid ? [USB_LIMIT] : [],
      explanation: bad ? "At least one button did not do exactly what it is bound to." : `${presses} presses on ${plural(pressable.length, "switch", "switches")} each gave exactly one press and one release with the bound action, also with ${bounce} ms of contact bounce. Pulses shorter than the debounce time were ignored.`,
      measurements: [{ name: "Presses tried", value: presses, unit: "count" }, { name: "Bounce applied", value: bounce, unit: "ms" }],
    };
  }

  // === fw.matrix =========================================================
  function matrix(): Outcome {
    const r = checkMatrix(design, wiring.keys, main, powerOn);
    if (!wiring.keys.length) r.errors.push({ message: "The firmware scans a key matrix, but the nets have none", refs: [wiring.controller] });
    const layers = fw.layers?.length ?? 0, bad = r.errors.length > 0;
    return {
      checkId: "fw.matrix", title: TITLES["fw.matrix"], result: bad ? "FAIL" : "PASS",
      findings: r.errors.slice(0, 40).map((e) => ({ ...e, severity: "error" as const })),
      explanation: bad ? "Holding several keys, or using a layer, did not give exactly the keys that were pressed."
        : `${plural(r.combinations, "combination")} of three keys that would make a fourth key appear without diodes were read as exactly three keys. ${r.rollover ? `${r.rollover} keys${wiring.keys.some((k) => bound(k.ref, "press")?.type === "modifier") ? " and every modifier" : ""} held together all reached the computer.` : ""}${layers ? ` Every key sent the right thing on ${plural(layers, "further layer")}.` : ""} With the diodes taken out of the model the extra key did appear, and with the diodes reversed no key answered, so the test can tell the difference.`,
      measurements: [
        { name: "Corner combinations held", value: r.combinations, unit: "count" }, { name: "Keys held together", value: r.rollover, unit: "count", op: ">=", threshold: Math.min(6, r.groups ? 6 : 0) },
        { name: "Presses on layers", value: r.layerPresses, unit: "count" },
      ],
      limitations: ["The matrix is modelled as ideal switches, diodes and pull-ups that settle at once. How long real lines take to settle is calculated by the electrical simulation, not here.", ...(fw.usb.hid ? [USB_LIMIT] : [])],
    };
  }

  // === fw.encoder ========================================================
  function encoders(): Outcome {
    const findings: Finding[] = [];
    let detents = 0;
    for (const ref of knobs) {
      const trials: [string, number, { edgeMs?: number; bounceMs?: number }][] = [
        ["one detent clockwise", 1, {}], ["one detent counter-clockwise", -1, {}], ["five detents clockwise", 5, { edgeMs: 4 }], ["five detents counter-clockwise", -5, { edgeMs: 4 }],
        ["three detents clockwise with contact bounce", 3, { edgeMs: 6, bounceMs: 1.5 }], ["three detents counter-clockwise with contact bounce", -3, { edgeMs: 6, bounceMs: 1.5 }],
        ["a fast spin of 15 detents clockwise", 15, { edgeMs: 0.9 }], ["a fast spin of 15 detents counter-clockwise", -15, { edgeMs: 0.9 }],
      ];
      for (const [how, n, options] of trials) {
        const event = n > 0 ? "cw" : "ccw", action = bound(ref, event), want = expectedUsages(action);
        const h = main.hid.length, l = main.logs.length;
        device.step(device.turn(ref, n, options) + 120);
        const turns = logged(main, l, "turn", { ref }), good = turns.filter((t) => t.fields.dir === event).length;
        if (good !== Math.abs(n) || turns.length !== good) findings.push({ message: `${ref}: ${how} counted as ${good} in that direction and ${turns.length - good} in the other`, severity: "error", refs: [ref] });
        const reports = main.hid.slice(h).map(usagesOf), pairs = want && fw.usb.hid ? Math.abs(n) : 0;
        const right = reports.length === 2 * pairs && reports.every((r, i) => same(r, i % 2 ? [] : want!));
        if (!right) findings.push({ message: `${ref}: ${how} should send ${describe(action)} ${plural(pairs, "time")}, the computer saw ${reports.filter((r) => want && same(r, want)).length}`, severity: "error", refs: [ref] });
        detents += Math.abs(n);
      }
    }
    for (const ref of unknownKnobs) findings.push({ message: `The catalog entry of ${ref} does not state pulsesPerTurn and detents. One pulse per detent was assumed.`, severity: "warning", refs: [ref] });
    const bad = findings.some((f) => f.severity === "error");
    return {
      checkId: "fw.encoder", title: TITLES["fw.encoder"], result: bad ? "FAIL" : unknownKnobs.length ? "REVIEW_REQUIRED" : "PASS", findings, limitations: fw.usb.hid ? [USB_LIMIT] : [],
      explanation: bad ? "The knob did not give exactly one action per detent." : `${detents} detents in both directions, slow, fast and with contact bounce, each gave exactly one action.${unknownKnobs.length ? " How many pulses the real part gives per detent is not known, so check it before you build." : ""}`,
      assumptions: unknownKnobs.map((ref) => `${ref} gives one full pulse per detent`),
      measurements: [{ name: "Detents turned", value: detents, unit: "count" }],
      ...(unknownKnobs.length ? { suggestion: "Add pulsesPerTurn and detents to the encoder's firmware parameters in the catalog." } : {}),
    };
  }

  // === fw.leds ===========================================================
  function leds(): Outcome {
    const findings: Finding[] = [];
    const duty = (w: Wire) => { const s = device.pins()[w.gpio]!; return s.duty ?? (s.output ? s.level : 0); };
    const sample = (w: Wire, ms: number) => { const v: number[] = []; for (let t = 0; t < ms; t += 20) { device.step(20); v.push(duty(w)); } return v; };
    const fire = (b: Design["firmware"]["bindings"][number]) => {
      if (b.event === "press") { device.press(b.ref); device.step(60); device.release(b.ref); device.step(60); }
      else device.step(device.turn(b.ref, b.event === "cw" ? 1 : -1) + 60);
    };
    const anyInput = switches[0];
    for (const { ref, mode } of fw.leds) {
      const w = lights.find((x) => x.ref === ref);
      const fail = (message: string) => findings.push({ message, severity: "error", refs: [ref] });
      if (!w) { fail(`${ref} is not connected to a GPIO`); continue; }
      const fresh = fw.bindings.find((b) => b.action.type === "led_toggle" && b.action.ref === ref);
      device.step(700); // let the glow of earlier presses fade
      // Earlier checks may have left it switched off. Bring it back to its starting state first.
      const startsOn = mode !== "toggle";
      const isOn = () => mode === "keypress" ? (anyInput ? (device.press(anyInput.ref), device.step(fw.debounceMs + 25), duty(w) > 0.5) : true) : Math.max(...sample(w, mode === "breathe" ? 4200 : 60)) > 0.5;
      const restore = () => { if (anyInput) { device.release(anyInput.ref); device.step(700); } };
      let on = isOn();
      restore();
      const lastToggle = logged(main, 0, "led", { ref }).at(-1);
      if (on !== (lastToggle ? lastToggle.fields.on === "1" : startsOn)) fail(`${ref} is ${on ? "lit" : "dark"} when it should not be`);
      if (fresh && on !== startsOn) { fire(fresh); device.step(600); on = isOn(); restore(); }

      if (mode === "on") {
        if (Math.min(...sample(w, 1000)) < 0.95) fail(`${ref} should stay fully lit`);
      } else if (mode === "breathe") {
        const v = sample(w, 8400);
        if (Math.min(...v) > 0.15 || Math.max(...v) < 0.9 || new Set(v.map((x) => x.toFixed(2))).size < 20) fail(`${ref} should fade up and down, it went from ${Math.min(...v).toFixed(2)} to ${Math.max(...v).toFixed(2)}`);
      } else if (mode === "keypress") {
        if (Math.max(...sample(w, 500)) > 0.02) fail(`${ref} glows without a key press`);
        if (anyInput) {
          device.press(anyInput.ref);
          const v = sample(w, 1000);
          device.release(anyInput.ref);
          device.step(700);
          if (Math.max(...v.slice(0, 5)) < 0.6) fail(`${ref} did not light on a key press`);
          if (v.at(-1)! > 0.02) fail(`${ref} did not fade after a key press`);
        } else findings.push({ message: `${ref} lights on key presses, but the device has no keys`, severity: "warning", refs: [ref] });
      } else if (!fresh) findings.push({ message: `${ref} waits to be switched on, but no control is bound to it`, severity: "warning", refs: [ref] });
      if (fresh) {
        const levels: boolean[] = [];
        for (let i = 0; i < 2; i++) { fire(fresh); device.step(600); levels.push(isOn()); restore(); }
        if (levels[0] !== !startsOn || levels[1] !== startsOn) fail(`${fresh.ref} should switch ${ref} ${startsOn ? "off and on" : "on and off"}, it was ${levels.map((x) => (x ? "on" : "off")).join(" then ")}`);
      }
    }
    for (const w of lights) if (!fw.leds.some((l) => l.ref === w.ref)) findings.push({ message: `${w.ref} is on the board, but the firmware does not drive it`, severity: "error", refs: [w.ref] });
    const bad = findings.some((f) => f.severity === "error"), odd = findings.some((f) => f.severity === "warning");
    return {
      checkId: "fw.leds", title: TITLES["fw.leds"], result: bad ? "FAIL" : odd ? "REVIEW_REQUIRED" : "PASS", findings,
      explanation: bad ? "At least one light does not behave as its mode says." : `${plural(fw.leds.length, "light")} followed ${fw.leds.length === 1 ? "its mode" : "their modes"} (${[...new Set(fw.leds.map((l) => l.mode))].join(", ")}), measured from the PWM output of each pin.`,
      measurements: [{ name: "Lights checked", value: fw.leds.length, unit: "count" }],
      limitations: ["Brightness is the share of time the pin is high. The light itself is not modelled."],
    };
  }

  /** Presses "next page" until the text appears. */
  function turnTo(r: Rig, text: string): boolean {
    const next = fw.bindings.find((b) => b.action.type === "next_page");
    for (let i = 0; i < 16; i++) {
      r.device.step(120);
      if (shows(r, text)) return true;
      if (!next) return false;
      if (next.event === "press") { r.device.press(next.ref); r.device.step(60); r.device.release(next.ref); r.device.step(60); }
      else r.device.step(r.device.turn(next.ref, next.event === "cw" ? 1 : -1) + 60);
    }
    return false;
  }

  // === fw.sensor =========================================================
  function sensors(): Outcome {
    const findings: Finding[] = [];
    const refs = climates.map((s) => s.ref), tText = wantT.toFixed(1), hText = wantH.toFixed(0);
    device.step(2000); // toasts from earlier checks disappear
    for (const ref of refs) {
      const got = logged(main, 0, "climate", { ref })[0];
      const t = Number(got?.fields.t_c100) / 100, h = Number(got?.fields.rh_c100) / 100;
      if (!got) findings.push({ message: `${ref} was never read`, severity: "error", refs: [ref] });
      else if (Math.abs(t - wantT) > 0.011 || Math.abs(h - wantH) > 0.011) findings.push({ message: `${ref} sent ${wantT.toFixed(2)} °C and ${wantH.toFixed(2)} %, the firmware understood ${t} °C and ${h} %`, severity: "error", refs: [ref] });
    }
    if (fw.display) {
      if (!turnTo(main, tText)) findings.push({ message: `The display does not show ${tText}`, severity: "error", refs });
      else if (!shows(main, hText) || !shows(main, "°C") || !shows(main, "%")) findings.push({ message: `The display shows the temperature but not ${hText} % and both units`, severity: "error", refs });
      shot(main, "oled-climate.png");
    }
    // The same device with a sensor whose checksums are wrong from the start.
    const noisy = powerOn();
    noisy.device.setSensorFrame(frame);
    noisy.device.setSensorNoise(true);
    noisy.device.step(1500);
    if (!logged(noisy, 0, "sensor", { state: "bad_crc" }).length) findings.push({ message: "A reading with a wrong checksum was not reported", severity: "error", refs });
    if (logged(noisy, 0, "climate").length || shows(noisy, tText)) findings.push({ message: "A reading with a wrong checksum was used", severity: "error", refs });
    // And one that is not there at all.
    const absent = powerOn();
    for (const ref of refs) absent.device.connect(ref, false);
    absent.device.step(1500);
    if (logged(absent, 0, "sensor", { state: "missing" }).filter((l) => refs.includes(l.fields.ref ?? "")).length !== refs.length) findings.push({ message: "A missing sensor was not reported", severity: "error", refs });
    findings.push(...bootFindings(noisy), ...bootFindings(absent));
    // When the sensor is read often enough: a bad reading must not replace a good one.
    const slowest = Math.max(...climates.map((s) => s.periodMs));
    if (slowest <= 5000) {
      const l = main.logs.length;
      device.setClimate(-12.34, 71);
      device.setSensorNoise(true);
      device.step(slowest + 200);
      if (logged(main, l, "climate").length || (fw.display && !shows(main, tText))) findings.push({ message: "A bad reading replaced the last good one", severity: "error", refs });
      device.setSensorNoise(false);
      device.step(slowest * 2 + 200);
      const after = logged(main, l, "climate").at(-1);
      if (Math.abs(Number(after?.fields.t_c100) + 1234) > 1 || (fw.display && !shows(main, "-12.3"))) findings.push({ message: "The firmware did not recover after bad readings, or shows a negative temperature wrongly", severity: "error", refs });
      device.setSensorFrame(frame);
      device.step(slowest + 200);
    }
    const bad = findings.length > 0;
    return {
      checkId: "fw.sensor", title: TITLES["fw.sensor"], result: bad ? "FAIL" : "PASS", findings, evidenceFiles: fw.display ? ["oled-climate.png"] : [],
      explanation: bad ? "The firmware did not handle the sensor correctly." : `A sensor frame that stands for ${wantT.toFixed(2)} °C and ${wantH.toFixed(2)} % ${fw.display ? `appeared on the display as ${tText} °C and ${hText} %` : "was reported with these values"}. Readings with a wrong checksum were rejected, and a missing sensor was reported.`,
      measurements: [{ name: "Temperature error", value: Number(Math.abs(Number(logged(main, 0, "climate")[0]?.fields.t_c100) / 100 - wantT).toFixed(4)) || 0, unit: "°C", op: "<=", threshold: 0.011 }],
      limitations: ["The sensor is a model of its datasheet protocol. Accuracy, self-heating and air flow in the case are not covered."],
    };
  }

  // === fw.light_sensor ===================================================
  function brightness(): Outcome {
    const findings: Finding[] = [], refs = meters.map((s) => s.ref), near = (l: LogEvent | undefined, lux: number) => !!l && Math.abs(Number(l.fields.lux_x10) / 10 - lux) <= 0.1;
    const fail = (message: string) => findings.push({ message, severity: "error", refs });
    const text = wantL.toFixed(0), period = Math.max(...meters.map((s) => s.periodMs)), home = (r: Rig, t: string) => !fw.display || turnTo(r, t);
    device.step(2000); // toasts from earlier checks disappear
    const first = logged(main, 0, "light")[0];
    if (!first) fail(`${refs.join(", ")} was never read`);
    else if (!near(first, wantL)) fail(`${refs[0]} sent a count that means ${wantL.toFixed(1)} lux, the firmware understood ${Number(first.fields.lux_x10) / 10} lux`);
    if (!home(main, text) || (fw.display && !shows(main, "lux"))) fail(`The display does not show ${text} lux`);
    shot(main, "oled-light.png");
    // A sensor that is not there at all.
    const absent = powerOn();
    for (const ref of refs) absent.device.connect(ref, false);
    absent.device.step(1500);
    if (logged(absent, 0, "sensor", { state: "missing" }).filter((l) => refs.includes(l.fields.ref ?? "")).length !== refs.length) fail("A missing sensor was not reported");
    if (logged(absent, 0, "light").length) fail("The firmware reported a brightness without a sensor");
    findings.push(...bootFindings(absent));
    // From dark to the brightest count, then unplugged and plugged in again.
    if (period <= 5000) {
      for (const counts of [0, 65534]) {
        const l = main.logs.length, lux = counts / 1.2;
        device.setLightCounts(counts);
        device.step(period * 2 + 300);
        if (!near(logged(main, l, "light").at(-1), lux)) fail(`A count of ${counts} should read ${lux.toFixed(1)} lux`);
        if (counts && !home(main, lux.toFixed(0))) fail(`The display does not show ${lux.toFixed(0)} lux`);
      }
      for (const ref of refs) device.connect(ref, false);
      device.step(period * 4 + 300);
      if (fw.display && shows(main, (65534 / 1.2).toFixed(0))) fail("The display still shows the old brightness after the sensor stopped answering");
      device.setLightCounts(rawL);
      for (const ref of refs) device.connect(ref, true);
      const l = main.logs.length;
      device.step(period * 2 + 300);
      if (!near(logged(main, l, "light").at(-1), wantL) || !home(main, text)) fail("The firmware did not read the sensor again after it was plugged back in");
    }
    const bad = findings.length > 0;
    return {
      checkId: "fw.light_sensor", title: TITLES["fw.light_sensor"], result: bad ? "FAIL" : "PASS", findings, evidenceFiles: screens.has("oled-light.png") ? ["oled-light.png"] : [],
      explanation: bad ? "The firmware did not handle the light sensor correctly." : `A sensor count of ${rawL}, which stands for ${wantL.toFixed(1)} lux, ${fw.display ? `appeared on the display as ${text} lux` : "was reported with this value"}. Darkness, the brightest count and an unplugged sensor were handled too.`,
      measurements: [{ name: "Brightness error", value: Number(Math.abs(Number(first?.fields.lux_x10) / 10 - wantL).toFixed(3)) || 0, unit: "lux", op: "<=", threshold: 0.1 }],
      limitations: ["The sensor is a model of its datasheet protocol. How much light reaches it through the case is not covered."],
    };
  }

  // === fw.buzzer =========================================================
  function buzzer(): Outcome {
    const want = fw.buzzer, refs = [...new Set([...sounders.map((w) => w.ref), ...(want ? [want.ref] : [])])], findings: Finding[] = [];
    const fail = (message: string) => findings.push({ message, severity: "error", refs });
    let beeps = 0, last = { hz: 0, ms: 0 };
    if (!want) fail(`${refs.join(", ")} is on the board, but the firmware does not drive it`);
    else if (!sounders.some((w) => w.ref === want.ref)) fail(`${want.ref} is not connected to a GPIO`);
    else {
      const rated = Number(design.parts[design.components.find((c) => c.ref === want.ref)?.partId ?? ""]?.firmware?.params.toneHz);
      if (Number.isFinite(rated) && rated !== want.toneHz) fail(`${want.ref} is made for ${rated} Hz, the design asks for ${want.toneHz} Hz`);
      const r = powerOn();
      /** Everything heard while `act` runs, as one entry per beep. */
      const hear = (act: () => void) => {
        const from = r.tones.length;
        act();
        const heard: { hz: number; duty: number; ms: number }[] = [];
        for (const [i, e] of r.tones.slice(from).entries()) {
          if (e.hz > 0) heard.push({ hz: e.hz, duty: e.duty, ms: (r.tones[from + i + 1]?.t ?? Infinity) - e.t });
        }
        return heard;
      };
      const expect = (how: string, n: number, act: () => void) => {
        const heard = hear(act);
        if (heard.length !== n) fail(`${how} gave ${plural(heard.length, "beep")}, expected ${n}`);
        for (const b of heard) {
          if (Math.abs(b.hz - want.toneHz) > want.toneHz * 0.02) fail(`${how} sounded at ${b.hz.toFixed(0)} Hz instead of ${want.toneHz} Hz`);
          if (Math.abs(b.duty - 0.5) > 0.05) fail(`${how} gave a lopsided wave, high for ${(b.duty * 100).toFixed(0)} % of the time`);
          if (Math.abs(b.ms - want.beepMs) > 10) fail(`${how} lasted ${Number.isFinite(b.ms) ? `${b.ms.toFixed(0)} ms` : "until the end"} instead of ${want.beepMs} ms`);
          last = { hz: b.hz, ms: b.ms };
        }
        beeps += n;
      };
      const quiet = want.beepMs + 60;
      expect("Starting the device", 1, () => r.device.step(700 + quiet));
      expect("Leaving it alone", 0, () => r.device.step(1000));
      for (const w of pressable) expect(`Pressing ${w.ref}`, 1, () => { r.device.press(w.ref); r.device.step(400 + quiet); r.device.release(w.ref); r.device.step(quiet); });
      const s = r.device.pins()[sounders.find((w) => w.ref === want.ref)!.gpio]!;
      if (s.duty !== 0) fail(`${want.ref} is left with a steady voltage between beeps`);
      findings.push(...bootFindings(r));
    }
    const bad = findings.length > 0;
    return {
      checkId: "fw.buzzer", title: TITLES["fw.buzzer"], result: bad ? "FAIL" : "PASS", findings,
      explanation: bad ? "The buzzer does not sound as designed." : `The buzzer gave one ${last.ms.toFixed(0)} ms beep at ${last.hz.toFixed(0)} Hz at start${pressable.length ? " and one for each press" : ""}, and was silent in between.`,
      measurements: [{ name: "Beeps checked", value: beeps, unit: "count" }, { name: "Tone", value: Math.round(last.hz), unit: "Hz" }],
      limitations: ["The tone is read from the PWM output of the pin. How loud it is through the case is not covered."],
    };
  }

  // === fw.display ========================================================
  function display(): Outcome {
    const d = fw.display!, findings: Finding[] = [], refs = [d.ref];
    const fail = (message: string) => findings.push({ message, severity: "error", refs });
    let title = d.title.trim();
    const fb = device.framebuffer();
    if (!fb.includes(1)) fail("The display stays dark");
    for (const p of device.display!.problems()) fail(`Display setup: ${p}`);
    if (device.i2cHz > (fw.i2c?.hz ?? 0) * 1.02) fail(`The I2C bus runs at ${device.i2cHz} Hz, faster than the ${fw.i2c?.hz} Hz of the design`);
    if (title && fb.includes(1) && !shows(main, title)) {
      while (title && !shows(main, title)) title = title.slice(0, -1).trimEnd();
      if (title.length * 2 < d.title.trim().length) fail(`The title "${d.title}" is not on the display`);
      else findings.push({ message: `The title does not fit. The display shows "${title}"`, severity: "warning", refs });
    }
    // The last action must be readable on the screen.
    const LABEL: Record<string, string> = { volume_up: "Volume up", volume_down: "Volume down", mute: "Mute", play_pause: "Play / pause", next: "Next track", previous: "Previous track", stop: "Stop" };
    let read = 0;
    for (const w of switches) {
      const a = bound(w.ref, "press");
      const text = a?.type === "media" ? LABEL[a.usage] : a?.type === "key" && /^[A-Z0-9]$/i.test(a.key) && !a.mods.length ? a.key.toUpperCase() : undefined;
      if (!text) continue;
      device.press(w.ref); device.step(120); device.release(w.ref); device.step(120);
      if (shows(main, text)) read++;
      else fail(`Pressing ${w.ref} does not show "${text}"`);
    }
    shot(main, "oled.png");
    const next = fw.bindings.find((b) => b.action.type === "next_page");
    if (next) {
      const seen = new Set<string>();
      device.step(1800);
      for (let i = 0; i < 8; i++) {
        const now = Buffer.from(device.framebuffer()).toString("latin1");
        if (seen.has(now)) break;
        seen.add(now);
        screens.set(`oled-page-${i + 1}.png`, toPng(device.framebuffer(), d.width, d.height));
        if (next.event === "press") { device.press(next.ref); device.step(60); device.release(next.ref); device.step(140); }
        else device.step(device.turn(next.ref, next.event === "cw" ? 1 : -1) + 140);
      }
      if (seen.size < 2) fail(`${next.ref} is bound to the next page, but the picture does not change`);
    }
    // Without the display, and with a bus that hangs, everything else must go on.
    const dark = powerOn();
    dark.device.connect(d.ref, false);
    dark.device.step(1200);
    if (!logged(dark, 0, "display", { ref: d.ref, state: "missing" }).length) fail("A missing display was not reported");
    dark.device.connect(d.ref, true);
    dark.device.step(2600);
    if (!shows(dark, title) && title) fail("A display that is plugged in later stays dark");
    dark.device.setI2cFault("hang");
    dark.device.step(600);
    const w = switches[0], l = dark.logs.length;
    if (w) {
      dark.device.press(w.ref); dark.device.step(fw.debounceMs + 40); dark.device.release(w.ref); dark.device.step(fw.debounceMs + 40);
      if (logged(dark, l, "press", { ref: w.ref }).length !== 1) fail("Buttons stop working while the I2C bus hangs");
    }
    dark.device.step(2500);
    if (!logged(dark, 0, "i2c_timeout").length) fail("A hanging I2C bus was not noticed");
    dark.device.setI2cFault("none");
    dark.device.step(4500);
    if (title && !shows(dark, title)) fail("The display did not come back after the I2C bus recovered");
    findings.push(...bootFindings(dark));
    const bad = findings.some((f) => f.severity === "error");
    return {
      checkId: "fw.display", title: TITLES["fw.display"], result: bad ? "FAIL" : findings.length ? "REVIEW_REQUIRED" : "PASS", findings, evidenceFiles: [...screens.keys()],
      explanation: bad ? "The display does not work as designed." : `The display answered at address 0x${d.address.toString(16)}, was set up for ${d.width} by ${d.height} pixels, and shows ${title ? `the title "${title}"` : "a picture"}${read ? ` and the last action for ${plural(read, "button")}` : ""}. The device kept working without the display and with a hanging I2C bus.`,
      measurements: [{ name: "I2C clock", value: device.i2cHz, unit: "Hz", op: "<=", threshold: Math.round((fw.i2c?.hz ?? 0) * 1.02) }, { name: "Lit pixels", value: fb.reduce((a, b) => a + b, 0), unit: "count", op: ">=", threshold: 1 }],
      limitations: ["The display is a model of the SSD1306 controller. Brightness, colour and module variants with another controller are not covered."],
    };
  }

  // === fw.usb_descriptors ================================================
  function usb(): Outcome {
    const findings: Finding[] = [], u = device.usb, refs = [wiring.controller];
    const fail = (message: string) => findings.push({ message, severity: "error", refs });
    if (!u) fail(device.usbError ?? "The device never attached to the USB bus");
    else {
      if (u.product !== fw.usb.productName) fail(`The device calls itself "${u.product}" instead of "${fw.usb.productName}"`);
      if (u.maxPowerMa > 500) fail(`The device asks for ${u.maxPowerMa} mA, a USB 2.0 port gives at most 500 mA`);
      if (!u.serialPort) fail("The serial port for the log is missing");
      else if (!main.serial().includes("ev=ready")) fail("The log does not arrive on the serial port");
      if (fw.usb.hid !== !!u.hid) fail(fw.usb.hid ? "The keyboard interface is missing" : "The device offers a keyboard although the design turns it off");
      if (u.hid) {
        const { parsed } = u.hid;
        if (!parsed.applications.includes("1:6")) fail("The report descriptor has no keyboard collection");
        if (!parsed.applications.includes("12:1")) fail("The report descriptor has no consumer control collection");
        const covers = (page: number, usage: number) => parsed.inputs.some((f) => f.page === page && !f.constant && (f.usages.includes(usage) || (f.usageMin <= usage && usage <= f.usageMax)));
        for (const b of [...fw.bindings, ...(fw.layers ?? []).flatMap((l) => l.bindings)]) for (const key of expectedUsages(b.action) ?? []) {
          const [page, usage] = key.split(":").map(Number) as [number, number];
          if (!covers(page, usage)) fail(`The report descriptor has no room for ${describe(b.action)}`);
        }
      }
    }
    const bad = findings.length > 0;
    return {
      checkId: "fw.usb_descriptors", title: TITLES["fw.usb_descriptors"], result: bad ? "FAIL" : "PASS", findings,
      explanation: bad ? "The emulated computer could not use the device as designed." : `An emulated computer enumerated "${u!.product}" ${u!.hid ? "as a keyboard with media keys and a serial port, and its report descriptor covers every binding" : "as a serial port"}.`,
      measurements: [{ name: "Time to attach", value: Number(usbMs.toFixed(0)), unit: "ms" }, ...(u ? [{ name: "Power requested", value: u.maxPowerMa, unit: "mA", op: "<=" as const, threshold: 500 }] : [])],
      limitations: [USB_LIMIT, "The USB vendor and product numbers are from the pid.codes test range. A product that is sold needs its own."],
    };
  }

  // === results ===========================================================
  const absent: Partial<Record<CheckId, string>> = {
    "fw.buttons": "The design has no buttons.", "fw.encoder": "The design has no knob.", "fw.display": "The design has no display.",
    "fw.sensor": "The design has no climate sensor.", "fw.leds": "The design has no lights.",
  };
  const checks = listed.map((id): CheckOutcome => {
    const o = outcomes.get(id) ?? { checkId: id, title: TITLES[id], result: "NOT_RUN" as const, explanation: alive ? absent[id]! : "The firmware did not start, so this was not tested." };
    const ran = o.result !== "NOT_RUN";
    return { method: "firmware-emulation", assumptions: [], findings: [], ...o, measurements: o.measurements ?? [], limitations: ran ? [...LIMITS, ...(o.limitations ?? [])] : [], evidenceFiles: ran ? [TRACE, ...(o.evidenceFiles ?? [])] : [] };
  });
  const u = device.usb;
  return {
    checks, screens,
    metrics: { emulatedSeconds: Math.round(device.time / 1000), bootMs: Math.round(readyMs), hidReports: main.hid.length },
    trace: {
      about: "Recorded while the compiled firmware ran in an emulator. Not a measurement of hardware.",
      emulator: "rp2040js 1.4.4",
      wiringFromNets: wiring.wires,
      pins: device.pins().filter((p) => p.function !== "none").map(({ gpio, role, function: fn, output, pull }) => ({ gpio, role, function: fn, output, pull })),
      usb: u && { vendorId: u.vendorId, productId: u.productId, manufacturer: u.manufacturer, product: u.product, interfaces: u.interfaces, deviceDescriptor: hex(u.raw.device), configurationDescriptor: hex(u.raw.configuration), ...(u.hid ? { hidReportDescriptor: hex(u.hid.reportDescriptor) } : {}) },
      log: main.logs.slice(0, 3000).map((l) => l.line),
      hidReports: main.hid.slice(0, 3000).map((e) => ({ t: Number(e.t.toFixed(2)), report: hex(e.data), keys: e.keys })),
    },
  };
}

/** The file is not firmware at all, so nothing can be tried. */
function unreadable(reason: string, listed: CheckId[]): Report {
  const checks = listed.map((id): CheckOutcome => {
    const boot = id === "fw.boot";
    return {
      checkId: id, title: TITLES[id], method: "firmware-emulation", result: boot ? "FAIL" : "NOT_RUN",
      explanation: boot ? "The firmware file cannot be loaded." : "The firmware did not start, so this was not tested.",
      findings: boot ? [{ message: reason, severity: "error", refs: [] }] : [],
      measurements: [], assumptions: [], limitations: boot ? LIMITS : [], evidenceFiles: boot ? [TRACE] : [],
    };
  });
  return { checks, screens: new Map(), metrics: {}, trace: { about: "The firmware file could not be loaded.", reason } };
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
