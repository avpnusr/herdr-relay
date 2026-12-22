// lc65 A2b: activity scanner is a thin instance of the generic scan core (ticks, 24 h, 4000).
import type { ReadFromOpts, ThreadReader } from "./conversation.ts";
import type { Tick } from "./activityparse.ts";
import { isTickLine, ticksOf } from "./activityparse.ts";
import { createScanCore, type ScanFile, type ScanResultOf } from "./scancore.ts";
import { ACTIVITY_MAX_TICKS, ACTIVITY_WINDOW_MS } from "../shared/teamactivity.ts";
import { FEED_FIRST_READ_BYTES } from "../shared/teamfeed.ts";

export interface ActivityScanner {
  scan(session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number): Promise<ScanResultOf<Tick>>;
  stats(): { sessions: number; files: number };
}

export function createActivityScanner(o: {
  reader: ThreadReader; root: string; wrapSeam?: ReadFromOpts["wrapSeam"]; budget?: number; first?: number; chunk?: number;
  onFresh?: (len: number) => void; // TEST hook: fresh buffer length after each line
}): ActivityScanner {
  return createScanCore<Tick>({
    ...o,
    first: o.first ?? FEED_FIRST_READ_BYTES,
    maxEntries: ACTIVITY_MAX_TICKS,
    windowMs: ACTIVITY_WINDOW_MS,
    accept: (line) => (isTickLine(line) ? ticksOf([line]) : []),
  });
}
