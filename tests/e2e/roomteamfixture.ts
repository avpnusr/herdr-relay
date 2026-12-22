// The fixture of the Phase D room e2e [lc67 D8]: the team (the lead and the worker `backend`), the planted queue log and the team's state.json.
// Nothing of the real home is touched: the queue dir lives under the harness home (the app's HOME) and the state.json under the throwaway session's cwd.
// The queue log carries the REAL event lines (src/shared/queue.ts) and the state.json the REAL shape (src/server/queuefile.ts readTeam): the panes, the terminal ids and the start time of the role.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, rawClient, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import type { PiFixture, PiPane } from "./pifixture.ts";

export interface Team {
  s: Throwaway; lead: PiPane; worker: PiPane;
  proj: string; leadTerminal: string; workerTerminal: string; workerFile: string;
  /** the pi session file of the lead pane (a state report must carry it, else the plant is wiped) */
  leadFile: string;
  /** the extra worker panes (named agents) of the team */
  extra: PiPane[];
}

/** The queue dir of the app (its HOME is the harness home): 0700, a real path. */
export const queueDir = (h: Harness): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};

/** The pi session file of a lane: the session header, the name point (the lane is "<session>.<role>"), a user turn and an assistant turn with the model. */
export const laneFile = (s: Throwaway, role: string, model: string, at = Date.now()): string => {
  const day = new Date(at).setHours(0, 0, 0, 0); // right after midnight the earlier turns must not fall into yesterday: the model chip is today's
  const iso = (ms: number): string => new Date(Math.max(day, ms)).toISOString();
  return [
    JSON.stringify({ type: "session", version: 3, id: "lc67d8", timestamp: iso(at - 120_000), cwd: s.cwd }),
    JSON.stringify({ type: "session_info", name: `${s.name}.${role}`, timestamp: iso(at - 120_000) }),
    JSON.stringify({ type: "message", timestamp: iso(at - 90_000), message: { role: "user" } }),
    JSON.stringify({ type: "message", timestamp: iso(at - 60_000), message: { role: "assistant", stopReason: "stop", provider: "claude-bridge", model } }),
  ].join("\n") + "\n";
};

