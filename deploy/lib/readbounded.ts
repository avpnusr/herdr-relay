// The ONE bounded reader of the quota guard: the exporter (merge) and the guard extension both read
// the shared usage/settings files through it, so the two cannot drift. node:fs only; never throws.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/**
 * Reads `path` as UTF-8 text, or returns undefined. The file is opened O_NOFOLLOW|O_NONBLOCK (a symlink or a
 * FIFO never blocks or redirects the read) and judged on the OPEN fd: a regular file, owned by `uid`, not
 * not group/world writable per `modeMask` (default 0o022, as always; the budget guard passes 0o077 so the
 * state file must be exactly owner-only), at most `maxBytes`. `uid` defaults to the process's own uid; where
 * the platform has none (no process.getuid) the owner check is skipped.
 */
export function readBounded(path: string, maxBytes: number, uid: number | undefined = process.getuid?.(), modeMask: number = 0o022): string | undefined {
  let fd: number | undefined;
  try {
    if (typeof path !== "string" || path.length === 0 || !Number.isInteger(maxBytes) || maxBytes < 0) return undefined;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    if (uid !== undefined && st.uid !== uid) return undefined;
    if ((st.mode & modeMask) !== 0) return undefined; // [lc55] 0o077 = the budget state file must be EXACTLY owner-only
    if (st.size > maxBytes) return undefined;
    // read at most one byte more than the cap: a file that grows while we read is refused, never truncated
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let n = 0;
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
    }
    if (n > maxBytes) return undefined;
    return buf.toString("utf8", 0, n);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* never fatal */ }
    }
  }
}
