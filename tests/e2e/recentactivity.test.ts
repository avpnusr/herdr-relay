// E2E of the Recent activity [lc65 C1/C2, lc85]: the card's one "Last seen" line, and the numbers (bars, summary, the last hour, the 24 h line) at the top of the drawer's Activity tab.
// The fixture: a throwaway session PER CASE with the planted pi panes (the lead UNNAMED -> the role `lead`; the workers named `frontend`/`backend`).
// The planted lines are the EXACT shapes the server's parser reads (tests/e2e/convlines.ts, with an optional stamp in the past). The files live under the harness home (0600) - never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { cspViolations, openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { asstLine, recvMarker, sentMarker, toolCallLine, userLine } from "./convlines.ts";

let h: Harness;
let fx: PiFixture;
let CLAUDE: string; // the fake claude (a symlink named `claude` to `cat`): an agent of ANOTHER kind
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  CLAUDE = join(h.mkdir("act-bin"), "claude");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), CLAUDE);
});
after(async () => {
  await h?.stop();
});
const contexts: BrowserContext[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- the page -----------------------------------------------------------------------------------------------------------------

async function open(size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems; log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page); // BEFORE the first navigation
  return { page: p.page, problems: p.problems, log };
}
const roomUrl = (s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
/** No console errors, no page errors, no CSP violations. */
async function clean(page: Page, problems: Problems): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
}
/** The room of the session, with its roster. */
async function openRoom(page: Page, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
}
/** The drawer of an agent on its Activity tab (opened by the card's name, then the tab). */
async function openStats(page: Page, pane: string): Promise<Locator> {
  await card(page, pane).locator(".r-card-name").click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await drawer.getByRole("tab", { name: "Activity" }).click();
  return drawer;
}
/** The card carries no numbers any more [lc85]. */
async function noCardNumbers(el: Locator): Promise<void> {
  for (const id of ["bars", "summary", "count", "day", "since"]) assert.equal(await el.getByTestId(`card-activity-${id}`).count(), 0, `the card has no card-activity-${id}`);
}
/** The `team.activity` frames the page received. */
const activityFrames = (log: WsLog): Record<string, unknown>[] => log.received.filter((m) => m.t === "team.activity") as Record<string, unknown>[];

// ---- a pane of another agent kind (not pi) --------------------------------------------------------------------------------------

