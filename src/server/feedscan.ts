// lc65 A2a: the team-feed scanner is a thin instance of the generic scan core.
import type { FeedFile } from "./feedmerge.ts";
import type { ReadFromOpts, ThreadReader } from "./conversation.ts";
import { FEED_FIRST_READ_BYTES, FEED_MAX_ENTRIES, FEED_WINDOW_MS, LINE_MAX, type ThreadEntry } from "../shared/teamfeed.ts";
import { markerDelta, parseThread } from "./threadparse.ts";
import { createScanCore, type ScanFile } from "./scancore.ts";

export type { ScanFile };
export type ScanOut = FeedFile; // { pane, fileKey, entries } for mergeFeed
export type ScanResult = { files: ScanOut[]; budgetHit: boolean };
export interface FeedScanner {
  /** one scan: files of ONE herdr session, read one after another; livePanes = every pane id the session tree has now */
  scan(session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number): Promise<ScanResult>;
  stats(): { sessions: number; files: number }; // test hook: map sizes
}

export function createFeedScanner(o: {
  reader: ThreadReader; root: string; wrapSeam?: ReadFromOpts["wrapSeam"]; budget?: number; first?: number; chunk?: number;
  onFresh?: (len: number) => void; // TEST hook: fresh buffer length after each line
}): FeedScanner {
  const accept = (line: string): ThreadEntry[] => {
    if (!line.includes('"intercom_') || line.length > LINE_MAX) return []; // prefilter BEFORE any parse
    return parseThread([line]).filter((e) => e.k === "msg-in" || e.k === "msg-out");
  };
  // prefilter: only assistant and quota-guard lines are parsed for the pane's model [lc76]
  const mark = (line: string, seen: Readonly<Record<string, unknown>>) => (line.includes('"role":"assistant"') || line.includes('"quota-guard-home"') || line.includes('"type":"model_change"') ? markerDelta(line, seen.changeAt as number | undefined, seen.used) : undefined);
  return createScanCore<ThreadEntry>({
    ...o,
    first: o.first ?? FEED_FIRST_READ_BYTES,
    maxEntries: FEED_MAX_ENTRIES,
    windowMs: FEED_WINDOW_MS,
    accept,
    mark,
  });
}
