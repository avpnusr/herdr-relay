// One authenticated WebSocket connection: parse (Task 4's parseClientMsg),
// rate-limit term.input by DROPPING (never killing the connection), route to the
// hub and the stream manager, and keep the session's stream children alive only
// while the cookie session is still valid (spec: streams flow without client
// messages, so a timer checks stillValid periodically). Errors reach the browser
// only as {t:"error", code} (+ ref for term.*). Pings every pingMs.
import { createHash } from "node:crypto";
import type { RawData, WebSocket } from "ws";
import { ERROR_CODES, modelRef, parseClientMsg, type ClientMsg, type ErrorCode, type ServerMsg, type SessionState, type SessionSummary, type SessionTree } from "../shared/protocol.ts";
import { isSetupClientType, type SetupClientMsg, type SetupClientType } from "../shared/setup.ts";
import { isProvidersClientType, type ProvidersClientMsg, type ProvidersClientType } from "../shared/providers.ts";
import { isAgentsClientType, parseAgentsServerMsg } from "../shared/agentui.ts";
import { REQUEST_ID_RE as AGENT_REQUEST_ID_RE } from "../shared/agentapi.ts";
import type { ProvidersService } from "./providers/service.ts";
import type { SetupService } from "./setupservice.ts";
import { TEAM_MODEL_RE } from "../shared/team.ts";
import type { LinkRef } from "../shared/modellink.ts";
import type { ModelLinkService } from "./modellink.ts";
import type { MemberOps } from "./memberops.ts";
import type { TemplatesService, TemplateResultBody, TemplateTextResult } from "./templateservice.ts";
import { createBudget, type Budget } from "./notify.ts";
import type { Diag } from "../shared/diag.ts";
import type { DayUsage } from "../shared/usageday.ts";
import type { TimelineAnswer, TimelineRange } from "../shared/timeline.ts";
import type { BudgetAnswer } from "../shared/budgets.ts";
import type { QueueAnswer } from "../shared/queueview.ts";
import { isSessionName } from "./ids.ts";
import { IDEA_NOTE_MAX, IDEA_PRIORITIES, IDEA_TASK_RE, IDEA_TEXT_MAX, IDEA_TITLE_MAX, normalizeIdeaText, viewOf } from "../shared/ideas.ts";
import type { Hub } from "./hub.ts";
import type { Audit } from "./audit.ts";
import type { Lifecycle, SessionProgress } from "./lifecycle.ts";
import type { ConnStreams } from "./streams.ts";
import type { SettingsStore } from "./settingsstore.ts";
import { auditPut, isPutKey } from "../shared/settings.ts";
import type { UsageService } from "./usage.ts"; // SPIKE usage meters
import type { PushService } from "./pushservice.ts";
import type { ViewRegistry } from "./views.ts";
import type { TeamService } from "./team.ts";
import type { PromptLimiter } from "./promptlimits.ts";
import { createSettingsLimiter, type SettingsLimiter } from "./settingslimits.ts";
import type { IdeasStore, IdeaInput } from "./ideasstore.ts";
import type { ActivityStore } from "./activitystore.ts";
import { normalizePrompt, promptRef } from "../shared/prompt.ts";
import { answersIn } from "../shared/askanswer.ts";
import { labelChars, normalizeTabLabel, tabRef } from "../shared/tablabel.ts";
import { capAnsiTail, sanitizeSgr } from "./ansisanitize.ts";
import { feedFrame, threadFrame, formerThreadFrame, threadPageFrame } from "../shared/teamfeed.ts";
import { tryFeedSlot } from "./feedlimit.ts";
import { activityFrame } from "../shared/teamactivity.ts";
import type { ActivityService } from "./activityservice.ts";
import type { WorkService } from "./workservice.ts";
import { isWorkWriteMsg, type WorkWriteMsg } from "./workwrites.ts";
import type { WorkClientMsg } from "../shared/workproto.ts";
import type { AgentRuntime } from "./agentapi/runtime.ts";

export interface Limits {
  loginMax: number; // attempts per source address per window
  globalLoginMax: number; // attempts per window over all sources (a proxy hides the real address)
  loginWindowMs: number;
  sessionTtlMs: number;
  sessionMax: number;
  maxUrlLength: number;
  inputPerSec: number; // term.input messages per second; over-limit input is dropped, never kills the connection
  wsMaxPayloadBytes: number; // must cover a 1 MB paste plus its JSON envelope
  maxWsConnections: number;
  pingMs: number;
  stillValidMs: number; // the session-validity check interval (stream children die with the session)
  msgPerSec: number; // ALL messages per connection per second; excess dropped, ONE limit error per second
  maxTreeSubs: number; // tree subscriptions per connection
  sendBufferMaxBytes: number; // whole-connection send buffer cap (pane frames are capped per pane at 1 MB, this is the backstop)
  promptPerMin: number; // pane.prompt per login-session (browser fingerprint) per minute
  promptGapMs: number; // the spacing between two prompts of one login-session
  promptGlobalPerMin: number; // pane.prompt per minute over the whole server
  settingsPerSec: number; // settings.order/settings.put per login-session per second (settings put groundwork)
  settingsPerMin: number; // settings.order/settings.put per login-session per minute
  tabRenamePerMin: number; // tab.rename per login-session per minute (tab rename spec)
  tabRenameGapMs: number; // the spacing between two renames of one login-session
  tabRenameGlobalPerMin: number; // tab.rename per minute over the whole server
  ideasPerSec: number; // ideas.add/set/drop per login-session per second (ideas view spec)
  ideasPerMin: number; // ideas.add/set/drop per login-session per minute
  backgroundPerSec: number; // background picture uploads per login-session per second (terminal backgrounds spec)
  backgroundPerMin: number; // background picture uploads per login-session per minute
  uploadPerSec: number; // reply-picture uploads per login-session per second (attach picture spec)
  uploadPerMin: number; // reply-picture uploads per login-session per minute
  uploadInflight: number; // server-wide concurrent reply-picture uploads in flight (memory bound)
  templatesPerSec: number; // [lc94-p5b A] template.save/delete per login-session per second
  templatesPerMin: number; // template.save/delete per login-session per minute
}

/** ONE predicate for sub AND writes: a running or disconnected session can use the ideas view. */
export const ideaSessionUsable = (state: SessionState): boolean => state === "running" || state === "disconnected";

export const DEFAULT_LIMITS: Limits = {
  loginMax: 10,
  globalLoginMax: 50,
  loginWindowMs: 10 * 60_000,
  sessionTtlMs: 30 * 24 * 3600_000, // owner choice [lc78]; logins are kept across a server restart [lc109]
  sessionMax: 50,
  maxUrlLength: 2048,
  inputPerSec: 100,
  wsMaxPayloadBytes: 4 * 1024 * 1024, // >= 1 MB paste + JSON escaping overhead
  maxWsConnections: 20,
  pingMs: 30_000,
  stillValidMs: 5_000,
  msgPerSec: 200,
  maxTreeSubs: 64,
  sendBufferMaxBytes: 32 * 1024 * 1024,
  promptPerMin: 6,
  promptGapMs: 1500,
  promptGlobalPerMin: 30,
  settingsPerSec: 2,
  settingsPerMin: 30,
  tabRenamePerMin: 10,
  tabRenameGapMs: 1000,
  tabRenameGlobalPerMin: 30,
  ideasPerSec: 2,
  ideasPerMin: 30,
  backgroundPerSec: 2,
  backgroundPerMin: 6,
  uploadPerSec: 2,
  uploadPerMin: 6,
  uploadInflight: 4,
  templatesPerSec: 2,
  templatesPerMin: 30,
};

export interface Connection {
  /** Closes the socket, unsubscribes and disposes the connection's stream children. */
  kill(code: number, reason: string): void;
  /** The server ended a stream of this connection (term.closed): drop its input budget. */
  sidEnded(sid: number): void;
}

const CODES: ErrorCode[] = ERROR_CODES; // the one shared list (final wave dedup)

const HISTORY_MAX_BYTES = 256 * 1024; // the history view shows the last 256 KiB
const HISTORY_COOLDOWN_MS = 2_000; // one history read per (session, pane) per 2 s (a big text payload)
const MAX_INPUT_SIDS = 64; // only open sids have budget entries; far above the 4-live cap
// scroll spike: at most 4 concurrent ANSI history reads server-WIDE (keyed by the hub:
// one state per server, never shared between test servers in one process)
const ANSI_HISTORY_MAX_CONCURRENT = 4;
const ansiReads = new WeakMap<object, number>();
const CONVERSATION_MAX_CONCURRENT = 2; // server-wide pane.conversation reads (each can render up to ~768 KiB)
const conversationReads = new WeakMap<object, number>();
const LASTMESSAGE_COOLDOWN_MS = 1_000; // one pane.lastmessage read per (session, pane) per 1 s
// reply dialog [lc61]: its own server-wide cap (4), never sharing conversationReads (a History load must not starve it)
const LASTMESSAGE_MAX_CONCURRENT = 4;
const lastMessageReads = new WeakMap<object, number>();
const THREAD_COOLDOWN_MS = 1_000; // one pane.thread read per (session, pane) per 1 s
// team conversations [lc64]: its own server-wide cap (4), never sharing the other counters
const THREAD_MAX_CONCURRENT = 4;
const threadReads = new WeakMap<object, number>();
// [lc74] one pane.thread.page read at a time server wide (16 MiB parsed on the event loop) and a
// server-wide page cooldown per (session, pane): several sockets cannot page the same pane twice a second
const PAGE_MAX_CONCURRENT = 1;
const pageReads = new WeakMap<object, number>();
const threadPageBy = new WeakMap<object, Map<string, number>>();
const FEED_COOLDOWN_MS = 2_000; // one team.messages read per session per 2 s
// team conversations feed [lc64]: its own server-wide cap (2), never sharing the other counters
const ACTIVITY_COOLDOWN_MS = 2_000; // one team.activity read per session per 2 s
// recent activity [lc65]: its own server-wide cap (2), never sharing the other counters
const ACTIVITY_MAX_CONCURRENT = 2;
const activityReads = new WeakMap<object, number>();
const HISTORY_IN_FLIGHT_MAX = 2; // concurrent pane.read replies per connection (each can be ~2 MB raw)
const IDEA_MAX_SUBS = 4; // ideas subscriptions per connection (ideas view spec)
const IDEA_SUB_PER_SEC = 4; // ideas.sub per connection per second: a sub FOLDS a list, so a flood must not (M2b)
const ACTIVITY_LIST_PER_SEC = 4; // activity.list per connection per second: a list is a ~100 KB worst-case memory snapshot (200 x 512 B)
const NEEDS_SUB_PER_SEC = 4; // [lc130-n] needs.sub per connection per second: an answer builds one row per visible session
/** A wire note: '' or whitespace-only clears with '', anything else must normalise under 200. */
const ideaNote = (raw: string): string | "bad" => (raw.trim() === "" ? "" : normalizeIdeaText(raw, IDEA_NOTE_MAX)) ?? "bad";
const SETTING_SET_PER_SEC = 5; // settings.set per connection per second: a flood must not spam the journal or the disk
const PUSH_MSG_PER_SEC = 5; // push.sub/add/remove/test share ONE fixed window per connection (view is exempt)
const PUSH_TEST_COOLDOWN_MS = 10_000; // push.test once per 10 s per connection (a real send, unlike push.sub)
// [lc90-t2] models.list: 1/s per login, keyed by the probe object (one budget per server)
const modelsAskAt = new WeakMap<object, Map<string, number>>();
// [lc90-t5b] model switch limits: per login (get 1/s + 4 in flight; set and cancel each 1/s + 10/min) and one
// server-wide set budget; keyed on the link service so one budget serves a whole server.
const MODEL_GET_PER_SEC = 1;
const MODEL_GET_INFLIGHT = 4;
const MODEL_SWITCH_PER_SEC = 1;
const MODEL_SWITCH_PER_MIN = 10;
const MODEL_SET_GLOBAL_PER_MIN = 30;
const MODEL_LIMIT_AUDIT_PER_MIN_MS = 60_000;
interface ModelBudgetState {
  getLast: Map<string, number>;
  getInflight: Map<string, number>;
  setLast: Map<string, number>;
  setMinute: Map<string, { start: number; count: number }>;
  cancelLast: Map<string, number>;
  cancelMinute: Map<string, { start: number; count: number }>;
  globalSet: Budget;
  lastLimitAuditAt: number;
}
const modelBudgetBy = new WeakMap<object, ModelBudgetState>();
const modelBudgetsFor = (svc: object, now: () => number): ModelBudgetState => {
  let b = modelBudgetBy.get(svc);
  if (b === undefined) {
    b = { getLast: new Map(), getInflight: new Map(), setLast: new Map(), setMinute: new Map(), cancelLast: new Map(), cancelMinute: new Map(), globalSet: createBudget({ now, max: MODEL_SET_GLOBAL_PER_MIN, windowMs: 60_000 }), lastLimitAuditAt: -Infinity };
    modelBudgetBy.set(svc, b);
  }
  return b;
};
const takeLoginPerSec = (m: Map<string, number>, fp: string, t: number): boolean => {
  pruneTimedMap(m, t, 120_000);
  const last = m.get(fp);
  if (last !== undefined && t - last < 1000) return false;
  m.set(fp, t);
  return true;
};
const pruneTimedMap = (m: Map<string, number>, t: number, idleMs: number): void => {
  if (m.size <= 256) return;
  for (const [k, at] of m) if (t - at >= idleMs) m.delete(k);
};
const takeLoginPerMin = (m: Map<string, { start: number; count: number }>, fp: string, t: number, max: number): boolean => {
  if (m.size > 256) { for (const [k, v] of m) if (t - v.start >= 60_000) m.delete(k); }
  let e = m.get(fp);
  if (e === undefined || t - e.start >= 60_000) { e = { start: t, count: 0 }; m.set(fp, e); }
  if (e.count >= max) return false;
  e.count++;
  return true;
};
const modelToField = (to?: LinkRef): string => {
  if (to === undefined) return "other";
  const v = `${to.provider}/${to.model}`;
  return TEAM_MODEL_RE.test(v) ? v : "other";
};
// reply box: the once-per-minute prompt_limited gate, keyed by the limiter object so the
// state is per SERVER (one limiter per server), never per connection and never per process-wide
// for unrelated test servers
const promptLimitedAt = new WeakMap<object, number>();

