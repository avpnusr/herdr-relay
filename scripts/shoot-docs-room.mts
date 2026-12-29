// The Team room, drawer, command menu and queue shots of scripts/shoot-docs.mts [lc71 s1] (imported by it; not a script of its own).
// Everything here runs inside the isolated demo (/tmp/demo): the pi panes are fake (a symlink named `pi` to `sleep`), their session files and the queue log are invented, written with the product's own rules.
// Why pi panes: the room reads an agent's model, activity and last message from its pi SESSION FILE, and herdr only takes a session path from the source `herdr:pi` on a pane
// whose foreground process is named `pi` (tests/e2e/pifixture.ts has the three traps). The path is planted at the start (so every later report of the pane may carry it) and the file is filled later.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { appendQueue, ensureQueueDir, queueDir } from "../src/server/queuefile.ts";
import type { QueueEvent } from "../src/shared/queue.ts";

export type Hd = (session: string, ...args: string[]) => string;
const json = (s: string) => JSON.parse(s) as any;
/** A blocking pause (the demo helpers are synchronous on purpose: they sit inside `agent(...)` calls). */
export const nap = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** The pi session file of a role of the demo shop: the timeline plant and the room plant write the SAME file. */
export const laneFile = (demo: string, role: string): string => join(demo, ".pi", "agent", "sessions", "shop-room", `${role}.jsonl`);

/** `<demo>/bin/pi`: a process named `pi` (a symlink to `sleep`), what herdr needs in a pane's foreground before it takes any report of it. */
export function piBin(demo: string): string {
  const bin = join(demo, "bin");
  mkdirSync(bin, { recursive: true });
  const pi = join(bin, "pi");
  symlinkSync(spawnSync("which", ["sleep"], { encoding: "utf8" }).stdout.trim(), pi);
  return pi;
}

export interface PiKit {
  /** The pane runs `pi` and carries the session file of `role` (planted at once; the file may not exist yet). */
  plant(session: string, pane: string, role: string): void;
  has(session: string, pane: string): boolean;
  /** A state report that keeps the planted path. */
  report(session: string, pane: string, state: string): void;
  /** `herdr agent rename`; herdr must know the agent first (the working/idle cycle makes it). */
  rename(session: string, pane: string, name: string): void;
  /** Drives a pane to herdr's `done` (working, then idle while the pane is not focused); herdr swallows the first completion now and then. */
  finish(session: string, pane: string): void;
  status(session: string, pane: string): string | undefined;
}

export function piKit(hd: Hd, demo: string): PiKit {
  let seq = 100; // herdr keeps one seq per (pane, source) and ignores a report whose seq is not fresh
  const next = (): string => String(seq++);
  const files = new Map<string, string>();
  const key = (s: string, p: string): string => `${s}/${p}`;
  const isPi = (s: string, p: string): boolean => {
    try {
      const info = json(hd(s, "pane", "process-info", "--pane", p));
      return (info.result.process_info.foreground_processes ?? []).some((x: { pid?: number }) => typeof x.pid === "number" && readFileSync(`/proc/${x.pid}/comm`, "utf8").trim() === "pi");
    } catch { return false; }
  };
  const status = (s: string, p: string): string | undefined => {
    try { return (json(hd(s, "pane", "list")).result.panes as { pane_id: string; agent_status: string }[]).find((x) => x.pane_id === p)?.agent_status; } catch { return undefined; }
  };
  const report = (s: string, p: string, state: string): void => {
    hd(s, "pane", "report-agent", p, "--source", "herdr:pi", "--agent", "pi", "--state", state, "--seq", next(), "--agent-session-path", files.get(key(s, p))!);
  };
  return {
    plant(s, p, role) {
      for (let i = 0; i < 80 && !isPi(s, p); i++) nap(250);
      if (!isPi(s, p)) throw new Error(`no process named pi in the foreground of ${p}`);
      const file = laneFile(demo, role);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      files.set(key(s, p), file);
      hd(s, "pane", "report-agent-session", p, "--source", "herdr:pi", "--agent", "pi", "--seq", next(), "--session-start-source", "startup", "--agent-session-path", file);
    },
    has: (s, p) => files.has(key(s, p)),
    report,
    status,
    rename(s, p, name) {
      let why = "";
      for (let i = 0; i < 40; i++) {
        try { hd(s, "agent", "rename", p, name); return; } catch (e) { why = String(e); report(s, p, "working"); report(s, p, "idle"); nap(150); }
      }
      throw new Error(`herdr never knew the agent of ${p}: ${why.slice(0, 300)}`);
    },
    finish(s, p) {
      for (let i = 0; i < 8; i++) {
        report(s, p, "working"); nap(500);
        report(s, p, "idle"); nap(600);
        if (status(s, p) === "done") return;
      }
      throw new Error(`${p} never became done`);
    },
  };
}

