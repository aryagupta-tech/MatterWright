import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const WEB = process.env.MW_WEB ?? "http://127.0.0.1:3000";
const open = async () => {
  const browser = await chromium.launch({ ...(process.env.MW_CHROME ? { executablePath: process.env.MW_CHROME } : { channel: "chrome" }), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.MW_SHOTS ? 2 : 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name: string) => { if (process.env.MW_SHOTS) await page.screenshot({ path: `${process.env.MW_SHOTS}/${name}.png` }); };
  const ask = async (text: string) => { await page.goto(WEB); await page.fill("#brief", text); await page.getByRole("button", { name: "Design it", exact: true }).click(); };
  return { browser, page, errors, shot, ask };
};

test("one sentence becomes a checked keyboard that types and changes layer", { timeout: 480_000 }, async () => {
  const { browser, page, errors, shot, ask } = await open();
  try {
    await ask("A compact 44 key keyboard with a knob");
    const build = page.getByRole("button", { name: /^Build this/ });
    await build.first().waitFor({ timeout: 90_000 });
    await shot("keyboard-options");
    await build.first().click();
    await page.locator("header >> text=design checked").waitFor({ timeout: 360_000 });
    await page.locator('main [role="img"][aria-label^="3D view"]:not([data-sketch]) canvas').waitFor();
    await page.waitForTimeout(1500);
    await shot("keyboard-product");
    await page.locator("nav[aria-label='Views of this project'] li button").getByText("Try it", { exact: true }).click();
    const keys = page.locator("section[aria-label='Keys'] button");
    await keys.first().waitFor({ timeout: 60_000 });
    assert.equal(await keys.count(), 44);
    const sent = page.locator("aside[aria-label='Device in the emulator'] ol li strong");
    // The first press can fall before the emulated USB connection is ready.
    for (let i = 0; i < 40 && !(await sent.count()); i++) { await page.locator("section[aria-label='Keys'] button", { hasText: /^H$/ }).click({ delay: 80 }); await page.waitForTimeout(500); }
    assert.match(await sent.first().innerText(), /\bH\b/i);
    const before = await keys.allTextContents();
    const layerKey = page.locator("section[aria-label='Keys'] button[data-latch]").filter({ hasText: /^(Num|Fn)$/ }).first();
    await layerKey.click();
    await page.waitForFunction((was) => [...document.querySelectorAll("section[aria-label='Keys'] button")].some((b, i) => b.textContent !== was[i]), before, { timeout: 10_000 });
    await shot("keyboard-try");
    await layerKey.click();
    await page.setViewportSize({ width: 375, height: 760 });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375, "the emulator fits a phone");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("a board can be named, and a buzzer is offered as a design", { timeout: 180_000 }, async () => {
  const { browser, page, errors, ask } = await open();
  try {
    await ask("4 buttons and a knob on an Adafruit KB2040");
    await page.getByRole("button", { name: /^Build this/ }).first().waitFor({ timeout: 90_000 });
    assert.match(await page.locator("main").innerText(), /KB2040/);
    await ask("3 buttons and a buzzer");
    await page.getByRole("button", { name: /^Build this/ }).first().waitFor({ timeout: 90_000 });
    assert.equal(await page.locator("legend", { hasText: /can't be built yet/i }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
