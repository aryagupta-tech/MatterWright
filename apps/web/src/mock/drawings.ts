import type { Design } from "@matterwright/ir";
import { placedParts, toBoard } from "../lib/geometry";

/** SYNTHETIC drawings with the same layer structure KiCad's SVG export uses, for building the viewer. */
const COPPER = "#b5533c", COPPER_B = "#3f6fae", SILK = "#1f3a52";

export function boardSvg(d: Design): string {
  const { widthMm: w, heightMm: h } = d.board;
  const pads = d.nets.flatMap((n) => n.pins.map((p) => ({ net: n.name, at: padAt(d, p.ref, p.pin) })));
  const tracks = d.nets.filter((n) => n.name !== "GND").map((n, i) => {
    const pts = n.pins.map((p) => padAt(d, p.ref, p.pin));
    return pts.slice(1).map((b, j) => {
      const a = pts[j]!;
      const dx = b[0] - a[0], dy = b[1] - a[1], k = Math.min(Math.abs(dx), Math.abs(dy));
      const mid = [a[0] + Math.sign(dx) * k, a[1] + Math.sign(dy) * k];
      return `<polyline points="${a.join()} ${mid.join()} ${b.join()}" fill="none" stroke="${i % 2 ? COPPER_B : COPPER}" stroke-width="${n.class === "power" ? 0.5 : 0.25}" stroke-linejoin="round"/>`;
    }).join("");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -6 ${w + 12} ${h + 12}" width="${w + 12}mm" height="${h + 12}mm">
<g id="Edge.Cuts"><rect x="0" y="0" width="${w}" height="${h}" rx="${d.board.cornerRadiusMm}" fill="none" stroke="${SILK}" stroke-width=".25"/>${d.board.mountingHoles.map((m) => `<circle cx="${m.x}" cy="${m.y}" r="${m.drillMm / 2}" fill="none" stroke="${SILK}" stroke-width=".2"/>`).join("")}</g>
<g id="B.Cu">${tracks.filter((_, i) => i % 2).join("")}</g><g id="F.Cu">${tracks.filter((_, i) => !(i % 2)).join("")}${pads.map((p) => `<circle cx="${p.at[0].toFixed(2)}" cy="${p.at[1].toFixed(2)}" r=".85" fill="${COPPER}"/><circle cx="${p.at[0].toFixed(2)}" cy="${p.at[1].toFixed(2)}" r=".45" fill="#fff"/>`).join("")}</g>
<g id="F.SilkS">${placedParts(d).map((p) => `<g data-ref="${p.component.ref}"><rect x="${p.body.x - p.body.w / 2}" y="${p.body.y - p.body.h / 2}" width="${p.body.w}" height="${p.body.h}" fill="none" stroke="${SILK}" stroke-width=".18"/><text x="${p.body.x}" y="${p.body.y + 0.8}" font-size="2.4" text-anchor="middle" fill="${SILK}" font-family="sans-serif">${p.component.ref}</text></g>`).join("")}</g></svg>`;
}

function padAt(d: Design, ref: string, pin: string): [number, number] {
  const pl = d.board.placements.find((p) => p.ref === ref);
  if (!pl) return [d.board.widthMm / 2, d.board.heightMm / 2];
  const n = Number(pin);
  let at: [number, number] = [0, 0];
  if (ref === "U1") at = n <= 20 ? [0, (n - 1) * 2.54] : [17.78, (40 - n) * 2.54];
  else if (ref.startsWith("SW")) at = pin === "1" ? [0, 0] : [-6.35, 2.54];
  else if (ref.startsWith("ENC")) at = ({ A: [0, 0], C: [0, 2.5], B: [0, 5], S1: [14.5, 0], S2: [14.5, 5] } as Record<string, [number, number]>)[pin] ?? [0, 0];
  else if (ref.startsWith("DS")) at = [(n - 1) * 2.54, 0];
  else if (ref.startsWith("R")) at = pin === "1" ? [0, 0] : [10.16, 0];
  return toBoard(pl, at[0], at[1]);
}

export function schematicSvg(d: Design): string {
  const ink = "#1f3a52", wire = "#2f7d5b";
  const u = d.components.find((c) => c.ref === "U1");
  const nets = d.nets.filter((n) => n.class !== "ground");
  const boxH = nets.length * 7 + 8;
  const right = d.components.filter((c) => c.ref !== "U1");
  let y = 14;
  const blocks = right.map((c) => {
    const pins = d.nets.flatMap((n) => n.pins.filter((p) => p.ref === c.ref).map((p) => ({ pin: p.pin, net: n.name })));
    const h = Math.max(9, pins.length * 4 + 3), top = y;
    y += h + 5;
    return `<g data-ref="${c.ref}"><rect x="130" y="${top}" width="34" height="${h}" fill="#fffbe6" stroke="${ink}" stroke-width=".3"/><text x="147" y="${top + h / 2 + 1}" font-size="3" text-anchor="middle" fill="${ink}" font-family="sans-serif">${c.ref} ${c.value}</text>${pins.map((p, i) => `<path d="M130 ${top + 3.5 + i * 4}H116" stroke="${wire}" stroke-width=".3" fill="none"/><text x="115" y="${top + 4.4 + i * 4}" font-size="2.4" text-anchor="end" fill="${wire}" font-family="sans-serif">${p.net}</text>`).join("")}</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 ${Math.max(y, boxH + 28)}"><rect x="4" y="4" width="172" height="${Math.max(y, boxH + 28) - 8}" fill="none" stroke="${ink}" stroke-width=".3"/>
<g data-ref="U1"><rect x="20" y="14" width="42" height="${boxH}" fill="#fffbe6" stroke="${ink}" stroke-width=".4"/><text x="41" y="${14 + boxH / 2}" font-size="4" text-anchor="middle" fill="${ink}" font-family="sans-serif">U1 ${u?.value ?? ""}</text>${nets.map((n, i) => `<path d="M62 ${21 + i * 7}h12" stroke="${wire}" stroke-width=".3"/><text x="75" y="${22 + i * 7}" font-size="2.6" fill="${wire}" font-family="sans-serif">${n.name}</text>`).join("")}</g>${blocks.join("")}</svg>`;
}
