// Session hub: polls `herdr session list` and keeps one watcher per session.
// Running sessions: ping (protocol check), events.subscribe (global types + one
// pane.agent_status_changed per pane, M0), and a serialized snapshot re-read per
// invalidation (events are invalidation signals only, never replayed). A slow
// 5 s re-read is the safety net. Events are coalesced: N events during a read
// trigger exactly one re-read. Socket close = disconnected + retry with backoff;
// a missing/stale socket or refused connection = stopped. The instance id is
// `<socket inode>-<connection counter>`: it changes on every herdr restart and
// on every reconnect, so a stale client instance can never address a pane (H1).
import { createHash, randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { listSessions, validReachRoot, type CliSession, type Reach } from "./herdr/cli.ts";
import { childEnv } from "./herdr/env.ts";
import { HerdrSocket, requestOnce } from "./herdr/socket.ts";

const CONTAINER_MAX_BUF = 1024 * 1024; // [T6-fix2 O2] a container session's line cap (the hostile server is bounded); hosts keep the 8 MiB default
import { hardenTree } from "./containertree.ts";
import { stampSince, type SinceMap } from "./panesince.ts";
import { SCREEN_MAX_CHARS } from "./workernotice.ts";
import { editorState, replyBlocked } from "./editorstate.ts";
import { isSessionName, isTabId, clampSize } from "./ids.ts";
import { sanitizeLabel } from "../shared/text.ts";
import type {
  AgentStatus, SessionState, SessionSummary, SessionTree, PaneNode, TabNode, WorkspaceNode, TabLayout, PaneRect,
} from "../shared/protocol.ts";
import { PROTOCOL } from "../shared/protocol.ts";
import { promptAllowed } from "../shared/prompt.ts";
import { foldLabel, RENAME_NEEDS_FROM } from "../shared/tablabel.ts";
import { markerUsed } from "../shared/teamfeed.ts";
import { REPORT_KEYS, REPORT_MODEL_MAX, REPORT_SESSION_RE } from "../shared/modellink.ts";

export interface Hub {
  sessions(): SessionSummary[];
  /** Queued poll: an immediate tick when idle, a run-again flag while one runs (one timer chain). */
  refresh(): void;
  tree(name: string): SessionTree | undefined;
  /** [lc62] epoch ms when the pane last ENTERED working; undefined when unknown or never worked. Sync, no herdr call. */
  workedAt(name: string, paneId: string): number | undefined;
  onList(fn: (s: SessionSummary[]) => void): () => void;
  onTree(name: string, fn: (t: SessionTree | { disconnected: true }) => void): () => void;
  instanceOf(name: string): string | undefined;
  paneExists(name: string, pane: string, instance: string): boolean;
  paneSize(name: string, pane: string): { cols: number; rows: number } | undefined;
  /** Whether the snapshot reports scrollback for the pane (max_offset_from_bottom > 0); undefined when unknown (H1 gate fails, no snapshot pane, bad value). Sync, no herdr call. */
  hasScrollback(name: string, pane: string, instance: string): boolean | undefined;
  /** The pane's pi session file path (host sessions only; a container's herdr server is adversarial). Sync, no herdr call; undefined when any gate fails. */
  agentSessionPath(name: string, pane: string, instance: string): string | undefined;
  /** [lc90-t5b] the model-switch binding gate: existence + gen (no blocked/status refusals), host only, pi pane only. */
  modelGate(name: string, pane: string, instance: string, gen: string): ModelGate;
  /** Scrollback text (pane.read, source recent). Gates paneExists/instance; throws code errors. With {ansi:true}: recent-unwrapped, format ansi, 3000 lines (scroll spike). */
  history(name: string, pane: string, instance: string, opts?: { ansi?: boolean }): Promise<string>;
  /** The pane's visible screen text (pane.read, source visible); same gates as history; throws code errors. */
  screen(name: string, pane: string, instance: string): Promise<string>;
  /** The reply-box gate (sync, from the cached tree): may this pane be prompted right now? */
  promptGate(name: string, pane: string, instance: string, gen: string): PromptGate;
  /** Deliver one prompt text to the pane's agent through herdr's agent.prompt. Rejects Error(code); the text never reaches a log or an Error.
   *  requireEmpty: a machine send (queue brief / lead notice) needs positive "empty" at this last step; anything else refuses "draft". */
  prompt(name: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }): Promise<void>;
  /** The rename gate (sync, from the cached tree): may this tab take this label right now? */
  tabExists(name: string, tab: string, instance: string): boolean;
  tabGate(name: string, tab: string, instance: string, label: string, from?: string): TabGate;
  /** Rename a tab through herdr's tab.rename. Rejects Error(code); the label never reaches a log or an Error. */
  renameTab(name: string, tab: string, instance: string, label: string, from?: string): Promise<void>;
  close(): void;
}

/** [lc90-t5b] the model-switch binding gate answer: ok, or a closed code. */
export type ModelGate = { ok: true } | { ok: false; code: "gone" | "not_pi" | "container" };

/** The rename gate answer (tab rename spec): ok (with unchanged when the label is already its own), or the code the ws layer forwards. */
export type TabGate =
  | { ok: true; unchanged: boolean }
  | { ok: false; code: "not_found" | "exists"; why: "gone" | "from" | "duplicate" };

// herdr's tab.rename error codes -> ours (spike D4): tab_not_found -> not_found; herdr has no
// 'bad label' code, so everything else (invalid_request included) is failed.
const HERDR_TAB_CODE: Partial<Record<string, "not_found">> = {
  tab_not_found: "not_found",
};

/** The reply-box gate answer (reply box spec): ok, or the code the ws layer forwards plus a why for tests. */
export type PromptGate =
  | { ok: true }
  | { ok: false; code: "not_found" | "blocked" | "bad_request"; why: "gone" | "gen" | "not_agent" | "blocked" | "status" };

// herdr's agent.prompt error codes -> ours (spike D5). Anything unmapped is failed.
const HERDR_PROMPT_CODE: Partial<Record<string, "blocked" | "not_found">> = {
  agent_blocked: "blocked",
  agent_not_found: "not_found",
  agent_not_ready: "not_found",
};

// ONLY spike-verified types (M0 item 6): an unknown type makes the WHOLE subscribe
// fail (e2e BUG B: the retry loop pushed ~17 identical trees/s)
const GLOBAL_SUBS = [
  "workspace.created", "workspace.updated", "workspace.renamed", "workspace.moved", "workspace.closed",
  "tab.created", "tab.closed", "tab.renamed", "tab.moved",
  "pane.created", "pane.updated", "pane.moved", "pane.closed",
  "layout.updated", "pane.agent_detected",
].map((type) => ({ type }));

const BOOT = randomBytes(4).toString("hex"); // instance prefix: unique per app process (M3)
const SLOW_REREAD_MS = 5000; // safety net re-read (spike-m0 decision)
const RESUB_MIN_GAP_MS = 1000; // a failing subscribe must not loop the probe at full speed
const MAX_BACKOFF_MS = 30_000;


