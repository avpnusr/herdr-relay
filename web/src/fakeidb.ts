// Test helper (not a .test.ts): a hand-written IndexedDB subset, just enough for web/src/cursors.ts and the worker's badge read (no dependency). open() with onupgradeneeded /
// onsuccess / onerror, createObjectStore, objectStoreNames.contains, transaction().objectStore() with get / put / delete / clear (requests answer asynchronously through
// onsuccess), tx.oncomplete, db.close(). Several `fakeIdb()` calls are independent databases; the SAME object is shared by the page module and the worker's vm context in the
// contract test. mode: "ok" (default), "throw" (open throws synchronously), "error" (open fires onerror), "hang" (open never answers), "slow" (open answers only when the test calls
// release()). Opening an OLDER version than the stored one fails with a VersionError, like the real thing.

type Cb = ((ev: unknown) => void) | null;
interface Req<T> { result: T; error: Error | null; onsuccess: Cb; onerror: Cb; onupgradeneeded?: Cb }
export interface FakeIdb {
  open(name: string, version?: number): Req<unknown>;
  /** how many times open() was called (0 = the database was never touched) */
  opens: number;
  /** how many databases handles were closed (every open must be closed) */
  closes: number;
  /** the stored data: db name -> store name -> key -> value */
  data: Map<string, Map<string, Map<string, unknown>>>;
  versions: Map<string, number>;
  /** every version number open() was asked for (a contract test pins that both sides ask for the same one) */
  requested: number[];
  /** answers the opens that a "slow" fake is holding back */
  release(): void;
  /** called at the start of every open() (the call-order tests) */
  onOpen?: () => void;
}

export function fakeIdb(opts: { mode?: "ok" | "throw" | "error" | "hang" | "slow" } = {}): FakeIdb {
  const mode = opts.mode ?? "ok";
  const held: (() => void)[] = [];
  const f: FakeIdb = { opens: 0, closes: 0, data: new Map(), versions: new Map(), requested: [], release: () => { for (const fn of held.splice(0)) fn(); }, open: undefined as never };
  const later = (fn: () => void): void => { queueMicrotask(fn); };

  function request<T>(run: () => T, tx?: { oncomplete: Cb }): Req<T> {
    const r: Req<T> = { result: undefined as T, error: null, onsuccess: null, onerror: null };
    later(() => {
      try { r.result = run(); } catch (e) { r.error = e as Error; r.onerror?.({ target: r }); return; }
      r.onsuccess?.({ target: r });
      later(() => tx?.oncomplete?.({}));
    });
    return r;
  }

  f.open = (name: string, version = 1) => {
    f.opens++;
    f.requested.push(version);
    f.onOpen?.();
    if (mode === "throw") throw new Error("open threw");
    const r: Req<unknown> = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    if (mode === "hang") return r;
    (mode === "slow" ? (fn: () => void) => { held.push(fn); } : later)(() => {
      if (mode === "error") { r.error = new Error("open failed"); r.onerror?.({ target: r }); return; }
      if (version < (f.versions.get(name) ?? 0)) { r.error = new Error("VersionError"); r.onerror?.({ target: r }); return; }
      let stores = f.data.get(name);
      const upgrade = stores === undefined || (f.versions.get(name) ?? 0) < version;
      if (stores === undefined) { stores = new Map(); f.data.set(name, stores); }
      f.versions.set(name, Math.max(version, f.versions.get(name) ?? 0));
      const db = {
        objectStoreNames: { contains: (n: string) => stores!.has(n) },
        createObjectStore: (n: string) => { if (!stores!.has(n)) stores!.set(n, new Map()); },
        transaction: (n: string) => {
          if (!stores!.has(n)) throw new Error("NotFoundError");
          const tx: { oncomplete: Cb; onerror: Cb; objectStore(s: string): unknown } = {
            oncomplete: null, onerror: null,
            objectStore: () => {
              const m = stores!.get(n)!;
              return {
                get: (k: string) => request(() => m.get(k), tx),
                put: (v: unknown, k: string) => request(() => { m.set(k, v); return k; }, tx),
                delete: (k: string) => request(() => { m.delete(k); return undefined; }, tx),
                clear: () => request(() => { m.clear(); return undefined; }, tx),
              };
            },
          };
          return tx;
        },
        close: () => { f.closes++; },
      };
      r.result = db;
      if (upgrade) r.onupgradeneeded?.({ target: r });
      r.onsuccess?.({ target: r });
    });
    return r;
  };
  return f;
}
