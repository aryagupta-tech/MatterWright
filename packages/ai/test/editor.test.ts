import assert from "node:assert/strict";
import test from "node:test";
import { parseChange } from "../src/index.ts";

test("a change line is read exactly or refused", () => {
  assert.deepEqual(parseChange("set_button_count | | 6"), { op: "set_button_count", target: null, event: null, number: 6, text: "6" });
  assert.deepEqual(parseChange("set_action | ENC1 cw | volume_up"), { op: "set_action", target: "ENC1", event: "cw", number: null, text: "volume_up" });
  assert.equal(parseChange("set_action | SW1 | CTRL+|")?.text, "CTRL+|");
  for (const bad of ["", "delete_everything | | yes", "set_wall 3", "set_wall | |", "approve | | yes"]) assert.equal(parseChange(bad), null, bad);
});
