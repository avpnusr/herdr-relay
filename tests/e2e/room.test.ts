// E2E of the Team Room on a desktop [lc62 C6]. Plan: docs/superpowers/plans/2026-12-18-team-room.md, task C6.
// Spec: docs/superpowers/specs/2026-12-18-team-room-design.md. The room UI is built (C1-C5); this file drives it in a REAL browser.
//
// THE FIXTURE (copied, the harness and every other test stay untouched): a throwaway herdr session (h.newSession) with agent panes that run a FAKE pi (a symlink named
// `pi` to `cat`, started by its full path, so the foreground process is named `pi`: herdr drops every report of a pane without such a process). The agent is NAMED with
// `herdr agent rename` (the name is the role in the room) and its state is reported with the official source `herdr:pi` (the only source that may carry a pi session
// path). The planted session file lives under the app's own sessions root (<HOME>/.pi/agent/sessions): the root must be 0700 and inside the home, the file 0600 and a
// plain `.jsonl` (the reader's rules). "done" = working, then idle while the pane stays unseen (its tab is created with --no-focus).
//
// THE ROOM IS A ROUTE OF THE SHELL [lc63 T6]: there is no UI mode any more, the room is the home of a session and `hw.ui` is ignored.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, sleep, startHarness, waitTabKnown, waitUntil, type E2EPage, type Harness, type Problems, type Throwaway } from "./harness.ts";
import { openOverview, openTechnicalDetails } from "./drawertabs.ts";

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

/** The queue dir of the app (its HOME is the harness home): 0700. The queue log of a session is `<session>.jsonl` (0600). */
const queueDir = (): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};
/** Plants the queue log of a session: one brief of the worker `backend` that was sent (so it RUNS). */
const plantQueue = (t: Throwaway, worker: string, task: string): void => {
  const now = Date.now();
  const add = JSON.stringify({ t: "add", id: "aaaa0001", worker, brief: join(h.home, "briefs", `${task}.md`), task, dir: "/tmp", by: "lead", ts: now - 60_000, title: "Task run-one" });
  const sent = JSON.stringify({ t: "sent", id: "aaaa0001", ts: now - 30_000 });
  const p = join(queueDir(), `${t.name}.jsonl`);
  writeFileSync(p, `${add}\n${sent}\n`, { mode: 0o600 });
  chmodSync(p, 0o600);
};

// ---- the page -------------------------------------------------------------------------------------------------------------------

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
const pref = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem("hw.ui"));
const cardOf = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);

// ---- 1: the room is the home of a session ---------------------------------------------------------------------------------------

test("room (1): the room is the home of a session: the session route lands there, the Terminals link leaves it, a reload keeps the room", async () => {
  const t = await h.newSession();
  await agentPane(t, "r1", "lead", "done", "R1: shall we start?");
  const { page } = await openWith();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}`);
  // the home of a session is its room: the route lands there without a tree
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 15_000);
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  // the sidebar's Terminals entry leaves the room for the terminals route (which resolves to the session's default tab)
  assert.equal(await page.getByTestId("room-open-terminals").count(), 0, "the header has no Terminals button [lc85]");
  await page.getByTestId("nav-terminals").click();
  // the terminals route resolves to the session's default tab, so only the prefix is fixed
  await waitUntil("the terminals route", async () => (await hash(page)).startsWith(`#/s/${encodeURIComponent(t.name)}`) && !(await hash(page)).endsWith("/room"), 15_000);
  await waitUntil("the room to be gone", async () => (await page.getByTestId("room-page").count()) === 0, 15_000);
  assert.equal(await page.getByTestId("room-page").count(), 0, "the room is gone");
  assert.equal(await pref(page), null, "no UI preference is stored any more");
  // and back to the room: the sidebar's Team room entry
  await page.getByTestId("open-room").click();
  await waitUntil("the room route again", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 15_000);
  await page.reload();
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-page").count(), 1, "the reload keeps the room");
});

// ---- 2: the roster --------------------------------------------------------------------------------------------------------------

