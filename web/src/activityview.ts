// The pure model of the Activity view (activity feed spec rev 2): events -> day groups of rows, the "New" divider, the fixed texts. Every string comes from the fixed vocabulary
// (shared/activity.ts) or is a validated session name; a link is built only after the ids pass their rules AGAIN (a hand-made event is not trusted).
import { dividerAfter, eventText, groupByDay, outcomeTag, type ActivityEvent, type LocalDay } from "../../src/shared/activity.ts";
import { isSessionName, isTabId } from "../../src/server/ids.ts";
import { tabHref } from "./route.ts";

export interface ActivityRow { seq: number; time: string; text: string; outcome: ActivityEvent["outcome"]; session?: string; tag?: string; href?: string }
export interface ActivityModel { days: { label: string; rows: ActivityRow[] }[]; dividerAfterSeq?: number }

const pad = (n: number): string => String(n).padStart(2, "0");
const defaultLocal = (ts: number): LocalDay => { const d = new Date(ts); return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), hh: d.getHours(), mm: d.getMinutes() }; };

/** Rows newest first inside each day (newest day first); the divider sits after the OLDEST new event (undefined when all or none are new). `local` is injectable for tests. */
export function activityModel(eventsAsc: readonly ActivityEvent[], seenUpTo: number, nowMs: number, local: (ts: number) => LocalDay = defaultLocal): ActivityModel {
  const days = groupByDay(eventsAsc, nowMs, local).map((g) => ({
    label: g.label,
    rows: g.events.map((e): ActivityRow => {
      const l = local(e.ts);
      const tag = outcomeTag(e.outcome);
      const row: ActivityRow = { seq: e.seq, time: `${pad(l.hh)}:${pad(l.mm)}`, text: eventText(e), outcome: e.outcome };
      if (e.kind !== "usage") {
        row.session = e.session;
        if ((e.kind === "blocked" || e.kind === "finished") && isSessionName(e.session) && isTabId(e.tab)) row.href = tabHref(e.session, e.tab); // [T9-fix2 M1e] the git kinds carry no tab
      }
      if (tag !== undefined) row.tag = tag;
      return row;
    }),
  }));
  const divider = dividerAfter([...eventsAsc].reverse(), seenUpTo);
  return { days, ...(divider !== undefined ? { dividerAfterSeq: divider } : {}) };
}

export const EMPTY_TEXT = "Nothing yet. Alerts, including the ones held back by snooze, appear here.";
export const EMPTY_TEXT_NO_PUSH = `${EMPTY_TEXT} (Needs push to be set up.)`;
/** The empty-state text: it mentions push ONLY when the server says push is not set up. */
export const emptyText = (pushState: string): string => (pushState === "unavailable" ? EMPTY_TEXT_NO_PUSH : EMPTY_TEXT);

export const activityLabel = (n: number): string => (Number.isInteger(n) && n > 0 ? `activity, ${n} new` : "activity");
export const drawerLabel = (n: number): string => (Number.isInteger(n) && n > 0 ? `Sessions and agents, ${n} new in activity` : "Sessions and agents");
