"use client";
import Link from "next/link";
import { Logo } from "../components/Shell";
import { Empty } from "../components/ui";
export default function PageError({ reset }: { error: Error; reset: () => void }) {
  return <main className="page"><Logo /><div style={{ height: 32 }} /><Empty title="This screen stopped working" action={<div className="row"><button type="button" className="btn btn-main" onClick={reset}>Try again</button><Link className="btn" href="/library">Go to your projects</Link></div>}>Your design is safe on the server. Only this screen had a problem.</Empty></main>;
}
