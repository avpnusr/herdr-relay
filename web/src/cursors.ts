// The page's two per-device cursors (activity feed spec rev 2), kept in IndexedDB so the service worker can read one of them. THE CONTRACT with web/public/sw.js (which shares no code
// with this module): database "hw-activity" version 1, object store "cursors" (out-of-line keys, created in onupgradeneeded by whoever opens first), keys "badgeSeq" and "feedSeq" hold
// plain numbers. `badgeSeq` = the newest seq the app had seen when it was last open (the worker counts pushes above it); `feedSeq` = the newest seq the owner has seen IN the feed. Invariant:
// badgeSeq >= feedSeq. Everything here is pure except the stores; nothing is persisted at import.

export const CURSOR_DB = "hw-activity";
export const CURSOR_STORE = "cursors";
export type CursorKey = "badgeSeq" | "feedSeq";
export interface CursorStore { get(k: CursorKey): Promise<number | undefined>; set(k: CursorKey, n: number): Promise<void>; clear(): Promise<void> }
export interface Cursors { badgeSeq?: number; feedSeq?: number }

const isCursor = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** The page still works without IndexedDB (the worker then has no cursor and leaves the badge alone). */
function memoryStore(): CursorStore {
  const m = new Map<CursorKey, number>();
  return {
    get: async (k) => m.get(k),
    set: async (k, n) => { if (isCursor(n)) m.set(k, n); },
    clear: async () => { m.clear(); },
  };
}

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(CURSOR_DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(CURSOR_STORE)) r.result.createObjectStore(CURSOR_STORE); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("indexedDB open failed"));
    (r as { onblocked: (() => void) | null }).onblocked = () => reject(new Error("indexedDB open blocked"));
  });
}

async function run<T>(idb: IDBFactory, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb(idb);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(CURSOR_STORE, mode);
      const rq = op(tx.objectStore(CURSOR_STORE));
      tx.oncomplete = () => resolve(rq.result);
      tx.onerror = () => reject(tx.error ?? new Error("indexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("indexedDB transaction aborted"));
    });
  } finally { db.close(); }
}

export const IDB_TIMEOUT_MS = 2000;

/**
 * The IndexedDB store (a new connection per call, closed again); `undefined` idb -> memory. A value that is not a non-negative integer reads as missing. IndexedDB can exist and still
 * fail (Safari private mode, quota, a blocked or hanging open): every call is raced against a timeout, and on the FIRST error or timeout the store switches for the page's lifetime to
 * an empty in-memory store (missing cursors mean nothing is new) and never touches IndexedDB again. The page never waits longer than the timeout and never throws.
 */
export function idbCursorStore(idb: IDBFactory | undefined, timeoutMs: number = IDB_TIMEOUT_MS): CursorStore {
  if (idb === undefined) return memoryStore();
  const mem = memoryStore();
  let broken = false;
  const guarded = async <T>(op: () => Promise<T>, fallback: () => Promise<T>): Promise<T> => {
    if (broken) return fallback();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([op(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("indexedDB timeout")), timeoutMs); })]);
    } catch {
      broken = true;
      return fallback();
    } finally { clearTimeout(timer); }
  };
  return {
    get: (k) => guarded(async () => { const v = await run<unknown>(idb, "readonly", (s) => s.get(k)); return isCursor(v) ? v : undefined; }, () => mem.get(k)),
    set: (k, n) => guarded(async () => { if (isCursor(n)) await run(idb, "readwrite", (s) => s.put(n, k)); }, () => mem.set(k, n)),
    clear: () => guarded(async () => { await run(idb, "readwrite", (s) => s.clear()); }, () => mem.clear()),
  };
}

/**
 * What a `activity.head` does to the cursors. A cursor above `newest` means the log restarted: it is replaced by 0 first. A missing cursor (new device, cleared storage) starts at the
 * other cursor's value, or at `newest` when both are missing: nothing is "new". When the app is visible `badgeSeq` = max(badgeSeq, feedSeq, newest), so a push that arrived while the
 * owner looks at the app ends at 0 whichever came first, head or push, and the invariant holds. Hidden: only the initialisation.
 */
export function cursorsOnHead(c: Cursors, newest: number, visible: boolean): Cursors {
  if (!isCursor(newest)) return c; // a nonsense head changes nothing
  let badge = isCursor(c.badgeSeq) ? (c.badgeSeq > newest ? 0 : c.badgeSeq) : undefined;
  let feed = isCursor(c.feedSeq) ? (c.feedSeq > newest ? 0 : c.feedSeq) : undefined;
  if (badge === undefined && feed === undefined) badge = feed = newest;
  else { badge ??= feed; feed ??= badge; }
  badge = Math.max(badge!, feed!); // the invariant
  if (visible) badge = Math.max(badge, newest);
  return { badgeSeq: badge, feedSeq: feed };
}

/** Opening the feed: `seenUpTo` = the feed cursor BEFORE the write (a restart counts as 0, a missing cursor as `newest`: nothing is new); the write moves both cursors to `newest`. */
export function cursorsOnViewMount(c: Cursors, newest: number): { next: Cursors; seenUpTo: number } {
  if (!isCursor(newest)) return { next: c, seenUpTo: 0 };
  const seenUpTo = !isCursor(c.feedSeq) ? newest : c.feedSeq > newest ? 0 : c.feedSeq;
  return { next: { feedSeq: newest, badgeSeq: newest }, seenUpTo }; // newest is >= every valid cursor, or the log restarted: either way both move to it
}
