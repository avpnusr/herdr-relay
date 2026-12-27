// lc98-w1b: the server work log (missions, requests, briefs, owner reviews, decisions)
// and the pure assignment-chain / revision derivations. Browser-safe: no fs, no process,
// no clock reads. Every value read from a file is parsed strictly; bad lines are skipped.
import { TASK_RE, TIME_MAX, type Assign, type DeliverFile, type Delivery } from "./queue.ts";
import { isMission } from "./queueassign.ts";

export const WORK_LINE_MAX = 32 * 1024;
export const WORK_ID_RE = /^m-[0-9a-f]{8}$/;
export const WORK_ASSIGN_ID_RE = /^[0-9a-f]{8}$/;
export const WORK_OP_RE = /^[0-9a-f]{16}$/;
export const WORK_SHA_RE = /^[0-9a-f]{64}$/;
export const WORK_TITLE_MAX = 80;
export const WORK_OBJECTIVE_MAX = 2000;
export const WORK_CRITERIA_MAX = 10;
export const WORK_CRITERION_MAX = 200;
export const WORK_IDEAS_MAX = 24;
export const WORK_LABELS_MAX = 24;
export const WORK_PLANNED_MAX = 24;
export const WORK_NOTE_MAX = 4000;
export const WORK_DECISION_MAX = 200;
export const MISSION_STATES = ["active", "completed", "archived"] as const;
export type MissionState = (typeof MISSION_STATES)[number];

export type WorkEvent =
  | { t: "mission.create"; ts: number; op: string; id: string; title: string; objective: string; criteria?: string[]; ideas?: string[]; labels?: string[] }
  | { t: "mission.edit"; ts: number; op: string; id: string; rev: number; title?: string; objective?: string; criteria?: string[]; ideas?: string[]; labels?: string[] }
  | { t: "mission.state"; ts: number; op: string; id: string; to: MissionState; criteria?: string[] }
  | { t: "request"; ts: number; op: string; hash: string; planned: string[] }
  | { t: "brief"; ts: number; op: string; a: string; sha: string }
  | { t: "review"; ts: number; op: string; a: string; rev: number; digest: string; verdict: "approved" | "changes"; note?: string }
  | { t: "closed"; ts: number; op: string; a: string }
  | { t: "decision"; ts: number; op: string; ask: string; task?: string; text: string };

export interface MissionRecord {
  id: string;
  title: string;
  objective: string;
  criteria: string[];
  ideas: string[];
  labels: string[];
  state: MissionState;
  rev: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkRequest { ts: number; op: string; hash: string; planned: string[] }
export interface WorkBrief { ts: number; op: string; a: string; sha: string }
export interface WorkReview { ts: number; op: string; a: string; rev: number; digest: string; verdict: "approved" | "changes"; note?: string }
export interface WorkDecision { ts: number; op: string; ask: string; task?: string; text: string }

export interface WorkFoldResult {
  missions: MissionRecord[];
  requests: WorkRequest[];
  briefs: WorkBrief[];
  reviews: WorkReview[];
  decisions: WorkDecision[];
  skipped: number;
}

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;
const isStr = (s: unknown): s is string => typeof s === "string";
const isTs = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= TIME_MAX;
const isRev = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
const isId = (s: unknown): s is string => isStr(s) && WORK_ASSIGN_ID_RE.test(s);
const isMissionId = (s: unknown): s is string => isStr(s) && WORK_ID_RE.test(s);
const isSha = (s: unknown): s is string => isStr(s) && WORK_SHA_RE.test(s);
const isTask = (s: unknown): s is string => isStr(s) && TASK_RE.test(s);
const isOp = (s: unknown): s is string => isStr(s) && WORK_OP_RE.test(s);
const hasOnly = (o: object, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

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
const SEPARATORS = /[\n\r\t\u2028\u2029]/g;
const STRIP = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const SPACES = /\s+/g;
const normalizeCore = (raw: string): string => raw.replace(SEPARATORS, " ").replace(STRIP, "").replace(SPACES, " ").trim();
/** Normalised free text (same rules as ideas): 1..max UTF-16 units, no controls/bidi. */
export function normalizeWorkText(raw: unknown, max: number): string | undefined {
  if (!isStr(raw) || !wellFormed(raw)) return undefined;
  const s = normalizeCore(raw);
  if (s.length < 1 || s.length > max) return undefined;
  return normalizeCore(s) === s ? s : undefined;
}
const titleOk = (v: unknown): string | undefined => normalizeWorkText(v, WORK_TITLE_MAX);
const objectiveOk = (v: unknown): string | undefined => normalizeWorkText(v, WORK_OBJECTIVE_MAX);
const parseCriteria = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v) || v.length > WORK_CRITERIA_MAX || Object.keys(v).length !== v.length) return undefined;
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!own(v, String(i))) return undefined;
    const s = normalizeWorkText(v[i], WORK_CRITERION_MAX);
    if (s === undefined) return undefined;
    out.push(s);
  }
  return out;
};
const parseIdeas = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v) || v.length > WORK_IDEAS_MAX || Object.keys(v).length !== v.length) return undefined;
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!own(v, String(i)) || !isId(v[i])) return undefined;
    out.push(v[i] as string);
  }
  return out;
};
const parseLabels = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v) || v.length > WORK_LABELS_MAX || Object.keys(v).length !== v.length) return undefined;
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!own(v, String(i)) || !isStr(v[i]) || !isMission(v[i])) return undefined;
    out.push(v[i]);
  }
  return out;
};
const parsePlanned = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v) || v.length < 1 || v.length > WORK_PLANNED_MAX || Object.keys(v).length !== v.length) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!own(v, String(i)) || !isId(v[i]) || seen.has(v[i] as string)) return undefined;
    seen.add(v[i] as string);
    out.push(v[i] as string);
  }
  return out;
};

