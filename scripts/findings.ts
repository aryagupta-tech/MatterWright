/** Prints the failed checks of a revision in detail. Reads the database of the local stack. node scripts/findings.ts rev_... */
import { execFileSync } from "node:child_process";
const id = process.argv[2] ?? "";
if (!/^rev_[0-9a-z]+$/.test(id)) throw new Error("give a revision id");
const out = execFileSync("docker", ["compose", "exec", "-T", "db", "psql", "-U", "matterwright", "-At", "-c", `select record from evidence where revision_id = '${id}' and record->>'result' = 'FAIL'`], { encoding: "utf8" });
for (const line of out.trim().split("\n").filter(Boolean)) {
  const e = JSON.parse(line);
  console.log(`${e.checkId}: ${e.explanation}`);
  for (const m of e.measurements) console.log("   measured", JSON.stringify(m));
  for (const f of e.findings.slice(0, 12)) console.log("   finding", JSON.stringify(f).slice(0, 400));
}
