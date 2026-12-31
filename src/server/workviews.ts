// lc98-w4c: pure read model behind work.missions, work.mission, work.assignment,
// work.deliverables and work.members. No fs, ws or herdr; clock and hasher are injected.
import { createHash } from "node:crypto";
import type { Assign, Ask } from "../shared/queue.ts";
import { TASK_RE, TIME_MAX, isClosed } from "../shared/queue.ts";
import { ASK_MAX_AGE_MS, liveAsks } from "../shared/queueview.ts";
import { isMission, isOption, isAssignFrom, isDeliverFile, parseProgressBody, type DeliverFile } from "../shared/queueassign.ts";
import {
  isValidAvatarId, isValidMemberKey, isValidMemberName, isValidRoleLabel, type AvatarId, type MemberAccess, type MemberState,
} from "../shared/members.ts";
import { fixedPerson } from "../shared/people.ts";
import { isSessionName } from "./ids.ts";
import { briefSection, reviewName, safeTitle } from "./workbrief.ts";
import { buildProgressMap, type ProgressMap } from "./queuehistory.ts";
import {
  WORK_ASSIGN_ID_RE, WORK_ID_RE, WORK_SHA_RE, WORK_TITLE_MAX, WORK_OBJECTIVE_MAX, WORK_CRITERIA_MAX, WORK_CRITERION_MAX,
  WORK_IDEAS_MAX, WORK_LABELS_MAX, chainsOf, normalizeWorkText, parseWorkLine, encodeWorkEvent, revisionDigestInput,
  revisionsOf, type WorkEvent, type WorkFoldResult, type WorkReview, type WorkRevision,
} from "../shared/work.ts";
import {
  blockerOf, groupState, missionProgress, missionStatus, objectiveGroupOf, workState,
  type AgentStatus, type MissionProgress, type MissionStatusName, type QueueReason,
  type WorkStateName, type WorkStateResult,
} from "../shared/workstate.ts";
import {
  WORK_ANSWER_MAX_BYTES, WORK_ASSIGNMENTS_MAX, WORK_ASK_TEXT_MAX, WORK_DECISION_RESULTS_MAX, WORK_DELIVERABLES_MAX, WORK_MEMBERS_MAX,
  WORK_META_MAX, WORK_MISSIONS_MAX, WORK_OPTION_MAX, WORK_SENTENCE_MAX, WORK_BRIEFS_MAX, WORK_HREF_MAX,
  WORK_TEXT_MAX, type WorkAssignmentView, type WorkBlockerView, type WorkBriefVersion, type WorkChainItem,
  type WorkConversationLink, type WorkDecisionView, type WorkDeliverableFilter,
  type WorkDeliverableLink, type WorkDeliverableSummary, type WorkFileInfo, type WorkFileType, type WorkHistoryEntry,
  type WorkDecisionsOk, type WorkDecisionResult, type WorkMembersMsg, type WorkMessageView, type WorkMissionCard, type WorkMissionDetail, type WorkParticipant,
  type WorkPartView, type WorkPerson, type WorkReviewEntry, type WorkRevisionView, type WorkServerMsg,
} from "../shared/workproto.ts";
import type { NeedsRow } from "../shared/protocol.ts";
import type { FeedEntry } from "../shared/teamfeed.ts";
import { FEED_WINDOW_MS } from "../shared/teamfeed.ts";
import { BRIEF_MAX_BYTES } from "../shared/queue.ts";

export interface WorkObserved {
  sent?: boolean;
  progress?: import("../shared/workstate.ts").ObservedFacts["progress"];
  progressAt?: number;
  workedAt?: number;
  status?: AgentStatus | string;
  agentStatus?: AgentStatus | string;
  idleSince?: number;
  idle?: boolean;
  offline?: boolean;
  queueReason?: QueueReason | null;
  wait?: boolean;
  held?: boolean;
  responsibility?: string;
}
export interface WorkLeadInput {
  name: string;
  avatar: AvatarId;
  working?: boolean;
}
export interface WorkTeamMemberInput {
  key: string;
  name: string;
  role: string;
  avatar: AvatarId;
  access: MemberAccess;
  state: MemberState;
  foreign?: true;
  busy?: boolean;
  offline?: boolean;
  availability?: "free" | "busy" | "offline" | "unknown";
}
export interface WorkTeamFormerInput {
  key: string;
  name: string;
  role: string;
  avatar: AvatarId;
}
export interface WorkTeamInput {
  lead?: WorkLeadInput | null;
  members?: readonly WorkTeamMemberInput[];
  former?: readonly WorkTeamFormerInput[];
  /** The team record's project dir: automatic reviews only start for this dir. */
  dir?: string;
  container?: boolean;
}
export interface WorkQueueFold {
  assigns: readonly Assign[];
  asks?: readonly Ask[] | ReadonlyMap<string, Ask>;
}
export interface WorkViewsInput {
  session: string;
  fold: WorkQueueFold;
  work: WorkFoldResult;
  team?: WorkTeamInput | null;
  observed?: ReadonlyMap<string, WorkObserved> | Readonly<Record<string, WorkObserved>>;
  incomplete?: boolean;
  now: number;
  hash?: (input: string) => string;
  workEvents?: readonly WorkEvent[];
  /** [lc98-w4e] per-file facts from the blob store: content type (same rule as the download route) and availability. */
  /** `head`: the type is enough, from the first bytes (a filter over all files); else the whole file is proven. */
  fileMeta?: (file: DeliverFile, head?: true) => { type?: WorkFileType; available?: boolean } | undefined;
  /** [lc98-x7] latest brief text of an assignment id (stored blob, never the project file). */
  briefOf?: (assignmentId: string) => string | undefined;
  /** [lc98-x8 r12-7] cached parsed brief sections of an assignment id. */
  briefFieldsOf?: (assignmentId: string) => BriefFields | undefined;
  /** [lc98-x7] team feed entries for the session (already scanned, bounded). */
  feed?: readonly FeedEntry[];
  /** [lc98-x7] raw queue log lines for progress history rows (fallback when progressBy is absent). */
  queueTexts?: readonly string[];
  /** [lc98-x8 r12-7/af1] progress events as the history reader holds them. */
  progressBy?: ProgressMap;
  /** [lc98-x8 V1] team address prefix (`<prefix>.<key>`), defaults to the session name. */
  prefix?: string;
  /** [lc98-x13 9] the herdr-queue command agents run is missing (false = refuse assignments). */
  hasQueueCli?: boolean;
  /** [lc98-x7] conversation link for a member key, when the session tree has its pane. */
  conversationHref?: (key: string) => string | undefined;
  /** [lc98-x7] role key for a pane id (team feed fromPane/toPane -> member). */
  paneKey?: (pane: string) => string | undefined;
  /** [w114e39fb-b8b] assistant label for an outside request id (never agent text; validated by the caller). */
  extLabel?: (requestId: string) => string | undefined;
  /** [lc113-a2] false = the recorded lead pane did not match the tree (asks are not live). */
  leadKnown?: boolean;
}
export interface WorkDeliverablesQuery {
  before?: number;
  mission?: string;
  assignment?: string;
  member?: string;
  state?: WorkDeliverableFilter;
  type?: WorkFileType;
  q?: string;
}

type MissionsAnswer = Extract<WorkServerMsg, { t: "work.missions" }>;
type MissionAnswer = Extract<WorkServerMsg, { t: "work.mission" }>;
type AssignmentAnswer = Extract<WorkServerMsg, { t: "work.assignment" }>;
type DeliverablesAnswer = Extract<WorkServerMsg, { t: "work.deliverables" }>;

const NOTICE_INCOMPLETE = "Some older records could not be read.";
const EMPTY_WORK: WorkFoldResult = { missions: [], requests: [], briefs: [], reviews: [], decisions: [], skipped: 0 };
const encoder = new TextEncoder();
const bytesOf = (o: unknown): number => encoder.encode(JSON.stringify(o)).length;

const isTs = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= TIME_MAX;
const tsOf = (v: unknown, fallback = 0): number => isTs(v) ? v : fallback;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

const wellFormed = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
};
const makeWellFormed = (s: string): string => {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) { out += s[i]! + s[i + 1]!; i++; }
      else out += "\ufffd";
    } else if (c >= 0xdc00 && c <= 0xdfff) out += "\ufffd";
    else out += s[i]!;
  }
  return out;
};
const trimWellFormed = (s: string, max: number): string => {
  if (s.length <= max) return s;
  let cut = s.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
};
const SEPARATORS = /[\n\r\t\u2028\u2029]/g;
const STRIP = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const SPACES = /\s+/g;
const normalizeCore = (raw: string): string =>
  makeWellFormed(raw).replace(SEPARATORS, " ").replace(STRIP, "").replace(SPACES, " ").trim();

/** Normalised one-line view text (exactText in workproto) or undefined. */
const lineText = (raw: unknown, max: number): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const direct = normalizeWorkText(raw, max);
  if (direct !== undefined) return direct;
  let core = normalizeCore(raw);
  if (core.length === 0) return undefined;
  if (core.length > max) core = normalizeCore(trimWellFormed(core, max));
  if (core.length < 1 || core.length > max) return undefined;
  return normalizeWorkText(core, max) === core ? core : normalizeWorkText(core, max);
};

const bodyOk = (raw: unknown, max: number, allowEmpty = true): string | undefined => {
  if (typeof raw !== "string" || raw.length > max || !wellFormed(raw)) return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(raw)) return undefined;
  if (!allowEmpty && raw.trim().length === 0) return undefined;
  return raw;
};
const cleanBody = (raw: unknown, max: number, allowEmpty = true): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const ok = bodyOk(raw, max, allowEmpty);
  if (ok !== undefined) return ok;
  const fixed = makeWellFormed(raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .slice(0, max);
  const body = trimWellFormed(fixed, max);
  return bodyOk(body, max, allowEmpty);
};

const validAvatar = (v: unknown): AvatarId => isValidAvatarId(v) ? v : "slate";

const obsMap = (input: WorkViewsInput): ReadonlyMap<string, WorkObserved> => {
  const o = input.observed;
  if (o instanceof Map) return o;
  const m = new Map<string, WorkObserved>();
  if (o !== undefined && o !== null && typeof o === "object") {
    for (const [k, v] of Object.entries(o)) m.set(k, v);
  }
  return m;
};
const obsOf = (m: ReadonlyMap<string, WorkObserved>, id: string): WorkObserved | undefined => m.get(id);

const defaultHash = (s: string): string => createHash("sha256").update(s).digest("hex");

interface PersonInfo { person: WorkPerson; role: string; former: boolean }
const fixedInfo = (key: string): PersonInfo | undefined => {
  const p = fixedPerson(key);
  return p === undefined ? undefined : { person: { name: p.name, avatar: p.avatar }, role: p.role, former: false };
};

const personInfo = (key: string, team: WorkTeamInput | null | undefined): PersonInfo => {
  const k = typeof key === "string" ? key : "";
  if (k === "lead") {
    const l = team?.lead;
    const name = lineText(l?.name, 64) ?? lineText(fixedPerson("lead")?.name, 64) ?? "Lead";
    const avatar = validAvatar(l?.avatar ?? fixedPerson("lead")?.avatar);
    return { person: { name, avatar }, role: "Team lead", former: false };
  }
  if (team !== undefined && team !== null) {
    const m = (team.members ?? []).find((x) => x.key === k);
    if (m !== undefined) {
      const fx = fixedInfo(k);
      const name = lineText(m.name, 64) ?? lineText(k, 64) ?? fx?.person.name ?? "Member";
      const role = lineText(m.role, 60) ?? fx?.role ?? "Teammate";
      return { person: { name, avatar: validAvatar(m.avatar) }, role, former: false };
    }
    const former = (team.former ?? []).filter((x) => x.key === k).at(-1);
    if (former !== undefined) {
      const fx = fixedInfo(k);
      const name = lineText(former.name, 64) ?? lineText(k, 64) ?? fx?.person.name ?? "Member";
      const role = lineText(former.role, 60) ?? fx?.role ?? "Teammate";
      return { person: { name, avatar: validAvatar(former.avatar) }, role, former: true };
    }
  }
  const fx = fixedInfo(k);
  if (fx !== undefined) return fx;
  return {
    person: { name: lineText(k, 64) ?? "Member", avatar: "slate" },
    role: lineText(k, 60) ?? "Teammate",
    former: false,
  };
};

const assignTitle = (a: Pick<Assign, "title" | "task">): string => {
  const raw = typeof a.title === "string" ? a.title : "";
  const task = typeof a.task === "string" ? a.task : "";
  return safeTitle(raw) || safeTitle(task) || "Untitled";
};
const assignTs = (a: Assign): number => tsOf(a.ts, 0);

const newestOf = (list: readonly Assign[]): Assign => {
  const revised = new Set<string>();
  for (const x of list) if (x.revises !== undefined) revised.add(x.revises);
  const leaves = list.filter((x) => !revised.has(x.id));
  const pool = leaves.length > 0 ? leaves : list;
  return pool.reduce((best, x) => (assignTs(x) >= assignTs(best) ? x : best));
};

interface ChainInfo {
  root: string;
  /** task/rework/revises assignments, never kind:review */
  tasks: Assign[];
  /** kind:review assignments belonging to this chain */
  reviews: Assign[];
  /** tasks + reviews, for workState */
  all: Assign[];
  current: Assign;
  reviewOnly: boolean;
}
interface Ctx {
  input: WorkViewsInput;
  assigns: Assign[];
  work: WorkFoldResult;
  team: WorkTeamInput | null | undefined;
  now: number;
  obs: ReadonlyMap<string, WorkObserved>;
  hash: (s: string) => string;
  digestOf: (r: WorkRevision) => string;
  chains: ChainInfo[];
  chainById: Map<string, ChainInfo>;
  stateCache: Map<string, WorkStateResult>;
  facts: WorkIndex;
  // [af2] a row looks up its own, never all of history
  byId: Map<string, Assign>;
  byTask: Map<string, Assign>; // the first of each task
  children: Map<string, Assign[]>; // parent -> parts
  deliverables?: DeliverableItem[];
}

