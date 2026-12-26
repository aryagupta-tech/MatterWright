"use client";
import { useMemo, useState, type ReactNode } from "react";
import { bytes, duration } from "../../lib/format";
import { Icon } from "../icons";
import { Segmented } from "../ui";
import { useWorkspace } from "./context";
import s from "./DataView.module.css";

type Tab = "ir" | "nets" | "pins" | "rules" | "keys" | "files";

/** Engineer mode: the raw record behind every other screen. */
export function DataView() {
  const { design: d, revision: r } = useWorkspace();
  const [tab, setTab] = useState<Tab>("ir");
  const [section, setSection] = useState<string>("product");
  const json = useMemo(() => JSON.stringify((d as unknown as Record<string, unknown>)[section], null, 2), [d, section]);
  const save = () => { const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = `${d.product.name.toLowerCase().replace(/\W+/g, "-")}-v${r.number}.design.json`; a.click(); URL.revokeObjectURL(url); };
  const body: Record<Tab, ReactNode> = {
    ir: <div className={s.ir}><ul>{Object.keys(d).map((k) => <li key={k}><button type="button" aria-current={k === section || undefined} onClick={() => setSection(k)}>{k}</button></li>)}</ul><pre tabIndex={0} aria-label={`${section} as JSON`}>{json}</pre></div>,
    nets: <Table head={["Net", "Class", "Pins"]} rows={d.nets.map((n) => [n.name, n.class, n.pins.map((p) => `${p.ref}.${p.pin}`).join("  ")])} />,
    pins: <Table head={["GPIO", "Role", "Net", "Module pin"]} rows={[...d.firmware.pins].sort((a, b) => a.gpio - b.gpio).map((p) => { const u = d.components.find((c) => d.parts[c.partId]?.category === "mcu-module"); const pin = u && d.parts[u.partId]!.pins.find((x) => x.gpio === p.gpio); return [String(p.gpio), p.role, p.net, pin ? `${u.ref}.${pin.number} (${pin.name})` : ""]; })} />,
    rules: <><p className={s.note}><strong>{d.board.ruleProfile.name}</strong>. {d.board.ruleProfile.source}{d.board.ruleProfile.verifiedAt ? `, checked ${d.board.ruleProfile.verifiedAt}` : ""}.</p><Table head={["Rule", "Value"]} rows={[...Object.entries(d.board.ruleProfile).filter(([, v]) => typeof v === "number").map(([k, v]) => [k, `${v} mm`]), ...Object.entries(d.board.ruleProfile.design).map(([k, v]) => [`design.${k}`, `${v} mm`])]} /></>,
    keys: <><p className={s.note}>Design hash <code>{r.hash}</code>. A step is reused only when its input key is the same.</p><Table head={["Step", "Input key", "Tools", "Time"]} rows={r.nodes.map((n) => [n.kind, n.inputKey ?? "not planned yet", n.tools.map((t) => `${t.name} ${t.version}`).join(", "), n.reused ? "reused" : duration(n.durationMs)])} /></>,
    files: r.artifacts.length ? <table className={s.table}><thead><tr><th>File</th><th>Made by</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>{r.artifacts.map((a) => <tr key={a.id}><td><a href={a.url} download={a.name}>{a.name}</a></td><td>{a.node}</td><td>{bytes(a.size)}</td><td className="mono">{a.sha256}</td></tr>)}</tbody></table> : <p className="muted">No files yet.</p>,
  };
  return (
    <div className={s.data}>
      <div className="row between wrap"><Segmented label="Record" value={tab} onChange={setTab} options={[{ value: "ir", label: "Design record" }, { value: "nets", label: "Nets" }, { value: "pins", label: "Pin map" }, { value: "rules", label: "Rule profile" }, { value: "keys", label: "Hashes" }, { value: "files", label: "Files" }]} /><button type="button" className="btn btn-sm" onClick={save}><Icon name="download" /> Design JSON</button></div>
      {body[tab]}
    </div>
  );
}
const Table = ({ head, rows }: { head: string[]; rows: string[][] }) => <div className="scroll-x"><table className={s.table}><thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j === 0 || c.length > 40 ? "mono" : "dim"}>{c}</td>)}</tr>)}</tbody></table></div>;