/** One JSON line + "\n", keys in the order t, ts, op, then the event's fields. */
export function encodeWorkEvent(e: WorkEvent): string {
  const o: Record<string, unknown> = { t: e.t, ts: e.ts, op: e.op };
  if (e.t === "mission.create") {
    o.id = e.id; o.title = e.title; o.objective = e.objective;
    if (e.criteria !== undefined) o.criteria = e.criteria;
    if (e.ideas !== undefined) o.ideas = e.ideas;
    if (e.labels !== undefined) o.labels = e.labels;
  } else if (e.t === "mission.edit") {
    o.id = e.id; o.rev = e.rev;
    if (e.title !== undefined) o.title = e.title;
    if (e.objective !== undefined) o.objective = e.objective;
    if (e.criteria !== undefined) o.criteria = e.criteria;
    if (e.ideas !== undefined) o.ideas = e.ideas;
    if (e.labels !== undefined) o.labels = e.labels;
  } else if (e.t === "mission.state") {
    o.id = e.id; o.to = e.to;
    if (e.criteria !== undefined) o.criteria = e.criteria;
  } else if (e.t === "request") {
    o.hash = e.hash; o.planned = e.planned;
  } else if (e.t === "brief") {
    o.a = e.a; o.sha = e.sha;
  } else if (e.t === "review") {
    o.a = e.a; o.rev = e.rev; o.digest = e.digest; o.verdict = e.verdict;
    if (e.note !== undefined) o.note = e.note;
  } else if (e.t === "closed") {
    o.a = e.a;
  } else {
    o.ask = e.ask;
    if (e.task !== undefined) o.task = e.task;
    o.text = e.text;
  }
  return JSON.stringify(o) + "\n";
}

