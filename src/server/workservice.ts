// lc98-w4e: the work service. Reads (queue live + history, work store, team record, observed facts)
// into workviews, answers work.journal and the briefing, exposes subscriptions and the tick work
// (late report copies and one automatic review per done). Writes go through workwrites; nothing
// here opens a project path except the bounded late-report copy through checkDoc + ingestFile.
import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isSessionName } from "./ids.ts";
import { matchLead, matchWorker } from "./workermatch.ts";
import { readTeam, appendQueue, addEntry, checkDoc, readQueue, teamDirOf, queueWorkers, type RecordRead, type Team } from "./queuefile.ts";
import { readPrivateFile } from "./privatefile.ts";
import { BRIEF_MAX_BYTES } from "../shared/queue.ts";
import { writeBrief, replaceBrief, briefText, reviewName, safeTitle, type BriefTo } from "./workbrief.ts";
import { readBlob, readBlobHead, putBytes, ingestFile } from "./blobstore.ts";
import { createWorkWrites, ownerBriefCheck, isWorkWriteMsg, locateOutsideOrigin, type WorkWritesDeps, type WorkWriteMsg, type WorkWriteContext, type AssignHistory } from "./workwrites.ts";
import type { OutsideGate } from "./workerqueue.ts";
import { FEED_WINDOW_MS } from "../shared/teamfeed.ts";
import { ASK_MAX_AGE_MS } from "../shared/queueview.ts";
import { bareHistory, chainLinks, createPick, withLive, type ChainLinks, type OldHistory, type ProgressMap, type QueueHistory, type QueueHistoryReader } from "./queuehistory.ts";
import type { WorkStore } from "./workstore.ts";
import type { IdeasRead, IdeaInput } from "./ideasfile.ts";
import {
  workMissions, workMission, workAssignment, workDeliverables, workMembers, workMissionCounts, workDecisions,
  workDecisionCandidates, parseBriefFields, workIndex, assignmentFacts, type AssignmentFacts,
  type BriefFields, type WorkViewsInput, type WorkObserved, type WorkTeamInput, type WorkDecisionCandidates, workNeeds, workNeedsAt,
} from "./workviews.ts";
import type { DecisionAlerts, DecisionCandidates } from "./decisionalerts.ts";
import { tryFeedSlot } from "./feedlimit.ts";
import {
  chainsOf, revisionsOf, parseWorkLine, encodeWorkEvent, revisionDigestInput,
  type WorkEvent, type WorkFoldResult, type WorkRevision, type MissionRecord,
} from "../shared/work.ts";
import { journalOf, filterJournal, journalPage, type JournalEntry } from "../shared/journal.ts";
import { briefing } from "../shared/briefing.ts";
import { fixedPerson } from "../shared/people.ts";
import {
  isClosed, isHeld, lastSent, type Assign, type QueueState, type QueueEntry, type DeliverFile,
} from "../shared/queue.ts";
import {
  normalizeWorkText, revisionDigestInput as digestInput,
} from "../shared/work.ts";
import { workState, NO_RESULT_MS, STUCK_QUEUED_MS } from "../shared/workstate.ts";
import type { NeedsRow, ServerMsg, SessionTree } from "../shared/protocol.ts";
import type { TeamRecord, Member } from "../shared/members.ts";
import type {
  WorkBriefVersion, WorkClientMsg, WorkServerMsg, WorkResultMsg, WorkFileType,
} from "../shared/workproto.ts";
import { WORK_TITLE_MAX } from "../shared/work.ts";
import { TASK_RE } from "../shared/queue.ts";

export interface WorkServiceError { error: "not_found" | "failed" | "limit"; ref: string }
export type WorkHeadMsg = Extract<WorkServerMsg, { t: "work.head" }>;
export type NeedsMsg = Extract<ServerMsg, { t: "needs" }>;

export interface WorkServiceDeps {
  dir: string; // absolute queue dir
  workDir: string; // absolute work dir (<home>/.local/share/herdr-webui/work)
  work: WorkStore;
  history: QueueHistoryReader;
  hub: {
    sessions(): { name: string; state: string }[];
    tree(session: string): SessionTree | undefined;
    workedAt?(session: string, pane: string): number | undefined;
    prompt(session: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }): Promise<void>;
  };
  record(session: string): RecordRead;
  isContainer(session: string): boolean;
  /** [lc98-x13 9] the agents' herdr-queue wrapper is installed (default true for callers without the check). */
  hasQueueCli?: () => boolean;
  paused(session: string, pane: string): boolean;
  pausedSessions(): Set<string> | undefined;
  promptLimiter: { takeLogin(fp: string): boolean; takeGlobal(): boolean };
  waitingOf?(session: string, worker: string): "draft" | "no_editor" | undefined;
  ideas?: { read(session: string): IdeasRead | undefined; append(session: string, input: IdeaInput): "ok" | "full" | "failed" | "not_found" };
  now(): number;
  rand?(): string;
  hash?(input: string): string;
  uid?: number;
  gid?: number;
  audit?(event: string, fields: Record<string, string | number>, login?: string): void;
  /** [lc98-x7] team feed for the session (24 h messages in assignment rows). */
  feed?: {
    peek?(session: string): { entries: readonly import("../shared/teamfeed.ts").FeedEntry[] } | undefined;
    get(session: string): Promise<{ entries: readonly import("../shared/teamfeed.ts").FeedEntry[] } | undefined>;
  };
  /** Test seam: max late report copies per tick (default 5). */
  lateMax?: number;
  /** Test seam: blob reader (counts/denies file classification reads). */
  blobRead?: (workDir: string, session: string, sha: string) => ReturnType<typeof readBlob>;
  /** [w114-b5f] agent gate for automatic reviews of outside work; absent = no automatic review of outside work. */
  gate?: Pick<OutsideGate, "reviewAllowed">;
  /** [lc113-a2] opt-in decision alerts on the existing tick; absent = no decision alerts. */
  decisionAlerts?: Pick<DecisionAlerts, "check" | "forget">;
  /** [lc113-a2] test seam: candidate builder; default workDecisionCandidates (calls workviews stateOf). */
  decisionCandidates?: (input: WorkViewsInput) => WorkDecisionCandidates;
  /** [lc130-n] session-name prefixes the Home needs row leaves out (cfg.hideSessions). */
  hideSessions?: readonly string[];
  /** [w114e39fb-b8b] assistant label for an outside assignment's request id (design 11.2). */
  extLabel?: (requestId: string) => string | undefined;
  /** [lc130-n] test seam: needs row builder; default workNeeds. */
  needsRow?: (input: WorkViewsInput) => NeedsRow;
}

export interface WorkService {
  known(session: string): boolean;
  read(msg: Exclude<WorkClientMsg, WorkWriteMsg | { t: "work.sub" | "work.unsub" }>): Promise<WorkServerMsg | WorkServiceError>;
  write(msg: WorkWriteMsg, ctx?: WorkWriteContext): Promise<WorkResultMsg>;
  handle(msg: WorkClientMsg, ctx?: WorkWriteContext): Promise<WorkServerMsg | WorkServiceError | undefined>;
  subscribe(session: string, cb: (m: WorkHeadMsg) => void): () => void;
  /** [lc130-n] Home needs push: immediate answer, then one push per record change while subscribed. */
  subscribeNeeds(cb: (m: NeedsMsg) => void): () => void;
  rev(session: string): number;
  bump(session: string): void;
  recordDecision(session: string, askId: string, rawText: string, ctx?: { login?: string; op?: string; pane?: string }): boolean;
  decided(session: string): ReadonlySet<string>; // [lc113-a1] recorded decision ask ids
  tick(sessions: readonly string[]): void;
  assigns(session: string): AssignHistory | undefined;
  /** [w114e39fb-b10] One assignment from the live queue, the archive and the work log. undefined = could not
   *  be read; {} = all of it was read and nothing is known of the id. */
  requestFacts(session: string, id: string): AssignmentFacts | Record<string, never> | undefined;
  briefCheck: (session: string, entry: QueueEntry) => string | undefined;
  artifactLookup(session: string, a: string, rev: number, index: number): { name: string; sha: string; size: number } | undefined;
}

const SHA_RE = /^[0-9a-f]{64}$/;
const REVIEW_RETRY_MS = 10 * 60_000;
const LATE_MAX_AGE_MS = 60 * 60_000; // [lc98-x4] late report copies only for a done younger than 1 hour
const FILE_META_MAX = 10_000;
const TYPE_HEAD_BYTES = 8 * 1024; // as much as git looks at to call a file binary
const BASE_CACHE_MAX = 64;
const VIEW_CACHE_MAX = 32; // answers kept per state, each at most WORK_ANSWER_MAX_BYTES
const VIEW_UNREAD_MS = 60_000; // an answer built without a brief it could not read: that brief may be gone for good
const BRIEF_CACHE_MAX = 1024; // [lc98-x8 V8/r12-7] parsed sections + texts, larger than the old 256
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const EMPTY_WORK: WorkFoldResult = { missions: [], requests: [], briefs: [], reviews: [], decisions: [], skipped: 0 };
const EMPTY_QUEUE: QueueState = { entries: [], assigns: [], holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 };
const isTs = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const FILE_TYPE_SET: readonly string[] = ["markdown", "text", "code", "diff", "image", "pdf", "binary"];
const CODE_EXT = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "html", "htm", "xml", "svg", "css", "sh", "bash", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "cs", "php", "sql", "yml", "yaml", "toml", "ini"]);
const TEXT_EXT = new Set(["txt", "log", "csv", "tsv"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

/** The download route's byte rule (artifacthttp.ts typeOf), mapped to the wire file type. */
export function workFileType(name: string, data?: Buffer): WorkFileType {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  const ext = m === null ? "" : m[1]!.toLowerCase();
  if (data !== undefined) {
    const sw = (magic: string, at = 0): boolean => data.subarray(at, at + magic.length).equals(Buffer.from(magic, "latin1"));
    if (sw("\x89PNG\r\n\x1a\n") || sw("\xff\xd8\xff") || sw("GIF87a") || sw("GIF89a") || (sw("RIFF") && sw("WEBP", 8))) return "image";
    if (sw("%PDF-")) return "pdf";
    if (!data.includes(0) && isUtf8(data)) {
      if (ext === "md" || ext === "markdown") return "markdown";
      if (ext === "diff" || ext === "patch") return "diff";
      if (CODE_EXT.has(ext)) return "code";
      return "text";
    }
    return "binary";
  }
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "diff" || ext === "patch") return "diff";
  if (ext === "pdf") return "pdf";
  if (IMAGE_EXT.has(ext)) return "image";
  if (TEXT_EXT.has(ext)) return "text";
  if (CODE_EXT.has(ext)) return "code";
  return "binary";
}

const emptyQueue = (): QueueState => ({ ...EMPTY_QUEUE, entries: [], assigns: [], holds: new Set(), waits: new Map(), asks: new Map() });

const parseWorkEvents = (text: string): WorkEvent[] => {
  const out: WorkEvent[] = [];
  if (text === "") return out;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const e = parseWorkLine(line);
    if (e !== undefined) out.push(e);
  }
  return out;
};