/** The terminal id of a pane (the state.json matches a pane by the gen of its terminal). */
export const terminalOf = (s: Throwaway, pane: string): string => {
  const list = JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string; terminal_id: string }[] } };
  const p = list.result.panes.find((x) => x.pane_id === pane);
  assert.ok(p !== undefined, `herdr knows the terminal of ${pane}`);
  return p.terminal_id;
};
/** Waits until the APP's tree shows the pane with one of the statuses (the truth of the app, not of herdr). */
export const waitTreeStatus = async (h: Harness, s: Throwaway, pane: string, statuses: string[], timeout = 20_000): Promise<string> => {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: s.name });
    let out = "";
    await waitUntil(`the tree to show ${pane} as ${statuses.join(" or ")}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string }> } } | undefined;
      const st = m?.tree?.panes?.[pane]?.status;
      if (st === undefined || !statuses.includes(st)) return false;
      out = st;
      return true;
    }, timeout);
    return out;
  } finally { c.close(); }
};

/** The team: the lead (unnamed -> the role `lead`, the persona Milo) and the worker `backend` (Kit), both planted with a session file. */
export interface TeamOpts {
  /** the state of the worker pane (the default: working) */
  workerState?: "working" | "idle" | "done";
  /** the content of the worker's pi session file */
  workerFile?: (s: Throwaway) => string;
  /** the state of the lead pane (the default: working) */
  leadState?: "working" | "idle";
  /** [lc67 p5] the AGENT NAME of the lead pane: fx13 identifies the lead by the RECORDED pane (pi + the same terminal gen), so the name is free; it is only for the case that wants a named lead */
  leadName?: string;
  /** report the wanted state DIRECTLY (no working->idle cycle): herdr counts a cycle as a FINISHED agent ("done") */
  fresh?: boolean;
  /** extra worker panes (named agents: "frontend", "tests", ...) */
  extraWorkers?: { name: string; state?: "working" | "idle" }[];
}

export async function team(h: Harness, fx: PiFixture, o: TeamOpts = {}): Promise<Team> {
  const workerState = o.workerState ?? "working";
  const s = await h.newSession();
  const leadFile = fx.sessionFile("rt-lead.jsonl", "");
  const lead = o.leadName === undefined
    ? await fx.plantedPane("rt-lead", o.leadState ?? "working", leadFile, s)
    : await fx.namedPlantedPane(o.leadName, o.leadState ?? "working", leadFile, s, o.fresh === true ? { fresh: true } : undefined);
  const content = o.workerFile === undefined ? "" : o.workerFile(s);
  const workerFile = fx.sessionFile("rt-backend.jsonl", content);
  const worker = await fx.namedPlantedPane("backend", workerState === "done" ? "working" : workerState, workerFile, s, o.fresh === true ? { fresh: true } : undefined);
  if (workerState === "done") {
    // herdr marks an agent "done" when it goes working -> idle (the report needs the session path, else it is dropped)
    for (let attempt = 0; attempt < 5; attempt++) {
      fx.markWithSession(s, worker.pane, "working", workerFile);
      await waitTreeStatus(h, s, worker.pane, ["working"], 10_000).catch(() => {});
      fx.markWithSession(s, worker.pane, "idle", workerFile);
      const st = await waitTreeStatus(h, s, worker.pane, ["done"], 10_000).then(() => "done").catch(() => "");
      if (st === "done") break;
    }
  }
  const extra: PiPane[] = [];
  for (const w of o.extraWorkers ?? []) extra.push(await fx.namedPlantedPane(w.name, w.state ?? "idle", undefined, s, { fresh: true }));
  return { s, lead, worker, proj: realpathSync(s.cwd), leadTerminal: terminalOf(s, lead.pane), workerTerminal: terminalOf(s, worker.pane), workerFile, leadFile, extra };
}

/** The team's state.json: the panes, the terminal ids and (optionally) the start time of the role (the "relaunched" rule). */
export function writeState(t: Team, started?: number): void {
  mkdirSync(join(t.proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  const role: Record<string, unknown> = { pane: t.worker.pane, terminal: t.workerTerminal };
  if (started !== undefined) role.started = started;
  const p = join(t.proj, ".herdr-team", "state.json");
  writeFileSync(p, JSON.stringify({ session: t.s.name, dir: t.proj, prefix: "lead", lead_pane: t.lead.pane, lead_terminal: t.leadTerminal, roles: { backend: role } }), { mode: 0o600 });
  chmodSync(p, 0o600);
}

/** The queue log of the session: the real event lines, one per line. */
export function plantQueue(h: Harness, t: Team, lines: string[]): void {
  const p = join(queueDir(h), `${t.s.name}.jsonl`);
  writeFileSync(p, lines.map((l) => `${l}\n`).join(""), { mode: 0o600 });
  chmodSync(p, 0o600);
}

/** The event id of an assignment: 8 hex chars, unique per task (the queue ignores a repeated id). */
const idOf = (task: string): string => {
  let h = 2166136261;
  for (let i = 0; i < task.length; i++) { h ^= task.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, "0").slice(0, 8);
};

/** An assignment event: the lead gives the worker a task with a title. */
export const assignLine = (t: Team, task: string, title: string, at: number, by: "lead" | "worker" = "lead", from = "lead"): string =>
  JSON.stringify({ t: "assign", id: idOf(task), task, worker: "backend", from, by, kind: "task", title, dir: t.proj, ts: at });

/** A review assignment: the lead asks the worker to review something. */
export const reviewAssignLine = (t: Team, task: string, title: string, at: number, from = "lead"): string =>
  JSON.stringify({ t: "assign", id: idOf(task), task, worker: "backend", from, by: "lead", kind: "review", title, dir: t.proj, ts: at });

/** A done event: the worker finished the task (a review may carry a verdict). */
export const doneLine = (t: Team, task: string, summary: string, at: number, verdict?: "approved" | "changes"): string =>
  JSON.stringify({ t: "done", task, worker: "backend", by: "worker", ts: at, summary, ...(verdict !== undefined ? { verdict } : {}) });

/** A declared wait: the worker waits for another role. */
export const waitLine = (t: Team, worker: string, on: string, text: string, at: number): string =>
  JSON.stringify({ t: "wait", worker, on, text, dir: t.proj, by: "worker", ts: at });

/** [lc67 p5] An ask: the lead asks the owner a question (with optional options). */
export const askLine = (t: Team, text: string, options?: string[], task?: string, at = Date.now()): string =>
  JSON.stringify({ t: "ask", id: idOf(`ask:${text}`), text, ...(options !== undefined ? { options } : {}), ...(task !== undefined ? { task } : {}), dir: t.proj, ts: at });

/** [lc67 p5] An askclear: the ask of that task (or the one without a task) is gone. */
export const askClearLine = (t: Team, task?: string): string =>
  JSON.stringify({ t: "askclear", ...(task !== undefined ? { task } : {}) });

// ---- the page -----------------------------------------------------------------------------------------------------------------

/** The browser contexts of the open pages: the afterEach closes them. */
export const contexts: BrowserContext[] = [];

export async function open(h: Harness, size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems; log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page); // BEFORE the first navigation
  return { page: p.page, problems: p.problems, log };
}
export const roomUrl = (h: Harness, s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
export const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
export const cards = (page: Page) => page.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])');

export async function clean(page: Page, problems: Problems, log: WsLog): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => String(m.code ?? ""));
  assert.deepEqual(errors.filter((c) => c !== "no_conversation"), [], "no error frames from the server");
}

export async function openRoom(page: Page, h: Harness, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(h, s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
}

/** Waits until the room shows exactly `n` agent cards. */
export const waitCards = (page: Page, n: number): Promise<void> => waitUntil(`${n} cards`, async () => (await cards(page).count()) === n, 30_000);
