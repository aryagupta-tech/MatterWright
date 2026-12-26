import { inflateSync } from "node:zlib";

const PAGE = /\/Type\s*\/Page(?![A-Za-z])/g;
const latin = new TextDecoder("latin1");
const count = (s: string) => (s.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).match(PAGE) ?? []).length;

/**
 * Pages in a PDF, including those inside compressed object streams. Counts
 * superseded pages too, so it can only be too high. Zero means it could not
 * be read, and the caller must refuse the file.
 */
export function countPages(bytes: Uint8Array): number {
  const text = latin.decode(bytes);
  let n = 0, budget = 40_000_000, plain = "", at = 0;
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    if (m.index < at || text.slice(m.index - 3, m.index) === "end") continue;
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    const head = text.slice(Math.max(at, text.lastIndexOf("obj", m.index)), m.index);
    plain += text.slice(at, m.index);
    at = end + 9;
    if (!/ObjStm/.test(head.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))))) continue;
    if (!/FlateDecode|\/Fl\b/.test(head) || budget <= 0) return 0;
    try { const out = inflateSync(bytes.subarray(start, end), { maxOutputLength: Math.min(budget, 20_000_000) }); budget -= out.length; n += count(latin.decode(out)); }
    catch { return 0; }
  }
  return n + count(plain + text.slice(at));
}