/** Strict line parser: undefined = skip and count. One trailing CR/LF is trimmed. */
export function parseWorkLine(line: string): WorkEvent | undefined {
  if (line.endsWith("\n")) line = line.slice(0, -1);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (byteLen(line) > WORK_LINE_MAX) return undefined;
  let o: any;
  try { o = JSON.parse(line); } catch { return undefined; }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return undefined;
  if (Object.getPrototypeOf(o) !== Object.prototype) return undefined;
  if (!isTs(o.ts) || !isOp(o.op)) return undefined;
  switch (o.t) {
    case "mission.create": {
      const keys = ["t", "ts", "op", "id", "title", "objective", "criteria", "ideas", "labels"];
      if (!hasOnly(o, keys) || !isMissionId(o.id)) return undefined;
      const title = titleOk(o.title), objective = objectiveOk(o.objective);
      if (title === undefined || objective === undefined) return undefined;
      const criteria = o.criteria !== undefined ? parseCriteria(o.criteria) : undefined;
      const ideas = o.ideas !== undefined ? parseIdeas(o.ideas) : undefined;
      const labels = o.labels !== undefined ? parseLabels(o.labels) : undefined;
      if (o.criteria !== undefined && criteria === undefined) return undefined;
      if (o.ideas !== undefined && ideas === undefined) return undefined;
      if (o.labels !== undefined && labels === undefined) return undefined;
      return {
        t: "mission.create", ts: o.ts, op: o.op, id: o.id, title, objective,
        ...(criteria !== undefined ? { criteria } : {}),
        ...(ideas !== undefined ? { ideas } : {}),
        ...(labels !== undefined ? { labels } : {}),
      };
    }
    case "mission.edit": {
      const keys = ["t", "ts", "op", "id", "rev", "title", "objective", "criteria", "ideas", "labels"];
      if (!hasOnly(o, keys) || !isMissionId(o.id) || !isRev(o.rev)) return undefined;
      const hasTitle = o.title !== undefined, hasObjective = o.objective !== undefined, hasCriteria = o.criteria !== undefined;
      const hasIdeas = o.ideas !== undefined, hasLabels = o.labels !== undefined;
      if (!hasTitle && !hasObjective && !hasCriteria && !hasIdeas && !hasLabels) return undefined;
      const title = hasTitle ? titleOk(o.title) : undefined;
      const objective = hasObjective ? objectiveOk(o.objective) : undefined;
      const criteria = hasCriteria ? parseCriteria(o.criteria) : undefined;
      const ideas = hasIdeas ? parseIdeas(o.ideas) : undefined;
      const labels = hasLabels ? parseLabels(o.labels) : undefined;
      if ((hasTitle && title === undefined) || (hasObjective && objective === undefined)) return undefined;
      if ((hasCriteria && criteria === undefined) || (hasIdeas && ideas === undefined) || (hasLabels && labels === undefined)) return undefined;
      return {
        t: "mission.edit", ts: o.ts, op: o.op, id: o.id, rev: o.rev,
        ...(title !== undefined ? { title } : {}),
        ...(objective !== undefined ? { objective } : {}),
        ...(criteria !== undefined ? { criteria } : {}),
        ...(ideas !== undefined ? { ideas } : {}),
        ...(labels !== undefined ? { labels } : {}),
      };
    }
    case "mission.state": {
      if (!hasOnly(o, ["t", "ts", "op", "id", "to", "criteria"]) || !isMissionId(o.id)) return undefined;
      if (!(MISSION_STATES as readonly string[]).includes(o.to)) return undefined;
      const criteria = o.criteria !== undefined ? parseCriteria(o.criteria) : undefined;
      if (o.criteria !== undefined && criteria === undefined) return undefined;
      return { t: "mission.state", ts: o.ts, op: o.op, id: o.id, to: o.to as MissionState, ...(criteria !== undefined ? { criteria } : {}) };
    }
    case "request": {
      if (!hasOnly(o, ["t", "ts", "op", "hash", "planned"]) || !isSha(o.hash)) return undefined;
      const planned = parsePlanned(o.planned);
      if (planned === undefined) return undefined;
      return { t: "request", ts: o.ts, op: o.op, hash: o.hash, planned };
    }
    case "brief":
      if (!hasOnly(o, ["t", "ts", "op", "a", "sha"]) || !isId(o.a) || !isSha(o.sha)) return undefined;
      return { t: "brief", ts: o.ts, op: o.op, a: o.a, sha: o.sha };
    case "closed": {
      if (!hasOnly(o, ["t", "ts", "op", "a"]) || !isId(o.a)) return undefined;
      return { t: "closed", ts: o.ts, op: o.op, a: o.a };
    }
    case "review": {
      if (!hasOnly(o, ["t", "ts", "op", "a", "rev", "digest", "verdict", "note"]) || !isId(o.a) || !isRev(o.rev) || !isSha(o.digest)) return undefined;
      if (o.verdict !== "approved" && o.verdict !== "changes") return undefined;
      const hasNote = o.note !== undefined;
      const note = hasNote ? normalizeWorkText(o.note, WORK_NOTE_MAX) : undefined;
      if (hasNote && note === undefined) return undefined;
      if (o.verdict === "changes" && note === undefined) return undefined;
      return {
        t: "review", ts: o.ts, op: o.op, a: o.a, rev: o.rev, digest: o.digest, verdict: o.verdict,
        ...(note !== undefined ? { note } : {}),
      };
    }
    case "decision": {
      if (!hasOnly(o, ["t", "ts", "op", "ask", "task", "text"]) || !isId(o.ask)) return undefined;
      if (o.task !== undefined && !isTask(o.task)) return undefined;
      const text = normalizeWorkText(o.text, WORK_DECISION_MAX);
      if (text === undefined) return undefined;
      return { t: "decision", ts: o.ts, op: o.op, ask: o.ask, ...(o.task !== undefined ? { task: o.task } : {}), text };
    }
    default:
      return undefined;
  }
}

