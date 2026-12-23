// E2E of the team conversations [lc64 F6a]: the message lines on a room card, the conversation in the drawer and the Messages page of the room.
// The fixture: a throwaway session PER CASE with the planted pi panes - the lead (UNNAMED -> the role `lead`, the persona Milo) and the workers (named
// `frontend`/`backend` -> the role `<session>.<name>`). The planted lines are the EXACT shapes the server's parser reads (tests/e2e/convlines.ts).
// The files live under the harness home's sessions root (0600) - never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, startHarness, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { openOverview } from "./drawertabs.ts";
import { asstLine, recvMarker, sentMarker, toolCallLine, userLine } from "./convlines.ts";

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
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- the page -----------------------------------------------------------------------------------------------------------------

async function open(): Promise<{ page: Page; problems: Problems; log: WsLog }> {
  const p = await openPage(h, true, { width: 1400, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page); // BEFORE the first navigation
  return { page: p.page, problems: p.problems, log };
}
/** The conversation name of a role: `<session>.<role>`. */
const cname = (s: Throwaway, role: string): string => `${s.name}.${role}`;
const roomUrl = (s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
/** An assistant line with a provider/model and a stop reason (the parser's marker and error shapes). */
const modelTurn = (text: string, provider: string, model: string, at: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "message", timestamp: new Date(at).toISOString(), message: { role: "assistant", provider, model, content: text === "" ? [] : [{ type: "text", text }], stopReason: "stop", ...extra } }) + "\n";
const messagesUrl = (s: Throwaway): string => `${roomUrl(s)}/messages`;
const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
/** No console errors, no page errors, no CSP violations, no error frames from the server (the `no_conversation` of an agent without a file is expected). */
async function clean(page: Page, problems: Problems, log: WsLog): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => String(m.code ?? ""));
  assert.deepEqual(errors.filter((c) => c !== "no_conversation"), [], "no error frames from the server");
}
/** The room of the session, with its roster. */
async function openRoom(page: Page, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
}

// ---- the cases ---------------------------------------------------------------------------------------------------------------

test("conversations (1): a confirmed message shows in the drawer: 'Latest message from Milo' and 'Latest message to Milo'; the card has no message line", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("conv1-lead.jsonl",
    sentMarker("m1", cname(s, "frontend"), "the task is ready") +
    recvMarker("m2", cname(s, "frontend"), "the worker answers"));
  const workerFile = fx.sessionFile("conv1-frontend.jsonl",
    recvMarker("m1", cname(s, "lead"), "the task is ready") +
    sentMarker("m2", cname(s, "lead"), "the worker answers"));
  const lead = await fx.plantedPane("conv1-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // [lc66] the card has NO message lines any more: the message is in the drawer and on the Messages page
  for (const pane of [worker.pane, lead.pane]) {
    assert.equal(await card(page, pane).getByTestId("card-from-lead").count(), 0, "the card has no line from the lead");
    assert.equal(await card(page, pane).getByTestId("card-to-lead").count(), 0, "the card has no line to the lead");
  }
  // the drawer of the worker: the line FROM the lead (the feed is polled every 5 s). [lc74] the message lines live in the OVERVIEW tab now
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  const from = page.getByTestId("drawer-from-lead");
  await from.waitFor({ state: "visible", timeout: 30_000 });
  const fromText = await from.innerText();
  assert.match(fromText, /Latest message from Milo/, "the line names the lead's persona");
  assert.ok(fromText.includes("the task is ready"), `the line carries the message: ${JSON.stringify(fromText)}`);
  // ... and the line TO the lead
  const to = page.getByTestId("drawer-to-lead");
  await to.waitFor({ state: "visible", timeout: 30_000 });
  const toText = await to.innerText();
  assert.match(toText, /Latest message to Milo/, "the line names the lead's persona");
  assert.ok(toText.includes("the worker answers"), `the line carries the message: ${JSON.stringify(toText)}`);
  await clean(page, problems, log);
});

