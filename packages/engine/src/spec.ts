import { Action, Mechanical, Requirement } from "@matterwright/ir";
import { z } from "zod";

/** Structured engineering specification: the output of the requirements compiler. */
export const DeviceSpec = z.object({
  title: z.string().min(1).max(30),
  summary: z.string(),
  deviceClass: z.enum(["desk-controller", "sensor-display", "led-accessory", "environment-monitor"]),
  buttons: z.array(z.object({ label: z.string().max(12), action: Action })).max(12),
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
  look: z.object({ style: Mechanical.shape.style.optional(), color: Mechanical.shape.color.optional() }),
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
