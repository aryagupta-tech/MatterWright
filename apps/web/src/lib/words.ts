import { rupees, type Action, type CheckResult, type EvidenceRecord, type NodeKind, type OrderStatus, type ProjectStage, type ReleaseLevel, type Requirement, type RevisionSummary, type Role } from "@matterwright/ir";

/** Plain-language names for everything the engine calls by an ID. Creator mode shows only these. */

export const RESULT: Record<CheckResult, { label: string; tone: "pass" | "fail" | "idle" | "off" | "review" }> = {
  PASS: { label: "Passed", tone: "pass" },
  FAIL: { label: "Failed", tone: "fail" },
  NOT_RUN: { label: "Not run", tone: "idle" },
  UNSUPPORTED: { label: "Cannot be checked here", tone: "off" },
  REVIEW_REQUIRED: { label: "Needs a person to review", tone: "review" },
};

export const METHOD: Record<EvidenceRecord["method"], string> = {
  "static-analysis": "Calculated from the design",
  "geometry-kernel": "Measured on the 3D model",
  "eda-rule-check": "Checked by circuit board software",
  "circuit-simulation": "Simulated circuit",
  "firmware-emulation": "Ran the real firmware in an emulator",
  "unit-test": "Automated code test",
  "physical-measurement": "Measured on a real device",
  "human-review": "Reviewed by a person",
};

export const LEVELS: ReleaseLevel[] = ["DRAFT", "DESIGN_CHECKED", "PROTOTYPE_APPROVED", "PHYSICALLY_TESTED", "PRODUCTION_RELEASED"];
export const LEVEL: Record<ReleaseLevel, { label: string; means: string }> = {
  DRAFT: { label: "Draft", means: "Some checks have not passed yet. Do not build this." },
  DESIGN_CHECKED: { label: "Design checked", means: "Every required computer check passed. Nobody has built one yet." },
  PROTOTYPE_APPROVED: { label: "Prototype approved", means: "A reviewer agreed that one prototype can be made." },
  PHYSICALLY_TESTED: { label: "Physically tested", means: "A real device passed the test plan." },
  PRODUCTION_RELEASED: { label: "Ready for production", means: "Approved for making more than a prototype." },
};

export const STAGE: Record<ProjectStage, string> = {
  compiling: "Reading your brief",
  clarifying: "Waiting for your answers",
  choosing: "Ready for you to choose",
  designing: "Being designed",
  ready: "Designed",
  rejected: "Outside what we can make",
  error: "Stopped",
};

export const REVISION_STATUS: Record<RevisionSummary["status"], string> = { building: "Building", passed: "Checks passed", failed: "A check failed", incomplete: "Checks incomplete" };

export const STEP: Record<NodeKind, { doing: string; thing: string }> = {
  "eda.schematic": { doing: "Draw the circuit", thing: "Circuit drawing" },
  "eda.pcb": { doing: "Lay out the circuit board", thing: "Circuit board" },
  "eda.fab": { doing: "Export factory files", thing: "Factory files" },
  "cad.enclosure": { doing: "Model the case", thing: "Case" },
  "fw.build": { doing: "Write and compile the firmware", thing: "Firmware" },
  "verify.requirements": { doing: "Compare with what you asked for", thing: "Requirement check" },
  "verify.electrical": { doing: "Check parts work together", thing: "Compatibility check" },
  "verify.erc": { doing: "Check the circuit rules", thing: "Circuit rule check" },
  "verify.drc": { doing: "Check the board can be made", thing: "Board rule check" },
  "verify.netlist": { doing: "Trace every copper connection", thing: "Copper connection check" },
  "verify.geometry": { doing: "Check everything fits", thing: "Fit check" },
  "verify.firmware": { doing: "Run the firmware in an emulator", thing: "Firmware test" },
  "verify.consistency": { doing: "Check all files agree", thing: "Cross-check of files" },
  "sim.electrical": { doing: "Simulate the circuit", thing: "Circuit simulation" },
  package: { doing: "Pack the files", thing: "Download package" },
};

/** Check IDs are stable, but new ones can appear, so fall back to the family and then to the ID in words. */
const CHECK_FAMILY: [RegExp, string][] = [
  [/^fw\./, "Running the real firmware in an emulator"],
  [/^pcb\./, "Checking the finished circuit board"],
  [/^sch\./, "Checking the circuit drawing"],
  [/^mech\./, "Measuring the 3D model for fit"],
  [/^elec\./, "Calculating power and signal levels"],
  [/^sim\./, "Simulating the circuit"],
  [/^x\./, "Comparing all the files with each other"],
  [/^(phys|proto|test)\./, "Measuring a real device"],
];
export const checkMethodWords = (id: string) => CHECK_FAMILY.find(([re]) => re.test(id))?.[1] ?? id.replace(/[._-]+/g, " ");

