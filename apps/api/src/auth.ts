import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Role } from "@matterwright/ir";
import { newId } from "./config.ts";
import type { Db } from "./db.ts";
import { ApiFailure } from "./errors.ts";

const kdf = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const COST = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const hashToken = (t: string): string => createHash("sha256").update(t).digest("hex");

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${(await kdf(pw, salt, 32, COST)).toString("base64url")}`;
}
async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  // Same work whether or not the account exists, so timing does not reveal it.
  const [, salt, want] = (stored ?? `scrypt$${"A".repeat(22)}$${"A".repeat(43)}`).split("$");
  const got = await kdf(pw, Buffer.from(salt!, "base64url"), 32, COST);
  const w = Buffer.from(want!, "base64url");
  return w.length === got.length && timingSafeEqual(w, got) && stored !== null;
}

export type Scope = "read" | "design" | "quote";
export interface Actor { userId: string; orgId: string; role: Role; name: string; email: string | null; guest: boolean; via: "session" | "key"; keyId?: string; scopes: Scope[] }

export async function createAccount(db: Db, a: { email: string | null; password: string | null; name: string; guest: boolean }): Promise<{ userId: string; orgId: string }> {
  const userId = newId("usr"), orgId = newId("org");
  const pw = a.password ? await hashPassword(a.password) : null;
  await db.tx(async (t) => {
    if (a.email && (await t.query("select 1 from users where email = $1", [a.email])).length) throw new ApiFailure(409, "email_taken", "An account with this email already exists");
    await t.query("insert into users (id, email, name, password_hash, guest) values ($1,$2,$3,$4,$5)", [userId, a.email, a.name, pw, a.guest]);
    await t.query("insert into orgs (id, name, ai_budget_inr) values ($1,$2,$3)", [orgId, a.guest ? "Guest workspace" : `${a.name}'s workspace`, a.guest ? 5 : 25]);
    await t.query("insert into memberships (org_id, user_id, role) values ($1,$2,'owner')", [orgId, userId]);
  });
  return { userId, orgId };
}
/** A guest becomes an account in place, so everything they made comes along. Their old sessions end. */
export async function upgradeGuest(db: Db, guest: { userId: string; orgId: string }, a: { email: string; password: string; name: string }): Promise<{ userId: string; orgId: string }> {
  const pw = await hashPassword(a.password);
  await db.tx(async (t) => {
    if ((await t.query("select 1 from users where email = $1", [a.email])).length) throw new ApiFailure(409, "email_taken", "An account with this email already exists");
    if (!(await t.query("update users set email = $2, name = $3, password_hash = $4, guest = false where id = $1 and guest returning id", [guest.userId, a.email, a.name, pw])).length) throw new ApiFailure(409, "not_guest", "This session already has an account");
    await t.query("update orgs set name = $2, ai_budget_inr = 25 where id = $1", [guest.orgId, `${a.name}'s workspace`]);
    await t.query("delete from sessions where user_id = $1", [guest.userId]);
  });
  return guest;
}
export async function login(db: Db, email: string, password: string): Promise<{ userId: string; orgId: string }> {
  const u = (await db.query("select u.id, u.password_hash, m.org_id from users u join memberships m on m.user_id = u.id where u.email = $1 order by m.org_id limit 1", [email]))[0];
  if (!(await verifyPassword(password, u?.password_hash ?? null)) || !u) throw new ApiFailure(401, "bad_login", "Email or password is wrong");
  return { userId: u.id, orgId: u.org_id };
}
export async function openSession(db: Db, userId: string, orgId: string, days: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.query("insert into sessions (token_hash, user_id, org_id, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))", [hashToken(token), userId, orgId, days]);
  return token;
}
export async function actorFromSession(db: Db, token: string): Promise<Actor | null> {
  const r = (await db.query("select u.id, u.name, u.email, u.guest, s.org_id, m.role from sessions s join users u on u.id = s.user_id join memberships m on m.user_id = u.id and m.org_id = s.org_id where s.token_hash = $1 and s.expires_at > now()", [hashToken(token)]))[0];
  return r ? { userId: r.id, orgId: r.org_id, role: r.role, name: r.name, email: r.email, guest: r.guest, via: "session", scopes: ["read", "design", "quote"] } : null;
}
export async function createKey(db: Db, actor: Actor, name: string, scopes: Scope[]): Promise<{ id: string; key: string }> {
  const id = newId("key"), key = `mwk_${randomBytes(32).toString("base64url")}`;
  await db.query("insert into api_keys (id, org_id, user_id, name, key_hash, scopes) values ($1,$2,$3,$4,$5,$6)", [id, actor.orgId, actor.userId, name, hashToken(key), scopes]);
  return { id, key };
}
export async function actorFromKey(db: Db, key: string): Promise<Actor | null> {
  if (!/^mwk_[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const r = (await db.query("update api_keys k set last_used_at = now() from users u, memberships m where k.key_hash = $1 and u.id = k.user_id and m.user_id = u.id and m.org_id = k.org_id returning k.id as key_id, k.org_id, k.scopes, u.id, u.name, u.email, u.guest, m.role", [hashToken(key)]))[0];
  return r ? { userId: r.id, orgId: r.org_id, role: r.role, name: `${r.name} (agent)`, email: r.email, guest: r.guest, via: "key", keyId: r.key_id, scopes: r.scopes } : null;
}