// ---- the invented session files ----

const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const L = (o: unknown): string => JSON.stringify(o);
const header = (cwd: string, at: number, role: string): string[] => [L({ type: "session", version: 3, id: `demo-room-${role}`, timestamp: iso(at), cwd }), L({ type: "session_info", name: `shop.${role}`, timestamp: iso(at) })];
/** An assistant turn: optional text, tool calls, the model and a made-up cost. */
const reply = (at: number, model: string, text: string | undefined, tools: [string, Record<string, string>][] = []): string => L({
  type: "message", timestamp: iso(at),
  message: { role: "assistant", provider: PROVIDER(model), model, stopReason: tools.length > 0 ? "toolUse" : "stop", content: [...(text !== undefined ? [{ type: "text", text }] : []), ...tools.map(([name, args]) => ({ type: "toolCall", id: "t1", name, arguments: args }))], usage: { cost: { total: 0.04 } } },
});
const sent = (at: number, id: string, to: string, text: string): string => L({ type: "custom", customType: "intercom_sent", timestamp: iso(at), data: { messageId: id, to, message: { text } } });
const got = (at: number, id: string, from: string, text: string): string => L({ type: "custom_message", customType: "intercom_message", display: true, timestamp: iso(at), details: { from: { name: from }, message: { id, content: { text } } } });

const ARGS: Record<string, Record<string, string>> = {
  read: { path: "src/services/pricing.ts" }, edit: { path: "src/routes/cart.ts" }, write: { path: "src/services/discounts.ts" }, bash: { command: "npm test" },
};
/** Tool calls spread over the last two hours: [minutes ago, tool]. */
const work = (model: string, ticks: [number, string][], now: number): string[] => ticks.map(([ago, tool]) => reply(now - ago * MIN, model, undefined, [[tool, ARGS[tool] ?? {}]]));

export const ROLES = ["lead", "backend", "tests", "docs", "frontend", "reviewer"] as const;
const MODEL: Record<string, string> = { lead: "claude-opus-5-5", backend: "deepseek-v4.1-flash", tests: "glm-5.3-flash", docs: "claude-sonnet-5-5", frontend: "claude-sonnet-5-5", reviewer: "gpt-5.6" };
/** The provider of a demo model: the card shows its logo. */
const PROVIDER = (model: string): string => (model.startsWith("claude") ? "claude-bridge" : model.startsWith("gpt") ? "openai-codex" : "ollama-cloud");

/** The ask of the lead (the hero): the last paragraph ends with a question mark. */
export const LEAD_QUESTION = "Should a discount code work together with the free-shipping banner?";