/** [af2] The work log's records by assignment: what stateOf and the views ask, without reading the whole log each time. */
export interface WorkIndex {
  owned: ReadonlySet<string>; // planned in an owner request
  /** The reviews of these assignments, in log order. */
  reviewsOf(ids: Iterable<string>): WorkFoldResult["reviews"];
  /** What workState needs of the log for one chain. */
  factsOf(chain: readonly Assign[], root: string): { reviews: WorkFoldResult["reviews"]; ownerRequestIds: string[] };
}
export function workIndex(work: WorkFoldResult): WorkIndex {
  const owned = new Set<string>();
  for (const r of work.requests) for (const id of r.planned) owned.add(id);
  const at = new Map<string, number[]>();
  work.reviews.forEach((r, i) => { const list = at.get(r.a); if (list === undefined) at.set(r.a, [i]); else list.push(i); });
  const reviewsOf = (ids: Iterable<string>): WorkFoldResult["reviews"] => {
    const found: number[] = [];
    for (const id of new Set(ids)) found.push(...(at.get(id) ?? []));
    return found.sort((x, y) => x - y).map((i) => work.reviews[i]!);
  };
  return {
    owned, reviewsOf,
    factsOf: (chain, root) => {
      const ids = [root];
      const ownerRequestIds: string[] = [];
      for (const a of chain) {
        ids.push(a.id);
        if (a.revises !== undefined) ids.push(a.revises);
        if (owned.has(a.id)) ownerRequestIds.push(a.id);
        if (a.entryId !== undefined && owned.has(a.entryId)) ownerRequestIds.push(a.entryId);
      }
      return { reviews: reviewsOf(ids), ownerRequestIds };
    },
  };
}

function buildCtx(input: WorkViewsInput): Ctx {
  if (!isSessionName(input.session)) throw new Error("bad session");
  const assigns = Array.isArray(input.fold?.assigns) ? input.fold.assigns.slice() : [];
  const work = input.work ?? EMPTY_WORK;
  const obs = obsMap(input);
  const now = tsOf(input.now, 0);
  const fallbackHash = defaultHash;
  const hash = (s: string): string => {
    const out = input.hash !== undefined ? input.hash(s) : fallbackHash(s);
    return typeof out === "string" && WORK_SHA_RE.test(out) ? out : fallbackHash(s);
  };
  const digestOf = (r: WorkRevision): string => hash(revisionDigestInput(r));

  const base = chainsOf(assigns);
  const chains: ChainInfo[] = [];
  for (const c of base) {
    const tasks = c.assignments.filter((a) => a.kind !== "review");
    const reviews = c.assignments.filter((a) => a.kind === "review");
    if (tasks.length === 0 && reviews.length === 0) continue;
    const reviewOnly = tasks.length === 0;
    const current = reviewOnly ? newestOf(reviews) : newestOf(tasks);
    chains.push({ root: c.root, tasks, reviews, all: [...tasks, ...reviews], current, reviewOnly });
  }
  const chainById = new Map<string, ChainInfo>();
  const taskLookup = new Map<string, ChainInfo>();
  for (const ch of chains) {
    for (const a of ch.all) chainById.set(a.id, ch);
    if (!ch.reviewOnly) {
      for (const a of ch.tasks) {
        if (!taskLookup.has(a.task)) taskLookup.set(a.task, ch);
        if (!taskLookup.has(a.id)) taskLookup.set(a.id, ch);
      }
      if (!taskLookup.has(ch.root)) taskLookup.set(ch.root, ch);
    }
  }
  // Attach review-only chains to the chain they name with `parent` (task or assignment id).
  const kept: ChainInfo[] = [];
  for (const ch of chains) {
    if (!ch.reviewOnly) { kept.push(ch); continue; }
    let target: ChainInfo | undefined;
    for (const r of ch.reviews) {
      if (r.parent !== undefined) target = taskLookup.get(r.parent);
      if (target !== undefined) break;
    }
    if (target !== undefined) {
      target.reviews.push(...ch.reviews);
      target.all = [...target.tasks, ...target.reviews];
      for (const r of ch.reviews) chainById.set(r.id, target);
    } else {
      kept.push(ch);
    }
  }
  chains.length = 0;
  chains.push(...kept);

  const stateCache = new Map<string, WorkStateResult>();
  const byId = new Map<string, Assign>();
  const byTask = new Map<string, Assign>();
  const children = new Map<string, Assign[]>();
  for (const a of assigns) {
    if (!byId.has(a.id)) byId.set(a.id, a);
    if (!byTask.has(a.task)) byTask.set(a.task, a);
    if (a.parent === undefined) continue;
    const list = children.get(a.parent);
    if (list === undefined) children.set(a.parent, [a]);
    else list.push(a);
  }
  const ctx: Ctx = {
    input, assigns, work, team: input.team, now, obs, hash, digestOf, chains, chainById, stateCache,
    facts: workIndex(work), byId, byTask, children,
  };
  return ctx;
}

const openPartsOf = (ctx: Ctx, a: Assign): number => {
  if (a.worker !== "lead" || a.kind !== "task") return 0;
  let n = 0;
  for (const x of ctx.children.get(a.task) ?? []) {
    if (x.id !== a.id && x.dir === a.dir && x.dropped !== true && !isClosed(x)) n++;
  }
  return n;
};

const stateOf = (ctx: Ctx, ch: ChainInfo): WorkStateResult => {
  const cached = ctx.stateCache.get(ch.root + ":" + ch.current.id);
  if (cached !== undefined) return cached;
  const cur = ch.current;
  const o = obsOf(ctx.obs, cur.id);
  const revs = ch.tasks.length > 0 ? revisionsOf(ch.tasks) : [];
  const newest = revs.at(-1);
  const newestDigest = newest !== undefined ? ctx.digestOf(newest) : undefined;
  const progress = o?.progress !== undefined ? o.progress : cur.progress;
  const raw = workState({
    assignment: cur,
    chain: ch.all.length > 0 ? ch.all : [cur],
    ...ctx.facts.factsOf(ch.all.length > 0 ? ch.all : [cur], ch.root),
    now: ctx.now,
    ...(o?.sent !== undefined ? { sent: o.sent } : {}),
    ...(progress !== undefined ? { progress: progress as unknown as import("../shared/workstate.ts").ObservedFacts["progress"] } : {}),
    ...(o?.progressAt !== undefined ? { progressAt: o.progressAt } : {}),
    ...(o?.workedAt !== undefined ? { workedAt: o.workedAt } : {}),
    ...(o?.status !== undefined ? { status: o.status } : {}),
    ...(o?.agentStatus !== undefined ? { agentStatus: o.agentStatus } : {}),
    ...(o?.idleSince !== undefined ? { idleSince: o.idleSince } : {}),
    ...(o?.offline === true ? { offline: true } : {}),
    ...(o?.queueReason !== undefined ? { queueReason: o.queueReason } : {}),
    ...(newestDigest !== undefined ? { newestDigest } : {}),
  });
  // [lc98-x13 1] an idle lead that still has open parts is coordinating, not without a result
  const result: WorkStateResult = raw.state === "no_result" && o?.offline !== true && openPartsOf(ctx, cur) > 0
    ? { ...raw, state: "working" }
    : raw;
  ctx.stateCache.set(ch.root + ":" + ch.current.id, result);
  return result;
};

/** What the agent API knows about one assignment (agentapi's RequestWorkFacts). */
export interface AssignmentFacts {
  state: WorkStateName;
  recorded?: true;
  openQuestion?: true;
  stopReported?: true;
  progress: { partsDone: number; partsTotal: number } | null;
  updatedAt?: number;
}

/** [w114e39fb-b10] One assignment by its id: the views' own state of its chain, and what was recorded for it (A8).
 *  undefined = no assignment with that id. */
export function assignmentFacts(
  input: WorkViewsInput, id: string, observe?: (current: Assign) => ReadonlyMap<string, WorkObserved>,
): AssignmentFacts | undefined {
  const ctx = buildCtx(input);
  const ch = ctx.chainById.get(id) ?? ctx.assigns.filter((a) => a.entryId === id).map((a) => ctx.chainById.get(a.id))[0];
  if (ch === undefined) return undefined;
  const cur = ch.current;
  if (observe !== undefined) ctx.obs = observe(cur);
  const named = new Set(ch.tasks.flatMap((a) => [a.task, a.id]));
  const parts = ctx.assigns.filter((a) =>
    a.parent !== undefined && named.has(a.parent) && a.kind !== "review" && a.dir === cur.dir && !ch.all.includes(a));
  const revised = new Set(parts.map((a) => a.revises));
  const counted = parts.filter((a) =>
    !revised.has(a.id) && a.dropped !== true && a.cancelFinal !== true && !(a.cancelTs !== undefined && a.doneAt !== undefined));
  const asks = input.fold.asks === undefined ? [] : [...input.fold.asks.values()];
  const openQuestion = asks.some((ask) => ask.task !== undefined && named.has(ask.task));
  // a "sent" line is not evidence: it is written before the typing (A8)
  const recorded = openQuestion || parts.length > 0 || ch.tasks.some((a) => a.doneAt !== undefined || a.progress !== undefined);
  return {
    state: stateOf(ctx, ch).state,
    ...(recorded ? { recorded: true as const } : {}),
    ...(openQuestion ? { openQuestion: true as const } : {}),
    ...(cur.cancelTs !== undefined && cur.doneAt !== undefined ? { stopReported: true as const } : {}),
    progress: counted.length === 0 ? null : { partsDone: counted.filter((a) => a.doneAt !== undefined).length, partsTotal: counted.length },
    ...(cur.progress !== undefined ? { updatedAt: cur.progress.at } : {}),
  };
}

const chainMissionId = (ch: ChainInfo): string | undefined => {
  for (const a of [...ch.tasks].reverse()) {
    if (a.mission !== undefined && WORK_ID_RE.test(a.mission)) return a.mission;
  }
  return undefined;
};

const missionChains = (ctx: Ctx, missionId: string): ChainInfo[] =>
  ctx.chains.filter((ch) => !ch.reviewOnly && ch.tasks.some((a) => a.mission === missionId));

const missionAssigns = (ctx: Ctx, missionId: string): Assign[] =>
  ctx.assigns.filter((a) => a.mission === missionId);

const stateMapOf = (ctx: Ctx, chains: readonly ChainInfo[]): Map<string, WorkStateName> => {
  const map = new Map<string, WorkStateName>();
  for (const ch of chains) {
    const st = stateOf(ctx, ch).state;
    for (const a of ch.tasks) map.set(a.id, st);
  }
  return map;
};

// --- asks and decisions ----------------------------------------------------------------

const openAsks = (ctx: Ctx): Ask[] => {
  const raw = ctx.input.fold?.asks;
  if (raw === undefined) return [];
  const list = raw instanceof Map ? [...raw.values()] : Array.isArray(raw) ? raw.slice() : [];
  const out: Ask[] = [];
  for (const a of list) {
    if (a === null || typeof a !== "object") continue;
    if (typeof a.id !== "string" || !WORK_ASSIGN_ID_RE.test(a.id)) continue;
    if (!isTs(a.ts)) continue;
    out.push(a);
  }
  return out;
};

const decisionView = (ctx: Ctx, ask: Ask): WorkDecisionView | undefined => {
  const text = lineText(ask.text, WORK_ASK_TEXT_MAX);
  if (text === undefined) return undefined;
  const options: string[] = [];
  if (Array.isArray(ask.options)) {
    for (const x of ask.options) {
      if (isOption(x) && !options.includes(x) && options.length < WORK_OPTION_MAX) options.push(x);
    }
  }
  const out: WorkDecisionView = { id: ask.id, text, options, ts: ask.ts };
  let answered: { ts: number; text: string } | undefined;
  for (const d of ctx.work.decisions) {
    if (d.ask !== ask.id) continue;
    const t = lineText(d.text, 200);
    if (t === undefined) continue;
    if (answered === undefined || d.ts >= answered.ts) answered = { ts: d.ts, text: t };
  }
  if (answered !== undefined) out.answered = answered.text;
  return out;
};

const asksForTasks = (ctx: Ctx, tasks: ReadonlySet<string>): { ask: Ask; view: WorkDecisionView }[] => {
  const out: { ask: Ask; view: WorkDecisionView }[] = [];
  const seen = new Set<string>();
  for (const ask of openAsks(ctx)) {
    if (ask.task === undefined || !tasks.has(ask.task)) continue;
    if (seen.has(ask.id)) continue;
    const view = decisionView(ctx, ask);
    if (view === undefined) continue;
    if (view.answered === undefined && ctx.now - ask.ts > ASK_MAX_AGE_MS) continue; // [lc113-wholefix] same 72 h end as the Room
    seen.add(ask.id);
    out.push({ ask, view });
  }
  out.sort((a, b) => a.ask.ts - b.ask.ts || (a.ask.id < b.ask.id ? -1 : a.ask.id > b.ask.id ? 1 : 0));
  return out;
};

// --- deliverable items (shared by mission counts, mission detail and work.deliverables) --

interface DeliverableItem {
  chain: ChainInfo;
  revision: WorkRevision;
  summary: WorkDeliverableSummary;
  reviewState: WorkDeliverableFilter;
  missionTitle?: string;
}

