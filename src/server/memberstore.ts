// [lc94-p4a] The server's team record store: record.json + prompts/<key>.md under the injected teams
// dir, and pure seeding/refresh logic. Files follow templatestore.ts: 0700 dirs, 0600 files, one-fd
// O_NOFOLLOW reads, atomic writePrivateFile writes, corrupt never overwritten. No herdr, no paths
// from state.json, no role text or names in logs, never throws.
import {
  closeSync, constants as fsConst, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync,
} from "node:fs";
import { basename } from "node:path";
import { ensureIdeasDir } from "./ideasfile.ts";
import { writePrivateFile } from "./privatefile.ts";
import { isPaneId, isSessionName, isTabId } from "./ids.ts";
import {
  AVATAR_IDS, MEMBERS_MAX, RECORD_MAX_BYTES, ROLE_TEXT_MAX, checkRoleText, isValidMemberKey,
  isValidThinking, parseRecord, type AvatarId, type LeadEntry, type Member, type MemberAccess, type TeamRecord,
} from "../shared/members.ts";
import { fixedPerson } from "../shared/people.ts";
import { TEAM_MODEL_RE, TEAM_PATH_RE } from "../shared/team.ts";
import { TIME_MAX } from "../shared/queue.ts";
import type { RoleTextWhy } from "../shared/members.ts";

const PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const PERSONA_RE = /^[a-z][a-z0-9-]{0,40}$/;
const TAB_RE = /^w[0-9A-Z]+:t[0-9A-Z]+$/;

export const ROLE_TEXT_FILE_MAX_BYTES = ROLE_TEXT_MAX * 4; // 16 000 chars, at most 4 UTF-8 bytes each
export type LogFn = (event: string, fields: Record<string, string | number>) => void;

export type MemberReadResult =
  | { ok: true; record: TeamRecord }
  | { ok: false; code: "missing" | "corrupt" }
  | { ok: false; code: "other_project"; record: TeamRecord };
export type MemberWriteResult =
  | { ok: true; record: TeamRecord }
  | { ok: false; code: "bad" | "corrupt" | "other_project" | "changed" | "full" | "failed" };
export type RoleTextWriteResult =
  | { ok: true }
  | { ok: false; code: "bad" | "corrupt" | "other_project" | "changed" | "failed"; why?: RoleTextWhy; line?: number };
export type RoleTextReadResult =
  | { ok: true; text: string }
  | { ok: false; code: "bad" | "missing" | "corrupt" };
export type RoleTextDeleteResult = { ok: true } | { ok: false; code: "bad" | "corrupt" | "failed" };

export interface SeedTeamRole {
  readonly pane: string;
  readonly terminal: string;
  readonly model?: string;
  readonly started?: number;
  readonly tab?: string;
  readonly tabId?: string;
}
export interface SeedTeamState {
  readonly prefix: string;
  readonly leadPane: string;
  readonly leadTerminal: string;
  /** state.json `variant`: "full" (herdr-team-full.sh) or "small" (herdr-team-small.sh). */
  readonly variant: "full" | "small";
  /** state.json `rename`: original role name -> renamed key. */
  readonly rename: Readonly<Record<string, string>>;
  readonly roles: Readonly<Record<string, SeedTeamRole>>;
}
/** One entry of the script's `roles --json` catalogue. Missing/invalid access = not seedable (B3). */
export interface SeedCatalogRole {
  readonly key: string;
  readonly persona: string;
  readonly thinking: string;
  readonly access?: MemberAccess;
  readonly model?: string;
  readonly lane?: string;
  readonly tab?: string;
  readonly available?: boolean;
}
export interface SeedLivePane {
  readonly pane: string;
  readonly agent?: string;
  readonly name?: string;
  /** The pi session name `<prefix>.<key>` / `<prefix>.lead` (used for B12 prefix confirmation and A2). */
  readonly piName?: string;
  readonly sessionFile?: string;
  readonly tab?: string;
  /** B4: the caller already checked matchWorker/matchLead (pane generation against state.json). */
  readonly matches: boolean;
}
export interface SeedLiveFacts {
  readonly panes: readonly SeedLivePane[];
}
export interface SeedInput {
  readonly session: string;
  readonly dir: string;
  readonly createdSession: boolean;
  readonly state: SeedTeamState;
  readonly catalog: readonly SeedCatalogRole[];
  readonly live: SeedLiveFacts;
}
export type SeedResult =
  | { ok: true; seeded: true; record: TeamRecord }
  | { ok: true; seeded: false; record?: TeamRecord }
  | { ok: false; code: "bad" | "corrupt" | "other_project" | "failed" | "full"; record?: TeamRecord };

