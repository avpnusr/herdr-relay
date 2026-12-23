// E2E of what replaced the strips of the Team Room [lc62 D5, lc76]: the handoffs in "Live collaboration", a declared wait, and the room's own queue screen.
//
// THE FIXTURE (copied from tests/e2e/room.test.ts; the harness and every other test stay untouched): a throwaway herdr session (h.newSession) with agent panes that run a
// FAKE pi (a symlink named `pi` to `cat`, started by its full path, so the foreground process is named `pi`: herdr drops every report of a pane without such a process).
// The agent is NAMED with `herdr agent rename` (the name is the role in the room) and its state is reported with the official source `herdr:pi` (the only source that may carry a
// pi session path). The planted session file lives under the app's own sessions root (<HOME>/.pi/agent/sessions): the root must be 0700 and inside the home, the file 0600 and a
// plain `.jsonl` (the reader's rules). "done" = working, then idle, then working and idle again: herdr suppresses the FIRST completion of a pane that just started an agent.
//
// THE PLANTING: the QUEUE LOG (<h.home>/.local/share/herdr-webui/queue/<session>.jsonl, 0600) in the real line format (src/shared/queue.ts) + the TEAM file (state.json) the queue view reads.
//
// The room is a route of the shell [lc63 T6]: there is no UI mode any more, `hw.ui` is ignored and nothing writes it.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, sleep, startHarness, waitTabKnown, waitUntil, type E2EPage, type Harness, type Problems, type RawClient, type Throwaway, PREFIX } from "./harness.ts";
import { encodeQueueEvent, type QueueEvent } from "../../src/shared/queue.ts";
import { panel, rows } from "./roomcollabfixture.ts";

let h: Harness;
let PI: string; // the fake pi (a symlink named `pi` to `cat`)
let ctl: RawClient; // the app's own connection: the settings put below
before(async () => {
  h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-roomstrips-${process.pid}.json`) } });
  PI = join(h.mkdir("strips-bin"), "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
  ctl = await rawClient(h);
  // the quota guard is ON by default (97 %) and would always show a row in the usage card: the calm card of case (6) needs it off
  ctl.send({ t: "settings.sub" });
  await waitUntil("the settings", () => ctl.msgs.some((m) => m.t === "settings"), 15_000);
  ctl.send({ t: "settings.put", key: "quotaGuard", value: { on: false, percent: 97 } });
  await waitUntil("the quota guard to be off", () => ctl.msgs.some((m) => m.t === "settings" && /"quotaGuard":\{"on":false/.test(JSON.stringify(m))), 15_000);
});
after(async () => { ctl?.close(); await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the agent fixture (copied from room.test.ts) ----------------------------------------------------------------------------------

type State = "working" | "done" | "blocked" | "base";
interface Agent { pane: string; tab: string; terminal: string; file: string }

/** A pi session file (JSONL) under the app's sessions root inside the harness home: the root 0700 and inside the home, the file 0600 and a plain `.jsonl`. */
const sessionFile = (dir: string, name: string, content: string): string => {
  const root = join(h.home, ".pi", "agent", "sessions");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const d = join(root, dir);
  mkdirSync(d, { recursive: true, mode: 0o700 });
  const file = join(d, name);
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
};
const iso = (): string => new Date().toISOString();
/** An assistant turn: it IS the last spoken text (the room's hero shows its question). */
const assistantLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: iso(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

// herdr keeps one seq per (pane, source) and ignores a report whose seq is not FRESH: one counter for the whole file is monotonic per pane too.
let seq = 100;
/** Plants the session path: only `report-agent-session` can, and only the official source `herdr:pi` may carry a path. */
const plant = (t: Throwaway, pane: string, file: string): string =>
  t.herdr("pane", "report-agent-session", pane, "--source", "herdr:pi", "--agent", "pi", "--seq", String(seq++), "--session-start-source", "startup", "--agent-session-path", file);
/** A state report that KEEPS the planted path (without the path the plant is wiped). */
const mark = (t: Throwaway, pane: string, state: "working" | "idle" | "blocked", file: string): string =>
  t.herdr("pane", "report-agent", pane, "--source", "herdr:pi", "--agent", "pi", "--state", state, "--seq", String(seq++), "--agent-session-path", file);

/** herdr's own test: is a process named `pi` in the pane's foreground? Read from /proc, not from the app. */
const foregroundIsPi = (t: Throwaway, pane: string): boolean => {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
  } catch { return false; }
};

/** What the app's hub says about a pane (a raw client follows the same tree), waiting until `pane` has `status` (and the name). */
async function waitStatus(t: Throwaway, pane: string, status: string, name?: string): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    await waitUntil(`the tree to show ${pane} as ${status}${name === undefined ? "" : ` named ${name}`}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string; agentName?: string }> } } | undefined;
      const p = m?.tree?.panes?.[pane];
      return p?.status === status && (name === undefined || p.agentName === name);
    }, 20_000);
  } finally { c.close(); }
}

