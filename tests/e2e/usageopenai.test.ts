// E2E of the OpenAI meter and the OpenAI/Radius marks [lc68-T7]: the top-bar ring, the Usage & budget card, the regression (a frame without the OpenAI keys) and the phone.
// The readings are faked in the browser: the server's `usage` frames are rewritten on their way to the page (the mechanism of tests/e2e/usagemeters.test.ts), so no real usage file is read or written.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { cspViolations, startHarness, type Harness } from "./harness.ts";
import { contexts, gotoUsage, open, ringOrder, withOpenAi } from "./openaiusage.ts";

const IDS = ["usage-claude", "usage-ollama", "usage-radius", "usage-openai"] as const;

let h: Harness;
before(async () => {
  // the usage files live in the temp dir: the owner's real ones are never read
  h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-usageopenai-${process.pid}.json`) } });
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

/** The mark of a ring or a card: an inline svg with exactly ONE path (never the neutral letter badge). */
const assertMark = async (scope: Locator): Promise<void> => {
  const mark = scope.locator(".ui-mark");
  assert.equal(await mark.count(), 1, "there is one mark");
  assert.equal(await mark.first().evaluate((el) => el.tagName.toLowerCase()), "svg", "the mark is an inline svg");
  assert.equal(await mark.first().locator("path").count(), 1, "the mark is exactly one path");
  assert.equal(await scope.locator(".ui-mark-letter").count(), 0, "the mark is not the letter badge");
};

// ---- a: the wide top bar --------------------------------------------------------------------------------------------------------------

test("usage openai (a): the top bar shows the four rings, the OpenAI one with its mark", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi() });
  for (const id of IDS) assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is on screen`);
  assert.deepEqual(await ringOrder(page), ["usage-claude", "usage-ollama", "usage-radius", "usage-openai"], "the meter order");
  const ring = page.getByTestId("usage-openai");
  assert.match(await ring.locator(".ui-pop-btn").innerText(), /40%\s*5h/, "the ring shows the used percent of the 5-hour window");
  assert.match((await ring.locator(".ui-pop-btn").getAttribute("aria-label")) ?? "", /openai/i, "the accessible name says the provider");
  await assertMark(ring.locator(".ring-g")); // the OpenAI mark
  await assertMark(page.getByTestId("usage-radius").locator(".ring-g")); // the Radius mark (not the letter badge)
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- b: the Usage & budget page ------------------------------------------------------------------------------------------------------

test("usage openai (b): the Usage page has an OpenAI card with the 5-hour and the week row and the mark", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi() });
  await gotoUsage(page);
  const card = page.getByTestId("usage-panel-openai");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await card.locator(".usage-card-title").innerText()).trim(), "OpenAI", "the card names the provider");
  const labels = (await card.locator(".usage-row-head > span:first-child").allTextContents()).map((t) => t.trim());
  assert.deepEqual(labels, ["5-hour", "Week"], "the card has the 5-hour and the week row");
  assert.equal(await card.locator(".usage-tick").count(), 2, "both windows have a tick (their length is known)");
  assert.doesNotMatch(await card.innerText(), /tick = time elapsed in the window/, "the tick help is folded in Details [lc85 D5]");
  await card.locator("details summary").click();
  assert.match(await card.innerText(), /tick = time elapsed in the window/, "the card explains the tick");
  assert.match(await card.innerText(), /plan: plus/, "the card names the plan");
  await assertMark(card); // the OpenAI mark
  await assertMark(page.getByTestId("usage-panel-radius")); // the Radius mark
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- e: the regression (a frame WITHOUT the OpenAI keys) ----------------------------------------------------------------------------

test("usage openai (e): a frame WITHOUT the OpenAI keys shows no ring and no card (nothing new for an owner who never configured it)", async () => {
  const { page, problems } = await open(h, { extra: {} });
  assert.equal(await page.getByTestId("usage-openai").count(), 0, "no OpenAI ring");
  assert.equal(await page.getByTestId("usage-radius").count(), 1, "the other rings are still there");
  await gotoUsage(page);
  assert.equal(await page.getByTestId("usage-panel-openai").count(), 0, "no OpenAI card");
  assert.equal(await page.getByTestId("usage-panel-radius").count(), 1, "the other cards are still there");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- g: the four rings on ONE row ---------------------------------------------------------------------------------------------------

test("usage openai (g): the four rings sit on ONE row from 1024 up, none clipped", async () => {
  for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    const { page } = await open(h, { size, extra: withOpenAi() });
    const rings = page.locator(".rings > .ring-w");
    assert.equal(await rings.count(), 4, `the four rings at ${size.width} px`);
    const tops = await rings.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the rings sit on one row at ${size.width} px (${tops.map((t) => Math.round(t)).join(",")})`);
    const bar = await page.getByTestId("top-bar").evaluate((el) => el.getBoundingClientRect().height);
    const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    assert.ok(bar <= rem * 4, `the top bar is one row high at ${size.width} px (${bar} px > ${rem * 4} px)`);
    for (const ring of await rings.all()) {
      const id = (await ring.getAttribute("data-testid")) ?? "?";
      assert.equal(await ring.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth), true, `the ring ${id} stays in the window`);
      assert.match((await ring.locator(".ui-pop-btn").innerText()).trim(), /\d+\s*%/, `the ring ${id} shows its percentage`);
    }
    assert.equal(await page.getByTestId("palette-open").isVisible(), true, "the search button is visible");
    assert.equal(await page.getByTestId("top-session").isVisible(), true, "the session switcher is visible");
  }
});

// ---- h: a phone with four providers ----------------------------------------------------------------------------------------------------

test("usage openai (h): a phone with four providers shows ONE ring that opens all four as a bottom sheet; Escape closes it", async () => {
  const { page, problems } = await open(h, { size: { width: 390, height: 844 }, extra: withOpenAi() });
  assert.equal(await page.locator(".top-usage .rings").isVisible(), false, "four rings do not fit");
  const one = page.locator(".top-usage .ring-one");
  assert.equal(await one.getAttribute("data-level"), "crit", "the most critical provider");
  const hash = await page.evaluate(() => location.hash);
  await one.locator(".ui-pop-btn").click();
  const sheet = page.getByTestId("usage-sheet");
  await sheet.waitFor({ state: "visible" });
  assert.equal(await sheet.locator(".ring-d").count(), 4, "all four providers");
  const box = await one.locator(".ui-pop").evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: window.innerWidth, h: window.innerHeight }; });
  assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.w && Math.abs(box.bottom - box.h) <= 1, `a sheet at the bottom, inside the window: ${JSON.stringify(box)}`);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => location.hash), hash, "the route is unchanged");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- f: the phone ----------------------------------------------------------------------------------------------------------------------

test("usage openai (f): a phone shows the Usage page without a horizontal scroll, without a CSP violation and without a request to another host", async () => {
  const urls: string[] = [];
  const { page, problems } = await open(h, {
    size: { width: 390, height: 844 },
    extra: withOpenAi(),
    onPage: (p) => p.on("request", (r) => urls.push(r.url())), // before the first navigation
  });
  await gotoUsage(page);
  const scroll = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  assert.ok(scroll.sw <= scroll.cw + 1, `no horizontal scroll (${scroll.sw} > ${scroll.cw})`);
  assert.equal(await page.getByTestId("usage-panel-openai").count(), 1, "the OpenAI card is there");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  const appHost = new URL(h.url).host;
  for (const u of urls) assert.equal(new URL(u).host, appHost, `only the app's own host: ${u}`);
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});
