// E2E for the queue view [lc59 E1] (plan docs/superpowers/plans/2026-12-18-queue-view.md, Task E1; spec docs/superpowers/specs/2026-12-18-queue-view-design.md).
// The Classic queue PAGE is gone [lc63 T6]: the queue is a view of the Team Room now (the old route #/s/<s>/queue redirects there).
// The app runs with HOME = h.home (a TEMP dir), so its queue dir is <h.home>/.local/share/herdr-webui/queue and NOTHING of the real home is touched (asserted in after()).
// The fixture is a REAL app-created herdr session (the app starts it with the stub `pi` of tests/e2e/stubs in its PATH, see harness.ts) with a SECOND pane that
// carries a pi agent named "backend" (`herdr agent start backend --kind pi --pane <id>`): that is the pane the queue view matches (agent pi, agentName backend, gen of the terminal).
// The queue log is PLANTED: <queue dir>/<session>.jsonl with the real line format (src/shared/queue.ts). The planted `add` lines carry brief paths that do NOT exist, so the
// app's live delivery service skips them (checkBrief fails): nothing is ever typed into the stub pi and the planted log stays as it is.
// state.json is planted too (<project>/.herdr-team/state.json, 0600): it is what readTeam needs for the pane facts and for the "relaunched" warning.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { cleanEnv, openPage, rawClient, sleep, startHarness, throwawayName, waitUntil, type Harness, type RawClient } from "./harness.ts";
import { appendQueue } from "../../src/server/queuefile.ts";

const MIN = 60_000;
const REAL_QUEUE_DIR = join(homedir(), ".local", "share", "herdr-webui", "queue");
const realQueueDirBefore = existsSync(REAL_QUEUE_DIR);

let h: Harness;
let ctl: RawClient; // the app's own connection: it creates and stops the sessions
const contexts: BrowserContext[] = [];
const sessionNames: string[] = [];
let f: Fixture; // the session of the cases (with the worker pane)

