// E2E of the Live collaboration panel [lc67 E8]: the rows of the panel (an open assignment, a delivered result, a review, a wait that waits too long) and the actions of an overdue row.
// The fixture (tests/e2e/roomcollabfixture.ts + tests/e2e/roomteamfixture.ts): a throwaway session per case with the planted pi panes (the lead UNNAMED -> the role `lead`, the persona Milo; the workers named `backend` -> Kit, `frontend` -> Ada), the queue log PLANTED in the app's own HOME (the real event lines of src/shared/queue.ts) and the team's state.json. Never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, waitUntil, cspViolations, type Harness, type Problems, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { assignLine, clean, contexts, doneLine, laneFile, open, openRoom, plantQueue, reviewAssignLine, team, waitLine, writeState } from "./roomteamfixture.ts";
import { chipText, footerText, panel, row, rows, sentenceText } from "./roomcollabfixture.ts";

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

/** Like clean(), but the feed/thread COOLDOWN ("limit") is allowed - only with its own ref. */
const cleanFeed = async (page: import("playwright-core").Page, problems: Problems, log: WsLog): Promise<void> => {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => ({ code: String(m.code ?? ""), ref: String(m.ref ?? "") }));
  const bad = errors.filter((e) => e.code !== "no_conversation" && !(e.code === "limit" && (e.ref.startsWith("feed") || e.ref.startsWith("thread"))));
  assert.deepEqual(bad, [], "no error frames from the server");
};

// ---- 1: an open assignment ------------------------------------------------------------------------------------------------------

test("roomcollab (1): an open assignment is one row of the panel: 'Assigned' with its age", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-one", "Write the report", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await panel(page).waitFor({ state: "visible", timeout: 30_000 });
  const r = row(page, 0);
  await r.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await rows(page).count(), 1, "one row");
  assert.equal(await sentenceText(r), "Milo → Kit: Write the report", "the row says who hands what to whom");
  assert.match(await chipText(r), /^Assigned · \d+ min ago$/, "the chip names the state and the age");
  await clean(page, problems, log);
});

// ---- 2: a delivered result ------------------------------------------------------------------------------------------------------

test("roomcollab (2): a delivered result is ONE row: 'Result delivered · recorded'", async () => {
  const t = await team(h, fx, { workerState: "done" });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-two", "Write the report", now - 600_000), doneLine(t, "run-two", "The report is in the repo", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await panel(page).waitFor({ state: "visible", timeout: 30_000 });
  const r = row(page, 0);
  await r.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await rows(page).count(), 1, "the brief and its result are ONE row");
  assert.equal(await sentenceText(r), "Kit delivered the result to Milo");
  assert.match(await chipText(r), /^Result delivered · recorded · \d+ min ago$/);
  assert.equal(await footerText(page), "Nothing open right now", "nothing is open any more");
  await clean(page, problems, log);
});

// ---- 3: a review -----------------------------------------------------------------------------------------------------------------

test("roomcollab (3): a review says what came of it: 'Review approved' or 'Review completed'", async () => {
  const t = await team(h, fx, { workerState: "done" });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [
    reviewAssignLine(t, "rev-ok", "Review the patch", now - 600_000), doneLine(t, "rev-ok", "looks good", now - 300_000, "approved"),
    reviewAssignLine(t, "rev-plain", "Review the schema", now - 600_000), doneLine(t, "rev-plain", "read it", now - 120_000),
  ]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await panel(page).waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("two review rows", async () => (await rows(page).count()) === 2, 30_000);
  const list = await rows(page).all();
  const chips = await Promise.all(list.map(chipText));
  const sentences = await Promise.all(list.map(sentenceText));
  const ok = chips.findIndex((c) => c.startsWith("Review approved"));
  assert.ok(ok >= 0, `the approved review is a row: ${JSON.stringify(chips)}`);
  assert.equal(sentences[ok], "Kit approved the review: \u2068Review the patch\u2069");
  const plain = chips.findIndex((c) => c.startsWith("Review completed"));
  assert.ok(plain >= 0, `the review without a verdict is a row: ${JSON.stringify(chips)}`);
  assert.equal(sentences[plain], "Kit completed the review: \u2068Review the schema\u2069");
  await clean(page, problems, log);
});

// ---- 4: a wait that waits too long ----------------------------------------------------------------------------------------------

test("roomcollab (4): a wait of 25 minutes waits too long: the row says so and offers the three actions", async () => {
  // the lane: the app asks for the team feed, and the feed is what carries the lead pane (the "Ask <lead>" action)
  const t = await team(h, fx, { workerState: "idle", leadState: "working", fresh: true, extraWorkers: [{ name: "frontend", state: "working" }], workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [waitLine(t, "backend", "frontend", "the review of the schema", now - 25 * 60_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const r = row(page, 0);
  await r.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await sentenceText(r), "Kit waits for Ada: the review of the schema");
  assert.equal(await chipText(r), "Waiting for 25 min", "the chip says how long it waits - never a verdict about the agent");
  // the three actions (the wait is overdue)
  const view = page.getByTestId("room-collab-view-0");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await view.textContent())?.trim(), "View conversation");
  assert.equal(await view.getAttribute("href"), `#/s/${encodeURIComponent(t.s.name)}/room/messages`, "the link points at the Messages view");
  const message = page.getByTestId("room-collab-message-0");
  await message.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await message.textContent())?.trim(), "Message Ada", "the responsible agent is the one that was waited on");
  const ask = page.getByTestId("room-collab-ask-0");
  await ask.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await ask.textContent())?.trim(), "Ask Milo");
  // "Ask <lead>" opens the composer on the lead
  await page.waitForTimeout(1100); // the drawer asks for the lead's last message again; inside a second of the first ask the server answers `limit` [lc76]
  await ask.click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  const field = drawer.getByTestId("room-hero-reply");
  await field.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await field.getAttribute("aria-label"), "Prompt for Milo", "the composer belongs to the lead");
  // back to the panel and into the Messages view
  await page.getByTestId("room-drawer-close").click();
  await view.click();
  await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await page.evaluate(() => location.hash), /\/room\/messages$/, "the conversation view is open");
  await cleanFeed(page, problems, log);
});

// ---- 5: a wait that is not too long ---------------------------------------------------------------------------------------------

test("roomcollab (5): a wait of 5 minutes is not overdue: the row waits and offers nothing", async () => {
  const t = await team(h, fx, { workerState: "idle", leadState: "working", fresh: true, extraWorkers: [{ name: "frontend", state: "working" }] });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [waitLine(t, "backend", "frontend", "the review of the schema", now - 5 * 60_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const r = row(page, 0);
  await r.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await chipText(r), /^Waiting for dependency · \d+ min ago$/, "the chip names the state and the age");
  assert.equal(await page.getByTestId("room-collab-view-0").count(), 0, "no 'View conversation' on a row that is not overdue");
  assert.equal(await page.getByTestId("room-collab-message-0").count(), 0, "no 'Message' on a row that is not overdue");
  assert.equal(await page.getByTestId("room-collab-ask-0").count(), 0, "no 'Ask' on a row that is not overdue");
  await clean(page, problems, log);
});
