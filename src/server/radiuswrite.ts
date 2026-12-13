// The Radius usage-file writer (lc42 T3): the poller's whole reading, atomically, as
// `radius-usage.json` next to the Claude file. Only the documented fields are written;
// the target is pre-checked with readPrivateFile (own uid, O_NOFOLLOW|O_NONBLOCK, no mode
// requirement) because writePrivateFile renames over whatever is at the path: a symlink,
// FIFO or foreign file is never replaced. Never throws: false means "not written".
import { basename, dirname } from "node:path";
import type { RadiusFile } from "../shared/usage.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

/** Write one reading. The temp name is `.radius-usage.json.<hex>.tmp` (writePrivateFile). */
export function writeRadiusUsage(file: string, r: RadiusFile, o?: { uid?: number }): boolean {
  try {
    const uid = o?.uid ?? process.getuid?.();
    if (uid === undefined) return false; // cannot prove ownership: refuse, like the key reader
    const prev = readPrivateFile(file, 8 * 1024, { requireUid: uid });
    // [lc42 fix] a too-large existing file that still passed the OWN-uid check (a regular
    // file owned by us - the uid check runs before the size cap) self-heals: the writer
    // replaces it, or it could never write again. A symlink, a FIFO or a foreign owner
    // stays refused, exactly as before.
    if (!prev.ok && prev.reason !== "missing" && prev.reason !== "too large") return false;
    const body: RadiusFile = {
      checkedAt: r.checkedAt, periodEnd: r.periodEnd, allowance: r.allowance, used: r.used,
      overflow: r.overflow, available: r.available, tierModels: [...r.tierModels],
    };
    writePrivateFile(dirname(file), basename(file), `${JSON.stringify(body)}\n`);
    return true;
  } catch {
    return false; // never a throw: a failed write is a failed poll, nothing more
  }
}