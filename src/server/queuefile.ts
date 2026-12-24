// The server file layer of the worker queue (lc56): the queue dir, the bounded read, the
// append, the session listing, the brief-path check, the state.json check and addEntry.
// These checks are the feature's security boundary. The log mechanics are the SHARED ideas
// helpers (readLogText / appendIdeaLine / ensureIdeasDir) with the queue dir; this file
// never calls herdr, a process or the network, and never echoes a raw path in a `why`.
import { basename, dirname, resolve } from "node:path";
import { closeSync, constants as fsConst, fstatSync, lstatSync, openSync, readdirSync, realpathSync, readSync } from "node:fs";
import { isPaneId, isSessionName } from "./ids.ts";
import { newId } from "../shared/ideas.ts";
import {
  BRIEF_MAX_BYTES, BRIEF_NAME_RE, GO_BRIEF_RE, PROJECT_DIR_RE, QUEUE_LINE_MAX, QUEUE_PER_SESSION,
  QUEUE_PER_WORKER, QUEUE_READ_ONLY_ROLES, QUEUE_WORKERS, QUEUE_WORKERS_MAX, ROLE_RE, TASK_RE, TIME_MAX, encodeQueueEvent,
  foldQueue, openEntries, parseQueueLine, type QueueBy, type QueueEvent, type QueueState,
} from "../shared/queue.ts";
import { appendIdeaLine, ensureIdeasDir, readLogText } from "./ideasfile.ts";
import { isDepends, isKind, isMission, isSummary, isTitle } from "../shared/queueassign.ts";
import { TEAM_MODEL_RE } from "../shared/team.ts";
import { RECORD_MAX_BYTES, parseRecord, type TeamRecord } from "../shared/members.ts";

const isTask = (s: unknown): s is string => typeof s === "string" && TASK_RE.test(s);

/** The one derivation of the queue dir: <canonical home>/.local/share/herdr-webui/queue.
 *  The home is canonicalised exactly like ideasDir (resolve + realpath when it exists). */
export const queueDir = (home: string): string => {
  let root = resolve(home);
  try { root = realpathSync(root); } catch { /* a missing home: the dir check below refuses */ }
  return `${root}/.local/share/herdr-webui/queue`;
};

/** The same dir rules as the ideas dir: real dir, not a symlink anywhere, own uid, 0700. */
export const ensureQueueDir = ensureIdeasDir;

export type QueueRead = { state: "ok"; q: QueueState } | { state: "too_large" } | undefined;

/** The bounded, symlink-safe log read + fold. undefined = unreadable; too_large stays. */
export const readQueue = (dir: string, session: string): QueueRead => {
  const r = readLogText(dir, session);
  if (r === undefined) return undefined;
  if (r.state === "too_large") return { state: "too_large" };
  return { state: "ok", q: foldQueue(r.text) };
};

const encoder = new TextEncoder();

/** One event per append: kind "add" hits the 1 MiB cap, everything else the 2 MiB cap. An
 *  encoded line over QUEUE_LINE_MAX is refused BEFORE the write (the parser would skip it). */
export const appendQueue = (dir: string, session: string, e: QueueEvent): "ok" | "full" | "failed" => {
  const line = encodeQueueEvent(e);
  if (encoder.encode(line).length > QUEUE_LINE_MAX) return "failed";
  if (parseQueueLine(line) === undefined) return "failed"; // [lc94-r11fix P0] never write a line the fold would skip
  return appendIdeaLine(dir, session, line, e.t === "add" ? "add" : "other");
};

/** The session names that have a queue log: only <n>.jsonl with a valid session name,
 *  sorted, capped at the first QUEUE_SESSIONS_MAX, never throws (a missing dir = none). */
export const QUEUE_SESSIONS_MAX = 64;
export const listQueueSessions = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl") && isSessionName(n.slice(0, -".jsonl".length)))
      .map((n) => n.slice(0, -".jsonl".length))
      .sort()
      .slice(0, QUEUE_SESSIONS_MAX);
  } catch {
    return []; // ENOENT, ENOTDIR: no queue logs yet
  }
};

export type BriefOk = { ok: true; dir: string; name: string; task: string };
export type Refused = { ok: false; why: string };

