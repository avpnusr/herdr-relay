// The server's settings store (settings panel spec): <config dir>/settings.json is the
// single source of truth, global to the instance. Reads are bounded (lstat, regular file,
// 64 KiB) and a corrupt, oversize or hostile file gives defaults plus ONE log line whose
// fields never contain file content. Writes are atomic like auth.ts (random temp name,
// wx, 0600, rename), coalesced to at most one disk write per second; the push to
// subscribers stays immediate. A failing disk answers "failed", keeps the previous value,
// fires no onChange and never throws or rejects.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync, constants as fsConstants } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DEFAULT_SETTINGS, parseSettingsFile, putEqual, validPut, validSessionOrder, validateSetting, type Settings } from "../shared/settings.ts";

const FILE_NAME = "settings.json";
const MAX_FILE_BYTES = 64 * 1024;
const MIN_WRITE_SPACING_MS = 1000; // at most one disk write per second for the whole server
const MAX_RETRY_MS = 60_000; // a failing disk backs off: 1 s, 2 s, 4 s ... capped here

export interface SettingsStore {
  get(): Settings;
  set(key: string, value: string): "ok" | "unchanged" | "bad" | "failed";
  setOrder(order: readonly string[]): "ok" | "unchanged" | "bad" | "failed"; // session order spec
  put(key: string, value: unknown): "ok" | "unchanged" | "bad" | "failed"; // settings put groundwork
  /** The fail-CLOSED variant of put (security review M1): the memory value stands and the broadcast fires even when the write fails; the drain retries until the disk recovers. */
  force(key: string, value: unknown): "ok" | "bad" | "failed";
  onChange(cb: (s: Settings) => void): () => void;
  flush(): Promise<void>;
}

