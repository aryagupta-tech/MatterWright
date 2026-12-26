import { randomBytes } from "node:crypto";

export interface Config {
  port: number;
  databaseUrl: string;
  spoolRoot: string;
  store: { kind: "fs"; dir: string } | { kind: "s3"; endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string };
  sarvamKey: string | null;
  /** Most the whole installation may spend on AI in 24 hours, whoever asks. Null means only the workspace budgets apply. */
  aiDailyInr: number | null;
  cookieSecure: boolean;
  guestDays: number;
  allowedOrigins: string[];
  /** Set only when a proxy you control is the sole way in; otherwise callers could choose their own address. */
  trustProxy: boolean;
}
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is required`); return v; };
  return {
    port: Number(env.PORT ?? 8787),
    databaseUrl: need("DATABASE_URL"),
    spoolRoot: env.MW_SPOOL_ROOT ?? "/spool",
    store: env.S3_ENDPOINT
      ? { kind: "s3", endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET ?? "matterwright", accessKeyId: need("S3_ACCESS_KEY_ID"), secretAccessKey: need("S3_SECRET_ACCESS_KEY"), region: env.S3_REGION ?? "us-east-1" }
      : { kind: "fs", dir: env.MW_STORE_DIR ?? "./data/artifacts" },
    sarvamKey: env.MW_OFFLINE === "1" ? null : env.SARVAM_API_KEY?.trim() || null,
    aiDailyInr: env.MW_AI_DAILY_INR ? Number(env.MW_AI_DAILY_INR) : null,
    cookieSecure: env.MW_COOKIE_SECURE === "1",
    guestDays: 30,
    allowedOrigins: (env.MW_ALLOWED_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000").split(",").map((s) => s.trim()).filter(Boolean),
    trustProxy: env.MW_TRUST_PROXY === "1",
  };
}
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** 100 bits of randomness; unguessable and safe in URLs. */
export const newId = (prefix: string): string => `${prefix}_${Array.from(randomBytes(20), (b) => ALPHABET[b & 31]).join("")}`;
