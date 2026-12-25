// Reading the queue history (lc98 design 1.6): the archive segments plus the live log, merged by assignment id.
// Segments never change, so each is parsed once per process, newest first, one per event-loop turn.
import { closeSync, fstatSync, lstatSync, realpathSync } from "node:fs";
import { foldQueue, parseQueueLine, type Assign, type QueueEvent } from "../shared/queue.ts";
import { ideasPath } from "./ideasfile.ts";
import { archiveDir, openOwn, readRange, segmentNames } from "./queuerotate.ts";

const FILE_MAX = 16 * 1024 * 1024;

/** `incomplete`: something could not be read or some lines were skipped. `skipped`: unreadable lines.
 *  `readFailed`: a file/folder could not be read (independent of skipped lines) [lc98-x8 r12-8]. */
export interface QueueHistory { assigns: Assign[]; incomplete: boolean; skipped: number; readFailed: boolean; texts: string[] }
export interface QueueHistoryReader {
  (session: string): Promise<QueueHistory>;
  /** [lc98-w4e] synchronous read of the cached segments + live log (for sync lookups and the tick). */
  readSync(session: string): QueueHistory;
}

type Later = Extract<QueueEvent, { t: "amend" | "cancel" | "deliver" }>; // what may still target an archived assignment
interface Unit { assigns: Assign[]; later: Later[]; skipped: number }

const unitOf = (text: string): Unit => {
  const { assigns, skipped } = foldQueue(text, null);
  const later = text.split("\n").slice(0, -1).map(parseQueueLine)
    .filter((e): e is Later => e?.t === "amend" || e?.t === "cancel" || e?.t === "deliver");
  return { assigns, later, skipped };
};

/** The same effect the fold has when the assignment is in the same file. */
function apply(a: Assign, e: Later): void {
  if (e.t === "amend") {
    if (e.title !== undefined) a.title = e.title;
    if (e.summary !== undefined) a.summary = e.summary;
    if (e.mission === "") delete a.mission;
    else if (e.mission !== undefined) a.mission = e.mission;
    if (e.pri === null) delete a.pri;
    else if (e.pri !== undefined) a.pri = e.pri;
  } else if (e.t === "cancel") {
    if (a.doneAt !== undefined) return; // finished work stays finished
    a.cancelTs ??= e.ts;
    if (e.final) a.cancelFinal = true;
  } else {
    (a.deliveries ??= []).push({ ts: e.ts, by: e.by, ...(e.late !== undefined ? { late: true as const } : {}), files: e.files.map((f) => ({ ...f })) });
    const files = [...(a.files ?? [])];
    for (const f of e.files) {
      const i = files.findIndex((x) => x.name === f.name);
      if (i >= 0) files[i] = { ...f };
      else files.push({ ...f });
    }
    a.files = files;
  }
}