const AGENT_STATUSES: AgentStatus[] = ["idle", "working", "blocked", "done", "unknown"];
const agentStatus = (s: unknown): AgentStatus =>
  AGENT_STATUSES.includes(s as AgentStatus) ? (s as AgentStatus) : "unknown";

const emptyCounts = (): Record<AgentStatus, number> => ({ idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 });

interface Watcher {
  name: string;
  directory: string;
  socketPath: string;
  env?: NodeJS.ProcessEnv; // [lc35] a container session's reach env (XDG_CONFIG_HOME = the synthetic root)
  default: boolean; // herdr's default flag: the client hides Delete for this session
  listed: boolean; // running flag from the session list (truth)
  state: SessionState;
  version?: string;
  tree?: SessionTree;
  raw?: Record<string, any>;
  sock?: HerdrSocket;
  subPaneIds?: string[]; // per-pane agent subscriptions currently held
  subUnsub?: () => void;
  instanceIno?: string; // socket inode the instance was derived from (restart detection)
  treeJson?: string; // last notified tree (identical trees are not re-pushed, e2e BUG B)
  paneSince?: SinceMap; // [lc47 B2] epoch-ms stamp per agent pane; cleared on an instance change, never on a disconnect
  lastTerms?: Map<string, string | undefined>; // terminal ids of the last snapshot (restart detection)
  unverified?: boolean; // a subscription was lost: refuse the old instance until the next read (H1)
  lossEpoch: number; // bumped on every loss/connect: reads requested in an older epoch are discarded
  lastResubAt?: number;
  resubTimer?: NodeJS.Timeout | null; // a postponed resubscribe (never dropped)
  reReadTimer?: NodeJS.Timeout | null; // [T6-fix M2] a container's coalesced re-read
  resubPending?: boolean;
  dirty: boolean;
  pumping: boolean;
  connCounter: number;
  instance?: string;
  lastReadAt: number;
  lastReadAttemptAt?: number; // [T6-fix2 O1] a container's gate stamps BEFORE the request, so a hostile server failing every read is still bounded
  containerReadFails?: number; // consecutive failed/invalid reads (a container): the backoff source
  nextAttemptAt: number;
  backoffMs: number;
  wasUp: boolean;
  gone: boolean;
}

// --- snapshot -> SessionTree (field names per M0 / docs/spike-m0.md) ---------------------------
/** The pane's opaque generation: first 8 hex of the sha256 of its terminal id (reply box spec).
 * Pane ids are not reused within one herdr server, but a restart reuses them with a NEW terminal
 * id - gen changes then (spike D6). Undefined for anything but a non-empty string; never the id itself. */
export function paneGen(terminalId: unknown): string | undefined {
  if (typeof terminalId !== "string" || terminalId.length === 0) return undefined;
  return createHash("sha256").update(terminalId).digest("hex").slice(0, 8);
}

/** [w8869] The model a pane's own pi reports through herdr pane tokens: display only, never proof of a reply.
 *  Own keys only; a hostile or mismatched token set gives undefined, with nothing logged. */
export function reportedModel(a: unknown): { provider: string; model: string } | undefined {
  try {
    if (typeof a !== "object" || a === null || Array.isArray(a)) return undefined;
    const entry = a as Record<string, unknown>;
    const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
    if (!own(entry, "agent") || !own(entry, "agent_session") || !own(entry, "tokens")) return undefined;
    if (entry.agent !== "pi") return undefined;
    const tokens = entry.tokens;
    const session = entry.agent_session;
    if (typeof tokens !== "object" || tokens === null || Array.isArray(tokens)) return undefined;
    if (typeof session !== "object" || session === null || Array.isArray(session)) return undefined;
    if (!own(tokens, REPORT_KEYS.provider) || !own(tokens, REPORT_KEYS.model) || !own(tokens, REPORT_KEYS.session)) return undefined;
    if (!own(session, "value")) return undefined;
    const path = (session as Record<string, unknown>).value;
    if (typeof path !== "string" || path.length === 0) return undefined;
    const hash = createHash("sha256").update(path).digest("hex").slice(0, 16);
    const claimed = (tokens as Record<string, unknown>)[REPORT_KEYS.session];
    if (typeof claimed !== "string" || !REPORT_SESSION_RE.test(claimed) || claimed !== hash) return undefined;
    const provider = (tokens as Record<string, unknown>)[REPORT_KEYS.provider];
    const model = (tokens as Record<string, unknown>)[REPORT_KEYS.model];
    if (typeof provider !== "string" || typeof model !== "string" || model.length > REPORT_MODEL_MAX) return undefined;
    const used = markerUsed({ provider, model });
    if (used === undefined) return undefined;
    return { provider: used.provider, model: used.model };
  } catch {
    return undefined;
  }
}

