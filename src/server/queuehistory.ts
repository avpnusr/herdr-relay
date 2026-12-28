// Reading the queue history (lc98 design 1.6): the archive segments plus the live log, merged by assignment id.
// Segments never change, so each is parsed once per process, newest first, one per event-loop turn, and only what
// the answers need is kept, not its text. The merge of all segments is kept until the set of segments changes, so
// one change costs the live log, not the history [af1].
import { closeSync, existsSync, fstatSync, lstatSync, realpathSync } from "node:fs";
import { foldQueue, parseQueueLine, type Assign, type QueueEvent } from "../shared/queue.ts";
import { parseProgressBody, type ProgressBody } from "../shared/queueassign.ts";
import { ideasPath } from "./ideasfile.ts";
import { archiveDir, openOwn, readRange, segmentNames } from "./queuerotate.ts";

const FILE_MAX = 16 * 1024 * 1024;
const PROGRESS_KEPT = 500;

export interface ProgressRow { ts: number; body: ProgressBody }
/** Progress reports per `worker\0task`, oldest first, the newest 500 kept. */
export interface ProgressMap { get(key: string): readonly ProgressRow[] | undefined }
/** The segments' own merge: the same object while the segments are unchanged, and nobody changes its contents. */
export interface OldHistory { list: readonly Assign[]; pos: ReadonlyMap<string, number> }

/** `incomplete`: something could not be read or some lines were skipped. `skipped`: unreadable lines.
 *  `readFailed`: a file/folder could not be read (independent of skipped lines) [lc98-x8 r12-8].
 *  `assigns` is `old.list` with `changed` (new or different from it, by id) laid over it [af1]. */
export interface QueueHistory {
  assigns: Assign[]; incomplete: boolean; skipped: number; readFailed: boolean;
  old: OldHistory; changed: ReadonlyMap<string, Assign>; progress: ProgressMap;
}
export interface QueueHistoryReader {
  (session: string): Promise<QueueHistory>;
  /** [lc98-w4e] synchronous read of the cached segments + live log (for sync lookups and the tick). */
  readSync(session: string): QueueHistory;
  /** [af1] the queue file texts, oldest first: segments, then the live log. Read from disk every time. */
  textsSync(session: string): { texts: string[]; readFailed: boolean };
  /** [af1] forget what is cached for sessions that are not live or have no archive any more. */
  keep(live: (session: string) => boolean): void;
}

type Later = Extract<QueueEvent, { t: "amend" | "cancel" | "deliver" }>; // what may still target an archived assignment
interface ProgressLine { copy: string; key: string; row: ProgressRow }
interface Unit { assigns: Assign[]; later: Later[]; skipped: number; progress: ProgressLine[] }
interface Merged extends OldHistory {
  list: Assign[]; pos: Map<string, number>; rank: Map<string, number>; units: Unit[]; byEntry: Map<string, string>; delivered: Set<string>; skipped: number;
  orphans: (Later & { t: "deliver" })[]; // files for an assignment no segment holds (the live log may hold it)
  loose: Map<string, string>; // ids amends and cancels named that only an add id resolved, and to what
  progress: Map<string, ProgressRow[]>; seen: Set<string>;
}

/** The progress reports of a text; an unterminated last line counts too. */
function progressLines(text: string): ProgressLine[] {
  const out: ProgressLine[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const ev = parseQueueLine(line);
    if (ev === undefined || ev.t !== "progress") continue;
    const { t: _t, task, worker, ts, ...body } = ev;
    const pb = parseProgressBody(body, worker);
    if (pb === undefined) continue;
    out.push({ copy: JSON.stringify(ev), key: `${worker}\0${task}`, row: { ts, body: pb } });
  }
  return out;
}

/** [lc98-x7 R190/r12-10] Puts the lines into `map`, once each (rotation copies progress lines into the new live
 *  log), sorted by ts, the newest 500 per key. `base` is what came before: its lists are copied, never changed. */
function addProgress(map: Map<string, ProgressRow[]>, lines: readonly ProgressLine[], seen: Set<string>, base?: Merged): void {
  const touched = new Set<string>();
  for (const l of lines) {
    if (seen.has(l.copy) || base?.seen.has(l.copy)) continue;
    seen.add(l.copy);
    if (!touched.has(l.key)) { touched.add(l.key); map.set(l.key, [...(base?.progress.get(l.key) ?? [])]); }
    map.get(l.key)!.push(l.row);
  }
  for (const key of touched) {
    const list = map.get(key)!.sort((x, y) => x.ts - y.ts);
    if (list.length > PROGRESS_KEPT) map.set(key, list.slice(-PROGRESS_KEPT));
  }
}

