// Client state: tiny signals (no extra dependency) for the session list, the trees and the connection, plus the
// registry of live terminals. Everything here is a cache that the server's messages refresh (spec: the UI never
// keeps its own truth). Nothing is persisted: no localStorage, no IndexedDB, terminals are cleared on logout.
import { parseProvidersServerMsg, type ProvidersServerMsg } from "../../src/shared/providers.ts";
import type { SetupServerMsg } from "../../src/shared/setup.ts";
import type { ClientMsg, ErrorCode, ServerMsg, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { OP_CEILING_MS, TEAM_EXTRA_MS, TEAM_MODEL_RE, TEAM_WHY, validCatalogRoles, validLaunchModels, validTeamResult, type TeamResult, type TeamRole, type TeamWhy, TEAM_EXTRA_STEP_MS, type TeamExtraPhase } from "../../src/shared/team.ts";
import type { LaunchedModel } from "../../src/shared/launchmodels.ts";
import { SEQ_MAX } from "../../src/shared/activity.ts";
import { CONTAINER_WHY, type ContainerWhy } from "../../src/shared/containers.ts";
import type { Idea } from "../../src/shared/ideas.ts";
import type { Settings } from "../../src/shared/settings.ts";
import { parseDiag, type Diag } from "../../src/shared/diag.ts";
import { parseDayUsage, type DayUsage } from "../../src/shared/usageday.ts";
import { parseBudgetAnswer, type BudgetAnswer } from "../../src/shared/budgets.ts";
import { isSessionName } from "../../src/shared/budgets.ts";
import { parseQueueAnswer, type QueueAnswer } from "../../src/shared/queueview.ts";
import { parseTimelineAnswer, type TimelineAnswer } from "../../src/shared/timeline.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { parseModelList, type ModelList } from "../../src/shared/models.ts";
import type { Connection } from "./ws.ts";
import { setServerNow } from "./clock.ts";

export interface Signal<T> {
  get(): T;
  set(v: T): void;
  subscribe(fn: () => void): () => void;
}

export function signal<T>(initial: T): Signal<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (Object.is(v, value)) return;
      value = v;
      for (const fn of [...subs]) fn();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
  };
}

/** SPIKE (throwaway): the usage meters' readings, pushed by the server after `usage.sub`; "unconfigured" until the first answer. */
export const UNKNOWN_USAGE: Usage = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } };
export const usage = signal<Usage>(UNKNOWN_USAGE);
const isSeq = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= SEQ_MAX; // an activity head / list `newest`: 0 = an empty log
const isUsage = (u: unknown): u is Usage => {
  const o = u as { ollama?: { state?: unknown }; claude?: { state?: unknown } } | null | undefined;
  return typeof o?.ollama?.state === "string" && typeof o?.claude?.state === "string";
};

export const sessions = signal<SessionSummary[]>([]);
/** False until the first `list` arrived: tells "loading" from "no sessions". */
export const sessionsLoaded = signal(false);
/** A Map, not an object: session names such as "constructor" must not hit Object.prototype. */
export const trees = signal<ReadonlyMap<string, SessionTree>>(new Map());
export const connection = signal<"up" | "down">("down");
/** Lifecycle operations of THIS connection (new/start): a step while in flight, `failed` until dismissed. `done` clears the entry (see `finished`). */
export interface Progress { step: "server" | "workspace" | "agent" | "team" | "extra" | "failed"; code?: ErrorCode; path?: string; why?: TeamWhy | ContainerWhy; container?: true; extras?: ReadonlyMap<string, TeamExtraPhase> } // extras: per template id [lc94-p13w]
export const progress = signal<ReadonlyMap<string, Progress>>(new Map());
/** The name of the last operation that reached `done`; the new-session dialog opens that session's tab and closes. */
export const finished = signal<string | undefined>(undefined);
/** The server's own ceiling per operation is 150 s: past that the client stops waiting, so a pending row can never stick. A TEAM start runs under 150 s + 180 s on the server: the client waits 10 s longer than that. */
const PENDING_MAX_MS = 160_000;
export const PENDING_MAX_TEAM_MS = OP_CEILING_MS + TEAM_EXTRA_MS + 10_000;

