import type { I2cTarget } from "./i2c.ts";

export function crc8(a: number, b: number): number {
  let crc = 0xff;
  for (const byte of [a, b]) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

/** Longest measurement time per command from the Sensirion SHT4x datasheet, in ms. */
const MEASURE: Record<number, number> = { 0xfd: 8.3, 0xf6: 4.5, 0xe0: 1.6 };

/** Sensirion SHT4x temperature and humidity sensor. */
export class Sht4x implements I2cTarget {
  connected = true;
  measurements = 0;
  readonly address: number;
  private readonly now: () => number;
  private temp = 0;
  private rh = 0;
  private spoiled = false;
  private raw: number[] | null = null;
  private frame: number[] = [];
  private readyAt = 0;
  private at = 0;

  constructor(address: number, now: () => number) {
    this.address = address;
    this.now = now;
    this.setClimate(22, 45);
  }

  setClimate(tempC: number, rh: number): void {
    const word = (x: number) => Math.max(0, Math.min(65535, Math.round(x)));
    this.temp = word(((tempC + 45) * 65535) / 175);
    this.rh = word(((rh + 6) * 65535) / 125);
    this.raw = null;
  }
  /** Sends exactly these six bytes from now on, checksums included. */
  setFrame(frame: number[]): void { this.raw = frame.slice(0, 6); }
  /** Damages the checksums, as electrical noise would. */
  setSpoiled(spoiled: boolean): void { this.spoiled = spoiled; }

  begin(read: boolean): boolean {
    this.at = 0;
    if (!this.connected) return false;
    if (!read) return true;
    return this.frame.length > 0 && this.now() >= this.readyAt; // no answer while it measures
  }
  write(byte: number): boolean {
    const ms = MEASURE[byte];
    if (byte === 0x94) this.frame = [];
    if (ms === undefined) return byte === 0x94;
    const t = [this.temp >> 8, this.temp & 255], h = [this.rh >> 8, this.rh & 255];
    this.frame = this.raw ? [...this.raw] : [t[0]!, t[1]!, crc8(t[0]!, t[1]!), h[0]!, h[1]!, crc8(h[0]!, h[1]!)];
    if (this.spoiled) { this.frame[2]! ^= 0x5a; this.frame[5]! ^= 0x5a; }
    this.readyAt = this.now() + ms;
    this.measurements++;
    return true;
  }
  read(): number { return this.frame[this.at++] ?? 0xff; }
  end(): void { if (this.at) this.frame = []; }
}
