import { INR_PER_USD, inr, rupees, type Part } from "@matterwright/ir";
export { INR_PER_USD, inr, rupees };
/** What a shop asks, in rupees, with its own currency beside it. */
export function listedPrice(p: Part["pricing"][number]): string {
  if (p.currency === "INR") return inr(p.unitPrice);
  return `${rupees(p.currency === "EUR" ? p.unitPrice / 0.92 : p.unitPrice)} (${p.currency === "EUR" ? "€" : "$"}${p.unitPrice < 0.1 ? p.unitPrice : p.unitPrice.toFixed(2)})`;
}
/** Millimetres to one decimal, without a trailing zero. */
/** A hair below the half, so 20.45 and 20.4499 read the same. */
export const mm = (v: number) => String(Math.round((v - 0.002) * 10) / 10);
export const num = (v: number) => (Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2).replace(/0$/, "") : v.toPrecision(3).replace(/0+$/, ""));

export function duration(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${Math.max(0.1, Math.round(ms / 100) / 10)} s`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function when(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.round((now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return day(iso);
}
export const day = (iso: string) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? iso : t.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
};
export const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