/** The result of the last team start that reached `done` (the dialog shows it); the allowlisted shape only. Cleared by dismissProgress, a new new-session and logout. */
export const teamResult = signal<{ name: string; result: TeamResult } | undefined>(undefined);
/** [lc130] The launch check of a start without a team result (Solo): asked for against reported. A team's rows are in its result. */
export const launched = signal<{ name: string; models: LaunchedModel[] } | undefined>(undefined);
/** The role catalogue the server's team script offers: `undefined` = not asked yet, `null` = teams are off (or the answer was not valid), else the roles. */
export const teamCatalog = signal<TeamRole[] | null | undefined>(undefined);
/** [lc51] The lead's default model of the catalogue answer (the old `models` list there is not used any more [lc90-t8]). */
export const teamMeta = signal<{ lead?: string } | undefined>(undefined);
const validMeta = (lead: unknown): { lead?: string } => (typeof lead === "string" && TEAM_MODEL_RE.test(lead) ? { lead } : {});
/** [lc90-t8] The model list (`models.list`): undefined = not asked yet. `list` is the last one the server sent (kept while asking again); "limited" = asked too often, not a failed list. */
export interface ModelsState { phase: "loading" | "ok" | "failed" | "limited"; list?: ModelList; at?: number; stale?: true; refused?: true }
export const modelsState = signal<ModelsState | undefined>(undefined);
/** The list of a wire answer. The parser counts only what it drops itself: the server's own count is added [lc90-t18]. */
export function wireModelList(v: unknown): ModelList | undefined {
  const list = parseModelList(v);
  const more = (v as { dropped?: unknown }).dropped;
  return list === undefined || typeof more !== "number" || !Number.isSafeInteger(more) || more <= 0 ? list : { ...list, dropped: (list.dropped ?? 0) + more };
}
/** A Refresh is in flight: the server answers one that comes too soon (30 s) with the list it has, same time. */
let modelsRefreshing = false;
const MODELS_WAIT_MS = 20_000; // the server gives its probe 15 s,
const MODELS_REFRESH_WAIT_MS = 65_000; // and up to 60 s for a refresh (it first waits for a running probe)
let modelsTimer: ReturnType<typeof setTimeout> | undefined; // set = an ask is in flight
const modelsDone = (): void => { clearTimeout(modelsTimer); modelsTimer = undefined; };
/** An ask ended without a list. */
const modelsEnd = (phase: "failed" | "limited"): void => {
  if (modelsTimer === undefined) return;
  modelsDone();
  modelsState.set({ ...modelsState.get(), phase });
};
export function requestModels(refresh?: true): void {
  if (modelsTimer !== undefined) return;
  if (!send(refresh ? { t: "models.list", refresh: true } : { t: "models.list" })) { modelsState.set({ ...modelsState.get(), phase: "failed" }); return; }
  modelsRefreshing = refresh === true;
  modelsState.set({ ...modelsState.get(), phase: "loading" });
  modelsTimer = setTimeout(() => modelsEnd("failed"), refresh ? MODELS_REFRESH_WAIT_MS : MODELS_WAIT_MS);
  (modelsTimer as { unref?(): void }).unref?.();
}
let catalogPending = false;
let catalogTimer: ReturnType<typeof setTimeout> | undefined;
const CATALOG_WAIT_MS = 5_000; // a request can be dropped by the server's message budget: do not wait for an answer forever
const catalogDone = (): void => { catalogPending = false; clearTimeout(catalogTimer); catalogTimer = undefined; };
const KNOWN_WHY: ReadonlySet<string> = new Set([...TEAM_WHY, ...CONTAINER_WHY]); // [lc35] the container refusals share the channel; the UI text mapping is T19
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const stopTimer = (name: string): void => { clearTimeout(pendingTimers.get(name)); pendingTimers.delete(name); };
const watch = (name: string, ms: number = PENDING_MAX_MS): void => {
  stopTimer(name);
  const t = setTimeout(() => {
    pendingTimers.delete(name);
    const p = progress.get().get(name);
    if (p !== undefined && p.step !== "failed") setProgress(name, { step: "failed", code: "timeout" });
  }, ms);
  (t as { unref?(): void }).unref?.(); // a node test process must not wait for it
  pendingTimers.set(name, t);
};
const setProgress = (name: string, p: Progress | undefined): void => {
  if (p === undefined || p.step === "failed") stopTimer(name);
  const next = new Map(progress.get());
  if (p === undefined) next.delete(name); else next.set(name, p);
  progress.set(next);
};
export const dismissProgress = (name: string): void => {
  setProgress(name, undefined);
  if (teamResult.get()?.name === name) teamResult.set(undefined);
  if (launched.get()?.name === name) launched.set(undefined);
};
/**
 * False if nothing was sent (offline). Otherwise the operation shows as pending until the server answers or the socket drops. Without `roles` the message is EXACTLY `{ t, name, cwd }`
 * (byte-identical to before); with roles it carries `team: { roles }` and the pending limit is the team one. `model` is a Solo session's chosen model (never with a team or a container).
 */
export const sendNewSession = (name: string, cwd: string, roles?: readonly string[], container?: true, models?: Readonly<Record<string, string>>, model?: string, extras?: readonly string[], extraModel?: string | Readonly<Record<string, string>>): boolean => {
  const more = extras?.length ?? 0;
  const team = (roles !== undefined && roles.length > 0) || more > 0;
  // a request without the container flag or models is byte-identical to before: the literal has NO such key; Solo never carries models
  const t = team ? { roles: [...(roles ?? [])], ...(models !== undefined && Object.keys(models).length > 0 ? { models: { ...models } } : {}), ...(more > 0 ? { extras: [...extras!], ...(typeof extraModel === "string" ? { extraModel } : extraModel !== undefined ? { extraModels: { ...extraModel } } : {}) } : {}) } : undefined;
  const msg: ClientMsg = t !== undefined
    ? (container === true ? { t: "session.new", name, cwd, team: t, container: true } : { t: "session.new", name, cwd, team: t })
    : container === true ? { t: "session.new", name, cwd, container: true } : model !== undefined ? { t: "session.new", name, cwd, model } : { t: "session.new", name, cwd };
  if (!send(msg)) return false;
  finished.set(undefined);
  teamResult.set(undefined);
  launched.set(undefined);
  setProgress(name, { step: "server" });
  watch(name, team ? PENDING_MAX_TEAM_MS + more * TEAM_EXTRA_STEP_MS : PENDING_MAX_MS); // the server's ceiling grows per specialist
  return true;
};
/** Asks for the team role catalogue; one request in flight, nothing when offline (the dialog asks again when it opens). */
export function requestTeamCatalog(): void {
  if (catalogPending) return;
  if (!send({ t: "team.catalog" })) return;
  catalogPending = true;
  catalogTimer = setTimeout(catalogDone, CATALOG_WAIT_MS);
  (catalogTimer as { unref?(): void }).unref?.();
}
export const sendStartSession = (name: string): boolean => {
  if (!send({ t: "session.start", name })) return false;
  setProgress(name, { step: "server" });
  watch(name);
  return true;
};
export const sendDeleteSession = (name: string, typedName: string): boolean => send({ t: "session.delete", name, typedName });

export const lastError = signal<{ code: ErrorCode; ref?: string } | undefined>(undefined);