const plainStr = (v: unknown): string | undefined => typeof v === "string" && v.length > 0 ? v : undefined;

export function createWorkService(d: WorkServiceDeps): WorkService {
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const gid = d.gid ?? (process.getgid?.() ?? 0);
  const hash = (s: string): string => {
    const out = d.hash?.(s);
    return typeof out === "string" && SHA_RE.test(out) ? out : sha256(s);
  };

  const known = (session: string): boolean => {
    if (!isSessionName(session)) return false;
    try {
      const list = d.hub.sessions();
      return Array.isArray(list) && list.some((s) => s !== null && typeof s === "object" && s.name === session);
    } catch { return false; }
  };

  const recordOf = (session: string): RecordRead => {
    try {
      const r = d.record(session);
      return r ?? null;
    } catch { return "unusable"; }
  };
  const recObj = (r: RecordRead): TeamRecord | undefined => r !== null && typeof r === "object" ? r : undefined;

  const teamState = (session: string): ({ ok: true } & Team) | { ok: false; why: string } => {
    const rec = recObj(recordOf(session));
    if (rec === undefined) return { ok: false, why: "no team record" };
    try { return readTeam(rec.dir, session, { uid }); } catch { return { ok: false, why: "state unreadable" }; }
  };

  interface Base {
    q: QueueState; assigns: Assign[]; incomplete: boolean; fold: WorkFoldResult; workText: string; workEvents: WorkEvent[]; workOk: boolean;
    progressBy: ProgressMap; digest: string; readFailed: boolean; history: QueueHistory; workSha: string;
  }
  // [lc98-x5] Head change detection uses the folded state, not the file stats: rotation rewrites the live log
  // (and adds a segment) without changing any work fact, so work.head must stay put.
  // [af1] the assignments go in as the sum of their hashes: what comes from the segments is summed once, and a line
  // moving from the live log into a segment leaves the sum alone. Each object is hashed once; nobody changes one.
  const assignHashes = new WeakMap<Assign, bigint>();
  const oldSums = new WeakMap<OldHistory, bigint>();
  const assignHash = (a: Assign): bigint => {
    let h = assignHashes.get(a);
    if (h === undefined) assignHashes.set(a, h = BigInt(`0x${sha256(JSON.stringify(a))}`));
    return h;
  };
  const assignSum = ({ old, changed }: QueueHistory): bigint => {
    let sum = oldSums.get(old);
    if (sum === undefined) oldSums.set(old, sum = BigInt.asUintN(256, old.list.reduce((n, a) => n + assignHash(a), 0n)));
    for (const a of changed.values()) {
      const i = old.pos.get(a.id);
      sum += assignHash(a) - (i === undefined ? 0n : assignHash(old.list[i]!));
    }
    return BigInt.asUintN(256, sum);
  };
  const digestOf = (b: Omit<Base, "digest" | "readFailed">): string => {
    const q = b.q;
    return createHash("sha256").update(JSON.stringify([
      assignSum(b.history).toString(16),
      { holdAll: q.holdAll, holds: [...q.holds].sort(), waits: [...q.waits].sort(), asks: [...q.asks].sort(),
        entries: q.entries.map((e) => ({ id: e.id, sentAt: e.sentAt, doneAt: e.doneAt, dropped: e.dropped })) },
      b.workSha, b.incomplete,
    ])).digest("hex");
  };
  const queuePathOf = (session: string): string => join(d.dir, `${session}.jsonl`);
  const workPathOf = (session: string): string => join(d.workDir, session, "log.jsonl");
  const archivePathOf = (session: string): string => join(d.dir, "archive", session);
  const statKey = (path: string): string => {
    try {
      const st = lstatSync(path);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch { return "none"; }
  };
  const baseKey = (session: string): string =>
    `${statKey(queuePathOf(session))}|${statKey(workPathOf(session))}|${statKey(archivePathOf(session))}`;
  const baseCache = new Map<string, { key: string; value: Base }>();
  // [lc98-x8 r12-7] a failed read is kept for the rest of the tick and reused by reads until the next tick
  const READ_FAIL_HOLD_MS = 5_000;
  const failedBase = new Map<string, { key: string; value: Base; at: number }>();

  const workSeen = new Map<string, { text: string; events: WorkEvent[]; sha: string }>();
  const baseOf = (session: string): Base => {
    const key = baseKey(session);
    const hit = baseCache.get(session);
    if (hit !== undefined && hit.key === key) return hit.value;
    const failedHit = failedBase.get(session);
    if (failedHit !== undefined && failedHit.key === key && d.now() - failedHit.at < READ_FAIL_HOLD_MS) return failedHit.value;
    if (failedHit !== undefined && failedHit.key === key) failedBase.delete(session);
    let h: QueueHistory;
    let readFailed = false;
    try { h = d.history.readSync(session); } catch { h = bareHistory([], true); readFailed = true; }
    // [lc98-x6 r10-5 / lc98-x8 r12-8] the reader's own flag says a read failed; skipped invalid lines are cacheable
    if (h.readFailed === true || (h.readFailed === undefined && h.incomplete && h.skipped === 0)) readFailed = true;
    const live = readQueue(d.dir, session);
    if (live === undefined) readFailed = true;
    const q = live !== undefined && live.state === "ok" ? live.q : emptyQueue();
    const liveBad = live === undefined || live.state === "too_large";
    let fold = EMPTY_WORK;
    let workText = "";
    let workOk = true;
    try {
      const r = d.work.read(session);
      if (r.ok) {
        fold = r.fold;
        workText = d.work.text(session) ?? "";
      } else { workOk = false; readFailed = true; }
    } catch { workOk = false; readFailed = true; }
    // [af2] the work log is read into events and hashed once per text, not again after every queue change
    let parsed = workSeen.get(session);
    if (parsed === undefined || parsed.text !== workText) {
      if (workSeen.size >= BASE_CACHE_MAX) workSeen.delete(workSeen.keys().next().value as string);
      workSeen.set(session, parsed = { text: workText, events: parseWorkEvents(workText), sha: sha256(workText) });
    }
    const workEvents = parsed.events;
    const incomplete = h.incomplete || liveBad || q.skipped > 0 || !workOk;
    const merged = withLive(h, q.assigns);
    const body = { q, assigns: merged.assigns, incomplete, fold, workText, workEvents, workOk, progressBy: merged.progress, history: merged, workSha: parsed.sha };
    const value: Base = { ...body, digest: digestOf(body), readFailed };
    if (!readFailed) {
      failedBase.delete(session);
      if (baseCache.size >= BASE_CACHE_MAX) baseCache.delete(baseCache.keys().next().value as string);
      baseCache.set(session, { key, value });
    } else {
      baseCache.delete(session);
      if (failedBase.size >= BASE_CACHE_MAX) failedBase.delete(failedBase.keys().next().value as string);
      failedBase.set(session, { key, value, at: d.now() });
    }
    return value;
  };

  // [af1] the journal of one cached state; it goes away with that state
  const journals = new WeakMap<Base, { names: string; entries: JournalEntry[] }>();
  const journalFor = (session: string, b: Base): JournalEntry[] => {
    const record = recObj(recordOf(session));
    const names = JSON.stringify([record?.lead?.name, record?.members.map((m) => [m.key, m.name]), record?.former.map((m) => [m.key, m.name])]);
    const hit = journals.get(b);
    if (hit !== undefined && hit.names === names) return hit.entries;
    const r = d.history.textsSync(session);
    const { entries } = journalOf({ queue: r.texts, work: b.workText, nameOf: nameOfPerson(record) });
    if (!r.readFailed) journals.set(b, { names, entries });
    return entries;
  };

  const assigns = (session: string): AssignHistory | undefined => {
    if (!isSessionName(session) || !known(session)) return undefined;
    const b = baseOf(session);
    return { assigns: b.assigns, incomplete: b.incomplete };
  };

  const requestFacts = (session: string, id: string): AssignmentFacts | Record<string, never> | undefined => {
    if (!isSessionName(session)) return undefined;
    const b = baseOf(session);
    if (b.readFailed) return undefined;
    const now = d.now();
    const facts = assignmentFacts(
      { session, fold: { assigns: b.assigns, asks: b.q.asks }, work: b.fold, now, hash }, id,
      (cur) => observedOf(session, b.q, [cur], d.hub.tree(session),
        d.hub.sessions().find((x) => x.name === session)?.state, teamState(session), now, d.pausedSessions()),
    );
    if (facts !== undefined) return facts;
    // queued and not an assignment yet (an outside lead entry has no owner flag)
    const entry = b.q.entries.find((e) => e.id === id);
    if (entry !== undefined) return { state: entry.sentAt === undefined ? "queued" : "delivered", progress: null };
    return b.incomplete ? undefined : {};
  };

  /** [lc113-a1] the ask ids with a recorded decision; an unreadable work log gives an empty set. */
  const decided = (session: string): ReadonlySet<string> => {
    try {
      if (!isSessionName(session) || !known(session)) return new Set();
      return new Set(baseOf(session).fold.decisions.map((d) => d.ask));
    } catch {
      return new Set();
    }
  };

  // ---- observed facts -----------------------------------------------------------------------

  const clampTs = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 9_007_199_254_740_991 ? Math.floor(v) : undefined;

  interface WorkerFact {
    matched: boolean; panes: number; status?: string; idleMs?: number; pane?: string; since?: number; offline: boolean;
  }

  const workerFacts = (session: string, tree: SessionTree | undefined, state: ({ ok: true } & Team) | { ok: false; why: string }, now: number) => {
    const fact = (worker: string): WorkerFact => {
      if (tree === undefined || !state.ok) return { matched: false, panes: 0, offline: true };
      if (worker === "lead") {
        const lm = matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal });
        const p = lm.p;
        const status = lm.matches && p !== undefined ? (p.status as string | undefined) : undefined;
        const since = clampTs(p?.since);
        const idleMs = since !== undefined ? Math.max(0, now - since) : undefined;
        return {
          matched: lm.matches, panes: lm.matches ? 1 : 0, ...(status !== undefined ? { status } : {}),
          ...(idleMs !== undefined ? { idleMs } : {}), pane: state.leadPane, ...(since !== undefined ? { since } : {}),
          offline: !lm.matches,
        };
      }
      if (!Object.hasOwn(state.roles, worker)) return { matched: false, panes: 0, offline: true };
      const rec = state.roles[worker]!;
      const wm = matchWorker(tree, rec, worker);
      const p = wm.p;
      const status = wm.matches && p !== undefined ? (p.status as string | undefined) : undefined;
      const since = clampTs(p?.since);
      const idleMs = since !== undefined ? Math.max(0, now - since) : undefined;
      return {
        matched: wm.matches && wm.panes === 1, panes: wm.panes, ...(status !== undefined ? { status } : {}),
        ...(idleMs !== undefined ? { idleMs } : {}), pane: rec.pane, ...(since !== undefined ? { since } : {}),
        offline: !(wm.matches && wm.panes === 1),
      };
    };
    return fact;
  };

  const observedOf = (
    session: string, q: QueueState, assignsList: readonly Assign[], tree: SessionTree | undefined, sessionState: string | undefined,
    state: ({ ok: true } & Team) | { ok: false; why: string }, now: number, pausedSet: Set<string> | undefined,
  ): Map<string, WorkObserved> => {
    const fact = workerFacts(session, tree, state, now);
    const paused = pausedSet === undefined || pausedSet.has(session);
    const facts = new Map<string, WorkerFact>();
    const factOf = (w: string): WorkerFact => {
      let f = facts.get(w);
      if (f === undefined) { f = fact(w); facts.set(w, f); }
      return f;
    };
    const out = new Map<string, WorkObserved>();
    const stopped = sessionState === "stopped";
    const runningTree = sessionState === "running" && tree !== undefined;
    for (const a of assignsList) {
      const entry = q.entries.find((e) => e.id === a.id || e.id === a.entryId);
      const sent = a.sentAt !== undefined || entry?.sentAt !== undefined;
      const wf = factOf(a.worker);
      let reason: WorkObserved["queueReason"] = null;
      const isQueuedEntry = entry !== undefined && entry.sentAt === undefined && !entry.dropped && !isClosed(entry) && a.doneAt === undefined && a.dropped !== true && a.cancelFinal !== true;
      if (isQueuedEntry) {
        if (paused) reason = "budget";
        else if (isHeld(q, a.worker)) reason = "hold";
        else {
          const ls = lastSent(q, a.worker);
          const waiting = d.waitingOf?.(session, a.worker);
          if (wf.status === "working" || wf.status === "blocked") reason = "busy";
          else if (wf.offline) reason = "offline";
          else if (waiting === "draft") reason = "draft";
          else if (waiting === "no_editor") reason = "no_editor";
          else if (ls !== undefined && !isClosed(ls)) reason = "previous";
          else if (wf.status === "idle" || wf.status === "done") {
            if (wf.idleMs !== undefined && wf.idleMs < (entry.now === true ? 5_000 : 60_000)) reason = "busy";
          } else if (wf.status === undefined) reason = "offline";
        }
      }
      const o: WorkObserved = {
        sent,
        ...(reason !== undefined && reason !== null ? { queueReason: reason } : {}),
        ...(q.waits.has(a.worker) ? { wait: true } : {}),
        ...(isHeld(q, a.worker) ? { held: true } : {}),
      };
      if (wf.status !== undefined) { o.status = wf.status; o.agentStatus = wf.status; }
      if (wf.since !== undefined) o.idleSince = wf.since;
      if (wf.status === "idle" || wf.status === "done") o.idle = true;
      if (stopped || (runningTree && wf.offline)) o.offline = true;
      if (wf.pane !== undefined) {
        const workedAt = clampTs(d.hub.workedAt?.(session, wf.pane));
        if (workedAt !== undefined) o.workedAt = workedAt;
      }
      out.set(a.id, o);
    }
    return out;
  };

  const teamInput = (session: string, record: TeamRecord | undefined, tree: SessionTree | undefined, sessionState: string | undefined, state: ({ ok: true } & Team) | { ok: false; why: string }, now: number): WorkTeamInput | undefined => {
    if (record === undefined) return undefined;
    const stopped = sessionState === "stopped";
    const runningTree = sessionState === "running" && tree !== undefined;
    const fact = workerFacts(session, tree, state, now);
    const leadName = plainStr(record.lead?.name) ?? fixedPerson("lead")?.name ?? "Lead";
    const leadAvatar = record.lead?.avatar ?? "slate";
    const lm = fact("lead");
    const lead = { name: leadName, avatar: leadAvatar, working: lm.status === "working" || lm.status === "blocked" };
    const members = record.members.map((m: Member) => {
      const f = fact(m.key);
      let availability: "free" | "busy" | "offline" | "unknown" = "unknown";
      let busy = false;
      let offline = false;
      if (stopped) { offline = true; availability = "offline"; }
      else if (runningTree && f.matched) {
        if (f.status === "idle" || f.status === "done") availability = "free";
        else if (f.status === "working" || f.status === "blocked") { busy = true; availability = "busy"; }
        else availability = "unknown";
      } else if (runningTree && Object.keys(state.ok ? state.roles : {}).includes(m.key)) { offline = true; availability = "offline"; }
      else availability = "unknown";
      return {
        key: m.key, name: m.name, role: m.role, avatar: m.avatar, access: m.access, state: m.state,
        ...(m.foreign === true ? { foreign: true as const } : {}),
        ...(busy ? { busy: true } : {}), ...(offline ? { offline: true } : {}), availability,
      };
    });
    return {
      lead, members, dir: record.dir,
      former: record.former.map((f) => ({ key: f.key, name: f.name, role: f.role, avatar: f.avatar })),
      container: d.isContainer(session),
    };
  };

  // [lc98-x7/x8] brief text and parsed-section caches, bounded; a failed read is not cached
  const briefTextCache = new Map<string, string>();
  let readMisses = 0; // a failed brief read is not cached, a view built without it only for VIEW_UNREAD_MS
  const briefFieldsCache = new Map<string, BriefFields>();
  const readBriefText = (session: string, sha: string): string | undefined => {
    if (typeof sha !== "string" || !SHA_RE.test(sha)) return undefined;
    const key = `${session}:${sha}`;
    const hit = briefTextCache.get(key);
    if (hit !== undefined) return hit;
    try {
      const r = readBlob(d.workDir, session, sha);
      if (!r.ok) { readMisses++; return undefined; }
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(r.data);
      if (briefTextCache.size >= BRIEF_CACHE_MAX) briefTextCache.delete(briefTextCache.keys().next().value as string);
      briefTextCache.set(key, text);
      return text;
    } catch { readMisses++; return undefined; }
  };
  const readBriefFields = (session: string, sha: string): BriefFields | undefined => {
    if (typeof sha !== "string" || !SHA_RE.test(sha)) return undefined;
    const key = `${session}:${sha}`;
    const hit = briefFieldsCache.get(key);
    if (hit !== undefined) return hit;
    const text = readBriefText(session, sha);
    if (text === undefined) return undefined;
    const fields = parseBriefFields(text);
    if (briefFieldsCache.size >= BRIEF_CACHE_MAX) briefFieldsCache.delete(briefFieldsCache.keys().next().value as string);
    briefFieldsCache.set(key, fields);
    return fields;
  };

  // blob classification cache (bounded; content-addressed by sha)
  const fileMetaCache = new Map<string, { type?: WorkFileType; available?: boolean }>();
  const typeCache = new Map<string, WorkFileType>(); // by the first bytes: what a type filter asks of every file
  const headType = (session: string, f: DeliverFile, key: string): WorkFileType | undefined => {
    const hit = typeCache.get(key);
    if (hit !== undefined) return hit;
    let data = readBlobHead(d.workDir, session, f.sha, f.size, TYPE_HEAD_BYTES);
    if (data === undefined) return undefined;
    if (data.length < f.size) { // a character cut in half is not what makes a file binary
      let end = data.length - 1;
      while (end > data.length - 4 && (data[end]! & 0xc0) === 0x80) end--;
      if (data[end]! >= 0xc0) data = data.subarray(0, end);
    }
    const type = workFileType(f.name, data);
    if (typeCache.size >= FILE_META_MAX) typeCache.delete(typeCache.keys().next().value as string);
    typeCache.set(key, type);
    return type;
  };
  const fileMetaOf = (session: string) => (f: DeliverFile, head?: true): { type?: WorkFileType; available?: boolean } => {
    const key = `${session}:${f.sha}:${f.name}`;
    const hit = fileMetaCache.get(key);
    if (hit !== undefined) return hit;
    if (head) {
      const type = headType(session, f, key);
      return type === undefined ? {} : { type };
    }
    let meta: { type?: WorkFileType; available?: boolean };
    try {
      const r = d.blobRead !== undefined ? d.blobRead(d.workDir, session, f.sha) : readBlob(d.workDir, session, f.sha);
      if (!r.ok || r.data.length !== f.size) meta = { available: false };
      else meta = { type: workFileType(f.name, r.data), available: true };
    } catch { meta = { available: false }; }
    if (fileMetaCache.size >= FILE_META_MAX) fileMetaCache.delete(fileMetaCache.keys().next().value as string);
    fileMetaCache.set(key, meta);
    return meta;
  };

  const hasCli = (): boolean => d.hasQueueCli === undefined ? true : d.hasQueueCli();
  const viewInput = (session: string, now = d.now(), feed?: readonly import("../shared/teamfeed.ts").FeedEntry[], only?: Assign[]): WorkViewsInput => {
    const b = baseOf(session);
    const assigns = only ?? b.assigns;
    const record = recObj(recordOf(session));
    const state = teamState(session);
    const tree = d.hub.tree(session);
    const pausedSet = d.pausedSessions();
    const sessionState = d.hub.sessions().find((x) => x.name === session)?.state;
    const observed = observedOf(session, b.q, assigns, tree, sessionState, state, now, pausedSet);
    const team = teamInput(session, record, tree, sessionState, state, now);
    const roles = state.ok ? state.roles : {};
    const prefix = state.ok ? state.prefix : record?.prefix;
    // [lc98-x8 V5] a recorded pane only counts while the tree still matches its terminal/agent
    const paneFor = (key: string): string | undefined => {
      if (tree === undefined || !state.ok) return undefined;
      if (key === "lead") {
        const lm = matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal });
        return lm.matches ? state.leadPane : undefined;
      }
      if (!Object.hasOwn(state.roles, key)) return undefined;
      const rec = state.roles[key]!;
      const wm = matchWorker(tree, rec, key);
      return wm.matches && wm.panes === 1 ? rec.pane : undefined;
    };
    const paneToKey = new Map<string, string>();
    if (state.ok && tree !== undefined) {
      const lp = paneFor("lead");
      if (lp !== undefined) paneToKey.set(lp, "lead");
      for (const k of Object.keys(roles)) {
        const p = paneFor(k);
        if (p !== undefined) paneToKey.set(p, k);
      }
    }
    const paneKey = (pane: string): string | undefined => paneToKey.get(pane);
    const conversationHref = (key: string): string | undefined => {
      if (tree === undefined) return undefined;
      const pane = paneFor(key);
      if (pane === undefined) return undefined;
      const p = Object.hasOwn(tree.panes, pane) ? tree.panes[pane] : undefined;
      if (p === undefined || p.tabId === undefined) return undefined;
      return `#/s/${encodeURIComponent(session)}/t/${encodeURIComponent(p.tabId)}/p/${encodeURIComponent(pane)}`;
    };
    const briefOf = (id: string): string | undefined => {
      const sha = d.work.briefSha(session, id);
      return sha !== undefined ? readBriefText(session, sha) : undefined;
    };
    const briefFieldsOf = (id: string): BriefFields | undefined => {
      const sha = d.work.briefSha(session, id);
      return sha !== undefined ? readBriefFields(session, sha) : undefined;
    };
    return {
      session, ...(prefix !== undefined ? { prefix } : {}), fold: { assigns, asks: b.q.asks }, work: b.fold,
      ...(team !== undefined ? { team } : {}), observed, incomplete: b.incomplete,
      now, hash, workEvents: b.workEvents, fileMeta: fileMetaOf(session),
      briefOf, briefFieldsOf, progressBy: b.progressBy, paneKey, conversationHref, hasQueueCli: hasCli(), leadKnown: paneFor("lead") !== undefined,
      ...(d.extLabel !== undefined ? { extLabel: d.extLabel } : {}),
      ...(feed !== undefined ? { feed } : {}),
    };
  };

  const feedOf = async (session: string): Promise<readonly import("../shared/teamfeed.ts").FeedEntry[]> => {
    try {
      if (d.feed === undefined) return [];
      const hit = d.feed.peek?.(session);
      if (hit !== undefined) return Array.isArray(hit.entries) ? hit.entries : [];
      const release = tryFeedSlot(d.feed);
      if (release === undefined) return []; // [lc98-x8 V8/r12-7] no scan slot: go on without messages
      try {
        const f = await d.feed.get(session);
        return f !== undefined && Array.isArray(f.entries) ? f.entries : [];
      } finally { release(); }
    } catch { return []; }
  };

  const assignmentBriefVersions = (session: string, id: string): WorkBriefVersion[] => {
    const b = baseOf(session);
    const chain = chainsOf(b.assigns).find((c) => c.assignments.some((a) => a.id === id));
    const ids = new Set<string>();
    if (chain !== undefined) {
      for (const a of chain.assignments) {
        ids.add(a.id);
        if (a.entryId !== undefined) ids.add(a.entryId);
      }
    }
    ids.add(id);
    const out: WorkBriefVersion[] = [];
    const seenSha = new Set<string>();
    const events = b.fold.briefs.filter((e) => ids.has(e.a)).sort((x, y) => x.ts - y.ts);
    for (const e of events) {
      if (seenSha.has(e.sha)) continue;
      const text = readBriefText(session, e.sha);
      if (text === undefined) continue;
      seenSha.add(e.sha);
      out.push({ sha: e.sha, ts: e.ts, text });
      if (out.length > 100) out.shift();
    }
    return out;
  };

  // ---- [af2] what of history can still act ------------------------------------------------------
  const delivered = (a: Assign, name: string): boolean =>
    (a.deliveries ?? []).some((dl) => dl.files.some((f) => f.name === name)) || (a.files ?? []).some((f) => f.name === name);
  const openPick = createPick((a) => a.doneAt === undefined && a.dropped !== true && a.cancelTs === undefined);
  // a report that only the late copy can still fetch: done less than an hour ago, or later
  const latePick = createPick((a) => a.doneAt !== undefined && typeof a.report === "string" && a.report.endsWith(".md")
    && d.now() - a.doneAt <= LATE_MAX_AGE_MS && !delivered(a, a.report));
  const reviewSettled = new WeakSet<Assign>(); // old assignments are the same objects from change to change
  const reviewPick = createPick((a) => a.kind === "task" && a.doneAt !== undefined && a.review !== undefined && a.review !== a.worker
    && a.cancelTs === undefined && a.dropped !== true && a.cancelFinal !== true && !reviewSettled.has(a));

  // ---- subscriptions / rev ------------------------------------------------------------------

  const revs = new Map<string, number>();
  const subs = new Map<string, Set<(m: WorkHeadMsg) => void>>();
  const revOf = (session: string): number => revs.get(session) ?? 0;
  const pushHead = (session: string): void => {
    const set = subs.get(session);
    if (set === undefined) return;
    const m: WorkHeadMsg = { t: "work.head", session, rev: revOf(session) };
    for (const cb of [...set]) { try { cb(m); } catch { /* a subscriber never breaks a bump */ } }
  };
  const bump = (session: string): void => {
    if (!isSessionName(session)) return;
    revs.set(session, revOf(session) + 1);
    pushHead(session);
  };
  const subscribe = (session: string, cb: (m: WorkHeadMsg) => void): (() => void) => {
    let set = subs.get(session);
    if (set === undefined) { set = new Set(); subs.set(session, set); }
    set.add(cb);
    try { cb({ t: "work.head", session, rev: revOf(session) }); } catch { /* ignore */ }
    return () => {
      const cur = subs.get(session);
      if (cur === undefined) return;
      cur.delete(cb);
      if (cur.size === 0) subs.delete(session); // revs stays: the head number never goes backwards
    };
  };

  // ---- writes -------------------------------------------------------------------------------

  const briefCheck = ownerBriefCheck(d.work, uid);
  const writes = createWorkWrites({
    dir: d.dir, work: d.work, record: (s) => d.record(s), team: teamState,
    tree: (s) => d.hub.tree(s), prompt: (s, p, i, g, t, o) => d.hub.prompt(s, p, i, g, t, o),
    paused: d.paused, pausedSessions: d.pausedSessions, promptLimiter: d.promptLimiter,
    ...(d.ideas !== undefined ? { ideas: d.ideas } : {}),
    workDir: d.workDir, blobs: {
      put: (session, data) => putBytes(d.workDir, session, data),
      read: (session, sha) => readBlob(d.workDir, session, sha),
    },
    isContainer: d.isContainer, sessionKnown: known, assigns: (s) => assigns(s),
    hasQueueCli: hasCli, sessions: () => d.hub.sessions(),
    now: d.now, ...(d.rand !== undefined ? { rand: d.rand } : {}), uid, gid, hash,
    audit: d.audit,
  } as WorkWritesDeps);

  const write = async (msg: WorkWriteMsg, ctx: WorkWriteContext = {}): Promise<WorkResultMsg> => {
    let r: WorkResultMsg;
    try { r = await writes.handle(msg, ctx) as WorkResultMsg; }
    catch { r = { t: "work.result", op: msg.op, ok: false, code: "failed" }; }
    if (r.ok || (r.ids !== undefined && r.ids.length > 0)) bump(msg.session);
    return r;
  };

  const recordDecision = (session: string, askId: string, rawText: string, ctx: { login?: string; op?: string; pane?: string } = {}): boolean => {
    let ok = false;
    try { ok = writes.recordDecision(session, askId, rawText, ctx); } catch { ok = false; }
    if (ok) bump(session);
    return ok;
  };

  // ---- reads --------------------------------------------------------------------------------

  const assignmentBrief = (session: string, id: string): string | undefined => {
    const sha = d.work.briefSha(session, id);
    return sha !== undefined ? readBriefText(session, sha) : undefined;
  };

  const nameOfPerson = (record: TeamRecord | undefined) => (key: string): string | undefined => {
    if (key === "owner") return "You";
    if (key === "lead") return plainStr(record?.lead?.name) ?? fixedPerson("lead")?.name ?? "Lead";
    const m = record?.members.find((x) => x.key === key) ?? record?.former.find((x) => x.key === key);
    if (m !== undefined) return plainStr(m.name);
    const fx = fixedPerson(key);
    return fx?.name ?? key;
  };

  const missionBriefing = (session: string, mission: MissionRecord, input: WorkViewsInput, counts: { ready: number; questions: number; blockers: number; running: number; queued: number; open: number } | undefined): { lead?: string; records?: string } | undefined => {
    const record = recObj(recordOf(session));
    const assignsList = input.fold.assigns;
    const chains = chainsOf(assignsList);
    const tasks = assignsList.filter((a) => a.kind !== "review" && a.mission === mission.id);
    const taskIds = new Set(tasks.map((a) => a.id));
    const related = chains.filter((c) => c.assignments.some((a) => taskIds.has(a.id)));
    const closedAt = new Map<string, number[]>();
    for (const e of baseOf(session).workEvents) {
      if (e.t !== "closed") continue;
      const list = closedAt.get(e.a) ?? [];
      list.push(e.ts);
      closedAt.set(e.a, list);
    }
    const facts = workIndex(input.work);
    const resultRows: { id: string; who: string; title: string; summary?: string; ts: number; worker: string }[] = [];
    for (const ch of related) {
      const curTasks = ch.assignments.filter((a) => a.kind !== "review").sort((a, b) => a.ts - b.ts);
      const newest = curTasks[curTasks.length - 1];
      if (newest === undefined) continue;
      const revs = revisionsOf(curTasks);
      const rev = revs[revs.length - 1];
      if (rev === undefined) continue;
      const newestDone = curTasks.find((a) => a.id === rev.assignmentId) ?? newest;
      if (newestDone.doneAt === undefined) continue;
      // [lc109 r2] an owner close (closed at the assignment's own done time) is not "N completed"
      if (closedAt.get(newestDone.id)?.includes(newestDone.doneAt)) continue;
      const members = [...curTasks, ...ch.assignments.filter((a) => a.kind === "review")];
      const state = workState({ assignment: newest, chain: members, ...facts.factsOf(members, ch.root), now: input.now, newestDigest: hash(revisionDigestInput(rev)) });
      if (state.state === "cancelled") continue;
      const who = nameOfPerson(record)(newestDone.worker) ?? newestDone.worker;
      const title = safeTitle(newestDone.title || newestDone.task) || newestDone.task;
      resultRows.push({ id: newestDone.id, who, title, ...(rev.doneSummary !== "" ? { summary: rev.doneSummary } : {}), ts: rev.doneAt ?? rev.at, worker: newestDone.worker });
    }
    const ready = counts?.ready ?? 0;
    const questions = counts?.questions ?? 0;
    const blockers = counts?.blockers ?? 0;
    const running = counts?.running ?? 0;
    const queued = counts?.queued ?? 0;
    const open = counts?.open ?? 0;
    const objectives = mission.state === "completed" ? [{ title: mission.title }] : [];
    // Milo's own words on the objective: newest lead task's summary or progress text
    let leadWords: string | undefined;
    let leadTs = -1;
    let leadDoneId: string | undefined;
    for (const ch of related) {
      for (const a of ch.assignments) {
        if (a.kind === "review" || a.worker !== "lead") continue;
        const prog = (a.progress as { label?: unknown } | undefined)?.label;
        const progAt = (a.progress as { at?: unknown } | undefined)?.at;
        const progText = typeof prog === "string" && prog.trim() !== "" ? prog : undefined;
        const text = progText ?? a.doneSummary;
        const at = Math.max(a.ts, a.doneAt ?? -1, typeof progAt === "number" && Number.isFinite(progAt) ? progAt : -1);
        if (typeof text === "string" && text.trim() !== "" && at >= leadTs) {
          leadWords = text;
          leadTs = at;
          leadDoneId = progText === undefined ? a.id : undefined;
        }
      }
    }
    // [lc98-x10 6 / lc98-x11 3 / lc98-x12 r16] lead words show when they are the newest result compared with
    // other people's results; only the row whose doneSummary gave the words is left out, and none for progress text
    const newestOtherTs = resultRows.reduce((m, r) => (r.worker !== "lead" && r.ts > m ? r.ts : m), -1);
    const showLead = leadWords !== undefined && (newestOtherTs === -1 || leadTs > newestOtherTs);
    if (!showLead) leadWords = undefined;
    const results = showLead && leadDoneId !== undefined ? resultRows.filter((r) => r.id !== leadDoneId) : resultRows;
    return briefing({
      ...(leadWords !== undefined ? { lead: leadWords } : {}),
      results, objectives, ready, questions, blockers, running, queued, open,
    });
  };

  // [af2] A view is built once per state and handed out again until something it was built from changes: the cached
  // queue/work state (Base), what is observed of the team, or the clock passing one of the limits a view looks at.
  const views = new WeakMap<Base, Map<string, { seen: string; from: number; until: number; answer: WorkServerMsg }>>();
  /** What is observed now, and the first later time at which the same facts would read differently. */
  const viewState = (session: string, b: Base, now: number, feed: readonly import("../shared/teamfeed.ts").FeedEntry[]): { seen: string; until: number } => {
    let until = Number.POSITIVE_INFINITY;
    const turns = (at: number): void => { if (at > now && at < until) until = at; };
    const state = teamState(session);
    const tree = d.hub.tree(session);
    const fact = workerFacts(session, tree, state, now);
    const workers = ["lead", ...(state.ok ? Object.keys(state.roles) : [])].map((w) => {
      const { idleMs: _age, ...f } = fact(w);
      if (f.since !== undefined) { turns(f.since + 5_000); turns(f.since + 60_000); }
      const p = tree !== undefined && f.pane !== undefined && Object.hasOwn(tree.panes, f.pane) ? tree.panes[f.pane] : undefined;
      return [w, f, p?.tabId, f.pane !== undefined ? d.hub.workedAt?.(session, f.pane) : undefined, d.waitingOf?.(session, w)];
    });
    for (const a of openPick.of(b.history)) {
      const since = fact(a.worker).since;
      if (since !== undefined) turns(Math.max(since, a.sentAt ?? a.ts) + NO_RESULT_MS);
      turns(a.ts + STUCK_QUEUED_MS + 1);
    }
    for (const a of b.q.asks.values()) { turns(a.ts - 60_000); turns(a.ts + ASK_MAX_AGE_MS + 1); }
    for (const e of feed) { turns(e.at); turns(e.at + FEED_WINDOW_MS + 1); }
    const pausedSet = d.pausedSessions();
    return {
      until,
      // the messages by content: every scan of the feed makes new objects
      seen: sha256(JSON.stringify([feed, recordOf(session), state, d.hub.sessions().find((x) => x.name === session)?.state,
        tree !== undefined, pausedSet === undefined || pausedSet.has(session), d.isContainer(session), hasCli(), workers])),
    };
  };
  const once = <T extends WorkServerMsg>(session: string, ask: string, build: () => T | WorkServiceError, feed: readonly import("../shared/teamfeed.ts").FeedEntry[] = []): T | WorkServiceError => {
    const b = baseOf(session);
    if (b.readFailed) return build();
    const now = d.now();
    const { seen, until } = viewState(session, b, now, feed);
    let kept = views.get(b);
    if (kept === undefined) views.set(b, kept = new Map());
    const hit = kept.get(ask);
    if (hit !== undefined && hit.seen === seen && now >= hit.from && now < hit.until) return hit.answer as T;
    const missed = readMisses;
    const answer = build();
    if (!("error" in answer)) {
      if (kept.size >= VIEW_CACHE_MAX) kept.delete(kept.keys().next().value as string);
      kept.set(ask, { seen, from: now, until: readMisses === missed ? until : Math.min(until, now + VIEW_UNREAD_MS), answer });
    }
    return answer;
  };

  const read = async (msg: Exclude<WorkClientMsg, WorkWriteMsg | { t: "work.sub" | "work.unsub" }>): Promise<WorkServerMsg | WorkServiceError> => {
    const session = msg.session;
    if (!known(session)) return { error: "not_found", ref: msg.t };
    try {
      if (msg.t === "work.missions") return once(session, msg.t, () => workMissions(viewInput(session, d.now())));
      if (msg.t === "work.mission") return once(session, `${msg.t} ${msg.id}`, () => {
        const input = viewInput(session, d.now());
        const ans = workMission(input, msg.id);
        if (ans === undefined) return { error: "not_found", ref: msg.t };
        const m = input.work.missions.find((x) => x.id === msg.id);
        if (m !== undefined) {
          try {
            const b = missionBriefing(session, m, input, workMissionCounts(input, msg.id));
            if (b !== undefined) ans.mission.briefing = b;
          } catch { /* briefing is optional, never fails the read */ }
        }
        return ans;
      });
      if (msg.t === "work.assignment") {
        const feed = await feedOf(session);
        return once(session, `${msg.t} ${msg.id}`, () => {
          const input = viewInput(session, d.now(), feed);
          const briefs = assignmentBriefVersions(session, msg.id);
          const brief = assignmentBrief(session, msg.id) ?? briefs.at(-1)?.text;
          const ans = workAssignment(input, msg.id, {
            ...(brief !== undefined ? { brief } : {}),
            ...(briefs.length > 0 ? { briefs } : {}),
          });
          if (ans === undefined) return { error: "not_found", ref: msg.t };
          return ans;
        }, feed);
      }
      if (msg.t === "work.deliverables") {
        const q: Parameters<typeof workDeliverables>[1] = {};
        if (msg.before !== undefined) q.before = msg.before;
        if (msg.mission !== undefined) q.mission = msg.mission;
        if (msg.assignment !== undefined) q.assignment = msg.assignment;
        if (msg.member !== undefined) q.member = msg.member;
        if (msg.state !== undefined) q.state = msg.state;
        if (msg.type !== undefined) q.type = msg.type;
        if (msg.q !== undefined) q.q = msg.q;
        return once(session, `${msg.t} ${JSON.stringify(q)}`, () => workDeliverables(viewInput(session, d.now()), q));
      }
      if (msg.t === "work.journal") {
        const filtered = filterJournal(journalFor(session, baseOf(session)), {
          from: msg.from, to: msg.to,
          ...(msg.before !== undefined ? { before: msg.before } : {}),
          ...(msg.mission !== undefined ? { mission: msg.mission } : {}),
          ...(msg.assignment !== undefined ? { assignment: msg.assignment } : {}),
          ...(msg.member !== undefined ? { member: msg.member } : {}),
          ...(msg.kind !== undefined ? { kind: msg.kind } : {}),
          ...(msg.category !== undefined ? { category: msg.category } : {}),
          ...(msg.q !== undefined ? { q: msg.q } : {}),
        });
        const page = journalPage(filtered);
        return { t: "work.journal", session, ...page };
      }
      if (msg.t === "work.members") return once(session, msg.t, () => workMembers(viewInput(session)));
      if (msg.t === "work.decisions") {
        if (d.isContainer(session)) return { t: "work.decisions", session, state: "container" };
        const b = baseOf(session);
        if (b.readFailed) return { t: "work.decisions", session, state: "unreadable" };
        // [lc116-sfix] a disconnected session keeps its old tree in the hub: only a running session confirms the lead
        const live = leadRunning(session) ? leadLive(session, b.q) : undefined;
        told.set(session, live?.pane ?? ""); // [lc116-wfix1] remember the lead pane this read showed the client
        return once(session, `${msg.t} ${live?.pane ?? ""}`, () => workDecisions({ ...viewInput(session, d.now()), leadKnown: live !== undefined }, live?.pane));
      }
      return { error: "not_found", ref: (msg as { t: string }).t };
    } catch {
      return { error: "failed", ref: msg.t };
    }
  };

  // ---- artifact lookup ----------------------------------------------------------------------

  const artifactLookup = (session: string, a: string, rev: number, index: number): { name: string; sha: string; size: number } | undefined => {
    if (!isSessionName(session) || !/^[0-9a-f]{8}$/.test(a) || !Number.isSafeInteger(rev) || rev < 1 || !Number.isSafeInteger(index) || index < 0) return undefined;
    const h = assigns(session);
    if (h === undefined) return undefined;
    const chains = chainsOf(h.assigns);
    const ch = chains.find((c) => c.root === a) ?? chains.find((c) => c.assignments.some((x) => x.id === a));
    if (ch === undefined) return undefined;
    const tasks = ch.assignments.filter((x) => x.kind !== "review");
    if (tasks.length === 0) return undefined;
    const revisions = revisionsOf(tasks);
    const r = revisions.find((x) => x.rev === rev);
    const f = r?.files[index];
    if (f === undefined) return undefined;
    return { name: f.name, sha: f.sha, size: f.size };
  };

  // ---- tick work ----------------------------------------------------------------------------

  interface ObsSig { digest: string; reasons: string }
  interface ObsTurn { changed: boolean; digestChanged: boolean; first: boolean }
  const obs = new Map<string, ObsSig>();
  const lateSeen = new Set<string>(); // session|assignment|report: missing/refused once, never retried every tick
  // session|assignment -> when and on what state an automatic review was last tried: a failure stands until something
  // changes, or for REVIEW_RETRY_MS (a failed write leaves the state as it was)
  const reviewTried = new Map<string, { digest: string; at: number }>();

  const tickObserve = (session: string): ObsTurn => {
    let digest = "err";
    let reasons = "";
    try {
      const b = baseOf(session);
      digest = b.digest;
      const state = teamState(session);
      const tree = d.hub.tree(session);
      const now = d.now();
      const sessionState = d.hub.sessions().find((x) => x.name === session)?.state;
      const open = openPick.of(b.history);
      const obsMap = observedOf(session, b.q, open, tree, sessionState, state, now, d.pausedSessions());
      const lines: unknown[] = [];
      for (const a of open) {
        const o = obsMap.get(a.id);
        const since = o?.sent === true && a.sentAt !== undefined ? a.sentAt : a.ts;
        const idleFor = (o?.status === "idle" || o?.status === "done")
          && o?.idleSince !== undefined && now - Math.max(o.idleSince, since) >= NO_RESULT_MS;
        lines.push([a.id, o?.queueReason ?? "", o?.wait === true ? 1 : 0, o?.held === true ? 1 : 0, o?.status ?? "", idleFor ? 1 : 0, o?.offline === true ? 1 : 0]);
      }
      reasons = JSON.stringify(lines);
    } catch { reasons = "err"; }
    const prev = obs.get(session);
    const next: ObsSig = { digest, reasons };
    obs.set(session, next);
    if (prev === undefined) return { changed: false, digestChanged: false, first: true };
    const digestChanged = prev.digest !== next.digest;
    return { changed: digestChanged || prev.reasons !== next.reasons, digestChanged, first: false };
  };

  const lateCopies = (session: string, limit: { left: number }): boolean => {
    if (limit.left <= 0) return false;
    const record = recObj(recordOf(session));
    if (record === undefined) return false;
    const state = teamState(session);
    if (!state.ok) return false; // dir only after the team gate
    const b = baseOf(session);
    let changed = false;
    const now = d.now();
    for (const a of latePick.of(b.history)) {
      if (limit.left <= 0) break;
      if (a.dir !== record.dir) continue; // [lc98-x4 r7-5] a reused session name must not pull another project's file
      if (a.doneAt === undefined || typeof a.report !== "string" || !TASK_RE.test(a.report.slice(0, -3)) || !a.report.endsWith(".md")) continue;
      const report = a.report;
      if (delivered(a, report)) continue;
      if (now - a.doneAt > LATE_MAX_AGE_MS) continue; // [lc98-x4] old done stays uncopied
      const key = `${session}|${a.id}|${report}`;
      if (lateSeen.has(key)) continue;
      const path = `${record.dir}/.herdr-team/reports/${report}`;
      const doc = checkDoc(path, "reports", { uid, gid });
      if (!doc.ok || doc.dir !== record.dir || doc.task !== report.slice(0, -3)) { lateSeen.add(key); continue; }
      let ing;
      try { ing = ingestFile(d.workDir, session, record.dir, path, { uid }); }
      catch { ing = { ok: false as const, why: "failed" as const }; }
      if (!ing.ok) { lateSeen.add(key); continue; } // remember "not available" per assignment
      // unique deliver id from the content of the assignment and file name
      const used = new Set<string>([...b.q.entries.map((e) => e.id), ...b.q.assigns.map((x) => x.id)]);
      let id = hash(`late:${session}:${a.id}:${report}`).slice(0, 8);
      for (let n = 1; used.has(id); n++) id = hash(`late:${session}:${a.id}:${report}:${n}`).slice(0, 8);
      const by = a.doneBy === "lead" || a.doneBy === "worker" ? a.doneBy : (a.by === "lead" || a.by === "worker" ? a.by : "lead");
      const ev = {
        t: "deliver" as const, id, task: a.task, worker: a.worker, a: a.id, files: [ing.file],
        by, dir: record.dir, ts: now, late: true as const,
      };
      if (appendQueue(d.dir, session, ev) === "ok") {
        limit.left--; changed = true; lateSeen.add(key);
        d.audit?.("work_auto", { session, kind: "late", ids: a.id });
      } else lateSeen.add(key);
    }
    return changed;
  };

  const autoReviews = (session: string): boolean => {
    const record = recObj(recordOf(session));
    if (record === undefined) return false;
    const state = teamState(session);
    if (!state.ok) return false;
    const b = baseOf(session);
    if (b.incomplete) return false; // refuse to guess a review from partial history
    let links: ChainLinks | undefined; // [af2] only when there is a candidate
    let changed = false;
    const now = d.now();
    const reportPending = (x: Assign): boolean => {
      if (x.dir !== record.dir || x.doneAt === undefined || typeof x.report !== "string" || !x.report.endsWith(".md")) return false;
      if (!TASK_RE.test(x.report.slice(0, -3))) return false;
      if (delivered(x, x.report)) return false;
      if (now - x.doneAt > LATE_MAX_AGE_MS) return false;
      return !lateSeen.has(`${session}|${x.id}|${x.report}`);
    };
    // [lc98-x6 r10-1 / lc98-x8 r12-1] one automatic review per done of an assignment: either a numbered review whose
    // revision is owned by this assignment, or a review under the same parent created at/after its done. The parent
    // rule still holds when revision numbers shift after an old assignment receives another hand-in.
    const existingReview = (rootTask: string, a: Assign, revOwner: Map<number, string>) => (x: { task?: unknown; kind?: unknown; parent?: unknown; ts?: unknown }): boolean => {
      if (x.kind !== undefined && x.kind !== "review") return false;
      const t = typeof x.task === "string" ? x.task : "";
      const prefix = `${rootTask}-rev`;
      if (t.startsWith(prefix)) {
        const rest = t.slice(prefix.length);
        if (/^[0-9]+$/.test(rest)) {
          const owner = revOwner.get(Number(rest));
          if (owner === a.id) return true;
        }
      }
      return x.parent === rootTask && typeof x.ts === "number" && a.doneAt !== undefined && x.ts >= a.doneAt;
    };
    let settled = false;
    for (const a of reviewPick.of(b.history)) {
      if (reviewSettled.has(a)) continue;
      if (a.dir !== record.dir) continue; // [lc98-x4 r7-5]
      if (a.kind !== "task" || a.doneAt === undefined || a.review === undefined) continue;
      if (a.cancelTs !== undefined || a.dropped === true || a.cancelFinal === true) continue; // [T2] never review stopped work
      const reviewer = a.review;
      if (reviewer === a.worker) continue;
      links ??= chainLinks(b.history);
      const root = links.rootOf(a.id);
      if (root === undefined) continue;
      const tasks = links.members(root).filter((x) => x.kind === "task").sort((x, y) => x.ts - y.ts);
      const rootTaskAssign = tasks[0];
      if (rootTaskAssign === undefined) continue;
      const revs = revisionsOf(tasks);
      const newest = revs[revs.length - 1];
      if (newest === undefined) continue;
      // [lc98-x8 V4] never review decided work or while a rework is already open
      // a later task stays in the chain, and so does a review under the parent: neither is looked at again
      if (tasks.at(-1)?.id !== a.id || links.reviewsOf(rootTaskAssign.task).some((x) => x.ts >= a.doneAt!)) { reviewSettled.add(a); settled = true; continue; }
      if (b.fold.reviews.some((r) => r.a === root && r.rev === newest.rev)) continue;
      // the target assignment carrying the chosen reviewer is the newest task whose review is chosen
      const target = [...tasks].reverse().find((x) => x.review === reviewer && x.doneAt !== undefined) ?? a;
      if (target.dir !== record.dir || target.cancelTs !== undefined || target.dropped === true || target.cancelFinal === true) continue;
      // [lc98-x6 r10-2] only the newest assignment of the chain may be reviewed (never an outdated revision)
      if (newest.assignmentId !== a.id) continue;
      // [T1/r7-1] only a revision sealed by done triggers; later hand-ins must all be late copies
      const lateOnly = (a.deliveries ?? []).every((dl) => dl.ts <= a.doneAt! || dl.late === true);
      if (newest.doneAt === undefined && !lateOnly) continue;
      const doneRev = revs.filter((r) => r.doneAt !== undefined && r.assignmentId === a.id).at(-1);
      if (doneRev === undefined) continue;
      // [lc98-x6 r10-3] a late copy's files are in the newest (late-only) revision: review that one so the brief
      // lists the copied files
      const rev = newest.doneAt === undefined ? newest : doneRev;
      if (reportPending(a) || (target.id !== a.id && reportPending(target))) continue; // [r7-1] let the copy go first
      let reviewTask: string;
      try { reviewTask = reviewName(rootTaskAssign.task, rev.rev); } catch { continue; }
      // [T1] at most one automatic review per done of this assignment (dropped reviews included)
      const revOwner = new Map<number, string>();
      for (const r of revs) revOwner.set(r.rev, r.assignmentId);
      // the parent rule was asked above; the numbered one holds only while this assignment owns that revision
      if (revs.some((r) => r.assignmentId === a.id && links!.hasNumbered(rootTaskAssign.task, r.rev)) || b.q.entries.some(existingReview(rootTaskAssign.task, a, revOwner))) continue;
      // [T5]+[w114-b5f] an owner-proven assignment as before; outside work needs a named reviewer, a sent source
      // and a synchronous yes from the agent gate (A29). Closing approval is a separate choice and plays no part.
      const owned = d.work.isOwnerEntry(session, a.entryId ?? a.id);
      if (!owned) {
        if (a.ext === undefined || typeof a.review !== "string" || a.review.length === 0 || a.sentAt === undefined) continue;
        const g = d.gate;
        if (g === undefined) continue;
        let allowed = false;
        try { allowed = g.reviewAllowed(session, a.ext) === true; } catch { allowed = false; }
        if (!allowed) continue;
      }
      const located = a.ext !== undefined
        ? locateOutsideOrigin(
          { session, q: { assigns: b.assigns, entries: b.q.entries }, work: d.work, workDir: d.workDir },
          { root, chain: links.members(root), newestTask: tasks.find((x) => x.id === newest.assignmentId) ?? tasks[tasks.length - 1]! },
        )
        : { ext: undefined, origin: undefined };
      const origin = located.origin ?? (located.ext !== undefined ? { label: "unknown assistant", requestId: located.ext } : undefined);
      const existed = b.q.assigns.find((x) => x.id === target.id);
      if (existed === undefined) continue; // target archived/unreadable: do not guess
      const member = record.members.find((m) => m.key === reviewer);
      if (member?.state === "leaving" || member?.foreign === true || member?.state === "joining") continue;
      // a reviewer who left takes no entry: refused before anything is written
      if (reviewer !== "lead" && (!Object.hasOwn(state.roles, reviewer) || (member === undefined && !queueWorkers(record).includes(reviewer)))) continue;
      const tried = `${session}|${a.id}`;
      const last = reviewTried.get(tried);
      if (last?.digest === b.digest && now - last.at < REVIEW_RETRY_MS) continue;
      reviewTried.set(tried, { digest: b.digest, at: now });
      const readOnly = member?.access === "read";
      const to: BriefTo = reviewer === "lead" ? "lead" : { key: reviewer, ...(readOnly ? { readOnly: true } : {}) };
      const title = safeTitle(`Review ${target.title || rootTaskAssign.task}`) || `Review ${reviewTask}`;
      let text: string;
      try {
        text = briefText({
          kind: "review", task: reviewTask, prefix: state.prefix, title, text: "", to,
          ...(origin !== undefined ? { origin } : {}),
          rootTask: rootTaskAssign.task, revision: rev.rev, data: { files: rev.files.map((f) => f.name) },
        });
      } catch { continue; }
      const wr = writeBrief(record.dir, reviewTask, text, uid);
      let briefPath = wr.ok ? wr.path : `${record.dir}/.herdr-team/briefs/${reviewTask}.md`;
      let briefSha: string | undefined = wr.ok ? wr.sha256 : undefined;
      if (!wr.ok) {
        if (wr.why !== "brief already exists") continue;
        // an earlier attempt left the file: reuse it if it is our text, replace it if the server wrote it for nothing
        const r = readPrivateFile(briefPath, BRIEF_MAX_BYTES, { requireUid: uid });
        if (!r.ok) continue;
        if (r.text !== text) {
          const found = sha256(r.text);
          if (!b.fold.briefs.some((x) => x.sha === found) || b.q.entries.some((e) => e.brief === briefPath)) continue;
          if (!replaceBrief(record.dir, reviewTask, text, uid).ok) continue;
        }
        briefSha = sha256(text);
      }
      // compute the entry id deterministically; write request + brief events before the add (owner proof)
      const entryId = hash(`review-entry:${session}:${reviewTask}`).slice(0, 8);
      if (b.q.entries.some((e) => e.id === entryId) || b.assigns.some((x) => x.id === entryId)) continue;
      const op = hash(`review-op:${session}:${reviewTask}`).slice(0, 16);
      const req = b.fold.requests.find((r) => r.op === op);
      if (briefSha === undefined) continue;
      // [T8] store the brief blob before the request event; without it editing/moving the review fails
      const stored = putBytes(d.workDir, session, Buffer.from(text, "utf8"));
      if (!stored.ok || stored.sha !== briefSha) continue;
      let failed = false;
      if (req === undefined) {
        const h = hash(JSON.stringify([session, reviewTask, reviewer, rev.rev, rev.files.map((f) => [f.name, f.sha])]));
        const r = d.work.append(session, { t: "request", ts: now, op, hash: h, planned: [entryId] });
        if (r !== "ok") failed = true;
      }
      if (!failed && d.work.briefSha(session, entryId) !== briefSha) {
        const r = d.work.append(session, { t: "brief", ts: now, op, a: entryId, sha: briefSha });
        if (r !== "ok") failed = true;
      }
      if (failed) continue;
      const ae = addEntry({
        dir: d.dir, session, worker: reviewer, briefPath, caller: { review: target.id }, by: "lead",
        now, at: now, title: title, kind: "review", parent: rootTaskAssign.task,
        ...(origin !== undefined ? { ext: origin.requestId } : {}), rand: () => entryId,
      } as never);
      if (ae.ok) {
        reviewTried.delete(tried);
        changed = true;
        d.audit?.("work_auto", { session, kind: "review", ids: entryId });
      }
    }
    if (settled) reviewPick.forget(b.history, (a) => reviewSettled.has(a));
    return changed;
  };

  // [lc116-wfix1] the lead pane the client was last told by a read or the baseline tick; a tick that sees a different
  // confirmed lead bumps once so a stale "its lead is not there" line (or stale answer buttons) goes away.
  const told = new Map<string, string>();
  const leadRunning = (session: string): boolean => {
    try {
      return d.hub.sessions().some((s) => s !== null && typeof s === "object" && s.name === session && s.state === "running");
    } catch { return false; } // no live session list
  };

  // [lc113-wholefix] the alerts and the inbox find the team like the Room does (queue log), no record.json needed
  const leadLive = (session: string, q: QueueState): { pane: string; tab?: string } | undefined => {
    try {
      const dir = teamDirOf(q, d.now());
      if (dir === undefined) return undefined;
      const state = readTeam(dir, session, { uid });
      if (!state.ok) return undefined;
      const tree = d.hub.tree(session);
      if (tree === undefined) return undefined;
      if (!matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal }).matches) return undefined;
      const pane = Object.hasOwn(tree.panes, state.leadPane) ? tree.panes[state.leadPane] : undefined;
      if (pane === undefined) return undefined;
      return { pane: state.leadPane, ...(typeof pane.tabId === "string" ? { tab: pane.tabId } : {}) };
    } catch { return undefined; }
  };

  // [lc113-a2] decision alerts: recompute candidates only when the record digest changed (first sight included),
  // then check every tick against the cached list so held/cooldown/budget items retry without stateOf.
  const decisionTab = new Map<string, string>(); // [lc113-a2fix] last lead tab used to build the session's candidates
  // [af2] Alerts are about approval chains that wait for the owner. A chain of the segments that does not wait cannot
  // start to without a change to one of its assignments (or a review of it): an owner verdict only ends a wait, and a
  // change brings the chain back through `approvalNew`. So it is left out from then on.
  const pending = new WeakMap<OldHistory, Set<string>>();
  const alertScope = (b: Base): { assigns: Assign[]; done: (waiting: ReadonlySet<string>) => void } => {
    const links = chainLinks(b.history);
    let keep = pending.get(b.history.old);
    if (keep === undefined) pending.set(b.history.old, keep = new Set(links.approvalOld));
    const roots = new Set([...keep, ...links.approvalNew]);
    // the views find a review's chain by the task it names: take every chain that shares a task name with these
    for (const root of roots) {
      for (const a of links.members(root)) {
        const names = a.kind === "review" ? [a.parent] : [a.task, a.id, root];
        for (const name of names) {
          if (name === undefined) continue;
          for (const other of links.taskRoots(name)) roots.add(other);
          for (const review of links.reviewsOf(name)) roots.add(links.rootOf(review.id)!);
        }
      }
    }
    const assigns = [...roots].flatMap((root) => links.members(root)).sort(links.order);
    return {
      assigns,
      done: (waiting) => {
        if (b.incomplete) return;
        for (const root of keep) if (!waiting.has(root)) keep.delete(root);
      },
    };
  };
  const tickDecisionAlerts = (session: string, turn: ObsTurn): void => {
    if (d.decisionAlerts === undefined) return;
    const b = baseOf(session);
    if (b.readFailed) { d.decisionAlerts.check(session, null); return; } // failed log read: skip this tick
    const leadTab = leadLive(session, b.q)?.tab;
    if (leadTab === undefined) {
      // [lc113-a2fix] unmatched/absent lead: forget the tab and skip, so the next matched tick rebuilds (never baseline an empty list)
      decisionTab.delete(session);
      d.decisionAlerts.check(session, null);
      return;
    }
    if (turn.first || turn.digestChanged || decisionTab.get(session) !== leadTab) {
      const scope = alertScope(b);
      const input = { ...viewInput(session, d.now(), undefined, scope.assigns), leadKnown: true };
      const base = (d.decisionCandidates ?? workDecisionCandidates)(input);
      scope.done(new Set(base.results.map((r) => r.root)));
      const candidates: DecisionCandidates = { ...base, leadTab };
      decisionTab.set(session, leadTab);
      d.decisionAlerts.check(session, candidates);
    } else {
      d.decisionAlerts.check(session);
    }
  };

  // [lc130-n] the Home screen's needs push: one row per visible session, counts from workDecisions,
  // rebuilt only when the record digest (or the team record/state or lead pane) changes, pushed only while
  // a client holds needs.sub. [lc130-r1b] builds run one at a time and yield to the event loop between
  // sessions; stopped sessions skip rebuilding only on ticks, a visit checks their file state again.
  const needsSubs = new Set<(m: NeedsMsg) => void>();
  const needsRows = new Map<string, { sig: string; row: NeedsRow; until?: number }>();
  let needsLast = "";
  let needsRunning = false;
  let needsQueued: { live: ReadonlySet<string> | undefined; pending: Set<(m: NeedsMsg) => void> } | undefined;
  const hiddenSession = (session: string): boolean => (d.hideSessions ?? []).some((p) => session.startsWith(p));
  // [lc130-cf] a cached row is stale once its oldest counted item has left the inbox (until is the first ms it is gone)
  const rowExpired = (until: number | undefined): boolean => until !== undefined && d.now() >= until;
  const needsRowOf = (session: string): NeedsRow => {
    if (d.isContainer(session)) {
      const hit = needsRows.get(session);
      if (hit !== undefined && hit.sig === "container") return hit.row;
      const row: NeedsRow = { session, state: "container", asks: 0, results: 0 };
      needsRows.set(session, { sig: "container", row });
      return row;
    }
    let b: Base;
    try { b = baseOf(session); } catch { return { session, state: "unreadable", asks: 0, results: 0 }; }
    if (b.readFailed) {
      const row: NeedsRow = { session, state: "unreadable", asks: 0, results: 0 };
      needsRows.set(session, { sig: "unreadable", row });
      return row;
    }
    const liveLead = leadRunning(session) ? leadLive(session, b.q) : undefined;
    const state = teamState(session);
    const sig = sha256(JSON.stringify([b.digest, recordOf(session), state, liveLead?.pane ?? ""]));
    const hit = needsRows.get(session);
    if (hit !== undefined && hit.sig === sig && !rowExpired(hit.until)) return hit.row;
    let row: NeedsRow;
    let until: number | undefined;
    try {
      const input = { ...viewInput(session, d.now()), leadKnown: liveLead !== undefined };
      if (d.needsRow === undefined) {
        const built = workNeedsAt(input); // [lc130-cf] carries the oldest question's 72 h end
        row = built.row;
        until = built.until;
      } else {
        row = d.needsRow(input);
      }
    } catch {
      return { session, state: "unreadable", asks: 0, results: 0 };
    }
    needsRows.set(session, { sig, row, ...(until !== undefined ? { until } : {}) });
    return row;
  };
  const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const buildNeeds = async (live: ReadonlySet<string> | undefined): Promise<NeedsMsg> => {
    let list: { name: string; state: string }[] = [];
    try { list = d.hub.sessions() ?? []; } catch { list = []; }
    const names = new Set<string>();
    for (const s of list) {
      if (s === null || typeof s !== "object" || typeof s.name !== "string") continue;
      if (!isSessionName(s.name) || hiddenSession(s.name)) continue;
      names.add(s.name);
    }
    const rows: NeedsRow[] = [];
    const ordered = [...names].sort();
    for (let i = 0; i < ordered.length; i++) {
      const session = ordered[i]!;
      const running = live !== undefined ? live.has(session) : list.some((s) => s.name === session && s.state === "running");
      const hit = needsRows.get(session);
      // Only a tick may skip stopped sessions; a visit asks needsRowOf, whose file-state signature avoids rebuilds.
      if (live !== undefined && hit !== undefined && !running && !rowExpired(hit.until)) rows.push(hit.row);
      else rows.push(needsRowOf(session));
      if (i + 1 < ordered.length) await yieldTurn(); // no single block longer than one session
    }
    return { t: "needs", sessions: rows };
  };
  const runNeeds = async (): Promise<void> => {
    if (needsRunning) return;
    needsRunning = true;
    try {
      while (needsQueued !== undefined) {
        const req = needsQueued;
        needsQueued = undefined;
        const audience = new Set(needsSubs);
        let msg: NeedsMsg;
        try { msg = await buildNeeds(req.live); } catch { msg = { t: "needs", sessions: [] }; }
        if (needsSubs.size === 0) continue;
        const json = JSON.stringify(msg);
        const changed = json !== needsLast;
        if (changed) needsLast = json;
        // A changed answer also reaches every existing subscriber; an unchanged one only answers new subscribers.
        const targets = changed ? audience : req.pending;
        for (const cb of [...targets]) {
          if (!needsSubs.has(cb)) continue;
          try { cb(msg); } catch { /* a subscriber never breaks a push */ }
        }
      }
    } finally {
      needsRunning = false;
    }
  };
  const requestNeeds = (live: ReadonlySet<string> | undefined, pending?: (m: NeedsMsg) => void): void => {
    if (needsQueued !== undefined) {
      // A full visit (no shortcut) wins over a tick; the newest live set is used otherwise.
      needsQueued.live = needsQueued.live === undefined || live === undefined ? undefined : live;
      if (pending !== undefined) needsQueued.pending.add(pending);
    } else {
      needsQueued = { live, pending: new Set(pending === undefined ? [] : [pending]) };
    }
    if (!needsRunning) void runNeeds();
  };
  const tickNeeds = (sessions: readonly string[]): void => {
    if (needsSubs.size === 0) return;
    requestNeeds(new Set(sessions));
  };
  const subscribeNeeds = (cb: (m: NeedsMsg) => void): (() => void) => {
    needsSubs.add(cb);
    requestNeeds(undefined, cb);
    return () => {
      if (!needsSubs.delete(cb)) return;
      // rows and their file-state signatures stay cached for the next visit (pruned when sessions disappear)
    };
  };

  /** [af2] Lets go of everything kept for sessions that are no longer listed. What a subscribed page last saw stays:
   *  a session listed again tells it what changed. */
  const prune = (): void => {
    const ofKey = (k: string): string => k.slice(0, k.indexOf("|"));
    const gone = new Set([...baseCache.keys(), ...failedBase.keys(), ...workSeen.keys(), ...needsRows.keys(), ...[...obs.keys()].filter((s) => !subs.has(s)), ...told.keys(), ...decisionTab.keys(),
      ...[...lateSeen].map(ofKey), ...[...reviewTried.keys()].map(ofKey)].filter((s) => !known(s)));
    if (gone.size === 0) return;
    for (const s of gone) {
      baseCache.delete(s); failedBase.delete(s); workSeen.delete(s); told.delete(s); decisionTab.delete(s); needsRows.delete(s);
      if (!subs.has(s)) obs.delete(s);
      d.work.forget(s);
      d.decisionAlerts?.forget?.(s);
    }
    for (const k of lateSeen) if (gone.has(ofKey(k))) lateSeen.delete(k);
    for (const k of reviewTried.keys()) if (gone.has(ofKey(k))) reviewTried.delete(k);
  };

  const tick = (sessions: readonly string[]): void => {
    prune();
    try { d.history.keep(known); } catch { /* a cache */ }
    const limit = { left: d.lateMax ?? 5 };
    for (const session of sessions) {
      if (!isSessionName(session) || !known(session)) continue;
      if (d.isContainer(session)) continue; // [T5] containers have no host queue work
      let changed = false;
      let observedChange = false;
      let leadChanged = false;
      let turn: ObsTurn = { changed: false, digestChanged: false, first: false };
      failedBase.delete(session); // [lc98-x8 r12-7] retry a failed read once per tick; this tick reuses it
      try { turn = tickObserve(session); observedChange = turn.changed; } catch { /* tick work fails open */ }
      try {
        const cur = leadRunning(session) ? leadLive(session, baseOf(session).q)?.pane ?? "" : "";
        const prev = told.get(session);
        if (prev !== undefined && prev !== cur) leadChanged = true;
        told.set(session, cur);
      } catch { /* lead check fails open */ }
      try { tickDecisionAlerts(session, turn); } catch { /* alerts never break the tick */ }
      try { if (lateCopies(session, limit)) changed = true; } catch { /* never blocks delivery */ }
      try { if (autoReviews(session)) changed = true; } catch { /* never blocks delivery */ }
      if (changed) bump(session);
      else if (observedChange) bump(session);
      else if (leadChanged) bump(session);
    }
    try { tickNeeds(sessions); } catch { /* needs never break the tick */ }
  };

  const handle = async (msg: WorkClientMsg, ctx: WorkWriteContext = {}): Promise<WorkServerMsg | WorkServiceError | undefined> => {
    if (msg.t === "work.sub" || msg.t === "work.unsub") return undefined;
    if (isWorkWriteMsg(msg)) return write(msg, ctx);
    return read(msg as Exclude<WorkClientMsg, WorkWriteMsg | { t: "work.sub" | "work.unsub" }>);
  };

  return {
    known, read, write, handle, subscribe, subscribeNeeds, rev: revOf, bump, recordDecision, decided, tick,
    assigns, requestFacts, briefCheck, artifactLookup,
  };
}
