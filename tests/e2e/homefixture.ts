// Shared Home data fixture: deterministic 0, 1 or 50 sessions with mixed states (running, disconnected, incompatible,
// stopped), working/blocked/done/idle/unknown agent panes, projects and long names. attachHomeFixture() rewrites the
// real server's list/tree frames for a page to these synthetic sessions; the real app/server and login are still used,
// so later Home e2e tests only call makeHomeFixture + attachHomeFixture (no real 50-session herdr host).
import type { Page } from "playwright-core";
import type { AgentStatus, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { installWsFault, type WsFault } from "./wsfault.ts";

export interface HomeFixtureOptions {
  /** 0, 1 or 50 (any count works; 0 = empty host, 1 = one running session, 50 = mixed states). Default 1. */
  count?: number;
  /** Base time for pane ages (`since`); default Date.now(). */
  now?: number;
}

export interface HomeFixture {
  readonly count: number;
  readonly now: number;
  readonly sessions: readonly SessionSummary[];
  list(): SessionSummary[];
  tree(session: string): SessionTree | undefined;
  has(session: string): boolean;
}

const STATES: SessionState[] = ["running", "disconnected", "incompatible", "stopped"];
const PROJECTS = ["shop", "docs", "blog", "billing", "search", "infra", "mobile", "desk"];
const EMPTY_COUNTS = (): Record<AgentStatus, number> => ({ idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 });

function sessionName(i: number): string {
  const project = PROJECTS[i % PROJECTS.length]!;
  const num = String(i + 1).padStart(2, "0");
  // Every 11th session (not the first) has a long name for wrapping/layout tests; still <= 64 chars and valid isSessionName.
  if (i > 0 && i % 11 === 0) {
    const long = `${project}-checkout-refunds-observability-reconciliation-${num}`;
    return long.length <= 64 ? long : long.slice(0, 64);
  }
  return `${project}-${num}`;
}

const gen = (i: number, n: number): string => ((i * 16 + n) & 0xffffffff).toString(16).padStart(8, "0");

function agentPane(o: {
  paneId: string; tabId: string; workspaceId: string; agentName: string; status: AgentStatus;
  cwd: string; since: number; i: number; n: number;
}): PaneNode {
  return {
    paneId: o.paneId, tabId: o.tabId, workspaceId: o.workspaceId,
    agent: "pi", agentName: o.agentName, status: o.status,
    cwd: o.cwd, title: "pi", since: o.since, gen: gen(o.i, o.n),
  };
}

function runningTree(name: string, i: number, rIndex: number, now: number): { tree: SessionTree; counts: Record<AgentStatus, number> } {
  const ws = `w${i + 1}`;
  const t1 = `${ws}:t1`;
  const t2 = `${ws}:t2`;
  const project = PROJECTS[i % PROJECTS.length]!;
  const cwd = `/home/u/dev/${project}`;
  const leadStatus: AgentStatus = rIndex % 4 === 0 ? "blocked" : rIndex % 4 === 3 ? "idle" : "working";
  const backendStatus: AgentStatus = rIndex % 5 === 4 ? "blocked" : "working";
  const testsStatus: AgentStatus = rIndex % 3 === 0 ? "idle" : rIndex % 3 === 1 ? "working" : "unknown";
  const reviewerStatus: AgentStatus = rIndex % 2 === 0 ? "done" : "idle";
  const panes: Record<string, PaneNode> = {
    [`${ws}:p1`]: agentPane({
      paneId: `${ws}:p1`, tabId: t1, workspaceId: ws, agentName: "lead", status: leadStatus,
      cwd, since: now - ((leadStatus === "blocked" ? 5 : 2) + rIndex) * 60_000, i, n: 1,
    }),
    [`${ws}:p2`]: agentPane({
      paneId: `${ws}:p2`, tabId: t1, workspaceId: ws, agentName: "backend", status: backendStatus,
      cwd, since: now - (3 + rIndex) * 60_000, i, n: 2,
    }),
    [`${ws}:p3`]: agentPane({
      paneId: `${ws}:p3`, tabId: t1, workspaceId: ws, agentName: "tests", status: testsStatus,
      cwd, since: now - (4 + rIndex) * 60_000, i, n: 3,
    }),
    [`${ws}:p4`]: agentPane({
      paneId: `${ws}:p4`, tabId: t2, workspaceId: ws, agentName: "reviewer", status: reviewerStatus,
      cwd, since: now - (reviewerStatus === "done" ? 1 : 2) * 60_000, i, n: 4,
    }),
    [`${ws}:p5`]: {
      paneId: `${ws}:p5`, tabId: t2, workspaceId: ws, cwd, title: "shell", since: now - 10 * 60_000,
    },
  };
  const tree: SessionTree = {
    name, instance: `fixture-${i + 1}`, focusedTabId: t1,
    workspaces: [{
      workspaceId: ws, label: "team",
      tabs: [
        { tabId: t1, label: "team", paneIds: [`${ws}:p1`, `${ws}:p2`, `${ws}:p3`] },
        { tabId: t2, label: "checks", paneIds: [`${ws}:p4`, `${ws}:p5`] },
      ],
    }],
    panes,
  };
  const counts = EMPTY_COUNTS();
  for (const p of Object.values(panes)) if (p.status !== undefined) counts[p.status]++;
  return { tree, counts };
}

const EMPTY_TREE = (name: string): SessionTree => ({ name, instance: "", workspaces: [], panes: {} });

const cloneSummary = (s: SessionSummary): SessionSummary => ({ ...s, counts: { ...s.counts } });

export function makeHomeFixture(opts: HomeFixtureOptions = {}): HomeFixture {
  const count = opts.count ?? 1;
  if (!Number.isInteger(count) || count < 0) throw new Error(`makeHomeFixture: count must be a non-negative integer, got ${String(opts.count)}`);
  const now = opts.now ?? Date.now();
  const sessions: SessionSummary[] = [];
  const trees = new Map<string, SessionTree>();
  let rIndex = 0;
  for (let i = 0; i < count; i++) {
    const name = sessionName(i);
    const state: SessionState = count === 1 ? "running" : STATES[i % STATES.length]!;
    const project = PROJECTS[i % PROJECTS.length]!;
    let counts: Record<AgentStatus, number>;
    if (state === "running") {
      const made = runningTree(name, i, rIndex++, now);
      trees.set(name, made.tree);
      counts = made.counts;
    } else {
      trees.set(name, EMPTY_TREE(name));
      counts = EMPTY_COUNTS();
    }
    sessions.push({
      name, state,
      directory: `/home/u/dev/${project}`,
      ...(state === "stopped" ? {} : { version: state === "incompatible" ? "0.8.0" : "0.9.5" }),
      counts,
      // one stopped default-like session makes deletion/default flags testable without changing any state logic
      ...(i === 3 && count > 1 && state === "stopped" ? { default: true } : {}),
    });
  }
  return {
    count, now,
    sessions,
    list: () => sessions.map(cloneSummary),
    tree: (session) => {
      const t = trees.get(session);
      return t === undefined ? undefined : structuredClone(t);
    },
    has: (session) => trees.has(session),
  };
}

/**
 * Attach a HomeFixture to a page's WebSocket (before first navigation). The real server's `list` and `tree` frames are
 * replaced with the fixture data; every other server frame (settings, diag, usage, activity, setup) passes through.
 * Returns the WsFault so a test can also hold/drop frames and inspect what the page sent.
 */
export async function attachHomeFixture(page: Page, fx: HomeFixture): Promise<WsFault> {
  return installWsFault(page, {
    rewrite: (m) => {
      if (m.t === "list") return { ...m, sessions: fx.list() };
      if (m.t === "tree" && typeof m.tree === "object" && m.tree !== null) {
        const name = (m.tree as { name?: unknown }).name;
        if (typeof name === "string" && fx.has(name)) {
          const tree = fx.tree(name);
          if (tree !== undefined) return { ...m, tree };
        }
      }
      return undefined;
    },
  });
}
