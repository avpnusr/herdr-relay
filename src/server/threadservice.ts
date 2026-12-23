// lc64 F2c: the server-wide pane.thread result service: single-flight per path, a 1 s
// cache keyed by FILE PATH, bounded entries/bytes and a hash version of the reader key.
import { createHash } from "node:crypto";
import { parseMarkers, parseThread } from "./threadparse.ts";
import { THREAD_ANSWER_MAX, THREAD_ENTRIES, THREAD_PAGE_TAIL_BYTES, THREAD_PARSER_VERSION, THREAD_TAIL_BYTES, type ThreadEntry, type ThreadHome, type ThreadSwitch, type ThreadUsed } from "../shared/teamfeed.ts";
import type { ThreadReader } from "./conversation.ts";

export type ThreadResult = { ok: true; entries: ThreadEntry[]; more: boolean; version: string; used?: ThreadUsed; home?: ThreadHome; switches?: ThreadSwitch[]; switchesPartial?: true };
export interface ThreadService {
  /** a cached result younger than THREAD_CACHE_MS for this path, else undefined. NO read, NO slot. */
  peek(path: string): ThreadResult | undefined;
  /** single-flight per path; never rejects */
  get(path: string): Promise<ThreadResult | { ok: false }>;
  /** the entries directly before `before` (skipping `skip` entries that share that at); never rejects, no cache */
  page(path: string, before: number, skip: number): Promise<{ ok: true; entries: ThreadEntry[]; more: boolean } | { ok: false }>;
}

const THREAD_CACHE_MS = 1000;
const THREAD_CACHE_MAX = 16;
const OVERHEAD = 200;
const sizeOf = (e: ThreadEntry): number => Buffer.byteLength(JSON.stringify(e)) + OVERHEAD;

type CacheEntry = { key: string; at: number; result: ThreadResult };

export function createThreadService(o: { reader: ThreadReader; root: string; now: () => number }): ThreadService {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<ThreadResult | { ok: false }>>();

  const store = (path: string, key: string, result: ThreadResult): void => {
    cache.delete(path);
    cache.set(path, { key, at: o.now(), result });
    while (cache.size > THREAD_CACHE_MAX) cache.delete(cache.keys().next().value!);
  };

  return {
    peek(path) {
      const c = cache.get(path);
      if (c === undefined) return undefined;
      return o.now() - c.at < THREAD_CACHE_MS ? c.result : undefined;
    },
    get(path) {
      const existing = inFlight.get(path);
      if (existing !== undefined) return existing;
      const fresh = cache.get(path);
      if (fresh !== undefined && o.now() - fresh.at < THREAD_CACHE_MS) return Promise.resolve(fresh.result);
      const p = (async (): Promise<ThreadResult | { ok: false }> => {
        try {
          const cached = cache.get(path);
          const r = await o.reader.tail(path, o.root, THREAD_TAIL_BYTES, cached?.key);
          if (!r.ok) {
            cache.delete(path);
            return { ok: false };
          }
          if (r.unchanged) {
            if (cached === undefined) return { ok: false };
            cached.at = o.now();
            return cached.result;
          }
          const parsed = parseThread(r.lines);
          const markers = parseMarkers(r.lines, r.cut);
          const kept: ThreadEntry[] = parsed.length > THREAD_ENTRIES ? parsed.slice(parsed.length - THREAD_ENTRIES) : parsed.slice();
          let total = 0;
          for (const e of kept) total += sizeOf(e);
          while (kept.length > 0 && total > THREAD_ANSWER_MAX) {
            const dropped = kept.shift()!;
            total -= sizeOf(dropped);
          }
          const more = r.cut || parsed.length > kept.length;
          const switchesPartial = markers.switchesPartial === true || r.cut === true;
          const markerObj: { used: ThreadUsed | null; home: ThreadHome | null; switches?: ThreadSwitch[]; switchesPartial?: true } = {
            used: markers.used ?? null, home: markers.home ?? null,
          };
          if (markers.switches !== undefined) markerObj.switches = markers.switches;
          if (switchesPartial) markerObj.switchesPartial = true; // [lc89-s1] older history was not read or the 10 newest are a cut
          const markerHash = JSON.stringify(markerObj);
          const version = createHash("sha256").update(`${THREAD_PARSER_VERSION}|${JSON.stringify(kept)}|${more}|${markerHash}`).digest("hex").slice(0, 32);
          const result: ThreadResult = { ok: true, entries: kept, more, version };
          if (markers.used !== undefined) result.used = markers.used;
          if (markers.home !== undefined) result.home = markers.home;
          if (markers.switches !== undefined) result.switches = markers.switches;
          if (switchesPartial) result.switchesPartial = true;
          store(path, r.key, result);
          return result;
        } catch {
          return { ok: false };
        }
      })().finally(() => {
        inFlight.delete(path);
      });
      inFlight.set(path, p);
      return p;
    },
    async page(path, before, skip) {
      try {
        const r = await o.reader.tail(path, o.root, THREAD_PAGE_TAIL_BYTES);
        if (!r.ok || r.unchanged === true) return { ok: false };
        const parsed = parseThread(r.lines);
        let i = -1;
        for (let n = parsed.length - 1; n >= 0; n--) if (parsed[n]!.at === before) { i = n; break; }
        const end = i + 1 - skip;
        if (i === -1 || end <= 0) return { ok: true, entries: [], more: false };
        const kept = parsed.slice(Math.max(0, end - THREAD_ENTRIES), end);
        let total = 0;
        for (const e of kept) total += sizeOf(e);
        while (kept.length > 0 && total > THREAD_ANSWER_MAX) total -= sizeOf(kept.shift()!);
        const more = r.cut || kept[0] !== parsed[0];
        return { ok: true, entries: kept, more };
      } catch {
        return { ok: false };
      }
    },
  };
}
