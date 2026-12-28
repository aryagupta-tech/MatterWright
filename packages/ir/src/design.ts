import { z } from "zod";
import { Panel, Decal } from "./panel.ts";
import { Part } from "./part.ts";

/**
 * Hardware IR. One immutable document per design revision. Every artifact is
 * derived from this document and nothing else.
 *
 * Units: mm, V, mA, USD, degrees. Board frame: origin at the board's top-left
 * corner, x right, y DOWN, rotation counter-clockwise in degrees (KiCad's
 * convention). Mechanical frame: same x, y' = -y, z up from the PCB top face.
 *
 * Results do not live here: evidence, artifacts and approvals reference
 * `revisionHash`, so nothing a check produces can alter what it checked.
 */
export const IR_VERSION = "1.0.0";

export const Requirement = z.object({
  id: z.string().regex(/^R\d+$/),
  kind: z.enum(["function", "interface", "size", "cost", "power", "environment", "appearance", "manufacturing"]),
  statement: z.string(),
  priority: z.enum(["must", "should", "could"]),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("user"), quote: z.string() }),
    z.object({ type: z.literal("clarification"), question: z.string(), answer: z.string() }),
    z.object({ type: z.literal("assumption"), reason: z.string() }),
  ]),
  metric: z
    .object({
      name: z.enum([
        "button_count", "encoder_count", "display_count", "led_count", "temperature_sensor_count", "humidity_sensor_count", "light_sensor_count", "buzzer_count",
        "unit_cost_usd", "width_mm", "depth_mm", "height_mm", "supply_voltage_v", "current_ma", "usb_hid", "mechanical_keys", "usb_c", "named_board",
      ]),
      op: z.enum(["==", "<=", ">="]),
      value: z.number(),
      unit: z.string(),
    })
    .optional(),
  acceptance: z.array(z.string()).describe("Check IDs that decide this requirement"),
});
export type Requirement = z.infer<typeof Requirement>;
export type MetricName = NonNullable<Requirement["metric"]>["name"];

export const BlockKind = z.enum(["controller", "button", "encoder", "display", "led", "env-sensor", "light-sensor", "buzzer", "i2c-bus", "key-matrix"]);
export type BlockKind = z.infer<typeof BlockKind>;

export const Block = z.object({
  id: z.string(),
  kind: BlockKind,
  module: z.string().describe("Reusable module and version, e.g. mw/button-direct@1"),
  label: z.string(),
  refs: z.array(z.string()),
  satisfies: z.array(z.string()).default([]).describe("Requirement IDs"),
});
export type Block = z.infer<typeof Block>;

export const PowerDomain = z.object({
  id: z.string(),
  net: z.string(),
  nominalV: z.number(),
  minV: z.number(),
  maxV: z.number(),
  sourceRef: z.string(),
  budgetMa: z.number(),
});

export const Interface = z.object({
  id: z.string(),
  type: z.enum(["i2c", "gpio", "usb"]),
  nets: z.array(z.string()),
  controllerRef: z.string(),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});

export const Component = z.object({
  ref: z.string().regex(/^[A-Z]+\d+$/),
  partId: z.string(),
  block: z.string(),
  value: z.string(),
  label: z.string().optional().describe("User-facing name, e.g. 'Mute'"),
});
export type Component = z.infer<typeof Component>;

export const Net = z.object({
  name: z.string(),
  class: z.enum(["power", "ground", "signal", "i2c"]),
  pins: z.array(z.object({ ref: z.string(), pin: z.string() })).min(1),
});
export type Net = z.infer<typeof Net>;

export const RuleProfile = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string().describe("Where the numbers came from"),
  verifiedAt: z.string().optional(),
  minTrackMm: z.number(),
  minClearanceMm: z.number(),
  minViaDiameterMm: z.number(),
  minViaDrillMm: z.number(),
  minHoleMm: z.number(),
  minAnnularMm: z.number(),
  minEdgeClearanceMm: z.number(),
  minHoleToHoleMm: z.number(),
  layers: z.array(z.number()),
  /** What we route with. Always at least as strict as the minimums above. */
  design: z.object({ trackMm: z.number(), powerTrackMm: z.number(), clearanceMm: z.number(), viaDiameterMm: z.number(), viaDrillMm: z.number() }),
});
export type RuleProfile = z.infer<typeof RuleProfile>;