/** What a live terminal view registers so the store can route `term.*` messages and tear it down. */
export interface TerminalHandle {
  onMsg(m: Extract<ServerMsg, { t: `term.${string}` }>): void;
  /** The socket went down or came back; a terminal needs a fresh `term.open` after a reconnect (term.* is never replayed). */
  onConnection?(up: boolean): void;
  /** A server error attributed to this stream (`ref` = its sid): a failed open, control, takeover or resize. */
  onError?(code: ErrorCode): void;
  dispose(): void;
}
const terminals = new Map<number, TerminalHandle>();
let sidCounter = 0;
export const nextSid = (): number => ++sidCounter;
/** How many streams this browser holds open right now (the status bar's n/4): registered and not closed (refused, ended). */
export const liveStreams = signal(0);
const closedSids = new Set<number>();
const recount = (): void => { liveStreams.set([...terminals.keys()].filter((s) => !closedSids.has(s)).length); };
export const registerTerminal = (sid: number, h: TerminalHandle): void => { terminals.set(sid, h); recount(); };
export const unregisterTerminal = (sid: number): void => { terminals.delete(sid); closedSids.delete(sid); recount(); };
/** The stream ended or was refused (term.closed, a failed open): it no longer counts as live, though its pane is still mounted. */
export const markStreamClosed = (sid: number): void => { if (terminals.has(sid)) { closedSids.add(sid); recount(); } };
/** The main area's own view state for the status bar: the pane that has the browser's focus and the pane under control (at most one per view). */
export const viewState = signal<{ focused?: string; controlled?: string }>({});

// Tree subscriptions, reference counted: two views of one session share one `tree.sub`.
const treeRefs = new Map<string, number>();
export const wantedTrees = (): string[] => [...treeRefs.keys()];

/** More messages to restore after a (re)connect, computed at replay time (pushstore: `push.sub`, viewreport: `view`). They register themselves here, so store.ts imports neither. */
export const replayHooks: (() => ClientMsg[])[] = [];

/** The read subscriptions to restore after a (re)connect: the list, the settings, every wanted tree, then whatever the replay hooks add. */
export const wantedSubs = (): ClientMsg[] => [{ t: "list.sub" }, { t: "settings.sub" }, { t: "usage.sub" }, { t: "activity.sub" }, ...wantedTrees().map((session): ClientMsg => ({ t: "tree.sub", session })), ...replayHooks.flatMap((h) => h())];

// The live connection (set by main.tsx per login). Views send through here and never hold a socket themselves.
let transport: Pick<Connection, "send"> | undefined;
export const setTransport = (t: Pick<Connection, "send"> | undefined): void => { transport = t; };
/** False if the message was dropped (offline or logged out). Nothing is queued. */
export const send = (m: ClientMsg): boolean => transport?.send(m) ?? false;

/** Subscribes the view to a session's tree; the returned function releases it. Offline, the reconnect replay sends `tree.sub`. */
export function followTree(session: string): () => void {
  if (wantTree(session)) send({ t: "tree.sub", session });
  return () => { if (unwantTree(session)) send({ t: "tree.unsub", session }); };
}

/** Returns true if the caller must send `tree.sub` (first reference). */
export function wantTree(session: string): boolean {
  const n = treeRefs.get(session) ?? 0;
  treeRefs.set(session, n + 1);
  return n === 0;
}

/** Returns true if the caller must send `tree.unsub` (last reference gone). The cached tree is dropped too. */
export function unwantTree(session: string): boolean {
  const n = treeRefs.get(session);
  if (n === undefined) return false;
  if (n > 1) { treeRefs.set(session, n - 1); return false; }
  treeRefs.delete(session);
  dropTree(session);
  return true;
}

function dropTree(name: string): void {
  if (!trees.get().has(name)) return;
  const next = new Map(trees.get());
  next.delete(name);
  trees.set(next);
}

/**
 * A bare bad_request/limit carries no name. It fails only operations still at the first step ("server": nothing answered yet, so the refused message
 * can be theirs); once the server reported a later step it cannot be theirs (e.g. a tree-subscription cap). False if there was none.
 */
function failInFlight(code: ErrorCode): boolean {
  const next = new Map(progress.get());
  let any = false;
  for (const [name, p] of next) if (p.step === "server") { next.set(name, { step: "failed", code }); any = true; }
  if (any) progress.set(next);
  return any;
}

/** settingsstore.ts imports this file (the signal), so it registers its handlers here instead of being imported (no import cycle). */
export const settingsHooks: { push?(s: Settings): void; error?(code: ErrorCode, key?: string): void; reset?(lost: boolean): void } = {};

/** members.ts registers here (same reason as settingsHooks) [lc94-p11a]. */
export const membersHooks: { state?(m: ServerMsg): void; error?(ref: string | undefined): void; inFlight?(): boolean; down?(): void; reset?(): void } = {};
/** memberadd.ts registers here: the running "Add team member". */
export const memberAddHooks: { progress?(m: Extract<ServerMsg, { t: "member.progress" }>): void; result?(m: Extract<ServerMsg, { t: "member.result" }>): void; error?(code: ErrorCode): void; inFlight?(): boolean; down?(): void; reset?(): void } = {};

/** memberedit.ts registers here: editing members, their instructions and the one-off team operations [lc94-p10b]. */
export const memberOpHooks: {
  result?(m: Extract<ServerMsg, { t: "member.result" }>): void; text?(m: Extract<ServerMsg, { t: "member.text" }>): void;
  error?(ref: string | undefined, code: ErrorCode): void; inFlight?(): boolean; down?(): void; reset?(): void;
} = {};