/** B4/B21: the caller says the matched pane still holds; then pane and sessionFile may be updated. */
export interface RefreshFacts {
  readonly key: string; // member key or "lead"
  readonly holds: boolean;
  readonly pane?: string;
  readonly sessionFile?: string;
}

export interface MemberStore {
  /** Read one session's record. Missing/corrupt/ok, plus other_project when expectedDir differs (B6). */
  read(session: string, expectedDir?: string): MemberReadResult;
  /** Write `record` when its rev matches the stored rev (or 0 on create); stores rev + 1. */
  write(record: TeamRecord): MemberWriteResult;
  writeText(session: string, key: string, text: string, base: { dir: string; rev: number }): RoleTextWriteResult;
  readText(session: string, key: string): RoleTextReadResult;
  deleteText(session: string, key: string): RoleTextDeleteResult;
  /** [lc94-p5a] remove a valid record of this project (used when an init add fails before the team exists). */
  deleteRecord(session: string, expectedDir?: string): { ok: true } | { ok: false; code: "bad" | "corrupt" | "other_project" | "failed" };
  /** Seed an existing team from state + catalogue + live facts; never replaces an existing record. */
  seed(input: SeedInput): SeedResult;
  /** Update pane/sessionFile of one member or the lead only while `holds` is true. */
  refresh(record: TeamRecord, facts: RefreshFacts): MemberWriteResult;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isSafePath = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 1024 && TEAM_PATH_RE.test(v) && !v.split("/").includes("..");
const isStamp = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= TIME_MAX;
const cap = (key: string): string => `${key.charAt(0).toUpperCase()}${key.slice(1)}`;

/** [lc94-r5fixb] S-P2-2: lexical check of a pi session file path (inside <home>/.pi/agent/sessions, .jsonl, no ".."). */
export const PI_SESSIONS_SUBPATH = ".pi/agent/sessions";
export function isPiSessionFile(home: string | undefined, path: unknown): path is string {
  if (typeof home !== "string" || home.length === 0 || !TEAM_PATH_RE.test(home) || home.includes("..")) return false;
  if (typeof path !== "string" || path.length === 0 || !TEAM_PATH_RE.test(path) || path.includes("..")) return false;
  if (!path.endsWith(".jsonl")) return false;
  const root = `${home.length > 1 ? home.replace(/\/+$/, "") : home}/${PI_SESSIONS_SUBPATH}`;
  if (!path.startsWith(`${root}/`)) return false;
  const rel = path.slice(root.length + 1);
  if (rel === "" || rel.endsWith("/")) return false;
  return !rel.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
}

/** [lc94-r5fixb] S-P1-2: move an existing real private teams/<session>/ aside before a new session of that name. */
export function moveSessionDirAside(o: { dir: string; session: string; uid: number; now?: () => number }):
  { ok: true; moved: boolean } | { ok: false } {
  try {
    if (!isSessionName(o.session)) return { ok: true, moved: false };
    const root = typeof o.dir === "string" && o.dir.length > 1 ? o.dir.replace(/\/+$/, "") : o.dir;
    const dirStateOf = (path: string): "ok" | "missing" | "bad" => {
      try {
        const st = lstatSync(path);
        if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== o.uid || (st.mode & 0o077) !== 0) return "bad";
        if (realpathSync(path) !== path) return "bad";
        return "ok";
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "bad";
      }
    };
    const rs = dirStateOf(root);
    if (rs !== "ok") return { ok: true, moved: false }; // missing or untrusted root: never touch
    const src = `${root}/${o.session}`;
    const ss = dirStateOf(src);
    if (ss !== "ok") return { ok: true, moved: false }; // missing or bad/symlink: store refuses it too
    const base = `${o.session}.old-${(o.now ?? Date.now)()}`;
    let aside = base;
    for (let i = 1; i <= 100; i++) {
      try { lstatSync(`${root}/${aside}`); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
        return { ok: false };
      }
      aside = `${base}-${i}`;
    }
    try { renameSync(src, `${root}/${aside}`); return { ok: true, moved: true }; } catch { return { ok: false }; }
  } catch {
    return { ok: false };
  }
}

