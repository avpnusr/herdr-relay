// E2E of the Team Room's Message action [lc62 M1t]: every agent that can be messaged gets a Message button, the room can message the lead and a working
// pi worker, the text arrives in the pane and the toast says who it went to.
// THE FIXTURE is COPIED from tests/e2e/room.test.ts (that file and the harness stay untouched): a throwaway herdr session with agent panes that run a FAKE pi
// (a symlink named `pi` to `cat`, started by its full path: herdr drops every report of a pane without such a process). The agent is NAMED with
// `herdr agent rename` (the name is the role in the room) and its state is reported with the official source `herdr:pi`.
// THE ROOM IS A ROUTE OF THE SHELL [lc63 T6]: there is no UI mode any more, the room is the home of a session and `hw.ui` is ignored.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, sleep, startHarness, waitTabKnown, waitUntil, type E2EPage, type Harness, type Problems, type Throwaway } from "./harness.ts";

let h: Harness;
let PI: string; // the fake pi (a symlink named `pi` to `cat`)
let CLAUDE: string; // the fake claude (a symlink named `claude` to `cat`)
before(async () => {
  h = await startHarness();
  const dir = h.mkdir("msg-bin");
  PI = join(dir, "pi");
  CLAUDE = join(dir, "claude");
  const cat = spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(cat, PI);
  symlinkSync(cat, CLAUDE);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the agent fixture (copied from room.test.ts) ---------------------------------------------------------------------------

type State = "working" | "done" | "blocked" | "base";
interface Agent { pane: string; tab: string }

/** A pi session file (JSONL) under the app's sessions root inside the harness home: the root 0700 and inside the home, the file 0600 and a plain `.jsonl`. */
const sessionFile = (name: string, content: string): string => {
  const root = join(h.home, ".pi", "agent", "sessions");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const file = join(root, name);
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
};
const iso = (): string => new Date().toISOString();
/** An assistant turn: it IS the last spoken text (the room's hero shows its question). */
const assistantLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: iso(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

let seq = 100;
/** Plants the session path: only `report-agent-session` can, and only the official source `herdr:pi` may carry a path. */
const plant = (t: Throwaway, pane: string, file: string): string =>
  t.herdr("pane", "report-agent-session", pane, "--source", "herdr:pi", "--agent", "pi", "--seq", String(seq++), "--session-start-source", "startup", "--agent-session-path", file);
/** A state report that KEEPS the planted path (without the path the plant is wiped). */
const mark = (t: Throwaway, pane: string, state: "working" | "idle" | "blocked", file: string): string =>
  t.herdr("pane", "report-agent", pane, "--source", "herdr:pi", "--agent", "pi", "--state", state, "--seq", String(seq++), "--agent-session-path", file);

/** Is a process named `kind` in the pane's foreground? Read from /proc, not from the app. */
const foregroundIs = (t: Throwaway, pane: string, kind: string): boolean => {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === kind);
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

/** A new tab with one pi agent pane: the fake pi in the foreground, the pi session file planted, the agent named, the state reported. */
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
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIs(t, fx.pane, "pi"), 15_000);
  const file = sessionFile(`${label}.jsonl`, assistantLine(text));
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
  return fx;
}

/** A NEW agent kind (a claude): the foreground is named `claude`, the report carries the kind, no pi session is planted (it needs none). */
async function otherAgentPane(t: Throwaway, label: string, name: string, kind: string, state: State): Promise<Agent> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.herdr("pane", "run", fx.pane, `${CLAUDE} -v`);
  await waitUntil(`a process named ${kind} in the foreground of ${fx.pane}`, () => foregroundIs(t, fx.pane, kind), 15_000);
  await waitTabKnown(h, t.name, fx.tab);
  t.herdr("pane", "report-agent", fx.pane, "--source", "e2e-msg", "--agent", kind, "--state", state, "--seq", String(seq++));
  await waitStatus(t, fx.pane, state);
  await waitUntil(`herdr to know the agent of ${fx.pane}`, () => {
    const agents = (JSON.parse(t.herdr("agent", "list")) as { result: { agents: { pane_id: string }[] } }).result.agents;
    return agents.some((a) => a.pane_id === fx.pane);
  }, 15_000);
  t.herdr("agent", "rename", fx.pane, name);
  await waitStatus(t, fx.pane, state, name);
  return fx;
}

/** The visible screen of a pane (the fake pi echoes what it receives). */
const paneScreen = (t: Throwaway, pane: string): string => t.herdr("pane", "read", pane, "--source", "visible", "--lines", "20");

/** One login may send 1 prompt per 1.5 s and 6 per minute (refusals included): pace() waits for a free slot and books it. */
const stamps: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 62_000) stamps.shift();
    if (stamps.length < 6 && now - (stamps.at(-1) ?? 0) >= 1800) break;
    await sleep(250);
  }
  stamps.push(Date.now());
}

// ---- the page -------------------------------------------------------------------------------------------------------------------

