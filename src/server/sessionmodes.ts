// The session mode file ([lc35] T2): which sessions are container sessions. The file is
// app-owned and lives OUTSIDE every mount; a MISSING file means "no container sessions",
// an UNREADABLE or CORRUPT file refuses EVERY start (fail closed: modeOf answers
// "refused", set/remove answer "failed") with ONE audit line per incident. set/remove are
// ONE synchronous section (atomic temp+fsync+rename, 0600 in a 0700 dir); a torn temp is
// ignored and swept once older than 10 minutes. MOUNT_PATH_RE - the mount/dir charset of
// the whole containers feature - is defined HERE (the one definition; T3 imports it).
// Fully synchronous: no env, no XDG, no promise fs.
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync, constants as fsConst } from "node:fs";
import { resolve } from "node:path";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { isSessionName } from "./ids.ts";
import { ideasDir } from "./ideasfile.ts";

/** The mount/dir charset: absolute, no spaces/colons/controls, at most 1024 chars, and no ".." anywhere (a traversal can never reach a --mount). */
export const MOUNT_PATH_RE = /^\/(?![\s\S]*\.\.)[A-Za-z0-9._@+=/-]{1,1024}$/;

const READ_CAP = 1024 * 1024; // a bigger mode file is corrupt, never read whole
const TEMP_AGE_MS = 10 * 60_000; // a torn temp is swept once older than this
const TEMP_RE = /^\.session-backends\.[0-9a-f]+\.tmp$/;

export type ModeEntry = { backend: "podman"; dir: string; gitSha?: string; gitIno?: string; hadGit?: boolean; gitTamper?: boolean; unit?: string; gitUnverified?: boolean; team?: number; stopScanned?: boolean }; // + [T9-fix2 M1c] gitUnverified = a stop whose scan could not run (the unit would not die): PERSISTED, the next START scans first // the START record: sha256(.git/config), the .git dir <realpath>|<ino>, whether .git existed; [T9b t2] gitTamper = the STOP-side guard verdict, persisted so the NEXT start refuses why:'git'; [T9-fix m4] unit = the systemd unit of the LAST start, so stopUnit/stopped work from the entry alone after a web-UI restart; [lc40] T3] team = the agent count (lead + workers, integer 2..17) of a TEAM container session, absent = solo - the runtime sets it EXPLICITLY (gitguard's fresh-baseline branch rebuilds the entry without unknown keys); [af2-host-r P1-2] stopScanned = false while the running session's STOP scan is still owed, true once it ran; absent entries are old and are not scanned by reconcile

export interface SessionModes {
  /** "ok" also for a MISSING file; "corrupt" refuses every start until the operator fixes the file. */
  state(): "ok" | "corrupt";
  /** undefined = a host session (only meaningful when state() === "ok"). */
  get(name: string): ModeEntry | undefined;
  /** Atomic temp+fsync+rename 0600; ONE synchronous section; "failed" while corrupt or on a disk error (memory unchanged). */
  set(name: string, e: ModeEntry): "ok" | "failed";
  remove(name: string): "ok" | "failed";
  /** The podman session names. */
  names(): string[];
  /** Re-read the file (after the operator fixed it). */
  reload(): void;
}

/** The lifecycle-facing helper: "refused" for ANY name while the file is corrupt (fail closed). */
export function modeOf(modes: SessionModes, name: string): "host" | "podman" | "refused" {
  if (modes.state() === "corrupt") return "refused";
  return modes.get(name) === undefined ? "host" : "podman";
}

/** <canonical home>/.local/share/herdr-webui/session-backends.json (the ideas-dir canonicalisation). */
export const modesPath = (home: string): string => join(dirname(ideasDir(home)), "session-backends.json");

