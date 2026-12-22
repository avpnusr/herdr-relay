// Login token (only a scrypt hash is stored), login rate limits and the in-memory cookie sessions.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HASH_FILE = "token.hash";
const MAX_CANDIDATE = 512;
const PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };

export interface StoredHash { v: 1; alg: "scrypt"; N: number; r: number; p: number; keylen: number; salt: string; hash: string }

const newToken = (): string => randomBytes(32).toString("base64url");

function hashToken(token: string): StoredHash {
  const salt = randomBytes(16);
  return { v: 1, alg: "scrypt", ...PARAMS, salt: salt.toString("base64"), hash: scryptSync(token, salt, PARAMS.keylen, PARAMS).toString("base64") };
}

// A fresh 0600 file next to the target, so the final name never exists half-written.
function writeTemp(dir: string, token: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a directory we own and that others can read (e.g. one the user created for config.json) is tightened; never one we do not own (/tmp)
  const st = statSync(dir);
  if (st.uid === process.getuid?.() && st.mode & 0o077) chmodSync(dir, 0o700);
  const tmp = join(dir, `.token.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, JSON.stringify(hashToken(token)) + "\n", { flag: "wx", mode: 0o600 });
  return tmp;
}

/** First start: creates a token and returns its plaintext (this one time). An existing hash is never overwritten. */
export function initToken(dir: string): { created: boolean; plaintext?: string } {
  const plaintext = newToken();
  const tmp = writeTemp(dir, plaintext);
  try {
    linkSync(tmp, join(dir, HASH_FILE)); // fails if it exists: atomic "create only"
    return { created: true, plaintext };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return { created: false };
    throw e;
  } finally {
    unlinkSync(tmp);
  }
}

/** Replaces the stored hash with a new token and returns its plaintext. */
export function rotateToken(dir: string): string {
  const plaintext = newToken();
  renameSync(writeTemp(dir, plaintext), join(dir, HASH_FILE));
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

/** Cookie sessions in memory: absolute expiry, a cap on live ones (oldest goes first). Keys are hashes of the ids. */
export class SessionStore {
  private readonly expiry = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;
  constructor(opts: { ttlMs: number; max?: number; now?: () => number }) {
    this.ttlMs = opts.ttlMs;
    this.max = opts.max ?? 50;
    this.now = opts.now ?? Date.now;
  }

  create(): string {
    const t = this.now();
    for (const [k, exp] of this.expiry) if (exp <= t) this.expiry.delete(k);
    while (this.expiry.size >= this.max) this.expiry.delete(this.expiry.keys().next().value!);
    const id = randomBytes(32).toString("base64url");
    this.expiry.set(sha(id), t + this.ttlMs);
    return id;
  }

  valid(id: string | undefined): boolean {
    if (typeof id !== "string") return false;
    const key = sha(id);
    const exp = this.expiry.get(key);
    if (exp === undefined || exp <= this.now()) return false;
    this.expiry.delete(key); // used = newest: the cap drops the least recently used login, not a dashboard that is open [lc78]
    this.expiry.set(key, exp);
    return true;
  }

  destroy(id: string): void {
    this.expiry.delete(sha(id));
  }

  /** Number of live sessions (expired ones are not counted). */
  size(): number {
    const t = this.now();
    let n = 0;
    for (const [, exp] of this.expiry) if (exp > t) n++;
    return n;
  }

  /** Invalidates every session at once ("log out all browsers"). */
  destroyAll(): void {
    this.expiry.clear();
  }
}
