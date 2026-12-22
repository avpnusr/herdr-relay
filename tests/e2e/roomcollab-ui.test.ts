// E2E of the Live collaboration panel, the VIEW [lc67 E8]: where the panel stands (beside the grid, above it, as a strip on the phone), when it is hidden, that the pointer holds its order and that a hostile title stays text.
// The fixture is tests/e2e/roomcollabfixture.ts + tests/e2e/roomteamfixture.ts (the team, the planted queue log in the app's own HOME, the team's state.json).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, waitUntil, cspViolations, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { assignLine, clean, contexts, laneFile, open, openRoom, plantQueue, team, waitLine, writeState } from "./roomteamfixture.ts";
import { chipText, openTouch, panel, row, rows, sentenceText } from "./roomcollabfixture.ts";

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
/** The grid of the working cards (the panel stands beside it). */
const grid = (page: import("playwright-core").Page) => page.locator(".r-now-grid");

// ---- 6: where the panel stands --------------------------------------------------------------------------------------------------

test("roomcollab-ui (6): the panel stands beside the grid on a wide screen, below it on a tablet and on the phone; three rows everywhere", async () => {
  const t = await team(h, fx, { extraWorkers: [{ name: "frontend", state: "working" }] });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, ["one", "two", "three", "four"].map((k, i) => assignLine(t, `run-${k}`, `Task ${k}`, now - (i + 1) * 60_000)));
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoom(page, h, t.s);
  await panel(page).waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the capped rows", async () => (await rows(page).count()) === 3 && (await panel(page).getByTestId("room-collab-more").count()) === 1, 30_000); // [lc76] four handoffs: three rows and the link to the rest
  const wide = { panel: await panel(page).boundingBox(), grid: await grid(page).boundingBox() };
  assert.ok(wide.panel !== null && wide.grid !== null, "the panel and the grid are on the screen");
  assert.ok(wide.panel!.x > wide.grid!.x, `the panel is right of the grid: ${JSON.stringify(wide)}`);
  assert.ok(Math.abs(wide.panel!.y - wide.grid!.y) < 1, `the panel starts level with the cards, not with the heading [lc76]: ${JSON.stringify(wide)}`);
  assert.ok(Math.abs(wide.panel!.height - wide.grid!.height) < 1, `and ends level with them: ${JSON.stringify(wide)}`);
  // a tablet: the panel goes below the grid [lc76]
  await page.setViewportSize({ width: 1024, height: 900 });
  await waitUntil("the tablet layout", async () => {
    const p = await panel(page).boundingBox();
    const g = await grid(page).boundingBox();
    return p !== null && g !== null && p.y >= g.y + g.height - 4;
  }, 20_000);
  const tablet = { panel: await panel(page).boundingBox(), grid: await grid(page).boundingBox() };
  assert.ok(tablet.panel!.y >= tablet.grid!.y + tablet.grid!.height - 4, `the panel is below the grid: ${JSON.stringify(tablet)}`);
  // the phone: the same three rows, no overflow, 44 px targets
  await page.setViewportSize({ width: 390, height: 844 });
  await waitUntil("the phone layout", async () => (await page.evaluate(() => window.innerWidth)) === 390, 10_000);
  const shown = await rows(page).evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > 0).length);
  assert.equal(shown, 3, `the phone shows three rows: ${shown}`);
  const over = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(over.doc <= over.iw + 1, `no horizontal overflow on the phone: ${JSON.stringify(over)}`);
  const target = await row(page, 0).locator(".r-co-main").evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(target >= 44, `a row is a 44 px target: ${target}`);
  await clean(page, problems, log);
});

// ---- 7: the panel does not depend on the working count [lc76] --------------------------------------------------------------------

test("roomcollab-ui (7): a short wait is shown on a tablet too, below the grid; an overdue one says how long", async () => {
  const t = await team(h, fx, { workerState: "idle", leadState: "working", fresh: true, extraWorkers: [{ name: "frontend", state: "working" }] });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [waitLine(t, "backend", "frontend", "the review of the schema", now - 5 * 60_000)]);
  const { page, problems, log } = await open(h, { width: 1000, height: 900 });
  await openRoom(page, h, t.s);
  await panel(page).waitFor({ state: "visible", timeout: 30_000 });
  const boxes = { panel: await panel(page).boundingBox(), grid: await grid(page).boundingBox() };
  assert.ok(boxes.panel !== null && boxes.grid !== null && boxes.panel.y >= boxes.grid.y + boxes.grid.height - 4, `the panel is below the grid: ${JSON.stringify(boxes)}`);
  plantQueue(h, t, [waitLine(t, "backend", "frontend", "the review of the schema", now - 25 * 60_000)]);
  await waitUntil("the overdue chip", async () => (await chipText(row(page, 0))) === "Waiting for 25 min", 40_000);
  await clean(page, problems, log);
});

// ---- 8: the pointer holds the order ---------------------------------------------------------------------------------------------

/** A panel with two rows (the newest first) and the pointer inside it. */
async function panelWithTwoRows() {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-a", "The first task", now - 10 * 60_000), assignLine(t, "run-b", "The second task", now - 5 * 60_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("two rows", async () => (await rows(page).count()) === 2, 30_000);
  assert.match(await sentenceText(row(page, 0)), /The second task/, "the newest row comes first");
  await panel(page).hover(); // the pointer is inside the panel
  return { t, now, page, problems, log };
}

