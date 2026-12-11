// Read-only access to the Claude Code OAuth credentials file, for the usage poller (T6).
// The token goes to that one request and nowhere else: this module never logs, never writes,
// never touches a refresh token, and every failure result is a fixed word that never carries
// content. The file is read through readPrivateFile (O_NOFOLLOW|O_NONBLOCK on one fd, own uid,
// exact mode 0600, a 64 KiB cap): the same trust boundary as every other secret here.
import { lstatSync } from "node:fs";
import { readPrivateFile } from "./privatefile.ts";

export type ClaudeToken =
  | { ok: true; token: string; expiresAtMs: number }
  | { ok: false; reason: "missing" | "unsafe" | "unparsable" | "expired" }; // never carries content

export const TOKEN_MIN_LIFE_MS = 60_000;

export function readClaudeToken(file: string, nowMs: number, o?: { uid?: number }): ClaudeToken {
  const uid = o?.uid ?? process.getuid?.();
  if (uid === undefined) return { ok: false, reason: "unsafe" }; // cannot prove ownership: refuse
  const r = readPrivateFile(file, 64 * 1024, { requireUid: uid, requireMode: 0o600 });
  if (!r.ok) return { ok: false, reason: r.reason === "missing" ? "missing" : "unsafe" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.text);
  } catch {
    return { ok: false, reason: "unparsable" };
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, reason: "unparsable" };
  const oauth = (parsed as Record<string, unknown>).claudeAiOauth;
  if (typeof oauth !== "object" || oauth === null) return { ok: false, reason: "unparsable" };
  const w = oauth as Record<string, unknown>;
  const token = w.accessToken;
  const expiresAt = w.expiresAt;
  if (typeof token !== "string" || token.length < 1 || token.length > 4096 || !/^[!-~]+$/.test(token)) return { ok: false, reason: "unparsable" };
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return { ok: false, reason: "unparsable" };
  const expiresAtMs = expiresAt < 1e11 ? expiresAt * 1000 : expiresAt;
  if (expiresAtMs - nowMs <= TOKEN_MIN_LIFE_MS) return { ok: false, reason: "expired" };
  return { ok: true, token, expiresAtMs }; // the parsed object is dropped here
}

/** A change detector for the credentials file: lstat only, never the content; "missing" when it fails. */
export function credentialsSignature(file: string): string {
  try {
    const st = lstatSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.mode}`;
  } catch {
    return "missing";
  }
}
