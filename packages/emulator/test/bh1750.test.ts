import assert from "node:assert/strict";
import { test } from "node:test";
import { Bh1750 } from "../src/bh1750.ts";

function sensor() {
  let now = 0;
  const s = new Bh1750(0x23, () => now);
  const send = (b: number) => { assert.ok(s.begin()); return s.write(b); };
  const read = () => { s.begin(); return (s.read() << 8) | s.read(); };
  return { s, send, read, wait: (ms: number) => { now += ms; } };
}

test("one lux is 1.2 counts, and the result is there after the longest measuring time", () => {
  const { s, send, read, wait } = sensor();
  s.setLight(100);
  assert.ok(send(0x20));
  wait(179); assert.equal(read(), 0, "too early");
  wait(1); assert.equal(read(), 120);
});
test("a single measurement does not follow the light, a continuous one does", () => {
  const { s, send, read, wait } = sensor();
  s.setLight(100); send(0x20); wait(180); read();
  s.setLight(500); wait(1000); assert.equal(read(), 120);
  send(0x10); wait(180); assert.equal(read(), 600);
  s.setLight(10); wait(180); assert.equal(read(), 12);
});
test("very bright light stops at the largest count, and exact counts can be set", () => {
  const { s, send, read, wait } = sensor();
  s.setLight(1e6); send(0x20); wait(180); assert.equal(read(), 65535);
  s.setCounts(4660); send(0x20); wait(180); assert.equal(read(), 4660);
});
test("an unknown instruction is refused, and an unplugged sensor does not answer", () => {
  const { s, send } = sensor();
  assert.equal(send(0x55), false);
  s.connected = false;
  assert.equal(s.begin(), false);
});
