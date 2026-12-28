/**
 * Browser test of the real studio against a running stack (`docker compose up`), with real engines.
 * Uses the installed Google Chrome. MW_WEB points at another address; MW_CHROME at another browser.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const WEB = process.env.MW_WEB ?? "http://127.0.0.1:3000";
let browser: Browser, ctx: BrowserContext, page: Page, project = "";
const errors: string[] = [];

before(async () => {
  browser = await chromium.launch({ ...(process.env.MW_CHROME ? { executablePath: process.env.MW_CHROME } : { channel: "chrome" }), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && /Shader Error|VALIDATE_STATUS|FRAMEBUFFER_INCOMPLETE/i.test(msg.text())) errors.push(msg.text());
  });
});
after(async () => { await browser?.close(); });

test("the start page shows a real device that opens up, changes colour and follows the example", { timeout: 60_000 }, async () => {
  await page.goto(WEB);
  const piece = page.locator("figure");
  await piece.locator("[data-ready]").waitFor({ timeout: 45_000 });
  await piece.locator("input[type=range]").fill("1");
  assert.equal(await piece.locator("output").textContent(), "100%");
  await piece.locator("button[aria-label='Graphite and amber']").click();
  await piece.getByText("Reset").click();
  assert.equal(await piece.locator("output").textContent(), "0%");
  await page.locator("section[aria-labelledby=ex] li button").nth(3).click();
  await piece.getByText("Macro pad").waitFor();
  assert.match(await page.inputValue("#brief"), /six keys/);
});

test("input language previews, cancels and persists without changing the brief", { timeout: 45_000 }, async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 720 }, isMobile: true, hasTouch: true, colorScheme: "dark", reducedMotion: "reduce" });
  try {
    await p.goto(WEB);
    const picker = p.getByRole("combobox", { name: /Input language/ });
    const brief = p.locator("#brief[style*=height]");
    await brief.fill("A small desk lamp");
    await picker.tap();
    const list = p.getByRole("listbox");
    await list.waitFor();
    assert.equal(await list.getByRole("option").count(), 23);
    await list.getByRole("option", { name: /Tamil/ }).tap();
    assert.equal(await brief.getAttribute("lang"), "ta-IN");
    assert.equal(await brief.inputValue(), "A small desk lamp");
    await picker.press("Enter");
    await picker.press("End");
    await picker.press("Escape");
    assert.equal(await brief.getAttribute("lang"), "ta-IN");
    await picker.press("u");
    await picker.press("Enter");
    assert.equal(await brief.getAttribute("dir"), "rtl");
    await p.reload();
    await p.getByRole("combobox", { name: /Urdu/ }).waitFor();
    await picker.tap();
    const rect = await list.boundingBox();
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 375 && rect.y + rect.height <= 720);
    assert.match(await list.getByRole("option", { selected: true }).innerText(), /Urdu/);
    await p.touchscreen.tap(6, 410);
    assert.equal(await picker.getAttribute("aria-expanded"), "false");
  } finally { await p.close(); }
});

test("words typed before the page has finished loading still count", { timeout: 60_000 }, async () => {
  const p = await browser.newPage();
  await p.route("**/_next/static/**/*.js*", async (r) => { await new Promise((done) => setTimeout(done, 3000)); await r.continue(); });
  try {
    await p.goto(WEB, { waitUntil: "commit" });
    await p.fill("#brief", "A macro pad with six keys");
    assert.ok(await p.locator("button:has-text('Design it')").isDisabled(), "typed before the scripts ran");
    await p.locator("button:has-text('Design it'):enabled").waitFor({ timeout: 30_000 });
    assert.equal(await p.inputValue("#brief"), "A macro pad with six keys");
  } finally { await p.close(); }
});

