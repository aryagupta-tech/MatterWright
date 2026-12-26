import { z } from "zod";
import { CheckOutcome } from "./evidence.ts";

/**
 * Engine protocol. Engines run in containers with no network. The orchestrator
 * and an engine share one spool volume and nothing else:
 *
 *   in/<jobId>/request.json + files/*     written under tmp/, then renamed
 *   work/<jobId>/                         claimed by the engine (atomic rename)
 *   work/<jobId>/progress.jsonl           {"pct":40,"message":"routing"}
 *   out/<jobId>/result.json + files/*     renamed into place when complete
 *   cancel/<jobId>                        touch to cancel
 */
export const ENGINE_PROTOCOL = "mw-engine/1";

export const EngineRequest = z.object({
  protocol: z.literal(ENGINE_PROTOCOL),
  jobId: z.string().regex(/^[a-z0-9-]{8,64}$/),
  kind: z.string(),
  inputKey: z.string(),
  timeoutS: z.number().int().positive(),
  params: z.record(z.string(), z.unknown()).default({}),
  files: z.array(z.object({ name: z.string(), sha256: z.string(), size: z.number().int() })),
});
export type EngineRequest = z.infer<typeof EngineRequest>;

const SafeName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*){0,4}$/);

export const EngineOutput = z.object({ name: SafeName, kind: z.string(), mediaType: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().nonnegative() });
export type EngineOutput = z.infer<typeof EngineOutput>;

export const EngineResult = z.object({
  protocol: z.literal(ENGINE_PROTOCOL),
  jobId: z.string(),
  status: z.enum(["succeeded", "failed"]),
  tools: z.array(z.object({ name: z.string(), version: z.string() })),
  outputs: z.array(EngineOutput),
  metrics: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
  checks: z.array(CheckOutcome).default([]),
  error: z.object({ code: z.string(), message: z.string(), detail: z.string().optional() }).optional(),
  startedAt: z.string(),
  finishedAt: z.string(),
  peakRssMb: z.number().optional(),
  logTail: z.string().default(""),
});
export type EngineResult = z.infer<typeof EngineResult>;
