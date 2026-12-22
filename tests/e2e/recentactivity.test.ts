// E2E of the Recent activity [lc65 C1/C2]: the card's activity row (bars, summary, the last hour) and the drawer's 24 h block (counts, the busiest hour, the empty case).
// The fixture: a throwaway session PER CASE with the planted pi panes (the lead UNNAMED -> the role `lead`; the workers named `frontend`/`backend`).
// The planted lines are the EXACT shapes the server's parser reads (tests/e2e/convlines.ts, with an optional stamp in the past). The files live under the harness home (0600) - never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { asstLine, toolCallLine, userLine } from "./convlines.ts";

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

test("recentactivity (1): a busy agent: the card shows the summary, the last hour and the 24 h counts", async () => {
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
  // the card: the most frequent verb, the last hour, twelve bars
  const el = card(page, worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  const summary = el.getByTestId("card-activity-summary");
  await summary.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await summary.innerText(), /^Read 3 times · (just now|\d+ min ago|\d+ h ago)$/, "the summary names the most frequent verb with its age");
  const count = el.getByTestId("card-activity-count");
  await count.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await count.innerText(), "8 actions in the last hour", "the last hour counts the tools and the replies of the hour");
  const bars = el.getByTestId("card-activity-bars");
  assert.equal(await bars.locator("i").count(), 12, "the card has twelve bars");
  const levels = await bars.locator("i").evaluateAll((els) => els.map((e) => e.className));
  assert.ok(levels.some((c) => /lv[1-9]/.test(c)), `at least one bar is above the baseline: ${JSON.stringify(levels)}`);
  // [lc66] the 24 h line of the card (the drawer's activity block is gone)
  const day = el.getByTestId("card-activity-day");
  await day.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await day.innerText(), "24 h: 10 tool calls · 2 replies", "the day line counts the tools and the replies of the window");
  assert.equal(await page.getByTestId("drawer-activity-counts").count(), 0, "the drawer has no activity block any more");
  await clean(page, problems);
});

// ---- 2: a quiet agent -----------------------------------------------------------------------------------------------------------

test("recentactivity (2): a quiet agent: no hour on the card; a tick older than 24 h: nothing but the baseline", async () => {
  const s = await h.newSession();
  const now = Date.now();
  const hour = 60 * 60_000;
  const quietFile = fx.sessionFile("act2-quiet.jsonl", toolCallLine("read", { path: "/tmp/q.ts" }, now - 20 * hour));
  const oldFile = fx.sessionFile("act2-old.jsonl", toolCallLine("read", { path: "/tmp/o.ts" }, now - 30 * hour));
  const quiet = await fx.namedPlantedPane("frontend", "working", quietFile, s);
  const oldPane = (await fx.namedPlantedPane("backend", "working", oldFile, s)).pane;
  const { page, problems } = await open();
  await openRoom(page, s);
  // the card of the quiet agent: no hour line (its tick is 20 h old), but the tick is still counted in the day
  const el = card(page, quiet.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("card-activity-bars").first().waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await el.getByTestId("card-activity-count").count(), 0, "a tick of 20 h ago gives no hour line");
  const day = el.getByTestId("card-activity-day");
  await day.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await day.innerText(), "24 h: 1 tool call · 0 replies", "the old tick is still counted in the day");
  // the card of the agent whose only tick is older than 24 h: the baseline and the status line, nothing else
  const old = card(page, oldPane);
  await old.waitFor({ state: "visible", timeout: 30_000 });
  await old.getByTestId("card-activity-bars").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await old.getByTestId("card-activity-summary").count(), 0, "a tick of 30 h ago gives no summary");
  assert.equal(await old.getByTestId("card-activity-count").count(), 0, "a tick of 30 h ago gives no hour line");
  assert.equal(await old.getByTestId("card-activity-day").count(), 0, "a tick of 30 h ago gives no day line");
  const levels = await old.getByTestId("card-activity-bars").locator("i").evaluateAll((els) => els.map((e) => e.className));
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
  assert.equal(await el.getByTestId("card-activity-bars").count(), 0, "the card has no bars without data");
  assert.equal(await el.getByTestId("card-activity-summary").count(), 0, "the card has no summary without data");
  assert.equal(await el.getByTestId("card-activity-day").count(), 0, "the card has no day line without data");
  const status = el.locator(".r-act-st");
  await status.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok((await status.innerText()).trim().length > 0, "the card keeps its status line");
  // the agent of another kind: the same
  await card(page, other).waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await card(page, other).getByTestId("card-activity-bars").count(), 0, "the card of the other kind has no bars either");
  assert.ok((await card(page, other).locator(".r-act-st").innerText()).trim().length > 0, "the card of the other kind keeps its status line");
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
  await el.getByTestId("card-activity-summary").waitFor({ state: "visible", timeout: 30_000 });
  const cardText = await el.innerText();
  assert.ok(!cardText.includes("SECRETMARK") && !cardText.includes("SECRETPATH"), `the card carries no secret: ${JSON.stringify(cardText)}`);
  await el.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const drawerText = await page.getByTestId("room-drawer").innerText();
  assert.ok(!drawerText.includes("SECRETMARK") && !drawerText.includes("SECRETPATH"), `the drawer carries no secret: ${JSON.stringify(drawerText)}`);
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
  const summary = el.getByTestId("card-activity-summary");
  await summary.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await summary.innerText(), /^Read once · /, "the first tick gives one read");
  const count = el.getByTestId("card-activity-count");
  await count.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await count.innerText(), "1 action in the last hour", "one action in the last hour");
  // a new tool call: the next poll shows it
  const { appendFileSync } = await import("node:fs");
  appendFileSync(file, toolCallLine("read", { path: "/tmp/b.ts" }));
  await waitUntil("the new count", async () => (await count.innerText()) === "2 actions in the last hour", 20_000);
  assert.match(await summary.innerText(), /^Read 2 times · /, "the summary counts the new tick");
  await clean(page, problems);
});
