// E2E of the Phase D room LAYOUT [lc67 D8]: the filter chips with their real counts, the freeze of the order while the pointer is in the grid, a hostile assignment title and the phone.
// The fixture is tests/e2e/roomteamfixture.ts (the team, the planted queue log in the app's own HOME, the team's state.json).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { assignLine, card, cards, clean, contexts, laneFile, open, openRoom, plantQueue, roomUrl, team, waitCards, writeState } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- 1: the filter chips -------------------------------------------------------------------------------------------------------

test("roomteam-ui (1): the filter chips carry the real counts and they add up to All", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const chipText = async (key: string): Promise<string> => (await page.getByTestId(`room-filter-${key}`).innerText()).trim();
  const countOf = async (key: string): Promise<number> => Number((await chipText(key)).split(/\s+/).at(-1));
  const all = await countOf("all");
  const sum = (await countOf("working")) + (await countOf("needs")) + (await countOf("finished")) + (await countOf("idle"));
  assert.equal(sum, all, `the counts add up to All (${sum} vs ${all})`);
  assert.equal(all, 2, "the team has two agents");
  assert.equal(await countOf("working"), 1, "one agent works");
  assert.equal(await countOf("idle"), 1, "one agent is idle");
  await clean(page, problems, log);
});

// ---- 2: the filter narrows the whole grid ---------------------------------------------------------------------------------------

test("roomteam-ui (2): clicking Working narrows both sections: only the working card is left", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.getByTestId("room-filter-working").click();
  await waitUntil("one card left", async () => (await cards(page).count()) === 1, 20_000);
  assert.equal(await page.getByTestId("room-now").getByTestId(`room-card-${t.worker.pane}`).count(), 1, "the working card stays in 'Working now'");
  assert.equal(await page.getByTestId("room-roster").count(), 0, "the compact section is gone: the idle card does not match the filter");
  assert.equal(await page.getByTestId("room-filter-all").getAttribute("aria-pressed"), "false", "the pressed chip is the filter, not All");
  await clean(page, problems, log);
});

// ---- 3: the layout freezes while the pointer is in the grid --------------------------------------------------------------------

test("roomteam-ui (3): the pointer in the grid freezes the layout: the pill counts the change and applies it", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.waitForTimeout(12_000); // the settle window (2 s) AND the 10 s batch window are over: only the FREEZE can hold the change back now
  await card(page, t.worker.pane).hover(); // the pointer is inside the grid: the order is frozen
  fx.markWithSession(t.s, t.worker.pane, "idle", t.workerFile); // the worker stops working: it would move to "Everyone else"
  const pill = page.getByTestId("room-updates");
  const box = (await card(page, t.worker.pane).boundingBox())!;
  let step = 0;
  await waitUntil("the pill, while the pointer keeps moving over the card", async () => { // a resting pointer releases the freeze [lc77]
    await page.mouse.move(box.x + 20 + (step++ % 2) * 4, box.y + 20);
    return pill.isVisible();
  }, 30_000);
  assert.match((await pill.innerText()).trim(), /^\d+ updates? · Apply now$/, "the pill counts the waiting change");
  assert.equal(await page.getByTestId("room-now").getByTestId(`room-card-${t.worker.pane}`).count(), 1, "the order did not change yet: the worker is still in 'Working now'");
  // [lc67 FX5] the pill is reachable with the mouse: the hold zone covers the heading, the chips, the pill and the grid, so the pointer travels from the grid to the pill without the freeze ending
  const button = pill.getByRole("button");
  await button.hover();
  await button.click();
  await pill.waitFor({ state: "detached", timeout: 20_000 });
  await waitUntil("the worker in the compact roster", async () => (await page.getByTestId("room-roster").getByTestId(`room-card-${t.worker.pane}`).count()) === 1, 20_000);
  await clean(page, problems, log);
});

