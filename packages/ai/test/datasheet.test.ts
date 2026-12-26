import assert from "node:assert/strict";
import test from "node:test";
import { groundFacts, numberLines, pageText, parsePointer } from "../src/index.ts";

const lines = numberLines([{ page: 1, text: "Example part, not a real product" }, { page: 2, text: pageText("<table><tr><td>Forward Voltage</td><td>1.8</td><td>2.0</td><td>V</td></tr><tr><td>DC Forward Current</td><td>25</td><td>mA</td></tr><tr><td>Peak Forward Current</td><td>100</td><td>mA</td></tr></table>") }]);
const read = (...t: string[]) => groundFacts(t.flatMap((x) => parsePointer(x) ?? []), lines, null);

test("a value counts only when its digits are printed on the line it points to", () => {
  const ok = read("forwardVoltageV | 2 | 2.0 | V", "currentMaxMa | 3 | 25 | mA");
  assert.deepEqual(ok.facts.map((f) => [f.field, f.value, f.page, f.review]), [["forwardVoltageV", 2, 2, "pending"], ["currentMaxMa", 25, 2, "pending"]]);
  assert.equal(ok.facts[1]!.quote, "DC Forward Current | 25 | mA");
});
test("invented lines, digits, units, peaks and fields are thrown away", () => {
  for (const [bad, why] of [["forwardVoltageV | 9 | 2.0 | V", /no such line/], ["forwardVoltageV | 2 | 3.3 | V", /not printed/], ["forwardVoltageV | 2 | 2 | V", /not printed/], ["currentMaxMa | 3 | 25 | V", /not a unit/], ["currentMaxMa | 4 | 100 | mA", /peak/]] as const) {
    const r = read(bad);
    assert.equal(r.facts.length, 0, bad);
    assert.match(r.dropped[0]!.reason, why);
  }
  assert.equal(parsePointer("status | 2 | VERIFIED | V"), null);
});
