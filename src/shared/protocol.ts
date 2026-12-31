import { isPaneId, isSessionName, isTabId } from "../server/ids.ts";
import { isAuth, isEndpointShape, isP256dh } from "./push.ts";
import { GEN_RE, PROMPT_RAW_MAX } from "./prompt.ts";
import { RENAME_NEEDS_FROM, TAB_LABEL_RAW_MAX } from "./tablabel.ts";
import { TEAM_MEMBERS_MAX, TEAM_MODEL_RE, teamRequestProblem, validRoleKeys, validTeamExtraModel, validTeamExtraModels, validTeamExtras, validTeamModels, type TeamExtraProgress, type TeamRequest, type TeamResult, type TeamRole, type TeamWhy } from "./team.ts";
import type { LaunchedModel } from "./launchmodels.ts";
import type { ModelList } from "./models.ts";
import type { LinkRef, LinkThinking } from "./modellink.ts";
import { MEMBERS_MAX, TEMPLATE_ID_RE, checkRoleText, isValidAvatarId, isValidDescription, isValidMemberKey, isValidMemberName, isValidRoleLabel, isValidThinking, type AvatarId, type MemberAccess, type RecordSort } from "./members.ts";
import { parseTemplateInput, type TemplateCode, type TemplateFields, type TemplatesState } from "./templates.ts";
import type { MemberCode, MembersState } from "./membersview.ts";
import type { ContainersStatus } from "./containers.ts";
import type { ContainerWhy } from "./containers.ts";
import {
  IDEA_ID_RE, IDEA_KINDS, IDEA_PRIORITIES, IDEA_RAW_NOTE_MAX, IDEA_RAW_TEXT_MAX, IDEA_RAW_TITLE_MAX, IDEA_STATUSES, IDEA_TASK_RE,
  type Idea, type IdeaKind, type IdeaPriority, type IdeaStatus,
} from "./ideas.ts";
import { type Settings, MAX_SETTING_VALUE_CHARS, validPut, validSessionOrder, type PutKey, type PutValues } from "./settings.ts";
import type { Usage } from "./usage.ts";
import type { ActivityEvent } from "./activity.ts";
import type { Diag } from "./diag.ts";
import type { DayUsage } from "./usageday.ts";
import type { BudgetAnswer } from "./budgets.ts";
import type { QueueAnswer } from "./queueview.ts";
import { TIMELINE_RANGES, type TimelineRange, type TimelineServerMsg } from "./timeline.ts";
import type { FeedFrame, ThreadFrame, ThreadPageFrame } from "./teamfeed.ts";
import type { ActivityFrame } from "./teamactivity.ts";
import { isWorkClientType, parseWorkClientMsg, type WorkClientMsg, type WorkServerMsg } from "./workproto.ts";
import { isSetupClientType, parseSetupClientMsg, type SetupClientMsg, type SetupServerMsg } from "./setup.ts"; // [w99197bf0-b1] the setup wizard protocol
import { isProvidersClientType, parseProvidersClientMsg, type ProvidersClientMsg, type ProvidersServerMsg } from "./providers.ts"; // [lc130-p2a] endpoints
import { isAgentsClientType, parseAgentsClientMsg, type AgentsClientMsg, type AgentsServerMsg } from "./agentui.ts"; // [w114e39fb-b8b] Integrations owner messages

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";
export type SessionState = "running" | "stopped" | "incompatible" | "disconnected";