const FILE_TYPES: readonly string[] = ["markdown", "text", "code", "diff", "image", "pdf", "binary"];
const metaOf = (ctx: Ctx, f: DeliverFile, head?: true): { type?: WorkFileType; available?: boolean } | undefined => {
  try { return ctx.input.fileMeta?.(f, head); } catch { return undefined; }
};
const sanitizeFiles = (ctx: Ctx, files: readonly (DeliverFile | { name?: unknown; sha?: unknown; size?: unknown; late?: unknown })[] | undefined): WorkFileInfo[] => {
  const out: WorkFileInfo[] = [];
  if (!Array.isArray(files)) return out;
  for (const f of files) {
    if (typeof f !== "object" || f === null) continue;
    const raw = f as { name?: unknown; sha?: unknown; size?: unknown; late?: unknown };
    const late = isTs(raw.late) ? raw.late : undefined;
    const base = late === undefined ? f : { name: raw.name, sha: raw.sha, size: raw.size };
    if (!isDeliverFile(base)) continue;
    const item: WorkFileInfo = { name: base.name, sha: base.sha, size: base.size };
    if (late !== undefined) item.late = late;
    out.push(item);
    if (out.length >= 100) break;
  }
  return out;
};

const typeOfFile = (ctx: Ctx, f: WorkFileInfo): WorkFileType => {
  const meta = metaOf(ctx, f, true);
  if (meta?.type !== undefined && FILE_TYPES.includes(meta.type)) return meta.type;
  return fileTypeFromName(f.name);
};

/** [lc98-x4] blob classification is applied only to files on the returned page. */
const classifyFiles = (ctx: Ctx, files: WorkFileInfo[]): void => {
  for (const f of files) {
    const meta = metaOf(ctx, f);
    if (meta === undefined || meta === null) continue;
    if (meta.type !== undefined && FILE_TYPES.includes(meta.type)) f.type = meta.type;
    if (meta.available === false) f.available = false;
  }
};

/** Fallback name rule for a type filter when the caller gave no content metadata (matches the web helper). */
const fileTypeFromName = (name: string): WorkFileType => {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  const ext = m === null ? "" : m[1]!.toLowerCase();
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "diff" || ext === "patch") return "diff";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].includes(ext)) return "image";
  if (["txt", "log", "csv", "tsv"].includes(ext)) return "text";
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "html", "htm", "xml", "svg", "css", "sh", "bash", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "cs", "php", "sql", "yml", "yaml", "toml", "ini"].includes(ext)) return "code";
  return "binary";
};

