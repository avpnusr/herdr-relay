// E2E of the Phase D Team Room [lc67 D8]: the recorded assignment on the card, the truth-table lines, the briefing and the model chip.
// The fixture (tests/e2e/roomteamfixture.ts): a throwaway session per case with the planted pi panes (the lead UNNAMED -> the role `lead`, the persona Milo; the worker named `backend` -> Kit),
// the queue log PLANTED in the app's own HOME (the real event lines of src/shared/queue.ts) and the team's state.json (<proj>/.herdr-team/state.json, 0600). Never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openOverview } from "./drawertabs.ts";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { assignLine, card, clean, contexts, doneLine, laneFile, open, openRoom, plantQueue, team, waitCards, writeState } from "./roomteamfixture.ts";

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

// ---- 1: the recorded assignment on the card -------------------------------------------------------------------------------------

test("roomteam (1): a working agent with a recorded assignment shows the current task and who gave it", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-one", "Write the report", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const title = el.getByTestId("card-task-title");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await title.innerText()).trim(), "Write the report", "the card shows the title of the assignment");
  assert.equal((await el.locator(".r-task-lbl").textContent())?.trim(), "Current task", "the card labels it as the current task");
  const src = el.getByTestId("card-task-src");
  await src.waitFor({ state: "visible", timeout: 20_000 });
  const srcText = (await src.innerText()).trim();
  assert.match(srcText, /^Assigned by (Milo|the lead) · \d+ min ago$/, `the card names who gave the task and how long ago: ${JSON.stringify(srcText)}`);
  await clean(page, problems, log);
});

// ---- 2: a worker-made assignment -----------------------------------------------------------------------------------------------

test("roomteam (2): a task a worker gave to another role names the role, not the lead", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-two", "Review the patch", now - 120_000, "worker", "backend")]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const src = el.getByTestId("card-task-src");
  await src.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await src.innerText(), /^Assigned by Backend developer/, `the card names the assigning role: ${await src.innerText()}`);
  await clean(page, problems, log);
});

// ---- 3: working without an assignment ------------------------------------------------------------------------------------------

test("roomteam (3): a working agent without a recorded assignment says that the task is unknown", async () => {
  const t = await team(h, fx);
  writeState(t);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await el.getByTestId("card-task-title").count(), 0, "no title without an assignment");
  assert.equal((await el.locator(".r-task-lbl").textContent())?.trim(), "Working", "the card says only that the agent works");
  await clean(page, problems, log);
});

// ---- 4: a relaunched role ------------------------------------------------------------------------------------------------------