// the brief chain closes a rewrite by ANOTHER uid (never by the same uid); a primary group
// with other members is a documented residual - group-write is allowed ONLY for the own
// primary gid (host umask 0002: real briefs are 0664)
const ownedWhy = (st: { uid: number; gid: number; mode: number }, uid: number, gid: number, what: string): string | undefined => {
  if (st.uid !== uid) return `${what} is not owned by this user`;
  if ((st.mode & 0o002) !== 0) return `${what} is writable by others`; // never world-writable
  if ((st.mode & 0o020) !== 0 && st.gid !== gid) return `${what} is writable by others`;
  return undefined;
};

// the team and briefs/reports folders must be REAL directories on the same ownership rules
const dirChainWhy = (dir: string, sub: "briefs" | "reports", uid: number, gid: number): string | undefined => {
  try {
    const team = lstatSync(`${dir}/.herdr-team`);
    if (!team.isDirectory()) return "team folder is not a directory";
    const teamWhy = ownedWhy(team, uid, gid, "team folder");
    if (teamWhy !== undefined) return teamWhy;
    const folder = lstatSync(`${dir}/.herdr-team/${sub}`);
    if (!folder.isDirectory()) return `${sub} folder is not a directory`;
    return ownedWhy(folder, uid, gid, `${sub} folder`);
  } catch {
    return `${sub} folder unreadable`;
  }
};

/**
 * The brief/report path check (briefs run at add AND at delivery by the caller). lstat
 * (never stat: a leaf symlink must fail HERE), the ownership chain (the file AND
 * .herdr-team AND briefs/reports: own uid, never world-writable, group-write only for the
 * own primary gid, nlink 1 - the check closes a rewrite by another uid, not by the same
 * uid), realpath equality (a symlinked parent or a .. segment is refused), the size cap,
 * the name regex, the <dir>/.herdr-team/<sub>/<name> form with <dir> on the project path
 * regex, and the task id. Never throws; a fixed `why`, never the path.
 */
export function checkDoc(path: string, sub: "briefs" | "reports", o?: { uid?: number; gid?: number }): BriefOk | Refused {
  const uid = o?.uid ?? process.getuid?.() ?? 0;
  const gid = o?.gid ?? process.getgid?.() ?? 0;
  const noun = sub === "briefs" ? "brief" : "report";
  try {
    if (typeof path !== "string" || !path.startsWith("/") || path.length > 1024 || path.includes("\0")) {
      return { ok: false, why: `bad ${noun} path` };
    }
    const st = lstatSync(path);
    if (!st.isFile()) return { ok: false, why: `${noun} is not a regular file` }; // a symlink, a FIFO, a directory
    const fileWhy = ownedWhy(st, uid, gid, noun);
    if (fileWhy !== undefined) return { ok: false, why: fileWhy };
    if (st.nlink !== 1) return { ok: false, why: `${noun} has several links` }; // a hardlink is a second writable path
    if (st.size > BRIEF_MAX_BYTES) return { ok: false, why: `${noun} is too large` };
    const name = basename(path);
    if (!BRIEF_NAME_RE.test(name)) return { ok: false, why: `bad ${noun} name` };
    const form = new RegExp("^(.+)/\\.herdr-team/" + sub + "/([^/]+)$");
    const m = form.exec(path);
    if (m === null) return { ok: false, why: `${noun} is not in .herdr-team/${sub}` };
    const dir = m[1]!;
    if (dir === "" || !PROJECT_DIR_RE.test(dir)) return { ok: false, why: "bad project dir" };
    const chainWhy = dirChainWhy(dir, sub, uid, gid);
    if (chainWhy !== undefined) return { ok: false, why: chainWhy };
    if (realpathSync(path) !== path) return { ok: false, why: `${noun} path is not canonical` }; // a symlinked parent, a .. segment
    const task = name.slice(0, -".md".length);
    if (!TASK_RE.test(task)) return { ok: false, why: "bad task id" };
    return { ok: true, dir, name, task };
  } catch {
    return { ok: false, why: `${noun} unreadable` };
  }
}

export function checkBrief(path: string, o?: { uid?: number; gid?: number }): BriefOk | Refused {
  return checkDoc(path, "briefs", o);
}