test("roomteam-ui (3b): a pointer resting on the grid holds nothing: the card moves by itself, no click [lc77]", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.waitForTimeout(12_000); // the settle and batch windows are over
  await card(page, t.worker.pane).hover();
  await card(page, t.worker.pane).focus();
  fx.markWithSession(t.s, t.worker.pane, "idle", t.workerFile);
  await waitUntil("the worker in the compact roster", async () => (await page.getByTestId("room-roster").getByTestId(`room-card-${t.worker.pane}`).count()) === 1, 30_000);
  assert.equal(await page.getByTestId("room-updates").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), `room-card-${t.worker.pane}`, "the keyboard stays on the card that moved");
  await clean(page, problems, log);
});

// ---- 4: a hostile assignment title ----------------------------------------------------------------------------------------------

test("roomteam-ui (4): a hostile assignment title never reaches the card: the queue refuses the line", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-four", '<img src=x onerror="window.__pwn=1">', now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await el.getByTestId("card-task-title").count(), 0, "the hostile title is refused by the queue parser: there is no title");
  assert.equal(await el.locator("[onerror]").count(), 0, "no handler on the card");
  assert.equal(await el.locator('img[src="x"]').count(), 0, "the hostile markup never became an element");
  assert.equal(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn), undefined, "nothing ran");
  await clean(page, problems, log);
});

// ---- 5: a right-to-left title --------------------------------------------------------------------------------------------------

test("roomteam-ui (5): a right-to-left title is text and the card marks it as such", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-five", "مرحبا بالعالم", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const title = el.getByTestId("card-task-title");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await title.innerText()).trim(), "مرحبا بالعالم", "the title is the text of the assignment");
  assert.equal(await title.getAttribute("dir"), "auto", "the card lets the browser lay the title out");
  await clean(page, problems, log);
});

// ---- 6: the phone ---------------------------------------------------------------------------------------------------------------

test("roomteam-ui (6): the phone shows one column, a filter grid and tap targets of 44 px", async () => {
  const t = await team(h, fx);
  writeState(t);
  const { page, problems, log } = await open(h, { width: 390, height: 844 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  // one column: the two working cards stand one under the other
  const boxes = await cards(page).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; }));
  assert.equal(boxes.length, 2, "two cards");
  assert.equal(boxes[0]!.x, boxes[1]!.x, `the cards share one column: ${JSON.stringify(boxes)}`);
  assert.ok(boxes[0]!.w > 280, `the card is full width: ${JSON.stringify(boxes)}`);
  // the filters are a grid of three to a row (empty ones are hidden): no sideways scroll, every chip on the screen and big enough to tap [lc85]
  const row = await page.locator(".r-filters").evaluate((el) => {
    const boxes = [...el.querySelectorAll('[data-testid^="room-filter-"]')].map((c) => c.getBoundingClientRect());
    return { sw: el.scrollWidth, cw: el.clientWidth, iw: window.innerWidth, n: boxes.length, rows: new Set(boxes.map((b) => Math.round(b.top))).size, left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), h: Math.min(...boxes.map((b) => Math.round(b.height))) };
  });
  assert.ok(row.sw <= row.cw + 1, `the filter row does not scroll sideways: ${JSON.stringify(row)}`);
  assert.equal(row.rows, Math.ceil(row.n / 3), `three chips to a row: ${JSON.stringify(row)}`);
  assert.ok(row.n >= 4 && row.left >= 0 && row.right <= row.iw, `every chip is on the screen: ${JSON.stringify(row)}`);
  assert.ok(row.h >= 44, `every filter chip is a 44 px target: ${JSON.stringify(row)}`);
  const over = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(over.doc <= over.iw + 1, `no horizontal overflow on the phone: ${JSON.stringify(over)}`);
  await clean(page, problems, log);
});

// ---- 7-10: the layout budgets and More [lc85] ----------------------------------------------------------------------------------

/** What scrolls or sticks out sideways: the document, every scroll container, and every control or heading past the right edge. */
const sideways = (page: Page): Promise<string[]> => page.evaluate(() => {
  const bad: string[] = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > innerWidth + 1) bad.push(`document ${doc.scrollWidth}>${innerWidth}`);
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    if (el.getClientRects().length === 0 || el.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue; // the closed drawer is parked off screen
    const name = `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} ${el.dataset.testid ?? ""}`;
    const x = getComputedStyle(el).overflowX;
    if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) bad.push(`${name} scrolls ${el.scrollWidth}>${el.clientWidth}`);
    if (el.matches("a, button, input, select, h1, h2, h3, p, li") && el.getBoundingClientRect().right > innerWidth + 1) bad.push(`${name} ends at ${Math.round(el.getBoundingClientRect().right)}`);
  }
  return bad;
});

