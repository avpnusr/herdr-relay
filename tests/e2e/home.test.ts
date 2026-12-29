// E2E of the routes after Home [lc130]: `#/` is Home (the list of sessions, never a room), `#/s/<s>` lands on the room,
// `#/s/<s>/queue` on the queue of the room, `#/s/<s>/terminals` is the explicit terminals entry, a push tap (`?reply=<pane>`)
// lands on the room with the hero's composer focused, and a fresh install starts with the auto palette (TWO theme-color metas).
//
// THE FIXTURE (copied from tests/e2e/room.test.ts, the harness stays untouched): a throwaway herdr session with an agent pane that runs a FAKE pi (a symlink named
// `pi` to `cat`, started by its full path, so the foreground process is named `pi`: herdr drops every report of a pane without such a process). The pi session
// file is planted under the app's own sessions root (<HOME>/.pi/agent/sessions): the root 0700 and inside the home, the file 0600 and a plain `.jsonl`. The
// agent is named with `herdr agent rename` and its state is reported with the official source `herdr:pi` (the only source that may carry a pi session path).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil, type Harness, type Throwaway, type WsLog } from "./harness.ts";

let h: Harness;
let PI: string; // the fake pi (a symlink named `pi` to `cat`)
before(async () => {
  h = await startHarness();
  PI = join(h.mkdir("home-bin"), "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the agent fixture (copied from room.test.ts) ---------------------------------------------------------------------------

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
/** An assistant turn: it IS the last spoken text (the room's hero shows it). */
const assistantLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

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

/** The agent status of a pane as herdr sees it (the truth, without the app's lag). */
const agentStatus = (t: Throwaway, pane: string): string | undefined => {
  const panes = (JSON.parse(t.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } }).result.panes;
  return panes.find((p) => p.pane_id === pane)?.agent_status;
};

/** Waits until the app's tree shows the pane in one of the statuses. */
async function waitStatusIn(t: Throwaway, pane: string, statuses: string[], name?: string): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    await waitUntil(`the tree to show ${pane} as ${statuses.join(" or ")}`, () => {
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

/** Drives the pane to "done": the app must see the working state (it stamps the age of a pane on the change), and herdr swallows a completion now and then. */
async function driveDone(t: Throwaway, pane: string, file: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    mark(t, pane, "working", file);
    await waitStatusIn(t, pane, ["working"]);
    mark(t, pane, "idle", file);
    await sleep(200);
    if (agentStatus(t, pane) === "done") { await waitStatusIn(t, pane, ["done"]); return; }
  }
  await waitStatusIn(t, pane, ["done"]);
}

/** A new tab with one pi agent pane that is BLOCKED (the room's pager puts it first). */
async function blockedAgentPane(t: Throwaway, label: string, name: string, text: string): Promise<Agent> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.herdr("pane", "run", fx.pane, `${PI} -v`);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  const file = sessionFile(`${label}.jsonl`, assistantLine(text));
  plant(t, fx.pane, file);
  await baseAgent(t, fx.pane, file);
  await waitTabKnown(h, t.name, fx.tab);
  t.herdr("agent", "rename", fx.pane, name);
  for (let attempt = 0; attempt < 20; attempt++) {
    mark(t, fx.pane, "blocked", file);
    await sleep(150);
    if (agentStatus(t, fx.pane) === "blocked") break;
  }
  await waitStatusIn(t, fx.pane, ["blocked"], name);
  return fx;
}

/** A new tab with one pi agent pane that is done and has said something (its text is the room's hero). */
async function doneAgentPane(t: Throwaway, label: string, name: string, text: string): Promise<Agent> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.herdr("pane", "run", fx.pane, `${PI} -v`);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  const file = sessionFile(`${label}.jsonl`, assistantLine(text));
  plant(t, fx.pane, file);
  await baseAgent(t, fx.pane, file);
  await waitTabKnown(h, t.name, fx.tab);
  await waitStatusIn(t, fx.pane, ["idle", "done"]);
  await waitUntil(`herdr to know the agent of ${fx.pane}`, () => {
    const agents = (JSON.parse(t.herdr("agent", "list")) as { result: { agents: { pane_id: string }[] } }).result.agents;
    return agents.some((a) => a.pane_id === fx.pane);
  }, 15_000);
  t.herdr("agent", "rename", fx.pane, name); // the name is the role in the room
  await waitStatusIn(t, fx.pane, ["idle", "done"], name);
  await driveDone(t, fx.pane, file);
  return fx;
}

// ---- the page -------------------------------------------------------------------------------------------------------------------

async function open(size = { width: 1400, height: 900 }): Promise<Page> {
  const context = await h.browser.newContext({ viewport: size, storageState: await h.storageState() });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return page;
}

const hash = (page: Page): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash));
const roomUrl = (t: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/room`;

/**
 * A page with the init scripts the new cases need: the focus stub (headless focus is not guaranteed: the view reporter reports only a focused page) and
 * a watcher for a terminal that mounts (the tap must not open one). The watcher counts the ADDED nodes, not what is in the DOM now: a terminal that is
 * mounted and unmounted again within one task would be missed by a query.
 */
async function openWatched(opts: { focus?: boolean } = {}): Promise<{ page: Page; log: WsLog }> {
  const context = await h.browser.newContext({ viewport: { width: 1400, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  await context.addInitScript((o: { focus: boolean }) => {
    const w = window as unknown as { __termMounts: number };
    w.__termMounts = 0;
    if (o.focus) Document.prototype.hasFocus = () => true;
    const isTerm = (n: Node): boolean => n instanceof Element && (n.matches(".term-frame, .xterm") || n.querySelector(".term-frame, .xterm") !== null);
    new MutationObserver((records) => { for (const r of records) for (const n of r.addedNodes) if (isTerm(n)) w.__termMounts++; }).observe(document, { childList: true, subtree: true });
  }, { focus: opts.focus === true });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { page, log: trackWs(page) };
}

// ---- 1: #/ is Home and a session link is its room --------------------------------------------------------------------------------

test("home (1): `#/` is Home and `#/s/<s>` lands on the room of that session", async () => {
  const page = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${h.session.name}/room`, 15_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });

  // the root route: Home stays at #/, lists the sessions and does not redirect to a room
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await hash(page), "#/", "Home is the root route");
  assert.equal(await page.getByTestId("room-page").count(), 0, "Home does not redirect to a room");
  await page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`).first().waitFor({ state: "visible", timeout: 20_000 });
});

