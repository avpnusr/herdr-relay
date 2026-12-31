// w114e39fb-b2: opaque agent API tokens (design 8.1, R10-R16).
// Form: hrat_<16 hex lookup>_<43 chars> = 64 random bits lookup + 256 random bits secret.
// Only the lookup and SHA-256 of the whole token are stored; verification is one
// SHA-256 plus timingSafeEqual, never scrypt. The token itself is returned once by issueToken.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_PREFIX = "hrat_";
export const TOKEN_LOOKUP_HEX = 16;
export const TOKEN_SECRET_CHARS = 43;
export const TOKEN_FORMAT = /^hrat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/;
export const TOKEN_TTL_DEFAULT_DAYS = 90;
export const TOKEN_TTL_MIN_DAYS = 1;
export const TOKEN_TTL_MAX_DAYS = 365;
export const TOKEN_DAY_MS = 24 * 60 * 60 * 1000;

const LOOKUP_RE = /^[0-9a-f]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const DUMMY_HASH = Buffer.alloc(32);
const DUMMY_LOOKUP = Buffer.alloc(16);

export interface TokenCredential {
  readonly lookup: string;
  readonly sha256: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
}

export interface IssuedToken {
  readonly token: string;
  readonly credential: TokenCredential;
}

export interface IssueTokenOptions {
  /** Milliseconds since the epoch; defaults to Date.now(). */
  readonly now?: number;
  /** 1 to 365 days; defaults to 90. */
  readonly ttlDays?: number;
}

const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** Issue a fresh token. The plaintext token is only in the returned `token`; `credential` is safe to store. */
export function issueToken(o: IssueTokenOptions = {}): IssuedToken {
  const now = o.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("issueToken: now must be a non-negative safe integer");
  const ttlDays = o.ttlDays ?? TOKEN_TTL_DEFAULT_DAYS;
  if (!Number.isSafeInteger(ttlDays) || ttlDays < TOKEN_TTL_MIN_DAYS || ttlDays > TOKEN_TTL_MAX_DAYS) {
    throw new Error(`issueToken: ttlDays must be an integer from ${TOKEN_TTL_MIN_DAYS} to ${TOKEN_TTL_MAX_DAYS}`);
  }
  const lookup = randomBytes(8).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}${lookup}_${secret}`;
  return {
    token,
    credential: {
      lookup,
      sha256: digest(token).toString("hex"),
      createdAt: now,
      expiresAt: now + ttlDays * TOKEN_DAY_MS,
      revokedAt: null,
    },
  };
}

/** Strict parse: returns only public lookup and verifier hash; the secret is never returned. */
export function parseToken(token: unknown): { readonly lookup: string; readonly sha256: string } | undefined {
  if (typeof token !== "string" || token.length !== 65 || !TOKEN_FORMAT.test(token)) return undefined;
  const lookup = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + TOKEN_LOOKUP_HEX);
  return { lookup, sha256: digest(token).toString("hex") };
}

/** Verify a presented token against one stored credential (or undefined for an unknown lookup).
 *  Always performs one SHA-256 and one timingSafeEqual, including for unknown lookups and malformed
 *  input; expired and revoked credentials give the same false as a wrong secret. */
export function verifyToken(token: unknown, credential: TokenCredential | undefined, now: number = Date.now()): boolean {
  const parsed = parseToken(token);
  const got = parsed !== undefined ? Buffer.from(parsed.sha256, "hex") : digest("");
  const hashOk = credential !== undefined && typeof credential.sha256 === "string" && SHA256_RE.test(credential.sha256);
  const expected = hashOk ? Buffer.from(credential.sha256, "hex") : DUMMY_HASH;
  const digestSame = expected.length === 32 && timingSafeEqual(got, expected);
  const lookupOk = credential !== undefined && typeof credential.lookup === "string" && LOOKUP_RE.test(credential.lookup);
  const expectedLookup = lookupOk ? Buffer.from(credential.lookup, "ascii") : DUMMY_LOOKUP;
  const presentedLookup = parsed === undefined ? DUMMY_LOOKUP : Buffer.from(parsed.lookup, "ascii");
  const lookupSame = timingSafeEqual(presentedLookup, expectedLookup);
  if (parsed === undefined || credential === undefined || !hashOk || !lookupOk) return false;
  const active = credential.revokedAt === null
    && typeof credential.expiresAt === "number" && Number.isFinite(credential.expiresAt)
    && typeof now === "number" && Number.isFinite(now) && now < credential.expiresAt;
  return digestSame && lookupSame && active;
}
