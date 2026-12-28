// Login token (only a scrypt hash is stored), login rate limits and the cookie sessions (in memory; their hashes are
// also kept in sessions.json, so a restart does not log browsers out).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

const HASH_FILE = "token.hash";
const MAX_CANDIDATE = 512;
const PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };

export interface StoredHash { v: 1; alg: "scrypt"; N: number; r: number; p: number; keylen: number; salt: string; hash: string }

const newToken = (): string => randomBytes(32).toString("base64url");

function hashToken(token: string): StoredHash {
  const salt = randomBytes(16);
  return { v: 1, alg: "scrypt", ...PARAMS, salt: salt.toString("base64"), hash: scryptSync(token, salt, PARAMS.keylen, PARAMS).toString("base64") };
}

function prepareDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a directory we own and that others can read (e.g. one the user created for config.json) is tightened; never one we do not own (/tmp)
  const st = statSync(dir);
  if (st.uid === process.getuid?.() && st.mode & 0o077) chmodSync(dir, 0o700);
}

// A fresh 0600 file next to the target, fsynced through privatefile.ts, so a power loss never leaves an empty name.
function writeTemp(dir: string, token: string): string {
  prepareDir(dir);
  const base = `.token.${randomBytes(6).toString("hex")}.tmp`;
  writePrivateFile(dir, base, JSON.stringify(hashToken(token)) + "\n");
  return join(dir, base);
}

/** Stores a known plaintext token with the create-only link (confirm uses the token it issued in memory). Returns false when token.hash exists already. */
export function createToken(dir: string, plaintext: string): boolean {
  const tmp = writeTemp(dir, plaintext);
  try {
    linkSync(tmp, join(dir, HASH_FILE)); // fails if it exists: atomic "create only"
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    unlinkSync(tmp);
  }
}

/** First start: creates a token and returns its plaintext (this one time). An existing hash is never overwritten. */
export function initToken(dir: string): { created: boolean; plaintext?: string } {
  const plaintext = newToken();
  return createToken(dir, plaintext) ? { created: true, plaintext } : { created: false };
}

/** Replaces the stored hash with a new token and returns its plaintext. */
export function rotateToken(dir: string): string {
  const plaintext = newToken();
  prepareDir(dir);
  writePrivateFile(dir, HASH_FILE, JSON.stringify(hashToken(plaintext)) + "\n"); // [af2-edge A1-7] fsync before rename
  return plaintext;
}

/**
 * Reads and validates token.hash once, when the service starts. Throws a plain-language error for a loose or foreign
 * directory/file mode, a symlink, or a corrupt hash. The service keeps the result in memory and never reads the file
 * again: a process running as the same user that overwrites the file cannot log in without restarting the service.
 */
export function loadTokenHash(dir: string): StoredHash {
  const bad = (why: string): never => { throw new Error(`login token: ${why}`); };
  const uid = process.getuid?.();
  const file = join(dir, HASH_FILE);
  let dirStat, fileStat;
  try { dirStat = statSync(dir); fileStat = lstatSync(file); } catch { return bad(`${file} cannot be read (create it once with "init")`); }
  if (uid !== undefined && dirStat.uid !== uid) bad(`${dir} is not owned by the user running the service`);
  if (dirStat.mode & 0o077) bad(`${dir} must be private: run chmod 700 ${dir}`);
  if (!fileStat.isFile()) bad(`${file} must be a regular file`);
  if (uid !== undefined && fileStat.uid !== uid) bad(`${file} is not owned by the user running the service`);
  if (fileStat.mode & 0o077) bad(`${file} must be private: run chmod 600 ${file}`);
  let s: Partial<StoredHash>;
  try { s = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredHash>; } catch { return bad(`${file} is not valid JSON: run "rotate" to create a new token`); }
  const ok = typeof s === "object" && s !== null && s.v === 1 && s.alg === "scrypt" && typeof s.salt === "string" && typeof s.hash === "string"
    && Number.isInteger(s.N) && s.N! >= 2 && s.N! <= 2 ** 17 && (s.N! & (s.N! - 1)) === 0
    && Number.isInteger(s.r) && s.r! >= 1 && s.r! <= 16 && Number.isInteger(s.p) && s.p! >= 1 && s.p! <= 4
    && Number.isInteger(s.keylen) && s.keylen! >= 16 && s.keylen! <= 64 && Buffer.from(s.hash, "base64").length === s.keylen;
  return ok ? (s as StoredHash) : bad(`${file} is not a valid hash: run "rotate" to create a new token`);
}

