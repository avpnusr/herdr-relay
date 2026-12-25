// E2E of the command menu [lc67 C2-T3]: Ctrl/Cmd+K and the top bar's Search open a dialog; typing filters; Enter (or a click) jumps; Escape gives the focus back.
// Written to run with `node --test tests/e2e/commandmenu.test.ts` (the lead builds dist/web first); NOT run by its author.
// The fixtures are throwaway herdr sessions of the harness (never the owner's) with planted pi agents; the hostile agent name is invented markup.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, openPane, rawClient, startHarness, waitUntil, type Harness, type Problems, type RawClient, type Throwaway } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { queueDir } from "./roomteamfixture.ts";
import { appendConversation, bodyMax, bodyScrollTo, longConversation, marker, offsetOfText, waitConversation } from "./drawerfixture.ts";
import { asstLine, userLine } from "./convlines.ts";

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

test("command menu (3): 'tim' + Enter lands on the Activity page (#/activity); arrows wrap and move aria-activedescendant", async () => {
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
  await page.waitForFunction(() => location.hash === "#/activity");
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  await page.getByTestId("activity-page").waitFor({ state: "visible" });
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

test("command menu (9): model assignments, the Reports entries and 'Open latest review' with the verdict first", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("backend", "idle", undefined, s);
  const now = Date.now();
  const dir = realpathSync(s.cwd);
  const lines: Record<string, unknown>[] = [
    { t: "assign", id: "aaa00001", task: "rev-old", worker: "backend", from: "lead", by: "lead", kind: "review", title: "Check the checkout flow", dir, ts: now - 300_000 },
    { t: "done", task: "rev-old", worker: "backend", by: "worker", ts: now - 200_000, summary: "Looks good", report: "rev-old.md", verdict: "approved" },
    { t: "assign", id: "aaa00002", task: "rev-new", worker: "backend", from: "lead", by: "lead", kind: "review", title: "Review the payment retries", dir, ts: now - 100_000 },
    { t: "done", task: "rev-new", worker: "backend", by: "worker", ts: now - 50_000, summary: "Needs one fix", report: "rev-new.md", verdict: "changes" },
    { t: "assign", id: "aaa00003", task: "task-one", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Wire the form", dir, ts: now - 250_000 },
    { t: "done", task: "task-one", worker: "backend", by: "worker", ts: now - 150_000, summary: "Done", report: "task-one.md" },
  ];
  writeFileSync(join(queueDir(h), `${s.name}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
  const { page, problems } = await open();
  await openRoom(page, s);
  const input = page.getByTestId("cmd-input");
  // Show model assignments opens the model overview on the room
  await page.keyboard.press("Control+K");
  await input.fill("Show model assignments");
  const models = page.locator('[data-testid="cmd-row"]', { hasText: "Show model assignments" });
  await models.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await models.getAttribute("data-group"), "Actions");
  await models.click();
  await page.getByTestId("model-center").waitFor({ state: "visible", timeout: 20_000 });
  // Open latest review leads with the newest verdict
  await page.keyboard.press("Control+K");
  await input.fill("Open latest review");
  const latest = page.locator('[data-testid="cmd-row"]', { hasText: "Open latest review" });
  await latest.waitFor({ state: "visible", timeout: 30_000 });
  const hint = (await latest.locator(".cmd-hint").innerText()).trim();
  assert.match(hint, /^Changes requested · Review the payment retries$/, `the verdict comes first: ${hint}`);
  await latest.click();
  await page.getByTestId("queue-reports").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await hashOf(page), /\/room\/queue$/, "the queue page with the report list");
  // the Reports group lists every finished report with its verdict first
  await page.keyboard.press("Control+K");
  await input.fill("report");
  const reportRows = page.locator('[data-testid="cmd-row"][data-group="Reports"]');
  await waitUntil("the report entries", async () => (await reportRows.count()) === 3, 30_000);
  const labels = (await reportRows.locator(".cmd-label").allInnerTexts()).map((t) => t.trim());
  assert.ok(labels.includes("Changes requested · Review the payment retries"), `the newest review leads with its verdict: ${JSON.stringify(labels)}`);
  assert.ok(labels.includes("Approved · Check the checkout flow"), `an approved report shows its verdict: ${JSON.stringify(labels)}`);
  assert.ok(labels.includes("No verdict · Wire the form"), `a task without a verdict says so: ${JSON.stringify(labels)}`);
  await reportRows.filter({ hasText: "Check the checkout flow" }).click();
  await page.getByTestId("cmd").waitFor({ state: "detached" });
  await page.getByTestId("queue-reports").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("queue-reports").innerText()).includes("rev-old.md"), "the report list is shown");
  await clean(page, problems);
});

test("command menu (10): a bookmarked row opens at the top when picked in the palette", async () => {
  const s = await h.newSession();
  const file = fx.sessionFile("cmd-bookmark.jsonl", longConversation(60));
  const worker = await fx.namedPlantedPane("backend", "working", file, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  await page.getByTestId(`room-card-${worker.pane}`).locator(".r-card-name").click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await waitConversation(page, 50);
  const target = page.locator('[data-testid^="conv-bubble-"]').filter({ hasText: marker(20) });
  const key = await target.getAttribute("data-row");
  assert.ok(key !== null && key !== "", "the row carries a stable key");
  await target.locator('[data-testid^="conv-mark-"]').click();
  await waitUntil("the row to be bookmarked", async () => (await target.locator('[data-testid^="conv-mark-"]').getAttribute("aria-pressed")) === "true", 10_000);
  assert.equal(await target.locator('[data-testid^="conv-mark-"]').getAttribute("aria-label"), "Remove bookmark");
  const saved = await page.evaluate((session) => localStorage.getItem(`hw.marks.${session}`), s.name);
  assert.ok(saved !== null && saved.includes(key!), "the mark is stored on the device");
  // away from the bookmarked row
  await bodyScrollTo(page, await bodyMax(page));
  const height = await page.getByTestId("room-drawer-body").evaluate((el) => el.clientHeight);
  const away = await offsetOfText(page, marker(20));
  assert.ok(away === null || away < 0 || away > height, `the row is out of view after scrolling: ${away}`);
  await page.keyboard.press("Escape");
  await page.getByTestId("room-drawer").waitFor({ state: "detached" });
  // pick the bookmark in the command menu
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd-input").fill("Bookmarked");
  const row = page.locator('[data-testid="cmd-row"][data-group="Bookmarks"]');
  await row.waitFor({ state: "visible", timeout: 30_000 });
  assert.match((await row.locator(".cmd-label").innerText()).trim(), /^Bookmarked message: /);
  await row.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await waitConversation(page, 50);
  await waitUntil("the bookmarked row at the top of the conversation", async () => {
    const off = await offsetOfText(page, marker(20));
    return off !== null && off >= -2 && off <= 8;
  }, 20_000);
  assert.ok((await page.evaluate((session) => localStorage.getItem(`hw.marks.${session}`), s.name))?.includes(key!), "the mark stays after the jump");
  await clean(page, problems);
});

test("command menu (11): a bookmarked row that is not loaded says so and offers the older messages", async () => {
  const s = await h.newSession();
  const file = fx.sessionFile("cmd-bookmark-old.jsonl", longConversation(60));
  const worker = await fx.namedPlantedPane("backend", "working", file, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  await page.getByTestId(`room-card-${worker.pane}`).locator(".r-card-name").click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await waitConversation(page, 50);
  const target = page.locator('[data-testid^="conv-bubble-"]').filter({ hasText: marker(0) });
  await target.locator('[data-testid^="conv-mark-"]').click();
  await waitUntil("the oldest loaded row to be bookmarked", async () => (await target.locator('[data-testid^="conv-mark-"]').getAttribute("aria-pressed")) === "true", 10_000);
  await page.keyboard.press("Escape");
  await page.getByTestId("room-drawer").waitFor({ state: "detached" });
  // newer messages push the bookmarked one out of the loaded window
  const at = Date.now();
  const fresh = Array.from({ length: 70 }, (_, i) => i % 2 === 0
    ? asstLine(`fresh note ${String(i).padStart(4, "0")}`, at + i * 1000)
    : userLine(`fresh ask ${String(i).padStart(4, "0")}`, at + i * 1000)).join("");
  appendConversation(file, fresh);
  await page.keyboard.press("Control+K");
  await page.getByTestId("cmd-input").fill("Bookmarked");
  const row = page.locator('[data-testid="cmd-row"][data-group="Bookmarks"]');
  await row.waitFor({ state: "visible", timeout: 30_000 });
  await row.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const note = page.getByTestId("conv-mark-lost");
  await note.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await note.innerText()).trim(), "The bookmarked message is not loaded. Load earlier messages to find it.");
  assert.equal(await page.locator('[data-testid^="conv-bubble-"]').filter({ hasText: marker(0) }).count(), 0, "the bookmarked row is not in the loaded messages");
  await clean(page, problems);
});
