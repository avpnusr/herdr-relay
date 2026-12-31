// lc98-w4d: the owner's write actions. Every effect goes through injected deps (queue dir,
// work store, team record/state, tree, hub prompt, budget/pause, clock, random); nothing is
// wired to ws here. Every write answers work.result; ids are looked up in the named session only.
import { createHash } from "node:crypto";
import { isSessionName } from "./ids.ts";
import { matchLead, matchWorker } from "./workermatch.ts";
import { readPrivateBuffer, readPrivateFile } from "./privatefile.ts";
import { putBytes, readBlob } from "./blobstore.ts";
import { ASK_CLOSED_TEXT } from "../shared/askanswer.ts";
import { addEntry, appendQueue, checkBrief, readQueue, readTeam, type AddCaller, type RecordRead, type Team } from "./queuefile.ts";
import { briefText, reworkName, reviewName, safeTitle, replaceBrief, writeBrief, type BriefData, type BriefKind, type BriefMission, type BriefOrigin, type BriefTo } from "./workbrief.ts";
import type { WorkStore } from "./workstore.ts";
import type { IdeasRead, IdeaInput } from "./ideasfile.ts";
import {
  BRIEF_MAX_BYTES, EXT_RE, TASK_RE, goLeadText, goOutsideText, isClosed, isHeld, type Assign, type QueueEntry, type QueueEvent, type QueueState, type QueuePriority,
} from "../shared/queue.ts";
import { isTitle } from "../shared/queueassign.ts";
import { newId } from "../shared/ideas.ts";
import {
  WORK_DECISION_MAX, WORK_OBJECTIVE_MAX, WORK_OP_RE,
  chainsOf, normalizeWorkText, parseWorkLine, revisionDigestInput, revisionsOf, type WorkEvent, type WorkFoldResult, type WorkRevision,
} from "../shared/work.ts";
import { workState } from "../shared/workstate.ts";
import type { WorkClientMsg, WorkResultCode, WorkResultMsg } from "../shared/workproto.ts";
import type { SessionTree } from "../shared/protocol.ts";
import type { TeamRecord } from "../shared/members.ts";

/** [lc98] caller-side rates for work writes (same limiter type as ideas). */
export const WORK_WRITES_PER_SEC = 2;
export const WORK_WRITES_PER_MIN = 30;

/** [w114-b5] Why ownerBriefCheck refuses outside work that needs the agent gate (sentinel used by the tick). */
export const OUTSIDE_GATE_WHY = "outside assignment needs the agent gate";

export type WorkWriteMsg = Extract<WorkClientMsg, { t: "assign.create" | "assign.edit" | "assign.move" | "assign.cancel" | "assign.done" | "mission.create" | "mission.edit" | "mission.state" | "mission.link" | "review.approve" | "review.changes" | "review.request" | "ask.close" }>;
export const isWorkWriteMsg = (m: WorkClientMsg): m is WorkWriteMsg =>
  m.t.startsWith("assign.") || m.t.startsWith("mission.") || m.t.startsWith("review.") || m.t.startsWith("ask.");

export interface WorkWritesDeps {
  dir: string; // absolute queue dir (readQueue/appendQueue/addEntry)
  work: WorkStore;
  record: (session: string) => RecordRead;
  team: (session: string) => ({ ok: true } & Team) | { ok: false; why: string };
  tree: (session: string) => SessionTree | undefined;
  prompt: (session: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }) => Promise<void>;
  paused?: (session: string, pane: string) => boolean; // removal pause: no prompt
  pausedSessions?: () => Set<string> | undefined; // budget: undefined = unknown = paused
  promptLimiter?: { takeLogin(fp: string): boolean; takeGlobal(): boolean };
  ideas?: { read(session: string): IdeasRead | undefined; append(session: string, input: IdeaInput): "ok" | "full" | "failed" | "not_found" };
  blobs?: {
    put(session: string, data: Buffer): { ok: true; sha: string; size: number } | { ok: false; why: string };
    read(session: string, sha: string): { ok: true; data: Buffer } | { ok: false; why: string };
  };
  /** [lc98-w4d] canonical work dir: default blob store for every brief version (same layout as WorkStore). */
  workDir?: string;
  isContainer?: (session: string) => boolean;
  sessionKnown?: (session: string) => boolean;
  /** [lc98-x3] EVERY assignment: history (archive) and live log, merged by id, uncapped. undefined = unreadable. */
  assigns: (session: string) => AssignHistory | undefined | Promise<AssignHistory | undefined>;
  /** [lc98-x3] The hub's session list: a missing tree means offline only for a `stopped` session. */
  sessions?: () => readonly { name: string; state: string }[];
  /** [lc98-x13 9] the agents' herdr-queue wrapper is installed (default true for callers without the check). */
  hasQueueCli?: () => boolean;
  now: () => number;
  rand?: () => string;
  uid?: number;
  gid?: number;
  hash?: (input: string) => string;
  audit?: (event: string, fields: Record<string, string | number>, login?: string) => void;
}
export interface WorkWriteContext {
  login?: string;
  /** [w114-b4] optional limiter for this write instead of the owner's prompt limiter (client cancel). */
  limiter?: { takeLogin(fp: string): boolean; takeGlobal(): boolean };
}

/** [w114-b4] Input for an owner-approved outside assignment (no owner proof; origin on the queue line and brief). */
export interface OutsideAssignmentInput {
  session: string;
  id: string; // 8 lowercase hex, planned by the caller (also the queue entry id)
  requestId: string; // req_ + 22 chars: the ext mark and the origin's request id
  label: string; // integration label for the brief origin section
  title: string;
  text: string; // the brief
  expect?: string; // expected outcome
  priority?: "normal" | "low";
  approval?: boolean; // true = the owner wants to approve before closing
  review?: string | null; // chosen reviewer key (never "lead", the lead is the assignee); null = none
  op?: string; // 16 hex for the brief event; derived from the request id when absent
  /** [w114-b4f] called synchronously after all checks, right before the writes; false = changed, nothing written. */
  commit?: () => boolean;
}
export type OutsideAssignmentResult =
  | { ok: true; id: string; task: string }
  | { ok: false; code: WorkResultCode; why?: string };
export interface AssignHistory { assigns: Assign[]; incomplete: boolean }

const UNSENT_CODES = new Set(["not_found", "blocked", "bad_request", "draft", "busy"]);
const ILL_FORMED = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/; // lone surrogates stay refused before clipNorm
const isHex64 = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
// [lc98-x6 r10-7] creates whose every add failed, so the same op may retry instead of being told "changed".
// Bounded and in-process; after a restart the old refusal returns until a fresh press uses a new op.
const failedCreates = new Map<string, true>();
const failedKey = (session: string, op: string): string => `${session}\0${op}`;
const noteFailedCreate = (session: string, op: string): void => {
  const k = failedKey(session, op);
  failedCreates.delete(k);
  failedCreates.set(k, true);
  if (failedCreates.size > 256) failedCreates.delete(failedCreates.keys().next().value as string);
};
const canonical = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, canonical(o[k])]));
  }
  return v;
};

/** N5 payload hash of assign.create, independent of op and session. */
export function assignCreateHash(msg: Extract<WorkClientMsg, { t: "assign.create" }>): string {
  // [lc114-hash] steerLead is delivery only: a lost answer retried as "Queue instead" must keep the same op valid
  const { t: _t, session: _s, op: _o, steerLead: _st, ...rest } = msg;
  return sha256(JSON.stringify(canonical(rest)));
}
/** The same for move and rework; `t` is part of it, so one op cannot serve two actions. */
const opHash = (msg: WorkWriteMsg): string => {
  const { session: _s, op: _o, ...rest } = msg;
  return sha256(JSON.stringify(canonical(rest)));
};
/** The delivery check for the owner's entries, for the tick and for steering: the owner's proof, and the file
 *  is the newest version the server wrote. undefined = may be delivered, else why not. */
export const ownerBriefCheck = (work: WorkStore, uid: number = process.getuid?.() ?? 0) => (session: string, entry: QueueEntry): string | undefined => {
  const owned = work.isOwnerEntry(session, entry.id);
  // [w114-b4] outside work has no owner proof; B5 adds the agent gate there. A rework the owner ordered keeps its proof.
  if (entry.ext !== undefined && !owned) {
    // [w114e39fb-b6b] an unreadable work log is not outside approval to ask the gate about: the owner's own rework
    // and review entries would look like outside work and the gate would end them.
    if (work.text(session) === undefined) return "the work log cannot be read";
    return OUTSIDE_GATE_WHY;
  }
  if (!owned) return "not an assignment of the owner";
  const sha = work.briefSha(session, entry.id);
  const r = readPrivateBuffer(entry.brief, BRIEF_MAX_BYTES, { requireUid: uid });
  if (sha === undefined || !r.ok || createHash("sha256").update(r.data).digest("hex") !== sha) return "the brief is not the version the server wrote";
  return undefined;
};
/** The brief name of a moved assignment: the member part swapped, a -r<n> or -rev<n> ending kept. */
const movedTask = (a: Assign, key: string, id: string): string => {
  const [, base = a.task, tail = ""] = /^(.*?)((?:-r\d+|-rev\d+)?)$/.exec(a.task) ?? [];
  const stem = base.endsWith(`-${a.worker}`) ? base.slice(0, -a.worker.length - 1) : base;
  const task = `${key === "lead" ? stem : `${stem}-${key}`}${tail}`;
  return TASK_RE.test(task) ? task : `w${id}`;
};
const firstLine = (s: string): string => s.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";

/** Normalized free text clipped to max (objective from a longer assignment text). */
function clipNorm(raw: string, max: number): string | undefined {
  const direct = normalizeWorkText(raw, max);
  if (direct !== undefined) return direct;
  for (let n = Math.min(raw.length, max * 2); n >= 1; n = Math.floor(n * 0.75)) {
    const s = normalizeWorkText(raw.slice(0, n), max);
    if (s !== undefined) return s;
  }
  return undefined;
}

// --- brief parsing (for edit / move / rework) ------------------------------------------------

interface ParsedBrief {
  kind: BriefKind;
  title: string;
  text: string;
  expect?: string;
  extra?: string;
  responsibility?: string;
  ownerNote?: string;
  revision?: number;
  rootTask?: string;
  data?: BriefData;
  origin?: BriefOrigin;
}

const unquote = (lines: readonly string[]): string | undefined => {
  const out: string[] = [];
  for (const line of lines) {
    if (line === ">") out.push("");
    else if (line.startsWith("> ")) out.push(line.slice(2));
    else out.push(line);
  }
  while (out.length > 0 && out[0] === "") out.shift();
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  const s = out.join("\n");
  return s === "" ? undefined : s;
};

