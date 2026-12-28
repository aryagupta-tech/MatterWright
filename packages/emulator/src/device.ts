import { BasePeripheral, type Logger, type RP2040, Simulator } from "rp2040js";
import type { Firmware } from "@matterwright/ir";
import { Bh1750 } from "./bh1750.ts";
import { BOOTROM_BASE64 } from "./bootrom.ts";
import { type HidUsage, PAGE_KEYBOARD, decodeReport, usageName } from "./hid.ts";
import { I2cBus, type I2cFault, type I2cTransfer } from "./i2c.ts";
import { Sht4x } from "./sht4x.ts";
import { Ssd1306 } from "./ssd1306.ts";
import { parseUf2 } from "./uf2.ts";
import { type UsbDevice, UsbHost } from "./usb-host.ts";

export interface DeviceOptions {
  uf2: Uint8Array;
  /** Says what is wired to which GPIO. The emulated chip runs only what is in `uf2`. */
  firmware: Firmware;
  /**
   * Quadrature transitions between two detents of the physical knob, per
   * reference: 4 when it gives one pulse per detent, 2 when it gives one pulse
   * per two detents. Without it, the value the firmware reports is used.
   */
  edgesPerDetent?: Record<string, 2 | 4>;
  /** Switches between row and column lines. Without it, the matrix the firmware was generated from is used. */
  matrix?: MatrixKey[];
}

/** A switch between two lines, named by pin role, in series with a diode. */
export interface MatrixKey {
  ref: string;
  row: string;
  col: string;
  /** Which way current passes: from the column to the row, the other way, or both ways when the diode is missing. */
  diode: "col2row" | "row2col" | "none";
}

export interface HidEvent {
  t: number;
  type: "keyboard" | "consumer";
  /** Everything held down after this report, e.g. ["ctrl", "Z"] or ["volume_up"]. Empty means released. */
  keys: string[];
  usages: HidUsage[];
  reportId: number;
  data: Uint8Array;
}
export interface DisplayEvent { t: number; framebuffer: Uint8Array; width: number; height: number; on: boolean; contrast: number }
export interface LogEvent { t: number; line: string; fields: Record<string, string> }
export interface LedEvent { t: number; ref: string; gpio: number; brightness: number }
/** Sent when a buzzer starts, stops or changes. `hz` is 0 when it is silent. */
export interface BuzzerEvent { t: number; ref: string; gpio: number; hz: number; duty: number }
export interface UsbEvent { t: number; device: UsbDevice }
export interface StateEvent { t: number; state: DeviceState; reason: string }
export type DeviceState = "running" | "bootloader" | "crashed";
export interface EventMap { hid: HidEvent; display: DisplayEvent; log: LogEvent; led: LedEvent; buzzer: BuzzerEvent; usb: UsbEvent; i2c: I2cTransfer; serial: { t: number; text: string }; state: StateEvent }

export type PinFunction = "none" | "spi" | "uart" | "i2c" | "pwm" | "sio" | "pio0" | "pio1" | "clock" | "usb";
export interface PinState {
  gpio: number;
  /** Role in the wiring, e.g. SW1, or null when nothing is connected. */
  role: string | null;
  function: PinFunction;
  output: boolean;
  pull: "none" | "up" | "down" | "both";
  level: 0 | 1;
  /** Share of the time the output is high, for a PWM pin. */
  duty: number | null;
}

export interface PressOptions {
  /** Contact bounce: how long the contact chatters before it settles, in ms. */
  bounceMs?: number;
}
export interface TurnOptions {
  /** Emulated time between two contact changes. The default is a brisk turn. */
  edgeMs?: number;
  bounceMs?: number;
}

const FUNCTIONS: PinFunction[] = ["none", "spi", "uart", "i2c", "pwm", "sio", "pio0", "pio1", "clock", "usb"];
const PWM_BASE = 0x40050000;
const TRACE_MAGIC = "MWTRACE1";
const CHUNK_MS = 4;
/** Contact levels of a knob turned clockwise: A opens and closes before B. */
const GRAY: [0 | 1, 0 | 1][] = [[1, 1], [0, 1], [0, 0], [1, 0]];

