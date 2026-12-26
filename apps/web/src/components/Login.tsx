"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { mutate } from "swr";
import { call } from "../lib/api";
import { useAction, useMe } from "../lib/hooks";
import { Shell } from "./Shell";
import { Notice, Segmented, Spinner, Trouble } from "./ui";

/** Only paths on this site, so a crafted link cannot send someone elsewhere after signing in. */
const safeNext = (n: string | null) => (n && /^\/(?![/\\])/.test(n) ? n : "/");

export function Login() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const { data: me } = useMe();
  const [how, setHow] = useState<"in" | "up">("up");
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const enter = useAction(async (as: "guest" | "account") => {
    const email = f.email.trim();
    const user = await call((a) => as === "guest" ? a.guest() : how === "up" ? a.signup({ email, password: f.password, name: f.name.trim() }) : a.login({ email, password: f.password }));
    await mutate(() => true, undefined, { revalidate: false });
    await mutate("me", user, { revalidate: false });
    router.push(next);
  });
  return (
    <Shell>
      <div className="page" style={{ maxWidth: 480 }}>
        <form className="stack" style={{ gap: 18 }} onSubmit={(e) => { e.preventDefault(); void enter.run("account"); }}>
          <h1>{how === "up" ? "Create an account" : "Sign in"}</h1>
          <Segmented label="Account" value={how} onChange={setHow} options={[{ value: "up", label: "New account" }, { value: "in", label: "I have an account" }]} />
          {me?.user.guest && <Notice><p>{how === "up" ? "Your guest projects come with you into the new account." : "Your guest projects stay with the guest session. To keep them, make a new account instead."}</p></Notice>}
          {how === "up" && <label className="field"><span>Your name</span><input className="input" required maxLength={80} autoComplete="name" value={f.name} onChange={set("name")} /></label>}
          <label className="field"><span>Email</span><input className="input" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></label>
          <label className="field"><span>Password</span><input className="input" type="password" required minLength={how === "up" ? 10 : undefined} autoComplete={how === "up" ? "new-password" : "current-password"} value={f.password} onChange={set("password")} />{how === "up" && <span className="hint">At least 10 characters.</span>}</label>
          <Trouble error={enter.error} />
          <button type="submit" className="btn btn-main" disabled={enter.busy}>{enter.busy ? <><Spinner /> One moment</> : how === "up" ? "Create account" : "Sign in"}</button>
          {!me && <><hr className="rule" /><button type="button" className="btn" disabled={enter.busy} onClick={() => void enter.run("guest")}>Continue as guest</button><p className="muted small">Guests can design and build. Approving and ordering need an account.</p></>}
        </form>
      </div>
    </Shell>
  );
}