/** sha256 of the LOADED hash, so persisted logins belong to the token this process accepts; a rotated token drops them. */
export function tokenHashFingerprint(stored: StoredHash): string {
  return createHash("sha256").update(JSON.stringify(stored)).digest("hex");
}

/** Constant-time check against the hash loaded at startup; false for anything unexpected. */
export function verifyToken(stored: StoredHash, candidate: string): boolean {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > MAX_CANDIDATE) return false;
  try {
    const want = Buffer.from(stored.hash, "base64");
    const got = scryptSync(candidate, Buffer.from(stored.salt, "base64"), stored.keylen, { N: stored.N, r: stored.r, p: stored.p, maxmem: 256 * stored.N * stored.r });
    return timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/** Fixed window per key, counted from the first attempt. Blocked attempts do not extend the window. */
export class LoginLimiter {
  private readonly hits = new Map<string, { count: number; start: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly maxKeys: number;
  constructor(max: number, windowMs: number, now: () => number = Date.now, maxKeys = 10_000) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.maxKeys = maxKeys;
  }

  allow(key: string): boolean {
    const t = this.now();
    let e = this.hits.get(key);
    if (e && t - e.start >= this.windowMs) e = undefined;
    if (!e) {
      if (this.hits.size >= this.maxKeys) this.prune(t);
      if (this.hits.size >= this.maxKeys) return false; // fail closed: never grow without bound
      e = { count: 0, start: t };
      this.hits.set(key, e);
    }
    e.count++;
    return e.count <= this.max;
  }

  private prune(t: number): void {
    for (const [k, e] of this.hits) if (t - e.start >= this.windowMs) this.hits.delete(k);
  }
}

const sha = (id: string) => createHash("sha256").update(id).digest("hex");

const SESSIONS_FILE = "sessions.json";
const SESSIONS_MAX_BYTES = 16 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const RETRY_MS = 5_000;

export interface SessionStoreOpts {
  ttlMs: number;
  max?: number;
  now?: () => number;
  /** When dir and fp are both set, logins are persisted to <dir>/sessions.json (0600, atomic). */
  dir?: string;
  fp?: string;
  log?: (event: string, fields: Record<string, string>) => void;
  writer?: (text: string) => void;
  remover?: () => void;
  /** [af2-edge A6-3] called with the hashed key whenever a single login ends (logout, expiry, eviction). */
  onEnd?: (key: string) => void;
}

/** Cookie sessions: absolute expiry, a cap on live ones (oldest goes first). Keys are hashes of the ids. */
export class SessionStore {
  private readonly expiry = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;
  private readonly dir?: string;
  private readonly fp?: string;
  private readonly log?: (event: string, fields: Record<string, string>) => void;
  private readonly writer?: (text: string) => void;
  private readonly remover?: () => void;
  private readonly onEnd?: (key: string) => void;
  private unsaved = false; // the last save failed: the file may still hold a removed login
  private retry?: ReturnType<typeof setTimeout>;
  constructor(opts: SessionStoreOpts) {
    this.ttlMs = opts.ttlMs;
    this.max = opts.max ?? 50;
    this.now = opts.now ?? Date.now;
    this.dir = opts.dir;
    this.fp = opts.fp;
    this.log = opts.log;
    this.writer = opts.writer;
    this.remover = opts.remover;
    this.onEnd = opts.onEnd;
    if (this.dir !== undefined && this.fp !== undefined) this.load();
  }

  private end(key: string): void {
    try {
      this.onEnd?.(key);
    } catch {
      /* a listener must never break a session operation */
    }
  }

  private pruneExpired(t: number): void {
    for (const [k, exp] of this.expiry) {
      if (exp <= t) {
        this.expiry.delete(k);
        this.end(k);
      }
    }
  }

  /** [af2-edge A6-3] true while `key` (the sha256 session key) is a live login; expired keys end here. */
  isLoginAlive(key: string): boolean {
    if (typeof key !== "string" || !HEX64.test(key)) return false;
    const exp = this.expiry.get(key);
    if (exp === undefined) return false;
    if (exp <= this.now()) {
      this.expiry.delete(key);
      this.end(key);
      return false;
    }
    return true;
  }

  private load(): void {
    const file = join(this.dir!, SESSIONS_FILE);
    const r = readPrivateFile(file, SESSIONS_MAX_BYTES, { requireUid: process.getuid?.(), requireMode: 0o600 });
    if (!r.ok) {
      if (r.reason !== "missing") this.log?.("sessions_read_failed", { reason: r.reason });
      return;
    }
    let raw: unknown;
    try { raw = JSON.parse(r.text); } catch { return this.log?.("sessions_read_failed", { reason: "corrupt" }); }
    const o = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
    if (o === undefined || Object.keys(o).some((k) => k !== "v" && k !== "fp" && k !== "sessions") || o.v !== 1
      || typeof o.fp !== "string" || !HEX64.test(o.fp) || !Array.isArray(o.sessions)) {
      return this.log?.("sessions_read_failed", { reason: "corrupt" });
    }
    const now = this.now();
    const maxExp = now + this.ttlMs;
    const kept: [string, number][] = [];
    const ended: string[] = [];
    for (const it of o.sessions) {
      if (!Array.isArray(it) || it.length !== 2 || typeof it[0] !== "string" || !HEX64.test(it[0])
        || typeof it[1] !== "number" || !Number.isSafeInteger(it[1]) || it[1] <= 0) {
        return this.log?.("sessions_read_failed", { reason: "corrupt" });
      }
      if (it[1] <= now || it[1] > maxExp) {
        ended.push(it[0]); // expired while the service was down, or planted beyond our TTL
        continue;
      }
      kept.push([it[0], it[1]]);
    }
    if (o.fp !== this.fp) return; // a rotated token drops every persisted login, silently like before
    for (const [k] of kept.slice(0, Math.max(0, kept.length - this.max))) ended.push(k); // beyond the cap: evicted
    for (const [k, exp] of kept.slice(-this.max)) this.expiry.set(k, exp); // the file is oldest first: the newest stay
    for (const k of ended) this.end(k); // [af2-edge A6-3] persisted logins that ended drop their push subscriptions
  }

  private saved(): true {
    this.unsaved = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    return true;
  }

  private writeSnapshot(allowDelete: boolean, quiet = false): boolean {
    if (this.dir === undefined || this.fp === undefined) return true;
    const file = join(this.dir, SESSIONS_FILE);
    const text = JSON.stringify({ v: 1, fp: this.fp, sessions: [...this.expiry] }) + "\n";
    try {
      if (this.writer) this.writer(text);
      else writePrivateFile(this.dir, SESSIONS_FILE, text);
      return this.saved();
    } catch {
      if (allowDelete) this.unsaved = true; // only a failed logout is owed
      if (!quiet) this.log?.("sessions_write_failed", { reason: "write" });
      if (!allowDelete) return false;
      try {
        if (this.remover) this.remover();
        else unlinkSync(file);
        return this.saved();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return this.saved(); // no file: nothing can come back
        if (!quiet) this.log?.("sessions_write_failed", { reason: "delete" });
        // the file still holds a removed login: try again until it does not (retries are not logged)
        this.retry ??= setTimeout(() => { this.retry = undefined; this.writeSnapshot(true, true); }, RETRY_MS);
        this.retry.unref?.();
        return false;
      }
    }
  }

  create(): string {
    const t = this.now();
    this.pruneExpired(t);
    while (this.expiry.size >= this.max) {
      const k = this.expiry.keys().next().value!;
      this.expiry.delete(k);
      this.end(k);
    }
    const id = randomBytes(32).toString("base64url");
    this.expiry.set(sha(id), t + this.ttlMs);
    this.writeSnapshot(false); // a login that cannot be saved still works until the restart
    return id;
  }

  valid(id: string | undefined): boolean {
    if (typeof id !== "string") return false;
    const key = sha(id);
    const exp = this.expiry.get(key);
    if (exp === undefined) return false;
    if (exp <= this.now()) {
      this.expiry.delete(key);
      this.end(key);
      return false;
    }
    this.expiry.delete(key); // used = newest: the cap drops the least recently used login, not a dashboard that is open [lc78]
    this.expiry.set(key, exp);
    return true;
  }

  destroy(id: string): boolean {
    // /api/logout needs no login, so an unknown cookie writes nothing, unless an earlier save is still owed
    const key = sha(id);
    const had = this.expiry.delete(key);
    if (had) this.end(key);
    if (!had && !this.unsaved) return true;
    return this.writeSnapshot(true); // a logout that cannot be written must hold: delete the file instead
  }

  /** Number of live sessions (expired ones are not counted). */
  size(): number {
    const t = this.now();
    this.pruneExpired(t);
    return this.expiry.size;
  }

  /** Invalidates every session at once ("log out all browsers"); false when even deleting the file failed. */
  destroyAll(): boolean {
    this.expiry.clear();
    return this.writeSnapshot(true);
  }
}