async function openWith(size = { width: 1440, height: 900 }): Promise<E2EPage> {
  const state = await h.storageState();
  const context = await h.browser.newContext({ viewport: size, hasTouch: size.width < 500, storageState: state });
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
const cardOf = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
const msgBtn = (page: Page, pane: string) => page.getByTestId(`room-card-message-${pane}`);

// ---- 1: the Message buttons -----------------------------------------------------------------------------------------------------

test("message (1): every agent that can be messaged has a Message button, a blocked one has none", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "m1-lead", "lead", "done", "M1: the lead is done");
  const backend = await agentPane(t, "m1-backend", "backend", "working", "M1: the backend works");
  const blocked = await agentPane(t, "m1-blocked", "frontend", "blocked", "M1: the frontend waits");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("three agent cards", async () => (await page.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])').count()) === 3, 20_000);
  for (const a of [lead, backend]) {
    await msgBtn(page, a.pane).waitFor({ state: "visible", timeout: 20_000 });
    assert.equal(await msgBtn(page, a.pane).count(), 1, `the Message button of ${a.pane}`);
  }
  assert.equal(await msgBtn(page, blocked.pane).count(), 0, "a blocked agent has no Message button");
  // the blocked card is really there (the button is missing, not the card)
  assert.equal(await cardOf(page, blocked.pane).count(), 1, "the blocked card is shown");
});

// ---- 2: the calm hero messages the lead ------------------------------------------------------------------------------------------

test("message (2): the calm hero's Message opens the composer of the lead, the text arrives and the toast says who it went to", async () => {
  const t = await h.newSession();
  // a working lead needs nothing of you: the calm hero (a DONE lead would ask you its question instead)
  const lead = await agentPane(t, "m2-lead", "lead", "working", "M2: the lead waits");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-briefing").waitFor({ state: "visible", timeout: 20_000 });
  const heroBtn = page.getByTestId("room-hero-message-lead");
  await heroBtn.waitFor({ state: "visible", timeout: 20_000 });
  await heroBtn.click();
  // a desktop: the drawer with its composer
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  const field = page.getByTestId("room-hero-reply");
  await field.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await field.getAttribute("aria-label"), "Prompt for Milo", "the composer belongs to the lead");
  await field.fill("hello");
  await pace();
  await page.getByTestId("room-hero-send").click();
  await waitUntil("the toast", async () => (await page.getByTestId("room-toast").count()) === 1, 20_000);
  assert.match(await page.getByTestId("room-toast").innerText(), /^Sent to Milo/, "the toast names the lead");
  await waitUntil("the text in the pane", () => paneScreen(t, lead.pane).includes("hello"), 20_000);
});

// ---- 3: a working pi worker ------------------------------------------------------------------------------------------------------

test("message (3): a message to a working pi worker is delivered and the hint says it is read after the current step", async () => {
  const t = await h.newSession();
  const backend = await agentPane(t, "m3-backend", "backend", "working", "M3: the backend works");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await cardOf(page, backend.pane).waitFor({ state: "visible", timeout: 20_000 });
  await msgBtn(page, backend.pane).click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  const hint = page.getByTestId("reply-working");
  await hint.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await hint.innerText(), /Kit is working\. Your message is queued and read after its current step\./, "the hint is neutral and says when it is read");
  const field = page.getByTestId("room-hero-reply");
  await field.fill("hello worker");
  await pace();
  await page.getByTestId("room-hero-send").click();
  await waitUntil("the text in the pane", () => paneScreen(t, backend.pane).includes("hello worker"), 20_000);
  await waitUntil("the toast", async () => (await page.getByTestId("room-toast").count()) === 1, 20_000);
  assert.match(await page.getByTestId("room-toast").innerText(), /^Sent to Kit/, "the toast names the worker");
});

// ---- 4: a working agent of another kind -------------------------------------------------------------------------------------------

test("message (4): a working agent that is not pi has no Message button", async () => {
  const t = await h.newSession();
  const other = await otherAgentPane(t, "m4-claude", "mystery-worker", "claude", "working");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await cardOf(page, other.pane).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await msgBtn(page, other.pane).count(), 0, "a working claude has no Message button");
  assert.equal(await page.getByTestId("room-hero-message-lead").count(), 0, "the calm hero has no Message button without a lead");
});

// ---- 5: the phone sheet -----------------------------------------------------------------------------------------------------------

test("message (5): on a phone the Message button opens the drawer of the agent and the text arrives", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "m5-lead", "lead", "done", "M5: the lead is done");
  const { page } = await openWith({ width: 390, height: 800 });
  await page.goto(roomUrl(t));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  await msgBtn(page, lead.pane).waitFor({ state: "visible", timeout: 20_000 });
  await msgBtn(page, lead.pane).click();
  // [lc74 T9b] the phone shows the drawer of the agent (full screen), the chat sheet is gone
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  const field = page.getByTestId("room-hero-reply");
  await field.waitFor({ state: "visible", timeout: 20_000 });
  await field.fill("hello phone");
  await pace();
  await page.getByTestId("room-hero-send").click();
  await waitUntil("the text in the pane", () => paneScreen(t, lead.pane).includes("hello phone"), 20_000);
});