export interface PaneRect {
  paneId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TabLayout {
  width: number;
  height: number;
  focusedPane?: string;
  panes: PaneRect[];
}

export interface PaneNode {
  paneId: string;
  tabId: string;
  workspaceId: string;
  agent?: string;
  agentName?: string;
  status?: AgentStatus;
  /** The model the pane's own pi says it is set to (herdr pane tokens): display only, never proof of a reply, never a money or switching input. */
  reported?: { provider: string; model: string };
  /** Opaque pane generation: 8 hex of the terminal id (reply box spec). Set only on agent panes; never the terminal id itself. */
  gen?: string;
  /** epoch ms on the server clock, set by the hub only, never read from herdr */
  since?: number;
  cwd: string;
  title: string;
}

export interface TabNode {
  tabId: string;
  label: string;
  paneIds: string[];
  layout?: TabLayout;
}

export interface WorkspaceNode {
  workspaceId: string;
  label: string;
  tabs: TabNode[];
}

export interface SessionTree {
  name: string;
  instance: string;
  workspaces: WorkspaceNode[];
  panes: Record<string, PaneNode>;
  focusedTabId?: string;
}

export type SessionCounts = Record<AgentStatus, number>;

export interface SessionSummary {
  name: string;
  state: SessionState;
  directory: string;
  version?: string;
  counts: SessionCounts;
  default?: boolean; // herdr's default flag (lifecycle spec): hides Delete for the default session
}

/** [lc90-t5b] every failure/refusal of the model surface: one closed set for server, browser and audit. */
export const MODEL_SWITCH_CODES = ["no_auth", "unknown", "changed", "failed", "cancelled", "replaced", "unconfirmed", "lost", "not_loaded", "not_pi", "container", "gone", "limit"] as const;
export type ModelSwitchCode = (typeof MODEL_SWITCH_CODES)[number];
/** [lc90-t5b] a settled switch the server holds (and the agent has pending). */
export type ModelPending = { id: string; to: LinkRef; when: "settled"; at: number };
/** Error ref for a malformed model.* message. */
export const modelRef = (session: unknown, pane: unknown): string => isSessionName(session) && isPaneId(pane) ? `model:${session}/${pane}` : "model";

/** [lc94-p5a] The add form: name, face, role label, optional description, model, role text, optional template id and copies. */
export interface MemberAddForm {
  readonly name: string;
  readonly avatar: AvatarId;
  readonly role: string;
  readonly description?: string;
  readonly model: string;
  readonly text: string;
  readonly template?: string;
  readonly access?: MemberAccess;
  readonly thinking?: LinkThinking;
  /** [lc94-p5c] duplicate: take access/thinking from this member; template wins when both are given. */
  readonly copyOf?: string;
}
export type MemberStep = "check" | "start" | "confirm";
/** [lc94-p5b] The editable fields of one member (lead: only name, avatar, model). */
export interface MemberEditPatch {
  readonly name?: string;
  readonly avatar?: AvatarId;
  readonly role?: string;
  readonly description?: string;
  readonly text?: string;
  readonly model?: string;
}
export interface MemberEditBody { readonly t: "member.edit"; readonly session: string; readonly instance: string; readonly op: string; readonly key: string; readonly rev: number; readonly patch: MemberEditPatch }

/** [lc94-p5c] What member.check reports; the confirm sends the hash back. */
export type MemberFactsStatus = "joining" | "idle" | "done" | "working" | "blocked" | "unknown" | "gone";
export interface MemberWaitFact { readonly worker: string; readonly text: string }
export type MemberFactsBody =
  | { readonly t: "member.facts"; readonly session: string; readonly key: string; readonly ok: true; readonly facts: string; readonly status: MemberFactsStatus; readonly openAssignments: readonly string[]; readonly queuedBriefs: readonly string[]; readonly waitsFor: readonly MemberWaitFact[]; readonly handoffs: readonly string[]; /** [lc98-x14] Waiting briefs from the owner: the server refuses to move them. Absent = none. */ readonly ownerBriefs?: number }
  | { readonly t: "member.facts"; readonly session: string; readonly key: string; readonly ok: false; readonly code: MemberCode };

/** [lc130-c] Home's per-session needs row (design a6 section 2.1): counts and ids only, never question or brief text. */
export interface NeedsRow {
  readonly session: string;
  readonly state: "ok" | "unreadable" | "container";
  readonly asks: number;
  readonly results: number;
  readonly askSince?: number;
  readonly resultSince?: number;
  readonly resultId?: string;
  readonly lead?: { readonly name: string; readonly avatar: string };
  readonly more?: true;
  /** Optional current work line (later; plain strings only, never terminal text). */
  readonly running?: { readonly title: string; readonly member: string };
}

export type ClientMsg =
  | { t: "list.sub" }
  | { t: "needs.sub" } // [lc130-c] Home's one server push: at once and on change
  | { t: "tree.sub" | "tree.unsub"; session: string }
  | { t: "term.open"; sid: number; session: string; pane: string; instance: string }
  | { t: "term.control"; sid: number; fill?: "use" | "idle" } // fill present = only for the size
  | { t: "term.takeover"; sid: number }
  | { t: "term.input"; sid: number; lease: number; data: string }
  | { t: "term.resize"; sid: number; lease: number; cols: number; rows: number }
  | { t: "term.release" | "term.close"; sid: number }
  | { t: "session.stop"; name: string; typedName: string }
  | { t: "session.new"; name: string; cwd: string; team?: TeamRequest; container?: true; model?: string }
  | { t: "session.start"; name: string }
  | { t: "session.delete"; name: string; typedName: string }
  | { t: "pane.history"; session: string; pane: string; instance: string; ansi?: boolean }
  | { t: "pane.conversation"; session: string; pane: string; instance: string; version?: string } // deep history [lc44]
  | { t: "pane.lastmessage"; session: string; pane: string; instance: string } // reply dialog [lc61]
  | { t: "pane.thread"; session: string; pane: string; instance: string; version?: string } // team conversations [lc64]
  | { t: "pane.thread"; session: string; former: string; version?: string } // [lc94-p5c] a former member's conversation, read only
  | { t: "pane.thread.page"; session: string; pane: string; instance: string; before: number; skip: number } // team conversations older messages [lc74]
  | { t: "team.messages"; session: string; version?: string } // team conversations feed [lc64]
  | { t: "team.activity"; session: string; version?: string } // [lc65]
  | { t: "settings.sub" }
  | { t: "settings.set"; key: string; value: string }
  | { t: "settings.order"; order: string[] }
  | { t: "settings.put"; key: PutKey; value: PutValues[PutKey] }
  | { t: "team.catalog" }
  | { t: "models.list"; refresh?: true }
  | { t: "model.get"; session: string; pane: string; instance: string; gen: string } // [lc90-t5b] the running agent's model + registry
  | { t: "model.set"; session: string; pane: string; instance: string; gen: string; id: string; from: LinkRef; to: LinkRef; when: "now" | "settled" }
  | { t: "model.cancel"; session: string; pane: string; instance: string; gen: string; id: string }
  | { t: "usage.sub" }
  | { t: "activity.sub" } // activity feed spec: answered with a head at once, ONE listener per connection
  | { t: "activity.list" } // the view's ask: answered from memory
  | { t: "activity.clear" } // [lc48] the ONE write message of the feed: empties the log (login + the activity.list 4/s window)
  | { t: "diag.get" } // [lc49] the Diagnostics tab's snapshot ask: read-only, its own 4/s window (answer: diag)
  | { t: "budget.get" } // [lc55] the Quota tab's ask for the monthly limits: read-only, its own 4/s window (answer: budget)
  | { t: "queue.get"; session: string } // [lc59] the queue page's ask: read-only, its own 4/s window (answer: queue)
  | { t: "timeline.get"; range: TimelineRange } // [lc54] the Timeline page's ask: read-only, its own 4/s window (answer: timeline)
  | { t: "usage.today" } // [lc50] the Quota tab's "today by session" ask: read-only, its own 4/s window (answer: usage.day)
  | { t: "push.sub"; endpoint?: string }
  | { t: "push.add"; endpoint: string; p256dh: string; auth: string }
  | { t: "push.remove" | "push.test"; endpoint: string }
  | { t: "view"; session?: string; tab?: string }
  | { t: "pane.prompt"; session: string; pane: string; instance: string; gen: string; text: string; ask?: string }
  | { t: "tab.rename"; session: string; tab: string; instance: string; label: string; from?: string }
  | { t: "ideas.sub" | "ideas.unsub"; session: string }
  | { t: "containers.status" } // [lc35 T18] the container feature's one ask
  | { t: "ideas.add"; session: string; kind: IdeaKind; text: string; title?: string; priority?: IdeaPriority; task?: string } // [lc85-e3] optional fields
  | { t: "ideas.set"; session: string; id: string; status?: IdeaStatus; note?: string; text?: string; title?: string; priority?: "" | IdeaPriority; task?: string; archived?: boolean } // EXACTLY ONE change
  | { t: "ideas.drop"; session: string; id: string }
  | { t: "members.get"; session: string } // [lc94-p5a] subscribe + initial members.state
  | { t: "member.add"; session: string; instance: string; op: string; form: MemberAddForm } // [lc94-p5a]
  | MemberEditBody // [lc94-p5b]
  | { t: "member.text"; session: string; key: string } // [lc94-p5b]
  | { t: "member.check"; session: string; instance: string; key: string } // [lc94-p5c]
  | { t: "member.remove"; session: string; instance: string; op: string; key: string; facts: string; mode: "now" | "when_free"; moveTo?: string } // [lc94-p5c]
  | { t: "member.keep"; session: string; op: string; key: string } // [lc94-p5c]
  | { t: "member.activate"; session: string; instance: string; op: string } // [lc94-p5b]
  | { t: "member.restart"; session: string; instance: string; op: string; key: string } // [lc94-p5b]
  | { t: "team.order"; session: string; rev: number; sort: RecordSort; order: string[] } // [lc94-p5b]
  | { t: "templates.get" } // [lc94-p7w] subscribe + initial templates.state
  | { t: "template.text"; id: string } // [lc94-p7w] one template's role text
  | { t: "template.save"; op: string; id?: string; rev?: number; template: TemplateFields } // [lc94-p7w]
  | { t: "template.delete"; id: string; rev: number } // [lc94-p7w]
  | WorkClientMsg // [lc98-w1c] Team Room 3.0 client messages
  | SetupClientMsg // [w99197bf0-b1] the first-run setup wizard client messages
  | ProvidersClientMsg // [lc130-p2a] local/custom endpoint commands
  | AgentsClientMsg; // [w114e39fb-b8b] Integrations owner messages

export type ErrorCode =
  | "bad_request"
  | "forbidden"
  | "not_found"
  | "busy"
  | "limit"
  | "failed"
  | "incompatible"
  | "exists"
  | "agent_unavailable"
  | "timeout"
  | "blocked" // reply box: the agent pane is blocked (answer in the terminal instead)
  | "unconfirmed"
  | "draft" // [lc94-b29a] reply box: the pi terminal has unsent text or an open dialog
  | "full" // ideas: the append-only log hit the add cap or the hard cap
  | "no_conversation"; // deep history [lc44]: the pane has no readable pi conversation

export type ServerMsg =
  | { t: "list"; sessions: SessionSummary[] }
  | { t: "needs"; sessions: NeedsRow[] } // [lc130-c] answer and push of needs.sub (a session without a row was not read)
  | { t: "tree"; tree: SessionTree }
  | { t: "term.frame"; sid: number; seq: number; full: boolean; width: number; height: number; bytes: string }
  | { t: "term.mode"; sid: number; mode: "observe" | "control"; lease?: number; fill?: true }
  | { t: "term.fit"; sid: number; state: "elsewhere" | "free" }
  | { t: "term.resync" | "term.closed"; sid: number; reason?: string }
  | { t: "pane.history"; session: string; pane: string; text: string; truncated: boolean; note?: "text" } // [lc44] note: the text fallback answered
  | { t: "pane.conversation"; session: string; pane: string; text: string; truncated: boolean; version: string } // deep history [lc44]
  | { t: "pane.conversation"; session: string; pane: string; same: true; version: string }
  | { t: "pane.lastmessage"; session: string; pane: string; text: string; at?: number; truncated: boolean } // reply dialog [lc61]
  | ThreadFrame
  | ThreadPageFrame
  | FeedFrame
  | ActivityFrame
  | { t: "session.progress"; name: string; step: "server" | "workspace" | "agent" | "team" | "extra" | "done" | "failed"; code?: ErrorCode; path?: string; why?: TeamWhy | ContainerWhy; container?: true; team?: TeamResult; extra?: TeamExtraProgress; models?: LaunchedModel[] } // [lc35] why widened + the container discriminator: off/cap exist in BOTH why sets; [lc130-c] models: launched refs of a Solo or extra-less start, not persisted
  | { t: "team.catalog"; roles: TeamRole[] | null; lead?: string } // [lc51] the catalogue tells the lead when known
  | ({ t: "models.list"; state: "ok"; at: number; stale?: true; problem?: "models_json" } & ModelList) // [lc90-t2] the top-level list fields parse as ModelList; [lc130-p1] problem: models.json failed to load
  | { t: "models.list"; state: "failed"; at: number; providers: readonly []; models: readonly [] }
  | ({ t: "model.state"; session: string; pane: string; current: LinkRef | null; thinking: LinkThinking; busy: boolean; tokens: number | null; pending?: ModelPending } & ModelList) // [lc90-t5b] answer to model.get
  | { t: "model.pending"; session: string; pane: string; id: string; to: LinkRef; when: "settled"; at: number }
  | { t: "model.applied"; session: string; pane: string; id: string; current: LinkRef; thinking: LinkThinking }
  | { t: "model.cancelled"; session: string; pane: string; id: string }
  | { t: "model.failed"; session: string; pane: string; op: "get" | "set" | "cancel"; id?: string; code: ModelSwitchCode; current?: LinkRef | null }
  | { t: "settings"; settings: Settings }
  | { t: "activity.head"; newest: number } // activity feed spec: at once after activity.sub and after every append
  | { t: "activity"; events: ActivityEvent[]; newest: number }
  | ({ t: "budget" } & BudgetAnswer) // [lc55] spent, limit and state per session: numbers, enums and validated names only
  | ({ t: "queue"; session: string } & QueueAnswer) // [lc59] the queue page answer: numbers, enums and validated ids only
  | TimelineServerMsg // [lc54] the work timeline: numbers, enums and validated names only
  | { t: "usage.day"; day: DayUsage } // [lc50] today's spend per session: names and dollars only
  | { t: "diag"; diag: Diag } // [lc49] the snapshot the Diagnostics tab renders; nothing but the Diag itself
  | { t: "containers"; status: ContainersStatus } // [lc35 T18] the status answer + the push // the last ACTIVITY_LIST events ascending, built from memory
  | { t: "usage"; usage: Usage; serverNow?: number } // [lc39] serverNow = the server clock (epoch ms) at send time, so a client with a wrong device clock can correct itself
  | { t: "push.state"; available: boolean; publicKey?: string; subscribed: boolean }
  | { t: "prompt.result"; session: string; pane: string }
  | { t: "tab.rename.result"; session: string; tab: string }
  | { t: "error"; code: ErrorCode; ref?: string }
  | { t: "ideas"; session: string; items: Idea[]; doneTotal: number; skipped: number; state: "ok" | "too_large" }
  | MembersState // [lc94-p5a]
  | { t: "member.progress"; op: string; step: MemberStep; key: string }
  | { t: "member.result"; op: string; ok: boolean; key?: string; code?: MemberCode; confirmed?: boolean; activated?: string[]; waiting?: string[] }
  | { t: "member.text"; session: string; key: string; ok: true; text: string } // [lc94-p5b]
  | { t: "member.text"; session: string; key: string; ok: false; code: MemberCode }
  | MemberFactsBody // [lc94-p5c]
  | TemplatesState // [lc94-p7w]
  | { t: "template.text"; id: string; ok: true; text: string } // [lc94-p7w]
  | { t: "template.text"; id: string; ok: false; code: TemplateCode }
  | { t: "template.result"; op?: string; ok: boolean; id?: string; rev?: number; code?: TemplateCode }
  | WorkServerMsg // [lc98-w1c] Team Room 3.0 answers and pushes
  | SetupServerMsg // [w99197bf0-b1] the first-run setup wizard answers
  | ProvidersServerMsg // [lc130-p2a] local/custom endpoint answers
  | AgentsServerMsg; // [w114e39fb-b8b] Integrations owner answers and state pushes

// Max bytes of terminal input accepted in one term.input message (spec: one paste <= 1 MB).
export const MAX_INPUT_CHARS = 1024 * 1024;
// Every error code the app can produce, one list for server and client (final wave dedup).
export const ERROR_CODES: ErrorCode[] = ["bad_request", "forbidden", "not_found", "busy", "limit", "failed", "incompatible", "exists", "agent_unavailable", "timeout", "blocked", "unconfirmed", "draft", "full", "no_conversation"];
// herdr's API protocol version: the hub refuses others, the lifecycle ping gates on it.
export const PROTOCOL = 22;
// A session's start directory: absolute, at most 4096 UTF-8 bytes, no C0 controls (lifecycle spec).
export const MAX_CWD_BYTES = 4096;

const isInt = (n: unknown): n is number => Number.isSafeInteger(n);
const isStr = (s: unknown): s is string => typeof s === "string";
const encoder = new TextEncoder(); // available in Node and browsers alike
// POSIX-absolute (the app runs on Linux; keep this file importable from the browser bundle)
const isAbsolute = (s: string) => s.startsWith("/");
// The settings messages carry user-controlled values: unlike the older cases they reject
// any extra field, so a hostile client cannot smuggle more in (settings panel spec).
const hasOnlyKeys = (m: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(m).every((k) => keys.includes(k));
// [lc90-t5b] the agent link's ref rules (same as shared/modellink.ts ref)
const MODEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL_REF_UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}⠀]/u;
const isModelRef = (v: unknown): v is LinkRef => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).length !== 2 || !Object.prototype.hasOwnProperty.call(r, "provider") || !Object.prototype.hasOwnProperty.call(r, "model")) return false;
  const { provider, model } = r;
  return typeof provider === "string" && provider.length > 0 && provider.length <= 40 && !provider.includes("/") && !MODEL_REF_UNSAFE.test(provider)
    && typeof model === "string" && model.length > 0 && model.length <= 200 && !MODEL_REF_UNSAFE.test(model);
};
const modelTarget = (m: any): { session: string; pane: string; instance: string; gen: string } | undefined => {
  if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
  if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
  if (!isStr(m.gen) || !GEN_RE.test(m.gen)) return undefined;
  return { session: m.session, pane: m.pane, instance: m.instance, gen: m.gen };
};