export interface Team {
  leadPane: string; leadTerminal: string; prefix: string;
  roles: Record<string, { pane: string; terminal: string; started?: number; model?: string }>;
  // [lc94-p4b] optional state.json fields the wiring needs; validated strictly when present.
  variant?: "full" | "small";
  rename?: Record<string, string>;
  createdSession?: boolean;
}

/** [lc62 W1.4] Who is this pane in the team? Pure: the lead wins, else the FIRST own role key
 *  whose pane matches. Non-string / empty panes and strangers give undefined. */
export function callerOf(team: Team, pane: string): { who: "lead" } | { who: "role"; role: string } | undefined {
  if (typeof pane !== "string" || pane === "") return undefined;
  if (pane === team.leadPane) return { who: "lead" };
  for (const r of Object.keys(team.roles)) {
    if (team.roles[r]?.pane === pane) return { who: "role", role: r };
  }
  return undefined;
}

const TERM_RE = /^[A-Za-z0-9_-]{1,64}$/;
// terminals look like term_662c576d4c65d1: shell-safe chars only, so a GO/notice text can never carry a space;
// a value that is an Object.prototype key (__proto__, constructor, ...) is refused on principle
const isTerm = (s: unknown): s is string =>
  typeof s === "string" && TERM_RE.test(s) && !Object.prototype.hasOwnProperty.call(Object.prototype, s);

/**
 * The state.json check at <dir>/.herdr-team/state.json: opened O_NOFOLLOW|O_NONBLOCK and
 * checked on the FD (regular file, own uid (injectable), not group/world-writable,
 * <= 64 KiB), then read EXACTLY the fstat size; valid JSON object; .session === session;
 * realpath(.dir) === dir (.dir is used for NOTHING else); .prefix and every role key on
 * ROLE_RE; panes must be herdr pane ids and terminals TERM_RE (secrev P2-6). Returns ONLY
 * the needed fields. `started` (epoch ms, optional) is the team script's mark before it started pi in the pane; ignored unless a non-negative safe integer. Never throws.
 */