test("a sentence becomes a checked design", { timeout: 240_000 }, async () => {
  await page.goto(WEB);
  await page.fill("#brief", "A USB desk controller with 4 buttons, one knob and a small display");
  await page.click("button:has-text('Design it')");
  const build = page.locator("button:has-text('Build this')");
  await build.first().waitFor({ timeout: 60_000 });
  // Every option can be chosen without scrolling, and what was understood is one click away.
  for (const b of await build.all()) { const r = await b.boundingBox(); assert.ok(r && r.y + r.height <= 900); }
  await page.locator("summary", { hasText: "How we read your request" }).click();
  await page.getByRole("table", { name: "Specification" }).waitFor();
  const [bootFrame] = await Promise.all([
    page.waitForResponse((r) => r.request().resourceType() === "image" && !!r.headers()["content-disposition"]?.includes("oled-start.png"), { timeout: 195_000 }),
    build.first().click(),
    page.locator("header >> text=design checked").waitFor({ timeout: 180_000 }),
  ]);
  assert.equal(bootFrame.status(), 200);
  if (process.env.MW_SHOTS) {
    await page.locator('main [role="img"][aria-label^="3D view"]:not([data-sketch]) canvas').waitFor();
    await page.getByRole("radiogroup", { name: "Case style" }).locator("img").evaluateAll((images) => Promise.all(images.map((i) => (i as HTMLImageElement).decode())));
    await page.screenshot({ path: `${process.env.MW_SHOTS}/checked-product.png` });
  }
  project = page.url().split("?")[0]!;
  assert.match(project, /\/p\//);
});

test("every view opens in both modes", { timeout: 120_000 }, async () => {
  for (const mode of ["Creator", "Engineer"]) {
    await page.goto(project);
    await page.locator("nav[aria-label='Views of this project']").getByText(mode, { exact: true }).click();
    const tabs = page.locator("nav[aria-label='Views of this project'] li button");
    assert.equal(await tabs.count(), mode === "Engineer" ? 9 : 4);
    if (mode === "Creator") assert.deepEqual(await tabs.allTextContents(), ["Product", "Try it", "Cost", "Download"]);
    for (const name of await tabs.allTextContents()) {
      await tabs.getByText(name, { exact: true }).click();
      await page.locator(`main section[aria-label="${name}"]`).waitFor();
      await page.waitForTimeout(400);
      assert.equal(await page.locator("text=/something went wrong/i").count(), 0, `${mode} ${name}`);
    }
  }
});

test("a page recovers by itself when the server does not answer for a moment", { timeout: 60_000 }, async () => {
  const api = `**/api/v1/projects/${project.split("/p/")[1]}`;
  let refused = 0;
  await page.route(api, (r) => (refused++ < 2 ? r.fulfill({ status: 503, json: { error: { code: "api_unreachable", message: "The MatterWright server is not answering." } } }) : r.continue()));
  try {
    await page.goto(project);
    await page.getByRole("heading", { name: "The project could not be opened" }).waitFor({ timeout: 10_000 });
    await page.locator("nav[aria-label='Views of this project']").waitFor({ timeout: 30_000 });
    assert.ok(refused > 2);
  } finally { await page.unroute(api); }
});

test("a beginner reaches the hidden views by link and by button", { timeout: 60_000 }, async () => {
  const views = page.locator("nav[aria-label='Views of this project']");
  await page.goto(project);
  await views.getByText("Creator", { exact: true }).click();
  for (const [view, name] of [["keys", "Keys"], ["electronics", "Electronics"], ["checks", "Checks"], ["history", "History"], ["data", "Data"]] as const) {
    await page.goto(`${project}?view=${view}`);
    await page.locator(`main section[aria-label="${name}"]`).waitFor();
    assert.equal(await views.locator("[aria-current=page]").textContent(), name);
  }
  await page.goto(project);
  const ready = page.locator("section[aria-label='Design ready']");
  await ready.getByRole("button", { name: "See the checks" }).click();
  await page.locator("main section[aria-label='Checks']").waitFor();
  await views.getByText("Product", { exact: true }).click();
  await page.getByRole("button", { name: "Choose what the buttons do" }).click();
  await page.locator("main section[aria-label='Keys']").waitFor();
  await views.getByText("Product", { exact: true }).click();
  await ready.getByRole("button", { name: "Download", exact: true }).click();
  const all = page.getByRole("link", { name: "Download everything" });
  await all.waitFor();
  assert.match(await all.getAttribute("download") ?? "", /\.zip$/);
});

test("several looks are chosen together and shown before one build", { timeout: 60_000 }, async () => {
  await page.goto(project);
  const styles = page.getByRole("radiogroup", { name: "Case style" }).getByRole("radio");
  const ribbed = styles.filter({ hasText: "Ribbed" });
  await ribbed.waitFor();
  assert.equal(await styles.count(), 5);
  await styles.filter({ hasText: "Two-tone tray" }).click();
  await ribbed.click();
  assert.equal(await ribbed.getAttribute("aria-checked"), "true");
  await page.getByRole("radio", { name: "Sage and sand" }).click();
  await page.getByRole("button", { name: "See the effect of 2 changes" }).click();
  const proposal = page.locator("section[aria-label='Proposed change']");
  await proposal.waitFor({ timeout: 30_000 });
  assert.match(await proposal.innerText(), /Ribbed/);
  assert.match(await page.locator("header").first().innerText(), /Version 1/);
  await proposal.getByRole("button", { name: "Discard" }).click();
  await page.locator("section[aria-label='Design ready']").waitFor();
});

test("a change is previewed before anything happens, then applied", { timeout: 240_000 }, async () => {
  await page.goto(project);
  const change = page.getByLabel("Ask for a change");
  await change.fill("Keep this draft");
  await page.getByRole("button", { name: "Studio menu" }).click();
  await page.getByLabel("Two columns").click();
  await page.getByRole("tab", { name: "Talk", exact: true }).waitFor();
  await page.getByLabel("Three columns").click();
  await page.keyboard.press("Escape");
  assert.equal(await change.inputValue(), "Keep this draft");
  const language = page.getByRole("combobox", { name: /Input language/ });
  await language.click();
  await page.getByRole("option", { name: /Hindi/ }).click();
  assert.equal(await page.getByLabel("Ask for a change").getAttribute("lang"), "hi-IN");
  await language.press("Home");
  await language.press("Enter");
  await page.fill("textarea[aria-label='Ask for a change']", "make it 6 buttons");
  await page.click("button[aria-label='Send']");
  const proposal = page.locator("section[aria-label='Proposed change']");
  await proposal.waitFor({ timeout: 60_000 });
  assert.match(await page.locator("header").first().innerText(), /Version 1/);
  await proposal.locator(".btn-main").first().click();
  await page.locator("header >> text=/Version 2.*design checked/i").waitFor({ timeout: 180_000 });
});

test("visitors design without sign-in and cannot grant prototype approval", { timeout: 60_000 }, async () => {
  await page.goto(`${WEB}/login`);
  assert.equal(new URL(page.url()).pathname, "/");
  for (const path of ["/", "/library", "/parts", "/settings"]) {
    await page.goto(WEB + path); await page.locator("main").waitFor(); await page.waitForTimeout(800);
    if (process.env.MW_SHOTS) await page.screenshot({ path: `${process.env.MW_SHOTS}/open${path.replace("/", "-")}.png` });
    assert.equal(await page.locator("text=/(sign|log) ?(in|up)\\b(?!\\.)/i").count(), 0, path);
  }
  await page.goto(`${project}?view=checks`);
  await page.getByText(/A qualified reviewer must approve/).waitFor();
  assert.equal(await page.getByText("Review and approve", { exact: true }).count(), 0);
  await page.goto(`${project}?view=make`);
  await page.getByText("Have it made", { exact: true }).click();
  await page.getByRole("button", { name: "Estimate", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Ask for a price" }).isDisabled(), true);
});

test("the work is private to its workspace", async () => {
  const other = await browser.newContext(), p = await other.newPage();
  await p.goto(project);
  await p.locator("text=/do not have access|not here/i").first().waitFor({ timeout: 15_000 });
  await other.close();
});

test("a prohibited request is refused with a reason", { timeout: 60_000 }, async () => {
  await page.goto(WEB);
  await page.fill("#brief", "A pocket stun gun with a safety switch");
  await page.click("button:has-text('Design it')");
  await page.waitForURL(/\/p\//);
  await page.locator("main").getByText(/cannot|can't|not something|does not/i).first().waitFor({ timeout: 45_000 });
  assert.equal(await page.locator("button:has-text('Build this')").count(), 0);
});

test("pages fit a phone screen", { timeout: 90_000 }, async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() }), p = await phone.newPage(), wide: string[] = [];
  for (const path of ["/", "/library", "/parts", "/about", "/settings", ...["product", "try", "keys", "electronics", "checks", "cost", "history", "make"].map((v) => `${new URL(project).pathname}?view=${v}`)]) {
    await p.goto(WEB + path);
    await p.waitForTimeout(1200);
    if (process.env.MW_SHOTS) await p.screenshot({ path: `${process.env.MW_SHOTS}/phone${path.replace(/\W+/g, "-")}.png` });
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) wide.push(`${path} is ${over} px too wide`);
  }
  assert.deepEqual(wide, []);
  await phone.close();
});

test("no script errors on the way", () => assert.deepEqual(errors, []));

test("the studio menu switches theme, layout and input language in place", { timeout: 45_000 }, async () => {
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 }, colorScheme: "light" });
  try {
    await p.goto(WEB);
    await p.locator("#brief[style*=height]").waitFor();
    const header = p.locator("header");
    const menu = header.getByRole("button", { name: "Studio menu" });
    await menu.click();
    await header.getByLabel("Dark theme").click();
    assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
    await header.getByLabel("Two columns").click();
    assert.equal(await p.locator("section[aria-labelledby=ex] ul").getAttribute("data-columns"), "2");
    await header.getByRole("combobox").click();
    await header.getByRole("option", { name: /Tamil/ }).click();
    await header.locator("[data-scenery=true]").waitFor();
    assert.equal(await p.locator("#brief").getAttribute("lang"), "ta-IN");
    await p.keyboard.press("Escape");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    await p.setViewportSize({ width: 320, height: 680 });
    await p.locator("figure [data-ready]").waitFor();
    await menu.click();
    await header.getByRole("combobox").click();
    await header.getByRole("listbox").waitFor();
    await header.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    for (const el of [header.getByRole("listbox"), header.getByRole("combobox"), p.getByRole("group", { name: "Case colours" })]) {
      const rect = await el.boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 321);
    }
  } finally { await p.close(); }
});