/** memberremove.ts registers here: the facts and the running removal [lc94-p12]. */
export const memberRemoveHooks: {
  facts?(m: Extract<ServerMsg, { t: "member.facts" }>): void; result?(m: Extract<ServerMsg, { t: "member.result" }>): void;
  error?(ref: string | undefined, code: ErrorCode): void; inFlight?(): boolean; down?(): void; reset?(): void;
} = {};

/** templatestate.ts registers here: role templates [lc94-p11b]. */
export const templatesHooks: {
  state?(m: ServerMsg): void; text?(m: Extract<ServerMsg, { t: "template.text" }>): void; result?(m: Extract<ServerMsg, { t: "template.result" }>): void;
  error?(ref: string | undefined, code: ErrorCode): void; inFlight?(): boolean; down?(): void; reset?(): void;
} = {};

/** tabrename.ts registers its handlers here (same reason as settingsHooks). */
export const tabHooks: { result?(m: { session: string; tab: string }): void; error?(ref: string | undefined, code: ErrorCode): void; down?(): void; reset?(): void } = {};

/** pushstore.ts registers its handlers here (same reason as settingsHooks). */
/** containers.ts registers its handlers here (container sessions spec: the pre-flight status; same reason as settingsHooks). `status` gets the raw wire value and validates it itself. */
export const containersHooks: { status?(raw: unknown): void; error?(code: ErrorCode): void; reset?(): void } = {};

/** activity.ts registers its handlers here (activity feed spec: a tiny head after every append; same reason as settingsHooks; lc54: the list, its errors and the down hook went with the feed screen). */
export const activityHooks: { head?(newest: number): void; reset?(): void } = {};

/** needs.ts registers its handlers here ([lc130] Home's push of questions and results). `msg` gets the raw wire value and validates it itself. */
export const needsHooks: { msg?(raw: unknown): void; error?(code: ErrorCode): void; inFlight?(): boolean; reset?(): void } = {};

/** diag.ts registers its handlers here (Diagnostics tab [lc49]: a snapshot per ask; same reason as settingsHooks). `snapshot` gets an already validated Diag. */
/** `inFlight`: a diag ask is waiting for its answer. `error(code, bare)`: `bare` = the refusal carried no ref (an OLD server that does not know diag.get answers a bare bad_request). */
/** usagetoday.ts registers its handlers here (the Quota tab's "today by session" [lc50]; same shape as diagHooks). `snapshot` gets an already validated DayUsage. */
export const dayHooks: { snapshot?(d: DayUsage): void; error?(code: ErrorCode, bare?: true): void; inFlight?(): boolean; reset?(): void } = {};

/** budgets.ts registers its handlers here ([lc55] the Quota tab's monthly limits: the same shape and the same reason as dayHooks). */
export const budgetHooks: { snapshot?(a: BudgetAnswer): void; error?(code: ErrorCode, bare?: true): void; inFlight?(): boolean; reset?(): void } = {};
/** queueview.ts registers its handlers here ([lc59] the queue page: like budgetHooks, but the loop is keyed by session). */
export const queueHooks: { snapshot?(a: QueueAnswer, session: string): void; error?(code: ErrorCode, bare?: true): void; inFlight?(): boolean; reset?(): void } = {};

/** timeline.ts registers its handlers here ([lc54] the work timeline page: the same shape and the same reason as dayHooks). */
export const timelineHooks: { snapshot?(a: TimelineAnswer): void; error?(code: ErrorCode, bare?: true): void; inFlight?(): boolean; reset?(): void } = {};
export const diagHooks: { snapshot?(d: Diag): void; error?(code: ErrorCode, bare?: true): void; inFlight?(): boolean; reset?(): void } = {};

/** setup/setupstore.ts registers here (the setup wizard): every setup.* answer, which it parses itself; same reason as workHooks. */
export const setupHooks: { msg?(m: SetupServerMsg): void; down?(): void; reset?(): void } = {};
/** [w114e39fb] agents/agentsclient.ts registers here: every agents.* message, which it parses itself (protocol.ts does not list them yet). */
export const agentsHooks: { msg?(m: unknown): void; reset?(): void } = {};
/** [lc130-u2b] the last providers.* answer; the form that asked compares it with what was there before. */
export const providersAnswer = signal<ProvidersServerMsg | undefined>(undefined);

/** ideas.ts registers its handlers here (same reason as settingsHooks: it imports this file). */
export const ideasHooks: { push?(m: { session: string; items: Idea[]; doneTotal: number; skipped: number; state: "ok" | "too_large" }): void; error?(ref: string | undefined, code: ErrorCode): void; reset?(): void; down?(): void } = {};
export const pushHooks: { state?(s: { available: boolean; publicKey?: string; subscribed: boolean }): void; error?(code: ErrorCode): void; reset?(): void } = {};

/** composer.ts registers its handlers here (same reason as settingsHooks). */
export const promptHooks: { result?(m: { session: string; pane: string }): void; error?(ref: string | undefined, code: ErrorCode): void; down?(): void; reset?(): void } = {};

/** lastmessage.ts registers here ([lc61] the reply dialog's last agent message; same reason as promptHooks). */
export const lastMessageHooks: { answer?(m: { session: string; pane: string; text: string; at?: number; truncated: boolean }): void; error?(ref: string, code: ErrorCode): void; down?(): void; reset?(): void } = {};

/** threadstore.ts / feedstore.ts register here ([lc64] the team conversation and the team message feed; same reason as lastMessageHooks). Both ref forms of their errors (`thread`, `thread:<s>/<p>`, `feed`, `feed:<s>`) end here. */
export const threadHooks: { answer?(m: Extract<ServerMsg, { t: "pane.thread" }>): void; page?(m: Extract<ServerMsg, { t: "pane.thread.page" }>): void; error?(ref: string, code: ErrorCode): void; down?(): void; reset?(): void } = {};
export const feedHooks: { answer?(m: Extract<ServerMsg, { t: "team.messages" }>): void; error?(ref: string, code: ErrorCode): void; down?(): void; reset?(): void } = {};