export function readTeam(dir: string, session: string, o?: { uid?: number }): ({ ok: true } & Team) | Refused {
  let fd: number | undefined;
  try {
    try {
      fd = openSync(`${dir}/.herdr-team/state.json`, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, why: "state.json unreadable" };
      return { ok: false, why: "state.json is not a regular file" }; // ELOOP (symlink), a FIFO, a directory family
    }
    const st = fstatSync(fd); // the fd is checked, not the path: no TOCTOU
    if (!st.isFile()) return { ok: false, why: "state.json is not a regular file" };
    if (st.uid !== (o?.uid ?? process.getuid?.() ?? 0)) return { ok: false, why: "state.json is not owned by this user" };
    if ((st.mode & 0o022) !== 0) return { ok: false, why: "state.json is group/world-writable" };
    if (st.size > 65536) return { ok: false, why: "state.json is too large" };
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) { // exactly the fstat size: a tail in flight is not applied
      const n = readSync(fd, buf, read, st.size - read, read);
      if (n <= 0) break;
      read += n;
    }
    closeSync(fd);
    fd = undefined;
    let t: unknown;
    try {
      t = JSON.parse(buf.toString("utf8", 0, read));
    } catch {
      return { ok: false, why: "state.json unreadable" };
    }
    if (typeof t !== "object" || t === null || Array.isArray(t)) return { ok: false, why: "state.json is not an object" };
    const s = t as Record<string, unknown>;
    if (s.session !== session) return { ok: false, why: "state.json is for another session" };
    if (typeof s.dir !== "string" || realpathSync(s.dir) !== dir) return { ok: false, why: "state.json dir mismatch" };
    if (typeof s.prefix !== "string" || !ROLE_RE.test(s.prefix)) return { ok: false, why: "bad prefix in state.json" };
    if (!isPaneId(s.lead_pane) || !isTerm(s.lead_terminal)) {
      return { ok: false, why: "bad lead pane in state.json" };
    }
    const raw = s.roles;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
      return { ok: false, why: "roles is not a plain object" };
    }
    const roles: Team["roles"] = {};
    for (const [k, v] of Object.entries(raw)) {
      const rv = v as Record<string, unknown> | null;
      if (!ROLE_RE.test(k)) return { ok: false, why: "bad role key in state.json" };
      if (typeof rv !== "object" || rv === null || Array.isArray(rv) || !isPaneId(rv.pane) || !isTerm(rv.terminal)) {
        return { ok: false, why: "bad role entry in state.json" };
      }
      const started = rv.started;
      const model = typeof rv.model === "string" && TEAM_MODEL_RE.test(rv.model) ? rv.model : undefined;
      roles[k] = {
        pane: rv.pane, terminal: rv.terminal,
        ...(typeof started === "number" && Number.isSafeInteger(started) && started >= 0 && started <= TIME_MAX ? { started } : {}),
        ...(model !== undefined ? { model } : {}), // a bad model drops the field only, never the read
      };
    }
    let variant: Team["variant"];
    if (s.variant !== undefined) {
      if (s.variant !== "full" && s.variant !== "small") return { ok: false, why: "bad variant in state.json" };
      variant = s.variant;
    }
    let createdSession: boolean | undefined;
    if (s.created_session !== undefined) {
      if (typeof s.created_session !== "boolean") return { ok: false, why: "bad created_session in state.json" };
      createdSession = s.created_session;
    }
    let rename: Record<string, string> | undefined;
    if (s.rename !== undefined) {
      if (typeof s.rename !== "object" || s.rename === null || Array.isArray(s.rename) || Object.getPrototypeOf(s.rename) !== Object.prototype) {
        return { ok: false, why: "bad rename in state.json" };
      }
      const entries = Object.entries(s.rename as Record<string, unknown>);
      if (entries.length > 16) return { ok: false, why: "bad rename in state.json" };
      const out: Record<string, string> = {};
      const seen = new Set<string>();
      for (const [k, v] of entries) {
        if (!ROLE_RE.test(k) || k === "lead" || typeof v !== "string" || !ROLE_RE.test(v) || v === "lead" || seen.has(v)) {
          return { ok: false, why: "bad rename in state.json" };
        }
        seen.add(v);
        out[k] = v;
      }
      rename = out;
    }
    return {
      ok: true, leadPane: s.lead_pane, leadTerminal: s.lead_terminal, prefix: s.prefix, roles,
      ...(variant !== undefined ? { variant } : {}),
      ...(rename !== undefined ? { rename } : {}),
      ...(createdSession !== undefined ? { createdSession } : {}),
    };
  } catch {
    return { ok: false, why: "state.json unreadable" };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/** [lc94] The team record beside the queue dir (<data>/teams/<session>/record.json), read with the queue log's file
 *  rules: no symlink anywhere, own uid, never group/world-writable, capped. A record of another project dir is
 *  OTHER_PROJECT_RECORD (its own refusal); another session or an untrusted file is UNUSABLE_RECORD (P2-8).
 *  null = MISSING record, so only the four built-in workers are queueable; the two refusal values queue nothing. */
export const UNUSABLE_RECORD = "unusable" as const;
export const OTHER_PROJECT_RECORD = "other-project" as const;
export type RecordRead = TeamRecord | null | typeof UNUSABLE_RECORD | typeof OTHER_PROJECT_RECORD;

/** [lc94-r5fix P1-2] The only owner-facing refusal for another project's record; names only the teams dir/session. */
export const otherProjectWhy = (dir: string, session: string): string =>
  `record belongs to another project: move ${dirname(dir)}/teams/${session} aside`;

const missingErr = (e: unknown): boolean => typeof e === "object" && e !== null && (e as NodeJS.ErrnoException).code === "ENOENT";

export function readRecord(dir: string, session: string, projectDir: string | undefined, uid: number = process.getuid?.() ?? 0): RecordRead {
  if (!isSessionName(session)) return UNUSABLE_RECORD;
  let fd: number | undefined;
  try {
    const teams = `${dirname(dir)}/teams`;
    const own = `${teams}/${session}`;
    // Only a missing teams/ or session dir (or a missing record.json in a real session dir) is "missing".
    let stTeams;
    try { stTeams = lstatSync(teams); } catch (e) { return missingErr(e) ? null : UNUSABLE_RECORD; }
    if (!stTeams.isDirectory() || stTeams.isSymbolicLink() || stTeams.uid !== uid || (stTeams.mode & 0o022) !== 0) return UNUSABLE_RECORD;
    let stOwn;
    try { stOwn = lstatSync(own); } catch (e) { return missingErr(e) ? null : UNUSABLE_RECORD; }
    if (!stOwn.isDirectory() || stOwn.isSymbolicLink() || stOwn.uid !== uid || (stOwn.mode & 0o022) !== 0) return UNUSABLE_RECORD;
    if (realpathSync(own) !== own) return UNUSABLE_RECORD;
    try {
      fd = openSync(`${own}/record.json`, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      return missingErr(e) ? null : UNUSABLE_RECORD; // ELOOP (symlink), EACCES, EPERM, EIO = unusable
    }
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== uid || (st.mode & 0o022) !== 0 || st.size > RECORD_MAX_BYTES) return UNUSABLE_RECORD;
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) {
      const n = readSync(fd, buf, read, st.size - read, read);
      if (n <= 0) break;
      read += n;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(buf.toString("utf8", 0, read)); } catch { return UNUSABLE_RECORD; }
    const record = parseRecord(parsed);
    if (record === null || record.session !== session) return UNUSABLE_RECORD;
    if (projectDir === undefined) return UNUSABLE_RECORD;
    if (record.dir !== projectDir) return OTHER_PROJECT_RECORD; // another project's record: its own refusal
    return record;
  } catch {
    return UNUSABLE_RECORD;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* never fatal */ } }
  }
}