// C0, DEL, C1 and bidi controls never belong in a path (an agent in a pane controls its cwd)
const CWD_BAD = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

/** A start directory from the client: a string, absolute, <= MAX_CWD_BYTES UTF-8 bytes, no C0/DEL/C1/bidi. */
export const isCwd = (s: unknown): s is string =>
  isStr(s) && isAbsolute(s) && !CWD_BAD.test(s) && encoder.encode(s).length <= MAX_CWD_BYTES;

/** A typed confirmation name: non-empty and at most 64 chars (a session name is never longer). */
const isTypedName = (s: unknown): s is string => isStr(s) && s.length >= 1 && s.length <= 64;

// [lc94-p5a] B15 op id: 16 lowercase hex, the same id never starts a second worker
export const MEMBER_OP_RE = /^[0-9a-f]{16}$/;
const isMemberOp = (v: unknown): v is string => typeof v === "string" && MEMBER_OP_RE.test(v);
const parseMemberAddForm = (v: unknown): MemberAddForm | undefined => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const f = v as Record<string, unknown>;
  if (!hasOnlyKeys(f, ["name", "avatar", "role", "description", "model", "text", "template", "access", "thinking", "copyOf"])) return undefined;
  if (!isValidMemberName(f.name) || !isValidAvatarId(f.avatar) || !isValidRoleLabel(f.role)) return undefined;
  if (typeof f.model !== "string" || !TEAM_MODEL_RE.test(f.model)) return undefined;
  if (typeof f.text !== "string" || !checkRoleText(f.text).ok) return undefined;
  if (f.description !== undefined && !isValidDescription(f.description)) return undefined;
  if (f.template !== undefined && (typeof f.template !== "string" || !TEMPLATE_ID_RE.test(f.template))) return undefined;
  if (f.access !== undefined && f.access !== "read" && f.access !== "write") return undefined;
  if (f.thinking !== undefined && !isValidThinking(f.thinking)) return undefined;
  if (f.copyOf !== undefined && !isValidMemberKey(f.copyOf)) return undefined;
  return {
    name: f.name, avatar: f.avatar, role: f.role, ...(f.description !== undefined ? { description: f.description } : {}),
    model: f.model, text: f.text, ...(f.template !== undefined ? { template: f.template } : {}),
    ...(f.access !== undefined ? { access: f.access } : {}), ...(f.thinking !== undefined ? { thinking: f.thinking } : {}),
    ...(f.copyOf !== undefined ? { copyOf: f.copyOf } : {}),
  };
};