export function createQueueHistory(o: { dir: string; uid?: number; turn?: () => Promise<void> }): QueueHistoryReader {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const turn = o.turn ?? (() => new Promise<void>((r) => { setImmediate(r); }));
  const parsed = new Map<string, { ino: number; size: number; unit: Unit; text: string }>();

  const read = (path: string): { ino: number; text: string } => {
    const fd = openOwn(path, uid);
    try {
      const st = fstatSync(fd);
      if (st.size > FILE_MAX) throw new Error("too large");
      return { ino: st.ino, text: readRange(fd, 0, st.size).toString("utf8") };
    } finally {
      closeSync(fd);
    }
  };
  const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === "ENOENT";
  const EMPTY: QueueHistory = { assigns: [], incomplete: true, skipped: 0, readFailed: true, texts: [] };

  const finish = (units: Unit[], texts: string[], incomplete: boolean, readFailed: boolean): QueueHistory => {
    // the newest unit that holds an assignment wins; later amends, files and cancels of older ones are applied
    const found = new Map<string, { a: Assign; unit: number }>();
    units.forEach((u, unit) => { for (const a of u.assigns) found.set(a.id, { a: structuredClone(a), unit }); });
    const byEntry = new Map<string, string>();
    for (const { a } of found.values()) if (a.entryId !== undefined) byEntry.set(a.entryId, a.id);
    const delivered = new Set<string>(); // a repeated line (rotation race) counts once
    units.forEach((u, unit) => {
      for (const e of u.later) {
        const hit = e.t === "deliver" ? found.get(e.a) : found.get(e.id) ?? found.get(byEntry.get(e.id) ?? "");
        if (hit === undefined) continue;
        if (e.t === "deliver") { // noted even when skipped below: its repeat can sit in a later file
          if (delivered.has(e.id)) continue;
          delivered.add(e.id);
        }
        if (hit.unit >= unit) continue; // the fold of that unit saw it already
        apply(hit.a, e);
      }
    });
    const skipped = units.reduce((n, u) => n + u.skipped, 0); // rotation does not carry them: only segments still know
    return {
      assigns: [...found.values()].map((x) => x.a).sort((a, b) => a.ts - b.ts),
      incomplete: incomplete || skipped > 0, skipped, readFailed, texts,
    };
  };

  const scan = async (session: string): Promise<QueueHistory> => {
    const path = ideasPath(o.dir, session);
    if (path === undefined) return EMPTY;
    let incomplete = false;
    let readFailed = false;
    // the live log FIRST: a rotation after this only puts what we already hold into a new segment
    // (after a crash mid-rotation a segment can BE the live file: harmless, the newest unit wins)
    let live: string | undefined;
    try { live = read(path).text; } catch (e) { const bad = !missing(e); incomplete ||= bad; readFailed ||= bad; }

    const folder = archiveDir(o.dir, session);
    let names: string[] = [];
    try {
      const st = lstatSync(folder);
      if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o077) !== 0 || realpathSync(folder) !== folder) { incomplete = true; readFailed = true; }
      else names = segmentNames(folder);
    } catch (e) { const bad = !missing(e); incomplete ||= bad; readFailed ||= bad; }

    const units: Unit[] = [];
    const texts: string[] = [];
    for (const name of names.reverse()) {
      const file = `${folder}/${name}`;
      try {
        const st = lstatSync(file);
        if (!st.isFile() || st.uid !== uid) throw new Error("not an own regular file");
        let hit = parsed.get(file);
        if (hit === undefined || hit.ino !== st.ino || hit.size !== st.size) {
          await turn();
          const t = read(file).text;
          hit = { ino: st.ino, size: st.size, unit: unitOf(t), text: t };
          parsed.set(file, hit);
        }
        units.unshift(hit.unit);
        texts.unshift(hit.text);
      } catch {
        incomplete = true; readFailed = true; // not cached: it may be readable next time
      }
    }
    if (live !== undefined) { units.push(unitOf(live)); texts.push(live); }
    return finish(units, texts, incomplete, readFailed);
  };

  const readSync = (session: string): QueueHistory => {
    const path = ideasPath(o.dir, session);
    if (path === undefined) return EMPTY;
    let incomplete = false;
    let readFailed = false;
    let live: string | undefined;
    try { live = read(path).text; } catch (e) { const bad = !missing(e); incomplete ||= bad; readFailed ||= bad; }
    const folder = archiveDir(o.dir, session);
    let names: string[] = [];
    try {
      const st = lstatSync(folder);
      if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o077) !== 0 || realpathSync(folder) !== folder) { incomplete = true; readFailed = true; }
      else names = segmentNames(folder);
    } catch (e) { const bad = !missing(e); incomplete ||= bad; readFailed ||= bad; }
    const units: Unit[] = [];
    const texts: string[] = [];
    for (const name of names.reverse()) {
      const file = `${folder}/${name}`;
      try {
        const st = lstatSync(file);
        if (!st.isFile() || st.uid !== uid) throw new Error("not an own regular file");
        let hit = parsed.get(file);
        if (hit === undefined || hit.ino !== st.ino || hit.size !== st.size) {
          const t = read(file).text;
          hit = { ino: st.ino, size: st.size, unit: unitOf(t), text: t };
          parsed.set(file, hit);
        }
        units.unshift(hit.unit);
        texts.unshift(hit.text);
      } catch {
        incomplete = true;
        readFailed = true;
      }
    }
    if (live !== undefined) { units.push(unitOf(live)); texts.push(live); }
    return finish(units, texts, incomplete, readFailed);
  };

  const reader = scan as QueueHistoryReader;
  reader.readSync = readSync;
  return reader;
}