/** Appends the room's content to the session file of every role (the timeline plant wrote the lanes of lead, backend, frontend and reviewer; tests and docs are new). The times are relative to now. */
export function plantRoomFiles(demo: string, cwd: string): void {
  const now = Date.now();
  const text = {
    backend: "# Discount codes: API and migration\n\nAdd the discounts table and the cart endpoint for a code. Report when the migration ran on staging.",
    frontend: "# Checkout: a field for the discount code\n\nAdd the field under the order summary and show the new total.",
    tests: "Cover the new pricing rules. Run the whole suite once.",
    docs: "# Document the discount endpoint\n\nStart when the backend is done.",
  } as const;
  const lines: Record<string, string[]> = {
    lead: [
      ...header(cwd, now - 130 * MIN, "lead"),
      ...work(MODEL.lead!, [[100, "read"], [92, "read"], [84, "edit"], [76, "read"], [66, "edit"], [58, "bash"], [47, "edit"], [38, "read"], [27, "edit"], [21, "bash"]], now),
      sent(now - 50 * MIN, "r-tests", "shop.tests", text.tests),
      sent(now - 14 * MIN, "r-backend", "shop.backend", text.backend),
      sent(now - 11 * MIN, "r-frontend", "shop.frontend", text.frontend),
      sent(now - 9 * MIN, "r-docs", "shop.docs", text.docs),
      reply(now - 2 * MIN, MODEL.lead!, `The discount code API and the cart totals are done, and the pricing rules are covered.\n\nThe code field on the checkout page is in review.\n\n${LEAD_QUESTION}`),
    ],
    backend: [...header(cwd, now - 130 * MIN, "backend"), got(now - 14 * MIN, "r-backend", "shop.lead", text.backend), ...work(MODEL.backend!, [[100, "read"], [91, "read"], [83, "edit"], [72, "bash"], [61, "edit"], [52, "edit"], [44, "read"], [36, "bash"], [28, "edit"], [19, "edit"], [12, "bash"], [8, "edit"], [5, "edit"], [2, "bash"]], now), reply(now - 1 * MIN, MODEL.backend!, "The migration is written. I am running it on staging now.")],
    frontend: [...header(cwd, now - 130 * MIN, "frontend"), got(now - 11 * MIN, "r-frontend", "shop.lead", text.frontend), ...work(MODEL.frontend!, [[96, "read"], [70, "edit"], [55, "edit"], [40, "read"], [33, "edit"], [24, "edit"], [10, "edit"], [4, "bash"]], now), reply(now - 1 * MIN, MODEL.frontend!, "The code field is in. The total updates when the code is valid.")],
    reviewer: [...header(cwd, now - 130 * MIN, "reviewer"), ...work(MODEL.reviewer!, [[88, "read"], [80, "read"], [72, "read"], [66, "bash"]], now)],
    tests: [...header(cwd, now - 120 * MIN, "tests"), got(now - 50 * MIN, "r-tests", "shop.lead", text.tests), ...work(MODEL.tests!, [[100, "read"], [80, "bash"], [62, "edit"], [55, "bash"], [47, "bash"], [41, "edit"], [35, "bash"]], now), reply(now - 31 * MIN, MODEL.tests!, "42 tests pass, 0 fail. The pricing rules are covered.")],
    docs: [...header(cwd, now - 120 * MIN, "docs"), got(now - 9 * MIN, "r-docs", "shop.lead", text.docs), ...work(MODEL.docs!, [[60, "read"], [44, "read"], [30, "edit"]], now)],
  };
  for (const role of ROLES) {
    const f = laneFile(demo, role);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, lines[role]!.join("\n") + "\n", { mode: 0o600 });
  }
  fixPerms(demo);
}

/** The conversation reader wants the sessions root 0700 and every file 0600 (the timeline plant used the plain defaults). */
export function fixPerms(demo: string): void {
  const root = join(demo, ".pi", "agent", "sessions");
  chmodSync(root, 0o700);
  for (const d of readdirSync(root)) {
    const dir = join(root, d);
    if (!statSync(dir).isDirectory()) continue;
    chmodSync(dir, 0o700);
    for (const f of readdirSync(dir)) chmodSync(join(dir, f), 0o600);
  }
}

// ---- the queue ----

export interface TeamPanes { lead: string; roles: Record<string, string> }

