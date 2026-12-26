import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AwsClient } from "aws4fetch";
import type { Config } from "./config.ts";

/** Content-addressed blobs. A key is the SHA-256 of the bytes and is re-checked on every read. */
export interface BlobStore {
  put(bytes: Uint8Array): Promise<string>;
  get(sha256: string): Promise<Uint8Array>;
  ready(): Promise<void>;
}
export const sha256 = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const check = (sha: string) => { if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("invalid blob key"); return sha; };
const verified = (sha: string, b: Uint8Array) => { if (sha256(b) !== sha) throw new Error(`blob ${sha.slice(0, 12)} is corrupted`); return b; };

export function openStore(cfg: Config["store"]): BlobStore {
  if (cfg.kind === "fs") {
    const path = (sha: string) => join(cfg.dir, sha.slice(0, 2), sha);
    return {
      ready: async () => void (await mkdir(cfg.dir, { recursive: true })),
      put: async (b) => {
        const sha = sha256(b), p = path(sha);
        if (await stat(p).then(() => true, () => false)) return sha;
        await mkdir(join(cfg.dir, sha.slice(0, 2)), { recursive: true });
        const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}`;
        await writeFile(tmp, b);
        await rename(tmp, p);
        return sha;
      },
      get: async (sha) => verified(sha, await readFile(path(check(sha)))),
    };
  }
  const s3 = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: "s3", retries: 2 });
  const base = `${cfg.endpoint.replace(/\/$/, "")}/${cfg.bucket}`;
  const url = (sha: string) => `${base}/sha256/${sha.slice(0, 2)}/${check(sha)}`;
  return {
    ready: async () => {
      for (let i = 0; i < 40; i++) {
        try {
          const head = await s3.fetch(base, { method: "HEAD" });
          if (head.ok) return;
          const made = await s3.fetch(base, { method: "PUT" });
          if (made.ok || made.status === 409) return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error("object storage is not reachable");
    },
    put: async (b) => {
      const sha = sha256(b);
      if ((await s3.fetch(url(sha), { method: "HEAD" })).ok) return sha;
      const res = await s3.fetch(url(sha), { method: "PUT", body: b as BodyInit, headers: { "x-amz-content-sha256": sha } });
      if (!res.ok) throw new Error(`object storage refused a write (${res.status})`);
      return sha;
    },
    get: async (sha) => {
      const res = await s3.fetch(url(sha));
      if (!res.ok) throw new Error(`object storage has no blob ${sha.slice(0, 12)} (${res.status})`);
      return verified(sha, new Uint8Array(await res.arrayBuffer()));
    },
  };
}