/** modelswitch.ts registers here ([lc90-t9] the running agent's model; same reason). Its error refs are `model` and `model:<s>/<p>`. */
export const modelHooks: { answer?(m: Extract<ServerMsg, { t: "model.state" | "model.pending" | "model.applied" | "model.cancelled" | "model.failed" }>): void; error?(ref: string): void; down?(): void; reset?(): void } = {};

/** work/workclient.ts registers here [lc98-f1w]: every work.* answer (unchecked: it parses them itself) and the errors of its requests. */
export const workHooks: { msg?(m: { t: string }): void; error?(ref: string | undefined, code: ErrorCode): void; inFlight?(): boolean; down?(): void; reset?(): void } = {};

/** activitystore.ts registers here ([lc65] the recent activity of a session's panes; same reason as feedHooks). Both ref forms of its errors (`teamactivity`, `teamactivity:<s>`) end here. */
export const teamActivityHooks: { answer?(m: Extract<ServerMsg, { t: "team.activity" }>): void; error?(ref: string, code: ErrorCode): void; down?(): void; reset?(): void } = {};

/** scrollstate.ts registers here: it takes the history and conversation replies and errors of its own requests. */
export const scrollHooks: {
  answer?(m: { session: string; pane: string; text: string; truncated: boolean; note?: "text" }): boolean;
  conversation?(m: { session: string; pane: string; version: string } & ({ same: true } | { text: string; truncated: boolean })): boolean;
  error?(ref: string | undefined, code: ErrorCode): boolean;
  closeAll?(): void;
  down?(): void;
} = {};