/** The team file (state.json) and the queue log of `shop`: the panes of the roles, a running brief, queued ones, a finished one, two assignments with a title and a review with its verdict, one declared wait. Through the product's own rules (queuefile.ts). */
export function plantQueue(hd: Hd, demo: string, session: string, proj: string, p: TeamPanes): void {
  const dir = realpathSync(proj);
  const terminal = (pane: string): string => (json(hd(session, "pane", "list")).result.panes as { pane_id: string; terminal_id: string }[]).find((x) => x.pane_id === pane)!.terminal_id;
  mkdirSync(join(dir, ".herdr-team"), { recursive: true, mode: 0o700 });
  const state = join(dir, ".herdr-team", "state.json");
  writeFileSync(state, JSON.stringify({ session, dir, prefix: "lead", lead_pane: p.lead, lead_terminal: terminal(p.lead), roles: Object.fromEntries(Object.entries(p.roles).map(([k, v]) => [k, { pane: v, terminal: terminal(v) }])) }), { mode: 0o600 });
  chmodSync(state, 0o600);
  const q = queueDir(demo);
  if (ensureQueueDir(q) !== "ok") throw new Error("the demo queue dir is not usable");
  const now = Date.now();
  const brief = (task: string): string => `${dir}/.herdr-team/briefs/${task}.md`;
  const add = (id: string, worker: string, task: string, title: string, ago: number): QueueEvent => ({ t: "add", id, worker, brief: brief(task), task, dir, by: "lead", ts: now - ago * MIN, title, kind: "task" });
  const assign = (id: string, worker: string, task: string, title: string, ago: number, kind: "task" | "review"): QueueEvent => ({ t: "assign", id, task, worker, from: "lead", by: "lead", kind, title, dir, ts: now - ago * MIN });
  const events: QueueEvent[] = [
    add("a0000001", "tests", "t1-pricing-rules", "Cover the new pricing rules", 52), { t: "sent", id: "a0000001", ts: now - 51 * MIN },
    { t: "done", task: "t1-pricing-rules", worker: "tests", by: "worker", ts: now - 31 * MIN, summary: "42 tests pass, 0 fail" },
    add("a0000002", "backend", "d1-discounts-api", "Discount codes: API and migration", 14), { t: "sent", id: "a0000002", ts: now - 13 * MIN },
    add("a0000003", "backend", "d2-refund-rules", "Refund rules for discounted orders", 9),
    add("a0000004", "backend", "d3-code-expiry", "Expire a code after its end date", 8),
    add("a0000005", "frontend", "f1-code-field", "Checkout: a field for the discount code", 11), { t: "sent", id: "a0000005", ts: now - 10 * MIN },
    add("a0000006", "tests", "t2-checkout-flow", "Cover the checkout with a code", 7),
    assign("b0000001", "backend", "d1-discounts-api", "Discount codes: API and migration", 14, "task"),
    assign("b0000002", "frontend", "f1-code-field", "Checkout: a field for the discount code", 11, "task"),
    assign("b0000003", "reviewer", "r1-pricing-review", "Review the pricing rules", 40, "review"),
    { t: "done", task: "r1-pricing-review", worker: "reviewer", by: "worker", ts: now - 22 * MIN, summary: "Two nits, nothing blocking", verdict: "approved" },
    { t: "wait", worker: "docs", on: "backend", text: "the discount endpoint", dir, by: "worker", ts: now - 8 * MIN },
    { t: "ask", id: "a0000009", text: LEAD_QUESTION, options: ["continue", "yes", "no", "run the tests"], dir, ts: now - 2 * MIN }, // the answer options and the decision inbox of the room
  ];
  for (const e of events) if (appendQueue(q, session, e) !== "ok") throw new Error(`seeding the demo queue failed at ${e.t}`);
}

// ---- the shots ----