export function buildProgressMap(texts: readonly string[]): Map<string, ProgressRow[]> {
  const map = new Map<string, ProgressRow[]>();
  addProgress(map, texts.flatMap((t) => (typeof t === "string" ? progressLines(t) : [])), new Set());
  return map;
}

const unitOf = (text: string): Unit => {
  const { assigns, skipped } = foldQueue(text, null);
  const later = text.split("\n").slice(0, -1).map(parseQueueLine)
    .filter((e): e is Later => e?.t === "amend" || e?.t === "cancel" || e?.t === "deliver");
  return { assigns, later, skipped, progress: progressLines(text) };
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

/** The newest unit that holds an assignment wins; later amends, files and cancels of older ones are applied to a
 *  copy, so what a unit holds stays as parsed. */
function merge(units: Unit[]): Merged {
  const found = new Map<string, { a: Assign; unit: number; own: boolean }>();
  units.forEach((u, unit) => { for (const a of u.assigns) found.set(a.id, { a, unit, own: false }); });
  const byEntry = new Map<string, string>();
  for (const { a } of found.values()) if (a.entryId !== undefined) byEntry.set(a.entryId, a.id);
  const delivered = new Set<string>(); // a repeated line (rotation race) counts once
  const orphans: Merged["orphans"] = [];
  const loose = new Map<string, string>();
  units.forEach((u, unit) => {
    for (const e of u.later) {
      const hit = e.t === "deliver" ? found.get(e.a) : found.get(e.id) ?? found.get(byEntry.get(e.id) ?? "");
      if (hit === undefined) { if (e.t === "deliver") orphans.push(e); continue; }
      if (e.t !== "deliver" && hit.a.id !== e.id) loose.set(e.id, hit.a.id);
      if (e.t === "deliver") { // noted even when skipped below: its repeat can sit in a later file
        if (delivered.has(e.id)) continue;
        delivered.add(e.id);
      }
      if (hit.unit >= unit) continue; // the fold of that unit saw it already
      if (!hit.own) { hit.a = structuredClone(hit.a); hit.own = true; }
      apply(hit.a, e);
    }
  });
  const rank = new Map([...found.keys()].map((id, i) => [id, i])); // first appearance: the order within one ts
  const list = [...found.values()].map((x) => x.a).sort((a, b) => a.ts - b.ts);
  const progress = new Map<string, ProgressRow[]>();
  const seen = new Set<string>();
  addProgress(progress, units.flatMap((u) => u.progress), seen);
  return {
    list, pos: new Map(list.map((a, i) => [a.id, i])), rank, units, byEntry, delivered, orphans, loose, progress, seen,
    skipped: units.reduce((n, u) => n + u.skipped, 0), // rotation does not carry them: only segments still know
  };
}
const NONE = merge([]);

/** `old.list` with the changed ones in their places. New ones, and ones whose ts is another now (the same id in
 *  two files), go in by ts, then first appearance. */
function assemble(old: Merged, changed: ReadonlyMap<string, Assign>): Assign[] {
  const out = old.list.slice();
  const moved: Assign[] = [];
  const gone = new Set<number>();
  for (const a of changed.values()) {
    const i = old.pos.get(a.id);
    if (i !== undefined && old.list[i]!.ts === a.ts) { out[i] = a; continue; }
    moved.push(a);
    if (i !== undefined) gone.add(i);
  }
  if (moved.length === 0) return out;
  const rank = (a: Assign): number => old.rank.get(a.id) ?? Number.MAX_SAFE_INTEGER; // new ones: after, in live order
  const before = (a: Assign, b: Assign): number => a.ts - b.ts || rank(a) - rank(b);
  moved.sort(before);
  let from = out.length;
  for (const i of gone) from = Math.min(from, i);
  while (from > 0 && out[from - 1]!.ts >= moved[0]!.ts) from--;
  const tail = out.splice(from).filter((_, i) => !gone.has(from + i));
  let t = 0;
  for (const a of moved) {
    while (t < tail.length && before(tail[t]!, a) <= 0) out.push(tail[t++]!);
    out.push(a);
  }
  while (t < tail.length) out.push(tail[t++]!);
  return out;
}

/** Would an id in the live log make merge() read a segment's line another way? Only colliding ids do that. */
const clashes = (old: Merged, live: ReadonlyMap<string, Assign>, byEntry: ReadonlyMap<string, string>): boolean =>
  [...byEntry].some(([entry, id]) => (old.byEntry.get(entry) ?? id) !== id)
  || [...old.loose].some(([name, id]) => live.has(name) && !live.has(id))
  || old.orphans.some((e) => live.has(e.a) && old.delivered.has(e.id));

/** The live log over the merged segments: the same rules as merge(), with the live log as the newest unit. */
function lay(old: Merged, live: Unit | undefined, incomplete: boolean, readFailed: boolean): QueueHistory {
  const changed = new Map<string, Assign>();
  let progress: ProgressMap = old.progress;
  const skipped = old.skipped + (live?.skipped ?? 0);
  if (live !== undefined) {
    const own = new Set<string>();
    const byEntry = new Map<string, string>();
    for (const a of live.assigns) {
      changed.set(a.id, a);
      own.add(a.id);
      if (a.entryId !== undefined) byEntry.set(a.entryId, a.id);
    }
    if (clashes(old, changed, byEntry)) { // then merge it all again, as if the live log were one more segment
      const all = merge([...old.units, live]);
      return { assigns: all.list.slice(), incomplete: incomplete || all.skipped > 0, skipped: all.skipped, readFailed, old: all, changed: new Map(), progress: all.progress };
    }
    const has = (id: string): boolean => changed.has(id) || old.pos.has(id);
    const delivered = new Set(old.orphans.filter((e) => changed.has(e.a)).map((e) => e.id));
    for (const e of live.later) {
      const id = e.t === "deliver" ? e.a : has(e.id) ? e.id : byEntry.get(e.id) ?? old.byEntry.get(e.id);
      if (id === undefined || !has(id)) continue;
      if (e.t === "deliver") {
        if (old.delivered.has(e.id) || delivered.has(e.id)) continue;
        delivered.add(e.id);
      }
      if (own.has(id)) continue;
      let a = changed.get(id);
      if (a === undefined) changed.set(id, a = structuredClone(old.list[old.pos.get(id)!]!));
      apply(a, e);
    }
    if (live.progress.length > 0) {
      const touched = new Map<string, ProgressRow[]>();
      addProgress(touched, live.progress, new Set(), old);
      progress = { get: (key) => touched.get(key) ?? old.progress.get(key) };
    }
  }
  return { assigns: assemble(old, changed), incomplete: incomplete || skipped > 0, skipped, readFailed, old, changed, progress };
}

/** The order a history lists its assignments in: by ts, then first appearance in the segments. */
const orderOf = (old: Merged) => (x: Assign, y: Assign): number =>
  x.ts - y.ts || (old.rank.get(x.id) ?? Number.MAX_SAFE_INTEGER) - (old.rank.get(y.id) ?? Number.MAX_SAFE_INTEGER);

/** [af2] The assignments of a history that pass `keep`, in its order: those of the segments are picked once per
 *  OldHistory, so asking again costs what is picked and what changed, not all of history. */
export function createPick(keep: (a: Assign) => boolean) {
  const picked = new WeakMap<OldHistory, Assign[]>();
  return {
    of(h: QueueHistory): Assign[] {
      let old = picked.get(h.old);
      if (old === undefined) picked.set(h.old, old = h.old.list.filter(keep));
      if (h.changed.size === 0) return old;
      return [...old.filter((a) => !h.changed.has(a.id)), ...[...h.changed.values()].filter(keep)].sort(orderOf(h.old as Merged));
    },
    /** Lets go of picked ones that can never pass again. */
    forget(h: QueueHistory, gone: (a: Assign) => boolean): void {
      const old = picked.get(h.old);
      if (old !== undefined) picked.set(h.old, old.filter((a) => !gone(a)));
    },
  };
}

// [af2] Who belongs together, without walking all of history on every change.
interface Links {
  root: Map<string, string>; members: Map<string, Assign[]>; // chainsOf()'s grouping
  keys: Map<string, Set<string>>; // task, id or root of a task chain -> roots
  reviews: Map<string, Assign[]>; // parent -> the reviews naming it
  numbered: Set<string>; // `<task>\0<n>` of a review called <task>-rev<n>
  approval: Set<string>; missing: Set<string>; // roots with an approval task; parents no assignment holds
}

function linksOf(list: Iterable<Assign>, byId: (id: string) => Assign | undefined): Links {
  const l: Links = { root: new Map(), members: new Map(), keys: new Map(), reviews: new Map(), numbered: new Set(), approval: new Set(), missing: new Set() };
  const push = <T>(m: Map<string, T[]>, key: string, v: T): void => { const at = m.get(key); if (at === undefined) m.set(key, [v]); else at.push(v); };
  for (const a of list) {
    const seen = new Set<string>();
    let cur = a, root: string;
    for (;;) {
      if (seen.has(cur.id)) { root = [...seen].sort()[0]!; break; }
      seen.add(cur.id);
      if (cur.revises === undefined) { root = cur.id; break; }
      const parent = byId(cur.revises);
      if (parent === undefined) { root = cur.revises; l.missing.add(root); break; }
      cur = parent;
    }
    l.root.set(a.id, root);
    push(l.members, root, a);
    if (a.kind === "review") {
      if (a.parent !== undefined) push(l.reviews, a.parent, a);
      const m = /^(.*)-rev([0-9]+)$/.exec(a.task);
      if (m !== null) l.numbered.add(`${m[1]}\0${Number(m[2])}`);
    } else {
      for (const key of [a.task, a.id, root]) { const at = l.keys.get(key); if (at === undefined) l.keys.set(key, new Set([root])); else at.add(root); }
      if (a.approval === true) l.approval.add(root);
    }
  }
  return l;
}

/** The grouping of a history: that of the segments (built once per OldHistory) with `changed` laid over it. */
export interface ChainLinks {
  rootOf(id: string): string | undefined;
  /** In the history's order. */
  members(root: string): Assign[];
  taskRoots(key: string): string[];
  reviewsOf(parent: string): Assign[];
  hasNumbered(task: string, n: number): boolean;
  /** Approval roots the segments hold, and those a change touched. */
  approvalOld: ReadonlySet<string>; approvalNew: ReadonlySet<string>;
  /** Sorts assignments as the history lists them. */
  order(a: Assign, b: Assign): number;
}

const linked = new WeakMap<OldHistory, Links>();

export function chainLinks(h: QueueHistory): ChainLinks {
  let old = h.old as Merged;
  let changed = h.changed;
  const inOld = (id: string): Assign | undefined => { const i = old.pos.get(id); return i === undefined ? undefined : old.list[i]; };
  let base = linked.get(old);
  if (base === undefined) linked.set(old, base = linksOf(old.list, inOld));
  let over = linksOf(changed.values(), (id) => changed.get(id) ?? inOld(id));
  // old roots move when a change gives an assignment another parent (only colliding ids can), or adds the missing
  // parent of an old one which revises something itself: then group all
  const roots = base;
  if ([...changed.values()].some((a) => inOld(a.id) === undefined ? roots.missing.has(a.id) && a.revises !== undefined : inOld(a.id)!.revises !== a.revises)) {
    old = NONE; changed = new Map(h.assigns.map((a) => [a.id, a]));
    base = linksOf([], () => undefined);
    over = linksOf(h.assigns, (id) => changed.get(id));
  }
  const b = base;
  const order = orderOf(old);
  const taskRoots = (key: string): string[] => [...new Set([...(b.keys.get(key) ?? []), ...(over.keys.get(key) ?? [])])];
  // a change touches its own chain, and as a review the chains its parent names
  const approvalNew = new Set<string>();
  for (const a of changed.values()) {
    const named = [over.root.get(a.id)!, ...(a.kind === "review" && a.parent !== undefined ? taskRoots(a.parent) : [])];
    for (const root of named) if (b.approval.has(root) || over.approval.has(root)) approvalNew.add(root);
  }
  return {
    rootOf: (id) => over.root.get(id) ?? b.root.get(id),
    members: (root) => {
      const was = b.members.get(root) ?? [];
      const now = over.members.get(root);
      if (now === undefined) return was;
      return [...was.filter((a) => !changed.has(a.id)), ...now].sort(order);
    },
    taskRoots,
    reviewsOf: (parent) => [...(b.reviews.get(parent) ?? []).filter((a) => !changed.has(a.id)), ...(over.reviews.get(parent) ?? [])],
    hasNumbered: (task, n) => b.numbered.has(`${task}\0${n}`) || over.numbered.has(`${task}\0${n}`),
    approvalOld: b.approval, approvalNew, order,
  };
}

/** A history that is only these assignments: nothing read (`failed`) or nothing archived. */
export function bareHistory(assigns: Assign[], failed: boolean): QueueHistory {
  return { assigns, incomplete: failed, skipped: 0, readFailed: failed, old: NONE, changed: new Map(assigns.map((a) => [a.id, a])), progress: NONE.progress };
}

/** The queue file's own fold over the history: it wins per id, in the history's place; ids the history does not
 *  have (appended after it was read) go to the end. */
export function withLive(h: QueueHistory, live: readonly Assign[]): QueueHistory {
  if (live.length === 0) return h;
  const left = new Map(live.map((a) => [a.id, a]));
  const changed = new Map(h.changed);
  const assigns = h.assigns.slice();
  const put = (i: number): void => {
    const a = left.get(assigns[i]!.id)!;
    left.delete(a.id);
    changed.set(a.id, a);
    assigns[i] = a;
  };
  for (const id of [...left.keys()]) { // most sit where the segments have them
    const i = h.old.pos.get(id);
    if (i !== undefined && assigns[i]?.id === id) put(i);
  }
  // the others the history has were changed or added by the live log: they are near the end
  let wanted = [...left.keys()].filter((id) => h.changed.has(id) || h.old.pos.has(id)).length;
  for (let i = assigns.length - 1; i >= 0 && wanted > 0; i--) if (left.has(assigns[i]!.id)) { put(i); wanted--; }
  for (const a of left.values()) { assigns.push(a); changed.set(a.id, a); }
  return { ...h, assigns, changed };
}

export function createQueueHistory(o: { dir: string; uid?: number; turn?: () => Promise<void> }): QueueHistoryReader {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const turn = o.turn ?? (() => new Promise<void>((r) => { setImmediate(r); }));
  const cache = new Map<string, { segments: Map<string, { ino: number; size: number; unit: Unit }>; merged: Merged }>();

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
  const ownSegment = (file: string) => {
    const st = lstatSync(file);
    if (!st.isFile() || st.uid !== uid) throw new Error("not an own regular file");
    return st;
  };

  /** The live log's text and the segment names (oldest first); undefined for a name that is not a session's. */
  const files = (session: string) => {
    const path = ideasPath(o.dir, session);
    if (path === undefined) return undefined;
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
    return { live, folder, names, incomplete, readFailed };
  };

  /** Yields before each segment it has to parse. */
  function* load(session: string): Generator<void, QueueHistory, void> {
    const f = files(session);
    if (f === undefined) return bareHistory([], true);
    let { incomplete, readFailed } = f;
    let kept = cache.get(session);
    if (kept === undefined) cache.set(session, kept = { segments: new Map(), merged: NONE });
    const units: Unit[] = [];
    for (const name of [...f.names].reverse()) {
      const file = `${f.folder}/${name}`;
      try {
        const st = ownSegment(file);
        let hit = kept.segments.get(name);
        if (hit === undefined || hit.ino !== st.ino || hit.size !== st.size) {
          yield;
          hit = { ino: st.ino, size: st.size, unit: unitOf(read(file).text) };
          kept.segments.set(name, hit);
        }
        units.unshift(hit.unit);
      } catch {
        incomplete = true; readFailed = true; // not cached: it may be readable next time
      }
    }
    const names = new Set(f.names);
    for (const name of kept.segments.keys()) if (!names.has(name)) kept.segments.delete(name);
    const before = kept.merged.units;
    if (before.length !== units.length || units.some((u, i) => u !== before[i])) kept.merged = units.length === 0 ? NONE : merge(units);
    return lay(kept.merged, f.live === undefined ? undefined : unitOf(f.live), incomplete, readFailed);
  }

  const scan = async (session: string): Promise<QueueHistory> => {
    const steps = load(session);
    let step = steps.next();
    while (step.done !== true) { await turn(); step = steps.next(); }
    return step.value;
  };

  const reader = scan as QueueHistoryReader;
  reader.readSync = (session) => {
    const steps = load(session);
    let step = steps.next();
    while (step.done !== true) step = steps.next();
    return step.value;
  };
  reader.textsSync = (session) => {
    const f = files(session);
    if (f === undefined) return { texts: [], readFailed: true };
    let { readFailed } = f;
    const texts: string[] = [];
    for (const name of f.names) {
      const file = `${f.folder}/${name}`;
      try { ownSegment(file); texts.push(read(file).text); } catch { readFailed = true; }
    }
    if (f.live !== undefined) texts.push(f.live);
    return { texts, readFailed };
  };
  reader.keep = (live) => {
    for (const session of cache.keys()) if (!live(session) || !existsSync(archiveDir(o.dir, session))) cache.delete(session);
  };
  return reader;
}