let seq = 500;
/** Is a process named `kind` in the pane's foreground? Read from /proc, not from the app. */
const foregroundIs = (t: Throwaway, pane: string, kind: string): boolean => {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === kind);
  } catch { return false; }
};
/** The tree node of a pane as the app sees it (a raw client follows the same tree). */
async function treePane(t: Throwaway, pane: string, name?: string): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    await waitUntil(`the tree to show ${pane}${name === undefined ? "" : ` named ${name}`}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string; agentName?: string }> } } | undefined;
      const p = m?.tree?.panes?.[pane];
      return p?.status !== undefined && (name === undefined || p.agentName === name);
    }, 20_000);
  } finally { c.close(); }
}
/** A tab with one pane running the fake claude, reported as an agent named `name` (no session file: there is nothing to read). */
async function claudePane(t: Throwaway, label: string, name: string): Promise<string> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const pane = created.result.root_pane.pane_id;
  t.herdr("pane", "run", pane, `${CLAUDE} -v`);
  await waitUntil(`a process named claude in the foreground of ${pane}`, () => foregroundIs(t, pane, "claude"), 15_000);
  await waitTabKnown(h, t.name, created.result.tab.tab_id);
  for (let attempt = 0; attempt < 40; attempt++) { // herdr drops the report of a pane whose agent process it has not seen yet
    t.herdr("pane", "report-agent", pane, "--source", "e2e-act", "--agent", "claude", "--state", "working", "--seq", String(seq++));
    await sleep(150);
    if (foregroundIs(t, pane, "claude")) break;
  }
  await treePane(t, pane);
  t.herdr("agent", "rename", pane, name);
  await treePane(t, pane, name);
  return pane;
}

// ---- 1: a busy agent ------------------------------------------------------------------------------------------------------------

test("recentactivity (1): a busy agent: the card says what was last seen; the drawer shows the summary, the last hour and the 24 h counts", async () => {
  const s = await h.newSession();
  const now = Date.now();
  const min = 60_000;
  const hour = 60 * min;
  const file = fx.sessionFile("act1.jsonl",
    toolCallLine("read", { path: "/tmp/a.ts" }, now - 5 * min) +
    toolCallLine("read", { path: "/tmp/b.ts" }, now - 5 * min) +
    toolCallLine("read", { path: "/tmp/c.ts" }, now - 5 * min) +
    toolCallLine("edit", { path: "/tmp/d.ts" }, now - 3 * min) +
    toolCallLine("edit", { path: "/tmp/e.ts" }, now - 3 * min) +
    toolCallLine("bash", { command: "ls -la" }, now - 2 * min) +
    asstLine("the first answer", now - 4 * min) +
    asstLine("the second answer", now - 4 * min) +
    toolCallLine("read", { path: "/tmp/old.ts" }, now - 3 * hour) +
    toolCallLine("read", { path: "/tmp/old2.ts" }, now - 3 * hour) +
    toolCallLine("read", { path: "/tmp/old3.ts" }, now - 3 * hour) +
    toolCallLine("read", { path: "/tmp/old4.ts" }, now - 3 * hour) +
    userLine("please work", now - 1 * hour));
  const worker = await fx.namedPlantedPane("frontend", "working", file, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  // the card: the newest tool call, as something seen (not reported)
  const el = card(page, worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const seen = el.getByTestId("card-lastseen");
  await seen.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await seen.innerText(), /^Last seen running commands, [23] min ago$/, "the newest tool call, with its age");
  await noCardNumbers(el);
  // the drawer: the most frequent verb, the last hour, twelve bars
  const drawer = await openStats(page, worker.pane);
  const summary = drawer.getByTestId("card-activity-summary");
  await summary.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await summary.innerText(), /^Read 3 times · (just now|\d+ min ago|\d+ h ago)$/, "the summary names the most frequent verb with its age");
  const count = drawer.getByTestId("card-activity-count");
  await count.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await count.innerText(), "8 actions in the last hour", "the last hour counts the tools and the replies of the hour");
  const bars = drawer.getByTestId("card-activity-bars");
  assert.equal(await bars.locator("i").count(), 12, "there are twelve bars");
  const levels = await bars.locator("i").evaluateAll((els) => els.map((e) => e.className));
  assert.ok(levels.some((c) => /lv[1-9]/.test(c)), `at least one bar is above the baseline: ${JSON.stringify(levels)}`);
  // the 24 h line
  const day = drawer.getByTestId("card-activity-day");
  await day.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await day.innerText(), "24 h: 10 tool calls · 2 replies", "the day line counts the tools and the replies of the window");
  assert.equal(await page.getByTestId("drawer-activity-counts").count(), 0, "the old counts block stays gone");
  await clean(page, problems);
});

// ---- 2: a quiet agent -----------------------------------------------------------------------------------------------------------

test("recentactivity (2): a quiet agent: nothing last seen on the card, no hour line; a tick older than 24 h: nothing but the baseline", async () => {
  const s = await h.newSession();
  const now = Date.now();
  const hour = 60 * 60_000;
  const quietFile = fx.sessionFile("act2-quiet.jsonl", toolCallLine("read", { path: "/tmp/q.ts" }, now - 20 * hour));
  const oldFile = fx.sessionFile("act2-old.jsonl", toolCallLine("read", { path: "/tmp/o.ts" }, now - 30 * hour));
  const quiet = await fx.namedPlantedPane("frontend", "working", quietFile, s);
  const oldPane = (await fx.namedPlantedPane("backend", "working", oldFile, s)).pane;
  const { page, problems } = await open();
  await openRoom(page, s);
  // the quiet agent: nothing "last seen" (its tick is 20 h old), no hour line, but the tick is still counted in the day
  const el = card(page, quiet.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const drawer = await openStats(page, quiet.pane);
  await drawer.getByTestId("card-activity-bars").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await drawer.getByTestId("card-activity-count").count(), 0, "a tick of 20 h ago gives no hour line");
  const day = drawer.getByTestId("card-activity-day");
  await day.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await day.innerText(), "24 h: 1 tool call · 0 replies", "the old tick is still counted in the day");
  assert.equal(await el.getByTestId("card-lastseen").count(), 0, "a tick of 20 h ago is not 'last seen'");
  await noCardNumbers(el);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "detached", timeout: 20_000 });
  // the agent whose only tick is older than 24 h: the baseline and the status line, nothing else
  const old = card(page, oldPane);
  await old.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await old.getByTestId("card-lastseen").count(), 0, "a tick of 30 h ago is not 'last seen'");
  await noCardNumbers(old);
  const oldDrawer = await openStats(page, oldPane);
  await oldDrawer.getByTestId("card-activity-bars").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await oldDrawer.getByTestId("card-activity-summary").count(), 0, "a tick of 30 h ago gives no summary");
  assert.equal(await oldDrawer.getByTestId("card-activity-count").count(), 0, "a tick of 30 h ago gives no hour line");
  assert.equal(await oldDrawer.getByTestId("card-activity-day").count(), 0, "a tick of 30 h ago gives no day line");
  const levels = await oldDrawer.getByTestId("card-activity-bars").locator("i").evaluateAll((els) => els.map((e) => e.className));
  assert.ok(levels.every((c) => /lv0/.test(c)), `every bar is at the baseline: ${JSON.stringify(levels)}`);
  await clean(page, problems);
});

// ---- 3: no data -----------------------------------------------------------------------------------------------------------------

test("recentactivity (3): an agent without data keeps its status line: no file and an agent of another kind", async () => {
  const s = await h.newSession();
  const bare = await fx.namedPlantedPane("frontend", "working", undefined, s); // a pi agent WITHOUT a session file
  const other = await claudePane(s, "act3-claude", "backend"); // an agent of another kind: no session path at all
  const { page, problems } = await open();
  await openRoom(page, s);
  // the pi agent without a file: the card keeps its status line, there is no activity row
  const el = card(page, bare.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  await noCardNumbers(el);
  assert.equal(await el.getByTestId("card-lastseen").count(), 0, "nothing was seen without data");
  const status = el.locator(".r-act-st");
  await status.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok((await status.innerText()).trim().length > 0, "the card keeps its status line");
  // the agent of another kind: the same
  await card(page, other).waitFor({ state: "visible", timeout: 30_000 });
  await noCardNumbers(card(page, other));
  assert.equal(await card(page, other).getByTestId("card-lastseen").count(), 0, "the card of the other kind has nothing seen either");
  assert.ok((await card(page, other).locator(".r-act-st").innerText()).trim().length > 0, "the card of the other kind keeps its status line");
  for (const pane of [bare.pane, other]) {
    const drawer = await openStats(page, pane);
    await noCardNumbers(drawer); // the Activity tab invents nothing either
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached", timeout: 20_000 });
  }
  await clean(page, problems);
});

// ---- 4: honesty -----------------------------------------------------------------------------------------------------------------

test("recentactivity (4): the summary never carries a path, a command or a gist", async () => {
  const s = await h.newSession();
  const now = Date.now();
  const file = fx.sessionFile("act4.jsonl",
    toolCallLine("bash", { command: "cat /etc/passwd-SECRETMARK" }, now - 2 * 60_000) +
    toolCallLine("read", { path: "/home/x/SECRETPATH.ts" }, now - 2 * 60_000));
  const worker = await fx.namedPlantedPane("frontend", "working", file, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const el = card(page, worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  await el.getByTestId("card-lastseen").waitFor({ state: "visible", timeout: 30_000 });
  const cardText = await el.innerText();
  assert.ok(!cardText.includes("SECRETMARK") && !cardText.includes("SECRETPATH"), `the card carries no secret: ${JSON.stringify(cardText)}`);
  await el.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const drawerText = await page.getByTestId("room-drawer").innerText();
  assert.ok(!drawerText.includes("SECRETMARK") && !drawerText.includes("SECRETPATH"), `the drawer carries no secret: ${JSON.stringify(drawerText)}`);
  await page.getByTestId("room-drawer").getByRole("tab", { name: "Activity" }).click();
  await page.getByTestId("room-drawer").getByTestId("card-activity-summary").waitFor({ state: "visible", timeout: 30_000 });
  const statsText = await page.getByTestId("room-drawer").innerText();
  assert.ok(!statsText.includes("SECRETMARK") && !statsText.includes("SECRETPATH"), `the Activity tab carries no secret: ${JSON.stringify(statsText)}`);
  // and no frame carries it either
  const frames = activityFrames(log);
  assert.ok(frames.length > 0, "the page got activity frames");
  const wire = JSON.stringify(frames);
  assert.ok(!wire.includes("SECRETMARK") && !wire.includes("SECRETPATH"), "no frame carries a path or a command");
  await clean(page, problems);
});

// ---- 5: the wire hygiene --------------------------------------------------------------------------------------------------------

test("recentactivity (5): the frames are only for the held session and a refusal shows no banner", async () => {
  const s = await h.newSession();
  const other = await claudePane(s, "act5-claude", "frontend"); // no pi pane: the server refuses with no_conversation
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const el = card(page, other);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  await el.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  // the refusal is answered, but it shows no banner
  await waitUntil("the refusal of the activity", () => log.received.some((m) => m.t === "error" && String(m.code) === "no_conversation" && String(m.ref ?? "").startsWith("teamactivity:")), 20_000); // the feed is refused too, and sooner [lc76]
  const refusals = log.received.filter((m) => m.t === "error" && String(m.code) === "no_conversation" && String(m.ref ?? "").startsWith("teamactivity:"));
  assert.ok(refusals.length > 0, "the activity was refused");
  assert.ok(refusals.every((m) => m.ref === `teamactivity:${s.name}`), `the refusal names its ref: ${JSON.stringify(refusals)}`);
  assert.equal(await page.locator('p.banner[role="alert"]').count(), 0, "no error banner");
  // every frame is for the held session
  const frames = activityFrames(log);
  for (const f of frames) assert.equal(f.session, s.name, `the frame is for the held session: ${JSON.stringify(f.session)}`);
  await clean(page, problems);
});

// ---- 6: time moves --------------------------------------------------------------------------------------------------------------

test("recentactivity (6): a new tool call shows up on the next poll: the count and the summary change", async () => {
  const s = await h.newSession();
  const now = Date.now();
  const file = fx.sessionFile("act6.jsonl", toolCallLine("read", { path: "/tmp/a.ts" }, now - 5 * 60_000));
  const worker = await fx.namedPlantedPane("frontend", "working", file, s);
  const { page, problems } = await open();
  await openRoom(page, s);
  const el = card(page, worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const drawer = await openStats(page, worker.pane);
  const summary = drawer.getByTestId("card-activity-summary");
  await summary.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await summary.innerText(), /^Read once · /, "the first tick gives one read");
  const count = drawer.getByTestId("card-activity-count");
  await count.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await count.innerText(), "1 action in the last hour", "one action in the last hour");
  // a new tool call: the next poll shows it
  const { appendFileSync } = await import("node:fs");
  appendFileSync(file, toolCallLine("read", { path: "/tmp/b.ts" }));
  await waitUntil("the new count", async () => (await count.innerText()) === "2 actions in the last hour", 20_000);
  assert.match(await summary.innerText(), /^Read 2 times · /, "the summary counts the new tick");
  assert.match(await el.getByTestId("card-lastseen").innerText(), /^Last seen reading files, (just now|\d+ min ago)$/, "the card follows the same poll");
  await clean(page, problems);
});

// ---- 7: the Activity page's event type filter -----------------------------------------------------------------------------------

test("recentactivity (7): the Activity page's event type filter narrows the list and resets", async () => {
  const s = await h.newSession(); // keeps the fixture's session rules; the planted files need no pane
  const at = Date.now();
  const named = (name: string, ms: number): string => JSON.stringify({ type: "session_info", name, timestamp: new Date(ms).toISOString() }) + "\n";
  const fileHeader = JSON.stringify({ type: "session", version: 3, id: "act7", timestamp: new Date(at).toISOString(), cwd: "/tmp/act7" }) + "\n";
  const lead = fx.sessionFile("act7-lead.jsonl", fileHeader + named("act7.lead", at) + userLine("start", at - 5_000) + asstLine("done", at) + sentMarker("h1", "act7.backend", "go"));
  const backend = fx.sessionFile("act7-backend.jsonl", fileHeader + named("act7.backend", at) + recvMarker("h1", "act7.lead", "go") + userLine("start", at - 5_000) + asstLine("done", at));
  assert.ok(lead.length > 0 && backend.length > 0);
  await sleep(6500); // the scanner caches its result for 5 s

  const { page, problems } = await open();
  await page.goto(`${h.url}/#/timeline`);
  await page.getByTestId("timeline-view").waitFor({ timeout: 20_000 });
  await page.getByTestId("timeline-mode-list").click();
  await page.getByTestId("timeline-feed").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the planted handoff event", async () => (await page.locator('[data-testid="timeline-feed"] .tl-event-handoff').count()) >= 1, 30_000);
  const events = page.locator('[data-testid="timeline-feed"] .tl-event');
  const work = page.locator('[data-testid="timeline-feed"] .tl-event-work');
  const handoffs = page.locator('[data-testid="timeline-feed"] .tl-event-handoff');
  assert.ok((await work.count()) >= 1, "the list has work rows");
  assert.ok((await events.count()) > (await handoffs.count()), "the full list has more than the handoffs");

  await page.getByTestId("activity-filters").locator("summary").click(); // the event select lives under More filters
  await page.getByTestId("timeline-kind").selectOption("handoff");
  await waitUntil("only handoff rows", async () => {
    const total = await events.count(), h = await handoffs.count();
    return h > 0 && total === h;
  }, 10_000);
  assert.equal(await page.getByTestId("timeline-kind").inputValue(), "handoff", "the filter shows Handoffs");
  assert.ok(!(await page.getByTestId("timeline-feed").innerText()).includes("Activity for"), "no work rows under the Handoffs filter");

  await page.getByTestId("timeline-kind").selectOption("all");
  await waitUntil("all rows return", async () => (await work.count()) > 0 && (await handoffs.count()) > 0, 10_000);
  assert.equal(await page.getByTestId("timeline-kind").inputValue(), "all", "the filter is reset");
  assert.ok((await page.getByTestId("timeline-feed").innerText()).includes("Activity for"), "work rows return after the reset");
  await clean(page, problems);
});
