import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { affectedNodes, canonicalize, CASE_STYLES, criticalPaths, Design, GRAPH, hashOf, inputKey, nodeOf, Operation, sha256Hex, topological } from "../src/index.ts";

const raw = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8"));
const design = Design.parse(raw);

test("SHA-256 matches the platform implementation, including block boundaries", () => { for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) { const s = "é".repeat(n); assert.equal(sha256Hex(s), createHash("sha256").update(s).digest("hex"), String(n)); } });
test("canonical form ignores key order and rejects what JSON cannot carry", () => {
  assert.equal(canonicalize({ b: 1, a: [2, { d: 1, c: null }] }), '{"a":[2,{"c":null,"d":1}],"b":1}');
  assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ b: 2, a: 1 }));
  assert.throws(() => canonicalize({ a: NaN })); assert.throws(() => canonicalize({ a: Infinity }));
});
test("a design survives a round trip with the same hash", () => assert.equal(hashOf(Design.parse(JSON.parse(JSON.stringify(design)))), hashOf(design)));
test("malformed designs are refused", () => {
  const bad = (f: (d: any) => void) => { const d = structuredClone(raw); f(d); assert.equal(Design.safeParse(d).success, false); };
  bad((d) => { delete d.nets; }); bad((d) => { d.board.widthMm = "80"; }); bad((d) => { d.board.widthMm = -1; }); bad((d) => { d.irVersion = "99.0.0"; }); bad((d) => { d.mechanical.wallMm = 0.2; });
  bad((d) => { d.components[0].partId = "ghost"; }); bad((d) => { d.nets[0].pins.push({ ref: "ZZ9", pin: "1" }); });
});
test("free text cannot be smuggled in as an operation", () => { assert.equal(Operation.safeParse({ op: "run_shell", cmd: "x" }).success, false); assert.equal(Operation.safeParse({ op: "set_mechanical", patch: { wallMm: 40 } }).success, false); });
test("the build graph is acyclic and verification never belongs to generation", () => {
  assert.equal(topological().length, GRAPH.length);
  for (const n of GRAPH) if (/^(verify|sim)\./.test(n.kind)) assert.equal(n.owner, "verification");
});
test("input keys change with the design, the files and the tool, and with nothing else", () => {
  const n = nodeOf("verify.drc"), up = { "eda.pcb": ["a", "b"], "eda.schematic": ["c"] }, k = inputKey(n, design, up, "v1");
  assert.equal(inputKey(n, design, { "eda.pcb": ["b", "a"], "eda.schematic": ["c"] }, "v1"), k);
  assert.notEqual(inputKey(n, design, up, "v2"), k); assert.notEqual(inputKey(n, design, { ...up, "eda.pcb": ["a"] }, "v1"), k);
  assert.throws(() => inputKey(n, design, {}, "v1"));
  const d = structuredClone(design); d.mechanical.color.body = "#000000";
  assert.equal(inputKey(nodeOf("cad.enclosure"), d, {}, "v1"), inputKey(nodeOf("cad.enclosure"), design, {}, "v1"));
});
test("critical fields depend on what the part is", () => { const p = Object.values(design.parts); assert.ok(p.every((x) => criticalPaths(x).length > 0)); });
test("electrical evidence follows firmware wiring and addresses, but ignores display text", () => {
  const base = Design.parse(JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/room-display.design.json", import.meta.url), "utf8")));
  const key = (d: Design) => inputKey(nodeOf("verify.electrical"), d, {}, "v1");
  const changes: ((d: Design) => void)[] = [
    (d) => { d.firmware.sensors[0]!.address++; },
    (d) => { d.firmware.sensors[0]!.driver = "bh1750"; },
    (d) => { d.firmware.display!.address++; },
    (d) => { d.firmware.i2c!.hz = 100000; },
    (d) => { delete d.firmware.i2c; },
    (d) => { d.firmware.pins[0]!.gpio++; },
  ];
  for (const change of changes) {
    const d = structuredClone(base);
    change(d);
    assert.notEqual(key(d), key(base));
    assert.ok(affectedNodes(base, d).direct.includes("verify.electrical"));
  }
  const d = structuredClone(base);
  d.firmware.display!.title = "New title";
  assert.equal(key(d), key(base));
});
test("the CAD engine builds exactly the case styles people can pick", () => {
  const table = /^STYLES = \{\n([\s\S]*?)^\}/m.exec(readFileSync(new URL("../../../workers/cad/mw_cad/styles.py", import.meta.url), "utf8"))![1]!;
  assert.deepEqual([...table.matchAll(/^    "(\w+)":/gm)].map((m) => m[1]).sort(), CASE_STYLES.map((s) => s.id).sort());
});

test("direct edits accept bounded control anchors and plain bitmaps only", () => {
  const move = (ref: string, x: number) => Operation.safeParse({ op: "set_panel", panel: { widthMm: 90, heightMm: 50, moves: [{ ref, x, y: 9 }] } }).success;
  assert.ok(move("DS1", 20) && move("ENC1", 20));
  assert.ok(!move("U1", 12) && !move("SW1", -1) && !move("SW1", Infinity));
  const print = (rows: string[]) => Operation.safeParse({ op: "set_decal", decal: { x: 20, y: 10, widthMm: 10, heightMm: 4, rows, ink: "black" } }).success;
  assert.ok(print(["001", "011"]));
  for (const rows of [[""], ["0"], ["111", "1"], ["<script>"], ["1".repeat(161)], Array(49).fill("1")]) assert.ok(!print(rows));
});
test("a design saved before keyboards existed keeps its hash and unchanged build keys", () => {
  // Both values were computed with the code of commit bdc5454, before key matrices were added.
  // The zip now holds the test plan. Electrical checks now allow a keys-only board to leave ground unused
  // and include firmware wiring and I2C configuration in their inputs. Reconstruct the original projection here.
  // Routing changed too (rev 2): narrowed tracks stay inside the board's own rule. Saved boards stay as they are; the next edit routes once more.
  const up = Object.fromEntries(GRAPH.map((n) => [n.kind, ["x"]]));
  assert.equal(hashOf(design), "c35482639a5ad0789bb63248301e063002b31b5606f3ccdf223736300c68b194");
  const oldKeys = GRAPH.map((n) => {
    if (n.kind === "verify.electrical") return inputKey({ ...n, rev: 1, project: undefined, sections: ["components", "nets", "architecture", "parts"] }, design, up, "v");
    return inputKey(["package", "eda.pcb"].includes(n.kind) ? { ...n, rev: 1 } : n, design, up, "v");
  });
  assert.equal(hashOf(oldKeys), "3cafc72acbe14cf4ac2f792a8dbe2770c9823fe55e7bc86d666712dab1048fdf");
});
