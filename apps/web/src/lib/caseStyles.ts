/** The case styles a person can choose from. A picture is looked for at /styles/<id>.webp and drawn simply when there is none. */
export interface CaseStyle { id: string; name: string; about: string }

// The only place the picker gets its styles from. Once packages/ir exports its table, this becomes:
// export { CASE_STYLES } from "@matterwright/ir";
export const CASE_STYLES: readonly CaseStyle[] = [
  { id: "soft", name: "Soft", about: "Rounded edges all the way round" },
  { id: "crisp", name: "Crisp", about: "Straight sides with a thin bevel" },
  { id: "wedge", name: "Wedge", about: "Slopes down toward you" },
];