export const Placement = z.object({ ref: z.string(), x: z.number(), y: z.number(), rotation: z.number(), side: z.enum(["top", "bottom"]) });
export type Placement = z.infer<typeof Placement>;

export const Board = z.object({
  panel: Panel.optional(),
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  thicknessMm: z.number().default(1.6),
  cornerRadiusMm: z.number().default(3),
  layers: z.literal(2),
  ruleProfile: RuleProfile,
  mountingHoles: z.array(z.object({ x: z.number(), y: z.number(), drillMm: z.number(), keepoutMm: z.number() })),
  placements: z.array(Placement),
  layoutStyle: z.enum(["wide", "compact"]),
  /** Keyboards only. Where every key belongs on the grid, in key units; the placements put the switches there. */
  keyGrid: z.object({
    unitMm: z.number().positive().describe("Distance between two neighbouring 1u keys"),
    origin: z.object({ x: z.number(), y: z.number() }).describe("Rear left corner of the key field on the board, mm"),
    keys: z.array(z.object({ ref: z.string(), x: z.number().min(0), y: z.number().min(0), w: z.number().min(1).max(6.25) })).describe("Rear left corner and width of each key, in units"),
  }).optional(),
});
export type Board = z.infer<typeof Board>;

/** Every case shape the CAD engine can build. The one list for pickers, prompts and validation; thumbnails are at /styles/<id>.webp. */
export const CASE_STYLES = [
  { id: "soft", name: "Soft", about: "Rounded all over, floating on a thin shadow line." },
  { id: "crisp", name: "Crisp", about: "Straight sides with a clean, cut top edge." },
  { id: "wedge", name: "Wedge", about: "Tilted towards you, with softened edges." },
  { id: "tray", name: "Two-tone tray", about: "The base colour wraps up the sides and holds a lighter lid." },
  { id: "ribbed", name: "Ribbed", about: "Fluted sides that are easy to grip." },
] as const;
export type CaseStyle = (typeof CASE_STYLES)[number]["id"];
export const CASE_STYLE_IDS = CASE_STYLES.map((s) => s.id) as [CaseStyle, ...CaseStyle[]];

export const Mechanical = z.object({
  decal: Decal.optional(),
  style: z.enum(CASE_STYLE_IDS).describe(CASE_STYLES.map((s) => `${s.id} = ${s.about}`).join(" ")),
  wallMm: z.number().min(1.2).max(5),
  boardClearanceMm: z.number().min(0.2).max(3),
  cornerRadiusMm: z.number().min(0.5).max(20),
  tiltDeg: z.number().min(0).max(15),
  openingClearanceMm: z.number().min(0.1).max(2),
  underBoardMm: z.number().min(2).max(12).describe("Space under the PCB for solder joints"),
  color: z.object({ body: z.string(), base: z.string(), accent: z.string() }),
  finish: z.enum(["matte", "satin", "textured"]),
  process: z.object({
    id: z.enum(["fdm-pla", "fdm-petg", "sls-pa12", "mjf-pa12"]),
    minWallMm: z.number(),
    minFeatureMm: z.number(),
    maxOverhangDeg: z.number().optional(),
    maxPartMm: z.tuple([z.number(), z.number(), z.number()]),
    source: z.string(),
  }),
  fastener: z.object({ partId: z.string(), screwDiameterMm: z.number(), pilotDiameterMm: z.number(), headDiameterMm: z.number(), headHeightMm: z.number(), lengthMm: z.number() }),
  /** Keyboards only. A separate plate the switches clip into. It stands on legs on the board, and the base holds the board up under every leg. */
  keyPlate: z.object({
    thicknessMm: z.number().min(1).max(5), topZMm: z.number().describe("Top face above the board"), cutoutMm: z.number().describe("Square opening per switch"),
    x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(),
    legDiameterMm: z.number().min(2).max(6),
    supports: z.array(z.object({ x: z.number(), y: z.number() })).min(3),
  }).optional().describe("Outline (x, y = rear left corner) and supports in the board frame, mm"),
});
export type Mechanical = z.infer<typeof Mechanical>;

