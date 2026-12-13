// [lc41] T3: the content fingerprints (decision 7 + 17b). hashFiles = sha256 over the
// input list SORTED by the relative path, each entry `rel \0 exec-bit \0 byte-length \0
// bytes`, the baked values appended as sorted `key=value\n` lines - so the list order
// never matters and the exec bit counts. NEVER git rev-parse (tarball installs have no
// git) and NEVER hash build output: __BUILD_ID__ changes on every build, so dist/web is
// hashed only for the served-asset check, never for staleness.
import { createHash } from "node:crypto";
import type { Fingerprint, SetupFs } from "./types.ts";

/** A missing fingerprint input: the piece is stale until the file returns. */
export class Missing extends Error {
  public rel: string;
  public constructor(rel: string) {
    super(`fingerprint input missing: ${rel}`);
    this.name = "Missing";
    this.rel = rel;
  }
}

const READ_CAP = 8 * 1024 * 1024;

/** The sha256 hex of the sorted, bounded input stream. Throws Missing(rel). */
export async function hashFiles(fs: SetupFs, files: ReadonlyArray<{ rel: string; abs: string }>, baked?: Record<string, string>): Promise<string> {
  const h = createHash("sha256");
  const sorted = [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const f of sorted) {
    let bytes: Buffer;
    try {
      bytes = await fs.readBytes(f.abs, READ_CAP);
    } catch (err) {
      if ((err as { code?: string }).code === "ENOENT") throw new Missing(f.rel);
      throw err;
    }
    const st = await fs.lstat(f.abs).catch(() => undefined);
    const execBit = st !== undefined && (st.mode & 0o111) !== 0 ? "1" : "0";
    h.update(Buffer.from(`${f.rel}\0${execBit}\0${bytes.length}\0`, "utf8"));
    h.update(bytes);
  }
  for (const key of Object.keys(baked ?? {}).sort()) h.update(Buffer.from(`${key}=${baked![key]}\n`, "utf8"));
  return h.digest("hex");
}

/** The pieces whose stored fingerprint no longer matches: `changed` (a different hash),
 *  `missing-stored` (a piece with no stored value) and `null-stored` (an adopted install:
 *  the stored value is null - re-run once). */
export function diffFingerprint(stored: Fingerprint | undefined, current: Fingerprint): Array<{ piece: string; why: "changed" | "missing-stored" | "null-stored" }> {
  const out: Array<{ piece: string; why: "changed" | "missing-stored" | "null-stored" }> = [];
  for (const [piece, value] of Object.entries(current)) {
    const was = stored?.[piece];
    if (was === undefined) out.push({ piece, why: "missing-stored" });
    else if (was === null) out.push({ piece, why: "null-stored" });
    else if (was !== value) out.push({ piece, why: "changed" });
  }
  return out;
}
