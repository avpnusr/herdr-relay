// [lc102] What a deleted session leaves behind outside herdr: the team state.json in its project folder (it blocks
// a new team there) and its live queue log (a new session of the same name would be given the old briefs).
// Both are moved aside, never deleted; anything doubtful is left untouched.
import { closeSync, constants as fsConst, fstatSync, linkSync, lstatSync, openSync, readlinkSync, realpathSync, renameSync, unlinkSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { foldQueue, isClosed, parseQueueLine } from "../shared/queue.ts";
import { isSessionName } from "./ids.ts";
import { ensureIdeasDir, ideasPath } from "./ideasfile.ts";
import type { MemberStore } from "./memberstore.ts";
import { appendQueue } from "./queuefile.ts";
import { archiveDir, openOwn, readRange, segmentNames } from "./queuerotate.ts";
import { createSessionModes, modesPath } from "./sessionmodes.ts";

const STATE_MAX = 64 * 1024;
const LOG_MAX = 16 * 1024 * 1024;

export interface SessionLeftovers {
  /** The project folder of a host session: the team record, else the latest add of its queue log. */
  folderOf(session: string): string | undefined;
  /** Renames <dir>/.herdr-team/state.json to state.json.old if the session it names is gone. */
  setAside(dir: string, isGone: (session: string) => boolean): void;
  /** Cancels what is open in the live queue log, then moves it to the next archive segment (history only).
   *  false = a log stayed where it is. */
  retireQueue(session: string): boolean;
  /** For a server without the container runtime: the mode file names this session (or cannot be read). */
  recordedContainer(session: string): boolean;
}

const statOf = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

/** The text of an own regular file, never through a symlink; throws otherwise. */
const readOwn = (path: string, uid: number, max: number): string => {
  const fd = openOwn(path, uid);
  try {
    const { size } = fstatSync(fd);
    if (size > max) throw new Error("too large");
    return readRange(fd, 0, size).toString("utf8");
  } finally {
    closeSync(fd);
  }
};

export function createSessionLeftovers(o: { queueDir: string; store: Pick<MemberStore, "read">; home?: string; uid?: number; now?: () => number }): SessionLeftovers {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now;
  return {
    folderOf(session) {
      try {
        const rec = o.store.read(session);
        if (rec.ok) return rec.record.dir;
        const live = ideasPath(o.queueDir, session);
        if (live === undefined) return undefined;
        let dir: string | undefined;
        for (const line of readOwn(live, uid, LOG_MAX).split("\n")) {
          const e = parseQueueLine(line);
          if (e?.t === "add") dir = e.dir;
        }
        return dir;
      } catch {
        return undefined;
      }
    },

    setAside(dir, isGone) {
      let fd: number | undefined;
      try {
        if (!isAbsolute(dir) || realpathSync(dir) !== dir) return;
        const coord = `${dir}/.herdr-team`;
        // the folder is pinned by an fd and used through it: a swap for a symlink changes nothing below
        fd = openSync(coord, fsConst.O_RDONLY | fsConst.O_DIRECTORY | fsConst.O_NOFOLLOW);
        const cs = fstatSync(fd);
        const pinned = `/proc/self/fd/${fd}`;
        if (!cs.isDirectory() || cs.uid !== uid || readlinkSync(pinned) !== coord) return;
        const file = `${pinned}/state.json`;
        const session = (JSON.parse(readOwn(file, uid, STATE_MAX)) as { session?: unknown } | null)?.session;
        if (typeof session !== "string" || !isSessionName(session) || !isGone(session)) return;
        const old = statOf(`${file}.old`);
        if (old !== undefined && !(old.isFile() && old.uid === uid)) return;
        renameSync(file, `${file}.old`);
      } catch {
        // missing or doubtful: the team pre-flight and the script keep refusing as before
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },

    retireQueue(session) {
      const live = ideasPath(o.queueDir, session);
      if (live === undefined) return true;
      try {
        const st = statOf(live);
        if (st === undefined) return true;
        if (!st.isFile() || st.uid !== uid) return false;
        // cancel what is open FIRST: the history must not show it as live work of the next session, and nothing
        // is delivered even when the move below fails
        const q = foldQueue(readOwn(live, uid, LOG_MAX), null);
        const open = (x: { doneAt?: number; cancelFinal?: true; dropped?: boolean }): boolean => !isClosed(x) && x.dropped !== true;
        const ids = new Set(q.entries.filter(open).map((e) => e.id));
        for (const a of q.assigns.filter(open)) if (a.entryId === undefined || !ids.has(a.entryId)) ids.add(a.id);
        for (const id of ids) if (appendQueue(o.queueDir, session, { t: "cancel", id, ts: now(), final: true }) !== "ok") return false;
        const archive = archiveDir(o.queueDir, session);
        if ([o.queueDir, `${o.queueDir}/archive`, archive].some((d) => ensureIdeasDir(d, uid) !== "ok")) return false;
        const names = segmentNames(archive);
        // already linked (a crash between link and unlink): only the live name has to go
        if (!names.some((n) => lstatSync(`${archive}/${n}`).ino === st.ino)) {
          const next = names.length === 0 ? 1 : parseInt(names.at(-1)!, 10) + 1;
          linkSync(live, `${archive}/${String(next).padStart(6, "0")}.jsonl`); // never over an existing segment
        }
        unlinkSync(live);
        return true;
      } catch {
        return false;
      }
    },

    recordedContainer(session) {
      try {
        if (statOf(modesPath(home)) === undefined) return false;
        const modes = createSessionModes({ home, log: () => {} });
        return modes.state() === "corrupt" || modes.get(session) !== undefined;
      } catch {
        return true;
      }
    },
  };
}
