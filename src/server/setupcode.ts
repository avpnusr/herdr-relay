// w99197bf0-b2: the one-time setup code of the bootstrap gate. 20 RFC 4648 base32
// characters = 100 bits, shown as four groups of five. Stored as sha256 + expiry
// (60 min) in <configDir>/setup.code (0600); compared in constant time. Security review
// P2-8: a 100-bit code needs no slow hash; the gate has no request limiter (no lock-out:
// failed attempts are rate-limited in the audit log only).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";
import { SETUP_CODE_ALPHABET, SETUP_CODE_RE } from "../shared/setup.ts";

export const SETUP_CODE_FILE = "setup.code";
export const SETUP_CODE_TTL_MS = 60 * 60 * 1000;

export interface SetupCodeRecord { v: 1; alg: "sha256"; hash: string; expiresAt: number }

/** 20 base32 chars from 20 random bytes (each byte contributes its low 5 bits = 100 bits). */
export function newSetupCode(): string {
  const bytes = randomBytes(20);
  let raw = "";
  for (let i = 0; i < 20; i++) raw += SETUP_CODE_ALPHABET[bytes[i]! & 31]!;
  return `${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}`;
}

export function hashSetupCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function parseSetupCodeRecord(text: string): SetupCodeRecord | undefined {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return undefined; }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== "v" && k !== "alg" && k !== "hash" && k !== "expiresAt") return undefined;
  if (o.v !== 1 || o.alg !== "sha256") return undefined;
  if (typeof o.hash !== "string" || !/^[0-9a-f]{64}$/.test(o.hash)) return undefined;
  if (typeof o.expiresAt !== "number" || !Number.isSafeInteger(o.expiresAt) || o.expiresAt <= 0) return undefined;
  return { v: 1, alg: "sha256", hash: o.hash, expiresAt: o.expiresAt };
}

export type SetupCodeRead = { state: "ok"; record: SetupCodeRecord; expired: boolean } | { state: "missing" | "unusable" };

/** Reads setup.code with the private-file rules (0600, our uid, regular file, <= 4 KiB). */
export function readSetupCode(configDir: string, now: number = Date.now()): SetupCodeRead {
  const r = readPrivateFile(join(configDir, SETUP_CODE_FILE), 4096, { requireUid: process.getuid?.(), requireMode: 0o600 });
  if (!r.ok) return { state: r.reason === "missing" ? "missing" : "unusable" };
  const record = parseSetupCodeRecord(r.text);
  if (record === undefined) return { state: "unusable" };
  return { state: "ok", record, expired: now >= record.expiresAt };
}

export function verifySetupCode(record: SetupCodeRecord, candidate: string, now: number): "ok" | "expired" | "wrong" {
  if (typeof candidate !== "string" || !SETUP_CODE_RE.test(candidate)) return "wrong";
  const want = Buffer.from(record.hash, "hex");
  const got = Buffer.from(hashSetupCode(candidate), "hex");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "wrong";
  return now >= record.expiresAt ? "expired" : "ok";
}

/** Atomic 0600 write (fsynced temp + rename); returns the stored record. */
export function writeSetupCode(configDir: string, code: string, now: number = Date.now()): SetupCodeRecord {
  if (!SETUP_CODE_RE.test(code)) throw new Error("setup code: bad format");
  const record: SetupCodeRecord = { v: 1, alg: "sha256", hash: hashSetupCode(code), expiresAt: now + SETUP_CODE_TTL_MS };
  writePrivateFile(configDir, SETUP_CODE_FILE, JSON.stringify(record) + "\n");
  return record;
}

export function removeSetupCode(configDir: string): void {
  try { unlinkSync(join(configDir, SETUP_CODE_FILE)); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