/** A new tab with one agent pane: the fake pi in the foreground, the pi session file planted, the agent named, the state reported. */
/** The agent status of a pane as herdr sees it (the truth, without the app's lag). */
const agentStatus = (t: Throwaway, pane: string): string | undefined => {
  const panes = (JSON.parse(t.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } }).result.panes;
  return panes.find((p) => p.pane_id === pane)?.agent_status;
};

/** Waits until the app's tree shows the pane in one of the statuses (herdr has more than one way to be idle). */
async function waitStatusIn(t: Throwaway, pane: string, statuses: string[], name?: string): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    await waitUntil(`the tree to show ${pane} as ${statuses.join(" or ")}${name === undefined ? "" : ` named ${name}`}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string; agentName?: string }> } } | undefined;
      const p = m?.tree?.panes?.[pane];
      return p?.status !== undefined && statuses.includes(p.status) && (name === undefined || p.agentName === name);
    }, 20_000);
  } finally { c.close(); }
}

/** The base of an agent pane: herdr drops the reports of a pane whose agent process it has not detected yet, so the report is repeated until the pane is an agent.
 *  ONLY "idle": a "working" report would stamp the work time of the pane in the app's hub, and the server drops a declared wait whose worker worked after it (case 3). */
async function baseAgent(t: Throwaway, pane: string, file: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    mark(t, pane, "idle", file);
    const s = agentStatus(t, pane);
    if (s === "idle" || s === "done") return; // the reports landed
    await sleep(150);
  }
  throw new Error(`the pane ${pane} never became an agent`);
}

/** Drives the pane to the wanted status: the app must see the working state (it stamps the age of a pane on the change), and herdr swallows a completion now and then (it suppresses the first one of a fresh agent), so the cycle is repeated until the status shows. */
async function drive(t: Throwaway, pane: string, file: string, want: "working" | "blocked" | "done", name?: string): Promise<void> {
  if (want === "blocked") { mark(t, pane, "blocked", file); await waitStatus(t, pane, "blocked", name); return; }
  for (let attempt = 0; attempt < 8; attempt++) {
    mark(t, pane, "working", file);
    await waitStatus(t, pane, "working", name);
    if (want === "working") return;
    mark(t, pane, "idle", file);
    await sleep(200);
    if (agentStatus(t, pane) === "done") { await waitStatus(t, pane, "done", name); return; }
  }
  await waitStatus(t, pane, want, name);
}

async function agentPane(t: Throwaway, label: string, name: string, state: State, text: string): Promise<Agent> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.herdr("pane", "run", fx.pane, `${PI} -v`);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  const file = sessionFile(label, `${label}.jsonl`, assistantLine(text));
  plant(t, fx.pane, file);
  await baseAgent(t, fx.pane, file);
  // the app learns the pane AFTER the base: the base must not look like the start of a work (a wait row needs a pane that never worked)
  await waitTabKnown(h, t.name, fx.tab);
  await waitStatusIn(t, fx.pane, ["idle", "done"]);
  await waitUntil(`herdr to know the agent of ${fx.pane}`, () => {
    const agents = (JSON.parse(t.herdr("agent", "list")) as { result: { agents: { pane_id: string }[] } }).result.agents;
    return agents.some((a) => a.pane_id === fx.pane);
  }, 15_000);
  t.herdr("agent", "rename", fx.pane, name); // the name is the role in the room
  await waitStatusIn(t, fx.pane, ["idle", "done"], name);
  if (state !== "base") await drive(t, fx.pane, file, state, name);
  const panes = (JSON.parse(t.herdr("pane", "list")) as { result: { panes: { pane_id: string; terminal_id: string }[] } }).result.panes;
  return { ...fx, terminal: panes.find((p) => p.pane_id === fx.pane)?.terminal_id ?? "", file };
}

// ---- the queue fixture (the log of the session + the team file) ------------------------------------------------------------------

/** The queue dir of the app (its HOME is the harness home): 0700. */
const queueDir = (): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};
/** The project dir of the session: the team dir (the queue log's `dir`); the team file lives in its `.herdr-team`. */
const projectDir = (tag: string): string => {
  const d = realpathSync(h.mkdir(`proj-${tag}`));
  mkdirSync(join(d, ".herdr-team"), { recursive: true, mode: 0o700 });
  return d;
};
/** Writes the queue log of the session (0600): the planted lines are the whole log. */
const plantQueue = (t: Throwaway, events: readonly QueueEvent[]): void => {
  const p = join(queueDir(), `${t.name}.jsonl`);
  writeFileSync(p, events.map((e) => encodeQueueEvent(e)).join(""), { mode: 0o600 });
  chmodSync(p, 0o600);
};
/** The team file the queue view reads: the panes of the roles and the start time of the worker (the relaunch rule). */
const plantTeam = (proj: string, session: string, lead: Agent, roles: Record<string, { pane: string; terminal: string; started?: number }>): void => {
  const p = join(proj, ".herdr-team", "state.json");
  writeFileSync(p, JSON.stringify({
    session, dir: proj, prefix: "lead", lead_pane: lead.pane, lead_terminal: lead.terminal,
    roles: Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, v])),
  }, null, 2), { mode: 0o600 });
  chmodSync(p, 0o600);
};

/** One entry of the queue log: added and sent (the running one) or added, sent and done (a finished one). */
const entry = (id: string, worker: string, task: string, dir: string, ts: number, done = false): QueueEvent[] => [
  { t: "add", id, worker, brief: `${dir}/briefs/${task}.md`, task, dir, by: "lead", ts },
  { t: "sent", id, ts: ts + 1000 },
  ...(done ? [{ t: "done", task, worker, by: "worker", ts: ts + 2000 } as QueueEvent] : []),
];

// ---- the page -----------------------------------------------------------------------------------------------------------------------

/** A context of the app (the room is a route of the shell now, there is no UI preference any more [lc63 T6]). */
async function openWith(size = { width: 1440, height: 900 }): Promise<E2EPage> {
  const state = await h.storageState();
  const context = await h.browser.newContext({ viewport: size, storageState: state });
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const blocked = await guardStreams(context);
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  return { page, context, problems, blocked };
}

const roomUrl = (t: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/room`;
const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);
/** The sentences of the rows of "Live collaboration", in the order of the DOM. */
const rowTexts = async (page: Page): Promise<string[]> => (await rows(page).locator(".r-co-text").allTextContents()).map((x) => x.trim());
/** The strips of the old room [lc62] are gone [lc76]: the handoffs live in the panel, the usage in the top bar. */
const noStrips = async (page: Page): Promise<void> => {
  for (const id of ["room-handoffs", "room-usage", "room-timeline-toggle"]) assert.equal(await page.getByTestId(id).count(), 0, `${id} is gone`);
};