export function createMemberStore(o: {
  dir: string;
  uid?: number;
  now?: () => number;
  log?: LogFn;
}): MemberStore {
  const root = typeof o.dir === "string" && o.dir.length > 1 ? o.dir.replace(/\/+$/, "") : o.dir;
  const uid = o.uid ?? (process.getuid?.() ?? 0);
  const now = o.now ?? Date.now;
  const log: LogFn = o.log ?? (() => {});
  const sessionDirOf = (session: string): string => `${root}/${session}`;
  const recordFileOf = (session: string): string => `${sessionDirOf(session)}/record.json`;

  const readFailed = (reason: string): { ok: false; code: "corrupt" } => {
    log("members_read_failed", { reason, at: now() });
    return { ok: false, code: "corrupt" };
  };

  /** A real, canonical 0700 dir owned by uid: "ok" | "missing" | "bad". */
  const dirState = (path: string): "ok" | "missing" | "bad" => {
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o077) !== 0) return "bad";
      if (realpathSync(path) !== path) return "bad";
      return "ok";
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "bad";
    }
  };

  const ensurePrivateDirs = (paths: readonly string[]): "ok" | "corrupt" | "failed" => {
    for (const p of paths) {
      const s = dirState(p);
      if (s === "bad") return "corrupt";
      if (s === "ok") continue;
      if (ensureIdeasDir(p, uid) !== "ok") return "failed";
    }
    return "ok";
  };

  const boundedText = (file: string, maxBytes: number): { ok: true; text: string } | { ok: false; code: "missing" | "corrupt" } => {
    let fd: number | undefined;
    try {
      try {
        fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, code: "missing" };
        log("members_read_failed", { reason: "corrupt", at: now() });
        return { ok: false, code: "corrupt" };
      }
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== uid || (st.mode & 0o077) !== 0 || st.size > maxBytes) {
        log("members_read_failed", { reason: "corrupt", at: now() });
        return { ok: false, code: "corrupt" };
      }
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) {
        const n = readSync(fd, buf, off, st.size - off, off);
        if (n <= 0) break;
        off += n;
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, off));
      } catch {
        log("members_read_failed", { reason: "corrupt", at: now() });
        return { ok: false, code: "corrupt" };
      }
      return { ok: true, text };
    } catch {
      log("members_read_failed", { reason: "corrupt", at: now() });
      return { ok: false, code: "corrupt" };
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
    }
  };

  const readRecord = (session: string, expectedDir?: string): MemberReadResult => {
    if (typeof session !== "string" || !isSessionName(session)) return { ok: false, code: "missing" };
    const rs = dirState(root);
    if (rs === "missing") return { ok: false, code: "missing" };
    if (rs === "bad") return readFailed("corrupt");
    const sessionDir = sessionDirOf(session);
    const ss = dirState(sessionDir);
    if (ss === "missing") return { ok: false, code: "missing" };
    if (ss === "bad") return readFailed("corrupt");
    const r = boundedText(recordFileOf(session), RECORD_MAX_BYTES);
    if (!r.ok) return r.code === "missing" ? { ok: false, code: "missing" } : r;
    let raw: unknown;
    try {
      raw = JSON.parse(r.text);
    } catch {
      return readFailed("corrupt");
    }
    const rec = parseRecord(raw);
    if (rec === null) return readFailed("corrupt");
    if (rec.session !== session) return readFailed("corrupt");
    if (expectedDir !== undefined && rec.dir !== expectedDir) return { ok: false, code: "other_project", record: rec };
    return { ok: true, record: rec };
  };

  const writeRecord = (input: TeamRecord): MemberWriteResult => {
    let rec: TeamRecord | null;
    try { rec = parseRecord(input); } catch { rec = null; }
    if (rec === null) return { ok: false, code: "bad" };
    if (!isSessionName(rec.session)) return { ok: false, code: "bad" };
    const cur = readRecord(rec.session);
    if (cur.ok === false && cur.code === "corrupt") return { ok: false, code: "corrupt" };
    if (cur.ok === true) {
      if (cur.record.dir !== rec.dir) return { ok: false, code: "other_project" };
      if (cur.record.rev !== rec.rev) return { ok: false, code: "changed" };
    } else if (rec.rev !== 0) {
      return { ok: false, code: "changed" }; // a missing record is created from base rev 0 only
    }
    const nextRev = cur.ok === true ? cur.record.rev + 1 : 1;
    const next = parseRecord({ ...rec, rev: nextRev });
    if (next === null) return { ok: false, code: "bad" };
    const json = `${JSON.stringify(next)}\n`;
    if (Buffer.byteLength(json, "utf8") > RECORD_MAX_BYTES) return { ok: false, code: "full" };
    const dirs = ensurePrivateDirs([root, sessionDirOf(rec.session)]);
    if (dirs !== "ok") {
      log("members_write_failed", { reason: dirs, at: now() });
      return { ok: false, code: dirs };
    }
    try {
      writePrivateFile(sessionDirOf(rec.session), "record.json", json);
    } catch {
      log("members_write_failed", { reason: "write", at: now() });
      return { ok: false, code: "failed" };
    }
    return { ok: true, record: next };
  };

  const deleteRecord = (session: string, expectedDir?: string): { ok: true } | { ok: false; code: "bad" | "corrupt" | "other_project" | "failed" } => {
    if (typeof session !== "string" || !isSessionName(session)) return { ok: false, code: "bad" };
    const r = readRecord(session, expectedDir);
    if (r.ok === false) {
      if (r.code === "missing") return { ok: true };
      if (r.code === "corrupt") return { ok: false, code: "corrupt" };
      if (r.code === "other_project") return { ok: false, code: "other_project" };
      return { ok: false, code: "failed" };
    }
    try {
      unlinkSync(recordFileOf(session));
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true };
      log("members_write_failed", { reason: "delete", at: now() });
      return { ok: false, code: "failed" };
    }
  };

  const rolePaths = (session: string, key: string): { dir: string; file: string } | undefined => {
    if (!isSessionName(session) || !isValidMemberKey(key)) return undefined;
    const dir = `${sessionDirOf(session)}/prompts`;
    return { dir, file: `${dir}/${key}.md` };
  };

  const readRoleText = (session: string, key: string): RoleTextReadResult => {
    const paths = rolePaths(session, key);
    if (paths === undefined) return { ok: false, code: "bad" };
    const rs = dirState(root);
    if (rs === "missing") return { ok: false, code: "missing" };
    if (rs === "bad") return readFailed("corrupt");
    const ss = dirState(sessionDirOf(session));
    if (ss === "missing") return { ok: false, code: "missing" };
    if (ss === "bad") return readFailed("corrupt");
    const ps = dirState(paths.dir);
    if (ps === "missing") return { ok: false, code: "missing" };
    if (ps === "bad") return readFailed("corrupt");
    const r = boundedText(paths.file, ROLE_TEXT_FILE_MAX_BYTES);
    if (!r.ok) return r;
    if (!checkRoleText(r.text).ok) return readFailed("corrupt");
    return { ok: true, text: r.text };
  };

  const writeRoleText = (session: string, key: string, text: string, base: { dir: string; rev: number }): RoleTextWriteResult => {
    const paths = rolePaths(session, key);
    if (paths === undefined) return { ok: false, code: "bad" };
    if (typeof base !== "object" || base === null || !isSafePath(base.dir)) return { ok: false, code: "bad" };
    if (typeof base.rev !== "number" || !Number.isSafeInteger(base.rev) || base.rev < 0) return { ok: false, code: "bad" };
    const cur = readRecord(session, base.dir);
    if (cur.ok) {
      if (cur.record.rev !== base.rev) return { ok: false, code: "changed" };
    } else if (cur.code === "corrupt") {
      return { ok: false, code: "corrupt" };
    } else if (cur.code === "other_project") {
      return { ok: false, code: "other_project" };
    } else if (base.rev !== 0) {
      return { ok: false, code: "changed" }; // a missing record is only writable against base rev 0
    }
    const chk = checkRoleText(text);
    if (!chk.ok) return { ok: false, code: "bad", why: chk.why, ...(chk.line !== undefined ? { line: chk.line } : {}) };
    const dirs = ensurePrivateDirs([root, sessionDirOf(session), paths.dir]);
    if (dirs !== "ok") {
      log("members_write_failed", { reason: dirs, at: now() });
      return { ok: false, code: dirs === "corrupt" ? "corrupt" : "failed" };
    }
    try {
      writePrivateFile(paths.dir, basename(paths.file), text);
    } catch {
      log("members_write_failed", { reason: "write", at: now() });
      return { ok: false, code: "failed" };
    }
    return { ok: true };
  };

  const deleteRoleText = (session: string, key: string): RoleTextDeleteResult => {
    const paths = rolePaths(session, key);
    if (paths === undefined) return { ok: false, code: "bad" };
    const states = [dirState(root), dirState(sessionDirOf(session)), dirState(paths.dir)];
    if (states.includes("bad")) return { ok: false, code: "corrupt" };
    if (states.includes("missing")) return { ok: true };
    try {
      const st = lstatSync(paths.file);
      if (st.isDirectory()) return { ok: false, code: "failed" };
      unlinkSync(paths.file);
      return { ok: true };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { ok: true };
      return { ok: false, code: "failed" };
    }
  };

  const seed = (input: SeedInput): SeedResult => {
    try {
      if (typeof input !== "object" || input === null) return { ok: false, code: "bad" };
      const { session, dir, createdSession, state, catalog, live } = input;
      if (!isSessionName(session) || !isSafePath(dir) || typeof createdSession !== "boolean") return { ok: false, code: "bad" };
      if (typeof state !== "object" || state === null || typeof state.leadPane !== "string" || !isPaneId(state.leadPane)) return { ok: false, code: "bad" };
      if (typeof state.roles !== "object" || state.roles === null || Array.isArray(state.roles)) return { ok: false, code: "bad" };
      if (state.variant !== "full" && state.variant !== "small") return { ok: false, code: "bad" };
      if (typeof state.rename !== "object" || state.rename === null || Array.isArray(state.rename) || Object.getPrototypeOf(state.rename) !== Object.prototype) return { ok: false, code: "bad" };
      if (!Array.isArray(catalog) || typeof live !== "object" || live === null || !Array.isArray(live.panes)) return { ok: false, code: "bad" };

      const renameByNew = new Map<string, string>();
      for (const [orig, next] of Object.entries(state.rename)) {
        if (!isValidMemberKey(orig) || typeof next !== "string" || !isValidMemberKey(next) || renameByNew.has(next)) return { ok: false, code: "bad" };
        renameByNew.set(next, orig);
      }

      const existing = readRecord(session, dir);
      let existingRecord: TeamRecord | undefined;
      if (existing.ok === false) {
        if (existing.code === "corrupt") return { ok: false, code: "corrupt" };
        if (existing.code === "other_project") return { ok: false, code: "other_project", record: existing.record };
        // missing: continue
      } else {
        existingRecord = existing.record;
      }

      const catalogByKey = new Map<string, SeedCatalogRole>();
      for (const c of catalog) {
        if (typeof c !== "object" || c === null || typeof c.key !== "string" || !isValidMemberKey(c.key) || catalogByKey.has(c.key)) continue;
        catalogByKey.set(c.key, c);
      }
      const catalogOk = (c: SeedCatalogRole | undefined): c is SeedCatalogRole =>
        c !== undefined && typeof c.persona === "string" && PERSONA_RE.test(c.persona)
        && isValidThinking(c.thinking) && (c.access === "read" || c.access === "write");
      // P2-4: no catalogue -> no seed; the other variant's catalogue -> no seed.
      if (catalogByKey.size === 0) return existingRecord !== undefined ? { ok: true, seeded: false, record: existingRecord } : { ok: true, seeded: false };
      const catKeys = [...catalogByKey.keys()];
      const hasSmall = catKeys.includes("builder");
      const hasFull = catKeys.some((k) => ["architect", "planner", "backend", "frontend", "senior", "secrev", "debugger"].includes(k));
      const catalogVariant = hasSmall && !hasFull ? "small" : hasFull && !hasSmall ? "full" : undefined;
      if (catalogVariant === undefined || catalogVariant !== state.variant) {
        return existingRecord !== undefined ? { ok: true, seeded: false, record: existingRecord } : { ok: true, seeded: false };
      }

      const liveByPane = new Map<string, SeedLivePane>();
      for (const p of live.panes) {
        if (typeof p !== "object" || p === null || typeof p.pane !== "string" || !isPaneId(p.pane) || liveByPane.has(p.pane)) continue;
        liveByPane.set(p.pane, p);
      }
      // P2-6: count safe session files across distinct live panes; a file on two panes goes to neither.
      const fileCounts = new Map<string, number>();
      for (const fact of liveByPane.values()) {
        if (!isSafePath(fact.sessionFile)) continue;
        fileCounts.set(fact.sessionFile, (fileCounts.get(fact.sessionFile) ?? 0) + 1);
      }
      const usedFiles = new Set<string>();
      if (existingRecord !== undefined) {
        if (existingRecord.lead.sessionFile !== undefined) usedFiles.add(existingRecord.lead.sessionFile);
        for (const m of existingRecord.members) if (m.sessionFile !== undefined) usedFiles.add(m.sessionFile);
        for (const f of existingRecord.former) if (f.sessionFile !== undefined) usedFiles.add(f.sessionFile);
      }
      const uniqueSessionFile = (fact: SeedLivePane | undefined): string | undefined => {
        if (fact === undefined || !isSafePath(fact.sessionFile)) return undefined;
        if ((fileCounts.get(fact.sessionFile) ?? 0) !== 1 || usedFiles.has(fact.sessionFile)) return undefined;
        usedFiles.add(fact.sessionFile);
        return fact.sessionFile;
      };

      // P2-3: the lead must be matched (matches + pi), else retry later; never rules from createdSession alone.
      const leadFact = liveByPane.get(state.leadPane);
      const leadHeld = leadFact !== undefined && leadFact.matches === true && leadFact.agent === "pi";
      if (!leadHeld) {
        return existingRecord !== undefined ? { ok: true, seeded: false, record: existingRecord } : { ok: true, seeded: false };
      }

      const existingKeys = new Set<string>();
      const usedPanes = new Set<string>([state.leadPane]);
      if (existingRecord !== undefined) {
        existingKeys.add(existingRecord.lead.pane);
        if (existingRecord.lead.sessionFile !== undefined) usedFiles.add(existingRecord.lead.sessionFile);
        for (const m of existingRecord.members) {
          existingKeys.add(m.key);
          if (m.pane !== undefined) usedPanes.add(m.pane);
        }
        for (const f of existingRecord.former) existingKeys.add(f.key);
      }
      // (existing keys set also includes the lead pane so it can never be reused by a member)
      const room = MEMBERS_MAX - (existingRecord?.members.length ?? 0);
      type Pending = {
        readonly fact: SeedLivePane;
        readonly member: Member;
        readonly fixedAvatar?: AvatarId;
      };
      const pending: Pending[] = [];
      for (const key of Object.keys(state.roles)) {
        if (pending.length >= room) break;
        if (!isValidMemberKey(key)) continue;
        if (existingKeys.has(key)) continue;
        const sr = state.roles[key];
        if (typeof sr !== "object" || sr === null || typeof sr.pane !== "string" || !isPaneId(sr.pane)) continue;
        if (sr.pane === state.leadPane || usedPanes.has(sr.pane)) continue;
        const fact = liveByPane.get(sr.pane);
        if (fact === undefined) continue;
        // P1-2: required matches + pi + herdr name fitting the role key; no fallbacks.
        if (!(fact.matches === true && fact.agent === "pi" && fact.name === key)) continue;
        const orig = renameByNew.get(key) ?? key;
        const rawEntry = catalogByKey.get(orig);
        // B3: a catalogue role without a valid access (old `roles --json`) is not seedable.
        if (rawEntry !== undefined && !catalogOk(rawEntry)) continue;
        const entry = rawEntry;
        // R1: state model if valid, else the catalogue model; skip only when both are missing.
        const srModel = typeof sr.model === "string" && TEAM_MODEL_RE.test(sr.model) ? sr.model : undefined;
        const entryModel = entry !== undefined && typeof entry.model === "string" && TEAM_MODEL_RE.test(entry.model) ? entry.model : undefined;
        const model = srModel ?? entryModel;
        if (model === undefined) continue;
        const fixed = fixedPerson(orig);
        const joinedAt = isStamp(sr.started) ? sr.started : (() => { const n = now(); return isStamp(n) ? n : 0; })();
        const tab = typeof fact.tab === "string" && isTabId(fact.tab) ? fact.tab
          : typeof sr.tab === "string" && isTabId(sr.tab) ? sr.tab
            : typeof sr.tabId === "string" && isTabId(sr.tabId) ? sr.tabId : undefined;
        const sessionFile = uniqueSessionFile(fact);
        const m: Member = {
          key,
          name: fixed?.name ?? cap(key),
          avatar: fixed?.avatar ?? AVATAR_IDS[0],
          role: fixed?.role ?? cap(key),
          access: entry !== undefined ? entry.access! : "read",
          model,
          modelRecorded: true,
          ...(entry === undefined ? { foreign: true as const } : {}),
          thinking: entry !== undefined ? entry.thinking as Member["thinking"] : "medium",
          prompt: entry !== undefined ? { from: "persona", persona: entry.persona } : { from: "own" },
          promptRev: 0,
          pane: sr.pane,
          ...(tab !== undefined ? { tab } : {}),
          ...(sessionFile !== undefined ? { sessionFile } : {}),
          state: "active",
          joinedAt,
        };
        pending.push({ fact, member: m, ...(fixed !== undefined ? { fixedAvatar: fixed.avatar } : {}) });
        usedPanes.add(sr.pane);
      }
      if (pending.length === 0) {
        return existingRecord !== undefined ? { ok: true, seeded: false, record: existingRecord } : { ok: true, seeded: false };
      }

      const leadFixed = fixedPerson("lead") ?? { name: "Milo", avatar: "milo" as AvatarId, role: "Lead" };
      let leadSessionFile: string | undefined;
      if (existingRecord === undefined) leadSessionFile = uniqueSessionFile(leadFact);
      // Unknown keys get the first avatar not used by the lead, existing members or another seeded member.
      const baseLeadAvatar: AvatarId = existingRecord?.lead.avatar ?? leadFixed.avatar;
      const usedAvatars = new Set<AvatarId>([baseLeadAvatar]);
      if (existingRecord !== undefined) for (const m of existingRecord.members) usedAvatars.add(m.avatar);
      for (const p of pending) if (p.fixedAvatar !== undefined) usedAvatars.add(p.fixedAvatar);
      const newMembers: Member[] = pending.map((p) => {
        if (p.fixedAvatar !== undefined) return { ...p.member };
        const free = AVATAR_IDS.find((a) => !usedAvatars.has(a)) ?? AVATAR_IDS[0];
        usedAvatars.add(free);
        return { ...p.member, avatar: free };
      });

      // R2: an existing record of the same dir gets only the newly held roles appended; no existing entry is touched.
      if (existingRecord !== undefined) {
        const merged: TeamRecord = {
          ...existingRecord,
          members: [...existingRecord.members, ...newMembers],
          order: [...existingRecord.order, ...newMembers.map((m) => m.key)],
        };
        const w = writeRecord(merged);
        if (!w.ok) {
          if (w.code === "changed") {
            const again = readRecord(session, dir);
            if (again.ok) return { ok: true, seeded: false, record: again.record };
            if (again.code === "corrupt") return { ok: false, code: "corrupt" };
            if (again.code === "other_project") return { ok: false, code: "other_project", record: again.record };
            return { ok: false, code: "failed" };
          }
          return { ok: false, code: w.code };
        }
        return { ok: true, seeded: true, record: w.record };
      }

      // B12: use state's prefix only when a matched live pi session name confirms it; else the session name.
      const candidate = typeof state.prefix === "string" && PREFIX_RE.test(state.prefix) ? state.prefix : session;
      const matches: Array<{ key: string; fact: SeedLivePane }> = pending.map((p, i) => ({ key: newMembers[i]!.key, fact: p.fact }));
      matches.push({ key: "lead", fact: leadFact });
      const prefix = matches.some(({ key, fact }) => fact.piName === `${candidate}.${key}`) ? candidate : session;
      const rules = createdSession === true || leadFact.piName === `${prefix}.lead`;
      const lead: LeadEntry = {
        name: leadFixed.name, avatar: leadFixed.avatar, pane: state.leadPane,
        ...(leadSessionFile !== undefined ? { sessionFile: leadSessionFile } : {}),
        rules,
      };
      const next: TeamRecord = {
        v: 1, session, dir, prefix, rev: 0, order: newMembers.map((m) => m.key), sort: "manual",
        lead, members: newMembers, former: [], history: [],
      };
      const w = writeRecord(next);
      if (!w.ok) {
        if (w.code === "changed") {
          const again = readRecord(session, dir);
          if (again.ok) return { ok: true, seeded: false, record: again.record };
          if (again.code === "corrupt") return { ok: false, code: "corrupt" };
          if (again.code === "other_project") return { ok: false, code: "other_project", record: again.record };
          return { ok: false, code: "failed" };
        }
        return { ok: false, code: w.code };
      }
      return { ok: true, seeded: true, record: w.record };
    } catch {
      return { ok: false, code: "bad" };
    }
  };

  const refresh = (record: TeamRecord, facts: RefreshFacts): MemberWriteResult => {
    try {
      if (typeof record !== "object" || record === null || typeof facts !== "object" || facts === null) return { ok: false, code: "bad" };
      if (typeof facts.holds !== "boolean") return { ok: false, code: "bad" };
      if (!facts.holds) return { ok: true, record };
      if (typeof facts.key !== "string" || facts.key.length === 0) return { ok: false, code: "bad" };
      if (facts.pane !== undefined && (typeof facts.pane !== "string" || !isPaneId(facts.pane))) return { ok: false, code: "bad" };
      if (facts.sessionFile !== undefined && !isSafePath(facts.sessionFile)) return { ok: false, code: "bad" };
      const base = parseRecord(record);
      if (base === null) return { ok: false, code: "bad" };
      if (facts.sessionFile !== undefined) {
        const owner = facts.key === "lead"
          ? base.members.find((m) => m.sessionFile === facts.sessionFile)
          : (base.lead.sessionFile === facts.sessionFile ? base.lead : base.members.find((m) => m.key !== facts.key && m.sessionFile === facts.sessionFile));
        if (owner !== undefined) return { ok: false, code: "bad" }; // B4: never another member's session file
      }
      let next: TeamRecord;
      if (facts.key === "lead") {
        const wantsPane = facts.pane !== undefined && facts.pane !== base.lead.pane;
        const wantsFile = facts.sessionFile !== undefined && facts.sessionFile !== base.lead.sessionFile;
        if (!wantsPane && !wantsFile) return { ok: true, record: base };
        const lead: LeadEntry = {
          ...base.lead,
          ...(facts.pane !== undefined ? { pane: facts.pane } : {}),
          ...(facts.sessionFile !== undefined ? { sessionFile: facts.sessionFile } : {}),
        };
        next = { ...base, lead };
      } else {
        if (!isValidMemberKey(facts.key)) return { ok: false, code: "bad" };
        const idx = base.members.findIndex((m) => m.key === facts.key);
        if (idx < 0) return { ok: false, code: "bad" };
        const cur = base.members[idx]!;
        const wantsPane = facts.pane !== undefined && facts.pane !== cur.pane;
        const wantsFile = facts.sessionFile !== undefined && facts.sessionFile !== cur.sessionFile;
        if (!wantsPane && !wantsFile) return { ok: true, record: base };
        const member: Member = {
          ...cur,
          ...(facts.pane !== undefined ? { pane: facts.pane } : {}),
          ...(facts.sessionFile !== undefined ? { sessionFile: facts.sessionFile } : {}),
        };
        const members = base.members.slice();
        members[idx] = member;
        next = { ...base, members };
      }
      const parsed = parseRecord(next);
      if (parsed === null) return { ok: false, code: "bad" };
      return writeRecord(parsed);
    } catch {
      return { ok: false, code: "bad" };
    }
  };

  return {
    read: (session, expectedDir) => readRecord(session, expectedDir),
    write: (record) => writeRecord(record),
    writeText: (session, key, text, base) => writeRoleText(session, key, text, base),
    readText: (session, key) => readRoleText(session, key),
    deleteText: (session, key) => deleteRoleText(session, key),
    deleteRecord: (session, expectedDir) => deleteRecord(session, expectedDir),
    seed,
    refresh,
  };
}
