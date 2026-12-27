// Snooze and quiet hours (snooze spec), the client half: the two server settings every device shares, the indicator chip's text and the timer that ends it. The values are registered
// pending settings (`snooze`, `quietHours`): pushes and errors reach them, and a change is sent through the same send / confirm / revert flow with its OWN status line. The rows that
// change them come with the Settings rows; memory only, no browser storage.
import type { AlertDelayId } from "../../src/shared/settings.ts";
import { DEFAULT_QUIET, DEFAULT_SNOOZE, QUIET_MAX_MIN, quietReason, type QuietHours, type Snooze } from "../../src/shared/quiet.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import { signal, type Signal } from "./store.ts";

export const snoozePending = createPending<Snooze>({
  key: "snooze", noun: "the snooze", initial: DEFAULT_SNOOZE,
  encode: (v) => ({ t: "settings.put", key: "snooze", value: { until: v.until } }),
  equal: (a, b) => a.until === b.until,
});
export const quietPending = createPending<QuietHours>({
  key: "quietHours", noun: "the quiet hours", initial: DEFAULT_QUIET,
  encode: (v) => ({ t: "settings.put", key: "quietHours", value: { on: v.on, from: v.from, to: v.to, tz: v.tz } }),
  equal: (a, b) => a.on === b.on && a.from === b.from && a.to === b.to && a.tz === b.tz,
  onReset: (lost) => { if (!lost) { qDraft = undefined; quietForm.set(undefined); quietProblemText.set(undefined); } }, // logout: the half-typed window goes with the login
});

/** The shown snooze and quiet hours: the defaults (no snooze, quiet hours off) until the first `settings` push. */
export const snooze: Signal<Snooze> = snoozePending.value;
export const quietHours: Signal<QuietHours> = quietPending.value;
export const snoozeStatus: Signal<PendingStatus> = snoozePending.status;
export const quietStatus: Signal<PendingStatus> = quietPending.status;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const two = (n: number): string => String(n).padStart(2, "0");
const sameLocalDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** The persistent indicator: a standing snooze (wins) as `Alerts snoozed until HH:MM` in the DEVICE's local 24 h time (with the short weekday when `until` is not on the same local day), else `Quiet hours now`. */
export function alertChip(s: { snooze: Snooze; quietHours: QuietHours }, nowMs: number): { kind: "snoozed" | "quiet"; text: string } | undefined {
  if (s.snooze.until > nowMs) {
    const end = new Date(s.snooze.until);
    const day = sameLocalDay(end, new Date(nowMs)) ? "" : `${DAYS[end.getDay()]} `;
    return { kind: "snoozed", text: `Alerts snoozed until ${day}${two(end.getHours())}:${two(end.getMinutes())}` };
  }
  return quietReason(s, nowMs) === "quiet" ? { kind: "quiet", text: "Quiet hours now" } : undefined;
}

/** The ms until a standing snooze ends (so the chip can disappear by itself on every device), or undefined for none or an ended one. */
export const msUntilSnoozeEnds = (s: Snooze, nowMs: number): number | undefined => (s.until > nowMs ? s.until - nowMs : undefined);

// ---- the Settings rows ----
const HOUR_MS = 3_600_000;
export const QUIET_DEBOUNCE_MS = 600;
export const QUIET_TOO_LONG = "At most 16 hours.";

/** The next local `hour:00:00.000` STRICTLY after `nowMs` (exactly 07:00:00.000 gives tomorrow's). Local calendar arithmetic, so a DST night still lands on a local 07:00. */
export function nextLocalHour(nowMs: number, hour: number): number {
  const d = new Date(nowMs);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= nowMs) { d.setDate(d.getDate() + 1); d.setHours(hour, 0, 0, 0); }
  return d.getTime();
}

/** Which button a standing snooze belongs to: `morning` (a local 07:00:00.000), `hour` (at most an hour left), else `custom`; none for an expired or zero snooze. */
export function snoozeKind(until: number, nowMs: number): "morning" | "hour" | "custom" | undefined {
  if (!(until > nowMs)) return undefined;
  const d = new Date(until);
  if (d.getHours() === 7 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0) return "morning";
  return until - nowMs <= HOUR_MS ? "hour" : "custom";
}

/** One save with no change would never be answered (the server stores nothing and broadcasts nothing): such a send is skipped. */
const changed = <T>(p: { pendingValue(): T | undefined; confirmed(): T }, eq: (a: T, b: T) => boolean, v: T): boolean => !eq(p.pendingValue() ?? p.confirmed(), v);
const sameSnooze = (a: Snooze, b: Snooze): boolean => a.until === b.until;