export const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("key"), mods: z.array(z.enum(["ctrl", "shift", "alt", "gui"])).default([]), key: z.string().describe("HID key name: A-Z, 0-9, F1-F24, ENTER, ESC, TAB, SPACE, arrows, KP_0-KP_9") }),
  z.object({ type: z.literal("media"), usage: z.enum(["volume_up", "volume_down", "mute", "play_pause", "next", "previous", "stop"]) }),
  z.object({ type: z.literal("led_toggle"), ref: z.string() }),
  z.object({ type: z.literal("next_page") }),
  z.object({ type: z.literal("modifier"), mod: z.enum(["ctrl", "shift", "alt", "gui"]) }),
  z.object({ type: z.literal("layer"), layer: z.number().int().min(1).max(3), mode: z.enum(["hold", "toggle"]) }),
  z.object({ type: z.literal("none") }),
]);
export type Action = z.infer<typeof Action>;

export const Firmware = z.object({
  platform: z.literal("rp2040"),
  sdkBoard: z.string().regex(/^[a-z0-9_]{1,40}$/).describe("Board name in the Pico SDK, from the controller's catalog entry. The firmware engine accepts only the boards it lists."),
  usb: z.object({ hid: z.boolean(), productName: z.string().max(30) }),
  pins: z.array(z.object({ role: z.string().describe("e.g. SW1, ENC1_A, ENC1_B, ENC1_SW, I2C_SDA, I2C_SCL, LED1"), gpio: z.number().int().min(0).max(29), net: z.string() })),
  bindings: z.array(z.object({ ref: z.string(), event: z.enum(["press", "cw", "ccw"]), action: Action })),
  i2c: z.object({ instance: z.union([z.literal(0), z.literal(1)]), hz: z.number().int() }).optional(),
  display: z.object({ ref: z.string(), driver: z.enum(["ssd1306"]), width: z.number(), height: z.number(), address: z.number(), title: z.string().max(16) }).optional(),
  sensors: z.array(z.object({ ref: z.string(), driver: z.enum(["sht4x", "bh1750"]), address: z.number(), periodMs: z.number().int() })).default([]),
  leds: z.array(z.object({ ref: z.string(), mode: z.enum(["on", "breathe", "keypress", "toggle"]) })).default([]),
  /** Passive piezo element on one PWM output. Absent on designs without one. */
  buzzer: z.object({ ref: z.string(), toneHz: z.number().int().min(100).max(10_000), beepMs: z.number().int().min(10).max(1000) }).optional(),
  debounceMs: z.number().int().min(1).max(50),
  /** Keyboards only. Switches at the crossings of rows and columns, each with its own diode. `bindings` is the base layer. */
  matrix: z.object({
    diodes: z.enum(["col2row", "row2col"]).describe("Which way current flows through a pressed key. col2row: cathodes on the rows"),
    rows: z.array(z.string()).min(1).max(8).describe("Pin roles, e.g. ROW1"),
    cols: z.array(z.string()).min(1).max(16).describe("Pin roles, e.g. COL1"),
    keys: z.array(z.object({ ref: z.string(), row: z.number().int().min(0), col: z.number().int().min(0), diode: z.string() })).min(1),
    settleUs: z.number().int().min(1).max(50),
  }).optional(),
  /** Layers above the base layer, reached with a "layer" action. A key that a layer does not list keeps its action from the layer below. */
  layers: z.array(z.object({ name: z.string().min(1).max(12), bindings: z.array(z.object({ ref: z.string(), action: Action })) })).max(3).optional(),
});
export type Firmware = z.infer<typeof Firmware>;

export const ManufacturingPlan = z.object({
  quantity: z.number().int().positive(),
  costModel: z.object({
    id: z.string(),
    basis: z.literal("estimate"),
    lines: z.array(z.object({ id: z.string(), label: z.string(), category: z.enum(["components", "pcb", "assembly", "enclosure", "finishing", "testing", "nre", "packaging"]), unitUsd: z.number(), formula: z.string() })),
    unitUsd: z.number(),
  }),
});

