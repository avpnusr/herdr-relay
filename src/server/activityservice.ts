// lc65 A3a2: server-wide activity service. Same tree walk + 2 s cache + single-flight as feedservice;
// per pane foldTicks over all its files (current + retired); doubly-claimed files belong to nobody.
import { createHash } from "node:crypto";
import type { Hub } from "./hub.ts";
import type { ActivityScanner } from "./activityscan.ts";
import type { Tick } from "./activityparse.ts";
import { foldTicks } from "./activityfold.ts";
import type { ScanFile } from "./scancore.ts";
import { ACTIVITY_ANSWER_MAX, type ActivityItem } from "../shared/teamactivity.ts";
import { SCAN_SESSIONS_MAX } from "../shared/teamfeed.ts";

export type ActivityResult = { items: ActivityItem[]; version: string };
export interface ActivityService {
  /** cached answer younger than 2 s for this session, else undefined. NO scan, NO slot. */
  peek(session: string): ActivityResult | undefined;
  /** undefined = unknown session / zero readable files / over cap; single-flight; never rejects */
  get(session: string): Promise<ActivityResult | undefined>;
}

const ACTIVITY_CACHE_MS = 2000;
const ACTIVITY_CACHE_MAX = SCAN_SESSIONS_MAX;
const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
type CacheEntry = { at: number; result: ActivityResult };

export function createActivityService(o: {
  scanner: ActivityScanner;
  hub: Pick<Hub, "tree" | "agentSessionPath">;
  now: () => number;
}): ActivityService {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<ActivityResult | undefined>>();

  const store = (session: string, result: ActivityResult): void => {
    cache.delete(session);
    cache.set(session, { at: o.now(), result });
    while (cache.size > ACTIVITY_CACHE_MAX) cache.delete(cache.keys().next().value!);
  };

  return {
    peek(session) {
      const c = cache.get(session);
      if (c === undefined) return undefined;
      return o.now() - c.at < ACTIVITY_CACHE_MS ? c.result : undefined;
    },
    get(session) {
      const existing = inFlight.get(session);
      if (existing !== undefined) return existing;
      const fresh = cache.get(session);
      if (fresh !== undefined && o.now() - fresh.at < ACTIVITY_CACHE_MS) return Promise.resolve(fresh.result);
      const p = (async (): Promise<ActivityResult | undefined> => {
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
          // a fileKey claimed by two or more panes belongs to none of them
          const panesByKey = new Map<string, Set<string>>();
          for (const f of scan.files) {
            let set = panesByKey.get(f.fileKey);
            if (set === undefined) panesByKey.set(f.fileKey, set = new Set());
            set.add(f.pane);
          }
          const ticksByPane = new Map<string, Tick[]>();
          for (const f of scan.files) {
            if ((panesByKey.get(f.fileKey)?.size ?? 0) >= 2) continue;
            let ticks = ticksByPane.get(f.pane);
            if (ticks === undefined) ticksByPane.set(f.pane, ticks = []);
            for (const t of f.entries) ticks.push(t);
          }
          const items: ActivityItem[] = [];
          for (const pane of [...ticksByPane.keys()].sort(strCmp)) {
            items.push(foldTicks(pane, ticksByPane.get(pane) ?? [], now));
          }
          const json = JSON.stringify(items);
          if (json.length > ACTIVITY_ANSWER_MAX) {
            cache.delete(session);
            return undefined;
          }
          const version = createHash("sha256").update(json).digest("hex").slice(0, 16);
          const result: ActivityResult = { items, version };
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
