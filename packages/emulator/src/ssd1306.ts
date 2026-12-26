import type { I2cTarget } from "./i2c.ts";

/** Bytes that follow each multi-byte command. Everything else is a single byte. */
const ARGS: Record<number, number> = {
  0x20: 1, 0x21: 2, 0x22: 2, 0x26: 6, 0x27: 6, 0x29: 5, 0x2a: 5, 0x81: 1, 0x8d: 1, 0xa3: 2, 0xa8: 1, 0xd3: 1, 0xd5: 1, 0xd9: 1, 0xda: 1, 0xdb: 1,
};

/** Solomon Systech SSD1306 on the common 0.96 and 0.91 inch modules, as the user sees it. */
export class Ssd1306 implements I2cTarget {
  readonly ram = new Uint8Array(128 * 8);
  readonly commands: number[] = [];
  connected = true;
  /** Changes whenever the picture may have changed. */
  version = 0;

  readonly address: number;
  readonly width: number;
  readonly height: number;
  private on = false;
  private pump = false;
  private allOn = false;
  private inverted = false;
  private segmentsFlipped = false;
  private rowsFlipped = false;
  private multiplex = 63;
  private offset = 0;
  private startLine = 0;
  private comPins = 0x12;
  contrast = 0x7f;
  private mode = 2; // page addressing after reset
  private window = { c0: 0, c1: 127, p0: 0, p1: 7 };
  private column = 0;
  private page = 0;
  private stage: "control" | "command" | "data" = "control";
  private oneByte = false;
  private command: number[] = [];

  constructor(address: number, width: number, height: number) {
    this.address = address;
    this.width = width;
    this.height = height;
  }

  begin(read: boolean): boolean {
    this.stage = "control";
    return this.connected && !read;
  }
  read(): number { return 0xff; }
  end(): void {}

  write(byte: number): boolean {
    if (this.stage === "control") {
      this.oneByte = !!(byte & 0x80);
      this.stage = byte & 0x40 ? "data" : "command";
      return true;
    }
    if (this.stage === "data") this.store(byte);
    else this.execute(byte);
    if (this.oneByte) this.stage = "control";
    return true;
  }

  private store(byte: number): void {
    this.ram[this.page * 128 + this.column] = byte;
    this.version++;
    const { c0, c1, p0, p1 } = this.window;
    if (this.mode === 2) { this.column = (this.column + 1) & 127; return; }
    if (this.mode === 1) {
      if (this.page++ >= p1) { this.page = p0; this.column = this.column >= c1 ? c0 : this.column + 1; }
    } else if (this.column++ >= c1) {
      this.column = c0;
      this.page = this.page >= p1 ? p0 : this.page + 1;
    }
    this.column &= 127;
    this.page &= 7;
  }

  private execute(byte: number): void {
    this.commands.push(byte);
    if (this.commands.length > 4096) this.commands.splice(0, 2048);
    this.command.push(byte);
    const [op, a = 0, b = 0] = this.command as [number, number?, number?];
    if (this.command.length <= (ARGS[op] ?? 0)) return;
    this.command = [];
    this.version++;
    if (op <= 0x0f) this.column = (this.column & 0x70) | op;
    else if (op <= 0x1f) this.column = ((op & 7) << 4) | (this.column & 0x0f);
    else if (op === 0x20) this.mode = a & 3;
    else if (op === 0x21) { this.window.c0 = this.column = a & 127; this.window.c1 = b & 127; }
    else if (op === 0x22) { this.window.p0 = this.page = a & 7; this.window.p1 = b & 7; }
    else if (op >= 0x40 && op <= 0x7f) this.startLine = op & 63;
    else if (op === 0x81) this.contrast = a;
    else if (op === 0x8d) this.pump = !!(a & 4);
    else if (op === 0xa0 || op === 0xa1) this.segmentsFlipped = op === 0xa1;
    else if (op === 0xa4 || op === 0xa5) this.allOn = op === 0xa5;
    else if (op === 0xa6 || op === 0xa7) this.inverted = op === 0xa7;
    else if (op === 0xa8) this.multiplex = a & 63;
    else if (op === 0xae || op === 0xaf) this.on = op === 0xaf;
    else if (op >= 0xb0 && op <= 0xb7) this.page = op & 7;
    else if (op === 0xc0 || op === 0xc8) this.rowsFlipped = op === 0xc8;
    else if (op === 0xd3) this.offset = a & 63;
    else if (op === 0xda) this.comPins = a;
  }

  /** The panel gives light only when it is on and its charge pump runs. */
  get lit(): boolean { return this.connected && this.on && this.pump; }

  /** Settings that do not fit the panel. Empty when the setup is right. */
  problems(): string[] {
    const out: string[] = [];
    if (!this.on) out.push("the display was never turned on");
    if (!this.pump) out.push("the charge pump is off, so the panel stays dark");
    if (this.multiplex !== this.height - 1) out.push(`multiplex ratio is ${this.multiplex + 1} for a ${this.height} row panel`);
    if ((this.comPins & 0x30) !== (this.height > 32 ? 0x10 : 0x00)) out.push("COM pin setting does not match the panel");
    if (this.offset || this.startLine) out.push("the picture is shifted vertically");
    if (!this.segmentsFlipped || !this.rowsFlipped) out.push("the picture is upside down or mirrored");
    if (this.allOn) out.push("all pixels are forced on");
    return out;
  }

  /** What the panel shows, one byte (0 or 1) per pixel, top row first. */
  pixels(): Uint8Array {
    const { width, height } = this;
    const out = new Uint8Array(width * height);
    if (!this.lit) return out;
    const wrong = (this.comPins & 0x30) !== (height > 32 ? 0x10 : 0x00);
    for (let y = 0; y < height; y++) {
      if (y > this.multiplex) continue;
      let row = this.rowsFlipped ? y : height - 1 - y;
      if (wrong) row = height > 32 ? (row % 2 ? 32 + (row >> 1) : row >> 1) : row; // rows end up interleaved
      row = (row + this.offset + this.startLine) & 63;
      for (let x = 0; x < width; x++) {
        const column = this.segmentsFlipped ? x : 127 - x;
        const bit = this.allOn ? 1 : (this.ram[(row >> 3) * 128 + column]! >> (row & 7)) & 1;
        out[y * width + x] = this.inverted ? bit ^ 1 : bit;
      }
    }
    return out;
  }
}