function measuredBy(r: Requirement): string {
  switch (r.metric?.name) {
    case undefined: return "No automatic check. A person has to look at this";
    case "unit_cost_usd": return "Adding up the price of every part";
    case "width_mm": case "depth_mm": case "height_mm": return "Measuring the finished 3D model";
    case "supply_voltage_v": case "current_ma": return "Calculating it from the part data";
    case "mechanical_keys": return "Looking up the switch type";
    case "temperature_sensor_count": case "humidity_sensor_count": case "light_sensor_count": return "Checking that the sensor is in the finished design";
    case "usb_hid": return "Reading the firmware settings";
    default: return "Counting them in the finished design";
  }
}
export function howChecked(r: Requirement): string {
  const ways = [...new Set([measuredBy(r), ...r.acceptance.filter((a) => !a.startsWith("req.")).map(checkMethodWords)])];
  return ways.map((w, i) => (i ? w.charAt(0).toLowerCase() + w.slice(1) : w)).join(", then ");
}

const MEASURE: Record<string, string> = {
  button_count: "Buttons", encoder_count: "Knobs", display_count: "Screens", led_count: "Lights", temperature_sensor_count: "Temperature sensors", humidity_sensor_count: "Humidity sensors", light_sensor_count: "Light sensors", buzzer_count: "Buzzers",
  unit_cost_usd: "Cost for one", width_mm: "Width", depth_mm: "Depth", height_mm: "Height", supply_voltage_v: "Supply", current_ma: "Current", usb_hid: "Works as a USB keyboard", mechanical_keys: "Mechanical keys",
};
export const measureName = (name: string) => MEASURE[name] ?? (name.charAt(0).toUpperCase() + name.slice(1)).replace(/_/g, " ");
export function measureValue(v: number, unit: string): string {
  if (unit === "USD") return rupees(v);
  const n = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return unit && unit !== "count" ? `${n} ${unit}` : n;
}

export const MEDIA_LABEL: Record<Extract<Action, { type: "media" }>["usage"], string> = {
  volume_up: "Volume up", volume_down: "Volume down", mute: "Mute sound", play_pause: "Play or pause", next: "Next track", previous: "Previous track", stop: "Stop",
};
export const KEY_NAME: Record<string, string> = { ENTER: "Enter", ESC: "Esc", TAB: "Tab", SPACE: "Space", UP: "Up", DOWN: "Down", LEFT: "Left", RIGHT: "Right", BACKSPACE: "Backspace", DELETE: "Delete", HOME: "Home", END: "End", PAGEUP: "Page up", PAGEDOWN: "Page down", INSERT: "Insert", PRINTSCREEN: "Print screen", CAPS_LOCK: "Caps lock", NUM_LOCK: "Num lock", KP_PLUS: "Pad +", KP_MINUS: "Pad -", KP_MULTIPLY: "Pad *", KP_DIVIDE: "Pad /", KP_DOT: "Pad .", KP_ENTER: "Pad Enter", ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`KP_${i}`, `Pad ${i}`])) };
export const MOD_LABEL = { ctrl: "Ctrl", shift: "Shift", alt: "Alt", gui: "Cmd / Win" } as const;
export function actionLabel(a: Action | undefined): string {
  switch (a?.type) {
    case "key": return [...a.mods.map((m) => MOD_LABEL[m]), KEY_NAME[a.key] ?? a.key].join(" + ");
    case "media": return MEDIA_LABEL[a.usage];
    case "led_toggle": return "Turn a light on or off";
    case "next_page": return "Show the next screen page";
    case "modifier": return MOD_LABEL[a.mod];
    case "layer": return a.mode === "hold" ? `Hold for layer ${a.layer}` : `Layer ${a.layer} on or off`;
    default: return "Does nothing";
  }
}

export const ROLE: Record<Role, { label: string; can: string }> = {
  owner: { label: "Owner", can: "Can do everything, including approvals and orders" },
  engineer: { label: "Engineer", can: "Can change and build the design" },
  reviewer: { label: "Reviewer", can: "Can approve, but not change the design" },
  viewer: { label: "Viewer", can: "Can look, but not change anything" },
};
export const canEdit = (role: Role) => role === "owner" || role === "engineer";
export const canApprove = (role: Role) => role === "owner" || role === "reviewer";

export const ORDER: Record<OrderStatus, string> = {
  DRAFT: "Draft", QUOTE_REQUESTED: "Quote requested", QUOTED: "Quoted", APPROVED: "Approved", ORDERED: "Ordered", IN_PRODUCTION: "In production", INSPECTION: "Being inspected", SHIPPED: "Shipped", DELIVERED: "Delivered", PARTIALLY_FULFILLED: "Partly delivered", REWORK: "Being reworked", FAILED: "Failed", CANCELLED: "Cancelled",
};

export const FINISH = { matte: "Matte", satin: "Satin", textured: "Textured" } as const;
export const PROCESS = {
  "fdm-pla": { label: "3D printed, PLA", note: "Cheapest, softens in a hot car" },
  "fdm-petg": { label: "3D printed, PETG", note: "Tougher, handles more heat" },
  "sls-pa12": { label: "Laser sintered nylon", note: "Strong, fine grainy surface" },
  "mjf-pa12": { label: "Fused nylon (MJF)", note: "Strong, even grey surface" },
} as const;
export const BLOCK_THING: Record<string, string> = { controller: "The small computer that runs everything", button: "A key you press", encoder: "A knob you turn and press", display: "The screen", led: "A light", "env-sensor": "Senses temperature and humidity", "light-sensor": "Senses how bright the room is", buzzer: "Beeps when you press something", "i2c-bus": "Connects the screen and sensors", "key-matrix": "Lets a few controller pins read every key" };
