/** HID report descriptor parser and report decoder, following the USB HID 1.11 specification. */

export interface HidField {
  reportId: number;
  bit: number; // offset after the report ID byte
  size: number;
  count: number;
  page: number;
  usages: number[];
  usageMin: number;
  usageMax: number;
  logicalMin: number;
  variable: boolean;
  constant: boolean;
  application: string; // "page:usage" of the enclosing application collection
}
export interface HidDescriptor { inputs: HidField[]; applications: string[]; usesReportIds: boolean }
export interface HidUsage { page: number; usage: number }

export const PAGE_KEYBOARD = 0x07;
export const PAGE_CONSUMER = 0x0c;

export function parseReportDescriptor(bytes: Uint8Array): HidDescriptor {
  const inputs: HidField[] = [], applications: string[] = [], bits = new Map<string, number>();
  let g = { page: 0, logicalMin: 0, size: 0, count: 0, reportId: 0 };
  const stack: (typeof g)[] = [];
  let local = { usages: [] as number[], min: 0, max: 0 };
  let depth = 0, application = "", usesReportIds = false;
  for (let i = 0; i < bytes.length; ) {
    const head = bytes[i]!;
    if (head === 0xfe) { i += 3 + (bytes[i + 1] ?? 0); continue; } // long item
    const size = [0, 1, 2, 4][head & 3]!, type = (head >> 2) & 3, tag = head >> 4;
    if (i + 1 + size > bytes.length) throw new Error("The report descriptor ends inside an item");
    let u = 0;
    for (let k = 0; k < size; k++) u += bytes[i + 1 + k]! * 2 ** (8 * k);
    const signed = size && u >= 2 ** (8 * size - 1) ? u - 2 ** (8 * size) : u;
    i += 1 + size;
    if (type === 1) {
      if (tag === 0) g.page = u;
      else if (tag === 1) g.logicalMin = signed;
      else if (tag === 7) g.size = u;
      else if (tag === 8) { g.reportId = u; usesReportIds = true; }
      else if (tag === 9) g.count = u;
      else if (tag === 10) stack.push({ ...g });
      else if (tag === 11) g = stack.pop() ?? g;
    } else if (type === 2) {
      if (tag === 0) local.usages.push(u);
      else if (tag === 1) local.min = u;
      else if (tag === 2) local.max = u;
    } else if (type === 0) {
      if (tag === 10) {
        if (depth++ === 0 && u === 1) applications.push((application = `${g.page}:${local.usages[0] ?? 0}`));
      } else if (tag === 12) depth--;
      else if (tag === 8 || tag === 9 || tag === 11) {
        const key = `${tag}/${g.reportId}`, bit = bits.get(key) ?? 0;
        bits.set(key, bit + g.size * g.count);
        if (tag === 8) {
          inputs.push({
            reportId: g.reportId, bit, size: g.size, count: g.count, page: g.page, usages: local.usages, usageMin: local.min, usageMax: local.max,
            logicalMin: g.logicalMin, variable: !!(u & 2), constant: !!(u & 1), application,
          });
        }
      }
      local = { usages: [], min: 0, max: 0 };
    }
  }
  if (depth !== 0) throw new Error("The report descriptor has unbalanced collections");
  return { inputs, applications, usesReportIds };
}

/** Usages that are active in an input report, and the page of the collection it belongs to. */
export function decodeReport(d: HidDescriptor, report: Uint8Array): { reportId: number; pages: number[]; active: HidUsage[] } {
  const reportId = d.usesReportIds ? report[0]! : 0;
  const data = d.usesReportIds ? report.subarray(1) : report;
  const fields = d.inputs.filter((f) => f.reportId === reportId && !f.constant);
  if (!fields.length) throw new Error(`Report ${reportId} is not in the descriptor`);
  const active: HidUsage[] = [];
  for (const f of fields) {
    for (let n = 0; n < f.count; n++) {
      let v = 0;
      for (let b = 0; b < f.size; b++) {
        const at = f.bit + n * f.size + b;
        if (at >> 3 >= data.length) throw new Error(`Report ${reportId} is shorter than its descriptor says`);
        v += ((data[at >> 3]! >> (at & 7)) & 1) * 2 ** b;
      }
      if (!v) continue;
      const index = f.variable ? n : v - f.logicalMin;
      active.push({ page: f.page, usage: f.usages.length ? f.usages[Math.min(index, f.usages.length - 1)]! : f.usageMin + index });
    }
  }
  return { reportId, pages: [...new Set(fields.map((f) => f.page))], active };
}

const NAMES: Record<number, string> = {
  0x28: "ENTER", 0x29: "ESC", 0x2a: "BACKSPACE", 0x2b: "TAB", 0x2c: "SPACE", 0x2d: "-", 0x2e: "=", 0x2f: "[", 0x30: "]", 0x31: "\\", 0x33: ";", 0x34: "'",
  0x35: "`", 0x36: ",", 0x37: ".", 0x38: "/", 0x46: "PRINTSCREEN", 0x49: "INSERT", 0x4a: "HOME", 0x4b: "PAGEUP", 0x4c: "DELETE", 0x4d: "END",
  0x39: "CAPS_LOCK", 0x53: "NUM_LOCK", 0x54: "KP_DIVIDE", 0x55: "KP_MULTIPLY", 0x56: "KP_MINUS", 0x57: "KP_PLUS", 0x58: "KP_ENTER", 0x63: "KP_DOT",
  0x4e: "PAGEDOWN", 0x4f: "RIGHT", 0x50: "LEFT", 0x51: "DOWN", 0x52: "UP",
};
const MEDIA: Record<number, string> = { 0xe9: "volume_up", 0xea: "volume_down", 0xe2: "mute", 0xcd: "play_pause", 0xb5: "next", 0xb6: "previous", 0xb7: "stop" };
const MODS = ["ctrl", "shift", "alt", "gui"];

/** Readable name of a usage: "Z", "F13", "ctrl", "volume_up". */
export function usageName({ page, usage }: HidUsage): string {
  if (page === PAGE_KEYBOARD) {
    if (usage >= 0x04 && usage <= 0x1d) return String.fromCharCode(65 + usage - 0x04);
    if (usage >= 0x1e && usage <= 0x27) return String((usage - 0x1d) % 10);
    if (usage >= 0x59 && usage <= 0x62) return `KP_${(usage - 0x58) % 10}`;
    if (usage >= 0x3a && usage <= 0x45) return `F${usage - 0x39}`;
    if (usage >= 0x68 && usage <= 0x73) return `F${usage - 0x68 + 13}`;
    if (usage >= 0xe0 && usage <= 0xe7) return MODS[(usage - 0xe0) & 3]!;
  }
  return (page === PAGE_CONSUMER ? MEDIA[usage] : page === PAGE_KEYBOARD ? NAMES[usage] : undefined) ?? `0x${page.toString(16)}:0x${usage.toString(16)}`;
}