/** Fold the append-only work log. Terminated lines only; bad/unknown lines count as skipped. */
export function foldWork(text: string): WorkFoldResult {
  const out: WorkFoldResult = { missions: [], requests: [], briefs: [], reviews: [], decisions: [], skipped: 0 };
  try {
    const terminated = text.split("\n").slice(0, -1);
    for (const line of terminated) {
      if (line === "") continue;
      const e = parseWorkLine(line);
      if (e === undefined) { out.skipped++; continue; }
      if (e.t === "mission.create") {
        if (out.missions.some((m) => m.id === e.id)) continue; // first create wins
        out.missions.push({
          id: e.id, title: e.title, objective: e.objective,
          criteria: e.criteria !== undefined ? [...e.criteria] : [],
          ideas: e.ideas !== undefined ? [...e.ideas] : [],
          labels: e.labels !== undefined ? [...e.labels] : [],
          state: "active", rev: 1, createdAt: e.ts, updatedAt: e.ts,
        });
      } else if (e.t === "mission.edit") {
        const m = out.missions.find((x) => x.id === e.id);
        if (m === undefined || m.rev !== e.rev) continue; // stale base revision ignored
        if (e.title !== undefined) m.title = e.title;
        if (e.objective !== undefined) m.objective = e.objective;
        if (e.criteria !== undefined) m.criteria = [...e.criteria];
        if (e.ideas !== undefined) m.ideas = [...e.ideas];
        if (e.labels !== undefined) m.labels = [...e.labels];
        m.rev++;
        m.updatedAt = e.ts;
      } else if (e.t === "mission.state") {
        const m = out.missions.find((x) => x.id === e.id);
        if (m === undefined) continue;
        m.state = e.to;
        m.updatedAt = e.ts;
      } else if (e.t === "request") {
        out.requests.push({ ts: e.ts, op: e.op, hash: e.hash, planned: [...e.planned] });
      } else if (e.t === "brief") {
        out.briefs.push({ ts: e.ts, op: e.op, a: e.a, sha: e.sha });
      } else if (e.t === "review") {
        out.reviews.push({ ts: e.ts, op: e.op, a: e.a, rev: e.rev, digest: e.digest, verdict: e.verdict, ...(e.note !== undefined ? { note: e.note } : {}) });
      } else if (e.t === "closed") {
        // [lc109] the journal reads this line directly; the mission/review fold ignores it
      } else {
        out.decisions.push({ ts: e.ts, op: e.op, ask: e.ask, ...(e.task !== undefined ? { task: e.task } : {}), text: e.text });
      }
    }
  } catch { /* a hostile file never breaks the fold */ }
  return out;
}

// --- assignment chains and revisions (lc98-w1b step 3) ----------------------------------

export interface WorkChain {
  root: string;
  assignments: Assign[];
}

export interface WorkRevisionFile extends DeliverFile {
  /** [lc98-x4] copy ts for a file copied by the server from an old report (late copy). */
  late?: number;
}

export interface WorkRevision {
  root: string;
  rev: number;
  assignmentId: string;
  files: WorkRevisionFile[];
  doneSummary: string;
  at: number; // doneAt for a sealed revision, or the delivery ts for a late hand-in
  doneAt?: number; // sealed by done; absent for a revision made by late hand-ins
}

type ChainInput = WorkChain | readonly Assign[] | { assignments: readonly Assign[] } | { assigns: readonly Assign[] };
const assignsOf = (input: ChainInput): readonly Assign[] => {
  if (Array.isArray(input)) return input;
  const o = input as { assignments?: unknown; assigns?: unknown };
  if (Array.isArray(o.assignments)) return o.assignments as readonly Assign[];
  if (Array.isArray(o.assigns)) return o.assigns as readonly Assign[];
  return [];
};

