import type { I2cTarget } from "./i2c.ts";

/** Longest measurement time per mode from the ROHM BH1750FVI datasheet, in ms, and how many counts one lux gives. */
const MODES: Record<number, { ms: number; perLux: number; once: boolean }> = {
  0x10: { ms: 180, perLux: 1.2, once: false }, 0x11: { ms: 180, perLux: 2.4, once: false }, 0x13: { ms: 24, perLux: 1.2, once: false },
  0x20: { ms: 180, perLux: 1.2, once: true }, 0x21: { ms: 180, perLux: 2.4, once: true }, 0x23: { ms: 24, perLux: 1.2, once: true },
};

/** ROHM BH1750FVI ambient light sensor. A read before the measurement is finished gives the result of the one before. */
export class Bh1750 implements I2cTarget {
  measurements = 0;
  readonly address: number;
  private plugged = true;
  private readonly now: () => number;
  private lux = 300;
  private counts: number | null = null;
  private result = 0;
  private pending: { mode: number; from: number } | null = null;
  private at = 0;
  private written = 0;

  constructor(address: number, now: () => number) {
    this.address = address;
    this.now = now;
  }

  get connected(): boolean { return this.plugged; }
  /** Without power the sensor forgets its mode and its last result. */
  set connected(on: boolean) {
    this.plugged = on;
    if (!on) { this.result = 0; this.pending = null; }
  }

  setLight(lux: number): void { this.lux = Math.max(0, lux); this.counts = null; }
  /** Gives exactly this 16-bit count from now on, whatever the mode. */
  setCounts(counts: number): void { this.counts = counts & 0xffff; }

  begin(): boolean {
    this.settle();
    this.at = this.written = 0;
    return this.plugged;
  }
  write(byte: number): boolean {
    if (this.written++) return false; // one instruction per transfer
    if (byte === 0x00) { this.pending = null; return true; }
    if (byte === 0x01) return true;
    if (byte === 0x07) { this.result = 0; return true; }
    if (!MODES[byte]) return false;
    this.pending = { mode: byte, from: this.now() };
    return true;
  }
  read(): number { return this.at++ === 0 ? this.result >> 8 : this.at === 2 ? this.result & 255 : 0xff; }
  end(): void {}

  private settle(): void {
    const p = this.pending;
    if (!p) return;
    const mode = MODES[p.mode]!;
    if (this.now() - p.from < mode.ms) return;
    this.result = this.counts ?? Math.min(65535, Math.round(this.lux * mode.perLux));
    this.measurements++;
    this.pending = mode.once ? null : { mode: p.mode, from: this.now() };
  }
}