export function createSettingsStore(o: {
  dir: string;
  log(event: string, fields: Record<string, string>): void;
  now?: () => number;
  /** test seam: replaces the disk write (throw to simulate a failing disk) */
  writer?: (json: string) => void;
  /** test seam: replaces the fd read (throw to simulate EIO on an open fd) */
  readFromFd?: (fd: number) => string;
}): SettingsStore {
  const now = o.now ?? Date.now;
  const file = join(o.dir, FILE_NAME);
  const subs = new Set<(s: Settings) => void>();
  let dirty = false; // a set happened whose write is still owed
  let lastWriteAt = -Infinity;
  let retryMs = MIN_WRITE_SPACING_MS; // the drain's backoff interval while a value is owed
  let failing = false; // the disk is failing: only state CHANGES are logged
  let drainTimer: NodeJS.Timeout | undefined;

  const logIgnored = (reason: string): void => o.log("settings_file_default", { file, reason });

  // the per-case refusal of the fd read: the reason is a fixed string, never file content
  class RefusedFile extends Error {
    public reason: string;
    constructor(reason: string) {
      super(reason);
      this.reason = reason;
    }
  }
  const realReadFromFd = (fd: number): string => {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new RefusedFile("not a regular file"); // a FIFO, a device, a directory
    if (st.size > MAX_FILE_BYTES) throw new RefusedFile("larger than 64 KiB");
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break; // EOF (the file shrank): parse what is there
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  };

  const readSettings = (): Settings => {
    // open ONCE with O_NOFOLLOW|O_NONBLOCK and read from THAT fd: no lstat/open or stat/read race -
    // what was checked is what is read (secrev hardening). ENOENT is the normal first run: silent.
    let fd: number;
    try {
      fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { ...DEFAULT_SETTINGS };
      return logIgnored(code === "ELOOP" ? "not a regular file" : "unreadable"), { ...DEFAULT_SETTINGS }; // ELOOP = a symlink
    }
    try {
      const { settings, warning } = parseSettingsFile((o.readFromFd ?? realReadFromFd)(fd), now());
      if (warning) logIgnored("unreadable or unknown value"); // ONE fixed-reason line
      return settings; // the per-key parse is kept: a broken key never wipes the valid ones
    } catch (e) {
      // a refused kind of file keeps its reason; an EIO on the fd (or an injected failure) is
      // 'unreadable': never a crash - the process must survive anything on disk (secrev re-review)
      return logIgnored(e instanceof RefusedFile ? e.reason : "unreadable"), { ...DEFAULT_SETTINGS };
    } finally {
      try { closeSync(fd); } catch { /* closing what we read: never fatal */ }
    }
  };

  // a crash between writeFileSync and rename can leave a temp behind: remove those (lstat only,
  // never follow a symlink that merely carries the name)
  const cleanupTemps = (): void => {
    let names: string[];
    try {
      names = readdirSync(o.dir);
    } catch {
      return; // no dir yet: nothing to clean
    }
    for (const n of names) {
      if (!/^\.settings\.[0-9a-f]+\.tmp$/.test(n)) continue;
      try {
        if (lstatSync(join(o.dir, n)).isFile()) unlinkSync(join(o.dir, n));
      } catch { /* raced away: fine */ }
    }
  };

  cleanupTemps();
  let current: Settings = readSettings();

  const persist = (): void => { // sync, like auth.ts writeTemp: the final name never exists half-written
    const write = o.writer ?? ((json: string): void => {
      mkdirSync(o.dir, { recursive: true, mode: 0o700 });
      const tmp = join(o.dir, `.settings.${randomBytes(6).toString("hex")}.tmp`);
      try {
        writeFileSync(tmp, json, { flag: "wx", mode: 0o600 });
        renameSync(tmp, file);
      } finally {
        try { unlinkSync(tmp); } catch { /* already renamed or never created */ }
      }
    });
    write(`${JSON.stringify(current)}\n`);
  };

  const tryWrite = (): boolean => { // true when the disk state is (now) current
    if (!dirty) return true;
    try {
      persist();
      lastWriteAt = now();
      dirty = false;
      retryMs = MIN_WRITE_SPACING_MS; // a healthy disk resets the backoff
      if (failing) {
        failing = false;
        o.log("settings_write_recovered", { file });
      }
      return true;
    } catch {
      // the in-memory value stays live (clients already got the push); retries back off so a
      // permanently broken disk does not spin - never a crash, never a journal flood
      lastWriteAt = now(); // the one-per-second floor for new attempts
      if (!failing) {
        failing = true;
        o.log("settings_write_failed", { file }); // one line for the whole outage
      }
      if (dirty) armDrain();
      return false;
    }
  };

  const armDrain = (): void => {
    if (drainTimer !== undefined || !dirty) return;
    drainTimer = setTimeout(() => {
      drainTimer = undefined;
      if (dirty && now() - lastWriteAt >= MIN_WRITE_SPACING_MS) tryWrite();
      if (dirty) armDrain(); // still owed (write failed or window closed): retry later
    }, retryMs);
    drainTimer.unref();
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS); // each retry backs off: 1 s, 2 s, 4 s ... capped
  };

  // [lc85-e2f] the file is `${JSON.stringify(current)}\n`: a value whose serialised form
  // would exceed the 64 KiB file cap is refused BEFORE any state changes (otherwise the
  // write succeeds but the next read falls back to defaults)
  const fitsFile = (next: Settings): boolean => Buffer.byteLength(JSON.stringify(next)) + 1 <= MAX_FILE_BYTES;

  // the one apply path of set(), setOrder() and put(): over the 64 KiB file cap is refused
  // before any state changes; then persist-first outside the spacing window, coalesce
  // inside it, roll back and answer failed when the disk fails, then broadcast
  const apply = (next: Settings): "ok" | "failed" => {
    if (!fitsFile(next)) return "failed"; // [lc85-e2f/r1f] nothing changes in memory, file or subscribers
    const t = now();
    if (t - lastWriteAt >= MIN_WRITE_SPACING_MS) {
      // window clear: persist FIRST - a failing disk then keeps the old value and answers failed
      const prev = current;
      const prevDirty = dirty;
      current = next;
      dirty = true;
      if (!tryWrite()) {
        current = prev; // failed: nothing changed for callers or subscribers
        dirty = prevDirty; // nothing NEW is owed if nothing was owed before: no pointless retries
        if (!prevDirty && drainTimer !== undefined) {
          clearTimeout(drainTimer);
          drainTimer = undefined;
          retryMs = MIN_WRITE_SPACING_MS; // no backoff state without an owed value
        }
        return "failed";
      }
    } else {
      // inside the window: coalesce (the next write carries this value), the push stays immediate
      current = next;
      dirty = true;
      armDrain();
    }
    for (const cb of [...subs]) cb(current);
    return "ok";
  };

  return {
    get: () => ({ ...current }),
    set(key: string, value: string): "ok" | "unchanged" | "bad" | "failed" {
      const v = validateSetting(key, value);
      if (!v) return "bad";
      const prevValue = v.key === "palette" ? current.palette : current.alertDelay;
      if (v.value === prevValue) return "unchanged";
      const next = v.key === "palette" ? { ...current, palette: v.value } : { ...current, alertDelay: v.value };
      return apply(next);
    },
    setOrder(order: readonly string[]): "ok" | "unchanged" | "bad" | "failed" {
      const o = validSessionOrder(order); // strict: duplicates bad on the wire
      if (o === undefined) return "bad";
      if (o.join("\n") === current.sessionOrder.join("\n")) return "unchanged"; // joined names: no write, no push
      return apply({ ...current, sessionOrder: o });
    },
    put(key: string, value: unknown): "ok" | "unchanged" | "bad" | "failed" {
      const p = validPut(key, value, { nowMs: now() });
      if (p === undefined) return "bad"; // unknown key, prototype key or invalid value
      if (putEqual(p.key, current[p.key], p.value)) return "unchanged"; // field-wise: no write, no push
      const next: Settings = { ...current }; // a computed union key cannot be typed inline: build, then assign
      (next as unknown as Record<string, unknown>)[p.key] = p.value;
      return apply(next);
    },
    force(key: string, value: unknown): "ok" | "bad" | "failed" {
      const p = validPut(key, value, { nowMs: now() });
      if (p === undefined) return "bad"; // invalid values never reach memory
      const next: Settings = { ...current };
      (next as unknown as Record<string, unknown>)[p.key] = p.value;
      current = next; // the memory value stands FIRST (fail closed: a revoked snooze is gone even on a dead disk)
      dirty = true;
      void tryWrite(); // on failure the drain retries with backoff until a write succeeds
      for (const cb of [...subs]) cb(current); // the broadcast fires even when the write failed
      return dirty ? "failed" : "ok";
    },
    onChange(cb: (s: Settings) => void): () => void {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    async flush(): Promise<void> { // forced: shutdown persistence ignores the spacing window
      if (drainTimer !== undefined) {
        clearTimeout(drainTimer);
        drainTimer = undefined;
      }
      tryWrite();
    },
  };
}