export interface RoomCtx {
  url: string; demo: string; session: string; workspace: string; cwd: string; pi: PiKit; piPath: string; hd: Hd;
  /** the tab of the plain demo panes: closed first, so the room holds exactly the six pi agents of this file */
  oldTab: string;
  open(w: number, h: number, phone: boolean, scale?: number): Promise<{ ctx: BrowserContext; page: Page }>;
  shot(page: Page, name: string, o?: { clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;
  sleep(ms: number): Promise<void>;
  waitUntil(what: string, f: () => Promise<boolean> | boolean, timeout?: number): Promise<void>;
  out: string;
  /** Scratch dir for the theme blend pair (light.png, dark.png); the docs keep only the blended result. */
  themesDir?: string | undefined;
}

/** A new tab with one fake pi agent: the process, the planted file, the name, the state. */
function addAgent(k: RoomCtx, role: string): string {
  const created = json(k.hd(k.session, "tab", "create", "--workspace", k.workspace, "--cwd", k.cwd, "--label", role, "--no-focus")).result;
  const pane = created.root_pane.pane_id as string;
  k.hd(k.session, "pane", "run", pane, `exec ${k.piPath} 100000`);
  k.pi.plant(k.session, pane, role);
  if (role !== "lead") k.pi.rename(k.session, pane, role); // the lead is the pane WITHOUT a name
  return pane;
}

/** All room shots: the team of `shop` as the product shows it (the lead asks a question, the others work, wait, finished). */
export async function shootRoom(k: RoomCtx): Promise<void> {
  const { pi, session, hd } = k;
  plantRoomFiles(k.demo, k.cwd);
  const pane: Record<string, string> = {};
  pane.lead = addAgent(k, "lead");
  hd(session, "tab", "close", k.oldTab); // after the first new tab (the last tab of a workspace takes the workspace with it) and before the names (the old panes hold backend, tests, docs)
  for (const role of ROLES.filter((r) => r !== "lead")) pane[role] = addAgent(k, role);
  plantQueue(hd, k.demo, session, k.cwd, { lead: pane.lead!, roles: Object.fromEntries(ROLES.filter((r) => r !== "lead").map((r) => [r, pane[r]!])) });
  // the states: the lead and the tests finished (done), the backend and the frontend work, docs and the reviewer are idle
  for (const r of ["backend", "frontend"]) pi.report(session, pane[r]!, "working");
  for (const r of ["docs", "reviewer"]) pi.report(session, pane[r]!, "idle");
  pi.finish(session, pane.tests!);
  pi.finish(session, pane.lead!);
  await k.sleep(2000);

  const room = `${k.url}/#/s/${session}/room`;
  const ready = async (page: Page): Promise<void> => {
    await page.goto(room);
    await page.getByTestId("room-hero").waitFor();
    await k.waitUntil("the lead's question", async () => (await page.getByTestId("room-hero").innerText()).includes(LEAD_QUESTION), 60_000);
    await k.waitUntil("six cards", async () => (await page.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])').count()) === 6, 60_000);
    await k.waitUntil("the activity rows", async () => (await page.locator('[data-testid="card-activity-bars"]').count()) >= 1, 15_000).catch(() => console.log("no activity bars on the cards (the shots show the cards without)"));
  };

  // desktop: the hero with the question, the quick replies and the reply field, the roster cards under it (a tall window: every group of cards shows)
  const d = await k.open(1440, 1700, false);
  await ready(d.page);
  // as tall as the content: a waiting agent adds a row of cards, so no fixed height fits
  const roster = (await d.page.getByTestId("room-roster").boundingBox())!;
  await d.page.setViewportSize({ width: 1440, height: Math.ceil(roster.y + roster.height + 32) });
  await k.sleep(1000);
  await d.page.mouse.move(2, 2);
  const roomLight = await k.shot(d.page, "team-room-desktop");
  if (k.themesDir !== undefined) {
    mkdirSync(k.themesDir, { recursive: true });
    writeFileSync(join(k.themesDir, "light.png"), roomLight);
    await d.page.emulateMedia({ colorScheme: "dark" });
    await k.sleep(1000);
    await d.page.mouse.move(2, 2);
    writeFileSync(join(k.themesDir, "dark.png"), await d.page.screenshot());
  }
  await d.ctx.close();

  // the drawer of the backend on its card
  const dr = await k.open(1440, 1250, false);
  await ready(dr.page);
  await dr.page.getByTestId(`room-card-${pane.backend}`).click();
  await dr.page.getByTestId("room-drawer").waitFor();
  await dr.page.getByTestId("room-drawer-tab-conversation").click(); // the page's text describes the thread
  await k.sleep(2500);
  await k.shot(dr.page, "team-room-drawer");
  await dr.ctx.close();

  // the command menu over the room
  const cm = await k.open(1280, 1000, false);
  await ready(cm.page);
  await cm.page.keyboard.press("Control+k");
  await cm.page.getByTestId("cmd").waitFor();
  await k.shot(cm.page, "command-menu");
  await cm.ctx.close();

  // the phone: the room, then the drawer the hero's Reply opens
  const ph = await k.open(390, 1300, true, 2);
  await ready(ph.page);
  await k.shot(ph.page, "team-room-phone");
  await ph.page.getByTestId("room-hero-open-chat").click();
  await ph.page.getByTestId("room-drawer").waitFor();
  await k.shot(ph.page, "team-room-phone-chat");
  await ph.ctx.close();

  // the worker queue
  const q = await k.open(1440, 1260, false);
  await q.page.goto(`${room}/queue`);
  await q.page.getByTestId("room-queue").waitFor();
  await k.waitUntil("the queued work", async () => (await q.page.locator('[data-testid^="room-queue-worker-"]').count()) >= 3, 60_000);
  await k.shot(q.page, "room-queue");
  await q.ctx.close();
}