test("conversations (2): the drawer's conversation shows the prompt, the reply and the tool group; an appended line shows up", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("conv2-lead.jsonl", asstLine("the lead says go"));
  const workerFile = fx.sessionFile("conv2-frontend.jsonl",
    userLine("do the thing") + asstLine("doing it now") + toolCallLine("read", { path: "/tmp/a.ts" }) + toolCallLine("bash", { command: "ls -la" }));
  await fx.plantedPane("conv2-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  // the prompt and the reply
  const bubbles = view.locator('[data-testid^="conv-bubble-"]');
  await waitUntil("the bubbles of the conversation", async () => await bubbles.count() >= 2, 20_000);
  const texts = await bubbles.allInnerTexts();
  assert.ok(texts.some((t) => t.includes("do the thing")), `the prompt is shown: ${JSON.stringify(texts)}`);
  assert.ok(texts.some((t) => t.includes("doing it now")), `the reply is shown: ${JSON.stringify(texts)}`);
  // the tool group: closed, and it opens on a click
  const tools = view.locator('[data-testid^="conv-tools-"]');
  await tools.first().waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await tools.first().getAttribute("aria-expanded"), "false", "the tool group starts closed");
  await tools.first().click();
  await waitUntil("the tool group to open", async () => await tools.first().getAttribute("aria-expanded") === "true", 10_000);
  const toolText = await tools.first().innerText();
  assert.match(toolText, /2 tool calls/, `the clean reading mode counts the calls: ${JSON.stringify(toolText)}`);
  assert.doesNotMatch(toolText, /read|bash/, `the clean mode does not list the tool names: ${JSON.stringify(toolText)}`);
  // Detailed shows the tool names [lc85 D3]
  await page.getByTestId("room-drawer-menu").click();
  await page.getByTestId("room-drawer-menu-reading").click();
  await page.getByTestId("conv-mode-detailed").click();
  await tools.first().waitFor({ state: "visible", timeout: 10_000 });
  await tools.first().click();
  await waitUntil("the detailed tool group to open", async () => await tools.first().getAttribute("aria-expanded") === "true", 10_000);
  const detailed = await tools.first().innerText();
  assert.match(detailed, /read/, `the tool names are shown in Detailed: ${JSON.stringify(detailed)}`);
  assert.match(detailed, /bash/, `the tool names are shown in Detailed: ${JSON.stringify(detailed)}`);
  // a line APPENDED to the file shows up on the next poll (without a reload)
  appendFileSync(workerFile, asstLine("and one more line"));
  await waitUntil("the appended line", async () => (await bubbles.allInnerTexts()).some((t) => t.includes("and one more line")), 8_000);
  await clean(page, problems, log);
});

test("conversations (3): a message the lead never sent stays unconfirmed: no task title, no avatar", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("conv3-lead.jsonl", asstLine("the lead says nothing"));
  const workerFile = fx.sessionFile("conv3-frontend.jsonl", recvMarker("m9", cname(s, "lead"), "the lead never sent this"));
  await fx.plantedPane("conv3-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "working", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // the drawer's conversation: the row is there, but tagged "unconfirmed"
  await card(page, worker.pane).locator(".r-card-name").click(); // the head of the card: the task box opens the Overview instead
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  const row = view.locator('[data-testid^="conv-msg-"]', { hasText: "the lead never sent this" });
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the row to be tagged unconfirmed", async () => /unconfirmed/.test(await row.innerText()), 30_000);
  assert.equal(await row.locator("img").count(), 0, "an unconfirmed row has no avatar");
  // the Messages page: the same row, and NO avatar (the sender is not authenticated)
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages").waitFor({ state: "visible", timeout: 30_000 });
  const mrow = page.locator('[data-testid^="msg-row-"]', { hasText: "the lead never sent this" });
  await mrow.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the row to be tagged unconfirmed", async () => /unconfirmed/.test(await mrow.innerText()), 30_000);
  assert.equal(await mrow.locator("img").count(), 0, "an unconfirmed row has no avatar");
  // the card of the worker shows NO task title: an unconfirmed message never becomes the current task
  await page.waitForTimeout(1100); // the server reads a pane's last message once a second; going back sooner earns a `limit` frame [lc76]
  await page.goto(roomUrl(s));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  // [lc67 D4] every card has a task BLOCK now; the question is what it says: without a confirmed message there is no task at all
  assert.equal(await card(page, worker.pane).getByTestId("card-task-title").count(), 0, "no task title without a confirmed message");
  assert.equal((await card(page, worker.pane).locator(".r-task-lbl").textContent())?.trim(), "Working", "the card does not turn the message into a task");
  await clean(page, problems, log);
});