function mapSnapshot(name: string, instance: string, snap: any): { tree: SessionTree; raw: Record<string, any> } {
  const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
  const str = (x: unknown, fallback = ""): string => (typeof x === "string" ? sanitizeLabel(x) : fallback);

  const agentsByPane = new Map<string, any>();
  for (const a of arr(snap?.agents)) if (typeof a?.pane_id === "string") agentsByPane.set(a.pane_id, a);

  const panes: Record<string, PaneNode> = {};
  for (const p of arr(snap?.panes)) {
    if (typeof p?.pane_id !== "string") continue;
    const agent = agentsByPane.get(p.pane_id);
    const reported = reportedModel(agent);
    panes[p.pane_id] = {
      paneId: p.pane_id,
      tabId: str(p.tab_id),
      workspaceId: str(p.workspace_id),
      agent: agent?.agent !== undefined ? str(agent.agent) : undefined,
      agentName: agent?.name !== undefined ? str(agent.name) : undefined,
      status: agent !== undefined ? agentStatus(agent.agent_status) : undefined, // undefined = shell, not an unknown agent
      ...(reported !== undefined ? { reported } : {}),
      gen: agent !== undefined ? paneGen(p?.terminal_id) : undefined, // only agent panes; from the pane's terminal id, never it
      cwd: typeof p.cwd === "string" ? sanitizeLabel(p.cwd, 1024) : "", // agent-controlled: capped at 1024, CSS ellipsis client-side
      title: str(p.terminal_title_stripped ?? p.terminal_title),
    };
  }

  const layoutsByTab = new Map<string, any>();
  for (const l of arr(snap?.layouts)) if (typeof l?.tab_id === "string") layoutsByTab.set(l.tab_id, l);

  // A tab's panes come from the snapshot (the truth), never from the layout alone;
  // a usable layout only orders them.
  const realPanesOfTab = (tabId: string): string[] =>
    arr(snap?.panes).filter((p) => p?.tab_id === tabId && typeof p?.pane_id === "string").map((p) => p.pane_id);

  // Layout mapping with full validation (plan Global Constraints): rects relative to
  // the layout area; NaN/negative/out-of-area/overlapping rects and panes that are
  // not in the tab mean NO layout (the client falls back to an even grid). A zoomed
  // layout maps the unzoomed rects as-is.
  const layoutFor = (tabId: string, paneIdsOfTab: Set<string>): TabLayout | undefined => {
    const l = layoutsByTab.get(tabId);
    if (!l) return undefined;
    const area = l?.area;
    // typeof first: Number() would coerce null/""/true/"5" into valid numbers
    if (typeof area?.x !== "number" || typeof area?.y !== "number" || typeof area?.width !== "number" || typeof area?.height !== "number") return undefined;
    const ax = area.x, ay = area.y, aw = area.width, ah = area.height;
    if (![ax, ay, aw, ah].every(Number.isFinite) || ax < 0 || ay < 0 || aw <= 0 || ah <= 0) return undefined;
    const rects: PaneRect[] = [];
    const seen = new Set<string>();
    for (const lp of arr(l?.panes)) {
      const pid = lp?.pane_id;
      const r = lp?.rect;
      if (typeof pid !== "string" || !paneIdsOfTab.has(pid)) return undefined; // pane not in the tab
      if (seen.has(pid)) return undefined; // a duplicated pane id is inconsistent (two rects standing in for another pane)
      seen.add(pid);
      if (typeof r?.x !== "number" || typeof r?.y !== "number" || typeof r?.width !== "number" || typeof r?.height !== "number") return undefined; // no Number() coercion
      const x = r.x, y = r.y, w = r.width, h = r.height;
      if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0) return undefined; // NaN/negative
      if (x < ax || y < ay || x + w > ax + aw || y + h > ay + ah) return undefined; // outside the area
      rects.push({ paneId: pid, x: x - ax, y: y - ay, w, h });
    }
    if (rects.length === 0) return undefined;
    if (rects.length !== paneIdsOfTab.size) return undefined; // a tab pane without a rect cannot be placed
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return undefined; // overlap
      }
    }
    const layout: TabLayout = { width: aw, height: ah, panes: rects };
    const focused = typeof l?.focused_pane_id === "string" && rects.some((r2) => r2.paneId === l.focused_pane_id) ? l.focused_pane_id : undefined;
    if (focused !== undefined) layout.focusedPane = focused;
    return layout;
  };

  const workspaces: WorkspaceNode[] = [];
  for (const ws of arr(snap?.workspaces)) {
    if (typeof ws?.workspace_id !== "string") continue;
    const tabs: TabNode[] = [];
    for (const t of arr(snap?.tabs)) {
      if (t?.workspace_id !== ws.workspace_id || typeof t?.tab_id !== "string" || !isTabId(t.tab_id)) continue;
      const real = realPanesOfTab(t.tab_id);
      const layout = layoutFor(t.tab_id, new Set(real));
      let paneIds: string[];
      if (layout) {
        const inLayout = new Set(layout.panes.map((r2) => r2.paneId));
        paneIds = [...layout.panes.filter((r2) => real.includes(r2.paneId)).map((r2) => r2.paneId), ...real.filter((id) => !inLayout.has(id))];
      } else {
        paneIds = real;
      }
      const tab: TabNode = { tabId: t.tab_id, label: str(t.label), paneIds };
      if (layout) tab.layout = layout;
      tabs.push(tab);
    }
    workspaces.push({ workspaceId: ws.workspace_id, label: str(ws.label), tabs });
  }

  const tree: SessionTree = { name: sanitizeLabel(name), instance, workspaces, panes };
  // focusedTabId only when it names a tab that is actually in the tree
  const tabIds = new Set(workspaces.flatMap((w2) => w2.tabs.map((t2) => t2.tabId)));
  if (typeof snap?.focused_tab_id === "string" && tabIds.has(snap.focused_tab_id)) tree.focusedTabId = snap.focused_tab_id;
  return { tree, raw: snap ?? {} };
}

// pane_id -> terminal_id of a snapshot; terminal ids are new after every herdr
// restart (spike-m0), so a CHANGED id on a pane that still exists is a restart.
// Pane adds/removes alone are not (counters are simply new for new panes).
const terminalIdMap = (raw: any): Map<string, string | undefined> => {
  const m = new Map<string, string | undefined>();
  for (const p of Array.isArray(raw?.panes) ? raw.panes : []) {
    if (typeof p?.pane_id !== "string") continue;
    m.set(p.pane_id, typeof p?.terminal_id === "string" ? p.terminal_id : undefined);
  }
  return m;
};
const terminalIdsChanged = (prev: Map<string, string | undefined>, now: Map<string, string | undefined>): boolean => {
  for (const [pane, term] of prev) {
    if (!now.has(pane)) continue; // the pane closed: not a restart
    const t = now.get(pane);
    if (t === undefined || t !== term) return true; // changed OR MISSING id on a continuing pane = restart
  }
  return false;
};

function countsOf(w: Watcher): Record<AgentStatus, number> {
  const counts = emptyCounts();
  if (w.tree) for (const p of Object.values(w.tree.panes)) if (p.status !== undefined) counts[p.status]++;
  return counts; // shells (status undefined) are not counted as agents
}