// ---- 1: the handoffs from the queue log ------------------------------------------------------------------------------------------

test("roomstrips (1): the queue log shows in Live collaboration; the room has no handoff strip and no usage card", async () => {
  const t = await h.newSession();
  await agentPane(t, "s1-lead", "lead", "working", "S1: the lead works");
  await agentPane(t, "s1-backend", "backend", "working", "S1: the backend works");
  const dir = projectDir("s1");
  plantQueue(t, entry("bbbb0002", "backend", "run-one", dir, Date.now() - 30_000));
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await panel(page).waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the running handoff", async () => (await rowTexts(page)).some((x) => x.includes("run-one")), 30_000);
  await noStrips(page);
});

// ---- 3: a declared wait -------------------------------------------------------------------------------------------------------------

test("roomstrips (3): a declared wait is a row and it is gone when the pane works", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "s3-lead", "lead", "working", "S3: the lead works");
  // the worker keeps the state of its base: a pane that worked would drop the wait (the server rule)
  const worker = await agentPane(t, "s3-backend", "backend", "base", "S3: the backend waits");
  const dir = projectDir("s3");
  const ts = Date.now() - 120_000; // older than the 30 s grace: the wait is live while the pane does not work
  plantTeam(dir, t.name, lead, { backend: { pane: worker.pane, terminal: worker.terminal, started: ts - 60_000 } });
  plantQueue(t, [{ t: "wait", worker: "backend", on: "lead", text: "need the api shape", dir, by: "lead", ts }]);
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await panel(page).waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the wait row", async () => (await rowTexts(page)).some((x) => x.includes("waits for")), 30_000);
  const waitRow = (await rowTexts(page)).find((x) => x.includes("waits for"))!;
  assert.equal(waitRow, "Kit waits for Milo: need the api shape", `the wait row is exact (${JSON.stringify(waitRow)})`);
  // [lc90] the waiting agent is a roster tile: one-word chip, no task box; the row above and the drawer carry the reason
  const card = page.getByTestId(`room-card-${worker.pane}`);
  await card.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the wait chip on the tile", async () => (await card.locator(".r-chip").innerText()).includes("Waiting"), 30_000);
  assert.equal(await page.locator(".r-tile").filter({ has: card }).count(), 1, "the waiting agent is a roster tile");
  assert.equal((await card.locator(".r-chip").innerText()).trim(), "Waiting", "one word: the drawer and Live collaboration name who is waited on");
  assert.equal(await card.getByTestId("card-task").count(), 0, "a roster tile has no task box");
  await card.click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the wait in the drawer", async () => (await drawer.innerText()).includes("need the api shape"), 20_000);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "detached", timeout: 10_000 });
  // the pane works: the wait is over (the grace is 30 s, the wait is older)
  mark(t, worker.pane, "working", worker.file);
  await waitStatus(t, worker.pane, "working", "backend");
  await waitUntil("the wait to be gone", async () => !(await rowTexts(page)).some((x) => x.includes("waits for")), 45_000);
});