test("conversations (4): a replayed id does not confirm itself: the confirmed message shows ONCE", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("conv4-lead.jsonl", sentMarker("m4", cname(s, "frontend"), "the real message"));
  const workerFile = fx.sessionFile("conv4-frontend.jsonl", recvMarker("m4", cname(s, "lead"), "the real message"));
  const replayFile = fx.sessionFile("conv4-backend.jsonl", sentMarker("m4", cname(s, "lead"), "a replayed claim"));
  await fx.plantedPane("conv4-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const replay = await fx.namedPlantedPane("backend", "idle", replayFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // the worker's drawer has the confirmed line from the lead
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  const from = page.getByTestId("drawer-from-lead");
  await from.waitFor({ state: "visible", timeout: 30_000 });
  assert.ok((await from.innerText()).includes("the real message"), "the confirmed line carries the message");
  // the replaying worker has NO line from the lead: it only claimed the id (the feed is loaded already)
  await page.getByTestId("room-drawer-close").click();
  await card(page, replay.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("drawer-from-lead").count(), 0, "the replay has no line from the lead");
  // the Messages page: the real message shows ONCE (the replay is its own row)
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the rows of the feed", async () => await page.locator('[data-testid^="msg-row-"]').count() >= 2, 30_000);
  const rows = await page.locator('[data-testid^="msg-row-"]').allInnerTexts();
  assert.equal(rows.filter((t) => t.includes("the real message")).length, 1, `the confirmed message shows once: ${JSON.stringify(rows)}`);
  assert.equal(rows.filter((t) => t.includes("a replayed claim")).length, 1, `the replay is its own row: ${JSON.stringify(rows)}`);
  await clean(page, problems, log);
});

test("conversations (5): the drawer shows the lead's message line, and an agent without a conversation says so", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("conv5-lead.jsonl", sentMarker("m5", cname(s, "frontend"), "the task is ready"));
  const workerFile = fx.sessionFile("conv5-frontend.jsonl", recvMarker("m5", cname(s, "lead"), "the task is ready"));
  await fx.plantedPane("conv5-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const bare = await fx.namedPlantedPane("backend", "idle", undefined, s); // a pi pane WITHOUT a session file: no conversation to read
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // the drawer of the worker: the message line of the lead is there
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  const from = page.getByTestId("drawer-from-lead");
  await from.waitFor({ state: "visible", timeout: 30_000 });
  const text = await from.innerText();
  assert.match(text, /Latest message from Milo/, "the drawer's line names the lead's persona");
  assert.ok(text.includes("the task is ready"), `the drawer's line carries the message: ${JSON.stringify(text)}`);
  // the drawer of the agent without a conversation: the view says so
  await page.getByTestId("room-drawer-close").click();
  await card(page, bare.pane).click();
  await page.getByTestId("conv-none").waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await page.getByTestId("conv-none").innerText(), /No conversation available/, "the view says that there is no conversation");
  await clean(page, problems, log);
});

test("conversations (6): Overview Model switches lists a recorded switch", async () => {
  const s = await h.newSession();
  const at = Date.now();
  const workerFile = fx.sessionFile("conv6-frontend.jsonl",
    modelTurn("first reply", "anthropic", "claude-sonnet-4-6", at - 120_000) +
    modelTurn("second reply", "openai", "gpt-5.2", at - 60_000));
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  const section = page.getByTestId("drawer-switches");
  await section.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await section.locator("h3").textContent())?.trim(), "Model switches");
  const items = section.locator("li");
  assert.equal(await items.count(), 1, "one recorded switch (the baseline is not a switch)");
  const text = await items.first().innerText();
  assert.ok(text.includes("openai · gpt-5.2"), `the switch names the provider and model: ${JSON.stringify(text)}`);
  assert.ok(!text.includes("claude-sonnet-4-6"), "the baseline model is not listed as a switch");
  await clean(page, problems, log);
});

test("conversations (7): a failed reply shows Reply failed and never the error message", async () => {
  const s = await h.newSession();
  const workerFile = fx.sessionFile("conv7-frontend.jsonl",
    modelTurn("", "anthropic", "claude-sonnet-4-6", Date.now(), { stopReason: "error", errorMessage: "private failure detail" }));
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  const fail = view.locator(".r-conv-fail");
  await fail.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await fail.innerText()).trim(), "Reply failed");
  const bubble = view.locator('[data-testid^="conv-bubble-"]:has(.r-conv-fail)');
  assert.equal(await bubble.count(), 1, "exactly one failed reply bubble");
  assert.ok(!(await view.innerText()).includes("private failure detail"), "the recorded error message is never shown");
  await clean(page, problems, log);
});
