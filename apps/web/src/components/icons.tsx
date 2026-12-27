import type { SVGProps } from "react";

/** Line icons drawn on a 16 px grid with one stroke width, like drafting symbols. */
const P = {
  menu: "M2 5h12M2 11h12",
  two: "M5 3v10m6-10v10",
  three: "M3 3v10M8 3v10m5-10v10",
  parts: "M3 3h10v10H3zM6 6h4v4H6zM1 6h2m-2 4h2m10-4h2m-2 4h2M6 1v2m4-2v2m-4 10v2m4-2v2",
  info: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13ZM8 7v4M8 4.5V5",
  globe: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13ZM1.5 8h13M8 1.5c-3.7 3-3.7 10 0 13 3.7-3 3.7-10 0-13Z",
  mic: "M8 1.5a2 2 0 0 1 2 2v4a2 2 0 0 1-4 0v-4a2 2 0 0 1 2-2ZM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5",
  stop: "M4 4h8v8H4z",
  speaker: "M2 6v4h2.5L8 13V3L4.5 6H2ZM10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6.2 6.2 0 0 1 0 9",
  send: "M2 8h11M9 4l4 4-4 4",
  close: "M3.5 3.5l9 9M12.5 3.5l-9 9",
  plus: "M8 2.5v11M2.5 8h11",
  minus: "M2.5 8h11",
  down: "M3.5 6l4.5 4.5L12.5 6",
  left: "M10 3.5L5.5 8l4.5 4.5",
  file: "M4 1.5h5.5L12.5 4.5v10h-8.5zM9 1.5V5h3.5",
  download: "M8 2v8M4.5 6.5L8 10l3.5-3.5M2.5 13.5h11",
  out: "M6 3H3v10h10v-3M9 2.5h4.5V7M13.5 2.5L7.5 8.5",
  sun: "M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1",
  moon: "M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z",
  people: "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M10.5 2.7a2.5 2.5 0 0 1 0 4.6M12 9.8c1.5.6 2.5 1.9 2.5 3.7",
  fit: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
  dim: "M2 3v10M14 3v10M2 8h12M4.5 6L2 8l2.5 2M11.5 6L14 8l-2.5 2",
  talk: "M2 2.5h12v8H7l-3 3v-3H2z",
  adjust: "M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6M10 2.5v4M6 9.5v4",
  check: "M3 8.5l3.5 3.5L13 4.5",
  layers: "M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3",
  copy: "M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z",
} as const;
export type IconName = keyof typeof P;

export function Icon({ name, size = 16, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true" {...rest}>
      <path d={P[name]} />
    </svg>
  );
}
