/** A plain name for a colour, for sentences that are read or spoken. The exact value is shown beside a swatch. */
export function colorName(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, spread = max - min;
  if (Number.isNaN(l)) return hex;
  if (spread < 0.07 || (l < 0.14 && spread < 0.1)) return l < 0.22 ? "black" : l < 0.42 ? "dark grey" : l < 0.72 ? "grey" : l < 0.84 ? "light grey" : l < 0.97 ? "off-white" : "white";
  const h = 60 * (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4);
  if (h >= 12 && h < 45 && (l < 0.4 || (l < 0.5 && spread < 0.42))) return l < 0.22 ? "dark brown" : "brown";
  if (h >= 25 && h < 65 && l > 0.6 && spread < 0.3) return l > 0.85 ? "cream" : "beige";
  const name = h < 12 || h >= 345 ? "red" : h < 42 ? "orange" : h < 68 ? "yellow" : h < 165 ? "green" : h < 195 ? "teal" : h < 255 ? "blue" : h < 295 ? "purple" : "pink";
  return l < 0.35 ? `dark ${name}` : l > 0.72 ? `light ${name}` : name;
}
