/**
 * Extracts pad numbers, positions and courtyard bounds of the footprints the
 * catalog uses, plus the pin numbers of their symbols, into kicad-pads.json.
 *
 *   node packages/catalog/src/extract-kicad.ts <kicad share dir> [--write]
 *
 * <kicad share dir> holds footprints/ and symbols/ (KiCad 9.0.2 packages, kept
 * outside the repository). `matterwright:` items come from workers/eda/lib.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type Sexp = string | Sexp[];

export function parseSexp(text: string): Sexp {
  const root: Sexp[] = [];
  const stack: Sexp[][] = [root];
  const token = /\(|\)|"((?:[^"\\]|\\.)*)"|[^\s()"]+/g;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const top = stack[stack.length - 1]!;
    if (m[0] === "(") {
      const next: Sexp[] = [];
      top.push(next);
      stack.push(next);
    } else if (m[0] === ")") {
      stack.pop();
      if (stack.length === 0) throw new Error("unbalanced S-expression");
    } else top.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[0]);
  }
  if (stack.length !== 1 || root.length !== 1) throw new Error("unbalanced S-expression");
  return root[0]!;
}

const children = (node: Sexp, name: string): Sexp[][] => (Array.isArray(node) ? node.filter((c): c is Sexp[] => Array.isArray(c) && c[0] === name) : []);
const child = (node: Sexp, name: string): Sexp[] | undefined => children(node, name)[0];
const num = (v: Sexp | undefined): number => {
  const n = Number(v);
  if (typeof v !== "string" || !Number.isFinite(n)) throw new Error(`expected a number, got ${JSON.stringify(v)}`);
  return Math.round(n * 1e4) / 1e4;
};

export interface PadInfo { number: string; type: string; x: number; y: number; w: number; h: number; drill?: number }
export interface Bounds { x: number; y: number; w: number; h: number }
export interface FootprintInfo { courtyard?: Bounds; fab?: Bounds; pads: PadInfo[] }
export interface KicadExtract { kicadVersion: string; source: string; footprints: Record<string, FootprintInfo>; symbols: Record<string, string[]> }

function bounds(fp: Sexp, layer: string): Bounds | undefined {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const kind of ["fp_line", "fp_rect", "fp_poly", "fp_arc", "fp_circle"]) {
    for (const item of children(fp, kind)) {
      if (child(item, "layer")?.[1] !== layer) continue;
      if (kind === "fp_circle") {
        const c = child(item, "center")!, e = child(item, "end")!;
        const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2]));
        add(num(c[1]) - r, num(c[2]) - r);
        add(num(c[1]) + r, num(c[2]) + r);
        continue;
      }
      const pts = kind === "fp_poly" ? children(child(item, "pts")!, "xy") : ["start", "mid", "end"].map((n) => child(item, n)).filter((p) => p !== undefined);
      for (const p of pts) add(num(p[1]), num(p[2]));
    }
  }
  if (x0 === Infinity) return undefined;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { x: r((x0 + x1) / 2), y: r((y0 + y1) / 2), w: r(x1 - x0), h: r(y1 - y0) };
}

export function readFootprint(text: string): FootprintInfo {
  const fp = parseSexp(text);
  const pads = children(fp, "pad").map((p): PadInfo => {
    const at = child(p, "at")!, size = child(p, "size")!, drill = child(p, "drill");
    const d = drill?.find((v, i) => i > 0 && typeof v === "string" && v !== "oval");
    return { number: String(p[1]), type: String(p[2]), x: num(at[1]), y: num(at[2]), w: num(size[1]), h: num(size[2]), ...(d === undefined ? {} : { drill: num(d) }) };
  });
  const courtyard = bounds(fp, "F.CrtYd"), fab = bounds(fp, "F.Fab");
  return { ...(courtyard ? { courtyard } : {}), ...(fab ? { fab } : {}), pads };
}

export function readSymbolPins(libText: string, name: string): string[] {
  const lib = parseSexp(libText);
  const find = (n: string) => children(lib, "symbol").find((s) => s[1] === n);
  let sym = find(name);
  if (!sym) throw new Error(`symbol ${name} not found`);
  const base = child(sym, "extends")?.[1];
  if (typeof base === "string") sym = find(base);
  const numbers = children(sym!, "symbol").flatMap((unit) => children(unit, "pin")).map((p) => String(child(p, "number")![1]));
  return [...new Set(numbers)].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const share = process.argv[2];
  if (!share || !existsSync(join(share, "footprints"))) throw new Error("usage: extract-kicad.ts <kicad share dir> [--write]");
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const custom = join(root, "workers/eda/lib");
  const partsDir = join(root, "packages/catalog/parts");
  const out: KicadExtract = {
    kicadVersion: "9.0.2",
    source: "Debian trixie packages kicad-footprints and kicad-symbols 9.0.2-1 (CC-BY-SA 4.0 with the KiCad library exception); matterwright: from workers/eda/lib",
    footprints: {}, symbols: {},
  };
  for (const file of readdirSync(partsDir).filter((f) => f.endsWith(".json")).sort()) {
    const kicad = JSON.parse(readFileSync(join(partsDir, file), "utf8")).kicad;
    if (!kicad) continue;
    const [fpLib, fpName] = kicad.footprint.split(":"), [symLib, symName] = kicad.symbol.split(":");
    const base = (lib: string, dir: string) => (lib === "matterwright" ? custom : join(share, dir));
    out.footprints[kicad.footprint] = readFootprint(readFileSync(join(base(fpLib, "footprints"), `${fpLib}.pretty`, `${fpName}.kicad_mod`), "utf8"));
    out.symbols[kicad.symbol] = readSymbolPins(readFileSync(join(base(symLib, "symbols"), `${symLib}.kicad_sym`), "utf8"), symName);
  }
  const text = `${JSON.stringify(out, null, 1)}\n`;
  if (process.argv.includes("--write")) writeFileSync(join(root, "packages/catalog/kicad-pads.json"), text);
  else console.log(text);
}
