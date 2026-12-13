// [lc41] T3: install.json (spec section 7). Strict v:1 schema - an unknown field, an
// unknown feature id, a bad timestamp, a commit that is not 40-hex-or-null, a numeric
// fingerprint value or a file over 64 KiB are all CORRUPT; the reason names the FIELD,
// never the content. A missing file is NOT corrupt (a fresh host); a symlink, a
// foreign-uid file or a mode other than 0600 is corrupt. The state is NEVER consent:
// `update` acts only on features present AND still configured - that rule is T7's.
import { join } from "node:path";
import { FEATURE_IDS, type Fingerprint, type SetupFs } from "./types.ts";
import type { FeatureId } from "./types.ts";

export interface InstallState {
  v: 1;
  installedAt: string;
  updatedAt: string;
  repoCommit: string | null;
  prevCommit: string | null;
  remoteUrl: string | null;
  /** [secrev review 3, m13] sha256(remote url) - the PIN the door compares (the raw URL
   *  kept for compat; userinfo could carry credentials, so comparisons use the hash). */
  remoteUrlSha256?: string;
  features: Partial<Record<FeatureId, { installedAt: string; fingerprint: Fingerprint }>>;
}

export type ParseStateResult = { ok: true; state: InstallState } | { ok: false; reason: string };

const MAX = 64 * 1024;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const SHA_RE = /^[0-9a-f]{40}$/;

const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason: `install.json: ${reason}` });

export function parseState(text: string): ParseStateResult {
  if (text.length > MAX) return bad("over 64 KiB");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("not an object");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!["v", "installedAt", "updatedAt", "repoCommit", "prevCommit", "remoteUrl", "remoteUrlSha256", "features"].includes(k)) return bad(`unknown field "${k}"`);
  if (r.v !== 1) return bad("v must be 1");
  for (const k of ["installedAt", "updatedAt"] as const) if (typeof r[k] !== "string" || !ISO_RE.test(r[k] as string)) return bad(`${k} must be an ISO-8601 UTC timestamp`);
  for (const k of ["repoCommit", "prevCommit", "remoteUrl"] as const) {
    const v = r[k];
    if (v === null) continue;
    if (typeof v !== "string") return bad(`${k} must be a string or null`);
    if (k !== "remoteUrl" && !SHA_RE.test(v)) return bad(`${k} must be a 40-hex sha or null`);
  }
  // [m13] the remote pin: sha256 hex, never the raw URL
  if (r.remoteUrlSha256 !== undefined && (typeof r.remoteUrlSha256 !== "string" || !/^[0-9a-f]{64}$/.test(r.remoteUrlSha256)) && r.remoteUrlSha256 !== null) return bad("remoteUrlSha256 must be 64-hex sha256 or null");
  if (typeof r.features !== "object" || r.features === null || Array.isArray(r.features)) return bad("features must be an object");
  const feats = r.features as Record<string, unknown>;
  for (const id of Object.keys(feats)) {
    if (!(FEATURE_IDS as readonly string[]).includes(id)) return bad(`unknown feature id "${id}"`);
    const fv = feats[id];
    if (typeof fv !== "object" || fv === null || Array.isArray(fv)) return bad(`features.${id} must be an object`);
    for (const k of Object.keys(fv as Record<string, unknown>)) if (!["installedAt", "fingerprint"].includes(k)) return bad(`features.${id} has an unknown field "${k}"`);
    const inst = (fv as Record<string, unknown>).installedAt;
    if (typeof inst !== "string" || !ISO_RE.test(inst)) return bad(`features.${id}.installedAt must be an ISO-8601 UTC timestamp`);
    const fp = (fv as Record<string, unknown>).fingerprint;
    if (typeof fp !== "object" || fp === null || Array.isArray(fp)) return bad(`features.${id}.fingerprint must be an object`);
    for (const [piece, value] of Object.entries(fp as Record<string, unknown>)) {
      if (value !== null && typeof value !== "string") return bad(`features.${id}.fingerprint.${piece} must be a string or null`);
    }
  }
  return { ok: true, state: raw as unknown as InstallState };
}

export type ReadStateResult = { ok: true; state: InstallState | undefined } | { ok: false; reason: string };

/** Read install.json: a MISSING file is not corrupt (state undefined); a symlink, a
 *  foreign-uid file, a non-0600 mode or a non-file is corrupt; the reason never
 *  contains the content. */
export async function readState(fs: SetupFs, path: string): Promise<ReadStateResult> {
  // [secrev m12] the fd-based read (O_NOFOLLOW|O_NONBLOCK + fstat): a symlink or a FIFO
  // swapped in refuses, a foreign-uid or wrong-mode file refuses - never a hang
  const uid = process.getuid?.() ?? -1;
  const rd = await fs.fdRead(path, { uid, max: MAX, requireMode: 0o600 }).catch(() => undefined);
  if (rd === undefined) return bad("unreadable");
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true, state: undefined }; // a fresh host is not corrupt
    return bad(rd.why === "symlink" ? "not a regular file" : rd.why === "foreign" ? "not owned by this user" : rd.why === "mode" ? "the mode must be 0600" : "not a regular file");
  }
  const parsed = parseState(rd.text);
  return parsed.ok ? { ok: true, state: parsed.state } : parsed;
}

/** The atomic write: temp in the same directory (O_EXCL 0600) + fsync + rename; a
 *  failure leaves the old file intact and no partial file behind. */
export async function writeState(fs: SetupFs, path: string, s: InstallState): Promise<void> {
  const temp = `${path}.new-${Date.now().toString(36)}`;
  try {
    await fs.writeNew(temp, JSON.stringify(s, null, 2) + "\n", 0o600);
    await fs.fsyncPath(temp);
    await fs.rename(temp, path);
  } catch (err) {
    await fs.unlink(temp).catch(() => {});
    throw err;
  }
}