test("roomteam-ui (7): on a phone the quiet team briefing is at most 220 px high: one worker, no decision", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-seven", "Wire the checkout form to the payment service and cover the error paths", Date.now() - 120_000)]);
  const text = "The checkout form is wired. The error paths have tests. Next comes the receipt page, then the mail that goes with it.";
  writeFileSync(t.leadFile, JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n");
  const { page, problems, log } = await open(h, { width: 390, height: 844 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.getByTestId("briefing-quote").waitFor({ state: "attached", timeout: 30_000 }); // the fullest quiet briefing: the lead's own words too
  assert.match((await page.getByTestId("room-filter-needs").innerText()).trim(), /\s0$/, "nothing needs the owner: no decision");
  assert.equal(await page.getByTestId("briefing-quote").isVisible(), false, "the quote sits behind the chevron");
  const box = (await page.getByTestId("room-briefing").boundingBox())!;
  assert.ok(box.height <= 220, `the briefing is ${box.height} px high`);
  await page.getByTestId("briefing-more").click();
  await page.getByTestId("briefing-quote").waitFor({ state: "visible" });
  await clean(page, problems, log);
});

test("roomteam-ui (8): at 390 and 360 px the room, the queue page and the More sheet have no sideways overflow", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  const long = "rename-the-checkout-identifiers-everywhere"; // a queued brief too, so the per-worker block is there
  plantQueue(h, t, [assignLine(t, "run-eight", `Rename ${"averyveryverylongidentifier".repeat(2)} in the checkout`, now - 120_000),
    JSON.stringify({ t: "add", id: "cccc0008", worker: "backend", brief: `${t.proj}/.herdr-team/briefs/${long}.md`, task: long, dir: t.proj, by: "lead", ts: now - 60_000 })]);
  for (const width of [390, 360]) {
    const { page, problems, log } = await open(h, { width, height: 800 });
    await openRoom(page, h, t.s);
    await waitCards(page, 2);
    await page.getByTestId("card-task-title").first().waitFor({ timeout: 30_000 });
    assert.deepEqual(await sideways(page), [], `the room at ${width}`);
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId("more-queue").waitFor({ timeout: 20_000 });
    assert.deepEqual(await sideways(page), [], `the More sheet at ${width}`);
    await page.getByTestId("more-queue").click();
    await page.getByTestId("work-row-backend-run-eight").waitFor({ timeout: 30_000 });
    const blocks = page.getByTestId("room-queue-workers");
    if ((await blocks.getAttribute("open")) === null) await blocks.locator("summary").click();
    await page.getByTestId("room-queue-worker-backend").waitFor();
    assert.deepEqual(await sideways(page), [], `the queue page at ${width}`);
    await clean(page, problems, log);
  }
});

test("roomteam-ui (9): at 1440x900 the first 'Working now' card starts on the first screen", async () => {
  const t = await team(h, fx);
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-nine", "Wire the checkout form to the payment service", Date.now() - 120_000)]);
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.getByTestId("room-briefing").waitFor();
  const box = (await page.getByTestId("room-now").locator('[data-testid^="room-card-"]').first().boundingBox())!;
  assert.ok(box.y >= 0 && box.y < 900, `the first working card starts at ${box.y} px`);
  await clean(page, problems, log);
});

test("roomteam-ui (10): the phone's More sheet reaches every destination; Escape closes it and the focus returns to More", async () => {
  const t = await team(h, fx);
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-ten", "Wire the checkout form", Date.now() - 120_000)]);
  const { page, problems, log } = await open(h, { width: 390, height: 844 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const sheet = page.getByTestId("more-sheet");
  const hash = (): Promise<string> => page.evaluate(() => location.hash);
  const focused = (): Promise<string | null | undefined> => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  const room = `#/s/${encodeURIComponent(t.s.name)}`;
  /** from the room: open More and press the tile */
  const press = async (id: string): Promise<void> => {
    if ((await hash()) !== `${room}/room`) {
      await page.waitForTimeout(2_100); // the server reads the room's feeds at most once per 2 s: faster than a person is a `limit` frame
      await page.goto(roomUrl(h, t.s));
    }
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId(id).click();
  };
  const onRoute = async (id: string, want: (hash: string) => boolean): Promise<void> => {
    await press(id);
    await waitUntil(`${id} to open its page`, async () => want(await hash()), 15_000);
    await sheet.waitFor({ state: "detached" });
  };
  await onRoute("more-queue", (x) => x === `${room}/room/queue`);
  await onRoute("more-activity", (x) => x === "#/activity");
  await onRoute("more-usage", (x) => x === "#/usage");

  // the three that open inside the sheet, each with a way back
  await press("more-sessions");
  await sheet.locator(`[data-testid="session-row"][data-session="${t.s.name}"]`).waitFor();
  await sheet.getByTestId("session-new").waitFor();
  await page.getByTestId("more-back").click();
  await page.getByTestId("more-team").click();
  await waitUntil("the team in the sheet", async () => (await sheet.locator(".side-tm").count()) >= 2);
  await page.getByTestId("more-back").click();
  await page.getByTestId("more-account").click();
  await page.getByTestId("more-logout").waitFor();
  await page.getByTestId("more-logout-all").waitFor();

  // Escape, from inside a view and from the menu
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  assert.equal(await focused(), "drawer-toggle", "the focus is back on More");
  // Escape in the very tick the sheet appears: the listener must be there with the sheet, not after the next paint
  await page.evaluate(() => new Promise<void>((done) => {
    const seen = new MutationObserver(() => {
      if (document.querySelector('[data-testid="more-sheet"]') === null) return;
      seen.disconnect();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      done();
    });
    seen.observe(document.body, { childList: true, subtree: true });
    (document.querySelector('[data-testid="drawer-toggle"]') as HTMLElement).click();
  }));
  await sheet.waitFor({ state: "detached" });
  assert.equal(await focused(), "drawer-toggle", "the focus is back on More");

  // the two panels: closing them gives the focus back to More too
  for (const [id, tab] of [["more-settings", undefined], ["more-diagnostics", "settings-tab-diagnostics"]] as const) {
    await press(id);
    await page.getByTestId("settings-panel").waitFor();
    await sheet.waitFor({ state: "detached" });
    if (tab !== undefined) assert.equal(await page.getByTestId(tab).getAttribute("aria-selected"), "true", "Diagnostics is the open tab");
    await page.getByTestId("settings-close").click();
    await waitUntil("the focus to return to More", async () => (await focused()) === "drawer-toggle");
  }
  await onRoute("more-terminals", (x) => x.startsWith(room) && !x.endsWith("/room"));
  await clean(page, problems, log);
});

test("roomteam-ui (11): a card whose model differs from the configured one shows the ≠ mark", async () => {
  const t = await team(h, fx, { leadState: "idle", workerFile: (s) => laneFile(s, "backend", "claude-opus-5") });
  writeState(t);
  const statePath = join(t.proj, ".herdr-team", "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8")) as { roles: { backend: { model?: string } } };
  state.roles.backend.model = "claude-sonnet-5-5";
  writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });
  plantQueue(h, t, [assignLine(t, "run-eleven", "Wire the checkout form", Date.now() - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const tileOf = (pane: string) => page.locator(".r-cell, .r-tile").filter({ has: card(page, pane) });
  const workerMark = tileOf(t.worker.pane).getByTestId("tile-differs");
  await workerMark.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await workerMark.innerText()).trim(), "≠", "the differing card carries the mark");
  assert.equal(await tileOf(t.lead.pane).getByTestId("tile-differs").count(), 0, "a card without a differing model has no mark");
  await clean(page, problems, log);
});
