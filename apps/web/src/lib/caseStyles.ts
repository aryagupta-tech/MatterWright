/** The case styles a person can choose from, straight from the design format. A picture is looked for at /styles/<id>.webp and drawn simply when there is none. */
export interface CaseStyle { id: string; name: string; about: string }
export { CASE_STYLES } from "@matterwright/ir";