/** [lc94] The workers whose queue is delivered and shown: the built-in four for a MISSING record, none for an
 *  unusable record, else the record's write members in its order. A leaving member stays: what was queued before is
 *  still delivered. */
export function queueWorkers(record: RecordRead): string[] {
  if (record === UNUSABLE_RECORD || record === OTHER_PROJECT_RECORD) return []; // P2-8/P1-2: never fall back to the built-in four
  if (record === null) return [...QUEUE_WORKERS];
  const takes = (m: TeamRecord["members"][number]): boolean => m.access === "write" && m.foreign !== true; // B27: nothing touches a foreign agent
  const old = QUEUE_WORKERS.filter((k) => !record.former.some((f) => f.key === k) && record.members.every((m) => m.key !== k || takes(m)));
  const added = [...record.order, ...record.members.map((m) => m.key)].filter((k) => record.members.some((m) => m.key === k && takes(m)));
  return [...new Set<string>([...old, ...added])].slice(0, QUEUE_WORKERS_MAX);
}

export const LEAVING_WHY = "this member is leaving: assign nothing new";

/** The ONE writer for a queue entry. Order: (1) role (2) checkBrief (3) readTeam (3b) lead pane (4) roles (5) caps (6) append. */
export interface AddEntryArgs {
  dir: string; // the QUEUE dir itself: the CLI has the baked absolute dir, not a home
  session: string;
  worker: string;
  briefPath: string;
  pane: string; // HERDR_PANE_ID of the caller; only the lead pane may queue
  by: QueueBy;
  now: number;
  rand?: () => string;
  uid?: number;
  gid?: number;
  perSession?: number;
  title?: string;
  summary?: string;
  mission?: string;
  kind?: "task" | "review";
  dependsOn?: string[];
}

/**
 * The one add path, checks in THIS order, first failure returns: (1) the role (lead, the
 * read-only roles, anything unknown - distinct reasons), (2) checkBrief (gives dir/task),
 * (3) readTeam, (4) the worker must be a key of team.roles (renamed teams: v1 refuses),
 * (5) the queue dir + the caps (20 open per worker, 200 open per session), (6) append.
 * Codes: "refused" (a check), "full" (a cap or the log cap), "failed" (file trouble).
 */
