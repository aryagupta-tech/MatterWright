/**
 * Reads text off the emulated panel. It draws the wanted text from the original
 * BDF font files with its own code and looks for exactly those pixels.
 */
import { readFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";

interface Glyph { advance: number; w: number; h: number; x: number; y: number; rows: number[] }
interface Font { name: string; glyphs: Map<number, Glyph> }

function readBdf(file: string): Map<number, Glyph> {
  const out = new Map<number, Glyph>();
  for (const chunk of readFileSync(file, "latin1").split("STARTCHAR").slice(1)) {
    const num = (key: string) => (new RegExp(`^${key} (.*)$`, "m").exec(chunk)?.[1] ?? "").split(" ").map(Number);
    const [w = 0, h = 0, x = 0, y = 0] = num("BBX");
    const width = Math.ceil(w / 8) * 8;
    const rows = chunk.slice(chunk.indexOf("BITMAP") + 6, chunk.indexOf("ENDCHAR")).trim().split(/\s+/).filter(Boolean).map((r) => parseInt(r, 16) / 2 ** (width - w));
    out.set(num("ENCODING")[0]!, { advance: num("DWIDTH")[0]!, w, h, x, y, rows });
  }
  return out;
}

const FONTS: Font[] = ["helvB18", "helvB12", "helvB10", "helvR10", "helvR08"].map((name) => ({ name, glyphs: readBdf(new URL(`../tools/fonts/${name}.bdf`, import.meta.url).pathname) }));

export interface Found { x: number; y: number; font: string }

/**
 * Finds `text` on the screen, or null. Pixels inside the letters' box must match, lit and dark,
 * or be the exact opposite (dark letters on a lit bar). Letters are at least one column apart.
 */
export function findText(fb: Uint8Array, width: number, height: number, text: string): Found | null {
  if (!text.trim()) return null;
  for (const font of FONTS) {
    const lit = new Set<number>();
    let pen = 0, end = -999, top = 99, bottom = -99, right = 0, left = 999;
    for (const ch of text) {
      const g = font.glyphs.get(ch.codePointAt(0)!);
      if (!g) return null;
      if (pen + g.x < end + 1) pen = end + 1 - g.x;
      for (let r = 0; r < g.h; r++) for (let c = 0; c < g.w; c++) {
        if (Math.floor(g.rows[r]! / 2 ** (g.w - 1 - c)) % 2 === 0) continue;
        const px = pen + g.x + c, py = -(g.y + g.h) + r;
        lit.add((py + 64) * 1024 + px + 64);
        top = Math.min(top, py); bottom = Math.max(bottom, py); left = Math.min(left, px); right = Math.max(right, px);
      }
      end = pen + g.x + g.w;
      pen += g.advance;
    }
    for (let y = -top; y + bottom < height; y++) next: for (let x = -left; x + right < width; x++) {
      const flipped = (fb[(y + top) * width + x + left] === 1) !== lit.has((top + 64) * 1024 + left + 64);
      for (let py = top; py <= bottom; py++) for (let px = left; px <= right; px++) {
        if ((fb[(y + py) * width + x + px] === 1) !== lit.has((py + 64) * 1024 + px + 64) !== flipped) continue next;
      }
      return { x: x + left, y: y + top, font: font.name };
    }
  }
  return null;
}

/** PNG of the panel, eight screen pixels per OLED pixel with the thin gaps a real panel has. */
export function toPng(fb: Uint8Array, width: number, height: number): Uint8Array {
  const S = 8, M = 24, W = width * S + 2 * M, H = height * S + 2 * M;
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = Math.floor((x - M) / S), py = Math.floor((y - M) / S);
    const inside = px >= 0 && py >= 0 && px < width && py < height;
    const gap = (x - M) % S === S - 1 || (y - M) % S === S - 1;
    raw[y * (W + 1) + 1 + x] = !inside ? 0 : fb[py * width + px] ? (gap ? 2 : 3) : gap ? 0 : 1;
  }
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 3;
  const palette = Uint8Array.of(4, 6, 10, 9, 13, 19, 120, 170, 200, 200, 236, 255);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", head), chunk("PLTE", palette), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))]);
}
