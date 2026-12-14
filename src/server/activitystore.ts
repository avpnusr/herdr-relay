// The activity store (activity feed spec, T2): a memory ring of the last ACTIVITY_MAX events
// backed by events.jsonl. Loads ONCE at creation (an unreadable log marks the store "bad" and
// the NEXT append retries the read; appends are refused until one succeeds - never seq 1
// over an existing file). Append and rewrite run in one synchronous section; the count
// rewrite keeps the file at <= 2 x ACTIVITY_MAX lines and never trims the newest. Snapshots
// are built from memory only. seq is never reused: a partial write still consumes it.
import { ACTIVITY_LIST, ACTIVITY_MAX, SEQ_MAX, encodeActivityLine, validActivityEvent, type ActivityDraft, type ActivityEvent } from "../shared/activity.ts";
import { appendActivityLine, readActivityTail, rewriteActivity, activityDir } from "./activityfile.ts";

export interface ActivityStore {
  /** The new seq, or undefined when the write failed (memory then unchanged; a PARTIAL write still consumes the seq). */
  append(d: ActivityDraft): number | undefined;
  /** The last ACTIVITY_LIST events ascending, FROM MEMORY ONLY; newest = 0 when empty. */
  snapshot(): { events: readonly ActivityEvent[]; newest: number };
  /** [lc48] Empties ring + file, restarts the numbering at 1 (like wrap(): the clients' cursors go to 0 on the head 0), fires the listeners with 0. "empty" = nothing to delete: no write, no broadcast. */
  clear(): "ok" | "empty" | "failed";
  /** A plain listener Set; called after each successful append; a throwing callback never breaks anything; idempotent unsubscribe. */
  onEvent(cb: (newest: number) => void): () => void;
}

export function createActivityStore(o: {
  home: string;
  now?: () => number;
  log(event: string, fields: Record<string, string | number>): void;
  /** @internal test seam: replaces the line append (returns "partial" to exercise the seq rule) */
  appendLine?: (dir: string, line: string) => "ok" | "failed" | "partial";
}): ActivityStore {
  const dir = activityDir(o.home);
  const now = o.now ?? Date.now;
  const appendLine = o.appendLine ?? appendActivityLine;
  const ring: ActivityEvent[] = []; // ascending, the last ACTIVITY_MAX
  const subs = new Set<(newest: number) => void>();
  const lastFailLog = new Map<string, number>(); // code -> t of the last line (one per minute)
  let nextSeq = 1;
  let newest = 0;
  let fileLines = 0; // the file's line-count estimate
  let bad = false; // the startup read failed: refuse appends until one read succeeds

  const failLog = (code: string): void => {
    const t = now();
    if (t - (lastFailLog.get(code) ?? -Infinity) < 60_000) return; // one line per minute per code
    lastFailLog.set(code, t);
    try { o.log("activity_write_failed", { code }); } catch { /* a throwing sink can never escape append */ } // a fixed word: never a path, never an id
  };

  // a seq past SEQ_MAX (a planted line or a bug) would refuse every append forever: start a
  // FRESH log - the clients' restart rule (newest < cursor) counts the new log from scratch
  const wrap = (): boolean => {
    failLog("seq_wrap");
    if (rewriteActivity(dir, []) !== "ok") return false;
    ring.length = 0;
    newest = 0;
    nextSeq = 1;
    fileLines = 0;
    return true;
  };

  const load = (): void => {
    const r = readActivityTail(dir);
    bad = r.state === "bad";
    if (bad) return;
    ring.length = 0;
    ring.push(...r.events);
    newest = r.events.length > 0 ? r.events[r.events.length - 1]!.seq : 0;
    nextSeq = Math.max(newest, r.tornSeq ?? 0) + 1;
    // the full line count is known only after a whole-file read. A TAILED file is over the
    // rewrite threshold already (the next append rewrites it back into the ring size, so a
    // restart never re-reads the 1 MiB tail for long); a MISSING file starts at zero.
    fileLines = r.lines ?? (r.state === "missing" ? 0 : 2 * ACTIVITY_MAX + 1);
    if (nextSeq > SEQ_MAX && !wrap()) bad = true; // the rewrite failed: refuse appends until the retry succeeds
  };
  load();

  return {
    append(d: ActivityDraft): number | undefined {
      try {
        if (bad) {
          load(); // the disk may have recovered: never start at seq 1 over an existing file
          if (bad) return failLog("unread"), undefined;
        }
        if (nextSeq > SEQ_MAX && !wrap()) return undefined; // the wrap already logged seq_wrap
        const e = validActivityEvent({ v: 1, seq: nextSeq, ts: now(), ...d });
        if (e === undefined) return failLog("invalid"), undefined; // an internal bug: refused, never stored
        const line = encodeActivityLine(e);
        if (line === undefined) return failLog("long"), undefined;
        const r = appendLine(dir, line);
        if (r === "failed") return failLog("write"), undefined; // nothing reached the file: the counter is unchanged
        nextSeq = e.seq + 1; // the seq is consumed on ok AND partial: never reused
        fileLines += 1;
        if (r === "partial") return failLog("write"), undefined; // bytes may be in the file: memory stays unchanged
        ring.push(e);
        if (ring.length > ACTIVITY_MAX) ring.splice(0, ring.length - ACTIVITY_MAX);
        newest = e.seq;
        if (fileLines > 2 * ACTIVITY_MAX) {
          const keep = ring.map((x) => encodeActivityLine(x)).filter((x): x is string => x !== undefined);
          if (rewriteActivity(dir, keep) === "ok") fileLines = keep.length; // the newest is never trimmed
          else failLog("rewrite"); // the file keeps growing but the failure is visible and retried on every append
        }
        for (const cb of [...subs]) {
          try { cb(newest); } catch { /* a listener never breaks the append or the others */ }
        }
        return e.seq;
      } catch {
        return failLog("write"), undefined; // never throws
      }
    },
    clear(): "ok" | "empty" | "failed" {
      try {
        if (!bad && ring.length === 0 && fileLines === 0) return "empty"; // nothing to delete: a repeated clear costs no write, no audit line, no broadcast
        // the empty rewrite FIRST: on failure nothing in memory moves (the retry lands on the next clear)
        if (rewriteActivity(dir, []) !== "ok") return failLog("clear"), "failed";
        ring.length = 0;
        newest = 0;
        fileLines = 0;
        bad = false; // the dir was writable again just now: refuse nothing further
        nextSeq = 1; // the head 0 resets every online cursor to 0, so the next event must count as ONE (a kept 501 would show "500" on the badge); the file is empty, so no seq is reused over a line
        for (const cb of [...subs]) {
          try { cb(newest); } catch { /* a listener never breaks the clear or the others */ }
        }
        return "ok";
      } catch {
        return failLog("clear"), "failed"; // never throws
      }
    },
    snapshot(): { events: readonly ActivityEvent[]; newest: number } {
      return { events: ring.slice(-ACTIVITY_LIST), newest };
    },
    onEvent(cb: (newest: number) => void): () => void {
      subs.add(cb);
      return () => { subs.delete(cb); }; // idempotent
    },
  };
}