/** A third handoff arrives: the new row waits at the end of the panel. */
async function thirdHandoff(p: Awaited<ReturnType<typeof panelWithTwoRows>>) {
  plantQueue(h, p.t, [assignLine(p.t, "run-a", "The first task", p.now - 10 * 60_000), assignLine(p.t, "run-b", "The second task", p.now - 5 * 60_000), assignLine(p.t, "run-c", "The third task", p.now)]);
  const box = (await panel(p.page).boundingBox())!;
  let step = 0;
  await waitUntil("the new row", async () => { // the pointer keeps moving: a resting one releases the hold [lc77]
    await p.page.mouse.move(box.x + box.width / 2 + (step++ % 2) * 4, box.y + box.height / 2);
    return (await rows(p.page).count()) === 3;
  }, 40_000);
  assert.match(await sentenceText(row(p.page, 0)), /The second task/, "the order did not change: the new row waits at the end");
  assert.match(await sentenceText(row(p.page, 2)), /The third task/, "the new row is there");
}

test("roomcollab-ui (8): the pointer in the panel holds the order: a new row waits until the pointer leaves", async () => {
  const p = await panelWithTwoRows();
  // the 10 s batch window must be over: then only the freeze (the pointer inside the panel) can hold the order
  await p.page.waitForTimeout(12_000);
  await thirdHandoff(p);
  // the pointer leaves: the order follows the data (the 10 s batch)
  await p.page.mouse.move(4, 4);
  await waitUntil("the new row first", async () => /The third task/.test(await sentenceText(row(p.page, 0))), 40_000);
  await clean(p.page, p.problems, p.log);
});

// The panel learns the first rows at once (fx6: an empty layout state learns the first rows), so the order is already held
// right after the first data - the new row does not jump to the front in the first seconds.
test("roomcollab-ui (8b): the order is already held right after the first data: a new row does not jump to the front", async () => {
  const p = await panelWithTwoRows();
  await thirdHandoff(p);
  await clean(p.page, p.problems, p.log);
});

// ---- 9: a hostile title ---------------------------------------------------------------------------------------------------------

test("roomcollab-ui (9): a long title with a right-to-left word is text and is clamped to two lines", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  const title = `${"مرحبا بالعالم ".repeat(5)}${"W".repeat(10)}`;
  assert.equal(title.length, 80, "the title is as long as the parser allows");
  plantQueue(h, t, [assignLine(t, "run-long", title, now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const r = row(page, 0);
  await r.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await r.locator("[onerror]").count(), 0, "no handler in the row");
  assert.equal(await r.locator('img[src="x"]').count(), 0, "the title never became an element");
  const text = await sentenceText(r);
  assert.ok(text.includes("مرحبا"), `the right-to-left word is text: ${JSON.stringify(text)}`);
  assert.ok(text.length <= 120, `the title is capped: ${text.length}`);
  const box = await r.locator(".r-co-text").evaluate((el) => ({ ch: el.clientHeight, sh: el.scrollHeight, lh: Number.parseFloat(getComputedStyle(el).lineHeight) }));
  assert.ok(box.lh > 0, "the line height is known");
  assert.ok(box.ch <= 2 * box.lh + 2, `the text is clamped to two lines: ${JSON.stringify(box)}`);
  assert.ok(box.sh > box.ch, `the text does not fit into two lines: ${JSON.stringify(box)}`);
  await clean(page, problems, log);
});

// ---- 10: the phone's tap targets -------------------------------------------------------------------------------------------------

test("roomcollab-ui (10): on the phone the actions of an overdue row are 44 px targets", async () => {
  // the lane: the app asks for the team feed, and the feed is what carries the lead pane (the "Ask <lead>" action)
  const t = await team(h, fx, { workerState: "idle", leadState: "working", fresh: true, extraWorkers: [{ name: "frontend", state: "working" }], workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [waitLine(t, "backend", "frontend", "the review of the schema", now - 25 * 60_000)]);
  const { page, problems } = await openTouch(h);
  await openRoom(page, h, t.s);
  await waitUntil("the overdue row", async () => (await rows(page).count()) === 1, 30_000);
  for (const id of ["room-collab-view-0", "room-collab-message-0", "room-collab-ask-0"]) {
    const box = await page.getByTestId(id).boundingBox();
    assert.ok(box !== null && box.height >= 44, `the action ${id} is a 44 px target: ${JSON.stringify(box)}`);
  }
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
});

// ---- 11: reduced motion ---------------------------------------------------------------------------------------------------------

test("roomcollab-ui (11): with reduced motion the packet of a new row does not animate", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-a", "The first task", now - 10 * 60_000)]);
  const { page, problems, log } = await open(h);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openRoom(page, h, t.s);
  await waitUntil("the first row", async () => (await rows(page).count()) === 1, 30_000);
  // the second handoff arrives AFTER the first data: the row is fresh and would animate
  plantQueue(h, t, [assignLine(t, "run-a", "The first task", now - 10 * 60_000), assignLine(t, "run-b", "The second task", now)]);
  const fresh = page.locator("li.r-co-row.is-new");
  await fresh.waitFor({ state: "visible", timeout: 40_000 });
  assert.match((await fresh.first().getAttribute("class")) ?? "", /is-new/, "the new row is the fresh one");
  const name = await fresh.first().locator(".r-ho-pk").evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(name, "none", `the packet does not animate under reduced motion: ${name}`);
  await clean(page, problems, log);
});
