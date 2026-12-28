import { Action, Mechanical, Requirement } from "@matterwright/ir";
import { z } from "zod";

/** Structured engineering specification: the output of the requirements compiler. */
export const DeviceSpec = z.object({
  title: z.string().min(1).max(30),
  summary: z.string(),
  deviceClass: z.enum(["desk-controller", "sensor-display", "led-accessory", "environment-monitor", "keyboard"]),
  /** At most 12, or a full grid of rows x cols keys when `keyboard` is present. */
  buttons: z.array(z.object({ label: z.string().max(12), action: Action })).max(60),
  keyboard: z.object({
    rows: z.number().int().min(2).max(8), cols: z.number().int().min(2).max(16),
    /** Layers above the base layer. `key` is the position in `buttons`. */
    layers: z.array(z.object({ name: z.string().min(1).max(12), keys: z.array(z.object({ key: z.number().int().min(0), action: Action })) })).max(3),
  }).optional(),
  encoders: z.number().int().min(0).max(2),
  display: z.boolean(),
  leds: z.number().int().min(0).max(6),
  envSensor: z.boolean(),
  lightSensor: z.boolean().optional(),
  buzzer: z.boolean().optional(),
  /** Catalog ids the person's own words allow for the controller. Empty or absent: any verified board. */
  boards: z.array(z.string()).optional(),
  limits: z.object({ unitCostUsd: z.number().positive().optional(), widthMm: z.number().positive().optional(), depthMm: z.number().positive().optional(), heightMm: z.number().positive().optional() }),
  weights: z.object({ cost: z.number(), size: z.number(), simplicity: z.number(), availability: z.number() }),
  look: z.object({ style: Mechanical.shape.style.optional(), color: Mechanical.shape.color.optional(), process: Mechanical.shape.process.shape.id.optional() }),
  quantity: z.number().int().min(1).max(1000),
  requirements: z.array(Requirement),
});
export type DeviceSpec = z.infer<typeof DeviceSpec>;

/** Everything a designer may choose. Recoverable from any Design, so the IR stays the only state. */
export interface Choices {
  mcu: string;
  switchPart: string | null;
  encoderPart: string | null;
  displayPart: string | null;
  sensorPart: string | null;
  ledPart: string | null;
  /** Only present on designs that have one, so older choices compare and sort as before. */
  lightPart?: string | null;
  buzzerPart?: string | null;
  layout: "wide" | "compact";
}
