// E2E of the Phase D room LAYOUT [lc67 D8]: the filter chips with their real counts, the freeze of the order while the pointer is in the grid, a hostile assignment title and the phone.
// The fixture is tests/e2e/roomteamfixture.ts (the team, the planted queue log in the app's own HOME, the team's state.json).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { assignLine, card, cards, clean, contexts, open, openRoom, plantQueue, team, waitCards, writeState } from "./roomteamfixture.ts";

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

test("roomteam-ui (6): the phone shows one column, a scrolling filter row and tap targets of 44 px", async () => {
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
  // the filter row scrolls sideways, the chips are big enough to tap
  const row = await page.locator(".r-filters").evaluate((el) => ({ ox: getComputedStyle(el).overflowX, sw: el.scrollWidth, cw: el.clientWidth }));
  assert.equal(row.ox, "auto", "the filter row scrolls sideways");
  assert.ok(row.sw > row.cw, `the filter row is wider than the phone: ${JSON.stringify(row)}`);
  const chip = await page.getByTestId("room-filter-all").evaluate((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
  assert.ok(chip.h >= 44, `a filter chip is a 44 px target: ${JSON.stringify(chip)}`);
  const over = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(over.doc <= over.iw + 1, `no horizontal overflow on the phone: ${JSON.stringify(over)}`);
  await clean(page, problems, log);
});
