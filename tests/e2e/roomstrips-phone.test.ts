// E2E of the strips of the Team Room on a phone (390 px) [lc62 D5].
// The fixture and the plantings are COPIED from tests/e2e/roomstrips.test.ts (that file and the harness are not edited).
// The phone of the room: the bottom nav opens the room's own queue screen; the handoffs (Live collaboration since lc76) fit the width.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, sleep, startHarness, waitTabKnown, waitUntil, type E2EPage, type Harness, type Problems, type Throwaway } from "./harness.ts";
import { encodeQueueEvent, type QueueEvent } from "../../src/shared/queue.ts";

let h: Harness;
let PI: string; // the fake pi (a symlink named `pi` to `cat`)
before(async () => {
  h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-roomstrips-phone-${process.pid}.json`) } });
  PI = join(h.mkdir("strips-phone-bin"), "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the agent fixture (copied from roomstrips.test.ts) ---------------------------------------------------------------------------

type State = "working" | "done" | "blocked" | "base";
interface Agent { pane: string; tab: string; terminal: string; file: string }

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
const assistantLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: iso(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

let seq = 100;
const plant = (t: Throwaway, pane: string, file: string): string =>
  t.herdr("pane", "report-agent-session", pane, "--source", "herdr:pi", "--agent", "pi", "--seq", String(seq++), "--session-start-source", "startup", "--agent-session-path", file);
const mark = (t: Throwaway, pane: string, state: "working" | "idle" | "blocked", file: string): string =>
  t.herdr("pane", "report-agent", pane, "--source", "herdr:pi", "--agent", "pi", "--state", state, "--seq", String(seq++), "--agent-session-path", file);
const foregroundIsPi = (t: Throwaway, pane: string): boolean => {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
  } catch { return false; }
};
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

/** The base of an agent pane: herdr drops the reports of a pane whose agent process it has not detected yet, so the cycle is repeated until the pane is an agent. */
async function baseAgent(t: Throwaway, pane: string, file: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    mark(t, pane, "working", file);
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

// ---- the queue fixture (copied) -----------------------------------------------------------------------------------------------------

const queueDir = (): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};
const projectDir = (tag: string): string => {
  const d = realpathSync(h.mkdir(`proj-${tag}`));
  mkdirSync(join(d, ".herdr-team"), { recursive: true, mode: 0o700 });
  return d;
};
const plantQueue = (t: Throwaway, events: readonly QueueEvent[]): void => {
  const p = join(queueDir(), `${t.name}.jsonl`);
  writeFileSync(p, events.map((e) => encodeQueueEvent(e)).join(""), { mode: 0o600 });
  chmodSync(p, 0o600);
};
const entry = (id: string, worker: string, task: string, dir: string, ts: number, done = false): QueueEvent[] => [
  { t: "add", id, worker, brief: `${dir}/briefs/${task}.md`, task, dir, by: "lead", ts },
  { t: "sent", id, ts: ts + 1000 },
  ...(done ? [{ t: "done", task, worker, by: "worker", ts: ts + 2000 } as QueueEvent] : []),
];

// ---- the page -----------------------------------------------------------------------------------------------------------------------

async function openWith(size = { width: 390, height: 800 }): Promise<E2EPage> {
  const state = await h.storageState();
  const context = await h.browser.newContext({ viewport: size, hasTouch: true, storageState: state });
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
const noOverflow = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const rectOf = (page: Page, testid: string): Promise<{ top: number; bottom: number; left: number; right: number; width: number; height: number }> =>
  page.getByTestId(testid).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; });

// ---- 1: the phone nav opens the room's own queue ------------------------------------------------------------------------------------

test("phone strips (1): More carries the queue's badge and opens the sheet with the queue", async () => {
  const t = await h.newSession();
  await agentPane(t, "p1-lead", "lead", "working", "P1: the lead works");
  await agentPane(t, "p1-backend", "backend", "working", "P1: the backend works");
  const dir = projectDir("p1");
  plantQueue(t, entry("99990001", "backend", "run-one", dir, Date.now() - 30_000));
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  // [lc67 C1-T6] the queue left the bottom bar: More carries its badge, the queue itself is in the More sheet [lc85]
  const badge = page.getByTestId("room-pnav-more-count");
  await badge.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await badge.innerText()).trim(), "1", "the badge counts the open task");
  await page.getByTestId("drawer-toggle").click();
  const queueTile = page.getByTestId("more-queue");
  await queueTile.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal((await queueTile.locator(".side-bdg").innerText()).trim(), "1", "the sheet's queue entry counts the open task too");
  await queueTile.click();
  await waitUntil("the queue route of the room", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room/queue`, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 1, "the room page is still mounted");
  const blocks = page.getByTestId("room-queue-workers");
  await blocks.waitFor({ state: "visible", timeout: 30_000 });
  if ((await blocks.getAttribute("open")) === null) await blocks.locator("summary").click();
  const worker = page.getByTestId("room-queue-worker-backend");
  await worker.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the running task", async () => (await worker.innerText()).includes("run-one"), 20_000);
});

// ---- 2: the handoffs fit the phone and can be read above the nav ------------------------------------------------------------------

test("phone strips (2): the handoffs fit the width, can be scrolled above the nav, and there is no strip left", async () => {
  const t = await h.newSession();
  await agentPane(t, "p2-lead", "lead", "working", "P2: the lead works");
  await agentPane(t, "p2-backend", "backend", "working", "P2: the backend works");
  const dir = projectDir("p2");
  const now = Date.now();
  plantQueue(t, [
    ...entry("88880001", "backend", "done-1", dir, now - 120_000, true),
    ...entry("88880002", "frontend", "done-2", dir, now - 60_000, true),
    ...entry("88880003", "backend", "run-one", dir, now - 30_000),
  ]);
  const { page } = await openWith({ width: 390, height: 800 });
  await page.goto(roomUrl(t));
  const panel = page.getByTestId("room-collab");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await noOverflow(page), true, "no horizontal overflow with the panel");
  for (const id of ["room-handoffs", "room-usage"]) assert.equal(await page.getByTestId(id).count(), 0, `${id} is gone`);
  // the room's main column is the scroller, not the window: its end is above the nav
  const nav = await rectOf(page, "room-phone-nav");
  await page.evaluate(() => { const m = document.querySelector(".r-main") as HTMLElement; m.scrollTop = m.scrollHeight; });
  await panel.getByTestId("room-collab-more").evaluate((el) => el.scrollIntoView({ block: "center" }));
  const more = await rectOf(page, "room-collab-more");
  assert.ok(more.bottom <= nav.top + 1, `the link to the rest is above the nav (${more.bottom} <= ${nav.top})`);
});