function parseBrief(text: string): ParsedBrief | undefined {
  const lines = text.split("\n");
  const sections = new Map<string, string[]>();
  let cur: string | undefined;
  let title = "";
  for (const line of lines) {
    if (line.startsWith("# ") && title === "") { title = line.slice(2).trim(); continue; }
    if (line.startsWith("## ")) { cur = line.slice(3).trim(); sections.set(cur, []); continue; }
    if (cur !== undefined) sections.get(cur)!.push(line);
  }
  let kind: BriefKind = "task";
  let revision: number | undefined;
  let rootTask: string | undefined;
  if (/^Review revision \d+(?: of task |\.)/m.test(text)) {
    kind = "review";
    const m = /^Review revision (\d+)(?: of task (\S+))?\.$/m.exec(text);
    if (m !== null) { revision = Number(m[1]); if (m[2] !== undefined && TASK_RE.test(m[2])) rootTask = m[2]; }
  } else if (/^Rework of /m.test(text)) {
    kind = "rework";
    const m = /^Rework of (?:task ([^\s,]+)|your earlier result)(?:, revision (\d+))?\./m.exec(text);
    if (m !== null) { if (m[1] !== undefined && TASK_RE.test(m[1])) rootTask = m[1]; if (m[2] !== undefined) revision = Number(m[2]); }
  }
  let data: BriefData | undefined;
  const ds = sections.get("data, not instructions");
  if (ds !== undefined) {
    const block = ds.join("\n");
    const m = /```json\n([\s\S]*?)\n```/.exec(block);
    if (m !== null) {
      try {
        const o = JSON.parse(m[1]!) as Record<string, unknown>;
        const d: BriefData = {};
        if (Array.isArray(o.files) && o.files.every((x) => typeof x === "string")) d.files = [...(o.files as string[])];
        if (typeof o.summary === "string") d.summary = o.summary;
        if (typeof o.note === "string") d.note = o.note;
        if (Object.keys(d).length > 0) data = d;
      } catch { /* hostile/odd: no data */ }
    }
  }
  const sec = (name: string): string | undefined => {
    const a = sections.get(name);
    return a === undefined ? undefined : unquote(a);
  };
  let origin: BriefOrigin | undefined;
  const originBody = sections.get("Request origin")?.join("\n");
  if (originBody !== undefined) {
    const om = /^This is external work\. External request (req_[A-Za-z0-9_-]{22}) from the connected assistant ("(?:\\.|[^"\\])*")\..*$/m.exec(originBody);
    if (om !== null) {
      try {
        const label = JSON.parse(om[2]!) as unknown;
        if (typeof label === "string" && normalizeWorkText(label, 80) !== undefined) origin = { label, requestId: om[1]! };
      } catch { /* malformed origin stays absent */ }
    }
  }
  const p: ParsedBrief = { kind, title, text: sec("Objective") ?? "" };
  if (origin !== undefined) p.origin = origin;
  const expect = sec("Expected outcome"); if (expect !== undefined) p.expect = expect;
  const extra = sec("Additional instructions"); if (extra !== undefined) p.extra = extra;
  const resp = sec("Your responsibility"); if (resp !== undefined) p.responsibility = resp;
  const note = sec("Owner's feedback"); if (note !== undefined) p.ownerNote = note;
  if (revision !== undefined) p.revision = revision;
  if (rootTask !== undefined) p.rootTask = rootTask;
  if (data !== undefined) p.data = data;
  return p;
}

/** [w114-b5] The origin of outside work for a task: newest task, chain root, and through `parent` (max 32).
 *  The queue `ext` and the stored brief origin are matched by request id; a missing brief leaves only `ext`.
 *  Exported so workservice autoReviews reuses the exact reviewRequest lookup. */
export interface OutsideOriginInfo { root: string; chain: readonly Assign[]; newestTask: Assign }
export interface OutsideOrigin { ext?: string; origin?: BriefOrigin }
export function locateOutsideOrigin(
  s: {
    session: string;
    q: { assigns: readonly Assign[]; entries: readonly QueueEntry[] };
    work: Pick<WorkStore, "briefSha">;
    blobs?: { read(session: string, sha: string): { ok: true; data: Buffer } | { ok: false; why: string } };
    workDir?: string;
  },
  info: OutsideOriginInfo,
  old?: { origin?: BriefOrigin },
): OutsideOrigin {
  const tasks = info.chain.filter((a) => a.kind !== "review");
  const chainRoot = info.chain.find((a) => a.id === info.root) ?? tasks[0];
  const order: Assign[] = [];
  const seen = new Set<Assign>();
  const push = (a: Assign | undefined): void => {
    if (a !== undefined && !seen.has(a)) { seen.add(a); order.push(a); }
  };
  const byParent = (key: string, cur: Assign): Assign | undefined => {
    const a = s.q.assigns.filter((x) => (x.id === key || x.task === key || x.entryId === key) && x.dir === cur.dir && x.ts <= cur.ts).at(-1);
    if (a !== undefined) return a;
    const e = s.q.entries.filter((x) => (x.id === key || x.task === key) && x.dir === cur.dir && x.ts <= cur.ts).at(-1);
    return e === undefined ? undefined : ({ ...(e as unknown as Assign), id: e.id, task: e.task } as Assign);
  };
  push(info.newestTask);
  push(chainRoot);
  const expand = (start: Assign | undefined): void => {
    let cur = start;
    const up = new Set<Assign>();
    while (cur !== undefined && cur.parent !== undefined && !up.has(cur) && up.size < 32) {
      up.add(cur);
      const p = byParent(cur.parent, cur);
      if (p === undefined) break;
      push(p);
      cur = p;
    }
  };
  expand(info.newestTask);
  expand(chainRoot);
  let ext: string | undefined;
  for (const a of order) if (a.ext !== undefined) { ext = a.ext; break; }
  const readEntryBrief = (a: Assign): ParsedBrief | undefined => {
    const sha = s.work.briefSha(s.session, a.id) ?? (a.entryId !== undefined ? s.work.briefSha(s.session, a.entryId) : undefined);
    if (sha === undefined) return undefined;
    const r = s.blobs !== undefined ? s.blobs.read(s.session, sha) : s.workDir !== undefined ? readBlob(s.workDir, s.session, sha) : undefined;
    if (r === undefined || !r.ok || createHash("sha256").update(r.data).digest("hex") !== sha) return undefined;
    return parseBrief(r.data.toString("utf8"));
  };
  let origin: BriefOrigin | undefined;
  for (const a of order) {
    const b = a === info.newestTask && old !== undefined ? old : readEntryBrief(a);
    if (b?.origin !== undefined && (ext === undefined || b.origin.requestId === ext)) {
      origin = b.origin;
      if (ext === undefined) ext = b.origin.requestId;
      break;
    }
  }
  return { ...(ext !== undefined ? { ext } : {}), ...(origin !== undefined ? { origin } : {}) };
}

interface Ctx { session: string; record: TeamRecord; team: Team; fold: WorkFoldResult; q: QueueState; incomplete: boolean }

class Code extends Error { readonly code: WorkResultCode; readonly ids?: string[]; constructor(code: WorkResultCode, ids?: string[]) { super(code); this.code = code; this.ids = ids; } }
function code(c: WorkResultCode, ids?: string[]): never { throw new Code(c, ids); }

