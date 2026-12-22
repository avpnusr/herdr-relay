// E2E of the command menu [lc67 C2-T3]: Ctrl/Cmd+K and the top bar's Search open a dialog; typing filters; Enter (or a click) jumps; Escape gives the focus back.
// Written to run with `node --test tests/e2e/commandmenu.test.ts` (the lead builds dist/web first); NOT run by its author.
// The fixtures are throwaway herdr sessions of the harness (never the owner's) with planted pi agents; the hostile agent name is invented markup.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, openPane, rawClient, startHarness, waitUntil, type Harness, type Problems, type RawClient, type Throwaway } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

async function open(size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  return { page: p.page, problems: p.problems };
}
const roomUrl = (s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
async function openRoom(page: Page, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("palette-open").waitFor({ state: "visible", timeout: 20_000 });
}
async function clean(page: Page, problems: Problems): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
}
const activeTestId = (page: Page): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null);
const hashOf = (page: Page): Promise<string> => page.evaluate(() => location.hash);

test("command menu (1): Ctrl+K opens it with the focus in the input, Escape closes it and the focus goes back to the Search button; the page behind is inert", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "cmd-input", undefined, { timeout: 15_000 }); // the focus comes with the next tick
  assert.equal(await activeTestId(page), "cmd-input", "the input has the focus");
  assert.equal(await page.getByTestId("cmd").getAttribute("aria-modal"), "true");
  assert.equal(await page.getByTestId("shell").getAttribute("inert"), "", "the page behind is inert");
  assert.ok((await page.getByTestId("cmd-row").count()) > 0, "rows without a query");
  assert.match((await page.getByTestId("cmd-live").innerText()).trim(), /^\d+ results?$/);
  await page.keyboard.press("Escape");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  assert.equal(await page.getByTestId("shell").getAttribute("inert"), null);
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "palette-open");
  await clean(page, problems);
});

test("command menu (2): the Search button opens it too, and Ctrl+K again closes it", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page } = await open();
  await openRoom(page, s);
  await page.getByTestId("palette-open").click();
  await page.getByTestId("cmd").waitFor({ state: "visible" });
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
});

test("command menu (3): 'tim' + Enter lands on the Activity page (#/timeline); arrows wrap and move aria-activedescendant", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  await page.keyboard.press("Control+K");
  const input = page.getByTestId("cmd-input");
  await input.fill("tim");
  await page.waitForFunction(() => document.querySelector('[data-testid="cmd-row"][aria-selected="true"]')?.textContent?.includes("Activity"));
  assert.equal(await input.getAttribute("aria-activedescendant"), "cmd-opt-0");
  await page.keyboard.press("ArrowUp"); // wraps to the last row
  const n = await page.getByTestId("cmd-row").count();
  assert.equal(await input.getAttribute("aria-activedescendant"), `cmd-opt-${n - 1}`);
  await page.keyboard.press("ArrowDown"); // and back to the first
  assert.equal(await input.getAttribute("aria-activedescendant"), "cmd-opt-0");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => location.hash === "#/timeline");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  await clean(page, problems);
});

test("command menu (4): an agent row opens its drawer on the room; the hash stays on the room and never becomes the terminals route", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  const before = await hashOf(page);
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd-input").fill("frontend");
  const row = page.locator('[data-testid="cmd-row"][data-group="Agents"]').first();
  await row.waitFor({ state: "visible" });
  await row.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible" });
  const after = await hashOf(page);
  assert.equal(after, before, "the room stays where it is");
  assert.doesNotMatch(after, /\/t\//, "never a terminals route");
  await clean(page, problems);
});

test("command menu (5): hostile text in the menu is shown as TEXT (no element, no handler run)", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  // [lc67] herdr validates the agent name (lowercase letters, digits, '-' and '_' only), so an agent can never carry markup: the hostile text comes from an IDEA instead -
  // the menu lists the ideas of the session too, and their text is free text.
  const markup = "<img src=x onerror=window.__cmdx=1>";
  const raw = await rawClient(h);
  raws.push(raw);
  raw.send({ t: "ideas.add", session: s.name, kind: "idea", text: markup });
  const { page, problems } = await open();
  await openRoom(page, s);
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd-input").fill("img");
  await waitUntil("the hostile idea in the menu", async () => await page.locator('[data-testid="cmd-row"]').count() > 0, 30_000);
  assert.ok((await page.getByTestId("cmd").innerText()).includes("img"), "the hostile text is in the menu");
  assert.equal(await page.locator('[data-testid="cmd"] img, [data-testid="cmd"] script, [data-testid="cmd"] [onerror]').count(), 0, "no element made of the name");
  assert.equal(await page.evaluate(() => (window as unknown as { __cmdx?: number }).__cmdx), undefined, "no handler ran");
  await clean(page, problems);
});

test("command menu (6): with the menu open, r and z type into the input only (nothing behind it reacts)", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  const before = await hashOf(page);
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd-input").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "cmd-input", undefined, { timeout: 15_000 }); // the focus comes with the next tick: the keys must land in the input
  await page.keyboard.type("rzrz");
  assert.equal(await page.getByTestId("cmd-input").inputValue(), "rzrz");
  assert.equal(await page.locator(".backdrop").count(), 1, "only the menu's own backdrop: no reply dialog opened");
  assert.equal(await hashOf(page), before);
  await clean(page, problems);
});

test("command menu (7): a phone opens it from the icon; the sheet is at the top and its rows are at least 44px high", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open({ width: 390, height: 844 });
  await openRoom(page, s);
  const trigger = page.getByTestId("palette-open");
  const box = await trigger.boundingBox();
  assert.ok(box !== null && box.width >= 44 && box.height >= 44, `the icon is at least 44px: ${JSON.stringify(box)}`);
  assert.equal(await trigger.getAttribute("aria-label"), "Search and jump (Ctrl+K)");
  await trigger.click();
  await page.getByTestId("cmd").waitFor({ state: "visible" });
  const sheet = await page.getByTestId("cmd").boundingBox();
  assert.ok(sheet !== null && sheet.y < 100, `the sheet sits at the top: y=${sheet?.y}`);
  const row = await page.getByTestId("cmd-row").first().boundingBox();
  assert.ok(row !== null && row.height >= 44, `rows are at least 44px: ${row?.height}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal overflow");
  await page.keyboard.press("Escape");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  await clean(page, problems);
});

test("command menu (8): Ctrl+K with the focus inside a terminal is left to the shell (does NOT open the menu); Cmd+K does", async () => {
  const { page, problems } = await open();
  await openPane(h, page);
  await page.locator(".main .term-wrap").first().click(); // the click puts the focus in xterm's input
  await page.waitForFunction(() => document.activeElement?.closest(".term-frame, .xterm-helper-textarea") !== null);
  await page.keyboard.press("Control+K");
  assert.equal(await page.getByTestId("cmd").count(), 0, "Ctrl+K is readline's kill-to-end-of-line there");
  await page.keyboard.press("Meta+K");
  await page.getByTestId("cmd").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  await clean(page, problems);
});
