// [lc54 B6] The timeline service: ONE scanner over the pi sessions root + the PURE answer
// builder (B5b), behind get(range). Never rejects and alerts() throwing is caught - the ws
// surface only adds the 4/s window and the wire spread on top.
import { realReadSeams, type ReadSeams } from "./pisessionread.ts";
import { createTimelineScanner, type ScanSnapshot } from "./worktimeline.ts";
import { buildAnswer, type Rows } from "./timelineanswer.ts";
import type { TimelineAnswer, TimelineRange } from "../shared/timeline.ts";

export interface TimelineServiceDeps {
  root: string; // the pi sessions root
  alerts: () => ReadonlyArray<{ kind: string; ts: number; session?: string }>; // the activity rows
  now?: () => number;
  seams?: ReadSeams;
  /** test hook: the pure builder (default buildAnswer) */
  build?: (snap: ScanSnapshot, range: TimelineRange, now: number, rows: Rows) => TimelineAnswer;
}

export const WARM_READING_MS = 5_100; // just past the scanner's 5 s cache: the next round of a cold read
export const WARM_IDLE_MS = 60_000; // caught up: only the appended bytes are read

export function createTimelineService(o: TimelineServiceDeps): { get(range: TimelineRange): Promise<TimelineAnswer>; warm(idleMs?: number, readingMs?: number): () => void } {
  const scanner = createTimelineScanner({ root: o.root, ...(o.seams !== undefined ? { seams: o.seams } : {}), ...(o.now !== undefined ? { now: o.now } : {}) });
  const now = o.now ?? Date.now;
  const build = o.build ?? buildAnswer;
  const safeAlerts = (): Rows => {
    try {
      return o.alerts() ?? [];
    } catch {
      return []; // a failing activity store yields no marks, never a failed ask
    }
  };
  const memo = new Map<TimelineRange, { at: number; answer: TimelineAnswer }>(); // keyed by range, valid while the snapshot is (B7.9b)
  return {
    // The first click must not pay the cold read: scan at once, keep scanning until caught up, then
    // follow the appended bytes. Returns the stop function. Nothing is built, only the scanner's memory fills.
    warm(idleMs = WARM_IDLE_MS, readingMs = WARM_READING_MS): () => void {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async (): Promise<void> => {
        let reading = false;
        try { reading = (await scanner.scan()).reading; } catch { /* the scanner never throws; defence in depth */ }
        if (stopped) return;
        timer = setTimeout(() => { void tick(); }, reading ? readingMs : idleMs);
        timer.unref(); // never holds the process open
      };
      void tick();
      return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
    },
    async get(range: TimelineRange): Promise<TimelineAnswer> {
      try {
        const snap = await scanner.scan(); // the scanner never throws by contract; this is defence in depth
        const m = memo.get(range);
        if (m !== undefined && m.at === snap.at) return m.answer; // the scanner's 5 s cache returned the SAME snapshot
        // alerts are read at BUILD time, so markers refresh with each scan (at most every 5 s) -
        // but only when the snapshot changed; within one snapshot the marks are frozen (B7.9c)
        const answer = build(snap, range, now(), safeAlerts());
        memo.set(range, { at: snap.at, answer });
        return answer;
      } catch {
        return { from: now(), to: now(), partial: true, reading: false, skipped: 0, lanes: [], links: [] };
      }
    },
  };
}