before(async () => {
  h = await startHarness();
  ctl = await rawClient(h);
  f = await createFixture("q");
});
after(async () => {
  ctl?.close();
  await h?.stop();
  // nothing was written outside the harness home: the REAL queue dir is exactly as before
  assert.equal(existsSync(REAL_QUEUE_DIR), realQueueDirBefore, "the real home was touched");
  const files = existsSync(REAL_QUEUE_DIR) ? readdirSync(REAL_QUEUE_DIR) : [];
  for (const n of sessionNames) assert.equal(files.includes(`${n}.jsonl`), false, "the real queue dir was touched");
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- the fixture -----------------------------------------------------------------------------------------------------------

interface Fixture {
  name: string; // the herdr session (the app created it)
  proj: string; // the realpath of the project dir (the team dir of state.json)
  leadPane: string; leadTerminal: string; // the lead pane (the stub pi)
  pane: string; terminal: string; // the worker pane (a pi agent named "backend")
  brief: (task: string) => string; // a brief path that does NOT exist
}

/** The queue dir of the app (its HOME is the harness home): 0700, real path. */
const queueDir = (): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};

/** A new session through the app (its own PATH holds the stub pi) + a worker pane with a pi agent named "backend". */
async function createFixture(tag: string, withWorker = true): Promise<Fixture> {
  const name = throwawayName(tag);
  sessionNames.push(name);
  const proj = realpathSync(h.mkdir(`proj-${tag}`));
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  ctl.send({ t: "session.new", name, cwd: proj });
  await waitUntil(`the session ${name} to be created`, () => ctl.msgs.some((m) => m.t === "session.progress" && m.name === name && m.step === "done"), 120_000);
  await waitUntil(`${name} to run`, () => h.sessionList()[name]?.running === true, 30_000);
  const panes = (JSON.parse(h.herdr(name, "pane", "list")) as { result: { panes: { pane_id: string; terminal_id: string }[] } }).result.panes;
  const lead = panes[0]!;
  const brief = (task: string): string => join(proj, ".herdr-team", "briefs", `${task}.md`);
  if (!withWorker) return { name, proj, leadPane: lead.pane_id, leadTerminal: lead.terminal_id, pane: "", terminal: "", brief };
  const pane = (JSON.parse(h.herdr(name, "pane", "split", lead.pane_id, "--direction", "right", "--no-focus")) as { result: { pane: { pane_id: string } } }).result.pane.pane_id;
  await waitUntil("the shell prompt of the new pane", () => /[$#] ?$/m.test(h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "6")), 30_000);
  const r = spawnSync(h.bin, ["--session", name, "agent", "start", "backend", "--kind", "pi", "--pane", pane, "--timeout", "30000"], { env: cleanEnv(), encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, `the worker agent did not start: ${r.stderr}${r.stdout}`);
  const agents = (JSON.parse(h.herdr(name, "agent", "list")) as { result: { agents: { name: string; pane_id: string; terminal_id: string }[] } }).result.agents;
  const agent = agents.find((a) => a.name === "backend");
  assert.ok(agent !== undefined, "herdr knows the worker agent backend");
  return { name, proj, leadPane: lead.pane_id, leadTerminal: lead.terminal_id, pane: agent.pane_id, terminal: agent.terminal_id, brief };
}

/** The state.json of the team: the panes, the terminal ids and the start time of the worker (the "relaunched" flag). */
function writeState(fx: Fixture, started?: number): void {
  const role: Record<string, unknown> = { pane: fx.pane, terminal: fx.terminal };
  if (started !== undefined) role.started = started;
  const p = join(fx.proj, ".herdr-team", "state.json");
  writeFileSync(p, JSON.stringify({ session: fx.name, dir: fx.proj, prefix: "lead", lead_pane: fx.leadPane, lead_terminal: fx.leadTerminal, roles: { backend: role } }, null, 2));
  chmodSync(p, 0o600);
}

// ---- the planted log -----------------------------------------------------------------------------------------------------

const addLine = (fx: Fixture, id: string, task: string, ts: number): string =>
  JSON.stringify({ t: "add", id, worker: "backend", brief: fx.brief(task), task, dir: fx.proj, by: "lead", ts }) + "\n";
const sentLine = (id: string, ts: number): string => JSON.stringify({ t: "sent", id, ts }) + "\n";
const doneLine = (task: string, ts: number): string => JSON.stringify({ t: "done", task, worker: "backend", by: "worker", ts }) + "\n";

/** The log of the cases: one finished brief, one RUNNING brief (sent, no done), two queued briefs (add only). */
function standardLog(fx: Fixture): { text: string; sentAt: number } {
  const now = Date.now();
  const old = now - 30 * MIN;
  const sentAt = now - 4 * MIN;
  const text = [
    addLine(fx, "aaaa0001", "old-one", old),
    sentLine("aaaa0001", old + MIN),
    doneLine("old-one", old + 2 * MIN),
    addLine(fx, "aaaa0002", "run-one", now - 5 * MIN),
    sentLine("aaaa0002", sentAt),
    addLine(fx, "aaaa0003", "run-two", now - 3 * MIN),
    addLine(fx, "aaaa0004", "run-three", now - 2 * MIN),
  ].join("");
  return { text, sentAt };
}

/** Writes the queue log of the session (0600) and returns the send time of the running brief. */
function plantLog(fx: Fixture, extra = ""): number {
  const log = standardLog(fx);
  const p = join(queueDir(), `${fx.name}.jsonl`);
  writeFileSync(p, log.text + extra, { mode: 0o600 });
  chmodSync(p, 0o600);
  return log.sentAt;
}

// ---- the page --------------------------------------------------------------------------------------------------------------

async function openQueue(fx: Fixture, size = { width: 1100, height: 900 }): Promise<{ page: Page; context: BrowserContext }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(fx.name)}/queue`); // an old bookmark: it redirects to the queue of the room
  await waitUntil("the queue route of the room", async () => (await p.page.evaluate(() => location.hash)) === `#/s/${encodeURIComponent(fx.name)}/room/queue`, 15_000);
  await p.page.getByTestId("room-queue").waitFor({ timeout: 30_000 });
  return { page: p.page, context: p.context };
}
const workerBlock = (page: Page) => page.getByTestId("room-queue-worker-backend");
/** The per-worker block: it sits in the "Automatic queue, by worker" disclosure under the readable rows [lc85]; open it and wait for the block. */
async function showWorker(page: Page): Promise<void> {
  const blocks = page.getByTestId("room-queue-workers");
  await blocks.waitFor({ timeout: 30_000 });
  if ((await blocks.getAttribute("open")) === null) await blocks.locator("summary").click();
  await workerBlock(page).waitFor({ timeout: 30_000 });
}

// ---- the cases --------------------------------------------------------------------------------------------------------------

test("queue (a): the room's queue shows the running brief, the two queued ones and the finished count; the sidebar's Worker queue entry opens it", async () => {
  const sentAt = plantLog(f);
  writeState(f, sentAt - MIN); // a start BEFORE the send: no relaunch warning
  const { page } = await openQueue(f);
  await showWorker(page);
  const text = await workerBlock(page).innerText();
  assert.match(text, /sent \d+ min ago/, `the running brief: ${text}`);
  assert.equal(/waiting for done/.test(text), false, "the age line does not repeat the status");
  assert.match(text, /Kit\s+Backend developer/, `the head shows the persona name and the role: ${text}`);
  assert.match(text, /run-one/, `the running brief: ${text}`);
  assert.match(text, /run-two/, `the queued briefs: ${text}`);
  assert.match(text, /run-three/, `the queued briefs: ${text}`);
  assert.match(text, /added \d+ min ago/, `the age of a queued brief: ${text}`);
  assert.match(text, /finished 1/, `the finished count: ${text}`);
  // the readable rows above the blocks [lc85]: every brief is a row; the queued ones wait
  for (const task of ["run-one", "run-two", "run-three"]) assert.equal(await page.getByTestId(`work-row-backend-${task}`).count(), 1, `a readable row for ${task}`);
  const waiting = await page.getByTestId("work-group-waiting").innerText();
  assert.match(waiting, /run-two/, `a queued brief waits: ${waiting}`);
  assert.match(waiting, /run-three/, `a queued brief waits: ${waiting}`);
  assert.match(waiting, /queued \d+ min ago/, `with its age: ${waiting}`);
  const meta = (await workerBlock(page).locator(".r-q-meta").innerText()).trim();
  assert.match(meta, /^(?:Waiting for input|Unknown|Working|Waiting|Finished|Blocked(?: until \d\d:\d\d)?|Available|Assigned, not started)$/, `the meta is one status word from the card: ${meta}`);
  assert.equal(/\bagent\b/.test(meta), false, "the pane is ok so its text is omitted");
  const headings = await page.locator('[data-testid="room-queue"] h2').allInnerTexts();
  assert.equal(headings.some((t) => /queue/i.test(t)), false, `no second queue heading: ${JSON.stringify(headings)}`);
  assert.equal(await page.locator('[data-testid="room-queue"] h2').count(), await page.locator('[data-testid^="work-group-"] > h2').count(), "the only headings are the work groups'");
  assert.equal(await workerBlock(page).locator(".r-q-list li").count(), 2, "two queued briefs");
  assert.equal(await page.getByTestId("room-queue-relaunched-backend").count(), 0, "no relaunch warning");

  // the chip of the tab strip is gone: the sidebar's Worker queue entry opens the room's own queue
  await page.goto(`${h.url}/#/s/${encodeURIComponent(f.name)}`);
  const entry = page.getByTestId("nav-queue");
  await entry.waitFor({ timeout: 20_000 });
  await entry.click();
  await waitUntil("the queue route of the room", async () => (await page.evaluate(() => location.hash)) === `#/s/${encodeURIComponent(f.name)}/room/queue`, 15_000);
  await page.getByTestId("room-queue").waitFor({ timeout: 20_000 });
  await showWorker(page);
  assert.match(await workerBlock(page).innerText(), /run-one/, "the room's queue shows the same running brief");
});

test("queue (b): a worker started after the brief was sent shows the relaunch warning in the room's queue; started earlier it does not", async () => {
  const sentAt = plantLog(f);
  writeState(f, sentAt + MIN); // the worker was restarted AFTER the send
  const { page } = await openQueue(f);
  const warn = page.getByTestId("room-queue-relaunched-backend");
  await warn.waitFor({ timeout: 30_000 });
  assert.match(await warn.innerText(), /restarted after this brief was sent/, "the warning text");

  writeState(f, sentAt - MIN); // the worker was started BEFORE the send
  await page.reload();
  await page.getByTestId("room-queue").waitFor({ timeout: 20_000 });
  await waitUntil("the warning to be gone", async () => (await page.getByTestId("room-queue-relaunched-backend").count()) === 0, 20_000);
});

test("queue (c): a done appended to the log shows up in the room's queue without a reload", async () => {
  const sentAt = plantLog(f);
  writeState(f, sentAt - MIN);
  const { page } = await openQueue(f);
  await showWorker(page);
  assert.match(await workerBlock(page).innerText(), /sent \d+ min ago/, "the brief is marked as sent");
  const r = appendQueue(queueDir(), f.name, { t: "done", task: "run-one", worker: "backend", by: "worker", ts: Date.now() });
  assert.equal(r, "ok", "the done line was written");
  await waitUntil("the page to show the finished brief", async () => /finished 2/.test(await workerBlock(page).innerText().catch(() => "")), 20_000);
  const text = await workerBlock(page).innerText();
  assert.equal(/sent \d+ min ago/.test(text), false, `the brief is not the running one any more: ${text}`);
});

test("queue (d): a stopped session shows the empty state of the shell, no worker block and no queue entry", async () => {
  const s = await createFixture("stop", false);
  // the lifecycle has a global 2 s cooldown and a per-name lock: the stop is retried until it lands
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && h.sessionList()[s.name]?.running !== false) {
    ctl.send({ t: "session.stop", name: s.name, typedName: s.name });
    await sleep(3000);
  }
  assert.equal(h.sessionList()[s.name]?.running, false, `the session stopped: ${JSON.stringify(ctl.msgs.filter((m) => m.t === "error").slice(-3))}`);
  const p = await openPage(h, true);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/queue`);
  await waitUntil("the stopped session to say so", async () => {
    // a stopped session resolves deterministically to the shell's empty message (no queue of its own)
    if ((await p.page.getByTestId("empty-message").count()) === 0) return false;
    return /is stopped/.test(await p.page.getByTestId("empty-message").innerText());
  }, 60_000);
  assert.equal(await p.page.locator('[data-testid^="room-queue-worker-"]').count(), 0, "no worker block");
  await waitUntil("no Worker queue entry for a stopped session", async () => (await p.page.getByTestId("nav-queue").count()) === 0, 60_000);
});

test("queue (e): a hostile task id and a garbage line are skipped: the room's queue renders and shows no markup", async () => {
  const hostile = JSON.stringify({ t: "add", id: "aaaa0009", worker: "backend", brief: f.brief("bad"), task: "<b>x</b>", dir: f.proj, by: "lead", ts: Date.now() }) + "\n";
  const sentAt = plantLog(f, hostile + "this is not json\n");
  writeState(f, sentAt - MIN);
  const { page } = await openQueue(f);
  await showWorker(page);
  const notes = await page.locator(".r-q-note").allInnerTexts();
  assert.ok(notes.some((n) => /2 unreadable line\(s\) in the queue log were skipped/.test(n)), `the skipped note: ${JSON.stringify(notes)}`);
  assert.equal(await page.locator('[data-testid="room-queue"] .r-work-text b, [data-testid="room-queue"] .r-q-workers b').count(), 0, "no element from the log");
  assert.equal(await page.locator('[data-testid="room-queue"] b').filter({ hasText: /^x$/ }).count(), 0, "the hostile task was not parsed as markup");
  assert.equal((await page.getByTestId("room-queue").innerText()).includes("<b>x</b>"), false, "the hostile task is not shown");
});

test("queue (f): a 390 px phone: the room's queue does not overflow and More takes the phone to the queue", async () => {
  const sentAt = plantLog(f);
  writeState(f, sentAt - MIN);
  const p = await openPage(h, true, { width: 390, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(f.name)}/queue`);
  await p.page.getByTestId("room-queue").waitFor({ timeout: 30_000 });
  await showWorker(p.page);
  const m = await p.page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="room-queue"]')!;
    return { doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }, page: { sw: el.scrollWidth, cw: el.clientWidth } };
  });
  assert.ok(m.doc.sw <= m.doc.cw, `the document overflows: ${JSON.stringify(m)}`);
  assert.ok(m.page.sw <= m.page.cw, `the queue page overflows: ${JSON.stringify(m)}`);
  // [lc67 C1-T6] the queue left the bottom bar: the bar has Team, Chat, Ideas and More; the queue is in the More sheet
  for (const id of ["room-pnav-team", "room-pnav-chat", "room-pnav-ideas"]) {
    const item = p.page.getByTestId(id);
    await item.waitFor({ timeout: 20_000 });
    assert.ok(await item.isVisible(), `${id} is on the bottom bar of a phone`);
  }
  assert.equal(await p.page.getByTestId("room-pnav-queue").count(), 0, "the queue is not in the bottom bar any more");
  // More opens the sheet, and the sheet has the queue [lc85]
  await p.page.getByTestId("drawer-toggle").click();
  await p.page.getByTestId("more-queue").click();
  await waitUntil("the queue route of the room", async () => (await p.page.evaluate(() => location.hash)) === `#/s/${encodeURIComponent(f.name)}/room/queue`, 15_000);
  await p.page.getByTestId("room-queue").waitFor({ timeout: 20_000 });
});