export function applyServerMsg(m: ServerMsg): void {
  if (typeof m.t === "string" && (m.t as string).startsWith("agents.")) { agentsHooks.msg?.(m); return; }
  switch (m.t) {
    case "list": {
      sessions.set(m.sessions);
      sessionsLoaded.set(true);
      const names = new Set(m.sessions.map((s) => s.name));
      for (const name of trees.get().keys()) if (!names.has(name)) dropTree(name); // a vanished session leaves no stale tree
      return;
    }
    case "tree":
      if (!treeRefs.has(m.tree.name)) return; // late message of a view that is already gone
      trees.set(new Map(trees.get()).set(m.tree.name, m.tree));
      return;
    case "pane.history":
      scrollHooks.answer?.(m); // the history overlay's own reply (anything else is a late answer and dropped)
      return;
    case "pane.conversation":
      scrollHooks.conversation?.(m); // same: the overlay's own reply, anything else is dropped
      return;
    case "pane.lastmessage":
      lastMessageHooks.answer?.(m); // the reply dialog's own answer; the hook drops any other
      return;
    case "pane.thread":
      threadHooks.answer?.(m); // the store drops a frame for a key nobody holds
      return;
    case "pane.thread.page":
      threadHooks.page?.(m); // older messages: ignored unless that key is loading a page
      return;
    case "team.messages":
      feedHooks.answer?.(m);
      return;
    case "team.activity":
      teamActivityHooks.answer?.(m);
      return;
    case "members.state":
      membersHooks.state?.(m);
      return;
    case "work.head":
    case "work.result":
    case "work.missions":
    case "work.mission":
    case "work.assignment":
    case "work.deliverables":
    case "work.journal":
    case "work.members":
    case "work.decisions":
      workHooks.msg?.(m);
      return;
    case "member.progress":
      memberAddHooks.progress?.(m);
      return;
    case "member.result":
      memberAddHooks.result?.(m);
      memberOpHooks.result?.(m); // each answers only for its own op
      memberRemoveHooks.result?.(m);
      return;
    case "member.text":
      memberOpHooks.text?.(m);
      return;
    case "member.facts":
      memberRemoveHooks.facts?.(m);
      return;
    case "templates.state":
      templatesHooks.state?.(m);
      return;
    case "template.text":
      templatesHooks.text?.(m);
      return;
    case "template.result":
      templatesHooks.result?.(m);
      return;
    case "model.state":
    case "model.pending":
    case "model.applied":
    case "model.cancelled":
    case "model.failed":
      modelHooks.answer?.(m); // the store drops an answer it does not wait for
      return;
    case "team.catalog":
      catalogDone();
      teamCatalog.set(m.roles === null ? null : validCatalogRoles(m.roles) ?? null); // a catalogue that does not validate is no catalogue
      teamMeta.set(validMeta(m.lead));
      return;
    case "models.list": {
      modelsDone();
      const list = m.state === "ok" ? wireModelList(m) : undefined; // the strict parser, the same as the server's
      if (list === undefined) modelsState.set({ ...modelsState.get(), phase: "failed" });
      else {
        const stale = m.state === "ok" && m.stale === true;
        const refused = modelsRefreshing && !stale && m.at === modelsState.get()?.at;
        modelsState.set({ phase: "ok", list, ...(Number.isSafeInteger(m.at) && m.at > 0 ? { at: m.at } : {}), ...(stale ? { stale: true as const } : {}), ...(refused ? { refused: true as const } : {}) });
      }
      return;
    }
    case "session.progress": {
      if (m.step === "done") {
        const r = m.team === undefined ? undefined : validTeamResult(m.team);
        if (r !== undefined) teamResult.set({ name: m.name, result: r }); // BEFORE `finished`: whoever reacts to the finish sees the result
        const models = m.models === undefined ? undefined : validLaunchModels(m.models);
        if (models !== undefined) launched.set({ name: m.name, models });
        setProgress(m.name, undefined);
        finished.set(m.name);
        return;
      }
      if (m.step === "extra") {
        const p = progress.get().get(m.name);
        if (p === undefined || p.step === "failed" || m.extra === undefined) return;
        setProgress(m.name, { ...p, step: "extra", extras: new Map(p.extras).set(m.extra.id, m.extra.phase) });
        return;
      }
      setProgress(m.name, { step: m.step as Progress["step"], ...(m.code !== undefined ? { code: m.code } : {}), ...(m.path !== undefined ? { path: m.path } : {}), ...(m.why !== undefined && KNOWN_WHY.has(m.why) ? { why: m.why } : {}), ...(m.container !== undefined ? { container: m.container } : {}) });
      return;
    }
    case "error": {
      if (m.ref === "models") { modelsEnd(m.code === "limit" ? "limited" : "failed"); return; } // the picker's own status line: never the banner, never an open lifecycle dialog
      if (m.ref === "model" || m.ref?.startsWith("model:")) { modelHooks.error?.(m.ref); return; } // [lc90-t9] the drawer's own line, never the banner
      if (m.ref === "settings") { settingsHooks.error?.(m.code); return; } // belongs to the settings panel's status line, not the page banner
      if (m.ref?.startsWith("settings:")) { settingsHooks.error?.(m.code, m.ref.slice("settings:".length)); return; } // a keyed setting (`settings:order`, `settings:usageAlert`): its own status line, never the banner or lastError
      if (m.ref === "lastmessage" || m.ref?.startsWith("lastmessage:")) { lastMessageHooks.error?.(m.ref, m.code); return; } // belongs to the reply dialog's last-message block: BEFORE failInFlight (the bare bad_request below would end an open dialog) and never lastError
      if (m.ref === "thread" || m.ref?.startsWith("thread:") || m.ref === "thread-page" || m.ref?.startsWith("thread-page:")) { threadHooks.error?.(m.ref, m.code); return; } // [lc64] belongs to the conversation view (pane.thread.page refs too [lc74]): BEFORE failInFlight, never lastError, never the banner
      if (m.ref === "feed" || m.ref?.startsWith("feed:")) { feedHooks.error?.(m.ref, m.code); return; } // [lc64] the same for the team message feed
      if (m.ref === "teamactivity" || m.ref?.startsWith("teamactivity:")) { teamActivityHooks.error?.(m.ref, m.code); return; } // [lc65] the same for the recent activity
      if (m.ref?.startsWith("prompt")) { promptHooks.error?.(m.ref, m.code); return; } // belongs to the reply dialog: never the banner, never lastError, never an open lifecycle dialog
      if (m.ref === "tab" || m.ref?.startsWith("tab:")) { tabHooks.error?.(m.ref, m.code); return; } // belongs to the tab rename field: never the banner, never lastError, never an open lifecycle dialog (`tree:` refs are another prefix)
      if (m.ref === "push") { pushHooks.error?.(m.code); return; } // belongs to the notifications row, not the page banner
      if (m.ref !== undefined && /^(work|assign|mission|review)\./.test(m.ref)) { workHooks.error?.(m.ref, m.code); return; } // [lc98-f1w] the screen's own lines
      if (m.ref === "templates.get" || m.ref?.startsWith("template.")) { templatesHooks.error?.(m.ref, m.code); return; } // [lc94-p11b] the dialog's own lines
      if (m.ref === "member.check" || m.ref === "member.remove") { memberRemoveHooks.error?.(m.ref, m.code); return; } // [lc94-p12] the remove dialog's own lines
      if (m.ref === "team.order" || m.ref?.startsWith("member.")) { memberOpHooks.error?.(m.ref, m.code); return; } // [lc94-p10b] the member controls' own lines
      if (m.ref === "members.get" || m.ref?.startsWith("members:")) { membersHooks.error?.(m.ref); return; } // [lc94-p11a] the subscription limit: the "+" says so itself
      if (m.ref === undefined && m.code === "bad_request" && needsHooks.inFlight?.()) { needsHooks.error?.(m.code); return; } // [lc130] an old server does not know needs.sub: the newest message, so asked before the other skew checks
      if (m.ref === undefined && (m.code === "bad_request" || m.code === "limit") && memberAddHooks.inFlight?.()) { memberAddHooks.error?.(m.code); return; } // the running add: its own dialog, never the banner
      if (m.ref === undefined && (m.code === "bad_request" || m.code === "limit") && memberOpHooks.inFlight?.()) { memberOpHooks.error?.(undefined, m.code); return; } // [lc94-p10b] a running edit or team operation
      if (m.ref === undefined && (m.code === "bad_request" || m.code === "limit") && memberRemoveHooks.inFlight?.()) { memberRemoveHooks.error?.(undefined, m.code); return; } // [lc94-p12]
      if (m.ref === undefined && (m.code === "bad_request" || m.code === "limit") && workHooks.inFlight?.()) { workHooks.error?.(undefined, m.code); return; } // [lc98-f1w] an old server does not know work.*; newer than the asks below
      if (m.ref === undefined && m.code === "bad_request" && templatesHooks.inFlight?.()) { templatesHooks.error?.(undefined, m.code); return; } // an old server, or a write it would not read
      if (m.ref === undefined && m.code === "bad_request" && membersHooks.inFlight?.()) { membersHooks.error?.(undefined); return; } // an old server does not know members.get; asked first of the skew checks, as it is the newest message
      if (m.ref === "containers") { containersHooks.error?.(m.code); return; } // a refused containers.status (the 4/s limiter): never the banner, never failInFlight (it would end an open New/Start of a HOST session)
      if (m.ref === "needs.sub") { needsHooks.error?.(m.code); return; } // [lc130] Home's own lines
      if (m.ref === "diag") { diagHooks.error?.(m.code); return; } // a refused diag.get (the 4/s limiter or a malformed ask): BEFORE failInFlight, so it never ends an open dialog and never reaches lastError
      if (m.ref === "timeline.get") { timelineHooks.error?.(m.code); return; } // a refused timeline.get (the 4/s limiter or a malformed ask): BEFORE failInFlight, like usage.today
      if (m.ref === "budget.get") { budgetHooks.error?.(m.code); return; } // a refused budget.get (the 4/s limiter or a malformed ask): BEFORE failInFlight, like usage.today
      if (m.ref === "queue.get") { queueHooks.error?.(m.code); return; } // a refused queue.get (the 4/s limiter or a malformed ask): BEFORE failInFlight, so an open New-session dialog survives it and nothing reaches lastError
      if (m.ref === "usage.today") { dayHooks.error?.(m.code); return; } // a refused usage.today (the 4/s limiter or a malformed ask): BEFORE failInFlight, like diag
      if (m.ref === "ideas" || m.ref?.startsWith("ideas:")) { ideasHooks.error?.(m.ref, m.code); return; } // belongs to the Ideas view's status line: BEFORE failInFlight, so an open New-session dialog survives it
      if (m.ref === undefined && m.code === "bad_request" && diagHooks.inFlight?.()) { diagHooks.error?.(m.code, true); return; } // version skew: an old server answers diag.get with a bare bad_request; while an ask is in flight it is that one: never the banner, never an open dialog
      if (m.ref === undefined && m.code === "bad_request" && timelineHooks.inFlight?.()) { timelineHooks.error?.(m.code, true); return; } // the same version skew for timeline.get (an old server)
      if (m.ref === undefined && m.code === "bad_request" && budgetHooks.inFlight?.()) { budgetHooks.error?.(m.code, true); return; } // the same version skew for budget.get (an old server)
      if (m.ref === undefined && m.code === "bad_request" && queueHooks.inFlight?.()) { queueHooks.error?.(m.code, true); return; } // the same version skew for queue.get (an old server)
      if (m.ref === undefined && m.code === "bad_request" && dayHooks.inFlight?.()) { dayHooks.error?.(m.code, true); return; } // the same version skew for usage.today (an old server)
      if (m.ref === undefined && (m.code === "bad_request" || m.code === "limit") && failInFlight(m.code)) return; // a parse failure or the budget carries no name: it ends the open dialog
      if (m.ref?.startsWith("history:") || m.ref?.startsWith("conversation:")) { scrollHooks.error?.(m.ref, m.code); return; } // belongs to the history overlay: never a page error
      const h = m.ref !== undefined && /^\d+$/.test(m.ref) ? terminals.get(Number(m.ref)) : undefined;
      if (h?.onError) { h.onError(m.code); return; } // belongs to a stream: not a page-level error
      lastError.set({ code: m.code, ...(m.ref !== undefined ? { ref: m.ref } : {}) });
      return;
    }
    case "providers.discover": case "providers.preview": case "providers.connect": case "providers.refs": case "providers.detach": case "providers.summary": case "providers.error":
      // ws.ts only reads JSON: the strict parser decides here, and an unreadable answer still ends the wait
      providersAnswer.set(parseProvidersServerMsg(JSON.stringify(m)) ?? { t: "providers.error", code: "failed" });
      return;
    case "setup.state": case "setup.check": case "setup.plan": case "setup.job": case "setup.auth": case "setup.test": case "setup.error":
      setupHooks.msg?.(m);
      return;
    case "needs":
      needsHooks.msg?.(m.sessions);
      return;
    case "settings":
      settingsHooks.push?.(m.settings);
      return;
    case "tab.rename.result":
      tabHooks.result?.({ session: m.session, tab: m.tab });
      return;
    case "prompt.result":
      promptHooks.result?.({ session: m.session, pane: m.pane });
      return;
    case "push.state":
      pushHooks.state?.({ available: m.available, subscribed: m.subscribed, ...(m.publicKey !== undefined ? { publicKey: m.publicKey } : {}) });
      return;
    case "usage":
      if (isUsage(m.usage)) { setServerNow(m.serverNow); usage.set(m.usage); } // a malformed push (version skew) leaves the last reading; serverNow first, so the render that follows already uses the corrected clock
      return;
    case "containers":
      containersHooks.status?.(m.status); // validated by containers.ts: a malformed push keeps the last good status
      return;
    case "activity.head":
      if (isSeq(m.newest)) activityHooks.head?.(m.newest); // a malformed head (version skew, hostile) is dropped
      return;
    case "budget": {
      const b = parseBudgetAnswer(m); // a malformed body (version skew, hostile) keeps the last one
      if (b !== undefined) budgetHooks.snapshot?.(b);
      else budgetHooks.error?.("bad_request"); // answered but unusable: settle the ask (never "noanswer"), the next tick asks again
      return;
    }
    case "queue": {
      const { t: _t, session, ...body } = m;
      const a = isSessionName(session) ? parseQueueAnswer(body) : undefined; // a bad name or body (version skew, hostile) keeps the last one
      if (a !== undefined) queueHooks.snapshot?.(a, session);
      else queueHooks.error?.("bad_request"); // answered but unusable: settle the ask (never "noanswer"), the next tick asks again
      return;
    }
    case "usage.day": {
      const d = parseDayUsage(m.day); // a malformed body (version skew, hostile) keeps the last one
      if (d !== undefined) dayHooks.snapshot?.(d);
      else dayHooks.error?.("bad_request"); // the ask is answered, just unusable: settle it (never "noanswer"), the next tick asks again
      return;
    }
    case "timeline": {
      const a = parseTimelineAnswer(m, (x) => TEAM_MODEL_RE.test(x)); // a malformed body (version skew, hostile) keeps the last one
      if (a !== undefined) timelineHooks.snapshot?.(a);
      else timelineHooks.error?.("bad_request"); // answered but unusable: settle the ask (never "noanswer"), the next tick asks again
      return;
    }
    case "diag": {
      const d = parseDiag(m.diag); // a malformed snapshot (version skew, hostile) keeps the last one
      if (d !== undefined) diagHooks.snapshot?.(d);
      return;
    }
    case "ideas":
      ideasHooks.push?.({ session: m.session, items: m.items, doneTotal: m.doneTotal, skipped: m.skipped, state: m.state });
      return;
    default: {
      // [lc35 T18] the sid-less messages (containers, errors, ...) must never touch the
      // stream map: only the term.* messages carry a sid
      const term = m as { t: string; sid?: number };
      if (term.sid !== undefined) {
        if (term.t === "term.closed") markStreamClosed(term.sid);
        terminals.get(term.sid)?.onMsg(m as never); // unknown sid: a stream we already closed, drop
      }
    }
  }
}