const reviewEntries = (ctx: Ctx, chain: ChainInfo): WorkReviewEntry[] => {
  const out: WorkReviewEntry[] = [];
  for (const r of ctx.facts.reviewsOf([chain.root, ...chain.tasks.map((a) => a.id)])) {
    if (!isInt(r.rev, 1, 1_000_000) || (r.verdict !== "approved" && r.verdict !== "changes") || !isTs(r.ts)) continue;
    if (typeof r.digest !== "string" || !WORK_SHA_RE.test(r.digest)) continue;
    const by = lineText(personInfo("lead", ctx.team).person.name, 64);
    if (by === undefined) continue;
    const note = r.note !== undefined ? bodyOk(r.note, 4000) : undefined;
    out.push({
      rev: r.rev, verdict: r.verdict, by, owner: true, ts: r.ts, ...(note !== undefined ? { note } : {}), digest: r.digest,
    });
    if (out.length >= 200) break;
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
};

const isRunningState = (s: WorkStateName): boolean =>
  s === "queued" || s === "open" || s === "delivered" || s === "working" || s === "no_result" || s === "stopping";

// [lc98-x7] brief sections as row fields (text belongs in the row, not only the dialog).
export interface BriefFields { text?: string; expect?: string; extra?: string; responsibility?: string }
export const parseBriefFields = (raw: unknown): BriefFields => {
  if (typeof raw !== "string") return {};
  const out: BriefFields = {};
  const text = briefSection(raw, "Objective");
  if (text !== undefined) { const v = cleanBody(text, WORK_TEXT_MAX, false); if (v !== undefined) out.text = v; }
  const expect = briefSection(raw, "Expected outcome");
  if (expect !== undefined) { const v = cleanBody(expect, WORK_TEXT_MAX, false); if (v !== undefined) out.expect = v; }
  const extra = briefSection(raw, "Additional instructions");
  if (extra !== undefined) { const v = cleanBody(extra, WORK_TEXT_MAX, false); if (v !== undefined) out.extra = v; }
  const resp = briefSection(raw, "Your responsibility");
  if (resp !== undefined) { const v = cleanBody(resp, 4000, false); if (v !== undefined) out.responsibility = v; }
  return out;
};
const briefFieldsFor = (ctx: Ctx, a: Assign): BriefFields => {
  for (const id of [a.id, a.entryId]) {
    if (typeof id !== "string") continue;
    let f: BriefFields | undefined;
    try {
      if (ctx.input.briefFieldsOf !== undefined) f = ctx.input.briefFieldsOf(id);
      else f = parseBriefFields(ctx.input.briefOf?.(id));
    } catch { f = undefined; }
    if (f !== undefined && (f.text !== undefined || f.expect !== undefined || f.extra !== undefined || f.responsibility !== undefined)) return f;
  }
  return {};
};
const chainBriefFields = (ctx: Ctx, ch: ChainInfo): BriefFields => {
  const order = ch.reviewOnly ? [...ch.reviews].reverse() : [...ch.tasks].reverse();
  for (const a of order) {
    const f = briefFieldsFor(ctx, a);
    if (f.text !== undefined || f.expect !== undefined || f.extra !== undefined || f.responsibility !== undefined) return f;
  }
  return {};
};

/** [lc98-x7 R37/N3] the newest revision has no review assignment and no recorded verdict for its digest.
 *  Only chains that request an independent review can be "not reviewed"; a later revision of a reworked
 *  assignment has no automatic review (one per done). */
const notReviewedOf = (ctx: Ctx, ch: ChainInfo): boolean => {
  if (ch.reviewOnly || ch.tasks.length === 0) return false;
  const tasks = [...ch.tasks].sort((a, b) => assignTs(a) - assignTs(b));
  if (!tasks.some((x) => x.review !== undefined)) return false;
  const revs = revisionsOf(tasks);
  const newest = revs.at(-1);
  if (newest === undefined) return false;
  const newestTask = tasks.find((x) => x.id === newest.assignmentId) ?? ch.current;
  if (newestTask.doneAt === undefined || newestTask.dropped === true || newestTask.cancelTs !== undefined) return false;
  const rootTask = tasks[0]!.task;
  if (!TASK_RE.test(rootTask)) return false;
  let reviewTask: string;
  try { reviewTask = reviewName(rootTask, newest.rev); } catch { return false; }
  const rootTs = isTs(newest.at) ? newest.at : 0;
  if (ch.reviews.some((r) => r.task === reviewTask)) return false;
  if (ch.reviews.some((r) => r.parent === rootTask && isTs(r.ts) && r.ts >= rootTs)) return false;
  const digest = ctx.digestOf(newest);
  if (ctx.facts.reviewsOf([ch.root, ...tasks.map((x) => x.id)]).some((r) => r.rev === newest.rev && r.digest === digest)) return false;
  return true;
};

/** [lc98-x7 R97/R65/design 4.6] last 24 h team-feed messages between the assignment's participants,
 *  else one conversation link per worker (when the tree gives a pane). */
const rowTalk = (ctx: Ctx, kept: readonly ChainInfo[], open: boolean, withMessages = true): { messages: WorkMessageView[]; conversations: WorkConversationLink[] } => {
  const all: Assign[] = [];
  for (const ch of kept) {
    for (const a of ch.tasks) all.push(a);
    for (const r of ch.reviews) all.push(r);
  }
  const participants = new Set<string>();
  participants.add("lead");
  const workerOrder: string[] = [];
  const addWorker = (w: unknown): void => {
    if (typeof w !== "string" || w === "" || !isAssignFrom(w)) return;
    participants.add(w);
    if (!workerOrder.includes(w)) workerOrder.push(w);
  };
  for (const a of all) {
    addWorker(a.worker);
    if (a.kind !== "review" && typeof a.from === "string" && a.from !== "lead") addWorker(a.from);
  }
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const a of all) {
    for (const t of [a.ts, a.sentAt, a.doneAt, a.cancelTs]) if (isTs(t)) { if (t < start) start = t; if (t > end) end = t; }
  }
  if (!Number.isFinite(start)) start = ctx.now;
  const cutoff = ctx.now - FEED_WINDOW_MS;
  const old = !open && end < cutoff;
  const endAt = open ? Math.max(end, ctx.now) : end;
  const sessionName = ctx.input.session;
  const prefix = typeof ctx.input.prefix === "string" && ctx.input.prefix !== "" ? ctx.input.prefix : sessionName;
  const resolve = (raw: unknown, pane: unknown): string | undefined => {
    if (typeof pane === "string" && pane !== "") {
      let pk: string | undefined;
      try { pk = ctx.input.paneKey?.(pane); } catch { pk = undefined; }
      if (typeof pk === "string" && participants.has(pk)) return pk;
      // [lc98-x8 V5] a named pane that no longer matches this team's pane proves nothing; never fall back to a name
      return undefined;
    }
    if (typeof raw !== "string" || raw === "") return undefined;
    // [lc98-x8 V1] only exact own-session/team-prefix addresses prove a participant; no suffix, bare key or display name
    for (const k of participants) {
      if (raw === `${sessionName}.${k}` || raw === `${prefix}.${k}`) return k;
    }
    return undefined;
  };
  const messages: WorkMessageView[] = [];
  const seen = new Set<string>();
  if (withMessages && !old && Array.isArray(ctx.input.feed)) {
    for (const e of ctx.input.feed) {
      if (e === null || typeof e !== "object" || typeof e.at !== "number" || !Number.isFinite(e.at)) continue;
      if (e.state === "unconfirmed") continue;
      if (e.at < cutoff || e.at < start || e.at > endAt) continue;
      const fk = resolve(e.from, e.fromPane);
      const tk = resolve(e.to, e.toPane);
      if (fk === undefined || tk === undefined || !participants.has(fk) || !participants.has(tk)) continue;
      const from = lineText(personInfo(fk, ctx.team).person.name, 64);
      const to = lineText(personInfo(tk, ctx.team).person.name, 64);
      const text = cleanBody(e.text, 4000, false);
      if (from === undefined || to === undefined || text === undefined || !isTs(e.at)) continue;
      const key = `${from}\0${to}\0${e.at}\0${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      messages.push({ from, to, ts: e.at, text });
      if (messages.length >= 400) break;
    }
  }
  messages.sort((a, b) => a.ts - b.ts || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  if (messages.length > 100) messages.splice(0, messages.length - 100);
  const conversations: WorkConversationLink[] = [];
  if (messages.length === 0) {
    for (const key of workerOrder) {
      let href: string | undefined;
      try { href = ctx.input.conversationHref?.(key); } catch { href = undefined; }
      if (typeof href !== "string" || href.length < 2 || href.length > WORK_HREF_MAX || /[\s\u0000-\u001f\u007f-\u009f]/.test(href)) continue;
      if (!href.startsWith("#/") && !(href.startsWith("/") && !href.startsWith("//"))) continue;
      const name = lineText(personInfo(key, ctx.team).person.name, 64);
      if (name === undefined) continue;
      if (conversations.some((c) => c.href === href)) continue;
      conversations.push({ name, href });
      if (conversations.length >= 50) break;
    }
  }
  return { messages, conversations };
};

const deliverableItems = (ctx: Ctx): DeliverableItem[] => ctx.deliverables ??= allDeliverableItems(ctx);
const allDeliverableItems = (ctx: Ctx): DeliverableItem[] => {
  const out: DeliverableItem[] = [];
  for (const ch of ctx.chains) {
    if (ch.reviewOnly || ch.tasks.length === 0) continue;
    const revs = revisionsOf(ch.tasks);
    if (revs.length === 0) continue;
    const newest = revs.reduce((m, r) => Math.max(m, r.rev), 0);
    const st = stateOf(ctx, ch);
    const cur = ch.current;
    const title = lineText(assignTitle(ch.current), 120) ?? "Deliverable";
    const missionId = chainMissionId(ch);
    const history = reviewEntries(ctx, ch);
    const unreviewed = notReviewedOf(ctx, ch);
    for (const rev of revs) {
      // [lc98-x7 R103/R140/R108/R229] any revision awaiting a verdict is listed, linked and approvable with 0 files too
      const awaiting = rev.rev === newest && (st.state === "ready_for_review" || st.state === "in_review" || st.state === "changes_requested");
      if (rev.files.length === 0 && !awaiting) continue;
      const files = sanitizeFiles(ctx, rev.files);
      if (files.length === 0 && !awaiting) continue;
      const maker = ch.tasks.find((a) => a.id === rev.assignmentId) ?? cur;
      const worker = maker.worker;
      if (!(worker === "lead" || isValidMemberKey(worker))) continue;
      const info = personInfo(worker, ctx.team);
      const workerName = lineText(info.person.name, 64);
      const workerRole = lineText(info.role, 60);
      if (workerName === undefined || workerRole === undefined) continue;
      // [lc114-late] only the copy itself is dated back: a file's late must be this revision's own hand-in time
      const lateIn = (rev.files as { late?: unknown }[]).some((f) => isTs(f.late) && f.late === rev.at);
      const ts = tsOf(rev.doneAt ?? (lateIn ? maker.doneAt : undefined) ?? rev.at, assignTs(maker));
      const digest = ctx.digestOf(rev);
      const own = ctx.facts.reviewsOf(idsOfChain(ch))
        .filter((r) => r.rev === rev.rev && r.digest === digest)
        .sort((a, b) => a.ts - b.ts).at(-1);
      const reviewState: WorkDeliverableFilter = own !== undefined
        ? (own.verdict === "approved" ? "approved" : "changes")
        : rev.rev < newest ? "none"
          : st.state === "ready_for_review" ? "ready"
            : st.state === "in_review" ? "in_review"
            : st.state === "changes_requested" ? "changes"
              : isRunningState(st.state) && rev.doneAt === undefined ? "working"
                : "none";
      const summary: WorkDeliverableSummary = {
        id: ch.root,
        title,
        ...(missionId !== undefined ? { mission: missionId } : {}),
        worker,
        workerName,
        workerRole,
        workerAvatar: validAvatar(info.person.avatar),
        ts,
        rev: rev.rev,
        newest,
        state: st.state,
        ...(st.reason !== undefined ? { reason: st.reason } : {}),
        files,
        history,
        ...(digest !== undefined ? { digest } : {}),
        fileCount: files.length,
        ...(unreviewed && rev.rev === newest ? { notReviewed: true as const } : {}),
      };
      const missionTitle = missionId !== undefined
        ? lineText(ctx.work.missions.find((m) => m.id === missionId)?.title, WORK_TITLE_MAX)
        : undefined;
      out.push({ chain: ch, revision: rev, summary, reviewState, ...(missionTitle !== undefined ? { missionTitle } : {}) });
    }
  }
  return out;
};

const idsOfChain = (ch: ChainInfo): Set<string> => new Set([ch.root, ...ch.tasks.map((a) => a.id), ...ch.reviews.map((a) => a.id)]);

// --- assignment row views --------------------------------------------------------------

const buildMeta = (a: Assign, handedIn = a.doneAt !== undefined): string | undefined => {
  const parts: string[] = [];
  parts.push(a.pri === "high" ? "High priority" : a.pri === "low" ? "Low priority" : "Normal priority");
  if (!handedIn) parts.push(a.now === true ? "Immediately" : "When available");
  if (a.approval === true) parts.push("Approval required");
  if (a.review !== undefined) parts.push("Independent review");
  return lineText(parts.join(" · "), WORK_META_MAX);
};
// [lc98-x10 8] a group shows shared metadata only when every part agrees; handed-in work drops the start text
const groupMeta = (assigns: readonly Assign[]): string | undefined => {
  const first = assigns[0];
  if (first === undefined) return undefined;
  if (!assigns.every((a) => a.pri === first.pri && a.now === first.now && a.approval === first.approval && a.review === first.review)) return undefined;
  return buildMeta(first, assigns.every((a) => a.doneAt !== undefined));
};

interface RowBuild { view: WorkAssignmentView; cut: boolean }

const handoffLines = (ctx: Ctx, ch: ChainInfo): string[] => {
  const out: string[] = [];
  for (const a of ch.tasks) {
    if (a.from === "lead" || a.from === a.worker || !isAssignFrom(a.from) || !isAssignFrom(a.worker)) continue;
    const from = personInfo(a.from, ctx.team).person.name;
    const to = personInfo(a.worker, ctx.team).person.name;
    const title = lineText(assignTitle(a), WORK_TITLE_MAX) ?? "Untitled";
    let sentence = `${from} handed ${title} to ${to}`;
    if (a.by === "lead") sentence += ` (recorded by ${personInfo("lead", ctx.team).person.name})`;
    const text = lineText(sentence, WORK_SENTENCE_MAX);
    if (text !== undefined && !out.includes(text)) out.push(text);
    if (out.length >= 50) break;
  }
  return out;
};

const reviewLines = (ctx: Ctx, ch: ChainInfo): string[] => {
  const out: string[] = [];
  for (const r of ch.reviews) {
    const reviewer = personInfo(r.worker, ctx.team).person.name;
    const st = workState({ assignment: r, chain: [r], now: ctx.now });
    let what: string;
    const closedNoVerdict = r.verdict === undefined && r.doneBy === "lead" && r.doneAt !== undefined;
    if (r.verdict === "approved") what = "approved";
    else if (r.verdict === "changes") what = "requested changes";
    else if (closedNoVerdict) what = "review was closed without a verdict";
    else if (r.doneAt !== undefined || st.state === "done") what = "finished the review";
    else if (st.state === "cancelled") what = "review was cancelled";
    else if (st.state === "queued") what = "review is queued";
    else if (st.state === "working" || st.state === "delivered" || st.state === "no_result") what = "is reviewing";
    else what = "is asked to review";
    const title = lineText(assignTitle(r), WORK_TITLE_MAX);
    const text = lineText(closedNoVerdict
      ? `${reviewer}: ${what}${title !== undefined ? `: ${title}` : ""}`
      : `${reviewer} ${what}${title !== undefined ? `: ${title}` : ""}`, WORK_SENTENCE_MAX);
    if (text !== undefined && !out.includes(text)) out.push(text);
    if (out.length >= 50) break;
  }
  return out;
};

const buildRow = (ctx: Ctx, group: ChainInfo[], detail = false, talkExtra: readonly ChainInfo[] = []): RowBuild | undefined => {
  const sorted = [...group].sort((a, b) => assignTs(a.current) - assignTs(b.current) || (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
  const parts: WorkPartView[] = [];
  const states: WorkStateResult[] = [];
  const kept: ChainInfo[] = [];
  let cut = false;
  for (const ch of sorted) {
    const cur = ch.current;
    if (!WORK_ASSIGN_ID_RE.test(cur.id) || !TASK_RE.test(cur.task)) continue;
    const st = stateOf(ctx, ch);
    const o = obsOf(ctx.obs, cur.id);
    const info = personInfo(cur.worker, ctx.team);
    const part: WorkPartView = {
      id: cur.id, task: cur.task, member: { name: info.person.name, avatar: info.person.avatar }, state: st.state,
      ...(st.reason !== undefined ? { reason: st.reason } : {}),
    };
    const bf = chainBriefFields(ctx, ch);
    const resp = bf.responsibility ?? (o?.responsibility !== undefined ? cleanBody(o.responsibility, 4000, false) : undefined);
    if (resp !== undefined) part.responsibility = resp;
    if (cur.kind === "review") part.review = true; // [lc109] closing a review gives no verdict
    // [lc109 r2] a chosen reviewer starts when this task is marked done (same rules as the auto-review tick)
    if (cur.kind === "task" && cur.review !== undefined && cur.review !== cur.worker
      && cur.dropped !== true && cur.doneAt === undefined && cur.cancelTs === undefined
      && st.state !== "done" && st.state !== "cancelled" && st.state !== "queued" && st.state !== "stopping") {
      const dirOk = ctx.input.incomplete !== true && ctx.team?.dir !== undefined && cur.dir === ctx.team.dir;
      const owned = ctx.facts.owned.has(cur.entryId ?? cur.id);
      const ownerKnown = ctx.input.workEvents !== undefined || ctx.work.requests.length > 0;
      const member = ctx.team?.members?.find((m) => m.key === cur.review);
      const memberOk = member === undefined || (member.state !== "leaving" && member.state !== "joining" && member.foreign !== true);
      if (dirOk && memberOk && (!ownerKnown || owned)) part.reviewNext = true;
    }
    if (notReviewedOf(ctx, ch)) part.notReviewed = true;
    // a lead waiting for its parts is not offered "Close without a result"
    const idle = o?.offline === true || (openPartsOf(ctx, cur) === 0 && (o?.idle === true || o?.status === "idle" || o?.status === "done"));
    if (idle) part.idle = true;
    if (parts.length >= 50) { cut = true; break; }
    parts.push(part);
    states.push(st);
    kept.push(ch);
  }
  if (parts.length === 0 || kept.length === 0) return undefined;
  const first = kept[0]!;
  const leadCh = kept.find((ch) => ch.current.worker === "lead" && ch.current.kind === "task");
  const title = lineText(assignTitle((leadCh ?? first).current), 80) ?? "Untitled";
  const st0 = states.length === 1 ? states[0]! : undefined;
  const rowState = st0 !== undefined ? st0.state : groupState(states.map((s) => s.state));
  let reason: QueueReason | undefined;
  if (st0 !== undefined) reason = st0.reason;
  else if (rowState === "queued" && states.every((s) => s.state === "queued" && s.reason !== undefined)) {
    const r0 = states[0]!.reason;
    if (states.every((s) => s.reason === r0)) reason = r0;
  }
  const id = first.root;
  const root = first.root;
  if (!WORK_ASSIGN_ID_RE.test(id) || !WORK_ASSIGN_ID_RE.test(root)) return undefined;
  const mission = chainMissionId(first);
  const current0 = first.current;
  const openParts = leadCh === undefined ? 0 : openPartsOf(ctx, leadCh.current);
  const meta = groupMeta(kept.map((ch) => ch.current));
  const buildsOn: string[] = [];
  const buildsOnIds: string[] = [];
  for (const ch of kept) {
    for (const dep of ch.current.dependsOn) {
      if (typeof dep !== "string" || !TASK_RE.test(dep)) continue;
      const depAssign = ctx.byTask.get(dep) ?? ctx.byId.get(dep);
      const t = lineText(depAssign !== undefined ? assignTitle(depAssign) : dep, 80);
      if (t !== undefined && !buildsOn.includes(t)) buildsOn.push(t);
      if (depAssign !== undefined) {
        const rid = ctx.chainById.get(depAssign.id)?.root ?? depAssign.id;
        if (WORK_ASSIGN_ID_RE.test(rid) && !buildsOnIds.includes(rid)) buildsOnIds.push(rid);
      }
      if (buildsOn.length >= 50 && buildsOnIds.length >= 50) break;
    }
    if (buildsOn.length >= 50 && buildsOnIds.length >= 50) break;
  }
  const handoffs: string[] = [];
  for (const ch of kept) for (const line of handoffLines(ctx, ch)) { if (!handoffs.includes(line) && handoffs.length < 50) handoffs.push(line); }
  const reviews: string[] = [];
  for (const ch of kept) for (const line of reviewLines(ctx, ch)) { if (!reviews.includes(line) && reviews.length < 50) reviews.push(line); }
  const tasks = new Set<string>();
  for (const ch of kept) for (const a of ch.tasks) tasks.add(a.task);
  const allDecisions = asksForTasks(ctx, tasks);
  if (allDecisions.length > 50) cut = true;
  const decisions = allDecisions.slice(0, 50).map((x) => x.view);
  const deliverables: WorkDeliverableLink[] = [];
  let fileCount = 0;
  for (const ch of kept) {
    const revs = ch.tasks.length > 0 ? revisionsOf(ch.tasks) : [];
    const newest = revs.at(-1);
    if (newest !== undefined) fileCount += sanitizeFiles(ctx, newest.files).length;
    const chState = stateOf(ctx, ch).state;
    const awaiting = (chState === "ready_for_review" || chState === "in_review" || chState === "changes_requested") && revs.length > 0;
    if ((revs.some((r) => r.files.length > 0) || awaiting) && !deliverables.some((d) => d.href === deliverablesHref(ctx.input.session, ch.root))) {
      const t = lineText(assignTitle(ch.current), 120) ?? "Deliverable";
      if (deliverables.length < 50) deliverables.push({ title: t, href: deliverablesHref(ctx.input.session, ch.root) });
    }
  }
  const ts = Math.max(...kept.map((ch) => assignTs(ch.current)));
  const briefChain = kept.length === 1 ? first : (kept.find((ch) => ch.current.worker === "lead") ?? first);
  const rowBf: BriefFields = detail ? chainBriefFields(ctx, briefChain) : {};
  const rowOpen = rowState !== "done" && rowState !== "cancelled";
  const talk = rowTalk(ctx, [...kept, ...talkExtra], rowOpen, detail);
  let extView: { request: string; label: string } | undefined;
  for (const ch of kept) {
    const rawExt = ch.current.ext;
    if (typeof rawExt !== "string" || !/^req_[A-Za-z0-9_-]{22}$/.test(rawExt)) continue;
    let label: string | undefined;
    try { label = ctx.input.extLabel?.(rawExt); } catch { label = undefined; }
    const safe = typeof label === "string" && label.length >= 1 && label.length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) && !label.includes("hrat_") ? label : "Assistant";
    extView = { request: rawExt, label: safe };
    break;
  }
  const view: WorkAssignmentView = {
    id, root, title, state: rowState,
    ...(reason !== undefined ? { reason } : {}),
    ...(openParts > 0 ? { openParts } : {}),
    ...(extView !== undefined ? { ext: extView } : {}),
    parts,
    ...(meta !== undefined ? { meta } : {}),
    ...(detail && rowBf.text !== undefined ? { text: rowBf.text } : {}),
    ...(detail && rowBf.expect !== undefined ? { expect: rowBf.expect } : {}),
    ...(detail && rowBf.extra !== undefined ? { extra: rowBf.extra } : {}),
    buildsOn, ...(buildsOnIds.length > 0 ? { buildsOnIds: buildsOnIds.slice(0, 50) } : {}), handoffs, reviews, decisions,
    messages: talk.messages, conversations: talk.conversations, deliverables,
    historyHref: historyHref(ctx.input.session, root),
    fileCount,
    ...(mission !== undefined ? { mission } : {}),
    ...(parts.length === 1 && (current0.worker === "lead" || isValidMemberKey(current0.worker)) ? { worker: current0.worker } : {}),
    ...(kept.length === 1 && parts.length === 1 && parts[0]!.notReviewed === true ? { notReviewed: true as const } : {}),
    ts,
  };
  return { view, cut };
};

const deliverablesHref = (session: string, root: string): string => `#/s/${encodeURIComponent(session)}/deliverables/${root}`;
const historyHref = (session: string, root: string): string => `#/s/${encodeURIComponent(session)}/queue/${root}`;

const rowsFor = (ctx: Ctx, chains: ChainInfo[], detail = false): { rows: WorkAssignmentView[]; cut: boolean } => {
  const groups = new Map<string, ChainInfo[]>();
  for (const ch of chains) {
    if (ch.reviewOnly || ch.tasks.length === 0) continue;
    const group = objectiveGroupOf(ch.current.task);
    const key = group !== undefined ? `g:${group}` : `c:${ch.root}`;
    const g = groups.get(key);
    if (g === undefined) groups.set(key, [ch]);
    else g.push(ch);
  }
  const rows: WorkAssignmentView[] = [];
  let cut = false;
  for (const g of groups.values()) {
    const r = buildRow(ctx, g, detail);
    if (r === undefined) continue;
    rows.push(r.view);
    if (r.cut) cut = true;
  }
  const open = (s: WorkStateName): boolean => s !== "done" && s !== "cancelled";
  rows.sort((a, b) => (open(a.state) ? 0 : 1) - (open(b.state) ? 0 : 1) || b.ts - a.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { rows, cut };
};

// --- missions --------------------------------------------------------------------------

const missionBase = (m: WorkFoldResult["missions"][number]): {
  id: string; title: string; objective: string; criteria: string[]; ideas: string[]; labels: string[];
  state: "active" | "completed" | "archived"; rev: number; createdAt: number; updatedAt: number;
} | undefined => {
  if (m === null || typeof m !== "object") return undefined;
  if (!WORK_ID_RE.test(m.id)) return undefined;
  const title = lineText(m.title, WORK_TITLE_MAX);
  const objective = lineText(m.objective, WORK_OBJECTIVE_MAX);
  if (title === undefined || objective === undefined) return undefined;
  if (!isTs(m.createdAt) || !isTs(m.updatedAt) || !isInt(m.rev, 1, 1_000_000)) return undefined;
  if (m.state !== "active" && m.state !== "completed" && m.state !== "archived") return undefined;
  const criteria = (Array.isArray(m.criteria) ? m.criteria : [])
    .map((c) => lineText(c, WORK_CRITERION_MAX)).filter((c): c is string => c !== undefined).slice(0, WORK_CRITERIA_MAX);
  const ideas = (Array.isArray(m.ideas) ? m.ideas : []).filter((x): x is string => typeof x === "string" && WORK_ASSIGN_ID_RE.test(x)).slice(0, WORK_IDEAS_MAX);
  const labels = (Array.isArray(m.labels) ? m.labels : []).filter((x): x is string => typeof x === "string" && isMission(x)).slice(0, WORK_LABELS_MAX);
  return { id: m.id, title, objective, criteria, ideas, labels, state: m.state, rev: m.rev, createdAt: m.createdAt, updatedAt: m.updatedAt };
};

const leadPerson = (ctx: Ctx): WorkPerson => personInfo("lead", ctx.team).person;

const participantsOf = (ctx: Ctx, missionId: string): { list: WorkParticipant[]; cut: boolean } => {
  const seen = new Set<string>();
  const out: WorkParticipant[] = [];
  let total = 0;
  for (const ch of missionChains(ctx, missionId)) {
    for (const a of ch.tasks) {
      if (a.worker === "lead" || seen.has(a.worker)) continue;
      seen.add(a.worker);
      const info = personInfo(a.worker, ctx.team);
      const role = lineText(info.role, 60);
      if (role === undefined) continue;
      total++;
      if (out.length >= 100) continue;
      out.push({
        name: info.person.name, avatar: info.person.avatar, role,
        ...(info.former ? { former: true as const } : {}),
      });
    }
  }
  return { list: out, cut: total > 100 };
};

const blockersOf = (ctx: Ctx, missionId: string): { list: WorkBlockerView[]; cut: boolean } => {
  const out: WorkBlockerView[] = [];
  let total = 0;
  for (const ch of missionChains(ctx, missionId)) {
    const cur = ch.current;
    if (!WORK_ASSIGN_ID_RE.test(cur.id)) continue;
    const st = stateOf(ctx, ch);
    const o = obsOf(ctx.obs, cur.id);
    const kind = blockerOf({
      state: st,
      queueReason: o?.queueReason ?? st.reason,
      wait: o?.wait,
      held: o?.held,
    });
    if (kind === undefined) continue;
    const title = lineText(assignTitle(ch.current), 120);
    if (title === undefined) continue;
    total++;
    if (out.length < 50) out.push({ id: cur.id, title, kind });
  }
  return { list: out, cut: total > 50 };
};

interface MissionStats {
  progress: MissionProgress;
  status: MissionStatusName;
  asks: { ask: Ask; view: WorkDecisionView }[];
  pendingAsks: Ask[];
  deliverables: DeliverableItem[];
  blockers: WorkBlockerView[];
  participants: WorkParticipant[];
  blockersCut: boolean;
  participantsCut: boolean;
  deliverablesCut: boolean;
}

const missionStats = (ctx: Ctx, missionId: string, missionState: "active" | "completed" | "archived"): MissionStats => {
  const chains = missionChains(ctx, missionId);
  const assigns = missionAssigns(ctx, missionId);
  const states = stateMapOf(ctx, chains);
  const progress = missionProgress({
    missionId, assigns, states, incomplete: ctx.input.incomplete === true, now: ctx.now,
  });
  const taskSet = new Set<string>();
  for (const a of assigns) taskSet.add(a.task);
  const asks = asksForTasks(ctx, taskSet);
  const pendingAsks = asks.filter((x) => x.view.answered === undefined).map((x) => x.ask);
  const items = chains.map((ch) => {
    const st = stateOf(ctx, ch);
    return {
      assignment: ch.current,
      state: st,
      ...(st.state === "queued" ? { queuedSince: assignTs(ch.current) } : {}),
    };
  });
  const allAsks: { task?: string }[] = asks.filter((x) => x.view.answered === undefined).map((x) => x.ask);
  const status = missionStatus({ mission: { state: missionState }, items, asks: allAsks, now: ctx.now });
  const b = blockersOf(ctx, missionId);
  const p = participantsOf(ctx, missionId);
  const deliverables = deliverableItems(ctx).filter((d) => d.summary.mission === missionId);
  return {
    progress, status, asks, pendingAsks, deliverables, blockers: b.list,
    participants: p.list,
    blockersCut: b.cut,
    participantsCut: p.cut,
    deliverablesCut: deliverables.length > WORK_DELIVERABLES_MAX,
  };
};

const progressFacts = (a: Assign, o: WorkObserved | undefined): { label: unknown; at?: number } | undefined => {
  const p: unknown = o?.progress !== undefined ? o.progress : a.progress;
  if (p === null || p === undefined || typeof p !== "object") return undefined;
  const label = (p as { label?: unknown }).label;
  const at = isTs(o?.progressAt) ? o!.progressAt : isTs((p as { at?: unknown }).at) ? (p as { at: number }).at : undefined;
  return { label, ...(at !== undefined ? { at } : {}) };
};

const updateOf = (ctx: Ctx, missionId: string): { text: string; ts: number } | undefined => {
  let best: { text: string; ts: number } | undefined;
  for (const ch of missionChains(ctx, missionId)) {
    for (const a of ch.tasks) {
      const p = progressFacts(a, obsOf(ctx.obs, a.id));
      if (p !== undefined && p.at !== undefined) {
        const text = bodyOk(p.label, 1000, false) ?? cleanBody(p.label, 1000, false);
        if (text !== undefined && (best === undefined || p.at > best.ts)) best = { text, ts: p.at };
      }
      if (a.doneAt !== undefined && a.doneSummary !== undefined && isTs(a.doneAt)) {
        const text = bodyOk(a.doneSummary, 1000, false) ?? cleanBody(a.doneSummary, 1000, false);
        if (text !== undefined && (best === undefined || a.doneAt > best.ts)) best = { text, ts: a.doneAt };
      }
    }
  }
  return best;
};

const cardOf = (ctx: Ctx, m: NonNullable<ReturnType<typeof missionBase>>, stats: MissionStats): WorkMissionCard => {
  const lead = leadPerson(ctx);
  const update = updateOf(ctx, m.id);
  return {
    id: m.id, title: m.title, objective: m.objective, status: stats.status,
    lead, participants: stats.participants.map((p) => ({ name: p.name, avatar: p.avatar })),
    progress: stats.progress,
    decisions: Math.min(stats.pendingAsks.length, 1000),
    blockers: stats.blockers,
    // one per assignment, as the library lists them (its versions are not counted)
    deliverables: Math.min(new Set(stats.deliverables.map((d) => d.summary.id)).size, 1_000_000),
    ...(update !== undefined ? { update } : {}),
  };
};

const wrappingOf = (ctx: Ctx, missionId: string, progress: MissionProgress): true | undefined => {
  if (progress.total === 0 || progress.completed !== progress.total) return undefined;
  for (const ch of missionChains(ctx, missionId)) {
    const cur = ch.current;
    if (cur.worker !== "lead" || cur.kind !== "task") continue;
    const st = stateOf(ctx, ch);
    if (st.state === "done" || st.state === "cancelled") continue;
    const group = objectiveGroupOf(cur.task);
    const hasParts = ctx.assigns.some((a) =>
      a.id !== cur.id && (a.parent === cur.task || (group !== undefined && objectiveGroupOf(a.task) === group)));
    if (hasParts) return true;
  }
  return undefined;
};

const missionEvents = (ctx: Ctx, missionId: string, taskSet: Set<string>, assignIds: Set<string>): { events: WorkEvent[]; cut: boolean } => {
  const raw = ctx.input.workEvents;
  if (!Array.isArray(raw)) return { events: [], cut: false };
  const out: WorkEvent[] = [];
  for (const e of raw) {
    if (e === null || typeof e !== "object") continue;
    let relevant = false;
    if (e.t === "mission.create" || e.t === "mission.edit" || e.t === "mission.state") relevant = e.id === missionId;
    else if (e.t === "brief" || e.t === "review") relevant = assignIds.has(e.a);
    else if (e.t === "request") relevant = e.planned.some((aid: string) => assignIds.has(aid));
    else if (e.t === "decision") relevant = e.task !== undefined && taskSet.has(e.task);
    if (!relevant) continue;
    let parsed: WorkEvent | undefined;
    try { parsed = parseWorkLine(encodeWorkEvent(e)); } catch { parsed = undefined; }
    if (parsed !== undefined) out.push(parsed);
  }
  const cut = out.length > 500;
  return { events: cut ? out.slice(-500) : out, cut };
};

// --- answers ---------------------------------------------------------------------------

const fit = <T extends { more?: true; notice?: string }>(ans: T, trim: (a: T) => boolean, reserve: (a: T) => number = () => 0): T => {
  const out = { ...ans };
  let more = out.more === true;
  const over = (a: T): boolean => bytesOf(a) + reserve(a) > WORK_ANSWER_MAX_BYTES;
  while (over(out) && trim(out)) more = true;
  if (more) out.more = true;
  if (out.notice === undefined && over(out)) out.more = true;
  return out;
};
// [lc98-x6 r10-4/U3] classifyFiles adds at most about 40 bytes per file (type, available) after fit.
const FILE_OVERHEAD = 40;
const fileCount = (files: readonly unknown[] | undefined): number => files?.length ?? 0;

// [lc98-x8 V2/r12-2] list answers never carry messages or brief texts; defensively drop them before cutting rows.
const trimListRows = (rows: WorkAssignmentView[]): boolean => {
  if (rows.some((r) => r.messages.length > 0)) {
    for (const r of rows) r.messages = [];
    return true;
  }
  if (rows.some((r) => r.text !== undefined || r.expect !== undefined || r.extra !== undefined)) {
    for (const r of rows) { delete r.text; delete r.expect; delete r.extra; }
    return true;
  }
  return false;
};

/** [lc98-x8 V2] The mission briefing counts the untrimmed rows and asks (before any fit). */
export function workMissionCounts(input: WorkViewsInput, id: string): { ready: number; questions: number; blockers: number; running: number; queued: number; open: number } | undefined {
  if (typeof id !== "string" || !WORK_ID_RE.test(id)) return undefined;
  const ctx = buildCtx(input);
  const m = ctx.work.missions.find((x) => x.id === id);
  if (m === undefined) return undefined;
  const base = missionBase(m);
  if (base === undefined) return undefined;
  const stats = missionStats(ctx, id, base.state);
  const rows = rowsFor(ctx, missionChains(ctx, id), false).rows;
  return {
    ready: rows.filter((r) => r.state === "ready_for_review").length,
    questions: stats.pendingAsks.length,
    blockers: rows.filter((r) => r.state === "no_result" || r.state === "changes_requested"
      || (r.state === "queued" && r.reason !== undefined && r.reason !== "busy")).length,
    running: rows.filter((r) => r.state === "working" || r.state === "delivered" || r.state === "stopping" || r.state === "in_review").length,
    queued: rows.filter((r) => r.state === "queued").length,
    open: rows.filter((r) => r.state === "open").length,
  };
}

export function workMissions(input: WorkViewsInput): MissionsAnswer {
  const ctx = buildCtx(input);
  let cut = false;
  const bases = ctx.work.missions.flatMap((m) => { const base = missionBase(m); return base === undefined ? [] : [base]; });
  let cards: WorkMissionCard[] = [];
  for (const base of bases) {
    const stats = missionStats(ctx, base.id, base.state);
    if (stats.blockersCut || stats.participantsCut || stats.deliverablesCut) cut = true;
    cards.push(cardOf(ctx, base, stats));
  }
  cards.sort((a, b) => {
    const am = bases.find((x) => x.id === a.id)!;
    const bm = bases.find((x) => x.id === b.id)!;
    return bm.updatedAt - am.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  if (cards.length > WORK_MISSIONS_MAX) { cards = cards.slice(0, WORK_MISSIONS_MAX); cut = true; }

  const allRows = rowsFor(ctx, ctx.chains);
  if (allRows.cut) cut = true;
  let rows = allRows.rows;
  if (rows.length > WORK_ASSIGNMENTS_MAX) { rows = rows.slice(0, WORK_ASSIGNMENTS_MAX); cut = true; }
  let ans: MissionsAnswer = {
    t: "work.missions", session: ctx.input.session, missions: cards, assignments: rows,
    ...(cut ? { more: true as const } : {}),
    ...(ctx.input.incomplete === true ? { notice: NOTICE_INCOMPLETE } : {}),
  };
  ans = fit(ans, (a) => {
    if (trimListRows(a.assignments)) return true;
    if (a.assignments.length > 1) { a.assignments = a.assignments.slice(0, Math.floor(a.assignments.length / 2)); return true; }
    if (a.assignments.length === 1 && a.missions.length > 0) { a.assignments = []; return true; }
    if (a.missions.length > 1) { a.missions = a.missions.slice(0, Math.floor(a.missions.length / 2)); return true; }
    if (a.missions.length === 1) { a.missions = []; return true; }
    return false;
  });
  return ans;
}

export function workMission(input: WorkViewsInput, id: string): MissionAnswer | undefined {
  if (typeof id !== "string" || !WORK_ID_RE.test(id)) return undefined;
  const ctx = buildCtx(input);
  const m = ctx.work.missions.find((x) => x.id === id);
  if (m === undefined) return undefined;
  const base = missionBase(m);
  if (base === undefined) return undefined;
  const stats = missionStats(ctx, id, base.state);
  const wrapped = wrappingOf(ctx, id, stats.progress);
  const chains = missionChains(ctx, id);
  const rowsOut = rowsFor(ctx, chains);
  let cut = rowsOut.cut || stats.blockersCut || stats.participantsCut || stats.deliverablesCut;
  let rows = rowsOut.rows;
  if (rows.length > WORK_ASSIGNMENTS_MAX) { rows = rows.slice(0, WORK_ASSIGNMENTS_MAX); cut = true; }
  let asks = stats.asks.map((x) => x.view);
  if (asks.length > 50) { asks = asks.slice(0, 50); cut = true; }
  let deliverables = [...stats.deliverables].sort((a, b) => b.summary.ts - a.summary.ts || (a.summary.id < b.summary.id ? -1 : a.summary.id > b.summary.id ? 1 : 0) || b.summary.rev - a.summary.rev).map((d) => d.summary);
  if (deliverables.length > WORK_DELIVERABLES_MAX) { deliverables = deliverables.slice(0, WORK_DELIVERABLES_MAX); cut = true; }
  const taskSet = new Set<string>();
  const assignIds = new Set<string>();
  for (const a of missionAssigns(ctx, id)) { taskSet.add(a.task); assignIds.add(a.id); }
  const ev = missionEvents(ctx, id, taskSet, assignIds);
  if (ev.cut) cut = true;
  let events = ev.events;
  if (events.length > 500) { events = events.slice(-500); cut = true; }
  let met: string[] | undefined;
  if (Array.isArray(ctx.input.workEvents)) {
    const states = ctx.input.workEvents.filter((e): e is Extract<WorkEvent, { t: "mission.state" }> => e.t === "mission.state" && e.id === id && isTs(e.ts));
    const latest = states.sort((a, b) => a.ts - b.ts).at(-1);
    if (latest !== undefined && latest.to === base.state && Array.isArray(latest.criteria)) {
      met = latest.criteria.map((c) => lineText(c, WORK_CRITERION_MAX)).filter((c): c is string => c !== undefined).slice(0, WORK_CRITERIA_MAX);
    }
  }
  const detail: WorkMissionDetail = {
    id: base.id, title: base.title, objective: base.objective, criteria: base.criteria,
    ...(met !== undefined ? { met } : {}),
    state: base.state, rev: base.rev, ideas: base.ideas, labels: base.labels,
    createdAt: base.createdAt, updatedAt: base.updatedAt, status: stats.status,
    ...(ctx.team?.lead != null ? { lead: leadPerson(ctx) } : {}),
    participants: stats.participants,
    progress: stats.progress,
    ...(wrapped === true ? { wrapping: true } : {}),
    assignments: rows, asks, deliverables, events,
  };
  void assignIds;
  let answer: MissionAnswer = {
    t: "work.mission", session: ctx.input.session, mission: detail,
    ...(cut ? { more: true as const } : {}),
    ...(ctx.input.incomplete === true ? { notice: NOTICE_INCOMPLETE } : {}),
  };
  answer = fit(answer, (a) => {
    if (trimListRows(a.mission.assignments)) return true;
    if (a.mission.deliverables.length > 1) { a.mission.deliverables = a.mission.deliverables.slice(0, Math.floor(a.mission.deliverables.length / 2)); return true; }
    if (a.mission.deliverables.length === 1) { a.mission.deliverables = []; return true; }
    if (a.mission.events.length > 1) { a.mission.events = a.mission.events.slice(Math.floor(a.mission.events.length / 2)); return true; }
    if (a.mission.events.length === 1) { a.mission.events = []; return true; }
    if (a.mission.assignments.length > 1) { a.mission.assignments = a.mission.assignments.slice(0, Math.floor(a.mission.assignments.length / 2)); return true; }
    if (a.mission.assignments.length === 1) { a.mission.assignments = []; return true; }
    if (a.mission.asks.length > 1) { a.mission.asks = a.mission.asks.slice(0, Math.floor(a.mission.asks.length / 2)); return true; }
    if (a.mission.asks.length === 1) { a.mission.asks = []; return true; }
    return false;
  }, (a) => FILE_OVERHEAD * a.mission.deliverables.reduce((n, d) => n + fileCount(d.files), 0));
  for (const d of answer.mission.deliverables) classifyFiles(ctx, d.files);
  return answer;
}

const chainItemOf = (a: Assign): WorkChainItem | undefined => {
  if (!WORK_ASSIGN_ID_RE.test(a.id) || typeof a.task !== "string" || !TASK_RE.test(a.task)) return undefined;
  if (!isAssignFrom(a.worker) || !isAssignFrom(a.from)) return undefined;
  if (a.by !== "lead" && a.by !== "worker") return undefined;
  if (a.kind !== "task" && a.kind !== "review") return undefined;
  if (!isTs(a.ts)) return undefined;
  const out: WorkChainItem = {
    id: a.id, task: a.task, worker: a.worker, from: a.from, by: a.by, kind: a.kind,
    title: assignTitle(a), ts: a.ts,
  };
  if (a.entryId !== undefined && WORK_ASSIGN_ID_RE.test(a.entryId)) out.entryId = a.entryId;
  for (const k of ["sentAt", "doneAt", "cancelTs"] as const) {
    if (a[k] !== undefined && isTs(a[k])) out[k] = a[k] as number;
  }
  if (a.cancelFinal === true) out.cancelFinal = true;
  if (a.dropped === true) out.dropped = true;
  if (a.revises !== undefined && WORK_ASSIGN_ID_RE.test(a.revises)) out.revises = a.revises;
  if (a.replaces !== undefined && WORK_ASSIGN_ID_RE.test(a.replaces)) out.replaces = a.replaces;
  if (a.parent !== undefined && TASK_RE.test(a.parent)) out.parent = a.parent;
  if (a.mission !== undefined && (WORK_ID_RE.test(a.mission) || isMission(a.mission))) out.mission = a.mission;
  if (a.kind === "review" && (a.verdict === "approved" || a.verdict === "changes")) out.verdict = a.verdict;
  if (a.doneSummary !== undefined) {
    const summary = bodyOk(a.doneSummary, 200, true) ?? cleanBody(a.doneSummary, 200, true);
    if (summary !== undefined) out.doneSummary = summary;
  }
  return out;
};

const historyEntryOf = (e: WorkHistoryEntry): WorkHistoryEntry | undefined => {
  if (!isTs(e.ts) || !WORK_ASSIGN_ID_RE.test(e.id)) return undefined;
  const kinds: WorkHistoryEntry["kind"][] = ["assigned", "sent", "done", "cancel", "drop", "deliver", "reassign", "progress"];
  if (!kinds.includes(e.kind)) return undefined;
  const out: WorkHistoryEntry = { kind: e.kind, ts: e.ts, id: e.id };
  if (e.worker !== undefined && isAssignFrom(e.worker)) out.worker = e.worker;
  if (e.from !== undefined && isAssignFrom(e.from)) out.from = e.from;
  if (e.title !== undefined) out.title = e.title;
  if (e.summary !== undefined) {
    const summary = bodyOk(e.summary, 400, true) ?? cleanBody(e.summary, 400, true);
    if (summary !== undefined) out.summary = summary;
  }
  if (e.files !== undefined && e.files.length > 0) out.files = e.files;
  if (e.replaces !== undefined && WORK_ASSIGN_ID_RE.test(e.replaces)) out.replaces = e.replaces;
  if (e.revises !== undefined && WORK_ASSIGN_ID_RE.test(e.revises)) out.revises = e.revises;
  if (e.final === true) out.final = true;
  if (e.verdict === "approved" || e.verdict === "changes") out.verdict = e.verdict;
  if (e.late === true) out.late = true;
  if (e.kind === "progress") {
    const p = parseProgressBody(e.progress, e.worker ?? "");
    if (p === undefined) return undefined;
    out.progress = p;
  }
  return out;
};

const historyOf = (ctx: Ctx, ch: ChainInfo): { history: WorkHistoryEntry[]; cut: boolean } => {
  const out: WorkHistoryEntry[] = [];
  const push = (e: WorkHistoryEntry): void => {
    const clean = historyEntryOf(e);
    if (clean !== undefined) out.push(clean);
  };
  const seen = new Set<string>();
  // [lc98-x7 R190] every recorded progress line, in ts order, becomes a history row of its assignment
  const progressBy = ctx.input.progressBy ?? buildProgressMap(ctx.input.queueTexts ?? []);
  const all = [...ch.tasks, ...ch.reviews].filter((a) => {
    if (seen.has(a.id)) return false;
    seen.add(a.id);
    return true;
  }).sort((a, b) => assignTs(a) - assignTs(b));
  for (const a of all) {
    if (!WORK_ASSIGN_ID_RE.test(a.id) || !isTs(a.ts)) continue;
    const title = assignTitle(a);
    const base: WorkHistoryEntry = {
      kind: "assigned", ts: a.ts, id: a.id,
      ...(isAssignFrom(a.worker) ? { worker: a.worker } : {}),
      ...(isAssignFrom(a.from) ? { from: a.from } : {}),
      ...(isTs(a.ts) ? { title } : {}),
    };
    if (a.revises !== undefined && WORK_ASSIGN_ID_RE.test(a.revises)) base.revises = a.revises;
    push(base);
    if (!a.dropped && a.cancelTs === undefined) {
      let any = false;
      for (const p of progressBy.get(`${a.worker}\0${a.task}`) ?? []) {
        if (p.ts < (a.sentAt ?? a.ts)) continue;
        if (a.doneAt !== undefined && p.ts > a.doneAt) continue;
        push({ kind: "progress", ts: p.ts, id: a.id, worker: a.worker, title, progress: p.body });
        any = true;
      }
      if (!any && a.progress !== undefined && typeof a.progress === "object") {
        const { at, ...rest } = a.progress as import("../shared/queueassign.ts").AssignmentProgress;
        const p = parseProgressBody(rest, a.worker);
        const ts = isTs(at) ? at : (a.sentAt ?? a.ts);
        if (p !== undefined && isTs(ts) && ts >= a.ts && (a.doneAt === undefined || ts <= a.doneAt)) {
          push({ kind: "progress", ts, id: a.id, worker: a.worker, title, progress: p });
        }
      }
    }
    if (a.sentAt !== undefined && isTs(a.sentAt) && isAssignFrom(a.worker)) {
      push({ kind: "sent", ts: a.sentAt, id: a.id, worker: a.worker, title });
    }
    if (a.doneAt !== undefined && isTs(a.doneAt) && isAssignFrom(a.worker)) {
      const summary = a.doneSummary !== undefined ? (bodyOk(a.doneSummary, 400, true) ?? cleanBody(a.doneSummary, 400, true)) : undefined;
      const entry: WorkHistoryEntry = {
        kind: "done", ts: a.doneAt, id: a.id, worker: a.worker, title,
        ...(summary !== undefined && summary !== "" ? { summary } : {}),
      };
      if (a.kind === "review" && (a.verdict === "approved" || a.verdict === "changes")) entry.verdict = a.verdict;
      push(entry);
    }
    const deliveries: { ts: number; files: (DeliverFile | { name?: unknown; sha?: unknown; size?: unknown; late?: unknown })[]; late?: true }[] = [];
    if (Array.isArray(a.deliveries) && a.deliveries.length > 0) {
      for (const d of a.deliveries) {
        if (d !== null && typeof d === "object" && isTs(d.ts)) {
          const files = Array.isArray(d.files)
            ? d.files.map((f) => d.late === true && f !== null && typeof f === "object" ? { ...f, late: d.ts } : f)
            : [];
          deliveries.push({ ts: d.ts, files, ...(d.late === true ? { late: true as const } : {}) });
        }
      }
    } else if (Array.isArray(a.files) && a.files.length > 0) {
      const ts = a.doneAt ?? a.ts;
      if (isTs(ts)) deliveries.push({ ts, files: a.files });
    }
    for (const d of deliveries) {
      const files = sanitizeFiles(ctx, d.files);
      if (files.length === 0 || !isAssignFrom(a.worker)) continue;
      // [lc98-x4] a late copy is dated by the assignment's done; the file carries the copy ts in `late`
      const ts = d.late === true ? (isTs(a.doneAt) ? a.doneAt : d.ts) : d.ts;
      push({ kind: "deliver", ts, id: a.id, worker: a.worker, title, files, ...(d.late === true ? { late: true } : {}) });
    }
    if (a.cancelTs !== undefined && isTs(a.cancelTs)) {
      push({
        kind: "cancel", ts: a.cancelTs, id: a.id, title,
        ...(isAssignFrom(a.worker) ? { worker: a.worker } : {}), ...(isAssignFrom(a.from) ? { from: a.from } : {}),
        ...(a.cancelFinal === true ? { final: true } : {}),
      });
    }
    if (a.dropped === true) {
      const replacement = ctx.assigns.find((x) => x.replaces === a.id);
      const ts = replacement !== undefined && isTs(replacement.ts) ? replacement.ts : a.cancelTs;
      if (ts !== undefined && isTs(ts)) {
        push({
          kind: "drop", ts, id: a.id, title,
          ...(isAssignFrom(a.worker) ? { worker: a.worker } : {}), ...(isAssignFrom(a.from) ? { from: a.from } : {}),
        });
      }
    }
    if (a.replaces !== undefined && WORK_ASSIGN_ID_RE.test(a.replaces) && isTs(a.ts)) {
      push({
        kind: "reassign", ts: a.ts, id: a.id, title, replaces: a.replaces,
        ...(isAssignFrom(a.worker) ? { worker: a.worker } : {}), ...(isAssignFrom(a.from) ? { from: a.from } : {}),
      });
    }
  }
  out.sort((a, b) => a.ts - b.ts || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const cut = out.length > WORK_ASSIGNMENTS_MAX;
  return { history: cut ? out.slice(-WORK_ASSIGNMENTS_MAX) : out, cut };
};

export function workAssignment(input: WorkViewsInput, id: string, o: { brief?: string; briefs?: readonly WorkBriefVersion[] } | string = {}): AssignmentAnswer | undefined {
  if (typeof id !== "string" || !WORK_ASSIGN_ID_RE.test(id)) return undefined;
  const briefRaw = typeof o === "string" ? o : o.brief;
  const briefsRaw: unknown = typeof o === "string" ? undefined : (o as { briefs?: unknown }).briefs;
  const ctx = buildCtx(input);
  if (!ctx.assigns.some((a) => a.id === id)) return undefined;
  const ch = ctx.chainById.get(id);
  if (ch === undefined) return undefined;
  const root = WORK_ASSIGN_ID_RE.test(ch.root) ? ch.root : ch.current.id;
  // [lc98-f10] a split assignment's parts share one group; the part's detail carries the group's messages
  const groupKey = objectiveGroupOf(ch.current.task);
  const talkExtra = groupKey === undefined ? [] : ctx.chains.filter((c) => c !== ch && !c.reviewOnly && c.tasks.length > 0
    && objectiveGroupOf(c.current.task) === groupKey);
  const row = buildRow(ctx, [ch], true, talkExtra);
  if (row === undefined) return undefined;
  let cut = row.cut;
  // [lc98-x7 R54/R58/R92] earlier brief versions, newest last, bounded and sanitized here
  let briefs: WorkBriefVersion[] = [];
  if (Array.isArray(briefsRaw)) {
    for (const x of briefsRaw) {
      if (x === null || typeof x !== "object") continue;
      const r = x as { sha?: unknown; ts?: unknown; text?: unknown };
      if (typeof r.sha !== "string" || !WORK_SHA_RE.test(r.sha) || !isTs(r.ts)) continue;
      const text = bodyOk(r.text, BRIEF_MAX_BYTES, true);
      if (text === undefined) continue;
      briefs.push({ sha: r.sha, ts: r.ts, text });
    }
    briefs.sort((x, y) => x.ts - y.ts);
    if (briefs.length > WORK_BRIEFS_MAX) { briefs = briefs.slice(-WORK_BRIEFS_MAX); cut = true; }
  }
  const fallbackBf: BriefFields = briefRaw !== undefined
    ? parseBriefFields(briefRaw)
    : briefs.length > 0 ? parseBriefFields(briefs[briefs.length - 1]!.text) : {};
  if (fallbackBf.text !== undefined && row.view.text === undefined) row.view.text = fallbackBf.text;
  if (fallbackBf.expect !== undefined && row.view.expect === undefined) row.view.expect = fallbackBf.expect;
  if (fallbackBf.extra !== undefined && row.view.extra === undefined) row.view.extra = fallbackBf.extra;
  if (fallbackBf.responsibility !== undefined && row.view.parts.length === 1 && row.view.parts[0]!.responsibility === undefined) {
    row.view.parts[0]!.responsibility = fallbackBf.responsibility;
  }
  let chain = [...ch.all].sort((a, b) => assignTs(a) - assignTs(b)).map(chainItemOf).filter((x): x is WorkChainItem => x !== undefined);
  if (chain.length > 100) { chain = chain.slice(-100); cut = true; }
  const revs = ch.tasks.length > 0 ? revisionsOf(ch.tasks) : [];
  let revisionViews: WorkRevisionView[] = [];
  for (const r of revs) {
    if (!WORK_ASSIGN_ID_RE.test(r.root) || !isInt(r.rev, 1, 1_000_000) || !WORK_ASSIGN_ID_RE.test(r.assignmentId)) continue;
    if (!isTs(r.at)) continue;
    const files = sanitizeFiles(ctx, r.files);
    const summary = bodyOk(r.doneSummary, 200, true) ?? cleanBody(r.doneSummary, 200, true) ?? "";
    // [lc114-late] only the copy itself is dated back: a file's late must be this revision's own hand-in time
    const lateIn = (r.files as { late?: unknown }[]).some((f) => isTs(f.late) && f.late === r.at);
    const maker = ch.tasks.find((a) => a.id === r.assignmentId);
    const at = r.doneAt ?? (lateIn && maker !== undefined && isTs(maker.doneAt) ? maker.doneAt : r.at);
    const view: WorkRevisionView = {
      root: r.root, rev: r.rev, assignmentId: r.assignmentId, files, doneSummary: summary,
      at, digest: ctx.digestOf(r),
      ...(r.doneAt !== undefined && isTs(r.doneAt) ? { doneAt: r.doneAt } : {}),
    };
    revisionViews.push(view);
  }
  if (revisionViews.length > 100) { revisionViews = revisionViews.slice(-100); cut = true; }
  const ids = idsOfChain(ch);
  let reviews: WorkReview[] = [];
  for (const r of ctx.work.reviews) {
    if (!ids.has(r.a)) continue;
    if (!WORK_ASSIGN_ID_RE.test(r.a) || !isInt(r.rev, 1, 1_000_000) || !isTs(r.ts)) continue;
    if (typeof r.op !== "string" || !/^[0-9a-f]{16}$/.test(r.op)) continue;
    if (typeof r.digest !== "string" || !WORK_SHA_RE.test(r.digest)) continue;
    if (r.verdict !== "approved" && r.verdict !== "changes") continue;
    const note = r.note !== undefined ? normalizeWorkText(r.note, 4000) : undefined;
    if (r.note !== undefined && note === undefined) continue;
    reviews.push({
      ts: r.ts, op: r.op, a: r.a, rev: r.rev, digest: r.digest, verdict: r.verdict,
      ...(note !== undefined ? { note } : {}),
    });
  }
  reviews.sort((a, b) => a.ts - b.ts || (a.a < b.a ? -1 : a.a > b.a ? 1 : 0) || a.rev - b.rev);
  if (reviews.length > WORK_DELIVERABLES_MAX) { reviews = reviews.slice(-WORK_DELIVERABLES_MAX); cut = true; }
  const h = historyOf(ctx, ch);
  if (h.cut) cut = true;
  const brief = briefRaw !== undefined ? bodyOk(briefRaw, BRIEF_MAX_BYTES, true) : undefined;
  if (row.cut) cut = true;
  let answer: AssignmentAnswer = {
    t: "work.assignment", session: ctx.input.session, id, root, assignment: row.view,
    ...(brief !== undefined ? { brief } : {}),
    ...(briefs.length > 0 ? { briefs } : {}),
    chain, revisions: revisionViews, reviews, history: h.history,
    ...(cut ? { more: true as const } : {}),
    ...(ctx.input.incomplete === true ? { notice: NOTICE_INCOMPLETE } : {}),
  };
  answer = fit(answer, (a) => {
    // [lc98-x8 r12-9] old brief versions first, then messages and texts, before the handed-in result is cut
    if (a.briefs !== undefined && a.briefs.length > 1) { a.briefs = a.briefs.slice(-Math.max(1, Math.floor(a.briefs.length / 2))); return true; }
    if (a.briefs !== undefined && a.briefs.length === 1) { delete (a as { briefs?: WorkBriefVersion[] }).briefs; return true; }
    if (a.assignment.messages.length > 1) { a.assignment = { ...a.assignment, messages: a.assignment.messages.slice(Math.floor(a.assignment.messages.length / 2)) }; return true; }
    if (a.assignment.messages.length === 1) { a.assignment = { ...a.assignment, messages: [] }; return true; }
    if (a.assignment.text !== undefined || a.assignment.expect !== undefined || a.assignment.extra !== undefined) {
      const copy = { ...a.assignment }; delete copy.text; delete copy.expect; delete copy.extra;
      a.assignment = copy; return true;
    }
    if (a.brief !== undefined) { delete (a as { brief?: string }).brief; return true; }
    if (a.history.length > 1) { a.history = a.history.slice(Math.floor(a.history.length / 2)); return true; }
    if (a.history.length === 1) { a.history = []; return true; }
    if (a.chain.length > 1) { a.chain = a.chain.slice(Math.floor(a.chain.length / 2)); return true; }
    if (a.chain.length === 1) { a.chain = []; return true; }
    if (a.revisions.length > 1) { a.revisions = a.revisions.slice(Math.floor(a.revisions.length / 2)); return true; }
    if (a.revisions.length === 1) { a.revisions = []; return true; }
    if (a.reviews.length > 1) { a.reviews = a.reviews.slice(Math.floor(a.reviews.length / 2)); return true; }
    if (a.reviews.length === 1) { a.reviews = []; return true; }
    if (a.assignment.parts.length > 1) { a.assignment = { ...a.assignment, parts: a.assignment.parts.slice(0, Math.floor(a.assignment.parts.length / 2)) }; return true; }
    return false;
  }, (a) => FILE_OVERHEAD * (a.revisions.reduce((n, r) => n + fileCount(r.files), 0)
    + a.history.reduce((n, h) => n + fileCount(h.files), 0)));
  for (const r of answer.revisions) classifyFiles(ctx, r.files);
  for (const h of answer.history) if (h.files !== undefined) classifyFiles(ctx, h.files);
  return answer;
}

export function workDeliverables(input: WorkViewsInput, query: WorkDeliverablesQuery = {}): DeliverablesAnswer {
  const ctx = buildCtx(input);
  const before = query.before !== undefined && isTs(query.before) ? query.before : undefined;
  const mission = typeof query.mission === "string" ? query.mission : undefined;
  const assignment = typeof query.assignment === "string" ? query.assignment : undefined;
  const member = typeof query.member === "string" ? query.member : undefined;
  const state = typeof query.state === "string" ? query.state : undefined;
  const type = typeof query.type === "string" && (["markdown", "text", "code", "diff", "image", "pdf", "binary"] as readonly string[]).includes(query.type)
    ? query.type as WorkFileType : undefined;
  const qRaw = typeof query.q === "string" ? query.q : "";
  const qNorm = qRaw.length > 0 ? lineText(qRaw, 80) : undefined;
  const needle = qNorm !== undefined ? qNorm.toLowerCase() : "";
  const noMatch = qRaw.length > 0 && qNorm === undefined;

  let items: DeliverableItem[] = deliverableItems(ctx);
  if (mission !== undefined) items = items.filter((d) => d.summary.mission === mission);
  if (assignment !== undefined) {
    items = items.filter((d) => d.chain.root === assignment || d.chain.tasks.some((a) => a.id === assignment) || d.chain.reviews.some((a) => a.id === assignment));
  }
  if (member !== undefined) items = items.filter((d) => d.summary.worker === member);
  if (state !== undefined && state !== "all") items = items.filter((d) => d.reviewState === state);
  if (type !== undefined) items = items.filter((d) => d.summary.files.some((f) => typeOfFile(ctx, f) === type));
  if (needle.length > 0) {
    items = items.filter((d) => {
      const hay = [
        d.summary.title, d.missionTitle ?? "", d.summary.workerName, d.summary.workerRole,
        ...d.summary.files.map((f) => f.name), d.revision.doneSummary,
      ].join("\n").toLowerCase();
      return hay.includes(needle);
    });
  } else if (noMatch) {
    items = [];
  }
  if (before !== undefined) items = items.filter((d) => d.summary.ts < before);
  items.sort((a, b) => b.summary.ts - a.summary.ts
    || (a.summary.id < b.summary.id ? -1 : a.summary.id > b.summary.id ? 1 : 0)
    || b.summary.rev - a.summary.rev);
  let cut = items.length > WORK_DELIVERABLES_MAX;
  let views = items.slice(0, WORK_DELIVERABLES_MAX).map((d) => d.summary);
  let answer: DeliverablesAnswer = {
    t: "work.deliverables", session: ctx.input.session, items: views,
    ...(cut ? { more: true as const } : {}),
    ...(ctx.input.incomplete === true ? { notice: NOTICE_INCOMPLETE } : {}),
  };
  answer = fit(answer, (a) => {
    if (a.items.length > 1) { a.items = a.items.slice(0, Math.floor(a.items.length / 2) || 1); return true; }
    const item = a.items[0];
    if (item === undefined) return false;
    if (item.history.length > 0) {
      const copy = { ...item, history: item.history.slice(0, Math.floor(item.history.length / 2)) };
      a.items = [copy];
      return true;
    }
    if (item.files.length > 1) {
      const files = item.files.slice(0, Math.floor(item.files.length / 2) || 1);
      a.items = [{ ...item, files, fileCount: files.length }];
      return true;
    }
    if (item.files.length === 1) {
      a.items = [{ ...item, files: [], fileCount: 0 }];
      return true;
    }
    a.items = [];
    return true;
  }, (a) => FILE_OVERHEAD * a.items.reduce((n, item) => n + fileCount(item.files), 0));
  for (const item of answer.items) classifyFiles(ctx, item.files);
  return answer;
}

const NO_TEAM_WHY = "This session has no team folder, so nothing can be assigned.";
const CONTAINER_WHY = "Assignments are not available in a container session.";
const JOINING_DISABLED = "That teammate is still joining. Try again in a moment.";
const LEAVING_DISABLED = "That teammate is leaving the team.";
const FOREIGN_DISABLED = "That agent is not managed by the team script.";

export function workMembers(input: WorkViewsInput): WorkMembersMsg {
  const ctx = buildCtx(input);
  const team = ctx.team;
  if (team === undefined || team === null) {
    return { t: "work.members", session: ctx.input.session, members: [], why: NO_TEAM_WHY };
  }
  const lead = team.lead != null
    ? {
      name: lineText(team.lead.name, 64) ?? lineText(fixedPerson("lead")?.name, 64) ?? "Lead",
      avatar: validAvatar(team.lead.avatar),
      working: team.lead.working === true,
    }
    : undefined;
  if (team.container === true) {
    return {
      t: "work.members", session: ctx.input.session, members: [],
      ...(lead !== undefined ? { lead } : {}),
      why: CONTAINER_WHY,
    };
  }
  const leadName = lead?.name ?? "The lead";
  const members: WorkMembersMsg["members"] = [];
  const seen = new Set<string>();
  for (const raw of team.members ?? []) {
    if (raw === null || typeof raw !== "object") continue;
    if (!isValidMemberKey(raw.key) || seen.has(raw.key)) continue;
    if (!isValidMemberName(raw.name) || !isValidRoleLabel(raw.role) || !isValidAvatarId(raw.avatar)) continue;
    if (raw.state !== "joining" && raw.state !== "active" && raw.state !== "leaving") continue;
    if (raw.access !== "write" && raw.access !== "read") continue;
    seen.add(raw.key);
    let disabled: string | undefined;
    if (raw.state === "joining") disabled = JOINING_DISABLED;
    else if (raw.state === "leaving") disabled = LEAVING_DISABLED;
    else if (raw.foreign === true) disabled = FOREIGN_DISABLED;
    const busy = raw.busy === true || raw.availability === "busy";
    const offline = raw.offline === true || raw.availability === "offline";
    const availRaw = offline ? `Offline: waits until ${raw.name} is back`
      : busy ? `Busy: starts when ${raw.name} is free`
        : raw.availability === "unknown" ? "Availability not known"
          : "Free";
    const availability = lineText(availRaw, 200) ?? "Free";
    const note = raw.access === "read" ? lineText(`${leadName} records the result`, 300) : undefined;
    const item: WorkMembersMsg["members"][number] = {
      key: raw.key, name: raw.name, role: raw.role, avatar: raw.avatar, availability,
      ...(disabled !== undefined ? { disabled } : {}),
      ...(note !== undefined ? { note } : {}),
    };
    members.push(item);
    if (members.length >= WORK_MEMBERS_MAX) break;
  }
  return {
    t: "work.members", session: ctx.input.session, members,
    ...(lead !== undefined ? { lead } : {}),
    ...(ctx.input.hasQueueCli === false ? { why: "no_cli" } : {}),
  };
}


// --- decision alert candidates (lc113-a2) -------------------------------------------------------

export interface DecisionAskCandidate { id: string; task?: string; text: string; at: number }
export interface DecisionResultCandidate { root: string; assignment: string; at: number }
export interface WorkDecisionCandidates {
  questions: DecisionAskCandidate[];
  results: DecisionResultCandidate[];
}

/** The open-question and ready-result list for the opt-in decision alerts, from the same stateOf the screens use. */
const asksMapOf = (input: WorkViewsInput): Map<string, Ask> => {
  const rawAsks = input.fold?.asks;
  const map = new Map<string, Ask>();
  if (rawAsks instanceof Map) {
    for (const [k, a] of rawAsks) map.set(k, a);
  } else if (Array.isArray(rawAsks)) {
    for (const a of rawAsks) {
      if (a !== null && typeof a === "object" && typeof a.id === "string") map.set(a.task ?? "", a);
    }
  }
  return map;
};

const liveAskStats = (map: ReadonlyMap<string, Ask>, decided: ReadonlySet<string>, now: number): { count: number; oldest?: number } => {
  // [lc116-sfix] a duplicate id is one question; liveAsks keeps its newest occurrence
  const newest = new Map<string, number>();
  for (const a of map.values()) {
    if (a === null || typeof a !== "object") continue;
    if (typeof a.id !== "string" || !WORK_ASSIGN_ID_RE.test(a.id) || !isTs(a.ts)) continue;
    if (a.ts > now + 60_000) continue;
    if (decided.has(a.id)) continue;
    if (now - a.ts > ASK_MAX_AGE_MS) continue;
    const prev = newest.get(a.id);
    if (prev === undefined || a.ts > prev) newest.set(a.id, a.ts);
  }
  let oldest: number | undefined;
  for (const ts of newest.values()) if (oldest === undefined || ts < oldest) oldest = ts;
  return oldest === undefined ? { count: newest.size } : { count: newest.size, oldest };
};
const liveAskCount = (map: ReadonlyMap<string, Ask>, decided: ReadonlySet<string>, now: number): number => liveAskStats(map, decided, now).count;

const waitsForOwner = (s: WorkStateName): boolean => s === "ready_for_review" || s === "changes_requested";
const waitingPartOf = (parts: readonly WorkPartView[]): WorkPartView | undefined =>
  parts.find((p) => p.state === "ready_for_review") ?? parts.find((p) => p.state === "changes_requested");

interface DecisionItems {
  questions: ReturnType<typeof liveAsks>;
  unpaired: number;
  questionsCut: boolean;
  alertResults: DecisionResultCandidate[];
  /** [lc130-cf] oldest counted question's ts when only unpaired questions are counted (lead unknown) */
  oldestUnpaired?: number;
}

/** Shared by the alert candidates and the cross-session inbox: live open questions and the chains that alert
 *  (ready_for_review only). The waiting inbox rows are built separately, so the alert tick never builds them. */
const decisionItems = (ctx: Ctx): DecisionItems => {
  const map = asksMapOf(ctx.input);
  const decided = new Set(ctx.work.decisions.map((d) => d.ask));
  const leadKnown = ctx.input.leadKnown !== false;
  const questions = leadKnown ? liveAsks(map, { decided }, ctx.now) : [];
  const unpairedStats = leadKnown ? undefined : liveAskStats(map, decided, ctx.now);
  const unpaired = unpairedStats?.count ?? 0;
  const questionsCut = leadKnown && liveAskCount(map, decided, ctx.now) > questions.length;

  const alertResults: DecisionResultCandidate[] = [];
  for (const ch of ctx.chains) {
    if (ch.reviewOnly || ch.tasks.length === 0) continue;
    // [af1] only an approval task can be ready for review: the rest of history needs no state here
    if (!ch.tasks.some((t) => t.approval === true) || stateOf(ctx, ch).state !== "ready_for_review") continue;
    const cur = ch.current;
    if (!WORK_ASSIGN_ID_RE.test(ch.root) || !WORK_ASSIGN_ID_RE.test(cur.id)) continue;
    if (cur.doneAt === undefined || !isTs(cur.doneAt)) continue;
    alertResults.push({ root: ch.root, assignment: cur.id, at: cur.doneAt });
  }
  alertResults.sort((a, b) => a.at - b.at
    || (a.root < b.root ? -1 : a.root > b.root ? 1 : 0)
    || (a.assignment < b.assignment ? -1 : a.assignment > b.assignment ? 1 : 0));
  return {
    questions, unpaired, questionsCut, alertResults,
    ...(unpairedStats?.oldest !== undefined ? { oldestUnpaired: unpairedStats.oldest } : {}),
  };
};

/** The waiting inbox rows, matching the Room's reviewItems; built only by the inbox read, never by alerts. */
const decisionResults = (ctx: Ctx): { results: WorkDecisionResult[]; cut: boolean } => {
  const r = rowsFor(ctx, ctx.chains);
  const all: WorkDecisionResult[] = [];
  for (const row of r.rows) {
    const part0 = waitingPartOf(row.parts);
    const waits = row.parts.length === 1 ? waitsForOwner(row.state) : part0 !== undefined || waitsForOwner(row.state);
    if (!waits) continue;
    const part = part0 ?? row.parts[0]!;
    const item: WorkDecisionResult = { id: row.parts.length > 1 && part0 !== undefined ? part0.id : row.id, title: row.title, member: { name: part.member.name, avatar: part.member.avatar } };
    const ch = ctx.chainById.get(part.id);
    if (ch?.current.doneAt !== undefined && isTs(ch.current.doneAt)) item.at = ch.current.doneAt;
    if (part.state === "changes_requested") item.changes = true;
    all.push(item);
  }
  all.sort((x, y) => {
    const ax = x.at ?? Number.POSITIVE_INFINITY, ay = y.at ?? Number.POSITIVE_INFINITY;
    return (ax < ay ? -1 : ax > ay ? 1 : 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  });
  return { results: all.slice(0, WORK_DECISION_RESULTS_MAX), cut: r.cut || all.length > WORK_DECISION_RESULTS_MAX };
};

/** The open-question and ready-result list for the opt-in decision alerts, from the same stateOf the screens use. */
export function workDecisionCandidates(input: WorkViewsInput): WorkDecisionCandidates {
  const ctx = buildCtx(input);
  const items = decisionItems(ctx);
  const questions: DecisionAskCandidate[] = items.questions.map((a) => ({
    id: a.id, ...(a.task !== undefined ? { task: a.task } : {}), text: a.text, at: a.since,
  }));
  return { questions, results: items.alertResults };
}

/** The cross-session inbox read [lc116-s2]: open questions, waiting results and lead pane of one session. */
export function workDecisions(input: WorkViewsInput, leadPane?: string): WorkDecisionsOk {
  const ctx = buildCtx(input);
  const items = decisionItems(ctx);
  const rows = decisionResults(ctx);
  return {
    t: "work.decisions", session: ctx.input.session, state: "ok",
    asks: items.questions, results: rows.results, lead: leadPerson(ctx),
    ...(leadPane !== undefined && ctx.input.leadKnown !== false ? { leadPane } : {}),
    ...(items.unpaired > 0 ? { unpaired: items.unpaired } : {}),
    ...(items.questionsCut || rows.cut ? { more: true as const } : {}),
    ...(ctx.input.incomplete === true ? { notice: NOTICE_INCOMPLETE } : {}),
  };
}

/** [lc130-n] The Home screen's needs row for one session: counts from the SAME inbox builder (workDecisions),
 *  never any question, result or brief text. The caller handles container and unreadable sessions. */
export function workNeeds(input: WorkViewsInput): NeedsRow {
  return workNeedsAt(input).row;
}

/** [lc130-cf] The needs row plus `until`: the first ms at which its oldest counted question leaves the inbox
 *  (the 72 h end of `liveAsks`), so a cached row can expire with the existing tick. Absent when none counted. */
export function workNeedsAt(input: WorkViewsInput): { row: NeedsRow; until?: number } {
  const ctx = buildCtx(input);
  const items = decisionItems(ctx);
  const rows = decisionResults(ctx);
  const asks = items.questions.length + items.unpaired;
  const askSince = items.questions.reduce<number | undefined>((m, a) => (m === undefined || a.since < m ? a.since : m), undefined);
  const oldest = askSince ?? items.oldestUnpaired;
  const until = oldest !== undefined ? oldest + ASK_MAX_AGE_MS + 1 : undefined;
  const resultSince = rows.results.reduce<number | undefined>((m, r) => (r.at !== undefined && (m === undefined || r.at < m) ? r.at : m), undefined);
  const resultId = rows.results.length === 1 ? rows.results[0]!.id : undefined;
  // the newest sent open task and its member's display name
  let run: { at: number; id: string; title: string; member: string } | undefined;
  for (const a of input.fold?.assigns ?? []) {
    if (a === null || typeof a !== "object" || !WORK_ASSIGN_ID_RE.test(a.id)) continue;
    if (!isTs(a.sentAt) || a.doneAt !== undefined || a.cancelTs !== undefined) continue;
    if (!isAssignFrom(a.worker)) continue;
    const title = lineText(assignTitle(a), 120);
    if (title === undefined) continue;
    const at = a.sentAt;
    if (run !== undefined && (at < run.at || (at === run.at && a.id <= run.id))) continue;
    run = { at, id: a.id, title, member: personInfo(a.worker, ctx.team).person.name };
  }
  return {
    row: {
      session: ctx.input.session, state: "ok", asks, results: rows.results.length,
      ...(askSince !== undefined ? { askSince } : {}),
      ...(resultSince !== undefined ? { resultSince } : {}),
      ...(resultId !== undefined ? { resultId } : {}),
      lead: leadPerson(ctx),
      ...(run !== undefined ? { running: { title: run.title, member: run.member } } : {}),
      ...(ctx.input.incomplete === true || items.questionsCut || rows.cut ? { more: true as const } : {}),
    },
    ...(until !== undefined ? { until } : {}),
  };
}
