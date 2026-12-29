// [lc130-p3] pi's auth.json shapes (M1-M6, q1): pure parsers only. Relay never writes auth.json:
// key entry and removal go through pi's ModelRuntime in the stdin helper (keyhelper.ts).
import { join } from "node:path";
import { PROVIDER_KEY_MAX } from "../../shared/providers.ts";

export const AUTH_FILE_MAX = 256 * 1024;
export const authPath = (home: string): string => join(home, ".pi", "agent", "auth.json");

export type CredentialKind = "key" | "subscription";
export interface CredentialEntry { kind: CredentialKind; key?: string }
export type AuthParse = { ok: true; entries: Record<string, CredentialEntry>; empty?: true } | { ok: false; reason: "auth_broken" };

const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** M2: 1..1024 printable ASCII, no spaces, no $, no leading !. Refuse rather than escape. */
export function isProviderKey(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= PROVIDER_KEY_MAX && /^[\x21-\x7e]+$/.test(v) && !v.startsWith("!") && !v.includes("$");
}

/** A stored entry is a plain object with type api_key or oauth; unknown extra fields are allowed (pi keeps them). */
export function validCredential(v: unknown): CredentialEntry | undefined {
  if (!plain(v)) return undefined;
  if (v.type === "api_key") {
    if (Object.hasOwn(v, "key") && typeof v.key !== "string") return undefined;
    if (Object.hasOwn(v, "env")) {
      if (!plain(v.env) || Object.values(v.env).some((x) => typeof x !== "string")) return undefined;
    }
    return { kind: "key", ...(typeof v.key === "string" ? { key: v.key } : {}) };
  }
  if (v.type === "oauth") {
    if (Object.hasOwn(v, "access") && typeof v.access !== "string") return undefined;
    if (Object.hasOwn(v, "refresh") && typeof v.refresh !== "string") return undefined;
    if (Object.hasOwn(v, "expires") && typeof v.expires !== "number") return undefined;
    return { kind: "subscription" };
  }
  return undefined;
}

/** q1 auth table: object whose every entry is a valid credential; empty file = no entries; anything else broken. */
export function parseAuthText(text: string): AuthParse {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (s.trim() === "") return { ok: true, entries: {}, empty: true };
  let j: unknown;
  try { j = JSON.parse(s); } catch { return { ok: false, reason: "auth_broken" }; }
  if (!plain(j)) return { ok: false, reason: "auth_broken" };
  const entries: Record<string, CredentialEntry> = {};
  for (const id of Object.keys(j)) {
    if (id.length === 0 || id.length > 200) return { ok: false, reason: "auth_broken" };
    const e = validCredential(j[id]);
    if (e === undefined) return { ok: false, reason: "auth_broken" };
    entries[id] = e;
  }
  return { ok: true, entries };
}