test("room (2): a card per agent: a role shows its person, an unknown name a spare without a duplicate role line", async () => {
  const t = await h.newSession();
  const backend = await agentPane(t, "r2a", "backend", "working", "R2: the backend works");
  const odd = await agentPane(t, "r2b", "mystery-worker", "working", "R2: the odd one works");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  // the message buttons of the cards carry the same prefix: they are not cards
  await waitUntil("two agent cards", async () => (await page.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])').count()) === 2, 20_000);
  const kit = cardOf(page, backend.pane);
  assert.equal((await kit.locator(".r-card-name").innerText()).trim(), "Kit", "the backend is Kit");
  assert.equal((await kit.locator(".r-card-role").innerText()).trim(), "Backend developer", "the role is shown with its label");
  const spare = cardOf(page, odd.pane);
  assert.equal((await spare.locator(".r-card-name").innerText()).trim(), "mystery-worker", "the plain name of an unknown role");
  // [lc67 FX7] the name already says the role: the card shows no second line with the same word
  assert.equal(await spare.locator(".r-card-role").count(), 0, "no role line that repeats the name");
  const av = await spare.getAttribute("data-av");
  assert.ok(["coral", "sunny", "lime", "rose"].includes(av ?? ""), `a spare avatar for an unknown role (${av})`);
});

// ---- 3: the done lead's question and a quick reply ------------------------------------------------------------------------------

test("room (3): the done lead's question is the headline and a quick reply reaches the pane verbatim", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "r3", "lead", "done", "R3: the deploy is green.\n\nR3Q: shall I merge it?");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the question as the headline", async () => (await page.locator('[data-testid="room-hero"] h2').innerText()).includes("shall I merge it?"), 20_000);
  const chip = page.getByTestId("room-hero-quick").first();
  await chip.waitFor({ state: "visible", timeout: 20_000 });
  const text = (await chip.innerText()).trim();
  assert.equal(text, "continue", "the first starter is the first chip");
  await pace();
  // [lc74 fx6] a tap right after the big card switched to another item is ignored for 600 ms
  await sleep(700);
  await chip.click();
  await waitUntil("the prompt in the pane", () => paneScreen(t, lead.pane).includes(text), 20_000);
  const screen = paneScreen(t, lead.pane);
  assert.ok(screen.includes("continue"), `the pane received the chip's text (${JSON.stringify(screen.slice(-120))})`);
});

// ---- 4: a done worker is not a request -------------------------------------------------------------------------------------------

test("room (4): a done worker is not in the hero: the calm summary and a card that says Finished", async () => {
  const t = await h.newSession();
  await agentPane(t, "r4a", "lead", "working", "R4: the lead works");
  const worker = await agentPane(t, "r4b", "backend", "done", "R4: the worker is done");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  await page.getByTestId("room-briefing").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-hero").count(), 0, "no request in the hero");
  const card = cardOf(page, worker.pane);
  await card.waitFor({ state: "visible", timeout: 20_000 });
  // [lc67 D4] a finished agent is a COMPACT card: it has no status line any more, the chip says it
  const line = (await card.locator(".r-chip").innerText()).trim();
  assert.match(line, /^Finished/, `the card says Finished (${line})`);
});

// ---- 5: a blocked agent ---------------------------------------------------------------------------------------------------------