export const Intent = z.object({
  text: z.string(),
  language: z.string(),
  english: z.string(),
  channel: z.enum(["text", "voice", "api"]),
});

export const Design = z.object({
  irVersion: z.literal(IR_VERSION),
  product: z.object({
    name: z.string(),
    summary: z.string(),
    deviceClass: z.enum(["desk-controller", "sensor-display", "led-accessory", "environment-monitor", "keyboard"]),
  }),
  intent: Intent,
  requirements: z.array(Requirement),
  architecture: z.object({
    candidateId: z.string(),
    blocks: z.array(Block),
    powerDomains: z.array(PowerDomain),
    interfaces: z.array(Interface),
  }),
  /** Frozen snapshot of every catalog part used, so a revision never changes when the catalog does. */
  parts: z.record(z.string(), Part),
  components: z.array(Component),
  nets: z.array(Net),
  board: Board,
  mechanical: Mechanical,
  firmware: Firmware,
  manufacturing: ManufacturingPlan,
  /** Non-PCB items: keycaps, knobs, screws. */
  accessories: z.array(z.object({ partId: z.string(), quantity: z.number().int().positive(), forRef: z.string().optional() })),
}).superRefine((d, ctx) => {
  // Referential integrity. Engineering faults (a net with one end, a wrong pin function) are for the verifier to report.
  const bad = (message: string, ...path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const partOf = new Map<string, Part>();
  d.components.forEach((c, i) => {
    const part = Object.hasOwn(d.parts, c.partId) ? d.parts[c.partId] : undefined;
    if (!part) bad(`${c.ref} uses part ${c.partId}, which the design does not contain`, "components", i, "partId");
    else if (partOf.has(c.ref)) bad(`${c.ref} is used twice`, "components", i, "ref");
    else partOf.set(c.ref, part);
  });
  for (const [id, p] of Object.entries(d.parts)) if (p.id !== id) bad(`Part ${id} is stored under the wrong name`, "parts", id);
  const seen = new Map<string, string>(), names = new Set<string>();
  d.nets.forEach((n, i) => {
    if (names.has(n.name)) bad(`Net ${n.name} is declared twice`, "nets", i, "name");
    names.add(n.name);
    n.pins.forEach((p, k) => {
      const at = `${p.ref}.${p.pin}`;
      if (!partOf.get(p.ref)?.pins.some((x) => x.number === p.pin)) bad(`Net ${n.name} connects ${at}, which does not exist`, "nets", i, "pins", k);
      if (seen.has(at)) bad(`${at} is on both ${seen.get(at)} and ${n.name}`, "nets", i, "pins", k);
      seen.set(at, n.name);
    });
  });
  d.board.placements.forEach((p, i) => { if (!partOf.has(p.ref)) bad(`${p.ref} is placed but is not a component`, "board", "placements", i); });
  d.board.keyGrid?.keys.forEach((k, i) => { if (partOf.get(k.ref)?.category !== "switch") bad(`${k.ref} is on the key grid but is not a switch`, "board", "keyGrid", "keys", i); });
  const m = d.firmware.matrix;
  m?.keys.forEach((k, i) => {
    if (partOf.get(k.ref)?.category !== "switch") bad(`${k.ref} is in the key matrix but is not a switch`, "firmware", "matrix", "keys", i);
    if (partOf.get(k.diode)?.category !== "diode") bad(`${k.diode} is in the key matrix but is not a diode`, "firmware", "matrix", "keys", i);
    if (k.row >= m.rows.length || k.col >= m.cols.length) bad(`${k.ref} is on a row or column that does not exist`, "firmware", "matrix", "keys", i);
  });
  d.firmware.layers?.forEach((l, i) => l.bindings.forEach((b, k) => { if (!partOf.has(b.ref)) bad(`Layer ${l.name} binds ${b.ref}, which is not a component`, "firmware", "layers", i, "bindings", k); }));
  d.accessories.forEach((a, i) => { if (!Object.hasOwn(d.parts, a.partId)) bad(`Accessory ${a.partId} is not in the design`, "accessories", i); });
});
export type Design = z.infer<typeof Design>;
export type DesignSection = keyof Design;