test("roomteam (4): a role that was relaunched after the assignment shows no task of the old run", async () => {
  const t = await team(h, fx);
  const now = Date.now();
  writeState(t, now - 60_000); // the role started AFTER the assignment: the old task is not its task
  plantQueue(h, t, [assignLine(t, "run-three", "The old task", now - 600_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await el.getByTestId("card-task-title").count(), 0, "the old task is not shown");
  assert.equal((await el.locator(".r-task-lbl").textContent())?.trim(), "Working", "the card says only that the agent works");
  await clean(page, problems, log);
});

// ---- 5: the finished result ----------------------------------------------------------------------------------------------------

test("roomteam (5): a finished agent shows the last completed task and the delivered result", async () => {
  const t = await team(h, fx, { workerState: "done" });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-four", "Write the report", now - 600_000), doneLine(t, "run-four", "The report is in the repo", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const el = card(page, t.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  // [lc76] a finished agent is a roster tile without task text: the result is in the drawer's Overview
  assert.equal(await el.getByTestId("card-task").count(), 0, "the tile carries no task text");
  await el.click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  // [lc76 t2] the new Overview lists the finished work under "Recent accomplishments" (the old "Last completed" block is gone)
  const done = drawer.locator(".r-ov-done").first();
  await done.waitFor({ state: "visible", timeout: 30_000 });
  const doneText = (await done.innerText()).trim();
  assert.match(doneText, /Write the report/, `the drawer names the finished task: ${JSON.stringify(doneText)}`);
  assert.match(doneText, /The report is in the repo/, `the drawer shows the summary of the result: ${JSON.stringify(doneText)}`);
  assert.match(doneText, /Result for Milo/, `the drawer says who got the result: ${JSON.stringify(doneText)}`);
  assert.equal((await drawer.locator("section:has(.r-ov-done) h3").first().textContent())?.trim(), "Recent accomplishments", "listed with the finished work");
  await clean(page, problems, log);
});

// ---- 6: the briefing's result line ---------------------------------------------------------------------------------------------

test("roomteam (6): the briefing reports the last result of the team - it never invents a sentence", async () => {
  // [lc76] work in progress comes before a result: the lead is idle here, so the result is the headline
  const t = await team(h, fx, { workerState: "done", leadState: "idle" });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-six", "Write the report", now - 600_000), doneLine(t, "run-six", "The report is in the repo", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const title = page.getByTestId("briefing-title");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  const text = (await title.innerText()).trim();
  assert.match(text, /^Last result: Kit reported “\u2068The report is in the repo\u2069” · \d+ (min|h) ago$/, `the briefing reports the recorded result, the agent's words isolated [lc85]: ${JSON.stringify(text)}`);
  assert.ok(!text.includes("In progress"), `the briefing avoids the old words: ${JSON.stringify(text)}`);
  assert.equal((await page.getByTestId("briefing-results").innerText()).trim(), "See completed work", "a finished team is offered its completed work when nothing waits for the owner");
  await clean(page, problems, log);
});

// ---- 7: the briefing's working line --------------------------------------------------------------------------------------------

test("roomteam (7): the briefing names the working agent and its task", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  const now = Date.now();
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-five", "Write the report", now - 120_000)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const title = page.getByTestId("briefing-title");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  const text = (await title.innerText()).trim();
  assert.ok(text.includes("Kit"), `the briefing names the person: ${JSON.stringify(text)}`);
  assert.ok(text.includes("Write the report"), `the briefing names the task: ${JSON.stringify(text)}`);
  await clean(page, problems, log);
});

// ---- 8: the model chip ---------------------------------------------------------------------------------------------------------

test("roomteam (8): the card shows the model of today: the short name, the full id in the title", async () => {
  const t = await team(h, fx, { workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.getByTestId("roster-models").click(); // [lc76 L4] a model name is on a card only with Show models on
  const chip = card(page, t.worker.pane).getByTestId("card-model");
  // [lc76 t2] the model is CONFIRMED by the feed's marker (the provider travels with it): wait for the confirmation, the chip is there before it
  await chip.filter({ hasText: "Sonnet 5.5" }).waitFor({ state: "visible", timeout: 60_000 });
  assert.equal((await chip.textContent())?.trim(), "Sonnet 5.5", "the chip shows the short name");
  assert.equal(await chip.getAttribute("title"), "claude-sonnet-5-5", "the title carries the full id");
  await clean(page, problems, log);
});

// ---- 9: the model overview -----------------------------------------------------------------------------------------------------

test("roomteam (9): Model overview opens from the roster and says Not recorded for the lead", async () => {
  const t = await team(h, fx, { workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const button = page.getByTestId("roster-model-center");
  await button.click();
  assert.equal(await button.getAttribute("aria-expanded"), "true", "the Model overview button says it is open");
  await page.getByTestId("model-center").waitFor({ state: "visible", timeout: 20_000 });
  const lead = page.getByTestId("model-row-lead");
  await lead.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await lead.locator("td").nth(0).innerText()).trim(), "Not recorded", "the lead has no configured model recorded");
  assert.equal((await lead.locator("td").nth(1).innerText()).trim(), "—", "the lead has no confirmed model yet");
  assert.equal((await lead.locator("td").nth(2).innerText()).trim(), "Not confirmed yet", "the status never guesses a model");
  const worker = page.getByTestId("model-row-backend");
  await waitUntil("the backend confirmed model", async () => /Sonnet 5\.5/.test(await worker.locator("td").nth(1).innerText().catch(() => "")), 60_000);
  assert.equal((await lead.locator("td").nth(0).innerText()).trim(), "Not recorded", "the lead's Configured cell stays Not recorded beside a confirmed agent");
  await clean(page, problems, log);
});
