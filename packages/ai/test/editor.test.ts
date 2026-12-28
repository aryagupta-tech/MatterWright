import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadCatalog } from "@matterwright/catalog";
import type { Design } from "@matterwright/ir";
import { interpretEdit, parseChange, SarvamGateway } from "../src/index.ts";

test("a change line is read exactly or refused", () => {
  assert.deepEqual(parseChange("set_button_count | | 6"), { op: "set_button_count", target: null, event: null, number: 6, text: "6" });
  assert.deepEqual(parseChange("set_action | ENC1 cw | volume_up"), { op: "set_action", target: "ENC1", event: "cw", number: null, text: "volume_up" });
  assert.equal(parseChange("set_action | SW1 | CTRL+|")?.text, "CTRL+|");
  for (const bad of ["", "delete_everything | | yes", "set_wall 3", "set_wall | |", "approve | | yes"]) assert.equal(parseChange(bad), null, bad);
});

const pad = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/number-pad.design.json", import.meta.url), "utf8")) as Design;
const desk = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8")) as Design;
/** A model that answers with fixed change lines (synthetic), so only the reading of them is tested. */
const saying = (changes: string[], sent: string[] = []) => new SarvamGateway({ apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 }, fetch: (async (_u: string, init: RequestInit) => {
  sent.push((JSON.parse(init.body as string) as { messages: { content: string }[] }).messages[1]!.content);
  return Response.json({ choices: [{ message: { content: JSON.stringify({ intent: "change", changes, answer: "" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
}) as unknown as typeof fetch });
const edit = (d: Design, changes: string[], own?: string, sent?: string[]) => interpretEdit("x", d, [...loadCatalog().values()], { failed: [], level: "DRAFT" }, saying(changes, sent), { orgId: "o", projectId: "p" }, own);

test("steps the live model really proposed for Hindi changes are understood", async () => {
  const del = await edit(pad, ["set_action | SW12 | KP_DELETE"]);
  assert.deepEqual(del.operations.map((o) => o.op === "set_binding" && o.action), [{ type: "key", mods: [], key: "DELETE" }]);
  // A screen on a device that has none, in the wrong column or as a swap: the engine then says why it cannot be.
  for (const line of ["set_display | oled-dfrobot-dfr0650 |", "swap_part | oled-adafruit-326 | oled-dfrobot-dfr0650"])
    assert.deepEqual((await edit(pad, [line])).operations, [{ op: "set_display", partId: "oled-dfrobot-dfr0650" }], line);
  assert.deepEqual((await edit(desk, ["set_action | SW2 | paste"])).operations.map((o) => o.op === "set_binding" && o.action), [{ type: "key", mods: ["ctrl"], key: "V" }]);
});

test("several colours in one message add up", async () => {
  const last = (await edit(desk, ["set_color | body | #1c1c1e", "set_color | base | #1c1c1e", "set_color | accent | #e0ad3a"])).operations.at(-1);
  assert.deepEqual(last, { op: "set_mechanical", patch: { color: { body: "#1c1c1e", base: "#1c1c1e", accent: "#e0ad3a" } } });
});

test("the model sees the person's own words, and a failed step is explained without tool names", async () => {
  const sent: string[] = [];
  const r = await edit(desk, ["set_action | SW1 | sing a song"], "पहला बटन गाना गाए", sent);
  assert.match(sent[0]!, /पहला बटन गाना गाए/);
  assert.equal(r.operations.length, 0);
  assert.doesNotMatch(r.problems[0]!, /_|step|set action/);
});