export function createSessionModes(o: { home: string; now?: () => number; log(event: string, fields: Record<string, string | number>): void }): SessionModes {
  const file = modesPath(o.home);
  const now = o.now ?? Date.now;
  const entries = new Map<string, ModeEntry>();
  let corrupt = false;
  let loggedCorrupt = false;

  const loadOk = (): void => {
    loggedCorrupt = false; // a fresh incident after a fix logs again (m4)
  };
  const load = (): void => {
    corrupt = false;
    entries.clear();
    try {
      innerLoad();
      if (!corrupt) loadOk();
    } catch {
      markCorrupt();
    }
  };
  const innerLoad = (): void => {
    corrupt = false;
    entries.clear();
    const dataDir = dirname(file);
    try {
      // torn temps from a crashed writer: ignored, swept once older than the grace window
      for (const n of readdirSync(dataDir)) {
        if (!TEMP_RE.test(n)) continue;
        try {
          const st = lstatSync(join(dataDir, n));
          if (st.isFile() && now() - st.mtimeMs > TEMP_AGE_MS) unlinkSync(join(dataDir, n));
        } catch { /* raced away */ }
      }
    } catch { /* no dir yet: nothing to sweep */ }
    // [T4-fix m6] the data dir itself is checked first (the ideas rules, read-only: no mkdir):
    // lstat, a real dir, our uid, mode 0700, realpath === itself - anything else is corrupt
    const dirOf = dirname(file);
    try {
      const dst = lstatSync(dirOf);
      if (!dst.isDirectory() || dst.uid !== (process.getuid?.() ?? -1) || (dst.mode & 0o777) !== 0o700 || realpathSync(dirOf) !== dirOf) { markCorrupt(); return; }
    } catch {
      return; // no dir yet: the normal first run (a missing file is not corrupt)
    }
    let st;
    try { st = lstatSync(file); } catch { return; } // a missing file is the normal first run
    // the file is app-owned and security-relevant: a swap or a tamper refuses everything
    if (!st.isFile() || (st.mode & 0o777) !== 0o600) { markCorrupt(); return; }
    if (st.size > READ_CAP) { markCorrupt(); return; }
    // the read is fd-based (O_NOFOLLOW|O_NONBLOCK): what was checked is what is read; the
    // mode file is security-relevant, so the owner check is part of the read
    let text: string;
    try {
      const fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.uid !== (process.getuid?.() ?? -1)) { closeSync(fd); markCorrupt(); return; } // a swap, a FIFO, a foreign owner
        if (st.size > READ_CAP) { closeSync(fd); markCorrupt(); return; }
        const buf = Buffer.alloc(st.size);
        let off = 0;
        while (off < st.size) {
          const n = readSync(fd, buf, off, st.size - off, off);
          if (n <= 0) break;
          off += n;
        }
        text = buf.subarray(0, off).toString("utf8");
      } finally {
        try { closeSync(fd); } catch { /* already closed */ }
      }
    } catch {
      markCorrupt();
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch { markCorrupt(); return; }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) { markCorrupt(); return; }
    const r = raw as Record<string, unknown>;
    if (r.v !== 1) { markCorrupt(); return; }
    if (typeof r.sessions !== "object" || r.sessions === null || Array.isArray(r.sessions)) { markCorrupt(); return; }
    for (const [name, value] of Object.entries(r.sessions)) {
      if (!isSessionName(name)) { markCorrupt(); return; }
      if (typeof value !== "object" || value === null || Array.isArray(value)) { markCorrupt(); return; }
      const e = value as Record<string, unknown>;
      const keys = Object.keys(e);
      if (e.backend !== "podman" || typeof e.dir !== "string" || !MOUNT_PATH_RE.test(e.dir) || resolve(e.dir) !== e.dir) { markCorrupt(); return; } // normalised, no /a/./b
      if (keys.length === 2 && e.gitSha === undefined && e.gitIno === undefined && e.hadGit === undefined && e.gitTamper === undefined && e.unit === undefined && e.gitUnverified === undefined && e.team === undefined && e.stopScanned === undefined) { entries.set(name, { backend: "podman", dir: e.dir }); continue; }
      const hasGitSha = typeof e.gitSha === "string" && /^[0-9a-f]{64}$/.test(e.gitSha);
      const hasGitIno = typeof e.gitIno === "string" && /^\/[^\n]*\|[0-9]+$/.test(e.gitIno); // <realpath>|<ino>
      const hasHadGit = typeof e.hadGit === "boolean";
      const hasTamper = typeof e.gitTamper === "boolean";
      const hasUnit = typeof e.unit === "string" && /^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$/.test(e.unit); // [T9-fix m4] the exact unit shape
      const hasUnverified = typeof e.gitUnverified === "boolean";
      const hasTeam = typeof e.team === "number" && Number.isSafeInteger(e.team) && e.team >= 2 && e.team <= 17; // [lc40] T3] integer 2..17 (lead + up to 16 workers)
      const hasStopScanned = typeof e.stopScanned === "boolean"; // [af2-host-r P1-2]
      const nOpt = [e.gitSha !== undefined, e.gitIno !== undefined, e.hadGit !== undefined, e.gitTamper !== undefined, e.unit !== undefined, e.gitUnverified !== undefined, e.team !== undefined, e.stopScanned !== undefined].filter(Boolean).length;
      if (keys.length !== 2 + nOpt || (e.gitSha !== undefined && !hasGitSha) || (e.gitIno !== undefined && !hasGitIno) || (e.hadGit !== undefined && !hasHadGit) || (e.gitTamper !== undefined && !hasTamper) || (e.unit !== undefined && !hasUnit) || (e.gitUnverified !== undefined && !hasUnverified) || (e.team !== undefined && !hasTeam) || (e.stopScanned !== undefined && !hasStopScanned)) { markCorrupt(); return; }
      entries.set(name, { backend: "podman", dir: e.dir, ...(hasGitSha ? { gitSha: e.gitSha as string } : {}), ...(hasGitIno ? { gitIno: e.gitIno as string } : {}), ...(hasHadGit ? { hadGit: e.hadGit as boolean } : {}), ...(hasTamper ? { gitTamper: e.gitTamper as boolean } : {}), ...(hasUnit ? { unit: e.unit as string } : {}), ...(hasUnverified ? { gitUnverified: e.gitUnverified as boolean } : {}), ...(hasTeam ? { team: e.team as number } : {}), ...(hasStopScanned ? { stopScanned: e.stopScanned as boolean } : {}) });
    }
  };

  const markCorrupt = (): void => {
    corrupt = true;
    entries.clear();
    if (!loggedCorrupt) {
      loggedCorrupt = true; // ONE line per incident; reload() after a fix does not repeat it
      o.log("container_modes_corrupt", {}); // fixed words: never the file's content
    }
  };

  const persist = (): "ok" | "failed" => {
    if (corrupt) return "failed"; // fail closed: the operator fixes the file, we never write over corruption we do not understand
    try {
      const dataDir = dirname(file);
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const out: Record<string, ModeEntry> = {};
      for (const [name, e] of entries) out[name] = e; // insertion order; equality goes through modeOf/get, never file bytes
      const json = JSON.stringify({ v: 1, sessions: out }) + "\n";
      const temp = join(dataDir, `.session-backends.${randomBytes(6).toString("hex")}.tmp`);
      let fd: number | undefined;
      try {
        fd = openSync(temp, "wx", 0o600);
        const data = Buffer.from(json, "utf8");
        let off = 0;
        while (off < data.length) {
          const n = writeSync(fd, data.subarray(off));
          if (n <= 0) throw new Error("short write");
          off += n;
        }
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        renameSync(temp, file);
        return "ok";
      } finally {
        if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
        try { unlinkSync(temp); } catch { /* never created or already renamed */ }
      }
    } catch {
      return "failed";
    }
  };

  load();

  return {
    state: () => (corrupt ? "corrupt" : "ok"),
    get: (name) => (corrupt ? undefined : entries.get(name)),
    set: (name, e) => {
      if (corrupt) return "failed";
      if (!isSessionName(name) || e.backend !== "podman" || typeof e.dir !== "string" || !MOUNT_PATH_RE.test(e.dir) || resolve(e.dir) !== e.dir) return "failed";
      const allowed = new Set(["backend", "dir", "gitSha", "gitIno", "hadGit", "gitTamper", "unit", "gitUnverified", "team", "stopScanned"]); // [T9b t2] the persisted verdict; [T9-fix m4] the unit of the last start; [lc40] T3] the team profile
      if (Object.keys(e).some((k) => !allowed.has(k))) return "failed"; // exactly the allowed keys
      if (e.gitSha !== undefined && (typeof e.gitSha !== "string" || !/^[0-9a-f]{64}$/.test(e.gitSha)) || e.gitIno !== undefined && (typeof e.gitIno !== "string" || !/^\/[^\n]*\|[0-9]+$/.test(e.gitIno)) || e.hadGit !== undefined && typeof e.hadGit !== "boolean" || e.gitTamper !== undefined && typeof e.gitTamper !== "boolean" || e.unit !== undefined && (typeof e.unit !== "string" || !/^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$/.test(e.unit)) || e.gitUnverified !== undefined && typeof e.gitUnverified !== "boolean" || e.team !== undefined && (typeof e.team !== "number" || !Number.isSafeInteger(e.team) || e.team < 2 || e.team > 17) || e.stopScanned !== undefined && typeof e.stopScanned !== "boolean") return "failed";
      const prev = entries.get(name);
      entries.set(name, { backend: "podman", dir: e.dir, ...(e.gitSha !== undefined ? { gitSha: e.gitSha } : {}), ...(e.gitIno !== undefined ? { gitIno: e.gitIno } : {}), ...(e.hadGit !== undefined ? { hadGit: e.hadGit } : {}), ...(e.gitTamper !== undefined ? { gitTamper: e.gitTamper } : {}), ...(e.unit !== undefined ? { unit: e.unit } : {}), ...(e.gitUnverified !== undefined ? { gitUnverified: e.gitUnverified } : {}), ...(e.team !== undefined ? { team: e.team } : {}), ...(e.stopScanned !== undefined ? { stopScanned: e.stopScanned } : {}) });
      const r = persist();
      if (r === "failed") {
        if (prev === undefined) entries.delete(name); // nothing changed in memory either
        else entries.set(name, prev); // m1: the memory value follows the disk, restore what was there
      }
      return r;
    },
    remove: (name) => {
      if (corrupt) return "failed";
      const prev = entries.get(name);
      if (prev === undefined) return "ok"; // a no-op is fine (a stale entry, a recycled name)
      entries.delete(name);
      const r = persist();
      if (r === "failed") entries.set(name, prev); // the memory value follows the disk, never the other way
      return r;
    },
    names: () => [...entries.keys()],
    reload: () => load(),
  };
}