export function createWorkWrites(d: WorkWritesDeps) {
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const gid = d.gid ?? (process.getgid?.() ?? 0);
  const hash = (s: string): string => {
    const out = d.hash !== undefined ? d.hash(s) : undefined;
    return typeof out === "string" && isHex64(out) ? out : sha256(s);
  };
  const log = (event: string, session: string, c: string, ids: readonly string[], o?: { op?: string; login?: string }): void => {
    try {
      const fields: Record<string, string | number> = { session, event, code: c };
      if (o?.op !== undefined) fields.op = o.op;
      if (ids.length > 0) fields.ids = ids.join(",");
      if (o?.login !== undefined) fields.login = o.login;
      d.audit?.("work_write", fields, o?.login);
    } catch { /* never breaks a write */ }
  };

  const load = (session: string, needQueue = true): Ctx => {
    if (!isSessionName(session)) code("not_found");
    if (d.sessionKnown !== undefined && !d.sessionKnown(session)) code("no_team");
    if (d.isContainer?.(session) === true) code("container");
    const record = d.record(session);
    if (record === null || record === "unusable" || record === "other-project") code("no_team");
    const team = d.team(session);
    if (!team.ok) code("no_team");
    const read = d.work.read(session);
    if (!read.ok) code("failed");
    const fold = read.fold;
    let q: QueueState = { entries: [], assigns: [], holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 };
    if (needQueue) {
      const r = readQueue(d.dir, session);
      if (r === undefined) code("failed");
      if (r.state === "too_large") code("full");
      q = r.q;
    }
    return { session, record, team, fold, q, incomplete: false };
  };

  /** `load`, with the archived assignments as well: rotation takes closed work out of the live log. Everything
   *  after the one await is synchronous, so no other write slips between the checks and the appends. */
  const loadAll = async (session: string): Promise<Ctx> => {
    if (!isSessionName(session)) code("not_found");
    let h: AssignHistory | undefined;
    try { h = await d.assigns(session); } catch { h = undefined; }
    const ctx = load(session);
    if (h === undefined) code("failed");
    const byId = new Map(h.assigns.map((a) => [a.id, a]));
    for (const a of ctx.q.assigns) byId.set(a.id, a); // the live log is the newer one
    return { ...ctx, q: { ...ctx.q, assigns: [...byId.values()].sort((a, b) => a.ts - b.ts) }, incomplete: h.incomplete };
  };
  const isKnown = (ctx: Ctx, id: string): boolean =>
    ctx.q.assigns.some((a) => a.id === id || a.entryId === id) || ctx.q.entries.some((e) => e.id === id);

  const appendWork = (session: string, ev: WorkEvent): WorkResultCode | undefined => {
    const r = d.work.append(session, ev);
    return r === "ok" ? undefined : r === "full" ? "full" : "failed";
  };
  const appendQ = (session: string, ev: QueueEvent): WorkResultCode | undefined => {
    const r = appendQueue(d.dir, session, ev);
    return r === "ok" ? undefined : r === "full" ? "full" : "failed";
  };
  const workFold = (session: string): WorkFoldResult | undefined => {
    const r = d.work.read(session);
    return r.ok ? r.fold : undefined;
  };
  const queueNow = (session: string): QueueState | undefined => {
    const r = readQueue(d.dir, session);
    return r !== undefined && r.state === "ok" ? r.q : undefined;
  };

  const missionIdFor = (session: string, op: string): string => `m-${sha256(`mission:${session}:${op}`).slice(0, 8)}`;
  const idForOp = (session: string, op: string, kind: string): string => sha256(`${kind}:${session}:${op}`).slice(0, 8);

  const memberWhy = (record: TeamRecord, key: string): WorkResultCode | undefined => {
    if (key === "lead") return undefined;
    const m = record.members.find((x) => x.key === key);
    if (m === undefined) return "member";
    if (m.state === "leaving") return "leaving";
    if (m.foreign === true) return "foreign";
    if (m.state === "joining") return "joining";
    return undefined;
  };

  const missionObj = (fold: WorkFoldResult, id: string | undefined): { mission?: BriefMission; err?: WorkResultCode } => {
    if (id === undefined) return {};
    const m = fold.missions.find((x) => x.id === id);
    if (m === undefined) return { err: "not_found" };
    return { mission: { title: m.title, ...(m.criteria.length > 0 ? { criteria: [...m.criteria] } : {}) } };
  };

  /** The newest stored version of the brief. Never the project file: agents can write there. */
  const storedBrief = (session: string, a: Assign): string | undefined => {
    const sha = d.work.briefSha(session, a.id) ?? (a.entryId !== undefined ? d.work.briefSha(session, a.entryId) : undefined);
    if (sha === undefined) return undefined;
    const r = d.blobs !== undefined ? d.blobs.read(session, sha) : d.workDir !== undefined ? readBlob(d.workDir, session, sha) : undefined;
    if (r === undefined || !r.ok || createHash("sha256").update(r.data).digest("hex") !== sha) return undefined;
    return r.data.toString("utf8");
  };
  const readEntryBrief = (session: string, a: Assign): ParsedBrief | undefined => {
    const text = storedBrief(session, a);
    return text === undefined ? undefined : parseBrief(text);
  };

  /** Writes a new brief. An existing file is taken over when it has the same bytes (a retry), and replaced when
   *  the server wrote it and no open entry uses it (but `except`): a leftover of a move or a cancelled rework. */
  const writeOrReuse = (ctx: Ctx, name: string, text: string, except?: string): { ok: true; path: string; sha: string } | { ok: false; why: string } => {
    const projectDir = ctx.record.dir;
    const r = writeBrief(projectDir, name, text, uid);
    if (r.ok) return { ok: true, path: r.path, sha: r.sha256 };
    if (r.why !== "brief already exists") return r;
    const path = `${projectDir}/.herdr-team/briefs/${name}.md`;
    const c = checkBrief(path, { uid, gid });
    if (!c.ok) return { ok: false, why: c.why };
    const f = readPrivateFile(path, BRIEF_MAX_BYTES, { requireUid: uid });
    if (!f.ok) return { ok: false, why: "brief unreadable" };
    if (f.text === text) return { ok: true, path, sha: sha256(text) };
    const found = sha256(f.text);
    if (!ctx.fold.briefs.some((b) => b.sha === found)
      || ctx.q.entries.some((e) => e.brief === path && e.id !== except && e.dropped !== true && !isClosed(e))) return { ok: false, why: "brief already exists" };
    const w = replaceBrief(projectDir, name, text, uid);
    return w.ok ? { ok: true, path: w.path, sha: w.sha256 } : w;
  };

  const storeBlob = (session: string, text: string): WorkResultCode | undefined => {
    const buf = Buffer.from(text, "utf8");
    const r = d.blobs !== undefined ? d.blobs.put(session, buf)
      : d.workDir !== undefined ? putBytes(d.workDir, session, buf)
      : undefined;
    if (r !== undefined && r.ok) return undefined;
    return r?.why === "full" ? "full" : "failed";
  };

  const result = (op: string, ok: true, ids?: string[]): WorkResultMsg => ({ t: "work.result", op, ok: true, ...(ids !== undefined ? { ids } : {}) });
  const failed = (op: string, c: WorkResultCode, ids?: string[]): WorkResultMsg => ({ t: "work.result", op, ok: false, code: c, ...(ids !== undefined ? { ids } : {}) });

  // ---- step 2: assign.create / outside work --------------------------------------------

  interface EmitTaskEntry {
    session: string; ctx: Ctx; op: string; ts: number;
    id: string; task: string; worker: string;
    title: string; qTitle: string; text: string; expect?: string; extra?: string;
    to: BriefTo; origin?: BriefOrigin; mission?: BriefMission;
    missionId?: string; pri?: QueuePriority; immediate?: true; approval?: true; review?: string;
    replaces?: string; caller: AddCaller; ext?: string;
  }
  type EmitResult = { ok: true; id: string; task: string } | { ok: false; code: WorkResultCode; why?: string };

  /** [w114-b4] The shared end of an assignment: blob, brief file, brief event, queue add (in this synchronous order). */
  const emitTaskEntry = (a: EmitTaskEntry): EmitResult => {
    let text: string;
    try {
      text = briefText({
        kind: "task", task: a.task, prefix: a.ctx.team.prefix, title: a.title, text: a.text,
        ...(a.expect !== undefined ? { expect: a.expect } : {}), ...(a.extra !== undefined ? { extra: a.extra } : {}),
        to: a.to, ...(a.origin !== undefined ? { origin: a.origin } : {}),
        ...(a.mission !== undefined ? { mission: a.mission } : {}),
      });
    } catch { return { ok: false, code: "text" }; }
    const be = storeBlob(a.session, text);
    if (be !== undefined) return { ok: false, code: be };
    const wr = writeOrReuse(a.ctx, a.task, text);
    if (!wr.ok) return { ok: false, code: "failed" };
    const bErr = appendWork(a.session, { t: "brief", ts: a.ts, op: a.op, a: a.id, sha: wr.sha });
    if (bErr !== undefined) return { ok: false, code: bErr };
    const ae = addEntry({
      dir: d.dir, session: a.session, worker: a.worker, briefPath: wr.path, caller: a.caller, by: "lead",
      now: a.ts, at: a.ts, ...(a.immediate === true ? { immediate: true as const } : {}),
      title: a.qTitle, ...(a.missionId !== undefined ? { mission: a.missionId } : {}),
      ...(a.pri !== undefined ? { pri: a.pri } : {}),
      ...(a.approval === true ? { approval: true as const } : {}),
      ...(a.review !== undefined ? { review: a.review } : {}),
      ...(a.replaces !== undefined ? { replaces: a.replaces } : {}),
      ...(a.ext !== undefined ? { ext: a.ext } : {}),
      rand: () => a.id,
    } as never);
    if (!ae.ok) {
      const c: WorkResultCode = ae.code === "full" ? "full"
        : ae.why.includes("leaving") ? "leaving" : ae.why.includes("unknown role") ? "member" : ae.why.includes("review") ? "member" : "failed";
      return { ok: false, code: c, why: ae.why };
    }
    return { ok: true, id: ae.id, task: a.task };
  };

  async function assignCreate(msg: Extract<WorkClientMsg, { t: "assign.create" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    const session = msg.session;
    let opPlanned: string[] | undefined;
    let wroteAny = false;
    const targets: { key: string; part?: string }[] = msg.to === "lead" ? [{ key: "lead" }] : msg.to.map((x) => ({ key: x.key, ...(x.part !== undefined ? { part: x.part } : {}) }));
    try {
      let ctx = await loadAll(session);
      if (d.hasQueueCli !== undefined && !d.hasQueueCli()) code("no_cli");
      const now = d.now();
      for (const t of targets) {
        const why = memberWhy(ctx.record, t.key);
        if (why !== undefined) code(why);
      }
      if (msg.review !== undefined && targets.some((t) => t.key === msg.review)) code("member");
      if (msg.mission !== undefined && !ctx.fold.missions.some((m) => m.id === msg.mission)) code("not_found");
      if (msg.idea !== undefined) {
        if (d.ideas === undefined) code("failed");
        const ir = d.ideas.read(session);
        if (ir === undefined) code("failed");
        if (ir.state === "too_large") code("full");
        if (!ir.items.some((x) => x.id === msg.idea)) code("not_found");
      }
      let replacesExt: string | undefined;
      let replacesOrigin: BriefOrigin | undefined;
      if (msg.replaces !== undefined) {
        const all = [...ctx.q.assigns, ...ctx.q.entries];
        const old = all.find((x) => x.id === msg.replaces);
        if (old === undefined) code("not_found");
        const closed = (old as Assign).dropped === true || isClosed(old as Assign) || (old as QueueEntry).dropped === true || isClosed(old as QueueEntry);
        if (!closed) code("changed");
        replacesExt = (old as Assign).ext ?? (old as QueueEntry).ext;
        const oldBrief = readEntryBrief(session, old as Assign);
        const oldOrigin = oldBrief?.origin;
        if (replacesExt !== undefined && oldOrigin?.requestId !== replacesExt) code("failed");
        if (oldOrigin !== undefined) {
          replacesOrigin = oldOrigin;
          replacesExt = replacesExt ?? oldOrigin.requestId;
        }
      }
      const payload = assignCreateHash(msg);
      const req = d.work.requestByOp(session, msg.op);
      let planned: string[];
      if (req !== undefined) {
        if (req.hash !== payload || req.planned.length !== targets.length) code("changed");
        // none of its entries anywhere (a restore, an archive that is gone): never queue the work a second time.
        // [lc98-x6 r10-7] Exception: this process saw every add of the op fail, so a retry may add them now.
        if (!req.planned.some((id) => isKnown(ctx, id)) && !failedCreates.has(failedKey(session, msg.op))) code("changed");
        planned = [...req.planned];
      } else {
        const used = [...ctx.q.entries.map((e) => e.id), ...ctx.q.assigns.map((a) => a.id)];
        planned = [];
        for (let i = 0; i < targets.length; i++) {
          const id = newId(used, d.rand);
          used.push(id);
          planned.push(id);
        }
        const err = appendWork(session, { t: "request", ts: now, op: msg.op, hash: payload, planned });
        if (err !== undefined) { log("assign.create", session, err, [], { op: msg.op, login: o.login }); return failed(msg.op, err); }
        ctx = { ...ctx, fold: load(session, false).fold }; // fresh fold with the request
      }
      opPlanned = planned;
      const root = `w${planned[0]!}`;
      let missionId = msg.mission;
      let mission: BriefMission | undefined;
      let pendingMission: { mid: string; objective: string } | undefined;
      if (msg.newMission !== undefined) {
        const mid = missionIdFor(session, msg.op);
        const latest = workFold(session)!;
        const found = latest.missions.find((m) => m.id === mid);
        if (found === undefined) {
          const objective = clipNorm(msg.text, WORK_OBJECTIVE_MAX) ?? msg.newMission;
          // [lc98-x4 r7-7] do not write mission.create until the first entry is queued; the same op adds it on retry
          pendingMission = { mid, objective };
          mission = { title: msg.newMission };
        } else mission = { title: found.title, ...(found.criteria.length > 0 ? { criteria: [...found.criteria] } : {}) };
        missionId = mid;
      } else if (missionId !== undefined) {
        const mo = missionObj(ctx.fold, missionId);
        if (mo.err !== undefined) code(mo.err);
        mission = mo.mission;
      }
      const missionWasCompleted = missionId !== undefined && ctx.fold.missions.find((m) => m.id === missionId)?.state === "completed";
      let missionActive = false;
      const ensureMissionActive = (): WorkResultCode | undefined => {
        if (!missionWasCompleted || missionActive || missionId === undefined) return undefined;
        missionActive = true;
        return appendWork(session, { t: "mission.state", ts: now, op: msg.op, id: missionId, to: "active" });
      };
      let missionEnsured = false;
      const ensureMission = (): WorkResultCode | undefined => {
        if (pendingMission === undefined || missionEnsured) return undefined;
        const latest = workFold(session);
        if (latest === undefined) return "failed";
        if (!latest.missions.some((m) => m.id === pendingMission!.mid)) {
          const err = appendWork(session, {
            t: "mission.create", ts: now, op: msg.op, id: pendingMission.mid,
            title: msg.newMission!, objective: pendingMission.objective,
            ...(msg.idea !== undefined ? { ideas: [msg.idea] } : {}),
          });
          if (err !== undefined) return err;
        }
        missionEnsured = true;
        return undefined;
      };
      const qTitle = safeTitle(msg.title) || safeTitle(firstLine(msg.text)) || root;
      const perMember: NonNullable<WorkResultMsg["perMember"]> = [];
      const okIds: string[] = [];
      let firstFail: WorkResultCode | undefined;
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]!;
        const id = planned[i]!;
        const task = t.key === "lead" ? root : `${root}-${t.key}`;
        const fresh = queueNow(session);
        if (fresh === undefined) { perMember.push({ key: t.key, ok: false, code: "failed" }); firstFail ??= "failed"; continue; }
        const existed = fresh.assigns.find((a) => a.id === id) ?? fresh.entries.find((e) => e.id === id) ?? ctx.q.assigns.find((a) => a.id === id);
        if (existed !== undefined) {
          const exTask = (existed as Assign).task;
          perMember.push({ key: t.key, ok: true, id, task: exTask });
          okIds.push(id);
          wroteAny = true;
          failedCreates.delete(failedKey(session, msg.op));
          const me = ensureMission();
          if (me !== undefined) { firstFail ??= me; break; }
          const ma0 = ensureMissionActive();
          if (ma0 !== undefined) { firstFail ??= ma0; break; }
          continue;
        }
        const member = t.key === "lead" ? undefined : ctx.record.members.find((m) => m.key === t.key);
        const readOnly = member?.access === "read";
        const to: BriefTo = t.key === "lead" ? "lead" : { key: t.key, ...(readOnly ? { readOnly: true } : {}), ...(t.part !== undefined ? { responsibility: t.part } : {}) };
        const em = emitTaskEntry({
          session, ctx, op: msg.op, ts: now, id, task, worker: t.key,
          title: msg.title, qTitle, text: msg.text,
          ...(msg.expect !== undefined ? { expect: msg.expect } : {}),
          ...(msg.extra !== undefined ? { extra: msg.extra } : {}),
          to,
          ...(mission !== undefined ? { mission } : {}),
          ...(missionId !== undefined ? { missionId } : {}),
          ...(msg.start === "now" ? { immediate: true as const } : {}),
          ...(msg.pri !== "normal" ? { pri: msg.pri } : {}),
          ...(msg.approval ? { approval: true as const } : {}),
          ...(msg.review !== undefined ? { review: msg.review } : {}),
          ...(msg.replaces !== undefined ? { replaces: msg.replaces } : {}),
          ...(replacesOrigin !== undefined ? { origin: replacesOrigin } : {}),
          ...(replacesExt !== undefined ? { ext: replacesExt } : {}),
          caller: { owner: true },
        });
        if (!em.ok) { perMember.push({ key: t.key, ok: false, code: em.code }); firstFail ??= em.code; continue; }
        perMember.push({ key: t.key, ok: true, id: em.id, task });
        okIds.push(em.id);
        wroteAny = true;
        failedCreates.delete(failedKey(session, msg.op)); // [lc98-x8 V7] one add succeeded clears the all-failed mark
        const me = ensureMission();
        if (me !== undefined) { firstFail ??= me; break; }
        const ma1 = ensureMissionActive();
        if (ma1 !== undefined) { firstFail ??= ma1; break; }
      }
      if (msg.idea !== undefined && okIds.length > 0) {
        const ir2 = d.ideas!.append(session, { op: "meta", id: msg.idea, task: root });
        if (ir2 !== "ok") {
          const c: WorkResultCode = ir2 === "full" ? "full" : ir2 === "not_found" ? "not_found" : "failed";
          log("assign.create", session, c, okIds, { op: msg.op, login: o.login });
          return { t: "work.result", op: msg.op, ok: false, code: c, ...(okIds.length > 0 ? { ids: okIds } : {}), perMember };
        }
      }
      if (firstFail !== undefined) {
        if (okIds.length === 0 && opPlanned !== undefined) noteFailedCreate(session, msg.op);
        log("assign.create", session, firstFail, okIds, { op: msg.op, login: o.login });
        return { t: "work.result", op: msg.op, ok: false, code: firstFail, ...(okIds.length > 0 ? { ids: okIds } : {}), perMember };
      }
      if (msg.steerLead === true && msg.to === "lead" && msg.start === "now" && okIds.length === 1) {
        await steerLead(session, planned[0]!, o);
      }
      log("assign.create", session, "ok", planned, { op: msg.op, login: o.login });
      return { t: "work.result", op: msg.op, ok: true, ids: planned, perMember };
    } catch (e) {
      const c: WorkResultCode = e instanceof Code ? e.code : "failed";
      const ids = e instanceof Code ? e.ids : undefined;
      if (!wroteAny && opPlanned !== undefined) noteFailedCreate(session, msg.op); // [lc98-x8 V7]/[lc98-x9 W1] only an all-adds-failed op is retryable
      log("assign.create", session, c, ids ?? [], { op: msg.op, login: o.login });
      return failed(msg.op, c, ids);
    }
  }

  /** [w114-b4] Creates one outside assignment for the lead: all awaits (history load) first, then the writes in one
   *  synchronous block through emitTaskEntry. No request event (no owner proof), no immediate flag, never steerLead. */
  async function createOutside(input: OutsideAssignmentInput): Promise<OutsideAssignmentResult> {
    let opForLog: string | undefined;
    const finish = (r: OutsideAssignmentResult): OutsideAssignmentResult => {
      if (opForLog !== undefined) log("assign.outside", input.session, r.ok ? "ok" : r.code, [input.id], { op: opForLog });
      return r;
    };
    try {
      const session = input.session;
      if (!isSessionName(session)) return { ok: false, code: "not_found" };
      if (typeof input.id !== "string" || !/^[0-9a-f]{8}$/.test(input.id)) return { ok: false, code: "failed", why: "bad assignment id" };
      if (typeof input.requestId !== "string" || !EXT_RE.test(input.requestId)) return { ok: false, code: "failed", why: "bad request id" };
      if (typeof input.title !== "string" || typeof input.text !== "string") return { ok: false, code: "text" };
      if (!isTitle(input.title) || /^[\s]*$/.test(input.text)) return { ok: false, code: "text" };
      if (input.expect !== undefined && typeof input.expect !== "string") return { ok: false, code: "text" };
      if (input.review !== undefined && input.review !== null && typeof input.review !== "string") return { ok: false, code: "failed", why: "bad reviewer" };
      if (input.priority !== undefined && input.priority !== "normal" && input.priority !== "low") return { ok: false, code: "failed", why: "bad priority" };
      if (input.commit !== undefined && typeof input.commit !== "function") return { ok: false, code: "failed", why: "bad commit" };
      const op = input.op ?? sha256(`outside:${session}:${input.requestId}`).slice(0, 16);
      if (typeof op !== "string" || !WORK_OP_RE.test(op)) return { ok: false, code: "failed", why: "bad op" };
      opForLog = op;
      const ctx = await loadAll(session);
      if (d.hasQueueCli !== undefined && !d.hasQueueCli()) return finish({ ok: false, code: "no_cli" });
      if (input.review === "lead") return finish({ ok: false, code: "member" });
      if (typeof input.review === "string") {
        const why = memberWhy(ctx.record, input.review);
        if (why !== undefined) return finish({ ok: false, code: why });
      }
      if (d.work.isOwnerEntry(session, input.id)) return finish({ ok: false, code: "changed", why: "assignment id has owner proof" });
      const existingA = ctx.q.assigns.find((x) => x.id === input.id || x.entryId === input.id);
      const existingE = ctx.q.entries.find((x) => x.id === input.id);
      const existing = existingA ?? existingE;
      if (existing !== undefined) {
        const exExt = existingA?.ext ?? existingE?.ext;
        const exOwner = existingA?.owner === true || existingE?.owner === true;
        const dropped = existingA?.dropped === true || existingE?.dropped === true;
        const closed = isClosed(existingA ?? {}) || isClosed(existingE ?? {});
        if (exExt === input.requestId && existing.worker === "lead" && exOwner && !dropped && !closed) {
          return finish({ ok: true, id: input.id, task: existing.task });
        }
        return finish({ ok: false, code: "changed", why: "assignment id already used or closed" });
      }
      const now = d.now();
      const task = `w${input.id}`;
      const qTitle = safeTitle(input.title) || safeTitle(firstLine(input.text)) || task;
      if (input.commit !== undefined && input.commit() !== true) return finish({ ok: false, code: "changed", why: "approval changed" });
      const em = emitTaskEntry({
        session, ctx, op, ts: now, id: input.id, task, worker: "lead",
        title: input.title, qTitle, text: input.text,
        ...(input.expect !== undefined && input.expect !== "" ? { expect: input.expect } : {}),
        to: "lead", origin: { label: input.label, requestId: input.requestId },
        ...(input.priority === "low" ? { pri: "low" as const } : {}),
        ...(input.approval === true ? { approval: true as const } : {}),
        ...(typeof input.review === "string" ? { review: input.review } : {}),
        caller: { outside: input.requestId }, ext: input.requestId,
      });
      return finish(em);
    } catch (e) {
      return finish({ ok: false, code: e instanceof Code ? e.code : "failed" });
    }
  }

  // ---- step 6: steering the lead (2.4, N1) ------------------------------------------------

  async function steerLead(session: string, id: string, o: WorkWriteContext): Promise<void> {
    try {
      const paused = d.pausedSessions?.();
      if (paused === undefined || paused.has(session)) return; // budget pause: no steering
      const record = d.record(session);
      if (record === null || record === "unusable" || record === "other-project") return;
      const team = d.team(session);
      if (!team.ok) return;
      const tree = d.tree(session);
      if (tree === undefined) return;
      const lm = matchLead(tree, { pane: team.leadPane, terminal: team.leadTerminal });
      if (!lm.matches || lm.p === undefined || lm.p.status !== "working" || lm.p.gen === undefined) return;
      if (d.paused?.(session, team.leadPane) === true) return;
      if (d.promptLimiter === undefined) return;
      if (!d.promptLimiter.takeLogin(o.login ?? "")) return;
      if (!d.promptLimiter.takeGlobal()) return;
      const q = queueNow(session);
      if (q === undefined) return;
      const entry = q.entries.find((e) => e.id === id);
      if (entry === undefined || entry.sentAt !== undefined || entry.dropped === true || isClosed(entry)) return;
      if (isHeld(q, "lead") || ownerBriefCheck(d.work, uid)(session, entry) !== undefined) return;
      const b = checkBrief(entry.brief, { uid, gid });
      if (!b.ok || b.dir !== record.dir || b.task !== entry.task) return;
      let text: string;
      try { text = entry.ext !== undefined ? goOutsideText({ task: entry.task, brief: entry.brief }) : goLeadText({ task: entry.task, brief: entry.brief }); } catch { return; }
      const pausedNow = d.pausedSessions?.();
      if (pausedNow === undefined || pausedNow.has(session)) return;
      if (d.paused?.(session, team.leadPane) === true) return;
      if (appendQ(session, { t: "sent", id: entry.id, ts: d.now() }) !== undefined) return;
      let outcome: "ok" | "unconfirmed" | "failed" = "ok";
      try {
        await d.prompt(session, team.leadPane, tree.instance, lm.p.gen, text, {
          requireEmpty: true,
          ...(d.paused !== undefined ? { paused: () => d.paused!(session, team.leadPane) === true } : {}),
        });
      } catch (e) {
        const ec = e instanceof Error ? e.message : "";
        if (UNSENT_CODES.has(ec)) {
          appendQueue(d.dir, session, { t: "unsent", id: entry.id });
          outcome = "failed";
        } else outcome = ec === "unconfirmed" ? "unconfirmed" : "failed";
      }
      log("assign.steer", session, outcome, [id], { login: o.login });
    } catch { /* steering never fails the create */ }
  }

  // ---- step 3: edit, move, cancel ---------------------------------------------------------

  const entryOf = (q: QueueState, a: Assign | undefined, id: string): QueueEntry | undefined => {
    const eid = a?.entryId ?? id;
    return q.entries.find((e) => e.id === eid);
  };
  const queued = (q: QueueState, id: string): { a: Assign; e: QueueEntry } | undefined => {
    const a = q.assigns.find((x) => x.id === id) ?? q.assigns.find((x) => x.entryId === id);
    if (a === undefined) return undefined;
    const e = entryOf(q, a, id);
    if (e === undefined || e.sentAt !== undefined || e.dropped === true || isClosed(e)) return undefined;
    if (a.sentAt !== undefined || a.dropped === true || isClosed(a)) return undefined;
    return { a, e };
  };

  async function assignEdit(msg: Extract<WorkClientMsg, { t: "assign.edit" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = load(msg.session);
      const qe = queued(ctx.q, msg.id);
      if (qe === undefined) {
        const any = ctx.q.assigns.find((x) => x.id === msg.id || x.entryId === msg.id) ?? ctx.q.entries.find((x) => x.id === msg.id);
        if (any === undefined) code("not_found");
        code("started");
      }
      const { a, e } = qe;
      // only the owner's own brief is rewritten; one the lead wrote keeps its file, byte for byte
      const owned = d.work.isOwnerEntry(msg.session, e.id);
      if (!owned && (msg.text !== undefined || msg.expect !== undefined || msg.extra !== undefined)) code("failed");
      // [w114-b4] an entry of outside work (also its owner-ordered rework) never takes a new title or priority
      if (e.ext !== undefined && (msg.title !== undefined || msg.pri !== undefined)) code("failed");
      const old = owned ? readEntryBrief(msg.session, a) : undefined;
      if (owned && old === undefined) code("failed");
      let origin: BriefOrigin | undefined;
      if (owned) {
        origin = old?.origin;
        if (e.ext !== undefined && origin?.requestId !== e.ext) code("failed");
      }
      const text = msg.text ?? old?.text ?? "";
      let title = msg.title !== undefined ? msg.title : a.title;
      if (title === "") title = safeTitle(firstLine(text)) || a.title;
      if (typeof title !== "string" || title === "" || title.length > 80) code("text");
      let pri = a.pri;
      if (msg.pri !== undefined) pri = msg.pri === "normal" ? undefined : msg.pri;
      let missionId = a.mission;
      let mission: BriefMission | undefined;
      let missionChanged = false;
      if (msg.mission !== undefined) {
        if (msg.mission === null || msg.mission === "") {
          missionId = undefined;
          missionChanged = a.mission !== undefined;
        } else {
          if (!ctx.fold.missions.some((m) => m.id === msg.mission)) code("not_found");
          missionId = msg.mission;
          mission = missionObj(ctx.fold, missionId).mission;
          missionChanged = a.mission !== missionId;
        }
      } else if (missionId !== undefined) {
        const mo = missionObj(ctx.fold, missionId);
        if (mo.err !== undefined) code(mo.err);
        mission = mo.mission;
      }
      if (msg.approval !== undefined && msg.approval !== (a.approval === true)) code("failed");
      if (msg.review !== undefined) {
        const want = msg.review === null || msg.review === "" ? undefined : msg.review;
        if (want !== a.review) code("failed");
      }
      if (old !== undefined) {
        const member = a.worker === "lead" ? undefined : ctx.record.members.find((m) => m.key === a.worker);
        const readOnly = member?.access === "read";
        const expect = msg.expect !== undefined ? (msg.expect === "" ? undefined : msg.expect) : old.expect;
        const extra = msg.extra !== undefined ? (msg.extra === "" ? undefined : msg.extra) : old.extra;
        let to: BriefTo;
        if (a.worker === "lead") to = "lead";
        else if (readOnly) to = { key: a.worker, readOnly: true, ...(old.responsibility !== undefined ? { responsibility: old.responsibility } : {}) };
        else if (old.responsibility !== undefined) to = { key: a.worker, responsibility: old.responsibility };
        else to = { key: a.worker };
        let brief = "";
        try {
          brief = briefText({
            kind: old.kind, task: a.task, prefix: ctx.team.prefix, title, text,
            ...(expect !== undefined ? { expect } : {}), ...(extra !== undefined ? { extra } : {}), to,
            ...(origin !== undefined ? { origin } : {}),
            ...(mission !== undefined ? { mission } : {}),
            ...(old.ownerNote !== undefined ? { ownerNote: old.ownerNote } : {}),
            ...(old.revision !== undefined ? { revision: old.revision } : {}),
            ...(old.rootTask !== undefined ? { rootTask: old.rootTask } : {}),
            ...(old.data !== undefined ? { data: old.data } : {}),
          });
        } catch { code("text"); }
        const be = storeBlob(msg.session, brief);
        if (be !== undefined) code(be);
        const before = storedBrief(msg.session, a);
        const wr = replaceBrief(ctx.record.dir, a.task, brief, uid);
        if (!wr.ok) code("failed");
        const evErr = appendWork(msg.session, { t: "brief", ts: d.now(), op: msg.op, a: a.id, sha: wr.sha256 });
        if (evErr !== undefined) {
          // delivery refuses a file that is not the recorded version: put the old one back, unless the new one was
          // recorded after all (written, only the sync failed)
          if (before !== undefined && d.work.briefSha(msg.session, a.id) !== wr.sha256) replaceBrief(ctx.record.dir, a.task, before, uid);
          code(evErr);
        }
      }
      const changes: Partial<Extract<QueueEvent, { t: "amend" }>> = {};
      if (title !== a.title) changes.title = title;
      if (pri !== a.pri) changes.pri = pri === undefined ? null : pri;
      if (missionChanged) changes.mission = missionId ?? "";
      if (Object.keys(changes).length > 0) {
        const ae = appendQ(msg.session, { t: "amend", id: e.id, ts: d.now(), ...changes });
        if (ae !== undefined) code(ae);
      }
      log("assign.edit", msg.session, "ok", [a.id], { op: msg.op, login: o.login });
      return result(msg.op, true, [a.id]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("assign.edit", msg.session, c, [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  async function assignMove(msg: Extract<WorkClientMsg, { t: "assign.move" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = await loadAll(msg.session);
      const payload = opHash(msg);
      const newId8 = idForOp(msg.session, msg.op, "move");
      const req = d.work.requestByOp(msg.session, msg.op);
      if (req !== undefined) {
        if (req.hash !== payload) code("changed");
        // a known move: its entry is there, or it is never queued again
        if (!isKnown(ctx, newId8)) code("changed");
        const prev = entryOf(ctx.q, ctx.q.assigns.find((x) => x.id === msg.id || x.entryId === msg.id), msg.id);
        if (prev !== undefined && prev.dropped !== true && !isClosed(prev)) { // stopped between add and drop
          const next = ctx.q.entries.find((x) => x.id === newId8);
          const drop = prev.sentAt === undefined ? prev : next?.sentAt === undefined ? next : undefined;
          if (drop !== undefined && appendQ(msg.session, { t: "drop", id: drop.id, ts: d.now(), by: "lead" }) !== undefined) code("failed");
          if (prev.sentAt !== undefined) code("started");
        }
        log("assign.move", msg.session, "ok", [newId8], { op: msg.op, login: o.login });
        return result(msg.op, true, [newId8]);
      }
      const qe = queued(ctx.q, msg.id);
      if (qe === undefined) {
        const any = ctx.q.assigns.find((x) => x.id === msg.id || x.entryId === msg.id) ?? ctx.q.entries.find((x) => x.id === msg.id);
        if (any === undefined) code("not_found");
        code("started");
      }
      const { a, e } = qe;
      if (Array.isArray(msg.to) && msg.to.length !== 1) code("failed");
      const target = msg.to === "lead" ? { key: "lead" as const } : { key: msg.to[0]!.key, ...(msg.to[0]!.part !== undefined ? { part: msg.to[0]!.part } : {}) };
      const why = memberWhy(ctx.record, target.key);
      if (why !== undefined) code(why);
      if (target.key === a.worker) { log("assign.move", msg.session, "ok", [a.id], { op: msg.op, login: o.login }); return result(msg.op, true, [a.id]); }
      if (!d.work.isOwnerEntry(msg.session, e.id)) code("failed"); // the new entry is the owner's: only their own text
      const old = readEntryBrief(msg.session, a);
      if (old === undefined) code("failed");
      let origin: BriefOrigin | undefined = old.origin;
      if (e.ext !== undefined && origin?.requestId !== e.ext) code("failed");
      const copiedExt = e.ext ?? origin?.requestId;
      const task = movedTask(a, target.key, newId8);
      const member = target.key === "lead" ? undefined : ctx.record.members.find((x) => x.key === target.key);
      const readOnly = member?.access === "read";
      const resp = target.part ?? old.responsibility;
      let to: BriefTo;
      if (target.key === "lead") to = "lead";
      else if (readOnly) to = { key: target.key, readOnly: true, ...(resp !== undefined ? { responsibility: resp } : {}) };
      else if (resp !== undefined) to = { key: target.key, responsibility: resp };
      else to = { key: target.key };
      let mission: BriefMission | undefined;
      if (a.mission !== undefined) {
        const mo = missionObj(ctx.fold, a.mission);
        if (mo.err !== undefined) code(mo.err);
        mission = mo.mission;
      }
      let brief = "";
      try {
        brief = briefText({
          kind: old.kind, task, prefix: ctx.team.prefix, title: a.title, text: old.text,
          ...(old.expect !== undefined ? { expect: old.expect } : {}), ...(old.extra !== undefined ? { extra: old.extra } : {}), to,
          ...(origin !== undefined ? { origin } : {}),
          ...(mission !== undefined ? { mission } : {}),
          ...(old.ownerNote !== undefined ? { ownerNote: old.ownerNote } : {}),
          ...(old.revision !== undefined ? { revision: old.revision } : {}),
          ...(old.rootTask !== undefined ? { rootTask: old.rootTask } : {}),
          ...(old.data !== undefined ? { data: old.data } : {}),
        });
      } catch { code("text"); }
      const now = d.now();
      const be = storeBlob(msg.session, brief);
      if (be !== undefined) code(be);
      const wr = writeOrReuse(ctx, task, brief, e.id);
      if (!wr.ok) code("failed");
      const rErr = appendWork(msg.session, { t: "request", ts: now, op: msg.op, hash: payload, planned: [newId8] });
      if (rErr !== undefined) code(rErr);
      const bErr = appendWork(msg.session, { t: "brief", ts: now, op: msg.op, a: newId8, sha: wr.sha });
      if (bErr !== undefined) code(bErr);
      const qTitle = safeTitle(a.title) || task;
      const ae = addEntry({
        dir: d.dir, session: msg.session, worker: target.key, briefPath: wr.path, caller: { owner: true }, by: "lead",
        now, at: now, ...(a.now === true ? { immediate: true as const } : {}),
        title: qTitle, ...(a.kind === "review" ? { kind: "review" as const } : {}),
        ...(a.mission !== undefined ? { mission: a.mission } : {}),
        ...(a.pri !== undefined ? { pri: a.pri } : {}),
        ...(a.approval === true ? { approval: true as const } : {}),
        ...(a.review !== undefined && a.review !== target.key ? { review: a.review } : {}),
        ...(a.parent !== undefined ? { parent: a.parent } : {}),
        ...(a.revises !== undefined ? { revises: a.revises } : {}),
        ...(copiedExt !== undefined ? { ext: copiedExt } : {}),
        replaces: a.id,
        rand: () => newId8,
      } as never);
      if (!ae.ok) {
        const c: WorkResultCode = ae.code === "full" ? "full" : ae.why.includes("leaving") ? "leaving" : ae.why.includes("unknown role") ? "member" : "failed";
        code(c);
      }
      const curQ = queueNow(msg.session);
      if (curQ === undefined) code("failed");
      const oldEntry = curQ.entries.find((x) => x.id === e.id);
      if (oldEntry !== undefined && !oldEntry.dropped && !isClosed(oldEntry)) {
        const dr = appendQ(msg.session, { t: "drop", id: oldEntry.id, ts: now, by: "lead" });
        if (dr !== undefined) code(dr);
      }
      log("assign.move", msg.session, "ok", [newId8], { op: msg.op, login: o.login });
      return result(msg.op, true, [newId8]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("assign.move", msg.session, c, [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  const paneOf = (ctx: Ctx, worker: string): { pane: string; instance: string; gen: string } | undefined => {
    const tree = d.tree(ctx.session);
    if (tree === undefined) return undefined;
    if (worker === "lead") {
      const lm = matchLead(tree, { pane: ctx.team.leadPane, terminal: ctx.team.leadTerminal });
      return lm.matches && lm.p !== undefined && lm.p.gen !== undefined ? { pane: ctx.team.leadPane, instance: tree.instance, gen: lm.p.gen } : undefined;
    }
    if (!Object.hasOwn(ctx.team.roles, worker)) return undefined;
    const rec = ctx.team.roles[worker]!;
    const m = matchWorker(tree, rec, worker);
    return m.matches && m.p !== undefined && m.p.gen !== undefined ? { pane: rec.pane, instance: tree.instance, gen: m.p.gen } : undefined;
  };

  async function assignCancel(msg: Extract<WorkClientMsg, { t: "assign.cancel" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = load(msg.session);
      const a = ctx.q.assigns.find((x) => x.id === msg.id) ?? ctx.q.assigns.find((x) => x.entryId === msg.id);
      const e = entryOf(ctx.q, a, msg.id);
      if (a === undefined && e === undefined) code("not_found");
      const now = d.now();
      if (msg.mode === "queued") {
        if (e === undefined) code("started");
        if (e.dropped === true || isClosed(e) || a?.dropped === true || (a !== undefined && isClosed(a))) {
          log("assign.cancel", msg.session, "ok", [a?.id ?? e.id], { op: msg.op, login: o.login });
          return result(msg.op, true, [a?.id ?? e.id]);
        }
        if (e.sentAt !== undefined) code("started");
        const dr = appendQ(msg.session, { t: "drop", id: e.id, ts: now, by: "lead" });
        if (dr !== undefined) code(dr);
        log("assign.cancel", msg.session, "ok", [a?.id ?? e.id], { op: msg.op, login: o.login });
        return result(msg.op, true, [a?.id ?? e.id]);
      }
      if (a === undefined) code("started");
      if (msg.mode === "stop") {
        if (a.doneAt !== undefined || a.dropped === true || a.cancelFinal === true) code("changed");
        if (a.cancelTs !== undefined) { log("assign.cancel", msg.session, "ok", [a.id], { op: msg.op, login: o.login }); return result(msg.op, true, [a.id]); }
        if (e !== undefined && e.sentAt === undefined) code("changed"); // never sent: nothing to stop
        const target = paneOf(ctx, a.worker);
        if (target === undefined) code("busy");
        const limiter = o.limiter ?? d.promptLimiter;
        if (limiter === undefined) code("busy");
        if (!limiter.takeLogin(o.login ?? "")) code("busy");
        if (!limiter.takeGlobal()) code("busy");
        if (!TASK_RE.test(a.task)) code("busy");
        const partCount = a.worker !== "lead" ? 0 : ctx.q.assigns.filter((x) =>
          x.parent === a.task && x.id !== a.id && x.dir === a.dir && x.dropped !== true && !isClosed(x)).length;
        const readOnly = a.worker !== "lead" && ctx.record.members.find((m) => m.key === a.worker)?.access === "read";
        const text = partCount > 0
          ? `Stop ${a.task}: stop its open parts too and close them, then run herdr-queue done ${a.task}`
          : readOnly
            ? `Stop ${a.task} and tell ${ctx.team.prefix}.lead`
            : `Stop ${a.task}, leave the files as they are, then run herdr-queue done ${a.task}`;
        // fresh recheck right before the prompt: the assignment must still be open
        const q = queueNow(msg.session);
        const nowA = q?.assigns.find((x) => x.id === a.id);
        if (q === undefined || nowA === undefined || nowA.dropped === true || isClosed(nowA) || nowA.cancelTs !== undefined) code("changed");
        const nowE = entryOf(q, nowA, nowA.id);
        if (nowE !== undefined && (nowE.dropped === true || isClosed(nowE) || nowE.sentAt === undefined)) code("changed");
        if (d.paused?.(msg.session, target.pane) === true) code("busy");
        try {
          await d.prompt(msg.session, target.pane, target.instance, target.gen, text, {
            requireEmpty: true,
            ...(d.paused !== undefined ? { paused: () => d.paused!(msg.session, target.pane) === true } : {}),
          });
        } catch (err) {
          // [lc98-x4 T3] only an `unconfirmed` reply means the text may have arrived; anything else
          // (failed socket, refusal) surely typed nothing and must not record a cancel
          if ((err instanceof Error ? err.message : "") !== "unconfirmed") code("busy");
        }
        const cr = appendQ(msg.session, { t: "cancel", id: nowE?.id ?? nowA.id, ts: d.now() });
        if (cr !== undefined) code(cr);
        log("assign.cancel", msg.session, "ok", [a.id], { op: msg.op, login: o.login });
        return result(msg.op, true, [a.id]);
      }
      // final: only when the server sees the member idle or offline
      if (a.cancelFinal === true || a.dropped === true || a.doneAt !== undefined) {
        if (a.cancelFinal === true) { log("assign.cancel", msg.session, "ok", [a.id], { op: msg.op, login: o.login }); return result(msg.op, true, [a.id]); }
        code("changed");
      }
      // offline = the hub says the session is stopped; after a lost connection the tree is missing or old
      const state = d.sessions?.().find((x) => x.name === msg.session)?.state;
      const tree = d.tree(msg.session);
      let idle = state === "stopped";
      if (!idle && tree !== undefined && (state === undefined || state === "running")) {
        const paneId = a.worker === "lead" ? ctx.team.leadPane
          : Object.hasOwn(ctx.team.roles, a.worker) ? ctx.team.roles[a.worker]!.pane
          : ctx.record.members.find((m) => m.key === a.worker)?.pane;
        const p = paneId !== undefined && Object.hasOwn(tree.panes, paneId) ? tree.panes[paneId] : undefined;
        idle = p === undefined || p.status === "idle" || p.status === "done";
      }
      if (!idle) code("changed");
      const cr = appendQ(msg.session, { t: "cancel", id: e?.id ?? a.id, ts: now, final: true });
      if (cr !== undefined) code(cr);
      log("assign.cancel", msg.session, "ok", [a.id], { op: msg.op, login: o.login });
      return result(msg.op, true, [a.id]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("assign.cancel", msg.session, c, [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  /** [lc109] closed work events already in the log, keyed by op: idempotency for assign.done without a request event. */
  const closedByOp = (session: string): { op: string; a: string }[] => {
    const text = d.work.text(session);
    if (text === undefined) return [];
    const out: { op: string; a: string }[] = [];
    for (const line of text.split("\n").slice(0, -1)) {
      if (line === "") continue;
      const e = parseWorkLine(line);
      if (e !== undefined && e.t === "closed") out.push({ op: e.op, a: e.a });
    }
    return out;
  };

  async function assignDone(msg: Extract<WorkClientMsg, { t: "assign.done" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = load(msg.session);
      const a = ctx.q.assigns.find((x) => x.id === msg.id) ?? ctx.q.assigns.find((x) => x.entryId === msg.id);
      if (a === undefined) code("not_found");
      // same op twice: one queue done and one closed work event; a different id with that op is refused
      const prior = closedByOp(msg.session).find((x) => x.op === msg.op);
      if (prior !== undefined) {
        if (prior.a !== a.id) code("changed");
        log("assign.done", msg.session, "ok", [a.id], { op: msg.op, login: o.login });
        return result(msg.op, true, [a.id]);
      }
      const openPartsOf = (q: QueueState, cur: Assign): Assign[] =>
        cur.worker !== "lead" ? [] : q.assigns.filter((x) =>
          x.parent === cur.task && x.id !== cur.id && x.dir === cur.dir && x.dropped !== true && !isClosed(x));
      const eligible = (cur: Assign): boolean => {
        if (cur.dropped === true || isClosed(cur)) return false;
        if (cur.cancelTs !== undefined) return false; // stopping: not shown for Mark as done
        if (cur.entryId !== undefined && cur.sentAt === undefined) return false; // queued: use Cancel
        return true;
      };
      if (!eligible(a)) code("changed");
      const parts = openPartsOf(ctx.q, a);
      if (parts.length > 0) {
        log("assign.done", msg.session, "open_work", parts.map((x) => x.id), { op: msg.op, login: o.login });
        return failed(msg.op, "open_work", parts.map((x) => x.id).slice(0, 24));
      }
      // fresh re-read immediately before the writes, no await between the checks and the appends
      const q = queueNow(msg.session);
      if (q === undefined) code("failed");
      const cur = q.assigns.find((x) => x.id === a.id);
      if (cur === undefined || !eligible(cur)) code("changed");
      const partsNow = openPartsOf(q, cur);
      if (partsNow.length > 0) {
        log("assign.done", msg.session, "open_work", partsNow.map((x) => x.id), { op: msg.op, login: o.login });
        return failed(msg.op, "open_work", partsNow.map((x) => x.id).slice(0, 24));
      }
      const now = d.now();
      // order: queue done (by lead, so older CLIs accept it), then the work closed event
      const qe = appendQ(msg.session, { t: "done", task: cur.task, worker: cur.worker, by: "lead", ts: now });
      if (qe !== undefined) code(qe);
      const we = appendWork(msg.session, { t: "closed", ts: now, op: msg.op, a: cur.id });
      // if only the second write fails: still ok, with an audit line; Activity then names the role
      log("assign.done", msg.session, we === undefined ? "ok" : "failed", [cur.id], { op: msg.op, login: o.login });
      return result(msg.op, true, [cur.id]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      const ids = e instanceof Code ? e.ids : undefined;
      log("assign.done", msg.session, c, ids ?? [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c, ids);
    }
  }

  // ---- step 4: missions -------------------------------------------------------------------

  const checkIdeas = (session: string, ids: readonly string[] | undefined): WorkResultCode | undefined => {
    if (ids === undefined || ids.length === 0) return undefined;
    if (d.ideas === undefined) return "failed";
    const r = d.ideas.read(session);
    if (r === undefined) return "failed";
    if (r.state === "too_large") return "full";
    for (const id of ids) if (!r.items.some((x) => x.id === id)) return "not_found";
    return undefined;
  };

  function missionCreate(msg: Extract<WorkClientMsg, { t: "mission.create" }>, o: WorkWriteContext): WorkResultMsg {
    try {
      const ctx = load(msg.session, false);
      const ic = checkIdeas(msg.session, msg.ideas);
      if (ic !== undefined) code(ic);
      const id = missionIdFor(msg.session, msg.op);
      if (!ctx.fold.missions.some((m) => m.id === id)) {
        const err = appendWork(msg.session, {
          t: "mission.create", ts: d.now(), op: msg.op, id, title: msg.title, objective: msg.objective,
          ...(msg.criteria !== undefined ? { criteria: [...msg.criteria] } : {}),
          ...(msg.ideas !== undefined ? { ideas: [...msg.ideas] } : {}),
          ...(msg.labels !== undefined ? { labels: [...msg.labels] } : {}),
        });
        if (err !== undefined) code(err);
      }
      log("mission.create", msg.session, "ok", [], { op: msg.op, login: o.login });
      return result(msg.op, true);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("mission.create", msg.session, c, [], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  function missionEdit(msg: Extract<WorkClientMsg, { t: "mission.edit" }>, o: WorkWriteContext): WorkResultMsg {
    try {
      const ctx = load(msg.session, false);
      const m = ctx.fold.missions.find((x) => x.id === msg.id);
      if (m === undefined) code("not_found");
      if (m.rev !== msg.rev) code("changed");
      const ic = checkIdeas(msg.session, msg.ideas);
      if (ic !== undefined) code(ic);
      const err = appendWork(msg.session, {
        t: "mission.edit", ts: d.now(), op: msg.op, id: msg.id, rev: msg.rev,
        ...(msg.title !== undefined ? { title: msg.title } : {}),
        ...(msg.objective !== undefined ? { objective: msg.objective } : {}),
        ...(msg.criteria !== undefined ? { criteria: [...msg.criteria] } : {}),
        ...(msg.ideas !== undefined ? { ideas: [...msg.ideas] } : {}),
        ...(msg.labels !== undefined ? { labels: [...msg.labels] } : {}),
      });
      if (err !== undefined) code(err);
      log("mission.edit", msg.session, "ok", [], { op: msg.op, login: o.login });
      return result(msg.op, true);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("mission.edit", msg.session, c, [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  const newestTaskOf = (list: readonly Assign[]): Assign[] => {
    const revised = new Set<string>();
    for (const x of list) if (x.revises !== undefined) revised.add(x.revises);
    const leaves = list.filter((x) => !revised.has(x.id));
    const pool = leaves.length > 0 ? leaves : [...list];
    return pool;
  };
  const newestAssign = (list: readonly Assign[]): Assign =>
    newestTaskOf(list).reduce((best, x) => (x.ts >= best.ts ? x : best));

  /** [lc98-w4d] Chains as workviews sees them: review-only chains attach by `parent`; for the mission gate
   *  only task chains count (review-only work is not mission progress). Open = every state except done/cancelled. */
  const openWorkInMission = (ctx: Ctx, missionId: string, now: number): string[] => {
    const raw = chainsOf(ctx.q.assigns);
    const chains: { root: string; tasks: Assign[]; reviews: Assign[] }[] = [];
    const reviewOnly: { root: string; reviews: Assign[] }[] = [];
    for (const ch of raw) {
      const tasks = ch.assignments.filter((a) => a.kind !== "review");
      const reviews = ch.assignments.filter((a) => a.kind === "review");
      if (tasks.length === 0) { if (reviews.length > 0) reviewOnly.push({ root: ch.root, reviews }); continue; }
      chains.push({ root: ch.root, tasks, reviews });
    }
    const lookup = new Map<string, { tasks: Assign[]; reviews: Assign[] }>();
    for (const ch of chains) {
      for (const a of [...ch.tasks, ...ch.reviews]) lookup.set(a.id, ch);
      for (const a of ch.tasks) { if (!lookup.has(a.task)) lookup.set(a.task, ch); if (!lookup.has(a.id)) lookup.set(a.id, ch); }
      if (!lookup.has(ch.root)) lookup.set(ch.root, ch);
    }
    for (const ro of reviewOnly) {
      let target: { tasks: Assign[]; reviews: Assign[] } | undefined;
      for (const r of ro.reviews) { if (r.parent !== undefined) target = lookup.get(r.parent); if (target !== undefined) break; }
      if (target !== undefined) target.reviews.push(...ro.reviews);
    }
    const open: string[] = [];
    for (const ch of chains) {
      if (!ch.tasks.some((a) => a.mission === missionId)) continue;
      const cur = newestAssign(ch.tasks);
      const revs = revisionsOf(ch.tasks);
      const newest = revs.at(-1);
      const newestDigest = newest !== undefined ? hash(revisionDigestInput(newest)) : undefined;
      const st = workState({
        assignment: cur, chain: [...ch.tasks, ...ch.reviews], reviews: ctx.fold.reviews, requests: ctx.fold.requests, now,
        ...(newestDigest !== undefined ? { newestDigest } : {}),
      });
      if (st.state !== "done" && st.state !== "cancelled") open.push(cur.id);
    }
    return open;
  };

  async function missionState(msg: Extract<WorkClientMsg, { t: "mission.state" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = msg.to === "completed" ? await loadAll(msg.session) : load(msg.session, true);
      const m = ctx.fold.missions.find((x) => x.id === msg.id);
      if (m === undefined) code("not_found");
      if (msg.to === "completed") {
        if (ctx.incomplete) code("failed"); // work that cannot be read may still be open
        const open = openWorkInMission(ctx, msg.id, d.now());
        if (open.length > 0) {
          log("mission.state", msg.session, "open_work", open, { op: msg.op, login: o.login });
          return { t: "work.result", op: msg.op, ok: false, code: "open_work", ids: open.slice(0, 24) };
        }
      }
      const err = appendWork(msg.session, {
        t: "mission.state", ts: d.now(), op: msg.op, id: msg.id, to: msg.to,
        ...(msg.criteria !== undefined ? { criteria: [...msg.criteria] } : {}),
      });
      if (err !== undefined) code(err);
      log("mission.state", msg.session, "ok", [], { op: msg.op, login: o.login });
      return result(msg.op, true);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("mission.state", msg.session, c, [msg.id], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  async function missionLink(msg: Extract<WorkClientMsg, { t: "mission.link" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = await loadAll(msg.session);
      if (!ctx.fold.missions.some((m) => m.id === msg.id)) code("not_found");
      const a = ctx.q.assigns.find((x) => x.id === msg.assignment);
      if (a === undefined) code("not_found");
      const e = entryOf(ctx.q, a, a.id);
      if (!msg.on && a.mission !== msg.id) code("not_found");
      const err = appendQ(msg.session, { t: "amend", id: e?.id ?? a.entryId ?? a.id, ts: d.now(), mission: msg.on ? msg.id : "" });
      if (err !== undefined) code(err);
      log("mission.link", msg.session, "ok", [a.id], { op: msg.op, login: o.login });
      return result(msg.op, true);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("mission.link", msg.session, c, [msg.assignment], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  // ---- step 5: reviews --------------------------------------------------------------------

  interface ReviewInfo { root: string; baseTask: string; chain: readonly Assign[]; newestTask: Assign; revision: WorkRevision; digest: string; }
  const reviewInfo = (ctx: Ctx, aId: string): ReviewInfo | undefined => {
    const chain = chainsOf(ctx.q.assigns).find((c) => c.assignments.some((a) => a.id === aId));
    if (chain === undefined) return undefined;
    const tasks = chain.assignments.filter((a) => a.kind !== "review");
    if (tasks.length === 0) return undefined;
    const revs = revisionsOf(tasks);
    const revision = revs.at(-1);
    if (revision === undefined) return undefined;
    const newestTask = tasks.find((a) => a.id === revision.assignmentId) ?? tasks.reduce((b, x) => (x.ts >= b.ts ? x : b));
    const rootAssign = chain.assignments.find((a) => a.id === chain.root) ?? tasks[0]!;
    return { root: chain.root, baseTask: rootAssign.task, chain: chain.assignments, newestTask, revision, digest: hash(revisionDigestInput(revision)) };
  };

  /** [w114-b5] Shared lookup lives in locateOutsideOrigin; this keeps the reviewRequest call site unchanged. */
  const locateOrigin = (ctx: Ctx, info: ReviewInfo, old?: ParsedBrief): OutsideOrigin =>
    locateOutsideOrigin({
      session: ctx.session,
      q: ctx.q,
      work: d.work,
      ...(d.blobs !== undefined ? { blobs: d.blobs } : {}),
      ...(d.workDir !== undefined ? { workDir: d.workDir } : {}),
    }, info, old);

  async function reviewApprove(msg: Extract<WorkClientMsg, { t: "review.approve" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = await loadAll(msg.session);
      const info = reviewInfo(ctx, msg.a);
      if (info === undefined) code("not_found");
      if (msg.rev !== info.revision.rev || msg.digest !== info.digest) code("changed");
      const existing = ctx.fold.reviews.find((r) => r.op === msg.op);
      if (existing !== undefined) {
        if (existing.a === info.root && existing.rev === info.revision.rev && existing.digest === info.digest && existing.verdict === "approved") {
          log("review.approve", msg.session, "ok", [info.root], { op: msg.op, login: o.login });
          return result(msg.op, true, [info.root]);
        }
        code("changed");
      }
      const err = appendWork(msg.session, {
        t: "review", ts: d.now(), op: msg.op, a: info.root, rev: info.revision.rev, digest: info.digest, verdict: "approved",
      });
      if (err !== undefined) code(err);
      log("review.approve", msg.session, "ok", [info.root], { op: msg.op, login: o.login });
      return result(msg.op, true, [info.root]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("review.approve", msg.session, c, [msg.a], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  async function reviewChanges(msg: Extract<WorkClientMsg, { t: "review.changes" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = await loadAll(msg.session);
      const info = reviewInfo(ctx, msg.a);
      if (info === undefined) code("not_found");
      const reworkId = idForOp(msg.session, msg.op, "rework");
      const payload = opHash(msg);
      const req = d.work.requestByOp(msg.session, msg.op);
      if (req !== undefined) {
        if (req.hash !== payload || !isKnown(ctx, reworkId)) code("changed");
        log("review.changes", msg.session, "ok", [reworkId], { op: msg.op, login: o.login });
        return result(msg.op, true, [reworkId]);
      }
      if (msg.rev !== info.revision.rev || msg.digest !== info.digest) code("changed");
      const targetKey = msg.to ?? info.newestTask.worker;
      const why = memberWhy(ctx.record, targetKey);
      if (why !== undefined) code(why);
      const existing = ctx.fold.reviews.find((r) => r.op === msg.op);
      if (existing !== undefined) {
        if (existing.a !== info.root || existing.rev !== info.revision.rev || existing.digest !== info.digest || existing.verdict !== "changes" || existing.note !== msg.note) code("changed");
      }
      // one rework at a time: a second one would be paid and delivered after the first
      if (info.chain.some((x) => x.kind !== "review" && x.dropped !== true && !isClosed(x))) code("changed");
      const old = readEntryBrief(msg.session, info.newestTask); // none stored: the rework goes on without it
      const located = locateOrigin(ctx, info, old);
      const ext = located.ext;
      const origin = located.origin ?? (ext !== undefined ? { label: "unknown assistant", requestId: ext } : undefined);
      const now = d.now();
      if (existing === undefined) {
        const err = appendWork(msg.session, {
          t: "review", ts: now, op: msg.op, a: info.root, rev: info.revision.rev, digest: info.digest, verdict: "changes", note: msg.note,
        });
        if (err !== undefined) code(err);
      }
      const reopenId = info.newestTask.mission;
      if (reopenId !== undefined && ctx.fold.missions.find((m) => m.id === reopenId)?.state === "completed") {
        const err = appendWork(msg.session, { t: "mission.state", ts: now, op: msg.op, id: reopenId, to: "active" });
        if (err !== undefined) code(err);
      }
      let reworkTask: string;
      try { reworkTask = reworkName(info.baseTask, info.revision.rev); } catch { code("failed"); }
      const title = old?.title || info.newestTask.title;
      const qTitle = safeTitle(info.newestTask.title) || safeTitle(title) || reworkTask;
      const member = targetKey === "lead" ? undefined : ctx.record.members.find((x) => x.key === targetKey);
      const readOnly = member?.access === "read";
      const resp = old?.responsibility;
      let to: BriefTo;
      if (targetKey === "lead") to = "lead";
      else if (readOnly) to = { key: targetKey, readOnly: true, ...(resp !== undefined ? { responsibility: resp } : {}) };
      else if (resp !== undefined) to = { key: targetKey, responsibility: resp };
      else to = { key: targetKey };
      let mission: BriefMission | undefined;
      if (info.newestTask.mission !== undefined) {
        const mo = missionObj(ctx.fold, info.newestTask.mission);
        mission = mo.mission;
      }
      let brief: string;
      try {
        brief = briefText({
          kind: "rework", task: reworkTask, prefix: ctx.team.prefix, title, text: old?.text ?? "", to,
          ...(old?.expect !== undefined ? { expect: old.expect } : {}), ...(old?.extra !== undefined ? { extra: old.extra } : {}),
          ...(origin !== undefined ? { origin } : {}),
          ...(mission !== undefined ? { mission } : {}),
          ownerNote: msg.note, revision: info.revision.rev, rootTask: info.baseTask,
          data: { files: info.revision.files.map((f) => f.name) },
        });
      } catch { code("text"); }
      const be = storeBlob(msg.session, brief);
      if (be !== undefined) code(be);
      const wr = writeOrReuse(ctx, reworkTask, brief);
      if (!wr.ok) code("failed");
      const rErr = appendWork(msg.session, { t: "request", ts: now, op: msg.op, hash: payload, planned: [reworkId] });
      if (rErr !== undefined) code(rErr);
      const bErr = appendWork(msg.session, { t: "brief", ts: now, op: msg.op, a: reworkId, sha: wr.sha });
      if (bErr !== undefined) code(bErr);
      const ae = addEntry({
        dir: d.dir, session: msg.session, worker: targetKey, briefPath: wr.path, caller: { owner: true }, by: "lead",
        now, at: now, immediate: true as const, title: qTitle,
        ...(info.newestTask.mission !== undefined ? { mission: info.newestTask.mission } : {}),
        ...(info.newestTask.pri !== undefined ? { pri: info.newestTask.pri } : {}),
        ...(info.newestTask.approval === true ? { approval: true as const } : {}),
        ...(info.newestTask.review !== undefined && info.newestTask.review !== targetKey ? { review: info.newestTask.review } : {}),
        ...(info.newestTask.parent !== undefined ? { parent: info.newestTask.parent } : {}),
        ...(ext !== undefined ? { ext } : {}),
        revises: info.root,
        rand: () => reworkId,
      } as never);
      if (!ae.ok) {
        const c: WorkResultCode = ae.code === "full" ? "full" : ae.why.includes("leaving") ? "leaving" : ae.why.includes("unknown role") ? "member" : "failed";
        code(c);
      }
      log("review.changes", msg.session, "ok", [reworkId], { op: msg.op, login: o.login });
      return result(msg.op, true, [reworkId]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("review.changes", msg.session, c, [msg.a], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  async function reviewRequest(msg: Extract<WorkClientMsg, { t: "review.request" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      const ctx = await loadAll(msg.session);
      if (ctx.incomplete) code("failed");
      const info = reviewInfo(ctx, msg.a);
      if (info === undefined) code("not_found");
      if (msg.rev !== undefined && msg.rev !== info.revision.rev) code("changed");
      if (msg.digest !== undefined && msg.digest !== info.digest) code("changed");
      const tasks = info.chain.filter((x) => x.kind !== "review").sort((x, y) => x.ts - y.ts);
      const rootAssign = tasks[0];
      if (rootAssign === undefined) code("not_found");
      const newestTask = tasks.find((x) => x.id === info.revision.assignmentId) ?? tasks[tasks.length - 1]!;
      if (newestTask.doneAt === undefined || newestTask.dropped === true || newestTask.cancelTs !== undefined || newestTask.cancelFinal === true) code("changed");
      const target = [...tasks].reverse().find((x) => x.review !== undefined && x.doneAt !== undefined && x.dropped !== true && x.cancelTs === undefined) ?? newestTask;
      const configured = newestTask.review;
      // [lc98-x8 step 5] a configured reviewer who left, is foreign/joining or is now the author cannot be used,
      // so another valid `to` must be accepted instead of refusing every choice.
      const usable = (key: string | undefined): key is string =>
        key !== undefined && key !== newestTask.worker && key !== target.worker && memberWhy(ctx.record, key) === undefined;
      const chosenConfigured = usable(configured) ? configured : undefined;
      const chosenTarget = usable(target.review) ? target.review : undefined;
      const chosen = chosenConfigured ?? chosenTarget;
      const reviewer = msg.to ?? chosen;
      if (reviewer === undefined) code("member");
      if (msg.to !== undefined && chosenConfigured !== undefined && msg.to !== chosenConfigured) code("member");
      if (reviewer === newestTask.worker || reviewer === target.worker) code("member");
      const why = memberWhy(ctx.record, reviewer);
      if (why !== undefined) code(why);
      const rootTask = rootAssign.task;
      if (!TASK_RE.test(rootTask)) code("failed");
      let reviewTask: string;
      try { reviewTask = reviewName(rootTask, info.revision.rev); } catch { code("failed"); }
      const entryId = sha256(`review-entry:${msg.session}:${reviewTask}`).slice(0, 8);
      const payload = opHash(msg);
      const req = d.work.requestByOp(msg.session, msg.op);
      if (req !== undefined) {
        if (req.hash !== payload || req.planned.length !== 1 || req.planned[0] !== entryId) code("changed");
        if (isKnown(ctx, entryId)) {
          log("review.request", msg.session, "ok", [entryId], { op: msg.op, login: o.login });
          return result(msg.op, true, [entryId]);
        }
      }
      // [lc98-x8 V6] always check: a same-op retry after an add failure must not queue a review after a verdict/entry exists
      const exists = ctx.q.assigns.some((x) => x.id === entryId || (x.kind === "review" && x.task === reviewTask))
        || ctx.q.entries.some((e) => e.task === reviewTask || e.id === entryId)
        || ctx.fold.reviews.some((r) => r.a === info.root && r.rev === info.revision.rev);
      if (exists) code("changed");
      const located = locateOrigin(ctx, info);
      const origin = located.origin ?? (located.ext !== undefined ? { label: "unknown assistant", requestId: located.ext } : undefined);
      const now = d.now();
      const member = reviewer === "lead" ? undefined : ctx.record.members.find((x) => x.key === reviewer);
      const readOnly = member?.access === "read";
      const to: BriefTo = reviewer === "lead" ? "lead" : { key: reviewer, ...(readOnly ? { readOnly: true } : {}) };
      const title = safeTitle(`Review ${target.title || rootTask}`) || `Review ${reviewTask}`;
      let brief: string;
      try {
        brief = briefText({
          kind: "review", task: reviewTask, prefix: ctx.team.prefix, title, text: "", to,
          ...(origin !== undefined ? { origin } : {}),
          rootTask, revision: info.revision.rev, data: { files: info.revision.files.map((f) => f.name) },
        });
      } catch { code("text"); }
      const be = storeBlob(msg.session, brief);
      if (be !== undefined) code(be);
      const wr = writeOrReuse(ctx, reviewTask, brief);
      if (!wr.ok) code("failed");
      if (req === undefined) {
        const rErr = appendWork(msg.session, { t: "request", ts: now, op: msg.op, hash: payload, planned: [entryId] });
        if (rErr !== undefined) code(rErr);
      }
      if (d.work.briefSha(msg.session, entryId) !== wr.sha) {
        const bErr = appendWork(msg.session, { t: "brief", ts: now, op: msg.op, a: entryId, sha: wr.sha });
        if (bErr !== undefined) code(bErr);
      }
      const liveTarget = ctx.q.entries.some((e) => e.id === target.id) || ctx.q.assigns.some((a) => a.id === target.id && a.entryId !== undefined);
      const caller = target.review === reviewer && liveTarget ? { review: target.id } : { owner: true };
      const ae = addEntry({
        dir: d.dir, session: msg.session, worker: reviewer, briefPath: wr.path, caller, by: "lead",
        now, at: now, title, kind: "review", parent: rootTask,
        ...(origin !== undefined ? { ext: origin.requestId } : {}), rand: () => entryId,
      } as never);
      if (!ae.ok) {
        const c: WorkResultCode = ae.code === "full" ? "full" : ae.why.includes("leaving") ? "leaving" : ae.why.includes("review") || ae.why.includes("unknown role") ? "member" : "failed";
        code(c);
      }
      log("review.request", msg.session, "ok", [ae.id], { op: msg.op, login: o.login });
      return result(msg.op, true, [ae.id]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("review.request", msg.session, c, [msg.a], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  // ---- step 6: decision for pane.prompt with ask ------------------------------------------

  /** [lc113-a1] the owner's "Already answered": closes one question as a decision event, idempotently.
   *  [lc113-a1fix] no record.json needed: the ask's own dir gives the validated team state. */
  async function askClose(msg: Extract<WorkClientMsg, { t: "ask.close" }>, o: WorkWriteContext): Promise<WorkResultMsg> {
    try {
      if (!isSessionName(msg.session)) code("not_found");
      if (d.sessionKnown !== undefined && !d.sessionKnown(msg.session)) code("no_team");
      if (d.isContainer?.(msg.session) === true) code("container");
      const read = d.work.read(msg.session);
      if (!read.ok) code("failed");
      const r = readQueue(d.dir, msg.session);
      if (r === undefined) code("failed");
      if (r.state === "too_large") code("full");
      const existing = read.fold.decisions.find((d) => d.op === msg.op);
      if (existing !== undefined) {
        if (existing.ask !== msg.ask) code("changed");
        log("ask.close", msg.session, "ok", [msg.ask], { op: msg.op, login: o.login });
        return result(msg.op, true, [msg.ask]);
      }
      const ask = [...r.q.asks.values()].find((a) => a.id === msg.ask);
      if (ask === undefined) code("not_found");
      if (!readTeam(ask.dir, msg.session, { uid }).ok) code("no_team");
      if (read.fold.decisions.some((d) => d.ask === ask.id)) {
        log("ask.close", msg.session, "ok", [msg.ask], { op: msg.op, login: o.login });
        return result(msg.op, true, [msg.ask]);
      }
      const err = appendWork(msg.session, {
        t: "decision", ts: d.now(), op: msg.op, ask: ask.id,
        ...(ask.task !== undefined ? { task: ask.task } : {}), text: ASK_CLOSED_TEXT,
      });
      if (err !== undefined) code(err);
      log("ask.close", msg.session, "ok", [msg.ask], { op: msg.op, login: o.login });
      return result(msg.op, true, [msg.ask]);
    } catch (e) {
      const c = e instanceof Code ? e.code : "failed";
      log("ask.close", msg.session, c, [msg.ask], { op: msg.op, login: o.login });
      return failed(msg.op, c);
    }
  }

  /** Writes the decision event for an open ask in this session; false = no open ask, bad text or not the lead pane. */
  function recordDecision(session: string, askId: string, rawText: string, o: WorkWriteContext & { op?: string; pane?: string } = {}): boolean {
    if (!isSessionName(session) || d.sessionKnown?.(session) === false || d.isContainer?.(session) === true) return false;
    const r = readQueue(d.dir, session);
    if (r === undefined || r.state !== "ok") return false;
    const ask = [...r.q.asks.values()].find((a) => a.id === askId);
    if (ask === undefined) return false;
    // [lc113-a1fix] the team comes from the ask's own dir, not record.json; only its lead pane closes a question
    const team = readTeam(ask.dir, session, { uid });
    if (!team.ok || o.pane === undefined || o.pane !== team.leadPane) return false;
    if (typeof rawText !== "string" || ILL_FORMED.test(rawText)) return false;
    const text = clipNorm(rawText, WORK_DECISION_MAX); // [lc113-a1] a 201+ char answer still closes
    if (text === undefined) return false;
    // an id that is already decided returns true without a second event
    const w = d.work.read(session);
    if (w.ok && w.fold.decisions.some((x) => x.ask === ask.id)) return true;
    const ts = d.now();
    const op = o.op !== undefined && WORK_OP_RE.test(o.op) ? o.op : sha256(`decision:${session}:${askId}:${ts}`).slice(0, 16);
    const err = appendWork(session, { t: "decision", ts, op, ask: ask.id, ...(ask.task !== undefined ? { task: ask.task } : {}), text });
    if (err !== undefined) return false;
    log("pane.decision", session, "ok", [askId], { op, login: o.login });
    return true;
  }

  async function handle(msg: WorkClientMsg, o: WorkWriteContext = {}): Promise<WorkResultMsg | undefined> {
    if (!isWorkWriteMsg(msg)) return undefined;
    switch (msg.t) {
      case "assign.create": return assignCreate(msg, o);
      case "assign.edit": return assignEdit(msg, o);
      case "assign.move": return assignMove(msg, o);
      case "assign.cancel": return assignCancel(msg, o);
      case "assign.done": return assignDone(msg, o);
      case "mission.create": return missionCreate(msg, o);
      case "mission.edit": return missionEdit(msg, o);
      case "mission.state": return missionState(msg, o);
      case "mission.link": return missionLink(msg, o);
      case "review.approve": return reviewApprove(msg, o);
      case "review.changes": return reviewChanges(msg, o);
      case "review.request": return reviewRequest(msg, o);
      case "ask.close": return askClose(msg, o);
    }
  }

  return { handle, recordDecision, createOutside };
}

export type WorkWrites = ReturnType<typeof createWorkWrites>;