// ---- 2: the terminals are the explicit entry --------------------------------------------------------------------------------------

test("home (2): the sidebar's Terminals entry opens the terminals of the session", async () => {
  const page = await open();
  await page.goto(roomUrl(h.session));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("nav-terminals").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("nav-terminals").click();
  await waitUntil("the tab route", async () => new RegExp(`^#/s/[^/]+/t/`).test(await hash(page)), 15_000);
  await page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  assert.equal(await page.getByTestId("room-page").count(), 0, "the room is gone");
});

// ---- 3: the old queue bookmark is the queue of the room -----------------------------------------------------------------------------

test("home (3): `#/s/<s>/queue` lands on the queue of the room", async () => {
  const page = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/queue`);
  await waitUntil("the queue route of the room", async () => (await hash(page)) === `#/s/${h.session.name}/room/queue`, 15_000);
  await page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-page").count(), 1, "the queue is a view of the room");
});

// ---- 4: a push tap lands on the room ------------------------------------------------------------------------------------------------

test("home (4): a push tap (?reply=<pane>) lands on the room with the hero's composer focused", async () => {
  const t = await h.newSession();
  const fx = await doneAgentPane(t, "home4", "lead", "HOME4: shall we start?");
  // a second, blocked agent: the room's pager puts it first, so the tapped (done) lead is the SECOND item and the pager moves to it
  await blockedAgentPane(t, "home4b", "backend", "HOME4B: waiting");
  const page = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(fx.tab)}?reply=${encodeURIComponent(fx.pane)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${t.name}/room`, 20_000);
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  // the composer of the tapped pane has the focus (the push tap opens it)
  await page.getByTestId("room-hero-reply").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the composer to have the focus", async () =>
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 15_000);
});

// ---- 4b: the push tap of the ONLY item of the pager ----------------------------------------------------------------------------------

test("home (4b): a push tap for the ONLY item of the pager focuses the composer too", async () => {
  const t = await h.newSession();
  const fx = await doneAgentPane(t, "home4c", "lead", "HOME4C: shall we start?");
  const page = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(fx.tab)}?reply=${encodeURIComponent(fx.pane)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${t.name}/room`, 20_000);
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  // one item: the composer is already mounted when the tap arrives, so the focus must follow the `autoFocus` prop and not only the mount
  // (before the fix the focus stayed on the body: web/src/room/RoomComposer.tsx)
  await page.getByTestId("room-hero-reply").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the composer to have the focus", async () =>
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 15_000);
});

