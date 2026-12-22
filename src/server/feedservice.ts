// lc64 F3b2: the server-wide team feed service. Per session: files() from the hub's tree
// (agent panes only), one scanner.scan, mergeFeed; 2 s cache, single-flight, never rejects.
import type { Hub } from "./hub.ts";
import type { FeedScanner, ScanFile } from "./feedscan.ts";
import { feedVersion, mergeFeed } from "./feedmerge.ts";
import { SCAN_SESSIONS_MAX, type FeedEntry, type PaneModel } from "../shared/teamfeed.ts";

export type FeedResult = { entries: FeedEntry[]; leadPane?: string; models?: PaneModel[]; version: string };
export interface FeedService {
  /** a cached answer younger than FEED_CACHE_MS for this session, else undefined. NO scan, NO slot. */
  peek(session: string): FeedResult | undefined;
  /** undefined = no feed for this session (unknown session or zero readable files). single-flight; never rejects */
  get(session: string): Promise<FeedResult | undefined>;
}

const FEED_CACHE_MS = 2000;
const FEED_CACHE_MAX = SCAN_SESSIONS_MAX;
const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type CacheEntry = { at: number; result: FeedResult };

export function createFeedService(o: {
  scanner: FeedScanner;
  hub: Pick<Hub, "tree" | "agentSessionPath">;
  now: () => number;
}): FeedService {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<FeedResult | undefined>>();

  const store = (session: string, result: FeedResult): void => {
    cache.delete(session);
    cache.set(session, { at: o.now(), result });
    while (cache.size > FEED_CACHE_MAX) cache.delete(cache.keys().next().value!);
  };

  return {
    peek(session) {
      const c = cache.get(session);
      if (c === undefined) return undefined;
      return o.now() - c.at < FEED_CACHE_MS ? c.result : undefined;
    },
    get(session) {
      const existing = inFlight.get(session);
      if (existing !== undefined) return existing;
      const fresh = cache.get(session);
      if (fresh !== undefined && o.now() - fresh.at < FEED_CACHE_MS) return Promise.resolve(fresh.result);
      const p = (async (): Promise<FeedResult | undefined> => {
        try {
          const tree = o.hub.tree(session);
          if (tree === undefined) {
            cache.delete(session);
            return undefined;
          }
          const paneIds = Object.keys(tree.panes).sort(strCmp);
          const files: ScanFile[] = [];
          for (const paneId of paneIds) {
            const node = tree.panes[paneId];
            if (node === undefined || node === null || typeof node !== "object" || node.agent === undefined) continue;
            const path = o.hub.agentSessionPath(session, paneId, tree.instance);
            if (path === undefined) continue;
            files.push({ pane: paneId, path });
          }
          const livePanes = new Set(paneIds);
          if (files.length === 0) {
            cache.delete(session);
            return undefined;
          }
          const now = o.now();
          const scan = await o.scanner.scan(session, files, livePanes, now);
          if (scan.files.length === 0) {
            cache.delete(session);
            return undefined;
          }
          const merged = mergeFeed(scan.files, tree, session, now);
          // on a partial scan drop unconfirmed (maybe sender file not read yet) and version the sent entries
          const entries = scan.budgetHit ? merged.entries.filter((e) => e.state !== "unconfirmed") : merged.entries;
          const version = scan.budgetHit ? feedVersion(scan.files, tree, session, merged.leadPane, entries, merged.models) : merged.version;
          const result: FeedResult = { ...merged, entries, version };
          if (scan.budgetHit) cache.delete(session); // a partial scan must be continued by the next request
          else store(session, result);
          return result;
        } catch {
          return undefined;
        }
      })().finally(() => {
        inFlight.delete(session);
      });
      inFlight.set(session, p);
      return p;
    },
  };
}