export function addEntry(a: AddEntryArgs): { ok: true; id: string } | { ok: false; why: string; code: "refused" | "full" | "failed" } {
  if (a.worker === "lead") return { ok: false, why: "lead cannot be queued", code: "refused" };
  // the record entry wins over the built-in role lists; the project dir is re-proved by checkBrief below
  const record = readRecord(a.dir, a.session, /^(.+)\/\.herdr-team\/briefs\/[^/]+$/.exec(a.briefPath)?.[1], a.uid);
  if (record === UNUSABLE_RECORD) return { ok: false, why: "team record unusable", code: "refused" };
  if (record === OTHER_PROJECT_RECORD) return { ok: false, why: otherProjectWhy(a.dir, a.session), code: "refused" };
  const member = record?.members.find((m) => m.key === a.worker);
  if (member !== undefined ? member.access === "read" : (QUEUE_READ_ONLY_ROLES as readonly string[]).includes(a.worker)) {
    return { ok: false, why: "read-only roles cannot run herdr-queue done", code: "refused" };
  }
  if (member?.state === "leaving") return { ok: false, why: LEAVING_WHY, code: "refused" };
  if (!queueWorkers(record).includes(a.worker)) return { ok: false, why: "unknown role", code: "refused" }; // the same list as delivery
  const hasExtras = a.title !== undefined || a.summary !== undefined || a.mission !== undefined || a.kind !== undefined || a.dependsOn !== undefined;
  if (hasExtras) {
    if (a.title === undefined) return { ok: false, why: "a title is required", code: "refused" };
    if (!isTitle(a.title)) return { ok: false, why: "bad title", code: "refused" };
    if (a.summary !== undefined && !isSummary(a.summary)) return { ok: false, why: "bad summary", code: "refused" };
    if (a.mission !== undefined && !isMission(a.mission)) return { ok: false, why: "bad mission", code: "refused" };
    if (a.kind !== undefined && !isKind(a.kind)) return { ok: false, why: "bad kind", code: "refused" };
    if (a.dependsOn !== undefined && !isDepends(a.dependsOn, isTask)) return { ok: false, why: "bad dependencies", code: "refused" };
  }
  const b = checkBrief(a.briefPath, { uid: a.uid, gid: a.gid });
  if (!b.ok) return { ok: false, why: b.why, code: "refused" };
  if (a.dependsOn !== undefined && a.dependsOn.includes(b.task)) return { ok: false, why: "a task cannot depend on itself", code: "refused" };
  const team = readTeam(b.dir, a.session, { uid: a.uid });
  if (!team.ok) return { ok: false, why: team.why, code: "refused" };
  if (a.pane !== team.leadPane) return { ok: false, why: "only the lead pane may queue briefs", code: "refused" };
  // hasOwn, never `in`: a prototype key of the roles object must never match a role
  if (!Object.hasOwn(team.roles, a.worker)) return { ok: false, why: "renamed roles are not supported in v1", code: "refused" };
  if (ensureQueueDir(a.dir, a.uid) === "bad_dir") return { ok: false, why: "bad queue dir", code: "failed" };
  const r = readQueue(a.dir, a.session);
  if (r === undefined) return { ok: false, why: "queue log unreadable", code: "failed" };
  if (r.state === "too_large") return { ok: false, why: "queue log too large", code: "full" };
  if (openEntries(r.q, a.worker).length >= QUEUE_PER_WORKER) return { ok: false, why: "the worker's queue is full", code: "full" };
  const openSession = r.q.entries.filter((e) => e.sentAt === undefined && !e.dropped).length;
  if (openSession >= (a.perSession ?? QUEUE_PER_SESSION)) return { ok: false, why: "the session's queue is full", code: "full" };
  const id = newId([...r.q.entries.map((e) => e.id), ...r.q.assigns.map((x) => x.id)], a.rand);
  const ev: Extract<QueueEvent, { t: "add" }> = {
    t: "add", id, worker: a.worker, brief: a.briefPath, task: b.task, dir: b.dir, by: a.by, ts: a.now,
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.summary !== undefined ? { summary: a.summary } : {}),
    ...(a.mission !== undefined ? { mission: a.mission } : {}),
    ...(a.kind !== undefined ? { kind: a.kind } : {}),
    ...(a.dependsOn !== undefined ? { dependsOn: [...a.dependsOn] } : {}),
  };
  const w = appendQueue(a.dir, a.session, ev);
  if (w === "full") return { ok: false, why: "queue log is full", code: "full" };
  if (w === "failed") return { ok: false, why: "queue write failed", code: "failed" };
  return { ok: true, id };
}