const parseMemberEditPatch = (v: unknown): MemberEditPatch | undefined => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const p = v as Record<string, unknown>;
  if (!hasOnlyKeys(p, ["name", "avatar", "role", "description", "text", "model"])) return undefined;
  if (Object.keys(p).length === 0) return undefined;
  if (Object.hasOwn(p, "name") && !isValidMemberName(p.name)) return undefined;
  if (Object.hasOwn(p, "avatar") && !isValidAvatarId(p.avatar)) return undefined;
  if (Object.hasOwn(p, "role") && !isValidRoleLabel(p.role)) return undefined;
  if (Object.hasOwn(p, "description") && p.description !== "" && !isValidDescription(p.description)) return undefined;
  if (Object.hasOwn(p, "text") && (typeof p.text !== "string" || !checkRoleText(p.text).ok)) return undefined;
  if (Object.hasOwn(p, "model") && (typeof p.model !== "string" || !TEAM_MODEL_RE.test(p.model))) return undefined;
  return {
    ...(Object.hasOwn(p, "name") ? { name: p.name as string } : {}),
    ...(Object.hasOwn(p, "avatar") ? { avatar: p.avatar as AvatarId } : {}),
    ...(Object.hasOwn(p, "role") ? { role: p.role as string } : {}),
    ...(Object.hasOwn(p, "description") ? { description: p.description as string } : {}),
    ...(Object.hasOwn(p, "text") ? { text: p.text as string } : {}),
    ...(Object.hasOwn(p, "model") ? { model: p.model as string } : {}),
  };
};
const isMemberTargetKey = (v: unknown): v is string => v === "lead" || isValidMemberKey(v);

/**
 * Parse one client message. Returns undefined on any malformed or unknown shape.
 * Never throws; the raw string is always untrusted input.
 */
