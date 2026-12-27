import assert from "node:assert/strict";
import test from "node:test";
import { CASE_STYLES, Mechanical, Operation } from "@matterwright/ir";
import { STYLE_GUIDE, extractOffline, styleFromWords } from "../src/index.ts";

test("every case shape is a valid stored value, an accepted edit, and explained to the model", () => {
  for (const s of CASE_STYLES) {
    assert.equal(Mechanical.shape.style.parse(s.id), s.id);
    assert.ok(Operation.safeParse({ op: "set_mechanical", patch: { style: s.id } }).success);
    assert.ok(STYLE_GUIDE.includes(`${s.id}: ${s.about}`));
  }
  assert.ok(!Mechanical.shape.style.safeParse("round").success);
});

test("everyday words lead to a case shape, and unrelated words do not", () => {
  const says = { "make it rugged": "ribbed", "a two-tone box": "tray", "a framed top": "frame", "tilted towards me": "wedge", "sharp edges": "crisp", "a rounded black box": "soft" };
  for (const [text, id] of Object.entries(says)) assert.equal(styleFromWords(text), id, text);
  for (const text of ["four buttons and a knob", "show the outdoor temperature", "within this time frame", "through the wall"]) assert.equal(styleFromWords(text), null, text);
  assert.equal(extractOffline("A rugged macro pad with six keys").look.style, "ribbed");
});