/** Every repeated put goes through `changed`: an equal value would be answered with nothing (the server stores and broadcasts nothing) and the line would end as `Not confirmed`. */
const saveSnooze = (v: Snooze): void => { if (changed(snoozePending, sameSnooze, v)) snoozePending.save(v); };
export function snoozeHour(): void { saveSnooze({ until: Date.now() + HOUR_MS }); }
export function snoozeMorning(): void { saveSnooze({ until: nextLocalHour(Date.now(), 7) }); }
export function cancelSnooze(): void { saveSnooze({ until: 0 }); }

export function timeToMinutes(hhmm: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (m === null) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : undefined;
}
export const minutesToTime = (m: number): string => `${two(Math.floor(m / 60))}:${two(m % 60)}`;

/** The window's length problem, or undefined (`from === to` is no window and fine). */
export const quietProblem = (from: number, to: number): string | undefined => ((to - from + 1440) % 1440 > QUIET_MAX_MIN ? QUIET_TOO_LONG : undefined);

/** The device's IANA zone: the quiet window is saved in the zone of the device that set it. */
export function deviceTz(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

/** The time inputs while a debounced change is waiting (undefined = show the shown quiet hours); the length problem of that window. */
export const quietForm: Signal<{ from: number; to: number } | undefined> = signal<{ from: number; to: number } | undefined>(undefined);
export const quietProblemText: Signal<string | undefined> = signal<string | undefined>(undefined);
let qDraft: QuietHours | undefined;

const sameQuiet = (a: QuietHours, b: QuietHours): boolean => a.on === b.on && a.from === b.from && a.to === b.to && a.tz === b.tz;

export function setQuietOn(on: boolean): void {
  const next = { ...(qDraft ?? quietHours.get()), on, tz: deviceTz() };
  if (quietProblem(next.from, next.to) !== undefined) { quietProblemText.set(QUIET_TOO_LONG); return; }
  qDraft = undefined;
  quietForm.set(undefined);
  quietPending.cancelScheduled();
  if (changed(quietPending, sameQuiet, next)) quietPending.save(next);
}

/** A time input changed: parsed, validated, sent after 600 ms of quiet (one message for a burst); an unparsable value is ignored, a window over 16 h sends nothing. */
export function setQuietTime(which: "from" | "to", hhmm: string): void {
  const m = timeToMinutes(hhmm);
  if (m === undefined) return;
  qDraft = { ...(qDraft ?? quietHours.get()), [which]: m, tz: deviceTz() };
  quietForm.set({ from: qDraft.from, to: qDraft.to });
  const problem = quietProblem(qDraft.from, qDraft.to);
  quietProblemText.set(problem);
  if (problem !== undefined) { quietPending.cancelScheduled(); return; }
  quietPending.schedule(() => {
    const v = qDraft;
    qDraft = undefined;
    quietForm.set(undefined);
    return v !== undefined && changed(quietPending, sameQuiet, v) ? v : undefined;
  }, QUIET_DEBOUNCE_MS);
}

/** The state sentences of the two rows (from the shown values). */
export function snoozeState(s: Snooze, nowMs: number): string {
  const c = alertChip({ snooze: s, quietHours: { ...DEFAULT_QUIET, on: false } }, nowMs);
  return c === undefined ? "Alerts are not snoozed." : `${c.text}.`;
}
export const quietState = (q: QuietHours): string => (q.on ? `Quiet hours are on: ${minutesToTime(q.from)} to ${minutesToTime(q.to)}.` : "Quiet hours are off.");

/** What the server would do with the lead's next alert [lc89]: a blocked lead at once, a finish after the delay; quiet is judged when it would be sent, and drops the alert. */
export function alertPreview(s: { snooze: Snooze; quietHours: QuietHours }, delay: AlertDelayId, nowMs: number): string[] {
  const line = (when: string, minutes: number): string => {
    const why = quietReason(s, nowMs + minutes * 60_000); // "0" is the server's 3 s debounce
    const what = why === "snoozed" ? "no alert, alerts are snoozed" : why === "quiet" ? "no alert, that is inside quiet hours" : `an alert ${minutes === 0 ? "right away" : `after ${minutes} min`}`;
    return `${when}: ${what}.`;
  };
  return [line("Lead is blocked on an approval now", 0), line("Lead finishes now and no worker is working", Number(delay))];
}