/** Flash cache and QSPI pad registers: accepted without a warning, they do nothing here. */
class Registers extends BasePeripheral {
  private readonly values = new Map<number, number>();
  override readUint32(offset: number): number { return this.values.get(offset) ?? 0; }
  override writeUint32(offset: number, value: number): void { this.values.set(offset, value); }
}

export class Device {
  readonly firmware: Firmware;
  /** Warnings from the emulated chip, such as access to unmapped memory. */
  readonly diagnostics: string[] = [];
  private readonly image: ReturnType<typeof parseUf2>;
  private readonly roles = new Map<string, number>();
  private readonly roleOf = new Map<number, string>();
  private readonly listeners: { [K in keyof EventMap]: Set<(e: EventMap[K]) => void> } = {
    hid: new Set(), display: new Set(), log: new Set(), led: new Set(), buzzer: new Set(), usb: new Set(), i2c: new Set(), serial: new Set(), state: new Set(),
  };
  private readonly edges: Record<string, number>;
  private readonly driven = new Map<number, 0 | 1>();
  private readonly knobs = new Map<string, { phase: number; free: number }>();
  private readonly keys = new Map<string, { row: number; col: number; diode: MatrixKey["diode"] }>();
  private readonly lines = new Set<number>(); // GPIOs of the matrix
  private readonly closed = new Set<string>(); // keys whose contact is made
  private readonly panel: Ssd1306 | null = null;
  private readonly climate = new Map<string, Sht4x>();
  private readonly light = new Map<string, Bh1750>();
  private chip!: RP2040;
  private clock!: Simulator["clock"];
  private readonly levels = new Uint8Array(30);
  private host!: UsbHost;
  private bus: I2cBus | null = null;
  private currentState: DeviceState = "running";
  private origin = 0; // emulated ms before the last restart
  private trace = { at: -1, read: 0, partial: "" };
  private lastVersion = -1;
  private brightness = new Map<string, number>();
  private tone = { hz: 0, duty: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wall = 0;
  private busyMs = 0;
  private ranMs = 0;

  constructor(options: DeviceOptions) {
    this.firmware = options.firmware;
    this.image = parseUf2(options.uf2);
    this.edges = { ...options.edgesPerDetent };
    for (const p of this.firmware.pins) {
      this.roles.set(p.role, p.gpio);
      this.roleOf.set(p.gpio, p.role);
      if (p.role.endsWith("_A") && !p.role.startsWith("I2C")) this.knobs.set(p.role.slice(0, -2), { phase: 0, free: 0 });
    }
    const m = this.firmware.matrix;
    for (const k of options.matrix ?? m?.keys.map((k): MatrixKey => ({ ref: k.ref, row: m.rows[k.row]!, col: m.cols[k.col]!, diode: m.diodes })) ?? []) {
      const row = this.roles.get(k.row), col = this.roles.get(k.col);
      if (row === undefined || col === undefined) throw new Error(`${k.ref} is on a line without a pin`);
      this.keys.set(k.ref, { row, col, diode: k.diode });
      this.lines.add(row).add(col);
    }
    const d = this.firmware.display;
    if (d) this.panel = new Ssd1306(d.address, d.width, d.height);
    for (const s of this.firmware.sensors) {
      if (s.driver === "bh1750") this.light.set(s.ref, new Bh1750(s.address, () => this.time));
      else this.climate.set(s.ref, new Sht4x(s.address, () => this.time));
    }
    this.power(0, []);
  }

  // --- time -------------------------------------------------------------------

  /** Emulated milliseconds since power on. */
  get time(): number { return this.origin + this.clock.nanos / 1e6; }
  get state(): DeviceState { return this.currentState; }
  get usb(): UsbDevice | null { return this.host.device; }
  get usbError(): string | null { return this.host.error; }
  get running(): boolean { return this.timer !== null; }
  /** Emulated time divided by the time it took, over everything run so far. */
  get speed(): number { return this.busyMs ? this.ranMs / this.busyMs : 0; }

  /** Runs in real time until stop(). Works in slices of a few ms, so a page stays responsive. */
  start(options: { sliceMs?: number } = {}): void {
    if (this.timer !== null) return;
    const budget = options.sliceMs ?? 5;
    this.wall = performance.now();
    const slice = () => {
      const begin = performance.now();
      // After a pause (hidden tab, slow machine) carry on from now instead of racing to catch up.
      const target = this.time + Math.min(begin - this.wall, 50);
      this.wall = begin;
      while (this.time < target && performance.now() - begin < budget) this.step(Math.min(1, target - this.time));
      if (this.timer !== null) this.timer = setTimeout(slice, 4);
    };
    this.timer = setTimeout(slice, 0);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Runs for `ms` of emulated time, as fast as the machine allows. */
  step(ms: number): void {
    const began = performance.now();
    const end = this.time + ms;
    while (this.time < end - 1e-6) {
      const before = this.time;
      this.run(Math.min(CHUNK_MS, end - before));
      this.observe();
    }
    this.busyMs += performance.now() - began;
    this.ranMs += ms;
  }

  /** Runs until `done` holds, checking every millisecond. Returns false after `limitMs`. */
  runUntil(done: () => boolean, limitMs: number): boolean {
    const end = this.time + limitMs;
    while (!done()) {
      if (this.time >= end) return false;
      this.step(1);
    }
    return true;
  }

  private run(ms: number): void {
    const { chip, clock } = this, { core } = chip;
    const end = clock.nanos + ms * 1e6;
    while (clock.nanos < end && this.chip === chip) {
      if (this.currentState !== "running") { clock.tick(end - clock.nanos); return; }
      const cycle = 1e9 / chip.clkSys;
      for (let i = 0; i < 256 && clock.nanos < end; i++) {
        if (core.waiting) {
          // Asleep: jump to whatever happens next.
          const next = clock.nanosToNextAlarm;
          clock.tick(Math.min(next, end - clock.nanos));
          if (next === 0 && core.waiting && clock.nanosToNextAlarm === 0) clock.tick(end - clock.nanos);
        } else {
          clock.tick(core.executeInstruction() * cycle);
        }
      }
    }
  }

  // --- power -----------------------------------------------------------------

  /** Turns the device off and on again. */
  reset(): void {
    this.origin = this.time;
    this.power(0, []);
    this.setState("running", "power");
  }

  private power(reason: number, scratch: number[]): void {
    const { rp2040: chip, clock } = new Simulator();
    this.chip = chip;
    this.clock = clock;
    this.levels.fill(0);
    chip.logger = this.logger();
    chip.peripherals[0x14000] = new Registers(chip, "XIP_CTRL");
    chip.peripherals[0x40018] = new Registers(chip, "IO_QSPI");
    chip.loadBootrom(decodeBootrom());
    for (const b of this.image.blocks) chip.flash.set(b.data, b.offset);
    const watchdog = chip.peripherals[0x40058] as unknown as { onWatchdogTrigger: () => void; reason: number; scratchData: Uint32Array };
    watchdog.reason = reason;
    watchdog.scratchData.set(scratch);
    watchdog.onWatchdogTrigger = () => {
      const kept = [...watchdog.scratchData], why = watchdog.reason;
      this.origin = this.time;
      this.power(why, kept);
      this.setState("running", "watchdog");
    };
    chip.onBreak = (code) => {
      if (code === 0xb0) this.setState("bootloader", "The firmware started the USB bootloader");
      else this.setState("crashed", `The firmware stopped at 0x${(chip.core.PC >>> 0).toString(16)}`);
    };
    for (const pin of chip.gpio) pin.addListener(() => this.settle(pin.index));
    for (const [role, gpio] of this.roles) if (!role.startsWith("I2C_") && !this.isOutput(role)) this.driven.delete(gpio);
    this.closed.clear();
    for (const [ref, k] of this.knobs) { k.free = 0; this.contact(ref, k.phase); }
    for (const pin of chip.gpio) this.settle(pin.index);

    this.bus = null;
    if (this.firmware.i2c) {
      const sda = this.roles.get("I2C_SDA"), scl = this.roles.get("I2C_SCL");
      const buses = ([0, 1] as const).map((n) => {
        // GPIO 4n and 4n+1 reach I2C0, 4n+2 and 4n+3 reach I2C1.
        const on = (gpio: number | undefined, line: number) => gpio !== undefined && gpio % 4 === 2 * n + line && chip.gpio[gpio]!.functionSelect === 3;
        const bus = new I2cBus(chip, n, () => on(sda, 0) && on(scl, 1));
        if (this.panel) bus.targets.push(this.panel);
        bus.targets.push(...this.climate.values(), ...this.light.values());
        bus.onTransfer = (x) => this.emit("i2c", { ...x, t: this.origin + x.t });
        return bus;
      });
      this.bus = buses[(sda ?? 0) % 4 >> 1] ?? null;
    }
    const host = (this.host = new UsbHost(chip));
    host.onReady = () => this.emit("usb", { t: this.time, device: host.device! });
    host.onSerial = (data) => this.emit("serial", { t: this.time, text: new TextDecoder("latin1").decode(data) });
    host.onReport = (_endpoint, data) => {
      const parsed = host.device?.hid?.parsed;
      if (!parsed) return;
      try {
        const r = decodeReport(parsed, data);
        this.emit("hid", { t: this.time, type: r.pages.includes(PAGE_KEYBOARD) ? "keyboard" : "consumer", keys: r.active.map(usageName), usages: r.active, reportId: r.reportId, data });
      } catch (e) {
        this.note(`USB: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    this.trace = { at: -1, read: 0, partial: "" };
  }

  private setState(state: DeviceState, reason: string): void {
    if (state === "running" || this.currentState === "running") {
      this.currentState = state;
      this.emit("state", { t: this.time, state, reason });
    }
  }

  private note(message: string): void {
    if (this.diagnostics.length < 200) this.diagnostics.push(message);
  }
  private logger(): Logger {
    const quiet = () => {};
    const keep = (name: string, message: string) => this.note(`${name}: ${message}`);
    return { debug: quiet, info: quiet, warn: keep, error: keep };
  }

  // --- wires -----------------------------------------------------------------

  private isOutput(role: string): boolean { return this.firmware.leds.some((l) => l.ref === role) || this.firmware.buzzer?.ref === role; }

  /** Works out the level on a GPIO from the chip's own output, what is wired to it, and the pull resistors. */
  private settle(gpio: number): void {
    if (this.lines.has(gpio)) { this.settleMatrix(); return; }
    const pin = this.chip.gpio[gpio]!;
    const outside = this.driven.get(gpio), role = this.roleOf.get(gpio);
    let level: boolean;
    if (outside !== undefined) {
      level = outside === 1;
      if (pin.outputEnable && pin.outputValue !== level) this.note(`GPIO ${gpio} drives against ${role ?? "the wire"}`);
    } else if (pin.outputEnable) level = pin.outputValue;
    else if (role?.startsWith("I2C_")) level = true; // pull-up resistors on the board
    else level = pin.pullupEnabled; // an open wire reads low without a pull-up
    this.setLevel(gpio, level);
  }

  private setLevel(gpio: number, level: boolean): void {
    if (this.levels[gpio] === Number(level)) return;
    this.levels[gpio] = Number(level);
    this.chip.gpio[gpio]!.setInputValue(level);
  }

  /**
   * Levels on all lines of the key matrix. A line that something holds low pulls
   * down every line it reaches through closed contacts, as far as the diodes let
   * current pass. The levels follow at once: how long real lines take is not modelled.
   */
  private settleMatrix(): void {
    const held = (g: number): boolean | null => {
      const outside = this.driven.get(g), pin = this.chip.gpio[g]!;
      return outside !== undefined ? outside === 1 : pin.outputEnable ? pin.outputValue : null;
    };
    const low = new Set<number>(), queue: number[] = [];
    for (const g of this.lines) if (held(g) === false) { low.add(g); queue.push(g); }
    for (let g = queue.pop(); g !== undefined; g = queue.pop()) {
      for (const ref of this.closed) {
        const k = this.keys.get(ref)!;
        // Current flows out of the line that is pulled down, into the one that is held low.
        const other = g === k.row && k.diode !== "row2col" ? k.col : g === k.col && k.diode !== "col2row" ? k.row : null;
        if (other === null || low.has(other)) continue;
        if (held(other)) this.note(`GPIO ${other} drives ${this.roleOf.get(other)} high against GPIO ${g}, through ${ref}`);
        low.add(other);
        queue.push(other);
      }
    }
    for (const g of this.lines) {
      const pin = this.chip.gpio[g]!;
      if (this.driven.has(g) && pin.outputEnable && pin.outputValue !== (this.driven.get(g) === 1)) this.note(`GPIO ${g} drives against ${this.roleOf.get(g)}`);
      this.setLevel(g, !low.has(g) && (held(g) ?? pin.pullupEnabled));
    }
  }

  /** Forces a GPIO to a level from outside, or lets it go with null. */
  setPin(gpio: number, level: 0 | 1 | null): void {
    if (level === null) this.driven.delete(gpio);
    else this.driven.set(gpio, level);
    this.settle(gpio);
  }

  private after(ms: number, action: () => void): void {
    const { chip, clock } = this;
    if (ms <= 0) { action(); return; }
    clock.createAlarm(() => { if (this.chip === chip) action(); }).schedule(ms * 1e6);
  }

  private switchPin(ref: string): number {
    const gpio = this.roles.get(ref) ?? this.roles.get(`${ref}_SW`);
    if (gpio === undefined || this.lines.has(gpio) || this.isOutput(ref)) throw new Error(`${ref} is not a button`);
    return gpio;
  }

  private toggle(ref: string, down: boolean, bounceMs: number): void {
    const onMatrix = this.keys.has(ref), gpio = onMatrix ? -1 : this.switchPin(ref);
    const contact = (made: boolean) => {
      if (!onMatrix) { this.setPin(gpio, made ? 0 : null); return; }
      if (made) this.closed.add(ref);
      else this.closed.delete(ref);
      this.settleMatrix();
    };
    // Shrinking intervals that end in the final level, like a real contact.
    const times: number[] = [];
    for (let t = 0, gap = bounceMs / 3; t < bounceMs - 0.05 && times.length < 40; t += gap, gap = Math.max(0.12, gap * 0.7)) times.push(t);
    if (times.length % 2 === 0) times.push(bounceMs);
    times.forEach((t, i) => this.after(t, () => contact((i % 2 === 0) === down)));
  }

  /** Closes a switch: a button, a key of the matrix, or the push switch of a knob. */
  press(ref: string, options: PressOptions = {}): void { this.toggle(ref, true, options.bounceMs ?? 0); }
  release(ref: string, options: PressOptions = {}): void { this.toggle(ref, false, options.bounceMs ?? 0); }

  private contact(ref: string, phase: number): void {
    const [a, b] = GRAY[phase & 3]!;
    // A closed contact connects to ground, an open one leaves the pull-up in charge.
    const pin = (role: string, open: 0 | 1) => { const g = this.roles.get(role); if (g !== undefined) this.setPin(g, open ? null : 0); };
    pin(`${ref}_A`, a);
    pin(`${ref}_B`, b);
  }

  /** Turns a knob by whole detents, clockwise when positive. Returns how long the movement takes in emulated ms. */
  turn(ref: string, detents: number, options: TurnOptions = {}): number {
    const knob = this.knobs.get(ref);
    if (!knob) throw new Error(`${ref} is not a knob`);
    const steps = Math.abs(Math.trunc(detents)) * (this.edges[ref] ?? 4), dir = detents < 0 ? -1 : 1;
    const { edgeMs = 1.5, bounceMs = 0 } = options;
    let at = Math.max(0, knob.free - this.time);
    for (let i = 0; i < steps; i++) {
      const from = knob.phase, to = (knob.phase = from + dir);
      if (bounceMs > 0) {
        this.after(at, () => this.contact(ref, to));
        this.after(at + bounceMs * 0.4, () => this.contact(ref, from));
        this.after(at + bounceMs, () => this.contact(ref, to));
      } else this.after(at, () => this.contact(ref, to));
      at += edgeMs;
    }
    knob.free = this.time + at;
    return at;
  }

  private sensor(ref?: string): Sht4x[] {
    const all = ref ? [this.climate.get(ref)] : [...this.climate.values()];
    return all.filter((s): s is Sht4x => !!s);
  }
  /** What the climate sensors measure from now on. */
  setClimate(tempC: number, rh: number, ref?: string): void { for (const s of this.sensor(ref)) s.setClimate(tempC, rh); }
  /** Makes the climate sensors answer with these exact bytes. */
  setSensorFrame(frame: number[], ref?: string): void { for (const s of this.sensor(ref)) s.setFrame(frame); }
  setSensorNoise(on: boolean, ref?: string): void { for (const s of this.sensor(ref)) s.setSpoiled(on); }

  private meter(ref?: string): Bh1750[] {
    const all = ref ? [this.light.get(ref)] : [...this.light.values()];
    return all.filter((s): s is Bh1750 => !!s);
  }
  /** How bright the room is from now on, in lux. */
  setLight(lux: number, ref?: string): void { for (const s of this.meter(ref)) s.setLight(lux); }
  /** Makes the light sensors answer with this exact 16-bit count. */
  setLightCounts(counts: number, ref?: string): void { for (const s of this.meter(ref)) s.setCounts(counts); }

  /** Plugs an I2C device in or out. */
  connect(ref: string, connected: boolean): void {
    const target = this.firmware.display?.ref === ref ? this.panel : this.climate.get(ref) ?? this.light.get(ref);
    if (!target) throw new Error(`${ref} is not on the I2C bus`);
    target.connected = connected;
    if (target instanceof Ssd1306) target.version++;
  }
  setI2cFault(fault: I2cFault): void { this.bus?.setFault(fault); }

  // --- what can be seen ------------------------------------------------------

  /** One byte (0 or 1) per pixel, row by row. Empty without a display. */
  framebuffer(): Uint8Array { return this.panel?.pixels() ?? new Uint8Array(0); }
  /** The display controller as the firmware configured it. */
  get display(): Ssd1306 | null { return this.panel; }
  get i2cHz(): number { return this.bus?.hz ?? 0; }

  pins(): PinState[] {
    return this.chip.gpio.map((pin, gpio) => {
      const fn = FUNCTIONS[pin.functionSelect === 0x1f ? 0 : pin.functionSelect] ?? "none";
      const { pullupEnabled: up, pulldownEnabled: down } = pin;
      return {
        gpio, role: this.roleOf.get(gpio) ?? null, function: fn, output: pin.outputEnable,
        pull: up && down ? "both" : up ? "up" : down ? "down" : "none",
        level: this.levels[gpio] ? 1 : 0,
        duty: fn === "pwm" ? this.duty(gpio) : null,
      };
    });
  }

  private duty(gpio: number): number {
    const slice = PWM_BASE + ((gpio >> 1) & 7) * 0x14;
    if (!(this.chip.readUint32(slice) & 1)) return 0;
    const cc = this.chip.readUint32(slice + 0x0c), top = this.chip.readUint32(slice + 0x10);
    return Math.min(1, (gpio & 1 ? cc >>> 16 : cc & 0xffff) / (top + 1));
  }

  /** Frequency on a PWM pin, from the divider and period the firmware programmed. */
  private hz(gpio: number): number {
    const slice = PWM_BASE + ((gpio >> 1) & 7) * 0x14;
    const div = (this.chip.readUint32(slice + 4) & 0xfff) / 16, top = this.chip.readUint32(slice + 0x10) & 0xffff;
    return this.chip.clkSys / ((div || 256) * (top + 1));
  }

  on<K extends keyof EventMap>(event: K, listener: (e: EventMap[K]) => void): () => void {
    this.listeners[event].add(listener);
    return () => { this.listeners[event].delete(listener); };
  }
  private emit<K extends keyof EventMap>(event: K, value: EventMap[K]): void {
    for (const listener of this.listeners[event]) listener(value);
  }

  private observe(): void {
    this.readLog();
    this.listen();
    const { panel } = this;
    if (panel && panel.version !== this.lastVersion) {
      this.lastVersion = panel.version;
      if (this.listeners.display.size) this.emit("display", { t: this.time, framebuffer: panel.pixels(), width: panel.width, height: panel.height, on: panel.lit, contrast: panel.contrast });
    }
    for (const { ref } of this.firmware.leds) {
      const gpio = this.roles.get(ref);
      if (gpio === undefined) continue;
      const pin = this.chip.gpio[gpio]!;
      const value = pin.functionSelect === 4 ? this.duty(gpio) : pin.outputEnable && pin.outputValue ? 1 : 0;
      if (value === (this.brightness.get(ref) ?? 0)) continue;
      this.brightness.set(ref, value);
      this.emit("led", { t: this.time, ref, gpio, brightness: value });
    }
  }

  /** What a piezo element would sound like: only a pin that keeps switching makes a tone. */
  private listen(): void {
    const ref = this.firmware.buzzer?.ref, gpio = ref === undefined ? undefined : this.roles.get(ref);
    if (ref === undefined || gpio === undefined) return;
    const duty = this.chip.gpio[gpio]!.functionSelect === 4 ? this.duty(gpio) : 0;
    const hz = duty > 0 && duty < 1 ? this.hz(gpio) : 0;
    if (hz === this.tone.hz && duty === this.tone.duty) return;
    this.tone = { hz, duty };
    this.emit("buzzer", { t: this.time, ref, gpio, hz, duty });
  }

  /** The firmware logs into a ring buffer in RAM, marked with a magic value. */
  private readLog(): void {
    const { sram, sramView } = this.chip, { trace } = this;
    if (trace.at < 0) {
      if (this.time - this.origin > 2000) return;
      for (let i = 0; i < 0x40000 && trace.at < 0; i += 16) {
        if (sram[i] === 0x4d && [...TRACE_MAGIC].every((c, k) => sram[i + k] === c.charCodeAt(0))) trace.at = i;
      }
      if (trace.at < 0) return;
    }
    const size = sramView.getUint32(trace.at + 8, true), head = sramView.getUint32(trace.at + 12, true);
    if (head === trace.read || size === 0 || size > 0x10000 || (size & (size - 1)) !== 0) return;
    if (head - trace.read > size) trace.read = head - size;
    let text = trace.partial;
    for (; trace.read < head; trace.read++) text += String.fromCharCode(sram[trace.at + 16 + (trace.read & (size - 1))]!);
    const lines = text.split("\n");
    trace.partial = lines.pop()!;
    for (const line of lines) {
      const fields = Object.fromEntries(line.split(" ").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
      if (fields.ev === "input" && fields.type === "encoder" && fields.ref) this.edges[fields.ref] ??= Number(fields.edges);
      this.emit("log", { t: this.time, line, fields });
    }
  }

}

let bootrom: Uint32Array | null = null;
function decodeBootrom(): Uint32Array {
  if (!bootrom) {
    const text = atob(BOOTROM_BASE64);
    const bytes = new Uint8Array((text.length + 3) & ~3);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    bootrom = new Uint32Array(bytes.buffer);
  }
  return bootrom;
}

export function createDevice(options: DeviceOptions): Device { return new Device(options); }