export function parseClientMsg(raw: string): ClientMsg | undefined {
  let m: any;
  try {
    m = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof m !== "object" || m === null || Array.isArray(m)) return undefined;
  if (!isStr(m.t)) return undefined;
  if (isWorkClientType(m.t)) return parseWorkClientMsg(raw); // [lc98-w1c] strict work protocol parser
  if (isSetupClientType(m.t)) return parseSetupClientMsg(raw); // [w99197bf0-b1] strict setup wizard parser
  if (isProvidersClientType(m.t)) return parseProvidersClientMsg(raw); // [lc130-p2a] strict providers parser
  if (isAgentsClientType(m.t)) return parseAgentsClientMsg(raw); // [w114e39fb-b8b] strict Integrations owner parser
  const sidOk = (v: unknown): v is number => isInt(v) && v >= 0;

  switch (m.t) {
    case "list.sub":
      return { t: "list.sub" };
    case "tree.sub":
    case "tree.unsub":
      if (!isSessionName(m.session)) return undefined;
      return { t: m.t, session: m.session };
    case "term.open":
      if (!sidOk(m.sid) || !isSessionName(m.session)) return undefined;
      if (!isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      return { t: "term.open", sid: m.sid, session: m.session, pane: m.pane, instance: m.instance };
    case "term.control": {
      if (!sidOk(m.sid)) return undefined;
      const fill = m.fill;
      if (fill !== undefined && fill !== "use" && fill !== "idle") return undefined;
      return fill !== undefined ? { t: "term.control", sid: m.sid, fill } : { t: "term.control", sid: m.sid };
    }
    case "term.takeover":
      if (!sidOk(m.sid) || m.fill !== undefined) return undefined;
      return { t: "term.takeover", sid: m.sid };
    case "term.input":
      if (!sidOk(m.sid) || !isInt(m.lease) || m.lease < 0) return undefined;
      if (!isStr(m.data) || m.data.length > MAX_INPUT_CHARS) return undefined;
      return { t: "term.input", sid: m.sid, lease: m.lease, data: m.data };
    case "term.resize":
      if (!sidOk(m.sid) || !isInt(m.lease) || m.lease < 0) return undefined;
      if (!isInt(m.cols) || !isInt(m.rows)) return undefined;
      return { t: "term.resize", sid: m.sid, lease: m.lease, cols: m.cols, rows: m.rows };
    case "term.release":
    case "term.close":
      if (!sidOk(m.sid)) return undefined;
      return { t: m.t, sid: m.sid };
    case "session.stop":
      if (!isSessionName(m.name) || !isTypedName(m.typedName)) return undefined;
      return { t: "session.stop", name: m.name, typedName: m.typedName };
    case "session.new":
      if (!isSessionName(m.name) || !isCwd(m.cwd)) return undefined;
      // [lc35 T18] container?: ONLY the literal true; false/"x"/1/null refuse the WHOLE
      // message (a typo'd flag must never silently start a host session)
      const container = m.container;
      if (container !== undefined && container !== true) return undefined;
      // [lc90-t2] Solo model: a string in TEAM_MODEL_RE shape, never with a team or container
      const model = m.model;
      if (model !== undefined) {
        if (typeof model !== "string" || !TEAM_MODEL_RE.test(model)) return undefined;
        if (m.team !== undefined || container === true) return undefined;
      }
      if (m.team === undefined) return container === true
        ? { t: "session.new", name: m.name, cwd: m.cwd, container: true }
        : model === undefined
          ? { t: "session.new", name: m.name, cwd: m.cwd } // Solo: byte-identical to before
          : { t: "session.new", name: m.name, cwd: m.cwd, model };
      // a team is strict: an invalid one is a parse failure, never silently Solo
      if (typeof m.team !== "object" || m.team === null || Array.isArray(m.team)) return undefined;
      {
        const team = m.team as Record<string, unknown>;
        const tk = Object.keys(team);
        if (tk.some((k) => k !== "roles" && k !== "models" && k !== "extras" && k !== "extraModel" && k !== "extraModels") || !Array.isArray(team.roles)) return undefined; // hasOnlyKeys(team, ["roles","models"?,"extras"?,"extraModel"?,"extraModels"?])
        // [lc94-p13] extras: built-in or personal template ids added after the up step; only-extras teams have roles: []
        let extras: string[] | undefined;
        if (tk.includes("extras")) {
          extras = validTeamExtras(team.extras);
          if (extras === undefined) return undefined;
        }
        // [lc94-p20] one model for every extra: only with a non-empty extras list
        let extraModel: string | undefined;
        if (tk.includes("extraModel")) {
          extraModel = validTeamExtraModel(team.extraModel, extras);
          if (extraModel === undefined) return undefined;
        }
        // [lc130-c] one model per extra at start (wins over extraModel); only for the chosen extras
        let extraModels: Record<string, string> | undefined;
        if (tk.includes("extraModels")) {
          extraModels = validTeamExtraModels(team.extraModels, extras);
          if (extraModels === undefined) return undefined;
        }
        let roles: string[] | undefined;
        if (team.roles.length === 0) {
          if (extras === undefined) return undefined; // an empty team stays refused
          roles = [];
        } else {
          roles = validRoleKeys(team.roles);
          if (roles === undefined) return undefined;
        }
        if (roles.length + (extras?.length ?? 0) > TEAM_MEMBERS_MAX) return undefined;
        // [lc51] optional model overrides; {} and bad shapes refuse the WHOLE message, never silently dropped
        let models: Record<string, string> | undefined;
        if (tk.includes("models")) {
          // [lc130-c correction] a specialists-only team (roles: []) may carry models {lead} only;
          // validTeamModels with roles [] accepts exactly the lead key. The server refuses an incomplete request.
          models = validTeamModels(team.models, roles);
          if (models === undefined) return undefined;
        }
        if (teamRequestProblem(m.name, m.cwd) !== undefined) return undefined; // the team-only name/path rule
        const parsed: TeamRequest = { roles };
        if (models !== undefined) parsed.models = models;
        if (extras !== undefined) parsed.extras = extras;
        if (extraModel !== undefined) parsed.extraModel = extraModel;
        if (extraModels !== undefined) parsed.extraModels = extraModels;
        return container === true
          ? { t: "session.new", name: m.name, cwd: m.cwd, team: parsed, container: true } // [lc40] parsed: team + container together (the lifecycle starts the team inside the container)
          : { t: "session.new", name: m.name, cwd: m.cwd, team: parsed };
      }
    case "needs.sub":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "needs.sub" };
    case "team.catalog":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "team.catalog" };
    case "models.list":
      if (!hasOnlyKeys(m, ["t", "refresh"])) return undefined;
      if (m.refresh !== undefined && m.refresh !== true) return undefined;
      return m.refresh === true ? { t: "models.list", refresh: true } : { t: "models.list" };
    case "model.get": {
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "gen"])) return undefined;
      const target = modelTarget(m);
      return target === undefined ? undefined : { t: "model.get", ...target };
    }
    case "model.set": {
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "gen", "id", "from", "to", "when"])) return undefined;
      const target = modelTarget(m);
      if (target === undefined || !isStr(m.id) || !MODEL_ID_RE.test(m.id)) return undefined;
      if (!isModelRef(m.from) || !isModelRef(m.to)) return undefined;
      if (m.when !== "now" && m.when !== "settled") return undefined;
      return { t: "model.set", ...target, id: m.id, from: { provider: m.from.provider, model: m.from.model }, to: { provider: m.to.provider, model: m.to.model }, when: m.when };
    }
    case "model.cancel": {
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "gen", "id"])) return undefined;
      const target = modelTarget(m);
      if (target === undefined || !isStr(m.id) || !MODEL_ID_RE.test(m.id)) return undefined;
      return { t: "model.cancel", ...target, id: m.id };
    }
    case "containers.status": // [lc35 T18] strict: extra keys refuse
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "containers.status" };
    case "session.start":
      if (!isSessionName(m.name)) return undefined;
      return { t: "session.start", name: m.name };
    case "session.delete":
      if (!isSessionName(m.name) || !isTypedName(m.typedName)) return undefined;
      return { t: "session.delete", name: m.name, typedName: m.typedName };
    case "pane.history":
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "ansi"])) return undefined; // scroll spike: ansi optional
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (m.ansi !== undefined && typeof m.ansi !== "boolean") return undefined;
      return m.ansi === undefined
        ? { t: "pane.history", session: m.session, pane: m.pane, instance: m.instance }
        : { t: "pane.history", session: m.session, pane: m.pane, instance: m.instance, ansi: m.ansi };
    case "pane.conversation": // deep history [lc44]
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "version"])) return undefined;
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined; // like pane.history
      if (m.version !== undefined && (!isStr(m.version) || m.version.length === 0 || m.version.length > 64 || !/^[0-9a-f]+$/.test(m.version))) return undefined;
      return m.version === undefined
        ? { t: "pane.conversation", session: m.session, pane: m.pane, instance: m.instance }
        : { t: "pane.conversation", session: m.session, pane: m.pane, instance: m.instance, version: m.version };
    case "pane.lastmessage": // reply dialog [lc61]
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance"])) return undefined;
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      return { t: "pane.lastmessage", session: m.session, pane: m.pane, instance: m.instance };
    case "pane.thread": { // team conversations [lc64], former members [lc94-p5c]
      const isFormer = Object.prototype.hasOwnProperty.call(m, "former");
      if (isFormer) {
        if (!hasOnlyKeys(m, ["t", "session", "former", "version"])) return undefined;
        if (!isSessionName(m.session) || !isValidMemberKey(m.former)) return undefined;
        if (m.version !== undefined && (!isStr(m.version) || m.version.length === 0 || m.version.length > 64 || !/^[0-9a-f]+$/.test(m.version))) return undefined;
        return m.version === undefined
          ? { t: "pane.thread", session: m.session, former: m.former }
          : { t: "pane.thread", session: m.session, former: m.former, version: m.version };
      }
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "version"])) return undefined;
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (m.version !== undefined && (!isStr(m.version) || m.version.length === 0 || m.version.length > 64 || !/^[0-9a-f]+$/.test(m.version))) return undefined;
      return m.version === undefined
        ? { t: "pane.thread", session: m.session, pane: m.pane, instance: m.instance }
        : { t: "pane.thread", session: m.session, pane: m.pane, instance: m.instance, version: m.version };
    }
    case "pane.thread.page": // team conversations older messages [lc74]
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "before", "skip"])) return undefined;
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (typeof m.before !== "number" || !Number.isSafeInteger(m.before) || m.before < 0) return undefined;
      if (typeof m.skip !== "number" || !Number.isInteger(m.skip) || m.skip < 1 || m.skip > 256) return undefined;
      return { t: "pane.thread.page", session: m.session, pane: m.pane, instance: m.instance, before: m.before, skip: m.skip };
    case "team.messages": // team conversations feed [lc64]
      if (!hasOnlyKeys(m, ["t", "session", "version"])) return undefined;
      if (!isSessionName(m.session)) return undefined;
      if (m.version !== undefined && (!isStr(m.version) || m.version.length === 0 || m.version.length > 64 || !/^[0-9a-f]+$/.test(m.version))) return undefined;
      return m.version === undefined
        ? { t: "team.messages", session: m.session }
        : { t: "team.messages", session: m.session, version: m.version };
    case "team.activity": // recent activity [lc65]
      if (!hasOnlyKeys(m, ["t", "session", "version"])) return undefined;
      if (!isSessionName(m.session)) return undefined;
      if (m.version !== undefined && (!isStr(m.version) || m.version.length === 0 || m.version.length > 64 || !/^[0-9a-f]+$/.test(m.version))) return undefined;
      return m.version === undefined
        ? { t: "team.activity", session: m.session }
        : { t: "team.activity", session: m.session, version: m.version };
    case "settings.sub":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "settings.sub" };
    case "settings.order":
      if (!hasOnlyKeys(m, ["t", "order"])) return undefined; // strict: no extra fields
      {
        const o = validSessionOrder(m.order); // strict: duplicates refused; length before elements
        if (o === undefined) return undefined;
        return { t: "settings.order", order: [...o] }; // an empty array is valid: Reset to automatic
      }
    case "settings.put": {
      if (!hasOnlyKeys(m, ["t", "key", "value"])) return undefined; // strict: no extra fields
      const p = validPut(m.key, m.value, { nowMs: Date.now() });
      if (p === undefined) return undefined; // unknown key, prototype key or invalid value
      return { t: "settings.put", key: p.key, value: p.value }; // the message carries the VALIDATED value
    }
    case "usage.sub":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "usage.sub" };
    case "activity.sub":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "activity.sub" };
    case "activity.list":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "activity.list" };
    case "activity.clear":
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "activity.clear" };
    case "budget.get":
      if (!hasOnlyKeys(m, ["t"])) return undefined; // a malformed one maps to ref 'budget.get' in the ws handler
      return { t: "budget.get" };
    case "queue.get":
      if (!hasOnlyKeys(m, ["t", "session"]) || !isSessionName(m.session)) return undefined; // a malformed one maps to ref 'queue.get' in the ws handler
      return { t: "queue.get", session: m.session };
    case "timeline.get":
      if (!hasOnlyKeys(m, ["t", "range"]) || !(TIMELINE_RANGES as readonly unknown[]).includes(m.range)) return undefined; // a malformed one maps to ref 'timeline.get' in the ws handler
      return { t: "timeline.get", range: m.range as TimelineRange };
    case "usage.today":
      if (!hasOnlyKeys(m, ["t"])) return undefined; // read-only ask: only the type, no extras (a malformed one maps to ref 'usage.today' in the ws handler)
      return { t: "usage.today" };
    case "diag.get":
      if (!hasOnlyKeys(m, ["t"])) return undefined; // read-only ask: only the type, no extras (a malformed one maps to ref 'diag' in the ws handler)
      return { t: "diag.get" };
    case "settings.set":
      if (!hasOnlyKeys(m, ["t", "key", "value"])) return undefined; // strict: no extra fields
      if (!isStr(m.key) || !isStr(m.value)) return undefined;
      if (m.key.length === 0 || m.value.length === 0) return undefined;
      if (m.value.length > MAX_SETTING_VALUE_CHARS) return undefined;
      return { t: "settings.set", key: m.key, value: m.value };
    case "push.sub":
      if (!hasOnlyKeys(m, ["t", "endpoint"])) return undefined; // strict: no extra fields
      if (m.endpoint !== undefined && !isEndpointShape(m.endpoint)) return undefined;
      return m.endpoint === undefined ? { t: "push.sub" } : { t: "push.sub", endpoint: m.endpoint };
    case "push.add":
      if (!hasOnlyKeys(m, ["t", "endpoint", "p256dh", "auth"])) return undefined;
      if (!isEndpointShape(m.endpoint) || !isP256dh(m.p256dh) || !isAuth(m.auth)) return undefined;
      return { t: "push.add", endpoint: m.endpoint, p256dh: m.p256dh, auth: m.auth };
    case "push.remove":
    case "push.test":
      if (!hasOnlyKeys(m, ["t", "endpoint"])) return undefined;
      if (!isEndpointShape(m.endpoint)) return undefined;
      return { t: m.t, endpoint: m.endpoint };
    case "tab.rename": {
      // strict keys: 'from' is allowed only when the spike Decision says ids are reused (they are not)
      if (!hasOnlyKeys(m, RENAME_NEEDS_FROM ? ["t", "session", "tab", "instance", "label", "from"] : ["t", "session", "tab", "instance", "label"])) return undefined;
      if (!isSessionName(m.session) || !isTabId(m.tab)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined; // like pane.history
      if (!isStr(m.label) || m.label.length > TAB_LABEL_RAW_MAX) return undefined; // shape and ceiling only: emptiness and the 40 cap are the handler's
      if (RENAME_NEEDS_FROM) {
        if (!isStr(m.from) || m.from.length === 0 || m.from.length > 200) return undefined;
        return { t: "tab.rename", session: m.session, tab: m.tab, instance: m.instance, label: m.label, from: m.from };
      }
      return { t: "tab.rename", session: m.session, tab: m.tab, instance: m.instance, label: m.label };
    }
    case "view":
      if (!hasOnlyKeys(m, ["t", "session", "tab"])) return undefined;
      // {} alone clears, a full validated session+tab pair sets; a half pair is malformed
      if (m.session === undefined && m.tab === undefined) return { t: "view" };
      if (m.session === undefined || m.tab === undefined) return undefined;
      if (!isSessionName(m.session) || !isTabId(m.tab)) return undefined;
      return { t: "view", session: m.session, tab: m.tab };
    case "pane.prompt":
      if (!hasOnlyKeys(m, ["t", "session", "pane", "instance", "gen", "text", "ask"])) return undefined; // strict: no extra fields
      if (!isSessionName(m.session) || !isPaneId(m.pane)) return undefined;
      if (!isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined; // like pane.history
      if (!isStr(m.gen) || !GEN_RE.test(m.gen)) return undefined;
      if (!isStr(m.text) || m.text.length > PROMPT_RAW_MAX) return undefined; // shape and raw ceiling only: emptiness and the 4000 cap are the handler's
      if (m.ask !== undefined && (!isStr(m.ask) || !/^[0-9a-f]{8}$/.test(m.ask))) return undefined; // [lc98-w1c] optional ask id for the decision event
      return { t: "pane.prompt", session: m.session, pane: m.pane, instance: m.instance, gen: m.gen, text: m.text, ...(m.ask !== undefined ? { ask: m.ask } : {}) };
    case "ideas.sub":
    case "ideas.unsub":
      if (!hasOnlyKeys(m, ["t", "session"])) return undefined;
      if (!isSessionName(m.session)) return undefined;
      return { t: m.t, session: m.session };
    case "ideas.add": {
      if (!hasOnlyKeys(m, ["t", "session", "kind", "text", "title", "priority", "task"])) return undefined;
      if (!isSessionName(m.session)) return undefined;
      if (typeof m.kind !== "string" || !(IDEA_KINDS as readonly string[]).includes(m.kind)) return undefined;
      if (!isStr(m.text) || m.text.length > IDEA_RAW_TEXT_MAX) return undefined; // shape and raw ceiling only
      const hasTitle = m.title !== undefined;
      const hasPriority = m.priority !== undefined;
      const hasTask = m.task !== undefined;
      if (hasTitle && (!isStr(m.title) || m.title.length > IDEA_RAW_TITLE_MAX)) return undefined;
      if (hasPriority && (typeof m.priority !== "string" || !(IDEA_PRIORITIES as readonly string[]).includes(m.priority))) return undefined;
      if (hasTask && (!isStr(m.task) || !IDEA_TASK_RE.test(m.task))) return undefined; // strict: a task id is not normalised
      return {
        t: "ideas.add", session: m.session, kind: m.kind, text: m.text,
        ...(hasTitle ? { title: m.title } : {}),
        ...(hasPriority ? { priority: m.priority } : {}),
        ...(hasTask ? { task: m.task } : {}),
      };
    }
    case "ideas.set": {
      if (!hasOnlyKeys(m, ["t", "session", "id", "status", "note", "text", "title", "priority", "task", "archived"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.id) || !IDEA_ID_RE.test(m.id)) return undefined;
      const hasStatus = m.status !== undefined;
      const hasNote = m.note !== undefined;
      const hasText = m.text !== undefined;
      const hasTitle = m.title !== undefined;
      const hasPriority = m.priority !== undefined;
      const hasTask = m.task !== undefined;
      const hasArchived = m.archived !== undefined;
      // EXACTLY ONE change: status (optionally with a note), note alone, text, title, priority, task or archived
      const groups = (hasStatus || hasNote ? 1 : 0) + (hasText ? 1 : 0) + (hasTitle ? 1 : 0) + (hasPriority ? 1 : 0) + (hasTask ? 1 : 0) + (hasArchived ? 1 : 0);
      if (groups !== 1) return undefined;
      if (hasStatus && (typeof m.status !== "string" || !(IDEA_STATUSES as readonly string[]).includes(m.status))) return undefined;
      if (hasNote && (!isStr(m.note) || m.note.length > IDEA_RAW_NOTE_MAX)) return undefined; // '' allowed: it clears
      if (hasText && (!isStr(m.text) || m.text.length > IDEA_RAW_TEXT_MAX)) return undefined;
      if (hasTitle && (!isStr(m.title) || m.title.length > IDEA_RAW_TITLE_MAX)) return undefined; // '' clears
      if (hasPriority && (typeof m.priority !== "string" || (m.priority !== "" && !(IDEA_PRIORITIES as readonly string[]).includes(m.priority)))) return undefined; // '' clears
      if (hasTask && (!isStr(m.task) || (m.task !== "" && !IDEA_TASK_RE.test(m.task)))) return undefined; // '' clears
      if (hasArchived && typeof m.archived !== "boolean") return undefined;
      return {
        t: "ideas.set", session: m.session, id: m.id,
        ...(hasStatus ? { status: m.status } : {}),
        ...(hasNote ? { note: m.note } : {}),
        ...(hasText ? { text: m.text } : {}),
        ...(hasTitle ? { title: m.title } : {}),
        ...(hasPriority ? { priority: m.priority } : {}),
        ...(hasTask ? { task: m.task } : {}),
        ...(hasArchived ? { archived: m.archived } : {}),
      };
    }
    case "ideas.drop":
      if (!hasOnlyKeys(m, ["t", "session", "id"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.id) || !IDEA_ID_RE.test(m.id)) return undefined;
      return { t: "ideas.drop", session: m.session, id: m.id };
    case "members.get": // [lc94-p5a]
      if (!hasOnlyKeys(m, ["t", "session"]) || !isSessionName(m.session)) return undefined;
      return { t: "members.get", session: m.session };
    case "member.add": { // [lc94-p5a]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "op", "form"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (!isMemberOp(m.op)) return undefined;
      const form = parseMemberAddForm(m.form);
      if (form === undefined) return undefined;
      return { t: "member.add", session: m.session, instance: m.instance, op: m.op, form };
    }
    case "member.edit": { // [lc94-p5b]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "op", "key", "rev", "patch"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (!isMemberOp(m.op) || !isMemberTargetKey(m.key)) return undefined;
      if (typeof m.rev !== "number" || !Number.isSafeInteger(m.rev) || m.rev < 0) return undefined;
      const patch = parseMemberEditPatch(m.patch);
      if (patch === undefined) return undefined;
      return { t: "member.edit", session: m.session, instance: m.instance, op: m.op, key: m.key, rev: m.rev, patch };
    }
    case "member.text": { // [lc94-p5b]
      if (!hasOnlyKeys(m, ["t", "session", "key"]) || !isSessionName(m.session) || !isMemberTargetKey(m.key)) return undefined;
      return { t: "member.text", session: m.session, key: m.key };
    }
    case "member.activate": { // [lc94-p5b]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "op"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128 || !isMemberOp(m.op)) return undefined;
      return { t: "member.activate", session: m.session, instance: m.instance, op: m.op };
    }
    case "member.restart": { // [lc94-p5b]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "op", "key"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128) return undefined;
      if (!isMemberOp(m.op) || !isMemberTargetKey(m.key)) return undefined;
      return { t: "member.restart", session: m.session, instance: m.instance, op: m.op, key: m.key };
    }
    case "member.check": { // [lc94-p5c]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "key"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128 || !isMemberTargetKey(m.key)) return undefined;
      return { t: "member.check", session: m.session, instance: m.instance, key: m.key };
    }
    case "member.remove": { // [lc94-p5c]
      if (!hasOnlyKeys(m, ["t", "session", "instance", "op", "key", "facts", "mode", "moveTo"])) return undefined;
      if (!isSessionName(m.session) || !isStr(m.instance) || m.instance.length === 0 || m.instance.length > 128 || !isMemberOp(m.op)) return undefined;
      if (!isMemberTargetKey(m.key)) return undefined;
      if (typeof m.facts !== "string" || !/^[0-9a-f]{64}$/.test(m.facts)) return undefined;
      if (m.mode !== "now" && m.mode !== "when_free") return undefined;
      if (m.moveTo !== undefined && (m.mode !== "now" || !isValidMemberKey(m.moveTo))) return undefined; // [lc94-r10fix P2-9]
      return { t: "member.remove", session: m.session, instance: m.instance, op: m.op, key: m.key, facts: m.facts, mode: m.mode, ...(m.moveTo !== undefined ? { moveTo: m.moveTo } : {}) };
    }
    case "member.keep": { // [lc94-p5c]
      if (!hasOnlyKeys(m, ["t", "session", "op", "key"])) return undefined;
      if (!isSessionName(m.session) || !isMemberOp(m.op) || !isMemberTargetKey(m.key)) return undefined;
      return { t: "member.keep", session: m.session, op: m.op, key: m.key };
    }
    case "team.order": { // [lc94-p5b]
      if (!hasOnlyKeys(m, ["t", "session", "rev", "sort", "order"])) return undefined;
      if (!isSessionName(m.session)) return undefined;
      if (typeof m.rev !== "number" || !Number.isSafeInteger(m.rev) || m.rev < 0) return undefined;
      if (m.sort !== "manual" && m.sort !== "name" && m.sort !== "role" && m.sort !== "activity") return undefined;
      if (!Array.isArray(m.order) || Object.keys(m.order).length !== m.order.length || m.order.length > MEMBERS_MAX) return undefined;
      const order: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < m.order.length; i++) {
        if (!Object.hasOwn(m.order, String(i))) return undefined;
        const k = m.order[i];
        if (!isValidMemberKey(k) || seen.has(k)) return undefined;
        seen.add(k); order.push(k);
      }
      return { t: "team.order", session: m.session, rev: m.rev, sort: m.sort, order };
    }
    case "templates.get": // [lc94-p7w]
      if (!hasOnlyKeys(m, ["t"])) return undefined;
      return { t: "templates.get" };
    case "template.text": // [lc94-p7w]
      if (!hasOnlyKeys(m, ["t", "id"])) return undefined;
      if (!isStr(m.id) || !TEMPLATE_ID_RE.test(m.id)) return undefined;
      return { t: "template.text", id: m.id };
    case "template.save": { // [lc94-p7w]
      if (!hasOnlyKeys(m, ["t", "op", "id", "rev", "template"])) return undefined;
      if (!isMemberOp(m.op)) return undefined;
      const hasId = Object.prototype.hasOwnProperty.call(m, "id");
      const hasRev = Object.prototype.hasOwnProperty.call(m, "rev");
      if (hasId !== hasRev) return undefined;
      if (hasId) {
        if (!isStr(m.id) || !TEMPLATE_ID_RE.test(m.id)) return undefined;
        if (typeof m.rev !== "number" || !Number.isSafeInteger(m.rev) || m.rev < 1) return undefined;
      }
      const template = parseTemplateInput(m.template);
      if (template === undefined) return undefined;
      return { t: "template.save", op: m.op, ...(hasId ? { id: m.id as string, rev: m.rev as number } : {}), template };
    }
    case "template.delete": // [lc94-p7w]
      if (!hasOnlyKeys(m, ["t", "id", "rev"])) return undefined;
      if (!isStr(m.id) || !TEMPLATE_ID_RE.test(m.id)) return undefined;
      if (typeof m.rev !== "number" || !Number.isSafeInteger(m.rev) || m.rev < 1) return undefined;
      return { t: "template.delete", id: m.id, rev: m.rev };
    default:
      return undefined;
  }
}