// ---- 6: the push tap does not open a terminal --------------------------------------------------------------------------------------

test("home (6): a push tap lands in the room without a terminal ever mounting and without a history entry", async () => {
  const t = await h.newSession();
  const fx = await doneAgentPane(t, "home6", "lead", "HOME6: shall we start?");
  const { page, log } = await openWatched();
  const entries = await page.evaluate(() => history.length); // the fresh page: the load below adds its own entry, the tap must add none
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(fx.tab)}?reply=${encodeURIComponent(fx.pane)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${t.name}/room`, 20_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  // the tap replaces the address by the room BEFORE the tab view renders: no terminal, no pane stream
  assert.equal(await page.evaluate(() => (window as unknown as { __termMounts: number }).__termMounts), 0, "a terminal mounted for the push tap");
  assert.equal(log.sent.filter((m) => m.t === "term.open").length, 0, "a pane stream was attached for the push tap");
  // and the history does not grow: the tap replaces the entry, it does not push one
  assert.equal(await page.evaluate(() => history.length), entries + 1, "the push tap added a history entry");
});

// ---- 7: the room's queue view reports no tab --------------------------------------------------------------------------------------

test("home (7): the room's queue view reports no tab: the lead's alert is not suppressed", async () => {
  const t = await h.newSession();
  await doneAgentPane(t, "home7", "lead", "HOME7: shall we start?");
  const { page, log } = await openWatched({ focus: true });
  await page.goto(roomUrl(t));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  // the room shows the lead: the report names the lead's tab (the server drops the lead's push then)
  await waitUntil("the view to name the lead's tab", async () => log.sent.some((m) => m.t === "view" && m.tab !== undefined), 20_000);
  // the queue view of the same room shows no lead: the report names NO tab, so the alert is NOT suppressed
  const before = log.sent.length;
  await page.evaluate((h) => { location.hash = h; }, `#/s/${encodeURIComponent(t.name)}/room/queue`);
  await page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("a view report without a tab", async () => log.sent.slice(before).some((m) => m.t === "view" && m.tab === undefined), 20_000);
  assert.equal(log.sent.slice(before).filter((m) => m.t === "view" && m.tab !== undefined).length, 0, "the queue view reported a tab");
});

// ---- 8: the warm push tap ----------------------------------------------------------------------------------------------------------

test("home (8): a warm push tap (the hash changes in the open page) lands on the room without a terminal", async () => {
  const t = await h.newSession();
  const fx = await doneAgentPane(t, "home8", "lead", "HOME8: shall we start?");
  const { page, log } = await openWatched();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 }); // the tree is loaded
  const entries = await page.evaluate(() => history.length);
  // the tap in the OPEN page: the service worker hands the marker to the running app (web/src/main.tsx)
  await page.evaluate((hsh) => { location.hash = hsh; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(fx.tab)}?reply=${encodeURIComponent(fx.pane)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${t.name}/room`, 20_000);
  await page.getByTestId("room-hero-reply").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the composer to have the focus", async () =>
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 15_000);
  // the terminals page is never rendered for the marker route: no terminal mounts and no pane stream is attached
  assert.equal(await page.evaluate(() => (window as unknown as { __termMounts: number }).__termMounts), 0, "a terminal mounted for the warm push tap");
  assert.equal(log.sent.filter((m) => m.t === "term.open").length, 0, "a pane stream was attached for the warm push tap");
  // the hash change itself is one entry, the app replaces it by the room and adds none of its own
  assert.equal(await page.evaluate(() => history.length), entries + 1, "the warm push tap added a history entry");
});

// ---- 5: the default palette ----------------------------------------------------------------------------------------------------------

test("home (5): a fresh install starts with the auto palette and TWO theme-color metas", async () => {
  const page = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-palette")), "auto", "the default palette is auto");
  const metas = await page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute("media")));
  assert.equal(metas.length, 2, "auto has two theme-color metas");
  assert.deepEqual(metas.map((m) => (m ?? "").replace(/\s/g, "")), ["(prefers-color-scheme:light)", "(prefers-color-scheme:dark)"], "one meta per scheme");
});