/** One chain per root assignment id: an assignment plus everything whose `revises` reaches it. */
export function chainsOf(input: readonly Assign[] | { assigns: readonly Assign[] }): WorkChain[] {
  const list = assignsOf(input);
  const byId = new Map<string, Assign>();
  for (const a of list) if (!byId.has(a.id)) byId.set(a.id, a);
  const rootOf = (a: Assign): string => {
    const seen = new Set<string>();
    let cur = a;
    for (;;) {
      if (seen.has(cur.id)) return [...seen].sort()[0]!;
      seen.add(cur.id);
      if (cur.revises === undefined) return cur.id;
      const parent = byId.get(cur.revises);
      if (parent === undefined) return cur.revises;
      cur = parent;
    }
  };
  const groups = new Map<string, Assign[]>();
  for (const a of list) {
    const root = rootOf(a);
    const g = groups.get(root);
    if (g === undefined) groups.set(root, [a]);
    else g.push(a);
  }
  return [...groups.entries()].map(([root, assignments]) => ({ root, assignments }));
}

const clipFile = (f: DeliverFile, late?: number): WorkRevisionFile => ({
  name: f.name, sha: f.sha, size: f.size, ...(late !== undefined ? { late } : {}),
});
const applyFiles = (cur: WorkRevisionFile[], files: readonly DeliverFile[], late?: number): void => {
  for (const f of files) {
    const copy = clipFile(f, late);
    const i = cur.findIndex((x) => x.name === f.name);
    if (i >= 0) cur[i] = copy;
    else cur.push(copy);
  }
};
const deliveriesOf = (a: Assign): Delivery[] => {
  if (a.deliveries !== undefined) return [...a.deliveries].sort((x, y) => x.ts - y.ts);
  if (a.files !== undefined) return [{ ts: a.doneAt ?? a.ts, by: a.by, files: a.files }];
  return [];
};
const revisionsFor = (root: string, input: readonly Assign[]): WorkRevision[] => {
  const ordered = input.map((a, i) => ({ a, i })).sort((x, y) => (x.a.ts - y.a.ts) || (x.i - y.i)).map((x) => x.a);
  const out: WorkRevision[] = [];
  let files: WorkRevisionFile[] = [];
  let rev = 0;
  let summary = "";
  for (const a of ordered) {
    const ds = deliveriesOf(a);
    if (a.doneAt === undefined) {
      for (const d of ds) applyFiles(files, d.files, d.late === true ? d.ts : undefined); // handed in while open: not sealed yet
      continue;
    }
    const doneAt = a.doneAt;
    for (const d of ds) if (d.ts <= doneAt) applyFiles(files, d.files);
    rev++;
    summary = a.doneSummary ?? "";
    out.push({ root, rev, assignmentId: a.id, files: files.map((f) => ({ ...f })), doneSummary: summary, at: doneAt, doneAt });
    for (const d of ds) {
      if (d.ts <= doneAt) continue;
      applyFiles(files, d.files, d.late === true ? d.ts : undefined);
      rev++;
      out.push({ root, rev, assignmentId: a.id, files: files.map((f) => ({ ...f })), doneSummary: summary, at: d.ts });
    }
  }
  return out;
};

/** Revisions of one chain (root plus revises descendants): done seals one, late hand-ins add one. */
export function revisionsOf(input: ChainInput): WorkRevision[] {
  if (!Array.isArray(input) && typeof input === "object" && input !== null && "assignments" in input
    && "root" in input && typeof (input as WorkChain).root === "string") {
    const chain = input as WorkChain;
    return revisionsFor(chain.root, chain.assignments);
  }
  const chains = chainsOf(assignsOf(input));
  return chains.flatMap((c) => revisionsFor(c.root, c.assignments));
}

/** Canonical digest INPUT (N7): JSON array [root id, revision, sorted [name, sha] pairs, done summary]. */
export function revisionDigestInput(r: WorkRevision): string {
  const pairs = r.files.map((f) => [f.name, f.sha] as [string, string]);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return JSON.stringify([r.root, r.rev, pairs, r.doneSummary ?? ""]);
}
export const digestInput = revisionDigestInput;