/** Which sessions the app follows in the background: every one that is up (a stopped one is released and its tree dropped). */
export const followable = (list: SessionSummary[]): string[] =>
  list.filter((s) => s.state === "running" || s.state === "disconnected").map((s) => s.name).sort();

/** What to follow and release to go from the held sessions to the wanted ones; the others keep their subscription and cached tree. */
export function diffFollow(held: Iterable<string>, want: string[]): { follow: string[]; release: string[] } {
  const have = new Set(held);
  const wanted = new Set(want);
  return { follow: want.filter((n) => !have.has(n)), release: [...have].filter((n) => !wanted.has(n)) };
}

export function setConnection(c: "up" | "down"): void {
  if (connection.get() === c) return;
  connection.set(c);
  if (c === "down") { // the progress goes to the requesting connection only: its pending rows end with it
    for (const [n, p] of progress.get()) if (p.step !== "failed") stopTimer(n);
    const kept = new Map([...progress.get()].filter(([, p]) => p.step === "failed"));
    if (kept.size !== progress.get().size) progress.set(kept);
  }
  if (c === "down") ideasHooks.down?.(); // a write that was sent may or may not have been saved
  if (c === "down") catalogDone(); // a catalogue answer cannot arrive on the dead socket
  if (c === "down") modelsEnd("failed");
  if (c === "down") modelHooks.down?.(); // [lc90-t9] a sent change has no answer any more
  if (c === "down") scrollHooks.down?.();
  if (c === "down") tabHooks.down?.();
  if (c === "down") lastMessageHooks.down?.(); // the answer can no longer arrive
  if (c === "down") threadHooks.down?.(); // [lc64] the answers can no longer arrive
  if (c === "down") feedHooks.down?.();
  if (c === "down") teamActivityHooks.down?.();
  if (c === "down") membersHooks.down?.();
  if (c === "down") workHooks.down?.(); // [lc98-f1w] a sent write has an unknown outcome now
  if (c === "down") setupHooks.down?.();
  if (c === "down") memberAddHooks.down?.(); // [lc94-p11a] the result is unknown now
  if (c === "down") templatesHooks.down?.();
  if (c === "down") memberOpHooks.down?.();
  if (c === "down") memberRemoveHooks.down?.();
  if (c === "down") promptHooks.down?.(); // a prompt that was sent may or may not have arrived
  if (c === "down") settingsHooks.reset?.(true); // an answer to a settings.set cannot arrive any more
  for (const h of [...terminals.values()]) h.onConnection?.(c === "up");
}

