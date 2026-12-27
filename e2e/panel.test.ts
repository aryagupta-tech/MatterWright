import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { unzipSync } from "fflate";
import type { Design } from "@matterwright/ir";

// Run serially with the studio suite to keep engine jobs within a small host's budget.
test("drag a case and control, print a label, then verify the rebuilt package", { timeout: 440_000 }, async () => {
  const browser = await chromium.launch({ ...(process.env.MW_CHROME ? { executablePath: process.env.MW_CHROME } : { channel: "chrome" }), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const shot = async (name: string) => { if (process.env.MW_SHOTS) await page.screenshot({ path: `${process.env.MW_SHOTS}/${name}.png` }); };
  try {
    await page.goto(process.env.MW_WEB ?? "http://127.0.0.1:3000");
    await page.fill("#brief", "A USB desk controller with 4 buttons, one knob and a small display");
    await button("Design it").click();
    await page.getByRole("button", { name: /^Build this/ }).first().click({ timeout: 60_000 });
    await page.locator("header >> text=design checked").waitFor({ timeout: 180_000 });
    await button("Edit shape").click();
    const width = button("Resize width");
    await width.waitFor();
    const rect = (await width.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 26, rect.y + rect.height / 2, { steps: 3 });
    await page.mouse.up();
    await button("Move SW1").press("ArrowDown");
    await button("Round corners").press("ArrowRight");
    await button("Text or logo").click();
    const chooser = page.waitForEvent("filechooser");
    await button("PNG").click();
    await (await chooser).setFiles("apps/web/public/devices/desk-controller.screen.png");
    await button("Move lid print").waitFor();
    await button("Invert").click();
    await button("Remove").click();
    await button("Text or logo").click();
    await page.getByLabel("Lid text").fill("Studio");
    await button("Add").click();
    await button("Move lid print").waitFor();
    await shot("direct-edit");
    await page.setViewportSize({ width: 375, height: 760 });
    // Wait for both ResizeObservers and the next WebGL frame after rotation.
    await page.waitForFunction(() => {
      const c = document.querySelector("main section[aria-label=Product] canvas");
      return c instanceof HTMLCanvasElement && c.width === c.clientWidth && c.width < 375 && c.width > 200;
    });
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await shot("direct-phone");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    await page.setViewportSize({ width: 1440, height: 900 });
    await button("Done").click();
    await page.getByRole("button", { name: /See the effect of/ }).click();
    const proposal = page.locator("section[aria-label='Proposed change']");
    await proposal.waitFor();
    const details = await proposal.innerText();
    assert.match(details, /SW1 position/i);
    assert.match(details, /Lid print/i);
    assert.match(details, /Circuit board/i);
    assert.match(details, /Corner radius/i);
    assert.match(await page.locator("header").first().innerText(), /Version 1/);
    await button("Apply and build").click();
    await page.locator("header >> text=/Version 2.*design checked/i").waitFor({ timeout: 180_000 });
    await page.locator('main [role="img"][aria-label^="3D view"]:not([data-sketch]) canvas').waitFor();
    await page.getByRole("radiogroup", { name: "Case style" }).locator("img").evaluateAll((images) => Promise.all(images.map((image) => (image as HTMLImageElement).decode())));
    await shot("direct-built");
    await page.getByRole("button", { name: "Download", exact: true }).last().click();
    const link = await page.getByRole("link", { name: "Download everything" }).getAttribute("href");
    const archive = await page.request.get(new URL(link!, page.url()).href);
    assert.ok(archive.ok());
    const files = unzipSync(await archive.body());
    const read = (name: string) => new TextDecoder().decode(files[name]);
    const design: Design = JSON.parse(read("design/hardware-ir.json"));
    const panel = design.board.panel!;
    assert.equal(panel.widthMm, design.board.widthMm);
    assert.equal(panel.moves[0]!.ref, "SW1");
    assert.equal(panel.moves[0]!.y, design.board.placements.find((p) => p.ref === "SW1")!.y);
    assert.ok(design.mechanical.decal);
    assert.match(read("enclosure/lid-print.svg"), /<path fill="black"/);
    const manifest: { files: { path: string; sha256: string }[] } = JSON.parse(read("manifest.json"));
    const print = manifest.files.find((f) => f.path === "enclosure/lid-print.svg");
    assert.equal(print?.sha256, createHash("sha256").update(files["enclosure/lid-print.svg"]!).digest("hex"));
    // KiCad exports placement relative to the lower-left drill origin, Y up.
    const csv = manifest.files.find((f) => f.path.endsWith("/placement.csv"));
    assert.ok(csv);
    const row = read(csv.path).split(/\r?\n/).find((line) => line.startsWith("SW1,"));
    assert.ok(row);
    const [x, y] = row.split(",").slice(-4, -2).map(Number);
    assert.equal(x, panel.moves[0]!.x);
    assert.ok(Math.abs(y! - (panel.heightMm - panel.moves[0]!.y)) < 0.001);
    assert.deepEqual(errors, []);
  } catch (err) {
    await shot("direct-failure");
    throw err;
  } finally { await browser.close(); }
});
