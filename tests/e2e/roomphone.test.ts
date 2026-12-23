// E2E of the Team Room on a phone (390 px) [lc62 C6]. Plan: docs/superpowers/plans/2026-12-18-team-room.md, task C6.
// Spec: docs/superpowers/specs/2026-12-18-team-room-design.md.
//
// THE FIXTURE (copied from room.test.ts, the harness and every other test stay untouched): a throwaway herdr session (h.newSession) with agent panes that run a FAKE pi (a symlink
// named `pi` to `cat`, started by its full path, so the foreground process is named `pi`: herdr drops every report of a pane without such a process). The agent is NAMED with
// `herdr agent rename` (the name is the role in the room) and its state is reported with the official source `herdr:pi` (the only source that may carry a pi session
// path). The planted session file lives under the app's own sessions root (<HOME>/.pi/agent/sessions): the root must be 0700 and inside the home, the file 0600 and a
// plain `.jsonl` (the reader's rules). "done" = working, then idle, then working and idle again: herdr suppresses the FIRST completion of a pane that just started an
// agent ("agent process acquisition"), so the first idle only clears that.
//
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
before(async () => {
  h = await startHarness();
  PI = join(h.mkdir("room-bin"), "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the agent fixture -------------------------------------------------------------------------------------------------------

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

/** A context of the app (the room is a route of the shell now, there is no UI preference any more [lc63 T6]). */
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
/** The real rect of an element (innerText ignores CSS clipping). */
const rectOf = (page: Page, testid: string): Promise<{ top: number; bottom: number; left: number; right: number; width: number; height: number }> =>
  page.getByTestId(testid).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; });
/** No horizontal overflow: the document is not wider than the viewport. */
const noOverflow = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// ---- 1: the bottom nav, the 44 px targets, no horizontal overflow --------------------------------------------------------------

test("phone (1): the bottom nav is shown, its items are 44 px, no horizontal overflow, the last card is not under the nav", async () => {
  const calm = await h.newSession();
  await agentPane(calm, "p1a", "backend", "working", "P1: the backend works");
  const { page } = await openWith();
  await page.goto(roomUrl(calm));
  const nav = page.getByTestId("room-phone-nav");
  await nav.waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("room-briefing").waitFor({ state: "visible", timeout: 20_000 });
  for (const id of ["team", "chat", "ideas"]) { // [lc67 C1-T6] the bar has Team, Chat, Ideas and More (the drawer toggle)
    const r = await rectOf(page, `room-pnav-${id}`);
    assert.ok(r.height >= 44 && r.width >= 44, `room-pnav-${id} is a 44 px target (${r.width}x${r.height})`);
  }
  const menu = await rectOf(page, "drawer-toggle");
  assert.ok(menu.height >= 44 && menu.width >= 44, `More is a 44 px target (${menu.width}x${menu.height})`);
  assert.equal(await noOverflow(page), true, "no horizontal overflow (calm)");

  // one request
  const asked = await h.newSession();
  await agentPane(asked, "p1b", "lead", "done", "P1: shall I go on?");
  const { page: page2 } = await openWith();
  await page2.goto(roomUrl(asked));
  await page2.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await noOverflow(page2), true, "no horizontal overflow (one request)");

  // ten agents
  const many = await h.newSession();
  const roles = ["backend", "frontend", "tests", "architect", "planner", "explorer", "reviewer", "secrev", "debugger", "senior"];
  for (const role of roles) await agentPane(many, `p1-${role}`, role, "working", `P1: ${role} works`);
  const { page: page3 } = await openWith();
  await page3.goto(roomUrl(many));
  await page3.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 30_000 });
  // the message buttons of the cards carry the same prefix: they are not cards
  const cardsSel = '[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])';
  await waitUntil("ten cards", async () => (await page3.locator(cardsSel).count()) === 10, 30_000);
  assert.equal(await noOverflow(page3), true, "no horizontal overflow (ten agents)");
  const cards = page3.locator(cardsSel);
  const last = cards.last();
  await last.scrollIntoViewIfNeeded();
  const navRect = await rectOf(page3, "room-phone-nav");
  const lastRect = await last.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
  assert.ok(lastRect.bottom <= navRect.top + 1, `the last card is above the nav (${lastRect.bottom} <= ${navRect.top})`);
});

// ---- 2: More (the phone's sheet) ------------------------------------------------------------------------------------------------

test("phone (2): More opens a sheet, not the sidebar: it lists the sessions; the Team room is on the bottom bar", async () => {
  const first = await h.newSession();
  const second = await h.newSession();
  const { page } = await openWith();
  await page.goto(roomUrl(first));
  assert.equal(await page.getByTestId("room-session-picker").count(), 0, "the old session picker is gone");
  const menu = page.getByTestId("drawer-toggle");
  await menu.waitFor({ state: "visible", timeout: 20_000 });
  const sheet = page.getByTestId("more-sheet");
  assert.equal(await sheet.count(), 0, "More starts closed");
  assert.equal(await page.getByTestId("sidebar").evaluate((el) => el.classList.contains("open")), false, "the sidebar starts closed on a phone");
  await page.getByTestId("room-pnav-team").waitFor({ state: "visible", timeout: 10_000 });
  await menu.click();
  await sheet.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await page.getByTestId("sidebar").count(), 0, "the sidebar is not mounted under the sheet (no duplicate ids)");
  await page.getByTestId("more-sessions").click();
  const rows = () => sheet.locator('[data-testid="session-row"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.session));
  await waitUntil("both sessions in the sheet", async () => {
    const names = await rows();
    return names.includes(first.name) && names.includes(second.name);
  }, 20_000);
  const names = await rows();
  assert.ok(names.includes(first.name) && names.includes(second.name), `both sessions in the sheet (${names.join(", ")})`);
  // and the other session can be chosen there: its room is its home now [lc63 T6]
  await sheet.locator(`[data-testid="session-row"][data-session="${second.name}"]`).click();
  await waitUntil("the other session", async () => (await hash(page)) === `#/s/${encodeURIComponent(second.name)}/room`, 15_000);
  await waitUntil("the room of the other session", async () => (await page.getByTestId("room-page").count()) === 1, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 1, "the other session shows its room");
  await sheet.waitFor({ state: "detached", timeout: 10_000 });
});

