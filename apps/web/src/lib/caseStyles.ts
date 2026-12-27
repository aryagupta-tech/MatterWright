/** The case styles a person can choose from, straight from the design format. A picture is looked for at /styles/<id>.webp and drawn simply when there is none. */
export type CaseStyle = (typeof import("@matterwright/ir").CASE_STYLES)[number];
export { CASE_STYLES } from "@matterwright/ir";
