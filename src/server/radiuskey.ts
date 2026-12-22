// Read-only access to the Radius API key file, for the usage poller (lc42 T3). The file
// holds ONLY the key and never auth.json: the only reader of auth.json is openaicreds.ts,
// and only its openai-codex entry. The key
// goes to that one request's Authorization header and nowhere else: this module never
// logs, never writes, never caches beyond the call, and every failure result is a fixed
// word that never carries content. The file is read through readPrivateFile
// (O_NOFOLLOW|O_NONBLOCK on one fd, own uid, exact mode 0600, a 4 KiB cap): the same trust
// boundary as every other secret here.
import { readPrivateFile } from "./privatefile.ts";

export type RadiusKey =
  | { ok: true; key: string }
  | { ok: false; reason: "missing" | "unsafe" | "too large" | "not a usable key" }; // never carries content

export const RADIUS_KEY_MAX = 4 * 1024;

export function readRadiusKey(file: string, o?: { uid?: number }): RadiusKey {
  const uid = o?.uid ?? process.getuid?.();
  if (uid === undefined) return { ok: false, reason: "unsafe" }; // cannot prove ownership: refuse
  const r = readPrivateFile(file, RADIUS_KEY_MAX, { requireUid: uid, requireMode: 0o600 });
  if (!r.ok) {
    if (r.reason === "missing") return { ok: false, reason: "missing" };
    if (r.reason === "too large") return { ok: false, reason: "too large" };
    return { ok: false, reason: "unsafe" }; // a symlink, a FIFO, a foreign owner, a loose mode
  }
  const key = r.text.trim();
  // [lc42 fix] a bearer-key charset, not "printable ASCII": a compact JSON blob (or a
  // quoted value, a bracketed list) is not a key; alphanumerics and . _ ~ + / = - are
  if (key.length === 0 || !/^[A-Za-z0-9._~+\/&=-]+$/.test(key)) return { ok: false, reason: "not a usable key" };
  return { ok: true, key };
}