// [w114e39fb-b12] design 5.5: one set of limits for the whole process, counted by REST and `/mcp` alike, and
// the cap on denial lines. Per integration and for all of them together (A37: the short all-clients limits
// answer 60 s).
import {
  DOWNLOADS_ALL_MAX, DOWNLOADS_CLIENT_MAX, IN_FLIGHT_ALL_MAX, IN_FLIGHT_CLIENT_MAX, REQUEST_BODY_READS_MAX,
  REQUESTS_ALL_PER_MINUTE, REQUESTS_ALL_PER_SECOND, REQUESTS_CLIENT_PER_MINUTE, REQUESTS_CLIENT_PER_SECOND,
} from "../../shared/agentapi.ts";

const SHORT_LIMIT_RETRY_SECONDS = 60;
const INTEGRATION_RE = /^int_[A-Za-z0-9_-]{22}$/;

/** A place taken: call to give it back (once). A number: the seconds to wait. */
export type Place = (() => void) | number;

interface Bucket { sec: number[]; min: number[] }
/** Also drops entries from the future: after a clock set back they would count until it caught up. */
const prune = (arr: number[], now: number, ms: number): void => {
  let n = 0;
  for (const t of arr) if (t > now - ms && t <= now) arr[n++] = t;
  arr.length = n;
};

function places(clientMax: number, allMax: number): (integration: string) => Place {
  const held = new Map<string, number>();
  let all = 0;
  return (integration) => {
    const own = held.get(integration) ?? 0;
    if (own >= clientMax) return 1;
    if (all >= allMax) return SHORT_LIMIT_RETRY_SECONDS;
    held.set(integration, own + 1);
    all++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      all--;
      const left = (held.get(integration) ?? 1) - 1;
      if (left <= 0) held.delete(integration); else held.set(integration, left);
    };
  };
}

export function createLimits() {
  const buckets = new Map<string, Bucket>();
  const global: Bucket = { sec: [], min: [] };
  let bodies = 0;
  const deniedSecond = new Map<string, number>();
  const deniedTimes = new Map<string, number[]>();
  return {
    /** Counts one request (a tool call is one); the seconds to wait when there is no room. */
    take(integration: string, now: number): number | undefined {
      let b = buckets.get(integration);
      if (b === undefined) { b = { sec: [], min: [] }; buckets.set(integration, b); }
      prune(b.sec, now, 1_000); prune(b.min, now, 60_000);
      prune(global.sec, now, 1_000); prune(global.min, now, 60_000);
      if (b.sec.length >= REQUESTS_CLIENT_PER_SECOND) return Math.max(1, Math.ceil((b.sec[0]! + 1_000 - now) / 1000));
      if (b.min.length >= REQUESTS_CLIENT_PER_MINUTE) return Math.max(1, Math.ceil((b.min[0]! + 60_000 - now) / 1000));
      if (global.sec.length >= REQUESTS_ALL_PER_SECOND || global.min.length >= REQUESTS_ALL_PER_MINUTE) {
        return SHORT_LIMIT_RETRY_SECONDS;
      }
      b.sec.push(now); b.min.push(now); global.sec.push(now); global.min.push(now);
      return undefined;
    },
    /** A request in flight. */
    enter: places(IN_FLIGHT_CLIENT_MAX, IN_FLIGHT_ALL_MAX),
    /** A released file being sent. */
    download: places(DOWNLOADS_CLIENT_MAX, DOWNLOADS_ALL_MAX),
    /** A request body being read; nothing when eight are. */
    readBody(): (() => void) | undefined {
      if (bodies >= REQUEST_BODY_READS_MAX) return undefined;
      bodies++;
      let released = false;
      return () => { if (!released) { released = true; bodies--; } };
    },
    /** Whether one more `auth_denied` line may be written: one a second, twenty an hour per integration. */
    mayDeny(integration: string | undefined, now: number): boolean {
      const key = integration !== undefined && INTEGRATION_RE.test(integration) ? integration : "unknown";
      const second = Math.floor(now / 1000);
      if (deniedSecond.get(key) === second) return false;
      deniedSecond.set(key, second);
      const times = (deniedTimes.get(key) ?? []).filter((t) => now - t < 3_600_000 && t <= now);
      deniedTimes.set(key, times);
      if (times.length >= 20) return false;
      times.push(now);
      return true;
    },
  };
}
export type Limits = ReturnType<typeof createLimits>;
