// Read-only access to the OpenAI (ChatGPT login) entry of pi's auth.json, for the usage poller.
// Only the openai-codex entry is read: no other provider's key or field is copied, nothing is
// written, printed or kept; every failure result is a fixed word that never carries content.
// The file is read through readPrivateFile (O_NOFOLLOW|O_NONBLOCK, own uid, exact mode 0600).
import { lstatSync } from "node:fs";
import { readPrivateFile } from "./privatefile.ts";
import { TOKEN_MIN_LIFE_MS } from "./claudecreds.ts";

export type OpenAiAuth =
  | { ok: true; token: string; accountId: string; expiresAtMs: number }
  | { ok: false; reason: "missing" | "unsafe" | "unparsable" | "no_entry" | "expired" }; // fixed words, never content

export const OPENAI_AUTH_MAX = 256 * 1024;

const OPENAI_ENTRY = "openai-codex";
const ACCESS_RE = /^[!-~]+$/;
const ACCOUNT_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function readOpenAiAuth(file: string, nowMs: number, o?: { uid?: number }): OpenAiAuth {
  const uid = o?.uid ?? process.getuid?.();
  if (uid === undefined) return { ok: false, reason: "unsafe" }; // cannot prove ownership: refuse
  const r = readPrivateFile(file, OPENAI_AUTH_MAX, { requireUid: uid, requireMode: 0o600 });
  if (!r.ok) return { ok: false, reason: r.reason === "missing" ? "missing" : "unsafe" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.text);
  } catch {
    return { ok: false, reason: "unparsable" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, reason: "unparsable" };
  if (!Object.hasOwn(parsed, OPENAI_ENTRY)) return { ok: false, reason: "no_entry" };
  const entry = (parsed as Record<string, unknown>)[OPENAI_ENTRY];
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { ok: false, reason: "no_entry" };
  const w = entry as Record<string, unknown>;
  if (w.type !== "oauth") return { ok: false, reason: "no_entry" };
  const access = w.access;
  if (typeof access !== "string" || access.length < 1 || access.length > 4096 || !ACCESS_RE.test(access)) return { ok: false, reason: "unparsable" };
  const accountId = w.accountId;
  if (typeof accountId !== "string" || !ACCOUNT_RE.test(accountId)) return { ok: false, reason: "unparsable" };
  const expires = w.expires;
  if (typeof expires !== "number" || !Number.isFinite(expires)) return { ok: false, reason: "unparsable" };
  const expiresAtMs = expires < 1e11 ? expires * 1000 : expires;
  if (expiresAtMs - nowMs <= TOKEN_MIN_LIFE_MS) return { ok: false, reason: "expired" };
  return { ok: true, token: access, accountId, expiresAtMs }; // the parsed object is dropped here
}

/** A change detector for the auth file: lstat only, never the content; "missing" when it fails. */
export function authSignature(file: string): string {
  try {
    const st = lstatSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.mode}`;
  } catch {
    return "missing";
  }
}