// ---- 5: no handoffs ------------------------------------------------------------------------------

test("roomstrips (5): a session without handoffs shows no collaboration panel and no banner", async () => {
  const t = await h.newSession();
  await agentPane(t, "s5-lead", "lead", "working", "S5: the lead works");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-now").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await page.locator(".shell .banner").count(), 0, "no error banner in the shell");
  assert.equal(await panel(page).count(), 0, "no panel without a handoff");
  await noStrips(page);
});

// ---- 7: the room's own queue screen -------------------------------------------------------------------------------------------------

test("roomstrips (7): the queue screen stays in the room and shows the running task", async () => {
  const t = await h.newSession();
  await agentPane(t, "s7-lead", "lead", "working", "S7: the lead works");
  await agentPane(t, "s7-backend", "backend", "working", "S7: the backend works");
  const dir = projectDir("s7");
  plantQueue(t, entry("ffff0001", "backend", "run-one", dir, Date.now() - 30_000));
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  const nav = page.getByTestId("nav-queue");
  await nav.waitFor({ state: "visible", timeout: 20_000 });
  await nav.click();
  await waitUntil("the queue route of the room", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room/queue`, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 1, "the room page is still mounted");
  const blocks = page.getByTestId("room-queue-workers");
  await blocks.waitFor({ state: "visible", timeout: 30_000 });
  const worker = page.getByTestId("room-queue-worker-backend");
  if ((await blocks.getAttribute("open")) === null) await blocks.locator("summary").click();
  await worker.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the running task", async () => (await worker.innerText()).includes("run-one"), 20_000);
  assert.match(await worker.innerText(), /run-one/, "the running task is shown");
  // the open count in the sidebar (the one sidebar of the shell)
  assert.equal((await page.getByTestId("nav-queue-count").innerText()).trim(), "1", "the sidebar counts the open task");
  // back to the room
  await page.goBack();
  await waitUntil("the room route again", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 1, "the room is back");
  // the old queue route is the room's queue now
  const q = await openWith();
  await q.page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}/queue`);
  await waitUntil("the room's queue route", async () => (await hash(q.page)) === `#/s/${encodeURIComponent(t.name)}/room/queue`, 15_000);
  await q.page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await q.page.getByTestId("room-page").count(), 1, "the queue is a view of the room");
});

// ---- 8: the reduced motion -------------------------------------------------------------------------

test("roomstrips (8): with the reduced motion nothing animates: not the avatar, not the new dot", async () => {
  const t = await h.newSession();
  await agentPane(t, "s8-lead", "lead", "working", "S8: the lead works");
  const dir = projectDir("s8");
  const { page } = await openWith();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(roomUrl(t));
  // [lc69 T5] the avatar of a card is the layered root now (a span): the selector takes any `.r-av` and the animation count needs the subtree
  const avatar = page.locator("[data-testid^='room-card-'] .r-av").first();
  await avatar.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await avatar.evaluate((el) => el.getAnimations({ subtree: true }).length), 0, "the avatar does not animate");
  // a new handoff: the dot of the new row plays once (without the reduced motion it would animate)
  plantQueue(t, entry("aaaa1111", "backend", "run-one", dir, Date.now() - 1000));
  await waitUntil("the new handoff row", async () => (await rowTexts(page)).some((x) => x.includes("run-one")), 30_000);
  const fresh = rows(page).filter({ hasText: "run-one" });
  assert.ok(((await fresh.getAttribute("class")) ?? "").includes("is-new"), "the row is the new one");
  assert.equal(await fresh.locator(".r-ho-pk").evaluate((el) => el.getAnimations().length), 0, "the new dot does not animate");
});