// ESC sequences, C0 and C1 controls are stripped except \n and \t (plain text from
// herdr has no colours; C1 must go too - e.g. U+009D is OSC and a hostile pane could
// smuggle an OSC 52 clipboard read into the history view through it)
const stripHistory = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

const capHistoryTail = (text: string): { text: string; truncated: boolean } => {
  if (Buffer.byteLength(text, "utf8") <= HISTORY_MAX_BYTES) return { text, truncated: false };
  const buf = Buffer.from(text, "utf8");
  let start = buf.length - HISTORY_MAX_BYTES;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++; // do not start mid-codepoint
  return { text: buf.subarray(start).toString("utf8"), truncated: true };
};

/** Maps a hub/adapter error to a code. The message text is never forwarded. */
export function classify(err: unknown): ErrorCode {
  const text = err instanceof Error ? err.message : "";
  return CODES.includes(text as ErrorCode) ? (text as ErrorCode) : "failed";
}

export function runConnection(ws: WebSocket, ctx: {
  hub: Hub;
  lifecycle: Lifecycle;
  connStreams: ConnStreams;
  audit: Audit;
  /** Rate-limited (1/s per event+code) audit for stop failures, built in http.ts. */
  stopFailAudit: (event: string, fields: Record<string, string | number>, browser?: string) => void;
  browserFp: string;
  /** [af2-edge A6-3] sha256 of the session cookie id (never the id itself) for push subscription ownership. */
  loginKey: string;
  limits: Limits;
  settings: SettingsStore; // the instance's settings store (settings panel spec)
  usage: UsageService; // SPIKE usage meters
  push: PushService; // push notifications (push spec)
  views: ViewRegistry; // what the owner is looking at (view messages)
  team: TeamService; // the team start feature (start team spec)
  /** [w99197bf0-b4] the setup wizard's service; absent = every setup.* answers failed. */
  setup?: SetupService;
  /** [lc130-p2a] the endpoint/providers service; absent = every providers.* answers failed. */
  providers?: ProvidersService;
  /** [w114e39fb-b8b] the Integrations owner surface; absent = every agents.* answers failed. */
  agents?: AgentRuntime;
  /** [w114e39fb-b8b] Integrations messages per login, their own budget (one per server). */
  agentsLimiter?: SettingsLimiter;
  /** [w99197bf0-b4] the Origin of this socket's upgrade request (already checked). */
  origin: string;
  /** [lc90-t2] the server-wide model probe; absent = models.list answers nothing. */
  models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<import("./modelprobe.ts").ModelProbeReply> };
  /** [lc90-t5b] the server-wide model-switch link; absent = every model.* answers not_loaded. */
  modelLink?: ModelLinkService;
  /** [lc94-p5a] team membership operations; absent = members.get answers manageable off and member.add off. */
  members?: MemberOps;
  /** [lc94-p7w] personal + built-in templates; absent = templates.get answers off, template.* answer off. */
  templates?: TemplatesService;
  /** [lc98-w4e] the work screens' server surface; absent = every work.* answers failed. */
  works?: WorkService;
  /** [lc98-w4e] work writes per login (2/s + 30/min, from workwrites.ts). */
  workWritesLimiter: SettingsLimiter;
  prompts: PromptLimiter; // the server's ONE prompt budget set (reply box spec)
  /** Session-name prefixes left out of the session list sent to the browser (cfg.hideSessions); absent = none. */
  hideSessions?: readonly string[];
  /** [lc58 N1] the owner's input log: absent = not tracked. */
  inputLog?: { touch(session: string, pane: string): void };
  settingsLimiter: SettingsLimiter; // the server's ONE settings budget (settings.order and settings.put share it)
  /** [lc94-p5b A] ONE template write budget per login, shared by template.save and template.delete. */
  templatesLimiter: SettingsLimiter;
  ideas: IdeasStore; // the ideas store (ideas view spec)
  /** [lc35 T18] the container feature: absent = every containers.* answer says why 'off' */
  containers?: import("./containers.ts").Containers;
  /** [lc44 P2d] the Conversation view: absent = pane.conversation answers no_conversation */
  conversation?: { reader: import("./conversation.ts").ConversationReader; root: string; thread?: import("./threadservice.ts").ThreadService; feed?: import("./feedservice.ts").FeedService; activity?: ActivityService };
  /** [lc49 T4] the diagnostics collector: absent = every diag.get is answered with nothing */
  diag?: () => Diag;
  /** [lc50 T4] today's usage collector: absent = every usage.today is answered with nothing */
  usageToday?: () => Promise<DayUsage>;
  /** [lc54 B6] the work timeline: absent = every timeline.get is answered with nothing */
  timeline?: (range: TimelineRange) => Promise<TimelineAnswer>;
  /** [lc55 T4] the spend limits: absent = every budget.get is answered with nothing */
  budget?: () => Promise<BudgetAnswer>;
  /** [lc59] the queue page: absent = every queue.get is answered with nothing */
  queue?: (session: string) => QueueAnswer;
  ideasLimiter: SettingsLimiter; // the SECOND limiter instance: idea writes have their own 2/s + 30/min budget
  activity: ActivityStore; // the activity log (activity feed spec): head pushes + memory snapshots
  tabRenames: PromptLimiter; // the server's ONE tab-rename budget set (tab rename spec)
  now: () => number;
  stillValid: () => boolean;
  /** The single send path, buffer-cap included (the 32 MiB kill lives in http.ts). */
  send: (m: ServerMsg) => void;
}): Connection {
  const { hub, connStreams, audit, limits } = ctx;
  const shown = (l: SessionSummary[]): SessionSummary[] => (ctx.hideSessions?.length ? l.filter((s) => !ctx.hideSessions!.some((p) => s.name.startsWith(p))) : l);
  let dead = false;
  let pingAlive = true;
  let windowStart = ctx.now();
  let msgCount = 0;
  let limitErrSent = false;
  // history cooldown per (session, pane); stale entries are pruned on each request
  const lastHistoryBy = new Map<string, number>();
  // pane.conversation cooldown per (session, pane), same rules as history (a big text payload)
  const lastConversationBy = new Map<string, number>();
  // pane.lastmessage cooldown per (session, pane), its own 1 s window
  const lastMessageBy = new Map<string, number>();
  // pane.thread cooldown per (session, pane), its own 1 s window
  const threadBy = new Map<string, number>();
  // team.messages cooldown per session, its own 2 s window
  const feedBy = new Map<string, number>();
  // team.activity cooldown per session, its own 2 s window
  const activityBy = new Map<string, number>();
  // per-connection in-flight pane.read cap: each reply can be ~2 MB before capping
  let historyInFlight = 0;
  // per-sid term.input budget (only sids the stream manager has open; entries are
  // removed whenever the connection learns the stream ended)
  const openSids = new Set<number>();
  const inputBudget = new Map<number, { count: number; windowStart: number }>();
  const sidEnded = (sid: number) => {
    openSids.delete(sid);
    inputBudget.delete(sid);
  };
  let listUnsub: (() => void) | undefined;
  let settingsUnsub: (() => void) | undefined;
  let usageUnsub: (() => void) | undefined; // SPIKE usage meters
  let headUnsub: (() => void) | undefined; // activity feed spec: ONE head listener per connection
  let needsUnsub: (() => void) | undefined; // [lc130-n] ONE needs subscription per connection
  // [lc35 T18] per-connection containers.status budget (fixed 4/s window, like activity.list)
  let containersWindowStart = 0;
  let containersCount = 0;
  let containersLimitSent = false;
  // [lc49 T4] per-connection per-second ask windows: ONE factory, each caller owns its own
  // window (its own count and its own once-per-window limit error); nothing is shared
  const askWindow = (ref: string, perSec: number): (() => boolean) => {
    let windowStart = 0;
    let count = 0;
    let limitSent = false;
    return () => {
      const t = ctx.now();
      if (t - windowStart >= 1000) {
        windowStart = t;
        count = 0;
        limitSent = false;
      }
      if (++count > perSec) {
        if (!limitSent) {
          limitSent = true;
          send({ t: "error", code: "limit", ref });
        }
        return false;
      }
      return true;
    };
  };
  // the SHARED ask window for activity.list and activity.clear (fixed 4/s, like the message budget)
  const activityAskAllowed = askWindow("activity", ACTIVITY_LIST_PER_SEC);
  // [lc130-n] Home needs.sub has its OWN small window (an answer reads every visible session's records)
  const needsSubAllowed = askWindow("needs.sub", NEEDS_SUB_PER_SEC);
  // [lc49] diag.get has its OWN counter, never shared with the activity window
  const diagAskAllowed = askWindow("diag", 4);
  // [lc50] usage.today has its OWN counter, never shared with the diag or activity windows
  const usageAskAllowed = askWindow("usage.today", 4);
  // [lc54] timeline.get has its OWN counter, never shared with the usage.today window
  const timelineAskAllowed = askWindow("timeline.get", 4);
  // [lc55] budget.get has its OWN counter, never shared with the timeline window
  const budgetAskAllowed = askWindow("budget.get", 4);
  // [lc59] queue.get has its OWN counter, never shared with the budget window
  const queueAskAllowed = askWindow("queue.get", 4);
  // [lc94-p7w] members.get and template.* each own a 4/s ask window (B15 / r6 P2-5)
  const membersGetAllowed = askWindow("members.get", 4);
  const memberTextAllowed = askWindow("member.text", 4); // [lc94-p5b] B15 cooldown for role text reads
  const checkAllowed = askWindow("member.check", 4); // [lc94-p5c] B15 cooldown for the confirm facts read
  const templatesGetAllowed = askWindow("templates.get", 4);
  const templateTextAllowed = askWindow("template.text", 4);
  // [lc94-p5b A] save/delete share a per-login limiter (ctx.templatesLimiter), not a per-connection window
  const templateSaveAllowed = (): boolean => {
    if (ctx.templatesLimiter.take(ctx.browserFp)) return true;
    send({ t: "error", code: "limit", ref: "template.save" });
    return false;
  };
  const templateDeleteAllowed = (): boolean => {
    if (ctx.templatesLimiter.take(ctx.browserFp)) return true;
    send({ t: "error", code: "limit", ref: "template.delete" });
    return false;
  };
  // per-connection settings.set budget (fixed window, like the message budget)
  let setWindowStart = 0;
  let setCount = 0;
  let setLimitSent = false;
  // per-connection push.* budget (fixed window shared by sub/add/remove/test) + test cooldown
  let pushWindowStart = 0;
  let pushCount = 0;
  let pushLimitSent = false;
  let lastPushTestAt = -Infinity;
  // this connection's identity in the view registry (cleared in kill: logout, timeout, close)
  const viewId = {};
  // reply box: one prompt in flight per connection (the once-per-minute prompt_limited
  // state lives at module scope, keyed by the limiter: per server, not per connection)
  let promptInFlight = false;
  // tab rename: one rename in flight per connection
  let renameInFlight = false;
  const treeUnsubs = new Map<string, () => void>();
  const memberSubs = new Map<string, () => void>(); // [lc94-p5a] members.get subscriptions per session
  const workSubs = new Map<string, () => void>(); // [lc98-w4e] work.sub subscriptions per connection
  let agentsUnsub: (() => void) | undefined; // [w114e39fb-b8b] ONE agents.state subscription per connection
  const agentLimiter = ctx.agentsLimiter ?? createSettingsLimiter({ now: ctx.now, perSec: 4, perMin: 120 });
  let workReadWindowStart = 0;
  let workReadCount = 0;
  let templatesUnsub: (() => void) | undefined; // [lc94-p7w] ONE templates.get subscription per connection
  let templateTextInFlight = 0; // [lc94-p7w] B15 in-flight cap for template.text
  let memberTextInFlight = 0; // [lc94-p5b] B15 in-flight cap for member.text
  // ideas: the per-connection subscriptions and the sha256 of the last push per session
  const ideaSubs = new Map<string, () => void>();
  const ideaLast = new Map<string, string>();
  // (M2b) a small fixed window for ideas.sub: a sub runs a read + fold, unlike the cheap tree.sub
  let ideaSubWindowStart = 0;
  let ideaSubCount = 0;
  let ideaSubLimitSent = false;
  // (m5) the hub list ends a subscription whose session stopped: the 2 s poll ends with it
  let ideasListUnsub: (() => void) | undefined;
  const watchIdeasList = (): void => {
    if (ideasListUnsub !== undefined) return;
    ideasListUnsub = hub.onList(() => {
      for (const [session, unsub] of [...ideaSubs]) {
        const sum = hub.sessions().find((x: SessionSummary) => x.name === session);
        if (sum === undefined || !ideaSessionUsable(sum.state)) {
          unsub();
          ideaSubs.delete(session);
          ideaLast.delete(session);
        }
      }
    });
  };
  let pingTimer: NodeJS.Timeout;
  let validTimer: NodeJS.Timeout;

  const send = (m: ServerMsg) => {
    if (dead) return;
    ctx.send(m); // the one send path with the whole-connection buffer cap (http.ts)
  };

  const kill = (code: number, reason: string, hard = false) => {
    if (dead) return;
    dead = true;
    listUnsub?.();
    settingsUnsub?.();
    usageUnsub?.();
    headUnsub?.();
    needsUnsub?.();
    needsUnsub = undefined;
    ctx.views.clear(viewId);
    for (const u of treeUnsubs.values()) u();
    treeUnsubs.clear();
    for (const u of memberSubs.values()) u();
    memberSubs.clear();
    for (const u of workSubs.values()) u();
    workSubs.clear();
    agentsUnsub?.();
    agentsUnsub = undefined;
    templatesUnsub?.();
    templatesUnsub = undefined;
    for (const u of ideaSubs.values()) u();
    ideaSubs.clear();
    ideaLast.clear();
    ideasListUnsub?.();
    clearInterval(pingTimer);
    clearInterval(validTimer);
    connStreams.dispose(); // stream children never outlive their connection's session
    if (hard) ws.terminate();
    else if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
  };

  // push.* share ONE fixed window per connection (like settings.set): excess dropped, told once per second
  const pushBudget = (): boolean => {
    const t = ctx.now();
    if (t - pushWindowStart >= 1000) {
      pushWindowStart = t;
      pushCount = 0;
      pushLimitSent = false;
    }
    if (++pushCount > PUSH_MSG_PER_SEC) {
      if (!pushLimitSent) {
        pushLimitSent = true;
        send({ t: "error", code: "limit", ref: "push" });
      }
      return false;
    }
    return true;
  };

  // [lc98-w4e] work reads: 8 per second per connection, errors named by the read kind
  const workReadAllowed = (ref: string): boolean => {
    const t = ctx.now();
    if (t - workReadWindowStart >= 1000) { workReadWindowStart = t; workReadCount = 0; }
    if (++workReadCount > 8) { send({ t: "error", code: "limit", ref }); return false; }
    return true;
  };

  const handleWork = (m: WorkClientMsg) => {
    const works = ctx.works;
    if (isWorkWriteMsg(m)) {
      const op = m.op;
      if (works === undefined) return send({ t: "work.result", op, ok: false, code: "failed" });
      if (!ctx.workWritesLimiter.take(ctx.browserFp)) return send({ t: "work.result", op, ok: false, code: "rate" });
      void works.write(m as WorkWriteMsg, { login: ctx.browserFp }).then(
        (r) => send(r),
        () => send({ t: "work.result", op, ok: false, code: "failed" }),
      );
      return;
    }
    if (m.t === "work.sub") {
      if (works === undefined) return send({ t: "error", code: "failed", ref: "work.sub" });
      if (!works.known(m.session)) return send({ t: "error", code: "not_found", ref: "work.sub" });
      workSubs.get(m.session)?.();
      const unsub = works.subscribe(m.session, (head) => send(head));
      workSubs.set(m.session, unsub);
      return;
    }
    if (m.t === "work.unsub") {
      workSubs.get(m.session)?.();
      workSubs.delete(m.session);
      return;
    }
    if (works === undefined) return send({ t: "error", code: "failed", ref: m.t });
    if (!workReadAllowed(m.t)) return;
    const msg = m;
    void works.read(msg as Exclude<WorkClientMsg, WorkWriteMsg | { t: "work.sub" | "work.unsub" }>).then(
      (ans) => {
        if ("error" in ans) send({ t: "error", code: ans.error, ref: ans.ref });
        else send(ans);
      },
      () => send({ t: "error", code: "failed", ref: msg.t }),
    );
  };

  const sendAgentsSafe = (raw: unknown, fallback: { op?: string; id?: string }): void => {
    const p = parseAgentsServerMsg(JSON.stringify(raw));
    if (p !== undefined) { send(p as ServerMsg); return; }
    send({
      t: "agents.result", ok: false, code: "failed",
      ...(fallback.op !== undefined ? { op: fallback.op } : {}),
      ...(fallback.id !== undefined ? { id: fallback.id } : {}),
    });
  };
  const handleAgents = (m: Extract<ClientMsg, { t: `agents.${string}` }>): void => {
    const op = "op" in m && typeof m.op === "string" ? m.op : undefined;
    const id = m.t === "agents.request" ? m.id : "id" in m && typeof m.id === "string" ? m.id : undefined;
    if (ctx.agents === undefined) {
      send({ t: "agents.result", ok: false, code: "failed", ...(op !== undefined ? { op } : {}), ...(id !== undefined ? { id } : {}) });
      return;
    }
    if (!ctx.stillValid()) return; // live login as for setup.*
    if (!agentLimiter.take(ctx.browserFp)) {
      send({ t: "agents.result", ok: false, code: "limit", ...(op !== undefined ? { op } : {}), ...(id !== undefined ? { id } : {}) });
      return;
    }
    if (m.t === "agents.sub") {
      agentsUnsub?.();
      sendAgentsSafe(ctx.agents.state(), {});
      agentsUnsub = ctx.agents.subscribe((st) => sendAgentsSafe(st, {}));
      return;
    }
    let call: Promise<unknown>;
    try { call = Promise.resolve(ctx.agents.message(m, ctx.browserFp)); } catch { call = Promise.reject(new Error("agent failed")); }
    void call.then(
      (r) => {
        if (m.t === "agents.request" && r !== null && typeof r === "object" && (r as { t?: unknown }).t === "agents.result" && (r as { ok?: unknown }).ok === false) {
          const rr = r as { id?: string; op?: string; code?: unknown };
          sendAgentsSafe({ ...rr, id: rr.id ?? m.id }, { id: m.id, ...(op !== undefined ? { op } : {}) });
          return;
        }
        sendAgentsSafe(r, { ...(op !== undefined ? { op } : {}), ...(id !== undefined ? { id } : {}) });
      },
      () => sendAgentsSafe(undefined, { ...(op !== undefined ? { op } : {}), ...(id !== undefined ? { id } : {}) }),
    );
  };

  const handle = (m: ClientMsg) => {
    if (m.t.startsWith("work.") || isWorkWriteMsg(m as WorkClientMsg)) {
      handleWork(m as WorkClientMsg);
      return;
    }
    if (isAgentsClientType(m.t)) {
      handleAgents(m as Extract<ClientMsg, { t: `agents.${string}` }>);
      return;
    }
    if (isSetupClientType(m.t)) {
      if (ctx.setup === undefined) return send({ t: "setup.error", code: "failed", ref: m.t as SetupClientType });
      // handle() never rejects; it answers through the same send path
      void ctx.setup.handle(m as SetupClientMsg, { fp: ctx.browserFp, origin: ctx.origin, send });
      return;
    }
    if (isProvidersClientType(m.t)) {
      if (ctx.providers === undefined) return send({ t: "providers.error", code: "failed", ref: m.t as ProvidersClientType });
      const ref = m.t as ProvidersClientType;
      void ctx.providers.handle(m as ProvidersClientMsg, { fp: ctx.browserFp, send }).catch(() => send({ t: "providers.error", code: "failed", ref }));
      return;
    }
    switch (m.t) {
      case "list.sub":
        listUnsub?.();
        listUnsub = hub.onList((sessions) => send({ t: "list", sessions: shown(sessions) }));
        send({ t: "list", sessions: shown(hub.sessions()) });
        return;
      case "needs.sub": {
        // [lc130-n] Home's needs push: answered at once, ONE subscription per connection (a re-sub replaces it), no unsub
        if (ctx.works === undefined) return send({ t: "error", code: "failed", ref: "needs.sub" });
        if (!needsSubAllowed()) return;
        needsUnsub?.();
        needsUnsub = ctx.works.subscribeNeeds((m) => send(m));
        return;
      }
      case "tree.unsub":
      case "tree.sub": {
        if (m.t === "tree.sub" && treeUnsubs.size >= limits.maxTreeSubs) {
          return send({ t: "error", code: "limit", ref: `tree:${m.session}` }); // the client can attribute it
        }
        treeUnsubs.get(m.session)?.();
        treeUnsubs.delete(m.session);
        if (m.t === "tree.unsub") return;
        treeUnsubs.set(
          m.session,
          hub.onTree(m.session, (t) => {
            if ((t as { disconnected?: true }).disconnected === true) return; // the list carries the state
            send({ t: "tree", tree: t as SessionTree });
          }),
        );
        // never silence: the last tree, or an explicit empty one for stopped/disconnected sessions
        const tree = hub.tree(m.session) ?? { name: m.session, instance: "", workspaces: [], panes: {} };
        send({ t: "tree", tree });
        return;
      }
      case "term.open":
        // only a stream the manager actually registered counts as open: a refused
        // open (not_found, limit, incompatible, bad ids) must not occupy the set -
        // and a REFUSED RE-OPEN already killed the previous stream of this sid, so
        // its openSids/inputBudget entries are stale and must go
        if (connStreams.open(m.sid, m.session, m.pane, m.instance)) {
          if (openSids.size < MAX_INPUT_SIDS) openSids.add(m.sid); // bounded; the manager caps live streams at 4 anyway
        } else {
          sidEnded(m.sid);
        }
        return;
      case "term.control":
        if (m.fill !== undefined) connStreams.control(m.sid, false, m.fill);
        else connStreams.control(m.sid, false);
        return;
      case "term.takeover":
        connStreams.control(m.sid, true);
        return;
      case "term.input":
        connStreams.input(m.sid, m.lease, m.data);
        return;
      case "term.resize":
        connStreams.resize(m.sid, m.lease, m.cols, m.rows);
        return;
      case "term.release":
        connStreams.release(m.sid);
        return;
      case "term.close":
        sidEnded(m.sid); // a reopened sid starts with a fresh budget
        connStreams.close(m.sid);
        return;
      case "pane.history": {
        // scrollback via pane.read (source recent); the text is never audited.
        // Cooldown per (session, pane): another pane is never blocked by this one.
        const hkey = `${m.session}\u0000${m.pane}`;
        for (const [k, at] of [...lastHistoryBy]) if (ctx.now() - at >= HISTORY_COOLDOWN_MS) lastHistoryBy.delete(k);
        const last = lastHistoryBy.get(hkey);
        if (last !== undefined && ctx.now() - last < HISTORY_COOLDOWN_MS) {
          return send({ t: "error", code: "limit", ref: `history:${m.session}/${m.pane}` });
        }
        if (historyInFlight >= HISTORY_IN_FLIGHT_MAX) {
          return send({ t: "error", code: "limit", ref: `history:${m.session}/${m.pane}` });
        }
        lastHistoryBy.set(hkey, ctx.now());
        historyInFlight++;
        const done = () => {
          historyInFlight--;
        };
        const wantAnsi = m.ansi === true; // scroll spike: coloured history, SGR-only sanitized
        // no scrollback for colours: fall back to the plain text read (design section 1) and say so
        const fallback = wantAnsi && ctx.hub.hasScrollback(m.session, m.pane, m.instance) === false;
        const ansi = wantAnsi && !fallback;
        if (ansi) {
          const inFlight = ansiReads.get(ctx.hub) ?? 0;
          if (inFlight >= ANSI_HISTORY_MAX_CONCURRENT) {
            historyInFlight--; // this connection's slot is free again
            return send({ t: "error", code: "limit", ref: `history:${m.session}/${m.pane}` });
          }
          ansiReads.set(ctx.hub, inFlight + 1);
        }
        const releaseAnsi = (): void => { if (ansi) ansiReads.set(ctx.hub, Math.max(0, (ansiReads.get(ctx.hub) ?? 1) - 1)); };
        void ctx.hub.history(m.session, m.pane, m.instance, ansi ? { ansi: true } : undefined).then(
          (raw) => {
            done();
            releaseAnsi();
            const { text, truncated } = ansi ? capAnsiTail(sanitizeSgr(raw)) : capHistoryTail(stripHistory(raw));
            send({ t: "pane.history", session: m.session, pane: m.pane, text, truncated, ...(fallback ? { note: "text" as const } : {}) });
          },
          (err) => {
            done();
            releaseAnsi();
            send({ t: "error", code: classify(err), ref: `history:${m.session}/${m.pane}` });
          },
        );
        return;
      }
      case "pane.conversation": {
        // the Conversation view [lc44]: the reader enforces every file rule; this handler
        // only limits and relays. Never audited, never logged (text and path).
        const ckey = `${m.session}\u0000${m.pane}`;
        const cref = `conversation:${m.session}/${m.pane}`;
        for (const [k, at] of [...lastConversationBy]) if (ctx.now() - at >= HISTORY_COOLDOWN_MS) lastConversationBy.delete(k);
        const clast = lastConversationBy.get(ckey);
        if (clast !== undefined && ctx.now() - clast < HISTORY_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: cref });
        if (historyInFlight >= HISTORY_IN_FLIGHT_MAX) return send({ t: "error", code: "limit", ref: cref });
        const convInFlight = conversationReads.get(ctx.hub) ?? 0;
        if (convInFlight >= CONVERSATION_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: cref });
        if (ctx.conversation === undefined) return send({ t: "error", code: "no_conversation", ref: cref });
        const path = ctx.hub.agentSessionPath(m.session, m.pane, m.instance);
        if (path === undefined) return send({ t: "error", code: "no_conversation", ref: cref });
        lastConversationBy.set(ckey, ctx.now());
        historyInFlight++;
        conversationReads.set(ctx.hub, convInFlight + 1);
        const doneConv = (): void => {
          historyInFlight--;
          conversationReads.set(ctx.hub, Math.max(0, (conversationReads.get(ctx.hub) ?? 1) - 1));
        };
        void ctx.conversation.reader.read(path, ctx.conversation.root).then(
          (r) => {
            doneConv();
            if (!r.ok) return send({ t: "error", code: "no_conversation", ref: cref }); // never any detail
            if (m.version !== undefined && m.version === r.version) {
              send({ t: "pane.conversation", session: m.session, pane: m.pane, same: true, version: r.version });
            } else {
              send({ t: "pane.conversation", session: m.session, pane: m.pane, text: r.text, truncated: r.truncated, version: r.version });
            }
          },
          () => {
            doneConv();
            send({ t: "error", code: "failed", ref: cref }); // should not happen: the reader never rejects
          },
        );
        return;
      }
      case "pane.lastmessage": {
        // the Reply dialog's last message [lc61]: the reader enforces every file rule; this
        // handler only limits and relays. Never audited, never logged (text and path).
        const lkey = `${m.session}\u0000${m.pane}`;
        const lref = `lastmessage:${m.session}/${m.pane}`;
        for (const [k, at] of [...lastMessageBy]) if (ctx.now() - at >= LASTMESSAGE_COOLDOWN_MS) lastMessageBy.delete(k);
        const llast = lastMessageBy.get(lkey);
        if (llast !== undefined && ctx.now() - llast < LASTMESSAGE_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: lref });
        if (historyInFlight >= HISTORY_IN_FLIGHT_MAX) return send({ t: "error", code: "limit", ref: lref });
        const lmInFlight = lastMessageReads.get(ctx.hub) ?? 0;
        if (lmInFlight >= LASTMESSAGE_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: lref });
        if (ctx.conversation === undefined) return send({ t: "error", code: "no_conversation", ref: lref });
        const path = ctx.hub.agentSessionPath(m.session, m.pane, m.instance);
        if (path === undefined) return send({ t: "error", code: "no_conversation", ref: lref });
        lastMessageBy.set(lkey, ctx.now());
        historyInFlight++;
        lastMessageReads.set(ctx.hub, lmInFlight + 1);
        const doneLast = (): void => {
          historyInFlight--;
          lastMessageReads.set(ctx.hub, Math.max(0, (lastMessageReads.get(ctx.hub) ?? 1) - 1));
        };
        void ctx.conversation.reader.lastMessage(path, ctx.conversation.root).then(
          (r) => {
            doneLast();
            if (!r.ok) return send({ t: "error", code: "no_conversation", ref: lref }); // never any detail
            send({
              t: "pane.lastmessage",
              session: m.session,
              pane: m.pane,
              text: r.text,
              ...(r.at !== undefined ? { at: r.at } : {}),
              truncated: r.truncated,
            });
          },
          () => {
            doneLast();
            send({ t: "error", code: "failed", ref: lref }); // should not happen: the reader never rejects
          },
        );
        return;
      }
      case "pane.thread": {
        // team conversations [lc64] and former members [lc94-p5c]: the service owns parsing/caching;
        // this handler limits and relays only. No side effects beyond the counters.
        const isFormer = "former" in m;
        const fkey = isFormer ? `former:${m.former}` : m.pane;
        const tkey = `${m.session}\u0000${fkey}`;
        const tref = isFormer ? `thread:${m.session}/former/${m.former}` : `thread:${m.session}/${m.pane}`;
        const sendFrame = isFormer
          ? (body: Parameters<typeof formerThreadFrame>[2]) => formerThreadFrame(m.session, m.former, body)
          : (body: Parameters<typeof threadFrame>[2]) => threadFrame(m.session, m.pane, body);
        for (const [k, at] of [...threadBy]) if (ctx.now() - at >= THREAD_COOLDOWN_MS) threadBy.delete(k);
        const tlast = threadBy.get(tkey);
        if (tlast !== undefined && ctx.now() - tlast < THREAD_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: tref });
        if (ctx.conversation?.thread === undefined) return send({ t: "error", code: "no_conversation", ref: tref });
        const thread = ctx.conversation.thread;
        const handleThread = (path: string): void => {
          threadBy.set(tkey, ctx.now());
          const hit = thread.peek(path);
          if (hit !== undefined) {
            if (m.version !== undefined && m.version === hit.version) send(sendFrame({ same: true, version: hit.version }));
            else send(sendFrame({ entries: hit.entries, more: hit.more, version: hit.version, used: hit.used, home: hit.home, switches: hit.switches, switchesPartial: hit.switchesPartial }));
            return;
          }
          if (historyInFlight >= HISTORY_IN_FLIGHT_MAX) return send({ t: "error", code: "limit", ref: tref });
          const thInFlight = threadReads.get(ctx.hub) ?? 0;
          if (thInFlight >= THREAD_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: tref });
          historyInFlight++;
          threadReads.set(ctx.hub, thInFlight + 1);
          const doneThread = (): void => {
            historyInFlight--;
            threadReads.set(ctx.hub, Math.max(0, (threadReads.get(ctx.hub) ?? 1) - 1));
          };
          void thread.get(path).then(
            (r) => {
              doneThread();
              if (!r.ok) return send({ t: "error", code: "no_conversation", ref: tref }); // never any detail
              if (m.version !== undefined && m.version === r.version) send(sendFrame({ same: true, version: r.version }));
              else send(sendFrame({ entries: r.entries, more: r.more, version: r.version, used: r.used, home: r.home, switches: r.switches, switchesPartial: r.switchesPartial }));
            },
            () => {
              doneThread();
              send({ t: "error", code: "failed", ref: tref });
            },
          );
        };
        if (isFormer) {
          if (ctx.members?.formerPath === undefined) return send({ t: "error", code: "no_conversation", ref: tref });
          void ctx.members.formerPath(m.session, m.former).then(
            (fp) => { if (!fp.ok) return send({ t: "error", code: "no_conversation", ref: tref }); handleThread(fp.path); },
            () => send({ t: "error", code: "failed", ref: tref }),
          );
          return;
        }
        const path = ctx.hub.agentSessionPath(m.session, m.pane, m.instance);
        if (path === undefined) return send({ t: "error", code: "no_conversation", ref: tref });
        handleThread(path);
        return;
      }
      case "pane.thread.page": {
        // team conversations older messages [lc74]: the service reads/parses; this handler
        // limits and relays only. No side effects beyond the counters.
        const pkey = `${m.session}\u0000${m.pane}`;
        const pref = `thread-page:${m.session}/${m.pane}`;
        let pageBy = threadPageBy.get(ctx.hub);
        if (pageBy === undefined) { pageBy = new Map(); threadPageBy.set(ctx.hub, pageBy); }
        for (const [k, at] of [...pageBy]) if (ctx.now() - at >= THREAD_COOLDOWN_MS) pageBy.delete(k);
        const plast = pageBy.get(pkey);
        if (plast !== undefined && ctx.now() - plast < THREAD_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: pref });
        if (ctx.conversation?.thread === undefined) return send({ t: "error", code: "no_conversation", ref: pref });
        const path = ctx.hub.agentSessionPath(m.session, m.pane, m.instance);
        if (path === undefined) return send({ t: "error", code: "no_conversation", ref: pref });
        pageBy.set(pkey, ctx.now());
        const thread = ctx.conversation.thread;
        if (historyInFlight >= HISTORY_IN_FLIGHT_MAX) return send({ t: "error", code: "limit", ref: pref });
        const pInFlight = threadReads.get(ctx.hub) ?? 0;
        if (pInFlight >= THREAD_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: pref });
        const pageInFlight = pageReads.get(ctx.hub) ?? 0;
        if (pageInFlight >= PAGE_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: pref });
        historyInFlight++;
        threadReads.set(ctx.hub, pInFlight + 1);
        pageReads.set(ctx.hub, pageInFlight + 1);
        const donePage = (): void => {
          historyInFlight--;
          threadReads.set(ctx.hub, Math.max(0, (threadReads.get(ctx.hub) ?? 1) - 1));
          pageReads.set(ctx.hub, Math.max(0, (pageReads.get(ctx.hub) ?? 1) - 1));
        };
        void thread.page(path, m.before, m.skip).then(
          (r) => {
            donePage();
            if (!r.ok) return send({ t: "error", code: "no_conversation", ref: pref }); // never any detail
            send(threadPageFrame(m.session, m.pane, m.before, { entries: r.entries, more: r.more }));
          },
          () => {
            donePage();
            send({ t: "error", code: "failed", ref: pref });
          },
        );
        return;
      }
      case "team.messages": {
        // team conversations feed [lc64]: the service owns scanning/merging; this handler
        // limits and relays only. No side effects beyond the counters.
        const fkey = m.session;
        const fref = `feed:${m.session}`;
        for (const [k, at] of [...feedBy]) if (ctx.now() - at >= FEED_COOLDOWN_MS) feedBy.delete(k);
        const flast = feedBy.get(fkey);
        if (flast !== undefined && ctx.now() - flast < FEED_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: fref });
        if (ctx.conversation?.feed === undefined) return send({ t: "error", code: "no_conversation", ref: fref });
        feedBy.set(fkey, ctx.now());
        const feed = ctx.conversation.feed;
        const hit = feed.peek(m.session);
        if (hit !== undefined) {
          if (m.version !== undefined && m.version === hit.version) send(feedFrame(m.session, { same: true, version: hit.version }));
          else send(feedFrame(m.session, hit));
          return;
        }
        const releaseFeed = tryFeedSlot((ctx.conversation?.feed ?? ctx.hub) as object);
        if (releaseFeed === undefined) return send({ t: "error", code: "limit", ref: fref });
        const doneFeed = releaseFeed;
        void feed.get(m.session).then(
          (r) => {
            doneFeed();
            if (r === undefined) return send({ t: "error", code: "no_conversation", ref: fref }); // never any detail
            if (m.version !== undefined && m.version === r.version) send(feedFrame(m.session, { same: true, version: r.version }));
            else send(feedFrame(m.session, r));
          },
          () => {
            doneFeed();
            send({ t: "error", code: "failed", ref: fref });
          },
        );
        return;
      }
      case "team.activity": {
        // recent activity [lc65]: the service owns scanning/folding; this handler limits and relays only.
        const aref = `teamactivity:${m.session}`;
        for (const [k, at] of [...activityBy]) if (ctx.now() - at >= ACTIVITY_COOLDOWN_MS) activityBy.delete(k);
        const alast = activityBy.get(m.session);
        if (alast !== undefined && ctx.now() - alast < ACTIVITY_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: aref });
        if (ctx.conversation?.activity === undefined) return send({ t: "error", code: "no_conversation", ref: aref });
        activityBy.set(m.session, ctx.now());
        const activity = ctx.conversation.activity;
        const hit = activity.peek(m.session);
        if (hit !== undefined) {
          if (m.version !== undefined && m.version === hit.version) send(activityFrame(m.session, { same: true, version: hit.version }));
          else send(activityFrame(m.session, { items: hit.items, version: hit.version }));
          return;
        }
        const aInFlight = activityReads.get(ctx.hub) ?? 0;
        if (aInFlight >= ACTIVITY_MAX_CONCURRENT) return send({ t: "error", code: "limit", ref: aref });
        activityReads.set(ctx.hub, aInFlight + 1);
        const doneActivity = (): void => { activityReads.set(ctx.hub, Math.max(0, (activityReads.get(ctx.hub) ?? 1) - 1)); };
        void activity.get(m.session).then(
          (r) => {
            doneActivity();
            if (r === undefined) return send({ t: "error", code: "no_conversation", ref: aref });
            if (m.version !== undefined && m.version === r.version) send(activityFrame(m.session, { same: true, version: r.version }));
            else send(activityFrame(m.session, { items: r.items, version: r.version }));
          },
          () => { doneActivity(); send({ t: "error", code: "failed", ref: aref }); },
        );
        return;
      }
      case "settings.order": {
        // ONE settings limiter shared with settings.put (2/s, 30/min per login), NOT the 5/s settings.set window
        if (!ctx.settingsLimiter.take(ctx.browserFp)) return send({ t: "error", code: "limit", ref: "settings:order" });
        const r = ctx.settings.setOrder(m.order);
        if (r === "ok") audit.log("settings_change", { key: "sessionOrder", count: m.order.length }, ctx.browserFp); // never the names
        else if (r === "bad") send({ t: "error", code: "bad_request", ref: "settings:order" });
        else if (r === "failed") send({ t: "error", code: "failed", ref: "settings:order" });
        return; // "unchanged": no write, no push, no audit line
      }
      case "settings.put": {
        const ref = `settings:${m.key}`;
        if (!ctx.settingsLimiter.take(ctx.browserFp)) return send({ t: "error", code: "limit", ref }); // shared with settings.order
        const r = ctx.settings.put(m.key, m.value);
        if (r === "ok") audit.log("settings_change", { key: m.key, ...auditPut(m.key, ctx.settings.get()[m.key]) }, ctx.browserFp);
        else if (r === "bad") send({ t: "error", code: "bad_request", ref });
        else if (r === "failed") send({ t: "error", code: "failed", ref });
        return; // "unchanged": nothing
      }
      case "activity.sub":
        // like settings.sub: answered at once, ONE subscription, a re-sub replaces it, no unsub message
        headUnsub?.();
        headUnsub = ctx.activity.onEvent((n) => send({ t: "activity.head", newest: n }));
        send({ t: "activity.head", newest: ctx.activity.snapshot().newest });
        return;
      case "activity.list": {
        // read-only, from memory; a fixed 4/s window per connection (a list is a ~100 KB worst-case snapshot)
        if (!activityAskAllowed()) return;
        const snap = ctx.activity.snapshot();
        send({ t: "activity", events: [...snap.events], newest: snap.newest });
        return;
      }
      case "activity.clear": {
        // [lc48] the feed's ONE write: the same 4/s window; the empty log reaches every
        // subscribed connection as head 0 through the store's own broadcast
        if (!activityAskAllowed()) return;
        const r = ctx.activity.clear();
        if (r === "ok") audit.log("activity_cleared", {}, ctx.browserFp); // a fixed word: never any entry text; "empty" = nothing was deleted, nothing is logged
        else if (r === "failed") send({ t: "error", code: "failed", ref: "activity.clear" });
        return;
      }
      case "usage.today": {
        // [lc50] the Quota tab's "today by session": its OWN 4/s window; absent dep = silent
        // (the surface is off); a rejected dep answers nothing and the connection stays usable
        if (ctx.usageToday === undefined) return;
        if (!usageAskAllowed()) return;
        void ctx.usageToday().then((day) => send({ t: "usage.day", day }), () => undefined); // send is the ONE safe path (cap + closed-socket no-op)
        return;
      }
      case "timeline.get": {
        // [lc54] the Timeline page's ask: its OWN 4/s window; absent dep = silent
        // (the surface is off); a rejected dep answers nothing and the connection stays usable
        if (ctx.timeline === undefined) return;
        if (!timelineAskAllowed()) return;
        void ctx.timeline(m.range).then((a) => send({ t: "timeline", ...a }), () => undefined); // send is the ONE safe path (cap + closed-socket no-op)
        return;
      }
      case "budget.get": {
        // [lc55] the Quota tab's ask: its OWN 4/s window; absent dep = silent
        // (the surface is off); a rejected dep answers nothing and the connection stays usable
        if (ctx.budget === undefined) return;
        if (!budgetAskAllowed()) return;
        void ctx.budget().then((a) => send({ t: "budget", ...a }), () => undefined); // send is the ONE safe path (cap + closed-socket no-op)
        return;
      }
      case "queue.get": {
        // [lc59] the queue page's ask: its OWN 4/s window; absent dep = silent (the surface is off);
        // the dep is sync: a throw answers nothing and the connection stays usable
        if (ctx.queue === undefined) return;
        if (!queueAskAllowed()) return;
        let a: QueueAnswer;
        try { a = ctx.queue(m.session); } catch { return; }
        send({ t: "queue", session: m.session, ...a }); // send is the ONE safe path (cap + closed-socket no-op)
        return;
      }
      case "diag.get": {
        // [lc49] the Diagnostics tab's snapshot ask: its OWN 4/s window; absent dep = silent
        // (the surface is off, no error - the client cannot ask for a feature that never existed)
        if (ctx.diag === undefined) return;
        if (!diagAskAllowed()) return;
        const d = ctx.diag(); // collectDiag never throws (T3), but the send path is the ONE safe path anyway
        send({ t: "diag", diag: d });
        return;
      }
      case "members.get": {
        // [lc94-p5a] subscribe to this session's members.state push; the initial state comes from the service
        if (!membersGetAllowed()) return;
        memberSubs.get(m.session)?.();
        memberSubs.delete(m.session);
        if (ctx.members === undefined) {
          send({ t: "members.state", session: m.session, rev: 0, manageable: "off", members: [], former: [], history: [], order: [], sort: "manual" });
          return;
        }
        if (memberSubs.size >= limits.maxTreeSubs) return send({ t: "error", code: "limit", ref: `members:${m.session}` });
        try {
          memberSubs.set(m.session, ctx.members.subscribe(m.session, (s) => send(s)));
        } catch {
          send({ t: "members.state", session: m.session, rev: 0, manageable: "failed", members: [], former: [], history: [], order: [], sort: "manual" });
        }
        return;
      }
      case "member.add": {
        // [lc94-p5a] progress + one result to this connection; the state push goes to every subscribers' connection
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.add({
          session: m.session, instance: m.instance, op: m.op, form: m.form, fp: ctx.browserFp,
          onProgress: (p) => send({ t: "member.progress", ...p }),
        }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.edit": { // [lc94-p5b]
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.edit({
          session: m.session, instance: m.instance, op: m.op, key: m.key, rev: m.rev, patch: m.patch, fp: ctx.browserFp,
        }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.text": { // [lc94-p5b]
        if (!memberTextAllowed()) return;
        if (ctx.members === undefined) return send({ t: "member.text", session: m.session, key: m.key, ok: false, code: "off" });
        if (memberTextInFlight >= 4) return send({ t: "error", code: "limit", ref: "member.text" });
        let pending: Promise<import("./memberops.ts").MemberTextResult>;
        try { pending = ctx.members.text(m.session, m.key); } catch {
          return send({ t: "member.text", session: m.session, key: m.key, ok: false, code: "failed" });
        }
        memberTextInFlight++;
        void pending.then(
          (r) => {
            memberTextInFlight--;
            if (r.ok) send({ t: "member.text", session: m.session, key: m.key, ok: true, text: r.text });
            else send({ t: "member.text", session: m.session, key: m.key, ok: false, code: r.code });
          },
          () => {
            memberTextInFlight--;
            send({ t: "member.text", session: m.session, key: m.key, ok: false, code: "failed" });
          },
        );
        return;
      }
      case "member.check": { // [lc94-p5c]
        if (!checkAllowed()) return;
        if (ctx.members === undefined) return send({ t: "member.facts", session: m.session, key: m.key, ok: false, code: "off" });
        void ctx.members.check({ session: m.session, instance: m.instance, key: m.key }).then(
          (r) => send(r),
          () => send({ t: "member.facts", session: m.session, key: m.key, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.remove": { // [lc94-p5c]
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.remove({ session: m.session, instance: m.instance, op: m.op, key: m.key, facts: m.facts, mode: m.mode, ...(m.moveTo !== undefined ? { moveTo: m.moveTo } : {}), fp: ctx.browserFp }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.keep": { // [lc94-p5c]
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.keep({ session: m.session, op: m.op, key: m.key }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.activate": { // [lc94-p5b]
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.activate({ session: m.session, instance: m.instance, op: m.op }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "member.restart": { // [lc94-p5b]
        if (ctx.members === undefined) return send({ t: "member.result", op: m.op, ok: false, code: "off" });
        void ctx.members.restart({ session: m.session, instance: m.instance, op: m.op, key: m.key }).then(
          (r) => send({ t: "member.result", ...r }),
          () => send({ t: "member.result", op: m.op, ok: false, code: "failed" }),
        );
        return;
      }
      case "team.order": { // [lc94-p5b]
        if (!ctx.settingsLimiter.take(ctx.browserFp)) return send({ t: "error", code: "limit", ref: "team.order" }); // [r9 P2-3]
        if (ctx.members === undefined) return send({ t: "error", code: "failed", ref: "team.order" });
        void ctx.members.order({ session: m.session, rev: m.rev, sort: m.sort, order: m.order }).then(
          (r) => { if (!r.ok) send({ t: "error", code: r.code === "bad_request" ? "bad_request" : "failed", ref: "team.order" }); },
          () => send({ t: "error", code: "failed", ref: "team.order" }),
        );
        return;
      }
      case "templates.get": { // [lc94-p7w]
        // subscribe once per connection; the initial templates.state comes from the service
        if (!templatesGetAllowed()) return;
        templatesUnsub?.();
        templatesUnsub = undefined;
        if (ctx.templates === undefined) {
          send({ t: "templates.state", builtins: [], personal: [], builtinsWhy: "off" });
          return;
        }
        try {
          templatesUnsub = ctx.templates.subscribe((s) => send(s));
        } catch {
          send({ t: "templates.state", builtins: [], personal: [], builtinsWhy: "off" });
        }
        return;
      }
      case "template.text": { // [lc94-p7w]
        if (!templateTextAllowed()) return;
        if (ctx.templates === undefined) return send({ t: "template.text", id: m.id, ok: false, code: "off" });
        if (templateTextInFlight >= 4) return send({ t: "error", code: "limit", ref: "template.text" });
        let pending: Promise<TemplateTextResult>;
        try { pending = ctx.templates.text(m.id); } catch {
          return send({ t: "template.text", id: m.id, ok: false, code: "failed" });
        }
        templateTextInFlight++;
        void pending.then(
          (r) => {
            templateTextInFlight--;
            if (r.ok) send({ t: "template.text", id: m.id, ok: true, text: r.text });
            else send({ t: "template.text", id: m.id, ok: false, code: r.code });
          },
          () => {
            templateTextInFlight--;
            send({ t: "template.text", id: m.id, ok: false, code: "failed" });
          },
        );
        return;
      }
      case "template.save": { // [lc94-p7w]
        if (!templateSaveAllowed()) return;
        if (ctx.templates === undefined) return send({ t: "template.result", op: m.op, ok: false, code: "off" });
        let r: TemplateResultBody;
        try {
          r = ctx.templates.save({ op: m.op, ...(m.id !== undefined && m.rev !== undefined ? { id: m.id, rev: m.rev } : {}), template: m.template });
        } catch {
          r = { op: m.op, ok: false, code: "failed" };
        }
        send({ t: "template.result", ...r });
        return;
      }
      case "template.delete": { // [lc94-p7w]
        if (!templateDeleteAllowed()) return;
        if (ctx.templates === undefined) return send({ t: "template.result", id: m.id, ok: false, code: "off" });
        let r: TemplateResultBody;
        try { r = ctx.templates.delete({ id: m.id, rev: m.rev }); } catch { r = { id: m.id, ok: false, code: "failed" }; }
        send({ t: "template.result", ...r });
        return;
      }
      case "team.catalog": {
        // the catalogue ask: any failure answers roles null (the client shows nothing hostile).
        // [lc51] the answer also carries the built-in allowlist and the lead default - lead only when known.
        const leadP = async (): Promise<string | undefined> => ctx.team.leadModel?.();
        void Promise.all([ctx.team.catalog(), leadP().catch(() => undefined)]).then(
          ([roles, lead]) => send({ t: "team.catalog", roles: roles === null ? null : roles.map(({ key, model, lane, available, access }) => ({ key, model, lane, available, ...(access !== undefined ? { access } : {}) })),
            ...(roles !== null && lead !== undefined ? { lead } : {}) }),
          () => send({ t: "team.catalog", roles: null }),
        );
        return;
      }
      case "models.list": {
        if (ctx.models === undefined) return; // surface off: silent, like the other optional deps
        const t = ctx.now();
        let per = modelsAskAt.get(ctx.models);
        if (per === undefined) { per = new Map(); modelsAskAt.set(ctx.models, per); }
        if (per.size > 256) { for (const [k, at] of per) if (t - at >= 1000) per.delete(k); }
        const last = per.get(ctx.browserFp);
        if (last !== undefined && t - last < 1000) return send({ t: "error", code: "limit", ref: "models" });
        per.set(ctx.browserFp, t);
        const refresh = m.refresh === true;
        void ctx.models.get(refresh).then(
          (r) => r.state === "ok"
            ? send({ t: "models.list", state: "ok", at: r.at, ...(r.stale ? { stale: true as const } : {}), ...(r.problem !== undefined ? { problem: r.problem } : {}), ...r.list })
            : send({ t: "models.list", state: "failed", at: r.at, providers: [], models: [] }),
          () => send({ t: "models.list", state: "failed", at: ctx.now(), providers: [], models: [] }),
        );
        return;
      }
      case "model.get": {
        // [lc90-t5b] read the running agent's registry and model; pending is visible to any login (t5f)
        // [lc90-t5f] get is never audited, neither successes, failures nor limits
        const svc = ctx.modelLink;
        const t = ctx.now();
        if (svc === undefined) return send({ t: "model.failed", session: m.session, pane: m.pane, op: "get", code: "not_loaded" });
        const b = modelBudgetsFor(svc, ctx.now);
        if (!takeLoginPerSec(b.getLast, ctx.browserFp, t) || (b.getInflight.get(ctx.browserFp) ?? 0) >= MODEL_GET_INFLIGHT) {
          return send({ t: "model.failed", session: m.session, pane: m.pane, op: "get", code: "limit" });
        }
        b.getInflight.set(ctx.browserFp, (b.getInflight.get(ctx.browserFp) ?? 0) + 1);
        const done = (): void => { b.getInflight.set(ctx.browserFp, Math.max(0, (b.getInflight.get(ctx.browserFp) ?? 1) - 1)); };
        void svc.get(ctx.browserFp, { session: m.session, pane: m.pane, instance: m.instance, gen: m.gen }).then(
          (r) => {
            done();
            if (!r.ok) return send({ t: "model.failed", session: m.session, pane: m.pane, op: "get", code: r.code });
            send({
              t: "model.state", session: m.session, pane: m.pane, current: r.state.current, thinking: r.state.thinking,
              busy: r.state.busy, tokens: r.state.tokens, ...(r.pending !== undefined ? { pending: r.pending } : {}),
              providers: r.state.list.providers, models: r.state.list.models, ...(r.state.list.dropped !== undefined ? { dropped: r.state.list.dropped } : {}),
            });
          },
          () => {
            done();
            send({ t: "model.failed", session: m.session, pane: m.pane, op: "get", code: "failed" });
          },
        );
        return;
      }
      case "model.set": {
        // [lc90-t5b] request a switch; the final answer (applied/failed) goes to this browser, pending too
        const svc = ctx.modelLink;
        const t = ctx.now();
        const to = modelToField(m.to);
        const failed = (code: import("../shared/protocol.ts").ModelSwitchCode, current?: LinkRef | null): void => {
          audit.log("model_switch", { session: m.session, pane: m.pane, to, when: m.when, result: code }, ctx.browserFp);
          send({ t: "model.failed", session: m.session, pane: m.pane, op: "set", id: m.id, code, ...(current !== undefined ? { current } : {}) });
        };
        if (svc === undefined) return failed("not_loaded");
        const b = modelBudgetsFor(svc, ctx.now);
        const perSecOk = takeLoginPerSec(b.setLast, ctx.browserFp, t);
        const perMinOk = perSecOk && takeLoginPerMin(b.setMinute, ctx.browserFp, t, MODEL_SWITCH_PER_MIN);
        if (!perSecOk || !perMinOk || !b.globalSet.take()) {
          if (t - b.lastLimitAuditAt >= MODEL_LIMIT_AUDIT_PER_MIN_MS) {
            b.lastLimitAuditAt = t;
            audit.log("model_switch", { session: m.session, pane: m.pane, to, when: m.when, result: "limit" }, ctx.browserFp);
          }
          return send({ t: "model.failed", session: m.session, pane: m.pane, op: "set", id: m.id, code: "limit" });
        }
        void svc.set(
          { session: m.session, pane: m.pane, instance: m.instance, gen: m.gen, id: m.id, from: m.from, to: m.to, when: m.when },
          {
            fp: ctx.browserFp,
            onEvent: (ev) => {
              if (ev.kind === "pending") {
                audit.log("model_switch", { session: m.session, pane: m.pane, to, when: m.when, result: "pending" }, ctx.browserFp);
                send({ t: "model.pending", session: m.session, pane: m.pane, id: ev.id, to: ev.to, when: "settled", at: ev.at });
              } else if (ev.kind === "applied") {
                audit.log("model_switch", { session: m.session, pane: m.pane, to, when: m.when, result: "ok" }, ctx.browserFp);
                send({ t: "model.applied", session: m.session, pane: m.pane, id: ev.id, current: ev.current, thinking: ev.thinking });
              } else {
                failed(ev.code, ev.current);
              }
            },
          },
        ).catch(() => failed("failed"));
        return;
      }
      case "model.cancel": {
        // [lc90-t5b] cancel one pending settled switch; success answers model.cancelled, failures model.failed op cancel
        const svc = ctx.modelLink;
        const t = ctx.now();
        const failed = (code: import("../shared/protocol.ts").ModelSwitchCode): void => {
          audit.log("model_switch", { session: m.session, pane: m.pane, to: "other", when: "settled", result: code }, ctx.browserFp);
          send({ t: "model.failed", session: m.session, pane: m.pane, op: "cancel", id: m.id, code });
        };
        if (svc === undefined) return failed("not_loaded");
        const b = modelBudgetsFor(svc, ctx.now);
        const perSecOk = takeLoginPerSec(b.cancelLast, ctx.browserFp, t);
        const perMinOk = perSecOk && takeLoginPerMin(b.cancelMinute, ctx.browserFp, t, MODEL_SWITCH_PER_MIN);
        if (!perSecOk || !perMinOk) {
          if (t - b.lastLimitAuditAt >= MODEL_LIMIT_AUDIT_PER_MIN_MS) {
            b.lastLimitAuditAt = t;
            audit.log("model_switch", { session: m.session, pane: m.pane, to: "other", when: "settled", result: "limit" }, ctx.browserFp);
          }
          return send({ t: "model.failed", session: m.session, pane: m.pane, op: "cancel", id: m.id, code: "limit" });
        }
        void svc.cancel({ session: m.session, pane: m.pane, instance: m.instance, gen: m.gen, id: m.id }, ctx.browserFp).then(
          (code) => {
            if (code === "cancelled") {
              audit.log("model_switch", { session: m.session, pane: m.pane, to: "other", when: "settled", result: "cancelled" }, ctx.browserFp);
              send({ t: "model.cancelled", session: m.session, pane: m.pane, id: m.id });
            } else failed(code);
          },
          () => failed("failed"),
        );
        return;
      }
      case "containers.status": {
        // [lc35 T18] the status ask: a fixed 4/s window per connection (error limit ref
        // 'containers', the failInFlight contract: a bare limit would end an in-flight
        // session.new/start in the web store); absent = why 'off', never a bare error
        const t = ctx.now();
        if (t - containersWindowStart < 1000 && ++containersCount > 4) {
          if (!containersLimitSent) {
            containersLimitSent = true;
            send({ t: "error", code: "limit", ref: "containers" });
          }
          return;
        }
        if (t - containersWindowStart >= 1000) {
          containersWindowStart = t;
          containersCount = 1;
          containersLimitSent = false;
        }
        if (ctx.containers === undefined) {
          send({ t: "containers", status: { enabled: false, ok: false, why: "off", containerSessions: [] } });
          return;
        }
        void ctx.containers.status().then(
          (status) => send({ t: "containers", status }),
          () => send({ t: "containers", status: { enabled: false, ok: false, why: "off", containerSessions: [] } }),
        );
        return;
      }
      case "settings.sub":
        settingsUnsub?.(); // like list.sub: subscribing twice keeps ONE subscription
        settingsUnsub = ctx.settings.onChange((s) => send({ t: "settings", settings: s }));
        send({ t: "settings", settings: ctx.settings.get() });
        return;
      case "usage.sub": // SPIKE usage meters: answered at once, ONE subscription, dropped on close
        if (usageUnsub === undefined) ctx.usage.poke(); // the first subscription wants fresh data
        usageUnsub?.();
        usageUnsub = ctx.usage.onChange((u) => send({ t: "usage", usage: u, serverNow: ctx.now() })); // [lc39] the clock is read at SEND time, never part of the change test
        send({ t: "usage", usage: ctx.usage.get(), serverNow: ctx.now() });
        return;
      case "settings.set": {
        const t = ctx.now();
        if (t - setWindowStart >= 1000) {
          setWindowStart = t;
          setCount = 0;
          setLimitSent = false;
        }
        if (++setCount > SETTING_SET_PER_SEC) {
          // dropped: NOT applied, NOT audited - and told at most once per second
          if (!setLimitSent) {
            setLimitSent = true;
            send({ t: "error", code: "limit", ref: "settings" });
          }
          return;
        }
        const r = ctx.settings.set(m.key, m.value);
        if (r === "ok") audit.log("settings_change", { key: m.key, value: m.value }, ctx.browserFp); // value is enum-validated by the store
        else if (r === "bad") send({ t: "error", code: "bad_request", ref: "settings" }); // the value is never echoed
        else if (r === "failed") send({ t: "error", code: "failed", ref: "settings" });
        return; // "unchanged": a no-op - no push, no error, no audit line
      }
      case "push.sub":
        if (!pushBudget()) return;
        if (m.endpoint !== undefined) ctx.push.claim(m.endpoint, ctx.loginKey); // [af2-edge A6-3] binds the subscription to this login; no-op if unknown or already bound to it
        send({ t: "push.state", ...ctx.push.state(m.endpoint) });
        return;
      case "push.add": {
        if (!pushBudget()) return;
        const r = ctx.push.add(m, ctx.loginKey);
        if (r === "ok") {
          audit.log("push_add", {}, ctx.browserFp); // never the endpoint or the keys
          send({ t: "push.state", ...ctx.push.state(m.endpoint) });
        } else if (r === "unavailable") {
          send({ t: "push.state", available: false, subscribed: false });
        } else if (r === "limit") {
          send({ t: "error", code: "limit", ref: "push" });
        } else if (r === "bad") {
          send({ t: "error", code: "bad_request", ref: "push" });
        } else {
          send({ t: "error", code: "failed", ref: "push" });
        }
        return;
      }
      case "push.remove": {
        if (!pushBudget()) return;
        const removed = ctx.push.remove(m.endpoint);
        if (removed) audit.log("push_remove", {}, ctx.browserFp); // only when something actually went
        send({ t: "push.state", ...ctx.push.state(m.endpoint) });
        return;
      }
      case "push.test": {
        if (!pushBudget()) return;
        const t = ctx.now();
        if (t - lastPushTestAt < PUSH_TEST_COOLDOWN_MS) return send({ t: "error", code: "limit", ref: "push" });
        lastPushTestAt = t;
        void ctx.push.test(m.endpoint).then((r) => {
          if (r === "unknown") send({ t: "error", code: "not_found", ref: "push" });
          else if (r === "limit") send({ t: "error", code: "limit", ref: "push" });
          else if (r === "failed") send({ t: "error", code: "failed", ref: "push" });
          // "ok": silent
        });
        return;
      }
      case "view": {
        // exempt from every budget: a dropped focus change would leave a stale suppression
        const v = m.session !== undefined && m.tab !== undefined ? { session: m.session, tab: m.tab } : undefined;
        ctx.views.set(viewId, v);
        return;
      }
      case "pane.prompt": {
        // reply-box gates, the design's order; the text never reaches an error, an audit line or a log
        const ref = promptRef(m.session, m.pane);
        const norm = normalizePrompt(m.text);
        if (!norm.ok) return send({ t: "error", code: "bad_request", ref }); // (2) no budget, no audit
        if (promptInFlight) return send({ t: "error", code: "limit", ref }); // (3) one in flight per connection
        if (!ctx.prompts.takeLogin(ctx.browserFp)) { // (4) shared by every connection of this login
          const t = ctx.now();
          const last = promptLimitedAt.get(ctx.prompts) ?? -Infinity;
          if (t - last >= 60_000) {
            promptLimitedAt.set(ctx.prompts, t);
            audit.log("prompt_limited", { session: m.session }, ctx.browserFp); // at most one line per minute, whole server
          }
          return send({ t: "error", code: "limit", ref });
        }
        if (ctx.members?.paused?.(m.session, m.pane) === true) { // [lc94-p5c] replies paused while the pane is being removed
          audit.log("prompt_sent", { session: m.session, pane: m.pane, chars: norm.text.length, result: "busy" }, ctx.browserFp);
          return send({ t: "error", code: "busy", ref });
        }
        const gate = ctx.hub.promptGate(m.session, m.pane, m.instance, m.gen); // (5)
        if (!gate.ok) {
          audit.log("prompt_sent", { session: m.session, pane: m.pane, chars: norm.text.length, result: gate.code }, ctx.browserFp);
          return send({ t: "error", code: gate.code, ref });
        }
        if (!ctx.prompts.takeGlobal()) { // (6) taken last: a gate refusal never consumed it
          audit.log("prompt_sent", { session: m.session, pane: m.pane, chars: norm.text.length, result: "limit" }, ctx.browserFp);
          return send({ t: "error", code: "limit", ref });
        }
        try { ctx.inputLog?.touch(m.session, m.pane); } catch { /* never breaks a prompt */ } // [lc58 N1] accepted prompt = owner typed
        promptInFlight = true; // (7)
        const text = norm.text;
        void ctx.hub.prompt(m.session, m.pane, m.instance, m.gen, text, { paused: () => ctx.members?.paused?.(m.session, m.pane) === true }).then(
          () => {
            promptInFlight = false;
            audit.log("prompt_sent", { session: m.session, pane: m.pane, chars: text.length, result: "ok" }, ctx.browserFp);
            // [lc98-w4e/lc113-a1] an answer to an open ask becomes a decision event after the send succeeded; never the text in an audit line.
            // Parse the owner's raw draft: normalizePrompt collapses line breaks in raw mode, and each answer line must stay line-anchored.
            if (ctx.works !== undefined) {
              const answers = answersIn(m.text);
              const answered = new Set(answers.map((a) => a.id));
              if (m.ask !== undefined && !answered.has(m.ask)) answers.push({ id: m.ask, text });
              for (const a of answers) {
                try { ctx.works.recordDecision(m.session, a.id, a.text, { login: ctx.browserFp, pane: m.pane }); } catch { /* the answer was sent; the record is best effort */ }
              }
            }
            send({ t: "prompt.result", session: m.session, pane: m.pane });
          },
          (err: unknown) => {
            promptInFlight = false;
            const code = classify(err);
            audit.log("prompt_sent", { session: m.session, pane: m.pane, chars: text.length, result: code }, ctx.browserFp);
            send({ t: "error", code, ref }); // send is dead-safe: the socket may already be closed
          },
        );
        return;
      }
      case "tab.rename": {
        // tab rename gates, the design's order; the label never reaches an error, an audit line or a log
        const ref = tabRef(m.session, m.tab);
        const norm = normalizeTabLabel(m.label);
        if (!norm.ok) return send({ t: "error", code: "bad_request", ref }); // (2) no budget, no audit
        if (renameInFlight) return send({ t: "error", code: "limit", ref }); // (3) one in flight per connection
        if (!ctx.tabRenames.takeLogin(ctx.browserFp)) return send({ t: "error", code: "limit", ref }); // (4) no audit
        const gate = ctx.hub.tabGate(m.session, m.tab, m.instance, norm.label, m.from); // (5)
        if (!gate.ok) {
          audit.log("tab_rename", { session: m.session, tab: m.tab, chars: labelChars(m.label), result: gate.code }, ctx.browserFp);
          return send({ t: "error", code: gate.code, ref });
        }
        if (gate.unchanged) {
          // the label is already its own: answered, audited, no herdr call, no global budget
          audit.log("tab_rename", { session: m.session, tab: m.tab, chars: labelChars(m.label), result: "unchanged" }, ctx.browserFp);
          return send({ t: "tab.rename.result", session: m.session, tab: m.tab });
        }
        if (!ctx.tabRenames.takeGlobal()) return send({ t: "error", code: "limit", ref }); // (6) taken last, no audit
        renameInFlight = true; // (7)
        const label = norm.label;
        void ctx.hub.renameTab(m.session, m.tab, m.instance, label, m.from).then(
          () => {
            renameInFlight = false;
            audit.log("tab_rename", { session: m.session, tab: m.tab, chars: labelChars(m.label), result: "ok" }, ctx.browserFp);
            send({ t: "tab.rename.result", session: m.session, tab: m.tab }); // send is dead-safe: the socket may be gone
          },
          (err: unknown) => {
            renameInFlight = false;
            const code = classify(err);
            audit.log("tab_rename", { session: m.session, tab: m.tab, chars: labelChars(m.label), result: code }, ctx.browserFp);
            send({ t: "error", code, ref });
          },
        );
        return;
      }
      case "ideas.sub": {
        const ref = `ideas:${m.session}`;
        const t = ctx.now();
        if (t - ideaSubWindowStart >= 1000) {
          ideaSubWindowStart = t;
          ideaSubCount = 0;
          ideaSubLimitSent = false;
        }
        if (++ideaSubCount > IDEA_SUB_PER_SEC) {
          // a sub folds a list: 200 subs/s must not freeze the event loop (M2b)
          if (!ideaSubLimitSent) {
            ideaSubLimitSent = true;
            send({ t: "error", code: "limit", ref });
          }
          return;
        }
        const sum = hub.sessions().find((x: SessionSummary) => x.name === m.session);
        if (sum === undefined || !ideaSessionUsable(sum.state)) return send({ t: "error", code: "not_found", ref });
        const replacing = ideaSubs.has(m.session);
        ideaSubs.get(m.session)?.(); // re-subscribing replaces: ONE subscription per session
        if (!replacing && ideaSubs.size >= IDEA_MAX_SUBS) return send({ t: "error", code: "limit", ref });
        ideaLast.delete(m.session); // the first answer after a (re)sub is always sent
        watchIdeasList(); // (m5) a stopped session releases its watcher on the next list change
        ideaSubs.set(m.session, ctx.ideas.watch(m.session, (r) => {
          if (r === undefined) return send({ t: "error", code: "failed", ref }); // unreadable: told, never silent
          const view = viewOf(r.items);
          const push: ServerMsg = { t: "ideas", session: m.session, items: view.items, doneTotal: view.doneTotal, skipped: r.skipped, state: r.state };
          const hash = createHash("sha256").update(JSON.stringify(push)).digest("hex"); // fixed size, no list in memory
          if (ideaLast.get(m.session) === hash) return; // dedupe: one push per change
          ideaLast.set(m.session, hash);
          send(push);
        }));
        return;
      }
      case "ideas.unsub": {
        ideaSubs.get(m.session)?.();
        ideaSubs.delete(m.session);
        ideaLast.delete(m.session);
        return; // silent: the pushes stop
      }
      case "ideas.add":
      case "ideas.set":
      case "ideas.drop": {
        const ref = `ideas:${m.session}`;
        if (!ctx.ideasLimiter.take(ctx.browserFp)) return send({ t: "error", code: "limit", ref }); // (1) the budget first
        const sum = hub.sessions().find((x: SessionSummary) => x.name === m.session);
        if (sum === undefined || !ideaSessionUsable(sum.state)) return send({ t: "error", code: "not_found", ref }); // (2)
        let input: IdeaInput; // (3) normalise: the raw text is never written, never echoed
        let event: "idea_add" | "idea_set" | "idea_drop";
        let fields: Record<string, string | number>;
        if (m.t === "ideas.add") {
          const text = normalizeIdeaText(m.text, IDEA_TEXT_MAX);
          if (text === undefined) return send({ t: "error", code: "bad_request", ref });
          const title = m.title !== undefined ? normalizeIdeaText(m.title, IDEA_TITLE_MAX) : undefined;
          if (m.title !== undefined && title === undefined) return send({ t: "error", code: "bad_request", ref });
          if (m.priority !== undefined && !(IDEA_PRIORITIES as readonly string[]).includes(m.priority)) return send({ t: "error", code: "bad_request", ref });
          if (m.task !== undefined && !IDEA_TASK_RE.test(m.task)) return send({ t: "error", code: "bad_request", ref });
          input = {
            op: "add", kind: m.kind, text,
            ...(title !== undefined ? { title } : {}),
            ...(m.priority !== undefined ? { priority: m.priority } : {}),
            ...(m.task !== undefined ? { task: m.task } : {}),
          };
          event = "idea_add";
          fields = { session: m.session, kind: m.kind, ...(m.priority !== undefined ? { priority: m.priority } : {}) };
        } else if (m.t === "ideas.set") {
          if (m.status !== undefined) {
            const note = m.note !== undefined ? ideaNote(m.note) : undefined;
            if (note === "bad") return send({ t: "error", code: "bad_request", ref });
            input = { op: "status", id: m.id, status: m.status, ...(note !== undefined ? { note } : {}) };
            fields = { session: m.session, status: m.status }; // status only when the message had one
          } else if (m.text !== undefined) {
            const text = normalizeIdeaText(m.text, IDEA_TEXT_MAX);
            if (text === undefined) return send({ t: "error", code: "bad_request", ref });
            input = { op: "edit", id: m.id, text };
            fields = { session: m.session };
          } else if (m.title !== undefined) {
            const title = m.title === "" ? "" : normalizeIdeaText(m.title, IDEA_TITLE_MAX);
            if (title === undefined) return send({ t: "error", code: "bad_request", ref });
            input = { op: "meta", id: m.id, title };
            fields = { session: m.session, change: "title" }; // never the title text
          } else if (m.priority !== undefined) {
            if (m.priority !== "" && !(IDEA_PRIORITIES as readonly string[]).includes(m.priority)) return send({ t: "error", code: "bad_request", ref });
            input = { op: "meta", id: m.id, priority: m.priority === "" ? "" : m.priority };
            fields = { session: m.session, change: "priority", priority: m.priority === "" ? "none" : m.priority };
          } else if (m.task !== undefined) {
            if (m.task !== "" && !IDEA_TASK_RE.test(m.task)) return send({ t: "error", code: "bad_request", ref });
            input = { op: "meta", id: m.id, task: m.task === "" ? "" : m.task };
            fields = { session: m.session, change: "task" };
          } else if (m.archived !== undefined) {
            input = { op: "meta", id: m.id, archived: m.archived };
            fields = { session: m.session, change: "archived", archived: m.archived ? 1 : 0 };
          } else {
            const note = ideaNote(m.note!); // the parser guarantees exactly one field
            if (note === "bad") return send({ t: "error", code: "bad_request", ref });
            input = { op: "status", id: m.id, ...(note !== undefined ? { note } : {}) };
            fields = { session: m.session };
          }
          event = "idea_set";
        } else {
          input = { op: "drop", id: m.id };
          event = "idea_drop";
          fields = { session: m.session };
        }
        const r = ctx.ideas.append(m.session, input); // (4)
        if (r !== "ok") return send({ t: "error", code: r === "full" ? "full" : r, ref }); // never the text in the frame
        audit.log(event, fields, ctx.browserFp); // (5) fixed fields, never a text or a note
        return; // the watcher's push is the success answer
      }
      case "session.stop": {
        // Stop keeps its reply channel (errors only, the list carries success) and its
        // codes; busy and the cooldown are the lifecycle's (per-name lock + global 2 s).
        void ctx.lifecycle.stopSession(m.name, m.typedName, ctx.browserFp).then(
          () => audit.log("session_stop", { name: m.name }, ctx.browserFp),
          (err) => {
            const code = classify(err);
            ctx.stopFailAudit("session_stop_failed", { name: m.name, code }, ctx.browserFp); // never the typed text, no flood
            send({ t: "error", code, ref: `stop:${m.name}` }); // the client can attribute it
          },
        );
        return;
      }
      case "session.new":
      case "session.start": {
        // progress failed with a code IS the error channel - also for pre-flight
        // refusals (busy/forbidden/exists/limit): the name is known, so the dialog
        // can attribute it. Only parse failures and the message budget stay bare.
        // [lc130-p1/L] with a chosen Relay model default, a Solo request without a model is incomplete.
        // Under "pi" Solo passes no model and starts (design section 3; correction from Ada/lead).
        if (m.t === "session.new" && m.team === undefined && m.model === undefined && (m as { container?: true }).container !== true && ctx.settings.get().modelDefault.mode === "model") {
          send({ t: "session.progress", name: m.name, step: "failed", code: "bad_request", why: "model" });
          return;
        }
        let sawFailed = false;
        const prog = (p: SessionProgress) => {
          if (p.step === "failed") sawFailed = true;
          send({ t: "session.progress", name: m.name, ...p });
        };
        const fail = (err: unknown) => {
          if (sawFailed) return;
          const why = (err as { why?: import("../shared/team.ts").TeamWhy | import("../shared/containers.ts").ContainerWhy }).why;
          send({ t: "session.progress", name: m.name, step: "failed", code: classify(err), ...(why !== undefined ? { why } : {}) });
        };
        const run = m.t === "session.new"
          ? ctx.lifecycle.newSession(
              { name: m.name, cwd: (m as { cwd: string }).cwd, ...((m as { model?: string }).model !== undefined ? { model: (m as { model?: string }).model } : {}), ...(m.team !== undefined ? { team: m.team } : {}), ...((m as { container?: true }).container === true ? { container: true } : {}) },
              prog, ctx.browserFp,
            )
          : ctx.lifecycle.startSession(m.name, prog, ctx.browserFp);
        void run.catch(fail);
        return;
      }
      case "session.delete": {
        // the lifecycle has no progress callback here: done/failed are synthesized
        // from the promise, still as session.progress (the error channel for delete)
        void ctx.lifecycle.deleteSession(m.name, m.typedName, ctx.browserFp).then(
          () => send({ t: "session.progress", name: m.name, step: "done" }),
          (err) => send({ t: "session.progress", name: m.name, step: "failed", code: classify(err) }),
        );
        return;
      }
    }
  };

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (dead) return;
    if (!ctx.stillValid()) return kill(1008, "session ended");
    const t = ctx.now();
    if (t - windowStart >= 1000) {
      windowStart = t;
      msgCount = 0;
      limitErrSent = false;
    }
    if (++msgCount > limits.msgPerSec) {
      // per-connection budget: drop the excess, tell the client once per second (M6: drop, never kill)
      if (!limitErrSent) {
        limitErrSent = true;
        send({ t: "error", code: "limit" });
      }
      return;
    }
    let msg: ClientMsg | undefined;
    if (!isBinary) {
      try {
        msg = parseClientMsg(data.toString("utf8"));
      } catch {
        msg = undefined; // never throw on client input
      }
    }
    if (!msg) {
      // a term.* message that is valid JSON but fails validation still carries its sid
      // so the client can attribute the error to its stream (board contract)
      let ref: string | undefined;
      try {
        const raw: unknown = JSON.parse(data.toString("utf8"));
        const r = raw as Record<string, unknown>;
        // [w99197bf0-b4] the wizard's page waits per request: a malformed one is answered in its own shape
        if (raw && typeof raw === "object" && typeof r.t === "string" && isSetupClientType(r.t)) return send({ t: "setup.error", code: "bad_request", ref: r.t as SetupClientType });
        if (raw && typeof raw === "object" && typeof r.t === "string" && isProvidersClientType(r.t)) return send({ t: "providers.error", code: "bad_request", ref: r.t as ProvidersClientType });
        if (raw && typeof raw === "object" && typeof r.t === "string" && isAgentsClientType(r.t)) {
          const aop = typeof r.op === "string" && /^[0-9a-f]{16}$/.test(r.op) ? r.op : undefined;
          const aid = typeof r.id === "string" && AGENT_REQUEST_ID_RE.test(r.id) ? r.id : undefined;
          return send({ t: "agents.result", ok: false, code: "bad_request", ...(aop !== undefined ? { op: aop } : {}), ...(aid !== undefined ? { id: aid } : {}) });
        }
        if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("term.") && Number.isSafeInteger(r.sid) && (r.sid as number) >= 0) ref = String(r.sid);
        else if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("settings.")) {
          // settings.put routes to its key, a malformed order to settings:order, anything else stays bare
          if (r.t === "settings.put") ref = isPutKey(r.key) ? `settings:${r.key}` : "settings";
          else if (r.t === "settings.order") ref = "settings:order";
          else ref = "settings";
        }
        else if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("push.")) ref = "push"; // routable to the notifications row, endpoints never echoed
        else if (raw && typeof raw === "object" && r.t === "pane.prompt") ref = promptRef(r.session, r.pane); // the pane when the ids are valid, else the bare prompt ref; the text is never read
        else if (raw && typeof raw === "object" && r.t === "tab.rename") ref = tabRef(r.session, r.tab); // the tab when the ids are valid, else the bare tab ref; the label is never read
        else if (raw && typeof raw === "object" && typeof r.t === "string" && (r.t === "model.get" || r.t === "model.set" || r.t === "model.cancel")) ref = modelRef(r.session, r.pane); // [lc90-t5b] pane-attributed when valid, else bare model
        else if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("ideas.")) ref = isSessionName(r.session) ? `ideas:${r.session}` : "ideas"; // the session when valid; the text is never read
        else if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("activity.")) ref = "activity"; // activity.clear is the only write message: every other unknown activity.* is malformed
        else if (raw && typeof raw === "object" && typeof r.t === "string" && r.t.startsWith("diag.")) ref = "diag"; // [lc49] diag.get is read-only: anything else malformed under diag.* is attributable too
        // [lc50] usage.today is read-only, attributable by EXACT name (a usage.todayx never remaps)
        else if (raw && typeof raw === "object" && r.t === "usage.today") ref = "usage.today";
        // [lc54] timeline.get is read-only, attributable by EXACT name (a timeline.getx never remaps)
        else if (raw && typeof raw === "object" && r.t === "timeline.get") ref = "timeline.get";
        // [lc55] budget.get is read-only, attributable by EXACT name (a budget.getx never remaps)
        else if (raw && typeof raw === "object" && r.t === "budget.get") ref = "budget.get";
        // [lc59] queue.get is read-only, attributable by EXACT name (a queue.getx never remaps)
        else if (raw && typeof raw === "object" && r.t === "queue.get") ref = "queue.get";
        // [lc61] pane.lastmessage is read-only, attributable by EXACT name (a pane.lastmessagex never remaps)
        else if (raw && typeof raw === "object" && r.t === "pane.lastmessage") ref = "lastmessage";
        // [lc64] pane.thread is read-only, attributable by EXACT name (a pane.threadx never remaps)
        else if (raw && typeof raw === "object" && r.t === "pane.thread") ref = "thread";
        // [lc74] pane.thread.page is read-only, attributable by EXACT name (a pane.thread.pagex never remaps)
        else if (raw && typeof raw === "object" && r.t === "pane.thread.page") ref = "thread-page";
        // [lc64] team.messages is read-only, attributable by EXACT name (a team.messagesx never remaps)
        else if (raw && typeof raw === "object" && r.t === "team.messages") ref = "feed";
        // [lc65] team.activity is read-only, attributable by EXACT name (a team.activityx never remaps)
        else if (raw && typeof raw === "object" && r.t === "team.activity") ref = "teamactivity";
        // a malformed view (or anything else) stays bare: only push/settings/term are attributable
      } catch {
        /* not even JSON */
      }
      return send(ref === undefined ? { t: "error", code: "bad_request" } : { t: "error", code: "bad_request", ref }); // malformed: refused, the socket stays open
    }
    const m = msg;
    if (m.t === "term.input") {
      // per-sid budget, ONLY for sids the stream manager has open: unopened-sid
      // floods never occupy the map; dropped silently, never a kill
      if (!openSids.has(m.sid)) return;
      let b = inputBudget.get(m.sid);
      if (b !== undefined && t - b.windowStart >= 1000) {
        b.windowStart = t;
        b.count = 0;
      }
      if (b === undefined) {
        if (inputBudget.size >= MAX_INPUT_SIDS) return; // beyond any live stream count: drop
        b = { count: 0, windowStart: t };
        inputBudget.set(m.sid, b);
      }
      if (++b.count > limits.inputPerSec) return; // dropped silently, never a kill
    }
    try {
      handle(m);
    } catch (e) {
      // [af2-edge A1-6] one throwing handler must never end the process or leave the socket silent
      ctx.stopFailAudit("internal_error", { name: e instanceof Error ? e.name : "unknown", code: "ws" }, ctx.browserFp); // [af2-edge-r rev2+3] rate-limited, error name only
      send({ t: "error", code: "failed" });
    }
  });
  ws.on("pong", () => {
    pingAlive = true;
  });
  ws.on("error", () => kill(1011, "error"));
  ws.on("close", () => kill(1000, "closed"));

  pingTimer = setInterval(() => {
    if (!pingAlive) return kill(1001, "ping timeout", true);
    pingAlive = false;
    ws.ping();
  }, limits.pingMs);
  pingTimer.unref();
  validTimer = setInterval(() => {
    if (!ctx.stillValid()) kill(1008, "session ended");
  }, limits.stillValidMs);
  validTimer.unref();

  send({ t: "list", sessions: shown(hub.sessions()) });
  return { kill, sidEnded };
}