test("room (5): a blocked agent shows the terminal, no composer and no quick replies", async () => {
  const t = await h.newSession();
  const blocked = await agentPane(t, "r5", "backend", "blocked", "R5: waiting for you");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  const terminal = page.getByTestId("room-hero-terminal");
  await terminal.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-hero-reply").count(), 0, "no composer for a blocked agent");
  assert.equal(await page.getByTestId("room-hero-quick").count(), 0, "no quick replies for a blocked agent");
  const href = await terminal.getAttribute("href");
  assert.equal(href, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(blocked.tab)}/p/${encodeURIComponent(blocked.pane)}`, "the zoomed pane route");
  await terminal.click();
  await waitUntil("the zoom route", async () => (await hash(page)) === href, 15_000);
});

// ---- 6: the pager ---------------------------------------------------------------------------------------------------------------

test("room (6): two requests: the pager says 1 of 2 and goes to 2 of 2", async () => {
  const t = await h.newSession();
  await agentPane(t, "r6a", "lead", "done", "R6: the first question?");
  await agentPane(t, "r6b", "backend", "blocked", "R6: waiting for approval"); // a blocked agent of any role is a request too
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  const pager = page.getByTestId("room-hero-pager");
  await pager.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("1 of 2", async () => (await pager.innerText()).includes("1 of 2"), 10_000);
  await pager.getByRole("button", { name: "Next request" }).click();
  await waitUntil("2 of 2", async () => (await pager.innerText()).includes("2 of 2"), 10_000);
});

// ---- 7: the drawer --------------------------------------------------------------------------------------------------------------

test("room (7): the drawer of a card traps the focus, Esc closes it and the terminal link zooms the pane", async () => {
  const t = await h.newSession();
  const worker = await agentPane(t, "r7", "backend", "working", "R7: hello from the worker");
  const { page } = await openWith();
  await page.goto(roomUrl(t));
  const card = cardOf(page, worker.pane);
  await card.waitFor({ state: "visible", timeout: 20_000 });
  // the queue assignment shows on the card (the queue log of the session, planted)
  plantQueue(t, "backend", "run-one");
  // [lc67 D4] the recorded assignment shows on the card: the label "Current task" and the title of the assignment
  await waitUntil("the card to show the assignment", async () => (await card.getByTestId("card-task-title").innerText().catch(() => "")) === "Task run-one", 30_000);
  assert.equal((await card.locator(".r-task-lbl").textContent())?.trim(), "Current task", "the card labels the assignment as the current task");
  // the NAME of the card, not its centre: the centre can be the task block, and a click there opens the drawer on the OVERVIEW (the design), not on the conversation
  await card.locator(".r-card-name").click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  // [lc74] the last message is in the CONVERSATION now (room-drawer-last is only the fallback)
  const body = page.getByTestId("room-drawer-body");
  await body.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the message in the conversation", async () => (await body.innerText()).includes("hello from the worker"), 30_000);
  const inside = async (): Promise<boolean> => page.evaluate(() => document.querySelector('[data-testid="room-drawer"]')?.contains(document.activeElement) === true);
  assert.equal(await inside(), true, "the focus is inside the drawer");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  assert.equal(await inside(), true, "the focus is still inside after 12 tabs");
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), `room-card-${worker.pane}`, "the focus is back on the card");
  await card.click();
  await drawer.waitFor({ state: "visible", timeout: 10_000 });
  await openOverview(page); // [lc74] the link to the terminal lives in the Overview > Technical details
  await openTechnicalDetails(page);
  await page.getByTestId("room-drawer-terminal").click();
  await waitUntil("the zoom route", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(worker.tab)}/p/${encodeURIComponent(worker.pane)}`, 15_000);
});

// ---- 8: the push tap ------------------------------------------------------------------------------------------------------------

test("room (8): a push tap lands in the room: the hero composer is focused, a blocked pane opens the drawer", async () => {
  const t = await h.newSession();
  const lead = await agentPane(t, "r8a", "lead", "done", "R8: shall I go on?");
  const blocked = await agentPane(t, "r8b", "backend", "blocked", "R8: blocked");
  const marker = (pane: string, tab: string): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(tab)}?reply=${encodeURIComponent(pane)}`;
  {
    const { page } = await openWith();
    await page.goto(marker(lead.pane, lead.tab));
    await waitUntil("the room route", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 20_000);
    await waitUntil("the composer focused", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 20_000);
  }
  {
    const { page } = await openWith();
    await page.goto(marker(blocked.pane, blocked.tab));
    await waitUntil("the drawer of the blocked pane", async () => (await page.getByTestId("room-drawer").count()) === 1, 20_000);
  }
  {
    // the tap belongs to the room now [lc63 T6]: the terminals' reply dialog never opens
    const { page } = await openWith();
    await page.goto(marker(lead.pane, lead.tab));
    await waitUntil("the room route", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 20_000);
    await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
    assert.equal(await page.getByTestId("reply-dialog").count(), 0, "the terminals' reply dialog stays closed");
  }
});

// ---- 9: the shell around the room ----------------------------------------------------------------------------------------------

test("room (9): the sidebar has the Team room entry and the Terminals entry, and no UI preference is stored", async () => {
  const t = await h.newSession();
  await agentPane(t, "r9", "lead", "working", "R9: hello");
  const { page } = await openWith();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}`);
  await waitUntil("the room route", async () => (await hash(page)) === `#/s/${encodeURIComponent(t.name)}/room`, 15_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("open-room").count(), 1, "the sidebar has the Team room entry");
  assert.equal(await page.getByTestId("nav-terminals").count(), 1, "the sidebar has the Terminals entry");
  assert.equal(await pref(page), null, "no UI preference is stored any more");
});