/** What Home shows again when you come back to it [lc130]: memory only. */
export const homeView: { query: string; filter: HomeFilter; all: boolean; scroll: number } = { query: "", filter: "all", all: false, scroll: 0 };
export type HomeFilter = "all" | "running" | "working" | "needs";

/** Logout or an expired login: nothing of this login survives (spec: frames never persist, terminals cleared). */
export function resetOnLogout(): void {
  const handles = [...terminals.values()];
  terminals.clear();
  closedSids.clear();
  liveStreams.set(0);
  viewState.set({});
  for (const h of handles) h.dispose();
  treeRefs.clear();
  transport = undefined;
  sessions.set([]);
  sessionsLoaded.set(false);
  Object.assign(homeView, { query: "", filter: "all", all: false, scroll: 0 });
  trees.set(new Map());
  lastError.set(undefined);
  for (const n of [...pendingTimers.keys()]) stopTimer(n);
  progress.set(new Map());
  finished.set(undefined);
  teamResult.set(undefined);
  launched.set(undefined);
  teamCatalog.set(undefined);
  teamMeta.set(undefined);
  catalogDone();
  modelsDone();
  modelsState.set(undefined);
  modelHooks.reset?.();
  settingsHooks.reset?.(false);
  pushHooks.reset?.();
  ideasHooks.reset?.();
  activityHooks.reset?.();
  diagHooks.reset?.();
  needsHooks.reset?.();
  dayHooks.reset?.();
  budgetHooks.reset?.();
  queueHooks.reset?.();
  timelineHooks.reset?.();
  containersHooks.reset?.();
  promptHooks.reset?.();
  lastMessageHooks.reset?.();
  threadHooks.reset?.();
  feedHooks.reset?.();
  teamActivityHooks.reset?.();
  membersHooks.reset?.();
  workHooks.reset?.();
  agentsHooks.reset?.();
  setupHooks.reset?.();
  providersAnswer.set(undefined);
  memberAddHooks.reset?.();
  templatesHooks.reset?.();
  memberOpHooks.reset?.(); memberRemoveHooks.reset?.();
  tabHooks.reset?.();
  scrollHooks.closeAll?.();
  usage.set(UNKNOWN_USAGE);
  connection.set("down");
}