export function createHub(deps: {
  bin: string;
  pollMs?: number;
  now?: () => number;
  list?: typeof listSessions; // injectable so tests can hold a tick deterministically
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  promptTimeoutMs?: number; // test seam: a short agent.prompt timeout (default 10 s, herdr answers in ~400 ms)
  tabRenameTimeoutMs?: number; // test seam: a short tab.rename timeout (a rename without ack is simply failed)
  /** [lc35] T6: a container session's reach (undefined = a host session, byte for byte unchanged). */
  reachOf?: (name: string) => Reach | undefined;
}): Hub {
  const pollMs = deps.pollMs ?? 5000;
  const now = deps.now ?? Date.now;
  const listFn = deps.list ?? listSessions; // NOT named `list`: the tick reuses that name for its result
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));

  const watchers = new Map<string, Watcher>();
  const listSubs = new Set<(s: SessionSummary[]) => void>();
  const treeSubs = new Map<string, Set<(t: SessionTree | { disconnected: true }) => void>>();
  let closed = false;
  let timer: unknown;
  let ticking = false;
  let runAgain = false; // a refresh() arrived while a tick was running
  let lastListJson = "";

  // the H1 gate shared by term.open, pane.history and every other pane-addressing op:
  // w.instance is set at connect time, w.tree at read time; requiring BOTH closes the
  // reconnect window where state is running while the tree is still the pre-restart one
  const paneExistsImpl = (name: string, pane: string, instance: string): boolean => {
    const w = watchers.get(name);
    if (!w || w.state !== "running" || w.unverified || !w.instance || !w.tree || w.instance !== instance || w.tree.instance !== instance) return false;
    return Object.prototype.hasOwnProperty.call(w.tree.panes, pane);
  };

  const promptGateImpl = (name: string, pane: string, instance: string, gen: string): PromptGate => {
    if (!paneExistsImpl(name, pane, instance)) return { ok: false, code: "not_found", why: "gone" };
    const p = watchers.get(name)!.tree!.panes[pane];
    if (p.status === undefined) return { ok: false, code: "not_found", why: "not_agent" }; // a shell pane (shells carry no gen: checked before the gen compare)
    if (p.gen !== gen) return { ok: false, code: "not_found", why: "gen" };
    if (p.status === "blocked") return { ok: false, code: "blocked", why: "blocked" };
    if (!promptAllowed(p.status, p.agent)) return { ok: false, code: "bad_request", why: "status" }; // working only for pi (steering); unknown and other kinds stay refused
    return { ok: true };
  };

  // [lc94-b29a] the visible-screen read shared by screen() and promptImpl(): same H1 gate, scroll check,
  // 3 s timeout and 262144-char cap; throws code errors and never logs the text.
  const readScreenImpl = async (name: string, pane: string, instance: string): Promise<string> => {
    if (!paneExistsImpl(name, pane, instance)) throw new Error("not_found");
    const w = watchers.get(name);
    if (!w) throw new Error("not_found");
    if (!w.raw) throw new Error("failed");
    const p = (Array.isArray(w.raw.panes) ? w.raw.panes : []).find((x: any) => x?.pane_id === pane);
    if (!p) throw new Error("failed");
    const off = p?.scroll?.offset_from_bottom;
    if (typeof off !== "number" || off !== 0) throw new Error("failed"); // a scrolled pane returns the old viewport
    const res: any = await requestOnce(
      w.socketPath, "pane.read", { pane_id: pane, source: "visible" }, w.env,
      { timeoutMs: 3000, ...(w.env !== undefined ? { maxBuf: CONTAINER_MAX_BUF } : {}) },
    );
    const text = res?.read?.text;
    if (typeof text !== "string" || text.length > SCREEN_MAX_CHARS) throw new Error("failed");
    return text;
  };

  const promptImpl = async (
    name: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean },
  ): Promise<void> => {
    const gate = promptGateImpl(name, pane, instance, gen);
    if (!gate.ok) throw new Error(gate.code);
    let w = watchers.get(name);
    if (!w) throw new Error("not_found");
    const agent = w.tree?.panes[pane]?.agent;
    const requireEmpty = opts?.requireEmpty === true;
    if (requireEmpty && agent !== "pi") throw new Error("draft"); // no known editor = never positively empty
    // [lc94-b29a] only pi's editor is known; a draft or open dialog refuses the owner's reply.
    // [lc94-r5fix P2-1] a machine send needs positive "empty"; none/read error/timeout/scrolled all refuse "draft".
    if (agent === "pi") {
      let blocked: boolean;
      try {
        const screen = await readScreenImpl(name, pane, instance);
        blocked = requireEmpty ? editorState(screen) !== "empty" : replyBlocked(screen);
      } catch {
        blocked = requireEmpty; // owner reply falls back to sending; a machine send fails closed
      }
      if (blocked) throw new Error("draft");
      const gate2 = promptGateImpl(name, pane, instance, gen); // the await may have changed the pane
      if (!gate2.ok) throw new Error(gate2.code);
      w = watchers.get(name);
      if (!w) throw new Error("not_found");
    }
    // [lc94-r10fix N2] a removal pause that started while the screen was read refuses before typing
    if (opts?.paused?.() === true) throw new Error("busy");
    // herdr guards non-agent/exited/foreground-busy panes itself, spike D2: no fresh-snapshot read here.
    try {
      await requestOnce(
        w.socketPath, "agent.prompt", { target: pane, text }, w.env,
        { ack: true, ...(deps.promptTimeoutMs !== undefined ? { timeoutMs: deps.promptTimeoutMs } : {}) },
      );
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      if (code === "unconfirmed") throw e; // may have been delivered: never resend
      throw new Error(HERDR_PROMPT_CODE[code] ?? "failed"); // never the text, never a param
    }
  };

  // --- tab rename (tab rename spec, R2) -------------------------------------------------------

  const tabExistsImpl = (name: string, tab: string, instance: string): boolean => {
    const w = watchers.get(name);
    if (!w || w.state !== "running" || w.unverified || !w.instance || !w.tree || w.instance !== instance || w.tree.instance !== instance) return false;
    return w.tree.workspaces.some((ws) => ws.tabs.some((t) => t.tabId === tab));
  };

  const tabsOf = (name: string) => watchers.get(name)!.tree!.workspaces.flatMap((ws) => ws.tabs);

  const tabGateImpl = (name: string, tab: string, instance: string, label: string, from?: string): TabGate => {
    if (!tabExistsImpl(name, tab, instance)) return { ok: false, code: "not_found", why: "gone" };
    const own = tabsOf(name).find((t) => t.tabId === tab)!;
    if (RENAME_NEEDS_FROM && foldLabel(from ?? "") !== foldLabel(own.label)) return { ok: false, code: "not_found", why: "from" }; // unreachable while RENAME_NEEDS_FROM is false (spike D3)
    if (tabsOf(name).some((t) => t.tabId !== tab && foldLabel(t.label) === foldLabel(label))) return { ok: false, code: "exists", why: "duplicate" };
    // unchanged compares against the RAW herdr label (w.raw), not the tree label (sanitizeLabel(raw)):
    // a stored label with hidden characters set over the CLI is NOT unchanged - the rename is
    // sent and herdr stores the clean label (still allowed as a case-only/own change above)
    const rawTabs = watchers.get(name)!.raw as { tabs?: unknown } | undefined;
    const rawOwn = (Array.isArray(rawTabs?.tabs) ? (rawTabs!.tabs as Array<{ tab_id?: unknown; label?: unknown }>) : []).find((t) => t.tab_id === tab)?.label;
    if (label === (typeof rawOwn === "string" ? rawOwn : own.label)) return { ok: true, unchanged: true };
    return { ok: true, unchanged: false }; // a case-only change of its own label is allowed
  };

  const renameTabImpl = async (name: string, tab: string, instance: string, label: string, from?: string): Promise<void> => {
    const gate = tabGateImpl(name, tab, instance, label, from);
    if (!gate.ok) throw new Error(gate.code);
    if (gate.unchanged) return; // never sends for an unchanged label
    const w = watchers.get(name);
    if (!w) throw new Error("not_found");
    // no ack: a rename is idempotent, so every loss after the write is simply failed (design)
    try {
      await requestOnce(
        w.socketPath, "tab.rename", { tab_id: tab, label }, w.env,
        { ...(deps.tabRenameTimeoutMs !== undefined ? { timeoutMs: deps.tabRenameTimeoutMs } : {}) },
      );
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      throw new Error(HERDR_TAB_CODE[code] ?? "failed"); // never the label, never a param
    }
    invalidate(w); // the new label arrives without waiting for the tab_renamed event
  };

  const inodeOf = (path: string): string => {
    try {
      return String(statSync(path).ino);
    } catch {
      return "";
    }
  };

  const summaryOf = (w: Watcher): SessionSummary => ({
    name: sanitizeLabel(w.name),
    state: w.state,
    directory: w.directory,
    version: w.version,
    counts: countsOf(w),
    default: w.default,
  });
  const summaries = (): SessionSummary[] =>
    [...watchers.values()].map(summaryOf).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const notifyList = () => {
    const list = summaries();
    const json = JSON.stringify(list);
    if (json === lastListJson) return;
    lastListJson = json;
    for (const fn of [...listSubs]) {
      try {
        fn(list);
      } catch {
        /* one broken listener must not stop the others */
      }
    }
  };

  const notifyTree = (name: string, t: SessionTree | { disconnected: true }) => {
    for (const fn of [...(treeSubs.get(name) ?? [])]) {
      try {
        fn(t);
      } catch {
        /* ignore */
      }
    }
  };

  const setState = (w: Watcher, s: SessionState) => {
    if (w.state !== s) {
      w.state = s;
      notifyList();
    }
  };

  // --- subscription maintenance --------------------------------------------------------------
  const resubAfterLoss = (w: Watcher) => {
    if (w.gone || closed || w.state !== "running") return;
    w.lastResubAt = now();
    // A lost subscription is NOT a restart: resubscribe + re-read WITHOUT bumping
    // the instance (I4). Restarts are detected from the snapshot's terminal ids in
    // readSnapshot. Bumping here dropped every terminal of the session on a mere
    // subscription hiccup (e.g. pane_not_found on a pane that closed mid-read).
    subscribe(w);
    invalidate(w);
  };

  const subscribe = (w: Watcher) => {
    if (w.gone || closed || w.state !== "running") return;
    // herdr serves ONE request per connection: every (re)subscribe needs a FRESH
    // subscription socket, and closing the old connection is the unsubscribe (an
    // events.unsubscribe request would only earn its one reply and kill the socket).
    // Reusing a lost socket made every resubscribe fail locally and loop the probe.
    w.subUnsub?.();
    w.subUnsub = undefined;
    w.subPaneIds = undefined;
    w.sock?.close();
    w.sock = new HerdrSocket(w.socketPath, w.env, w.env !== undefined ? CONTAINER_MAX_BUF : undefined);
    const paneIds = w.tree ? Object.keys(w.tree.panes) : [];
    w.subPaneIds = paneIds;
    const subs = [
      ...GLOBAL_SUBS,
      ...paneIds.map((id) => ({ type: "pane.agent_status_changed", pane_id: id })),
    ];
    w.subUnsub = w.sock.subscribe(
      subs,
      (e) => {
        if ((e as any)?.event === "events_lost") return; // onLost handles the resubscribe
        invalidate(w);
      },
      () => {
        if (w.gone || closed) return;
        // a restart cannot be excluded from here until the next snapshot read:
        // refuse the old instance for pane-addressing (H1) - paneExists and instanceOf
        // both go dark until readSnapshot verifies (or bumps) the instance
        w.unverified = true;
        w.lossEpoch++; // reads requested before this loss must be discarded on arrival
        // events_lost (server answers) vs a dead server: probe on a FRESH connection
        // (herdr serves one request per connection)
        void requestOnce(w.socketPath, "ping", undefined, w.env, w.env !== undefined ? { maxBuf: CONTAINER_MAX_BUF } : undefined).then(
          () => {
            if (w.gone || closed || w.state !== "running") return;
            const elapsed = now() - (w.lastResubAt ?? 0);
            if (elapsed < RESUB_MIN_GAP_MS) {
              // postpone, never drop: one retry after the rest of the gap
              if (w.resubPending) return;
              w.resubPending = true;
              w.resubTimer = setTimeout(() => {
                w.resubPending = false;
                w.resubTimer = null;
                resubAfterLoss(w);
              }, RESUB_MIN_GAP_MS - elapsed);
              w.resubTimer.unref();
              return;
            }
            resubAfterLoss(w);
          },
          () => {
            // real connection loss: tear down; the poll tick retries with backoff
            teardown(w);
            if (w.listed) setState(w, "disconnected");
            w.nextAttemptAt = now() + w.backoffMs;
            w.backoffMs = Math.min(MAX_BACKOFF_MS, w.backoffMs * 2);
            if (w.wasUp) notifyTree(w.name, { disconnected: true });
          },
        );
      },
    );
  };

  const teardown = (w: Watcher) => {
    if (w.resubTimer) {
      clearTimeout(w.resubTimer);
      w.resubTimer = null;
    }
    if (w.reReadTimer) { // [T6-fix2 O4] a pending deferred read never fires on a torn-down watcher
      clearTimer(w.reReadTimer);
      w.reReadTimer = null;
    }
    w.resubPending = false;
    w.subUnsub?.();
    w.subUnsub = undefined;
    w.subPaneIds = undefined;
    w.sock?.close();
    w.sock = undefined;
  };

