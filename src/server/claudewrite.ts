// Merge-write of the Claude usage poller's reading into the shared claude-usage.json (T6
// calls this AFTER its fetch returned, so a newer extension write is never clobbered). Fail
// open: any failure means "skipped" and the file is left untouched. The target is pre-checked
// with readPrivateFile (own uid, O_NOFOLLOW|O_NONBLOCK, no mode requirement -- the extension
// may have written it with any umask) because writePrivateFile renames over whatever is at the
// path: a symlink, FIFO, directory or foreign file is never written; an own oversize one is. The status
// words are carried only while their reset is still in the future (the poll has none of its
// own, and a finished "rejected" must not get a fresh updatedAt). Never throws.
import { basename, dirname } from "node:path";
import { mergeWindows, parseClaudeUsage, type ClaudeFile, type ClaudeWindows } from "../shared/usage.ts";
import { CAP_MS } from "../shared/quotaguard.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

export function writeClaudeUsage(file: string, reading: { windows: ClaudeWindows }, nowS: number, o?: { uid?: number }): "written" | "skipped" {
  try {
    const uid = o?.uid ?? process.getuid?.();
    // no clean test seam for the undefined branch on Linux (getuid always exists), so no row pins it
    if (uid === undefined) return "skipped"; // cannot prove ownership: refuse, like the credentials reader
    const r = readPrivateFile(file, 8 * 1024, { requireUid: uid });
    // an unsafe target is never renamed over; an own file over the cap is replaced, or it could never be written again
    if (!r.ok && r.reason !== "missing" && r.reason !== "too large") return "skipped";
    let prev: ClaudeFile | undefined;
    if (r.ok) {
      try {
        prev = parseClaudeUsage(JSON.parse(r.text));
      } catch {
        prev = undefined; // corrupt or wrong shape: a fresh file
      }
    }
    const windows = mergeWindows(prev, reading, nowS);
    const carry: Partial<Pick<ClaudeFile, "status" | "overageStatus" | "statusResetsAt">> = {};
    const STATUS_CAP_S = CAP_MS.status / 1000; // the guard ignores anything beyond its cap: a planted far-future reset must not keep a stale "rejected" alive
    if (prev !== undefined && prev.statusResetsAt !== undefined && nowS < prev.statusResetsAt && prev.statusResetsAt <= nowS + STATUS_CAP_S) {
      if (prev.status !== undefined) carry.status = prev.status;
      if (prev.overageStatus !== undefined) carry.overageStatus = prev.overageStatus;
      carry.statusResetsAt = prev.statusResetsAt;
    }
    const body: ClaudeFile = { updatedAt: nowS, ...carry, windows };
    writePrivateFile(dirname(file), basename(file), `${JSON.stringify(body)}\n`);
    return "written";
  } catch {
    return "skipped"; // never a throw: the header-fed path keeps working whatever happens
  }
}
