// The activity recorder (activity feed spec, T2): the quiet-log brakes. A held-back (quiet)
// row is logged at most once per brake key per 10 minutes and under ONE shared global budget
// (30 per minute, 200 per hour) - the A1 order: key check (read only) -> budget take ->
// store.append -> set the key ONLY when the append returned a seq. A pushed row is never
// braked. Nothing here touches the push cooldown or the push budget.
import type { ActivityDraft } from "../shared/activity.ts";
import { createBudget } from "./notify.ts";
import type { ActivityStore } from "./activitystore.ts";
import { createActivityStore } from "./activitystore.ts";

export type ActivityRecord = (d: ActivityDraft) => number | undefined;

const QUIET_KEY_MS = 10 * 60_000; // a flapping pane logs at most one held-back row per 10 minutes

export function createActivityRecorder(o: {
  store: Pick<ActivityStore, "append">;
  now(): number;
  audit(event: string, fields: Record<string, string | number>): void;
}): ActivityRecord {
  const now = o.now;
  const quietLogged = new Map<string, number>(); // brake key -> expiry
  const perMin = createBudget({ now, max: 30, windowMs: 60_000 });
  const perHour = createBudget({ now, max: 200, windowMs: 3_600_000 });
  const lastDrop = new Map<string, number>(); // why -> t of the last line (one per minute)

  const dropped = (why: string): void => {
    const t = now();
    if (t - (lastDrop.get(why) ?? -Infinity) < 60_000) return; // one activity_dropped line per minute per why
    lastDrop.set(why, t);
    try { o.audit("activity_dropped", { why }); } catch { /* a throwing sink never escapes the recorder */ } // a fixed word
  };

  const keyOf = (d: ActivityDraft): string => {
    if (d.kind === "usage") return `usage|${d.window}`;
    if (d.kind === "git_unverified" || d.kind === "git_tamper") return `git|${d.session}|${d.kind}`; // [T9-fix2 M1e] the git kinds carry no pane
    const r = d as { session: string; pane: string; kind: string }; // the Omit-distributed union does not narrow; only blocked|finished remain here
    return `${r.session}|${r.pane}|${r.kind}`;
  };

  return (d: ActivityDraft): number | undefined => {
    if (d.outcome === "pushed") return o.store.append(d); // a delivered alert is never braked
    const key = keyOf(d);
    const t = now();
    for (const [k, exp] of quietLogged) if (t >= exp) quietLogged.delete(k); // prune on access: never unbounded
    if ((quietLogged.get(key) ?? 0) > t) return dropped("key"), undefined; // (1) the key check, read only
    if (!perMin.take()) return dropped("budget"), undefined; // (2) the shared budget, minute window first
    if (!perHour.take()) return dropped("budget"), undefined;
    const seq = o.store.append(d); // (3) the append
    if (seq !== undefined) quietLogged.set(key, t + QUIET_KEY_MS); // (4) the key is set ONLY on success
    return seq;
  };
}

/** THE wiring: main.ts and http-fixture.ts both call this - one store + one recorder per home. */
export function activityFor(home: string, audit: { log(event: string, fields?: Record<string, string | number>): void }, now?: () => number): { store: ActivityStore; record: ActivityRecord } {
  const store = createActivityStore({ home, now, log: (event, fields) => audit.log(event, fields) });
  const record = createActivityRecorder({ store, now: now ?? Date.now, audit: (event, fields) => audit.log(event, fields) });
  return { store, record };
}