// ---- 3: the conversation sheet --------------------------------------------------------------------------------------------------

test("phone (3): a done lead opens the drawer: the composer is focused, the keyboard fits, Esc closes, a reply says Message sent", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "p3", "lead", "done", "P3: shall I merge it?");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  const openChat = page.getByTestId("room-hero-open-chat");
  await openChat.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-hero-reply").count(), 0, "no inline composer on a phone");
  await openChat.click();
  // [lc74 T9b] the phone shows the drawer of the agent (full screen), the chat sheet is gone
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  const text = page.getByTestId("room-hero-reply");
  await text.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the composer focused", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 15_000);
  const drawerRect = await rectOf(page, "room-drawer");
  const textRect = await rectOf(page, "room-hero-reply");
  assert.ok(textRect.top >= 0 && textRect.bottom <= drawerRect.bottom + 1, `the composer is inside the drawer (${textRect.top}..${textRect.bottom} in ${drawerRect.top}..${drawerRect.bottom})`);
  // the keyboard opens: the viewport gets short. A real phone scrolls the focused field into view when the keyboard opens, so the simulation does that too.
  await page.setViewportSize({ width: 390, height: 380 });
  await waitUntil("the viewport to be short", async () => await page.evaluate(() => window.innerHeight <= 380), 10_000);
  // the drawer's body scrolls: the composer and the send button have to be reachable in the short viewport (a phone brings the focused field into view)
  await page.getByTestId("room-drawer-body").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await waitUntil("the composer to be in the visible area", async () => (await rectOf(page, "room-hero-reply")).bottom <= 381, 10_000);
  const shortText = await rectOf(page, "room-hero-reply");
  const sendRect = await rectOf(page, "room-hero-send");
  assert.ok(shortText.top >= 0 && shortText.bottom <= 381, `the composer is in the visible area (${shortText.top}..${shortText.bottom})`);
  assert.ok(sendRect.top >= 0 && sendRect.bottom <= 381, `the send button is in the visible area (${sendRect.top}..${sendRect.bottom})`);
  await page.setViewportSize({ width: 390, height: 800 });
  // Esc closes the drawer and the focus goes back to the Reply button. The composer takes the first Escape (it only lets go of the field), the second one closes the drawer.
  await page.keyboard.press("Escape");
  await waitUntil("the field to let go", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") !== "room-hero-reply"), 5_000);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "detached", timeout: 10_000 });
  await waitUntil("the focus back on the Reply button", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-open-chat"), 10_000);
  // a reply: the drawer STAYS OPEN (the design) and the status says that the message went
  await openChat.click();
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("room-hero-reply").fill("P3: yes, merge it");
  await pace();
  await page.getByTestId("room-hero-send").click();
  await page.getByTestId("reply-sent").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-drawer").count(), 1, "the drawer closed after the send");
  await page.getByTestId("room-toast").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await page.getByTestId("room-toast").innerText(), /^Sent to /, "the toast says it was sent");
  await waitUntil("the reply in the pane", () => paneScreen(t, lead.pane).includes("P3: yes, merge it"), 20_000);
});

// ---- 4: the nav goes to the terminals (the room is the home) --------------------------------------------------------------------

test("phone (4): the More sheet takes the phone to the terminals (the room is the home)", async () => {
  const t = await h.newSession();
  await agentPane(t, "p4", "lead", "working", "P4: hello");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-phone-nav").waitFor({ state: "visible", timeout: 20_000 });
  // [lc67 C1-T6, lc85] Terminals left the bottom bar: it is in the More sheet
  assert.equal(await page.getByTestId("room-pnav-terminals").count(), 0, "the terminals entry left the bottom bar");
  await page.getByTestId("drawer-toggle").click();
  await page.getByTestId("more-sheet").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("more-terminals").click();
  // the terminals route resolves to the session's default tab, so only the prefix is fixed
  await waitUntil("the terminals route", async () => (await hash(page)).startsWith(`#/s/${encodeURIComponent(t.name)}`) && !(await hash(page)).endsWith("/room"), 15_000);
  assert.equal(await page.evaluate(() => localStorage.getItem("hw.ui")), null, "the link stores no preference");
  await waitUntil("the room to be gone", async () => (await page.getByTestId("room-page").count()) === 0, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 0, "the room is gone");
  await page.reload();
  await waitUntil("the room to stay away", async () => (await page.getByTestId("room-page").count()) === 0, 20_000);
  assert.equal(await page.evaluate(() => localStorage.getItem("hw.ui")), null, "the reload stores no preference either");
});