test("queue (g): the room's queue shows no path, no file name and no terminal id", async () => {
  const sentAt = plantLog(f);
  writeState(f, sentAt - MIN);
  const { page } = await openQueue(f);
  await showWorker(page);
  const text = await page.getByTestId("room-queue").innerText();
  for (const s of ["/home", ".jsonl", ".herdr-team", "state.json", f.proj, "term_", f.terminal]) {
    assert.equal(text.includes(s), false, `the page shows "${s}": ${text}`);
  }
});

test("queue (h): mission groups and the Reports list show recorded missions and file names only", async () => {
  const now = Date.now();
  const old = now - 30 * MIN;
  const assign = (hex: string, task: string, title: string, ts: number, mission: string, kind: "task" | "review" = "task"): string =>
    JSON.stringify({ t: "assign", id: hex, task, worker: "backend", from: "lead", by: "lead", kind, title, mission, dir: f.proj, ts }) + "\n";
  const sent = (hex: string, ts: number): string => JSON.stringify({ t: "sent", id: hex, ts }) + "\n";
  const done = (task: string, ts: number, summary: string, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ t: "done", task, worker: "backend", by: "worker", ts, summary, ...extra }) + "\n";
  const extra = [
    assign("bbbb0001", "m-one", "Build the checkout", old, "Checkout launch"),
    sent("bbbb0001", old + MIN),
    done("m-one", old + 2 * MIN, "Checkout is built", { report: "m-one-report.md" }),
    assign("bbbb0002", "m-two", "Review the checkout", old + 3 * MIN, "Checkout launch", "review"),
    sent("bbbb0002", old + 4 * MIN),
    done("m-two", old + 5 * MIN, "Looks good", { verdict: "approved", report: "m-two-report.md" }),
    assign("bbbb0003", "m-three", "Write the notes", old + 6 * MIN, "Docs refresh"),
    sent("bbbb0003", old + 7 * MIN),
    done("m-three", old + 8 * MIN, "Notes are written"),
  ].join("");
  const sentAt = plantLog(f, extra);
  writeState(f, sentAt - MIN);
  const { page } = await openQueue(f);
  const missions = page.getByTestId("work-mission");
  await waitUntil("two mission groups", async () => (await missions.count()) === 2, 20_000);
  const checkout = missions.filter({ hasText: "Checkout launch" });
  const docs = missions.filter({ hasText: "Docs refresh" });
  assert.equal(await checkout.count(), 1, "one group per exact mission label");
  assert.equal(await docs.count(), 1, "one group per exact mission label");
  assert.equal(await checkout.getAttribute("open"), null, "a mission group starts closed");
  assert.match(await checkout.locator("summary").innerText(), /2 recorded assignments done/, "the mission counts its done assignments, never a percent");
  assert.match(await docs.locator("summary").innerText(), /1 recorded assignment done/, "singular for one");
  await checkout.locator("summary").click();
  assert.match(await checkout.innerText(), /Build the checkout/, "the opened mission lists its finished task");
  assert.match(await checkout.innerText(), /Review the checkout/, "both done assignments of the mission are listed");

  const reportsBtn = page.getByTestId("queue-filter-reports");
  assert.match((await reportsBtn.innerText()).trim(), /^Reports\s+2$/, "the Reports toggle counts the recorded reports");
  await reportsBtn.click();
  await waitUntil("the reports list", async () => (await page.getByTestId("queue-reports").count()) === 1, 10_000);
  assert.equal(await reportsBtn.getAttribute("aria-pressed"), "true", "Reports is the active view");
  const reports = page.getByTestId("queue-reports");
  assert.match(await reports.innerText(), /File names only: open them on the server\./, "the list says it shows names only");
  const rows = reports.locator('[data-testid^="report-row-"]');
  await waitUntil("two report rows", async () => (await rows.count()) === 2, 10_000);
  const texts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
  assert.match(texts[0]!, /Review the checkout/, "newest finished report first");
  assert.match(texts[0]!, /Kit · Approved/, "the reviewer's verdict is shown");
  assert.match(texts[0]!, /m-two-report\.md/, "the report file name is shown");
  assert.match(texts[1]!, /Build the checkout/, "the older report follows");
  assert.match(texts[1]!, /m-one-report\.md/, "the older report file name is shown");
  assert.equal((await reports.innerText()).includes("Checkout is built"), false, "no report content is shown");
  await page.getByTestId("queue-filter-work").click();
  await waitUntil("the work view again", async () => (await page.getByTestId("queue-reports").count()) === 0, 10_000);
  assert.equal(await page.getByTestId("queue-filter-work").getAttribute("aria-pressed"), "true", "Work is the active view again");
});