/** [T6-fix M2] Truncate a container session's RAW snapshot before mapSnapshot: the mapper is
 * quadratic in tabs/panes, so a hostile 8 MiB answer is bounded to 512 of each array and
 * 256 layout panes (hardenTree caps again after the mapping). */
  const truncateRaw = (snapRaw: any): any => {
    if (typeof snapRaw !== "object" || snapRaw === null || Array.isArray(snapRaw)) return snapRaw;
    const cap = (arr: unknown, n: number): unknown => (Array.isArray(arr) ? arr.slice(0, n) : arr);
    const out = { ...snapRaw };
    for (const k of ["panes", "agents", "tabs", "layouts", "workspaces"]) out[k] = cap(out[k], 512);
    if (Array.isArray(out.layouts)) out.layouts = out.layouts.map((l: any) => ({ ...l, ...(Array.isArray(l?.panes) ? { panes: l.panes.slice(0, 256) } : {}) }));
    return out;
  };

  // --- serialized, coalescing snapshot re-reads -------------------------------------------------
  const invalidate = (w: Watcher) => {
    if (w.gone || closed || w.state !== "running") return;
    w.dirty = true;
    void pump(w);
  };
  const pump = async (w: Watcher) => {
    if (w.pumping) return;
    w.pumping = true;
    try {
      while (w.dirty && !w.gone && !closed && w.state === "running") {
        w.dirty = false;
        await readSnapshot(w);
      }
    } finally {
      w.pumping = false;
    }
  };
  const readSnapshot = async (w: Watcher) => {
    if (!w.instance) return;
    // the inode BEFORE the request: a reply that straddles a restart names the OLD
    // server's panes - it must be discarded, never stamped with the new instance (H1)
    const inoBefore = inodeOf(w.socketPath);
    const epoch = w.lossEpoch; // a loss or reconnect during the request invalidates this reply
    try {
      await readSnapshotInner(w, epoch, inoBefore);
    } catch {
      // [T6-fix M2] any throw in the read+map path is swallowed here - never an unhandled
      // rejection (void pump(w) has no catch), never a service crash. A connection error
      // behaves exactly as before (the poll/lost paths own the disconnect); a hostile tree
      // that fails hardenTree disconnects inside readSnapshotInner (teardown + backoff).
      if (w.env !== undefined) {
        // [T6-fix2 O1/O3] a failing read counts AND a container's stale tree is never
        // served as running: the disconnect is the same full clear as an invalid tree
        w.containerReadFails = (w.containerReadFails ?? 1) + 1;
        if (w.wasUp) { // [batch-3 m2] no w.tree condition: a session that never yielded a tree must not sit 'running'
          teardown(w);
          w.tree = undefined;
          w.raw = undefined;
          w.treeJson = undefined;
          setState(w, "disconnected");
          w.nextAttemptAt = now() + w.backoffMs;
          w.backoffMs = Math.min(MAX_BACKOFF_MS, w.backoffMs * 2);
          notifyTree(w.name, { disconnected: true });
        }
      }
      return;
    }
  };

  const readSnapshotInner = async (w: Watcher, epoch: number, inoBefore: string): Promise<void> => {
    // [T6-fix M2] a container session's snapshot reads are coalesced to <= 4/s: a hostile
    // event flood (10 000 events/s) cannot make the hub read back to back
    if (w.env !== undefined) {
      // [T6-fix2 O1] the gate measures from the last ATTEMPT (stamped before the request),
      // not the last successful read: a hostile server answering garbage while flooding
      // events still gets at most 4 connects/s, and consecutive failures back off x2 to 5 s
      const t = now();
      const fails = w.containerReadFails ?? 0;
      const minGap = Math.min(250 * 2 ** fails, 5000);
      const last = w.lastReadAttemptAt ?? 0;
      if (t - last < minGap) {
        if (!w.reReadTimer) {
          w.reReadTimer = setTimer(() => {
            w.reReadTimer = undefined;
            if (!w.gone && !closed) {
              w.dirty = true; // the deferred read must re-enter the pump loop
              void pump(w);
            }
          }, minGap - (t - last)) as NodeJS.Timeout | null;
          (w.reReadTimer as unknown as { unref?: () => void })?.unref?.();
        }
        return;
      }
      w.lastReadAttemptAt = t;
    }
    let res: any;
    // one request per connection: a FRESH socket for every snapshot (herdr closes
    // the API socket after each response, e2e-verified against 0.9.5)
    res = await requestOnce(w.socketPath, "session.snapshot", undefined, w.env, w.env !== undefined ? { maxBuf: CONTAINER_MAX_BUF } : undefined);
    if (w.gone || closed) return;
    if (w.lossEpoch !== epoch) {
      // the reply was requested before a loss: it cannot prove anything about the
      // current server, and inode reuse can defeat the inode check - discard it
        if (w.env !== undefined) w.containerReadFails = (w.containerReadFails ?? 0) + 1;
      invalidate(w);
      return;
    }
    const inoAfter = inodeOf(w.socketPath);
    if (inoAfter !== inoBefore) {
      if (w.env !== undefined) w.containerReadFails = (w.containerReadFails ?? 0) + 1;
      invalidate(w); // throw the stale reply away and re-read
      return;
    }
    let snapRaw = res?.snapshot ?? res;
    if (w.env !== undefined) { // [T6-fix m5] the env decided at reconcile; a mid-run reachOf change is a disconnect
      // [T6-fix M2] a container session's RAW snapshot is truncated BEFORE mapSnapshot:
      // mapSnapshot is quadratic in tabs/panes, and a hostile 8 MiB answer must never cost
      // minutes. 512 of each array, 256 layout panes: bounded work, then hardenTree caps again.
      snapRaw = truncateRaw(snapRaw);
    }
    if (inoAfter !== w.instanceIno) {
      // fresh data under a stale instance (the restart happened before this read):
      // bump the instance so paneExists never accepts the pre-restart one (H1)
      w.instanceIno = inoAfter;
      w.connCounter++;
      w.instance = `${BOOT}-${inoAfter}-${w.connCounter}`;
      w.lastTerms = undefined; // the old server's terminal ids say nothing about this one
      w.paneSince = undefined; // [lc47 B2] a new instance: no age is invented from the old server
    } else {
      // restart detection from the snapshot: a terminal_id that changed on a pane
      // that still exists (spike-m0). Same pane set + new ids = herdr restarted.
      const termsNow = terminalIdMap(snapRaw);
      if (w.lastTerms && terminalIdsChanged(w.lastTerms, termsNow)) {
        w.connCounter++;
        w.instance = `${BOOT}-${w.instanceIno}-${w.connCounter}`;
        w.paneSince = undefined; // [lc47 B2] a new instance: no age is invented from the old server
      }
      w.lastTerms = termsNow;
    }
    const { tree, raw } = mapSnapshot(w.name, w.instance!, snapRaw);
    w.raw = raw;
    if (w.env !== undefined) {
      // [lc35 + T6-fix M1] a container session's herdr server is ADVERSARIAL: the tree is
      // hardened before it mutates hub state; EVERYTHING downstream uses the HARDENED
      // tree (json, paneIds, subscribe, notifyTree). A structurally invalid tree is a
      // DISCONNECT with backoff ([T6-fix M1]) - never invalidate (the re-read loop).
      const hardened = hardenTree(tree);
      if (hardened === undefined) {
        // [T6-fix2 O3] a structurally invalid tree is a FULL disconnect: the old tree is
        // GONE (paneExists/tabGate must refuse), the state leaves running, the backoff grows
        teardown(w);
        w.tree = undefined;
        w.raw = undefined;
        w.treeJson = undefined;
        setState(w, "disconnected");
        w.nextAttemptAt = now() + w.backoffMs;
        w.backoffMs = Math.min(MAX_BACKOFF_MS, w.backoffMs * 2);
        if (w.wasUp) notifyTree(w.name, { disconnected: true });
        return;
      }
      w.tree = hardened;
    } else {
      w.tree = tree; // the host path is unchanged (GUARD)
    }
    const t = w.tree!; // [T6-fix M1] the hardened tree, never the raw one
    w.lastReadAt = now();
    if (w.env !== undefined) w.containerReadFails = 0; // a successful hardened read resets the backoff
    w.unverified = false; // this reply is verified: restarts were detected above
    w.paneSince = stampSince(w.paneSince, t, now()); // [lc47 B2] before the json: the stamps take part in the dedupe, the first host tree stays byte for byte
    const json = JSON.stringify(t);
    const changed = json !== w.treeJson;
    w.treeJson = json;
    const paneIds = Object.keys(t.panes).sort();
    if (w.subPaneIds === undefined || paneIds.join("\n") !== w.subPaneIds.slice().sort().join("\n")) {
      if (w.env === undefined) { // a HOST session: byte for byte today (no rate limit, no lastResubAt stamping)
        subscribe(w); // pane set changed: per-pane agent subscriptions follow (M0)
        invalidate(w); // the socket swap loses in-flight events: re-read right away, not on the 5 s net
      } else if (now() - (w.lastResubAt ?? 0) >= 1000) { // [T6-fix M2] a CONTAINER resubscribes at most once per second
        w.lastResubAt = now();
        subscribe(w);
        invalidate(w);
      }
    }
    if (changed) notifyTree(w.name, t); // e2e BUG B: identical trees are never re-pushed; [T6-fix M1] the HARDENED tree
    notifyList(); // counts may have changed (deduped internally)
  };

  // fresh instance + dedicated subscription socket; shared by ensure() and the
  // restart-race path in the onLost probe
  const connectUp = (w: Watcher) => {
    teardown(w); // any previous incarnation (subscribe() owns the subscription socket)
    w.lastTerms = undefined;
    const ino = inodeOf(w.socketPath);
    if (ino !== w.instanceIno) w.paneSince = undefined; // [lc47 B2] a NEW socket inode is a new herdr server (restart while we were down): nothing old is invented; a same-inode reconnect is a socket hiccup and keeps the ages
    w.instanceIno = ino;
    w.unverified = true; // until the first read of this connection lands
    w.lossEpoch++; // and reads of the previous connection are invalid
    w.connCounter++;
    w.instance = `${BOOT}-${w.instanceIno}-${w.connCounter}`;
    w.wasUp = true;
    if (!(w.env !== undefined && (w.containerReadFails ?? 0) > 0)) w.backoffMs = pollMs; // [batch-3 m2] a failing container keeps its backoff
    setState(w, "running");
    // no subscribe here: the first read fills the tree, and readSnapshot subscribes
    // once with the correct per-pane set (avoids a second subscribe + duplicate events)
    w.lastReadAt = now();
    invalidate(w); // initial read
  };

  // --- connect / protocol check -----------------------------------------------------------------
  const ensure = async (w: Watcher) => {
    if (w.gone || closed || !w.listed) return;
    let pong: any;
    try {
      pong = await requestOnce(w.socketPath, "ping", undefined, w.env, w.env !== undefined ? { maxBuf: CONTAINER_MAX_BUF } : undefined);
    } catch {
      w.nextAttemptAt = now() + w.backoffMs;
      w.backoffMs = Math.min(MAX_BACKOFF_MS, w.backoffMs * 2);
      setState(w, w.wasUp ? "disconnected" : "stopped"); // stale socket counts as stopped
      return;
    }
    if (Number(pong?.protocol) !== PROTOCOL) {
      w.version = typeof pong?.version === "string" ? sanitizeLabel(pong.version) : undefined;
      w.nextAttemptAt = now() + SLOW_REREAD_MS; // re-check the protocol occasionally
      setState(w, "incompatible");
      return;
    }
    if (w.gone || closed) return;
    w.version = typeof pong?.version === "string" ? sanitizeLabel(pong.version) : undefined;
    connectUp(w);
  };

  // --- poll tick --------------------------------------------------------------------------------
  // [lc35] a container session's env: XDG_CONFIG_HOME = its reach root (validated by the
  // socket root rule on every connect); a host session keeps NO env (byte for byte today)
  const envOf = (name: string): NodeJS.ProcessEnv | undefined => {
    const reach = deps.reachOf?.(name);
    if (reach === undefined) return undefined;
    if (!validReachRoot(reach.root)) return undefined; // [T6-fix2 O5] the TRUSTED dataDir decides (never a per-call value); a forged reach = no reach (disconnected)
    return { ...childEnv(process.env), XDG_CONFIG_HOME: reach.root };
  };
  const reconcile = (list: CliSession[]) => {
    const seen = new Set<string>();
    for (const entry of list) {
      if (!isSessionName(entry.name)) continue; // trust boundary: herdr output
      seen.add(entry.name);
      let w = watchers.get(entry.name);
      if (!w) {
        const nw: Watcher = {
          name: entry.name, directory: entry.directory, socketPath: entry.socket,
          default: entry.default, listed: entry.running, state: "stopped", connCounter: 0,
          dirty: false, pumping: false, lastReadAt: 0, nextAttemptAt: 0,
          backoffMs: pollMs, wasUp: false, gone: false, lossEpoch: 0,
          ...(envOf(entry.name) !== undefined ? { env: envOf(entry.name) } : {}),
        };
        watchers.set(entry.name, nw);
      } else {
        w.directory = entry.directory;
        w.socketPath = entry.socket;
        // [T6-fix2] the env is refreshed, but a watcher whose reach VANISHED mid-run
        // (or changed) must never silently become a host watcher (unhardened, uncoalesced,
        // a stale tree served as running): that is a disconnect
        const nextEnv = envOf(entry.name);
        const oldXdg = w.env?.XDG_CONFIG_HOME;
        const newXdg = nextEnv?.XDG_CONFIG_HOME;
        if (w.listed && oldXdg !== newXdg) {
          teardown(w);
          w.tree = undefined;
          w.raw = undefined;
          w.treeJson = undefined;
          setState(w, "disconnected");
          w.nextAttemptAt = now() + w.backoffMs;
          w.backoffMs = Math.min(MAX_BACKOFF_MS, w.backoffMs * 2);
          if (w.wasUp) notifyTree(w.name, { disconnected: true });
        }
        w.env = nextEnv;
        w.default = entry.default;
        const wasListed = w.listed;
        w.listed = entry.running;
        if (!wasListed && w.listed) {
          // the session came back: never inherit the downtime's backoff (up to 30 s)
          w.backoffMs = pollMs;
          w.nextAttemptAt = 0;
        }
        if (wasListed && !w.listed && w.state !== "stopped") {
          // the list says stopped: it is the truth, whatever the watcher last saw
          // (running, or disconnected after herdr closed the events socket first,
          // or incompatible) - e2e BUG A: the card must never stay 'disconnected'
          teardown(w);
          w.tree = undefined;
          w.raw = undefined;
          w.treeJson = undefined;
          setState(w, "stopped");
          notifyTree(w.name, { disconnected: true });
        }
      }
    }
    for (const [name, w] of watchers) {
      if (!seen.has(name) && !w.gone) {
        w.gone = true;
        teardown(w);
        watchers.delete(name);
      }
    }
    notifyList();
  };

  const tick = async () => {
    if (closed || ticking) return;
    ticking = true;
    try {
      let listed: CliSession[] | undefined;
      try {
        listed = await listFn(deps.bin);
      } catch {
        listed = undefined; // keep the last known state
      }
      const list = listed;
      if (list) reconcile(list);
      for (const w of watchers.values()) {
        if (w.gone || !w.listed) continue;
        if (w.state === "running") {
          if (now() - w.lastReadAt >= SLOW_REREAD_MS) invalidate(w); // safety net
          continue;
        }
        if (now() >= w.nextAttemptAt) void ensure(w);
      }
    } finally {
      ticking = false;
      // reschedule only after the work: an overlapping tick must not kill the chain.
      // A refresh() that arrived mid-tick pulls the next tick forward (one chain).
      if (!closed) timer = setTimer(tick, runAgain ? 0 : pollMs);
      runAgain = false;
    }
  };

  void tick();

  const refresh = () => {
    if (closed) return;
    if (ticking) {
      runAgain = true; // the running tick reschedules itself in its finally
      return;
    }
    if (timer !== undefined) clearTimer(timer);
    timer = setTimer(tick, 0);
  };

  return {
    sessions: summaries,
    refresh,
    tree: (name) => watchers.get(name)?.tree,
    workedAt: (name, paneId) => watchers.get(name)?.paneSince?.get(paneId)?.workedAt,
    onList(fn) {
      listSubs.add(fn);
      return () => listSubs.delete(fn);
    },
    onTree(name, fn) {
      let set = treeSubs.get(name);
      if (!set) treeSubs.set(name, (set = new Set()));
      set.add(fn);
      return () => {
        set!.delete(fn);
        if (set!.size === 0) treeSubs.delete(name);
      };
    },
    instanceOf(name) {
      const w = watchers.get(name);
      return w?.state === "running" && !w.unverified ? w.instance : undefined; // dark while a loss is unverified (H1)
    },
    paneExists: paneExistsImpl,
    promptGate: promptGateImpl,
    prompt: promptImpl,
    tabExists: tabExistsImpl,
    tabGate: tabGateImpl,
    renameTab: renameTabImpl,
    paneSize(name, pane) {
      const w = watchers.get(name);
      // only a running session with a consistent tree yields a size: never a stale raw snapshot
      if (!w || w.state !== "running" || !w.raw || !w.tree || w.tree.instance !== w.instance) return undefined;
      const raw = w.raw;
      const p = (Array.isArray(raw.panes) ? raw.panes : []).find((x: any) => x?.pane_id === pane);
      if (!p) return undefined;
      const rows = Number(p?.scroll?.viewport_rows);
      const layout = (Array.isArray(raw.layouts) ? raw.layouts : []).find((l: any) =>
        (Array.isArray(l?.panes) ? l.panes : []).some((lp: any) => lp?.pane_id === pane),
      );
      let cols: number | undefined;
      if (layout) {
        if (layout.zoomed === true) {
          cols = Number(layout.area?.width) - 3; // M0: zoomed panes keep their unzoomed rect
        } else {
          const tab = (Array.isArray(raw.tabs) ? raw.tabs : []).find((t: any) => t?.tab_id === p.tab_id);
          const rect = (Array.isArray(layout.panes) ? layout.panes : []).find((lp: any) => lp?.pane_id === pane)?.rect;
          cols = Number(rect?.width) - ((Number(tab?.pane_count) || 1) > 1 ? 3 : 1);
        }
      }
      if (cols === undefined || !Number.isFinite(cols) || !Number.isFinite(rows)) return undefined;
      return { cols: clampSize(cols), rows: clampSize(rows) };
    },
    hasScrollback(name, pane, instance) {
      // the same H1 gate as history; a raw-snapshot lookup only, never a herdr call
      if (!paneExistsImpl(name, pane, instance)) return undefined;
      const w = watchers.get(name);
      if (!w || !w.raw) return undefined;
      const p = (Array.isArray(w.raw.panes) ? w.raw.panes : []).find((x: any) => x?.pane_id === pane);
      if (!p) return undefined;
      const m = Number(p?.scroll?.max_offset_from_bottom);
      if (!Number.isFinite(m)) return undefined; // missing or garbage: unknown
      return m > 0;
    },
    agentSessionPath(name, pane, instance) {
      const SESSION_PATH_MAX = 4096;
      // (a) the same H1 gate as every pane-addressing op
      if (!paneExistsImpl(name, pane, instance)) return undefined;
      const w = watchers.get(name);
      // (b) host sessions only: a container's herdr server is adversarial, so ANY doubt
      // (reach configured, env set) is refused before one byte of the snapshot is read
      if (!w || w.env !== undefined || deps.reachOf?.(name) !== undefined) return undefined;
      // (c) a stale agent_session on a pane that no longer runs pi is refused
      const a = (Array.isArray(w.raw?.agents) ? w.raw.agents : []).find((x: any) => x?.pane_id === pane);
      if (!a || a.agent !== "pi") return undefined;
      // (d) the session shape; `source` is NOT checked (the pane controls it — the reader's path rules are the only trust)
      const s = a.agent_session;
      if (s === null || typeof s !== "object" || (s as any).kind !== "path") return undefined;
      const v = (s as any).value;
      if (typeof v !== "string" || v.length < 1 || v.length > SESSION_PATH_MAX || v.includes("\0")) return undefined;
      return v;
    },
    modelGate(name, pane, instance, gen) {
      if (!paneExistsImpl(name, pane, instance)) return { ok: false, code: "gone" };
      const w = watchers.get(name);
      if (!w || !w.tree) return { ok: false, code: "gone" };
      const p = w.tree.panes[pane];
      if (p === undefined || p.status === undefined) return { ok: false, code: "not_pi" };
      if (p.gen !== gen) return { ok: false, code: "gone" }; // pane id reuse / stale gen
      if (w.env !== undefined || deps.reachOf?.(name) !== undefined) return { ok: false, code: "container" };
      const a = (Array.isArray(w.raw?.agents) ? w.raw.agents : []).find((x: any) => x?.pane_id === pane);
      if (!a || a.agent !== "pi") return { ok: false, code: "not_pi" };
      return { ok: true };
    },
    async history(name: string, pane: string, instance: string, opts?: { ansi?: boolean }): Promise<string> {
      // the same H1 gate as every terminal spawn; then one request per connection
      if (!paneExistsImpl(name, pane, instance)) throw new Error("not_found");
      const w = watchers.get(name);
      if (!w) throw new Error("not_found");
      const params = opts?.ansi
        ? { pane_id: pane, source: "recent_unwrapped", format: "ansi", lines: 3000 } // scroll spike: unwrapped colours (the socket variant is recent_UNwrapped; only the CLI flag has the dash)
        : { pane_id: pane, source: "recent", lines: 2000 }; // exactly as before
      const res: any = await requestOnce(w.socketPath, "pane.read", params, w.env, w.env !== undefined ? { maxBuf: CONTAINER_MAX_BUF } : undefined);
      const text = res?.read?.text;
      if (typeof text !== "string") throw new Error("failed");
      return text; // never audited: reading terminal content is not a security event
    },
    async screen(name: string, pane: string, instance: string): Promise<string> {
      // the same H1 gate as history; a scrolled pane returns the old viewport, so refuse it
      return await readScreenImpl(name, pane, instance); // never audited
    },
    close() {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearTimer(timer);
      for (const w of watchers.values()) {
        w.gone = true;
        teardown(w);
      }
      watchers.clear();
    },
  };
}
