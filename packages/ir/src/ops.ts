import { z } from "zod";
import { Decal, Panel } from "./panel.ts";
import { Action, Mechanical } from "./design.ts";

/**
 * The only ways a design can change. Chat, visual controls, the repair loop
 * and external agents all produce these; nothing edits the IR directly.
 */
export const MechanicalPatch = z.object({
  style: Mechanical.shape.style, wallMm: Mechanical.shape.wallMm, cornerRadiusMm: Mechanical.shape.cornerRadiusMm,
  tiltDeg: Mechanical.shape.tiltDeg, openingClearanceMm: Mechanical.shape.openingClearanceMm, boardClearanceMm: Mechanical.shape.boardClearanceMm,
  color: Mechanical.shape.color, finish: Mechanical.shape.finish, processId: z.enum(["fdm-pla", "fdm-petg", "sls-pa12", "mjf-pa12"]),
}).partial();

export const Operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_button_count"), value: z.number().int().min(0).max(12) }),
  /** Turns the device into one of the ready keyboard layouts, or changes the size of a keyboard. Key changes made before are replaced. */
  z.object({ op: z.literal("set_keyboard_layout"), layout: z.enum(["numpad", "40", "44", "48", "60"]) }),
  z.object({ op: z.literal("set_encoder_count"), value: z.number().int().min(0).max(2) }),
  z.object({ op: z.literal("set_led_count"), value: z.number().int().min(0).max(6) }),
  z.object({ op: z.literal("set_display"), partId: z.string().nullable() }),
  z.object({ op: z.literal("set_env_sensor"), present: z.boolean() }),
  z.object({ op: z.literal("set_light_sensor"), present: z.boolean() }),
  z.object({ op: z.literal("set_buzzer"), present: z.boolean() }),
  z.object({ op: z.literal("swap_part"), fromPartId: z.string(), toPartId: z.string() }),
  z.object({ op: z.literal("set_panel"), panel: Panel.nullable() }),
  z.object({ op: z.literal("set_decal"), decal: Decal.nullable() }),
  z.object({ op: z.literal("set_layout"), style: z.enum(["wide", "compact"]) }),
  z.object({ op: z.literal("set_mechanical"), patch: MechanicalPatch }),
  z.object({ op: z.literal("set_binding"), ref: z.string(), event: z.enum(["press", "cw", "ccw"]), action: Action, layer: z.number().int().min(1).max(3).optional().describe("Keyboards only: change the key on this layer instead of the base layer") }),
  z.object({ op: z.literal("set_label"), ref: z.string(), label: z.string().min(1).max(12) }),
  z.object({ op: z.literal("set_display_title"), title: z.string().min(1).max(16) }),
  z.object({ op: z.literal("set_led_mode"), ref: z.string(), mode: z.enum(["on", "breathe", "keypress", "toggle"]) }),
  z.object({ op: z.literal("rename_product"), name: z.string().min(1).max(30) }),
  z.object({ op: z.literal("set_quantity"), value: z.number().int().min(1).max(1000) }),
  /** Requirements change only through this explicit, user-attributed operation. The repair loop may not emit it. */
  z.object({ op: z.literal("set_requirement_value"), requirementId: z.string(), value: z.number() }),
]);
export type Operation = z.infer<typeof Operation>;
