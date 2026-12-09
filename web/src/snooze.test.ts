process.env.TZ = "Europe/Berlin"; // the chip speaks the DEVICE's local time
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_QUIET } from "../../src/shared/quiet.ts";
import { pendings } from "./pendingsetting.ts";
import "./settingsstore.ts"; // registers the settings hooks (the app imports it in Shell.tsx)
import { pushSettings } from "./settingstest.ts";
import {
  alertChip, cancelSnooze, deviceTz, minutesToTime, msUntilSnoozeEnds, nextLocalHour, quietForm, quietHours, quietProblem, quietProblemText, QUIET_DEBOUNCE_MS, quietStatus, quietState, setQuietOn, setQuietTime, snooze,
  snoozeHour, snoozeKind, snoozeMorning, snoozeState, snoozeStatus, timeToMinutes,
} from "./snooze.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";
import type { ClientMsg } from "../../src/shared/protocol.ts";

let sent: ClientMsg[];
let online: boolean;
let atSend: string[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  atSend = [];
  online = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { atSend.push(`${snoozeStatus.get().kind}/${quietStatus.get().kind}`); sent.push(m); return online; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });
const puts = (key: string) => sent.filter((m) => m.t === "settings.put" && (m as unknown as { key: string }).key === key).map((m) => (m as unknown as { value: unknown }).value);
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime(); // LOCAL (Europe/Berlin)
const none = { until: 0 };
const GOOD_QUIET = { on: true, from: 60, to: 120, tz: "UTC" };
const qh = (over: Partial<typeof DEFAULT_QUIET> = {}) => ({ ...DEFAULT_QUIET, on: true, tz: "Europe/Berlin", ...over });

test("the test runs in Europe/Berlin (the DST cases below depend on it)", () => {
  assert.equal(new Date(2026, 5, 10, 12).getTimezoneOffset(), -120);
  assert.equal(new Date(2026, 0, 10, 12).getTimezoneOffset(), -60);
});

test("alertChip: a snooze ending the same local day shows the local 24 h time without a weekday", () => {
  const now = at(2026, 6, 10, 20, 15);
  assert.deepEqual(alertChip({ snooze: { until: at(2026, 6, 10, 22, 5) }, quietHours: DEFAULT_QUIET }, now), { kind: "snoozed", text: "Alerts snoozed until 22:05" });
});

test("alertChip: a snooze ending the next local day adds the short weekday", () => {
  const now = at(2026, 6, 10, 20, 15); // a Wednesday
  assert.deepEqual(alertChip({ snooze: { until: at(2026, 6, 11, 7) }, quietHours: DEFAULT_QUIET }, now), { kind: "snoozed", text: "Alerts snoozed until Thu 07:00" });
  assert.equal(alertChip({ snooze: { until: at(2026, 6, 14, 9, 30) }, quietHours: DEFAULT_QUIET }, now)?.text, "Alerts snoozed until Sun 09:30");
});

test("alertChip: an expired or zero snooze shows nothing", () => {
  const now = at(2026, 6, 10, 12);
  assert.equal(alertChip({ snooze: { until: now }, quietHours: DEFAULT_QUIET }, now), undefined);
  assert.equal(alertChip({ snooze: { until: now - 1 }, quietHours: DEFAULT_QUIET }, now), undefined);
  assert.equal(alertChip({ snooze: none, quietHours: DEFAULT_QUIET }, now), undefined);
});

test("alertChip: quiet hours inside, outside and wrapping; off shows nothing", () => {
  const night = Date.parse("2026-06-10T21:30:00Z"); // 23:30 in Berlin
  const noon = Date.parse("2026-06-10T10:00:00Z"); // 12:00
  const early = Date.parse("2026-06-10T03:00:00Z"); // 05:00: the wrapped part of 22:00-07:00
  assert.deepEqual(alertChip({ snooze: none, quietHours: qh() }, night), { kind: "quiet", text: "Quiet hours now" });
  assert.deepEqual(alertChip({ snooze: none, quietHours: qh() }, early), { kind: "quiet", text: "Quiet hours now" });
  assert.equal(alertChip({ snooze: none, quietHours: qh() }, noon), undefined);
  assert.equal(alertChip({ snooze: none, quietHours: qh({ on: false }) }, night), undefined);
  assert.equal(alertChip({ snooze: none, quietHours: qh({ from: 600, to: 600 }) }, night), undefined, "from === to: no window");
});

test("alertChip: the snooze beats the quiet window", () => {
  const night = Date.parse("2026-06-10T21:30:00Z");
  const c = alertChip({ snooze: { until: night + 3_600_000 }, quietHours: qh() }, night);
  assert.equal(c?.kind, "snoozed");
});

test("msUntilSnoozeEnds: none for 0 or the past, the remaining ms otherwise", () => {
  assert.equal(msUntilSnoozeEnds(none, 1000), undefined);
  assert.equal(msUntilSnoozeEnds({ until: 1000 }, 1000), undefined);
  assert.equal(msUntilSnoozeEnds({ until: 500 }, 1000), undefined);
  assert.equal(msUntilSnoozeEnds({ until: 61_000 }, 1000), 60_000);
});

test("registered as pendings `snooze` and `quietHours`; the defaults until the first push", () => {
  assert.ok(pendings.has("snooze") && pendings.has("quietHours"));
  assert.deepEqual(snooze.get(), { until: 0 });
  assert.deepEqual(quietHours.get(), DEFAULT_QUIET);
});

test("a push with a snooze sets it and one with until 0 clears it; non-integers and negatives arrive as until 0", () => {
  const until = Date.now() + 3_600_000;
  pushSettings({ snooze: { until } });
  assert.deepEqual(snooze.get(), { until });
  pushSettings({ snooze: { until: 0 } });
  assert.deepEqual(snooze.get(), { until: 0 });
  for (const odd of [1.5, -5, Number.MAX_SAFE_INTEGER + 2]) {
    pushSettings({ snooze: { until } });
    pushSettings({ snooze: { until: odd } });
    assert.deepEqual(snooze.get(), { until: 0 }, String(odd));
  }
});

// m1 (review): the client trusts the SERVER's snooze. validSnooze would turn a value its own clock calls past (or more than 7 d ahead) into 0 and hide a real snooze while
// alerts are muted; so a pushed positive integer is kept as it is, and whether it has ended is alertChip's / msUntilSnoozeEnds' business (the chip hides itself by the device clock).
const T = Date.parse("2026-12-05T20:00:00Z");
const withClock = (nowMs: number, f: () => void) => { mock.timers.reset(); mock.timers.enable({ apis: ["setTimeout", "Date"], now: nowMs }); f(); };

test("m1: a device clock AHEAD of the server (past `until` by its own clock) keeps the pushed VALUE; the chip then hides by itself (the clock says it has ended)", () => {
  withClock(T + 3_600_000, () => {
    pushSettings({ snooze: { until: T } });
    assert.deepEqual(snooze.get(), { until: T }, "the server's value is kept");
    assert.equal(alertChip({ snooze: snooze.get(), quietHours: DEFAULT_QUIET }, Date.now()), undefined, "ended by the device clock");
    assert.equal(msUntilSnoozeEnds(snooze.get(), Date.now()), undefined);
  });
});

test("m1: a device clock BEHIND by days (the snooze is more than 7 d ahead by its clock) keeps the value and shows the chip", () => {
  withClock(T - 10 * 24 * 3_600_000, () => {
    pushSettings({ snooze: { until: T } });
    assert.deepEqual(snooze.get(), { until: T });
    const c = alertChip({ snooze: snooze.get(), quietHours: DEFAULT_QUIET }, Date.now());
    assert.equal(c?.kind, "snoozed");
    assert.ok((msUntilSnoozeEnds(snooze.get(), Date.now()) ?? 0) > 9 * 24 * 3_600_000, "a timer is armed for the real end");
  });
});

test("m1: an ordinary snooze is unaffected, and a push of until 0 still clears", () => {
  withClock(T, () => {
    pushSettings({ snooze: { until: T + 3_600_000 } });
    assert.equal(alertChip({ snooze: snooze.get(), quietHours: DEFAULT_QUIET }, Date.now())?.kind, "snoozed");
    pushSettings({ snooze: { until: 0 } });
    assert.equal(alertChip({ snooze: snooze.get(), quietHours: DEFAULT_QUIET }, Date.now()), undefined);
  });
});

test("m1: the pending save flow still matches the server's answer even when the clocks differ", () => {
  withClock(T, () => {
    snoozeHour();
    const m = puts("snooze")[0] as { until: number };
    withClock(m.until + 5 * 3_600_000, () => {
      pushSettings({ snooze: m });
      assert.deepEqual(snoozeStatus.get(), { kind: "saved", text: "Saved" });
      assert.deepEqual(snooze.get(), m);
    });
  });
});

test("an invalid snooze or quiet-hours push is ignored", () => {
  const until = Date.now() + 3_600_000;
  pushSettings({ snooze: { until }, quietHours: GOOD_QUIET });
  for (const bad of [{ until: "x" }, {}, { until, x: 1 }, null, 5, []]) { pushSettings({ snooze: bad, quietHours: GOOD_QUIET }); assert.deepEqual(snooze.get(), { until }, JSON.stringify(bad)); } // (a push carries every key: the other one is sent valid)
  for (const bad of [{ on: "yes", from: 1, to: 2, tz: "UTC" }, { on: true, from: 0, to: 1000, tz: "UTC" }, { on: true }, null, 5]) { pushSettings({ snooze: { until }, quietHours: bad }); assert.deepEqual(quietHours.get(), GOOD_QUIET, JSON.stringify(bad)); }
});

test("logout restores the defaults", () => {
  pushSettings({ snooze: { until: Date.now() + 3_600_000 }, quietHours: { on: true, from: 60, to: 120, tz: "UTC" } });
  resetOnLogout();
  assert.deepEqual(snooze.get(), { until: 0 });
  assert.deepEqual(quietHours.get(), DEFAULT_QUIET);
});

test("StatusBar: the chip button, openPanel('notifications') and a one-shot timer keyed on snooze.until", () => {
  const src = readFileSync(new URL("StatusBar.tsx", import.meta.url), "utf8");
  assert.match(src, /data-testid="alert-chip"/);
  assert.match(src, /openPanel\("notifications"\)/);
  assert.match(src, /setTimeout\(refreshNow, Math\.min\(ms \+ 50, 2_147_483_647\)\)/);
  assert.match(src, /clearTimeout\(t\)/, "the timer is cleared on change and unmount");
  assert.match(src, /\[sn\.until\]/);
  assert.match(src, /const \[now, refreshNow\] = useNow\(30_000\)/, "the existing 30 s tick stays (now in useNow)");
  assert.match(readFileSync(new URL("useNow.ts", import.meta.url), "utf8"), /setInterval\(\(\) => setNow\(Date\.now\(\)\), intervalMs\)/);
  assert.doesNotMatch(src, /\bstyle=|dangerouslySetInnerHTML/);
});

test("the chip CSS: its own /* snooze */ block, tap-size on touch, tokens only", () => {
  const raw = readFileSync(new URL("app.css", import.meta.url), "utf8");
  const block = raw.slice(raw.indexOf("/* snooze */"));
  assert.ok(raw.includes("/* snooze */"));
  assert.match(block, /@media \(pointer: coarse\) \{ \.alert-chip \{ min-height: var\(--tap\); \} \}/);
  assert.doesNotMatch(block.slice(0, block.indexOf("@media")), /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

// ---- the Settings rows ----
test("nextLocalHour: STRICTLY after now: from 01:00 it is 07:00 the same day (6 h), 06:59:59.999 -> today, exactly 07:00:00.000 -> tomorrow", () => {
  assert.equal(nextLocalHour(at(2026, 6, 10, 1), 7) - at(2026, 6, 10, 1), 6 * 3_600_000);
  assert.equal(nextLocalHour(at(2026, 6, 10, 7) - 1, 7), at(2026, 6, 10, 7));
  assert.equal(nextLocalHour(at(2026, 6, 10, 7), 7), at(2026, 6, 11, 7));
  assert.equal(nextLocalHour(at(2026, 6, 10, 23, 59), 7), at(2026, 6, 11, 7));
});

test("nextLocalHour across the spring-forward night (Europe/Berlin, 2026-03-29 02:00 -> 03:00) is still a local 07:00", () => {
  const r = nextLocalHour(at(2026, 3, 28, 20), 7);
  const d = new Date(r);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 2, 29, 7, 0]);
  assert.equal(r - at(2026, 3, 28, 20), 10 * 3_600_000, "only 10 real hours: the clock jumped");
  const back = new Date(nextLocalHour(at(2026, 10, 24, 20), 7)); // the fall-back night
  assert.deepEqual([back.getDate(), back.getHours()], [25, 7]);
});

test("snoozeKind table", () => {
  const now = at(2026, 6, 10, 12);
  assert.equal(snoozeKind(at(2026, 6, 11, 7), now), "morning");
  assert.equal(snoozeKind(now + 3_600_000, now), "hour");
  assert.equal(snoozeKind(now + 1000, now), "hour");
  assert.equal(snoozeKind(now + 3_600_001, now), "custom");
  assert.equal(snoozeKind(at(2026, 6, 10, 15, 30), now), "custom");
  assert.equal(snoozeKind(0, now), undefined);
  assert.equal(snoozeKind(now, now), undefined);
  assert.equal(snoozeKind(now - 1, now), undefined);
});

test("snoozeHour sends until within the clock plus one hour and shows saving BEFORE the send", () => {
  const before = Date.now();
  snoozeHour();
  const m = puts("snooze")[0] as { until: number };
  assert.ok(m.until >= before + 3_600_000 && m.until <= Date.now() + 3_600_000);
  assert.deepEqual(atSend, ["saving/idle"]);
  assert.deepEqual(snooze.get(), m, "shown at once");
});

test("snoozeMorning sends the next local 07:00; cancelSnooze sends {until:0} (and nothing when nothing is snoozed)", () => {
  cancelSnooze();
  assert.deepEqual(sent, [], "nothing to cancel");
  snoozeMorning();
  const until = (puts("snooze")[0] as { until: number }).until;
  assert.equal(new Date(until).getHours(), 7);
  assert.ok(until > Date.now() && until <= Date.now() + 24 * 3_600_000);
  pushSettings({ snooze: { until } });
  cancelSnooze();
  assert.deepEqual(puts("snooze"), [{ until }, { until: 0 }]);
});

test("a pending snooze that the server answers with until 0 (the device clock is behind) ends as Not confirmed after the 5 s safety", () => {
  snoozeHour();
  pushSettings({ snooze: { until: 0 } });
  assert.equal(snoozeStatus.get().kind, "saving");
  mock.timers.tick(5000);
  assert.deepEqual(snoozeStatus.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(snooze.get(), { until: 0 });
});

test("a matching push after snoozeHour says Saved", () => {
  snoozeHour();
  pushSettings({ snooze: puts("snooze")[0] });
  assert.deepEqual(snoozeStatus.get(), { kind: "saved", text: "Saved" });
});

test("setQuietOn sends the full object with the device tz and the other fields intact", () => {
  pushSettings({ quietHours: { on: false, from: 60, to: 120, tz: "UTC" } });
  setQuietOn(true);
  assert.deepEqual(puts("quietHours"), [{ on: true, from: 60, to: 120, tz: "Europe/Berlin" }]);
  assert.equal(deviceTz(), "Europe/Berlin");
  assert.deepEqual(atSend, ["idle/saving"]);
});

test("setQuietTime: two calls inside 600 ms -> ONE message with both changes (not at 599 ms); an unparsable value is ignored", () => {
  pushSettings({ quietHours: { on: true, from: 1320, to: 420, tz: "UTC" } });
  setQuietTime("from", "21:30");
  mock.timers.tick(300);
  setQuietTime("to", "06:15");
  setQuietTime("to", "nope");
  setQuietTime("to", "25:00");
  setQuietTime("to", "");
  mock.timers.tick(QUIET_DEBOUNCE_MS - 1);
  assert.deepEqual(puts("quietHours"), []);
  assert.deepEqual(quietForm.get(), { from: 1290, to: 375 }, "the inputs show the typed values meanwhile");
  mock.timers.tick(1);
  assert.deepEqual(puts("quietHours"), [{ on: true, from: 1290, to: 375, tz: "Europe/Berlin" }]);
  assert.equal(quietForm.get(), undefined);
});

test("a 17 h window sends nothing and shows `At most 16 hours.`; 16 h and from === to are allowed", () => {
  pushSettings({ quietHours: { on: true, from: 1320, to: 420, tz: "UTC" } });
  setQuietTime("from", "13:00"); // 13:00 -> 07:00 = 18 h
  mock.timers.tick(5000);
  assert.deepEqual(puts("quietHours"), []);
  assert.equal(quietProblemText.get(), "At most 16 hours.");
  assert.equal(quietProblem(0, 1000), "At most 16 hours.");
  assert.equal(quietProblem(0, 960), undefined, "exactly 16 h");
  assert.equal(quietProblem(600, 600), undefined, "from === to");
  setQuietTime("from", "15:00"); // 15:00 -> 07:00 = 16 h
  assert.equal(quietProblemText.get(), undefined);
  mock.timers.tick(QUIET_DEBOUNCE_MS);
  assert.equal(puts("quietHours").length, 1);
  setQuietTime("to", "15:00");
  mock.timers.tick(QUIET_DEBOUNCE_MS);
  assert.deepEqual(puts("quietHours")[1], { on: true, from: 900, to: 900, tz: "Europe/Berlin" });
});

test("offline: Not connected. on the quiet line; errors with ref settings:snooze / settings:quietHours reach their own line only", () => {
  online = false;
  setQuietOn(true);
  assert.deepEqual(quietStatus.get(), { kind: "error", text: "Not connected." });
  assert.equal(snoozeStatus.get().kind, "idle");
  online = true;
  snoozeHour();
  setQuietOn(true);
  applyServerMsg({ t: "error", code: "limit", ref: "settings:snooze" });
  assert.deepEqual(snoozeStatus.get(), { kind: "error", text: "Could not save the snooze (limit)." });
  assert.equal(quietStatus.get().kind, "saving", "the other row is untouched");
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings:quietHours" });
  assert.deepEqual(quietStatus.get(), { kind: "error", text: "Could not save the quiet hours (bad_request)." });
  assert.equal(lastError.get(), undefined);
});

test("a dropped socket while saving -> Not confirmed on that line", () => {
  snoozeHour();
  setConnection("up"); setConnection("down");
  assert.deepEqual(snoozeStatus.get(), { kind: "error", text: "Not confirmed" });
});

test("the two status signals are separate; logout clears the half-typed window, the form and the problem", () => {
  assert.notEqual(snoozeStatus as unknown, quietStatus as unknown);
  setQuietTime("from", "13:00");
  setQuietTime("to", "06:00");
  assert.ok(quietForm.get() !== undefined);
  resetOnLogout();
  assert.equal(quietForm.get(), undefined);
  assert.equal(quietProblemText.get(), undefined);
  mock.timers.tick(5000);
  assert.deepEqual(puts("quietHours"), []);
});

test("time helpers and the state sentences", () => {
  assert.equal(timeToMinutes("07:30"), 450);
  assert.equal(timeToMinutes("7:05"), 425);
  assert.equal(timeToMinutes("24:00"), undefined);
  assert.equal(timeToMinutes("12:60"), undefined);
  assert.equal(timeToMinutes("12:3"), undefined);
  assert.equal(minutesToTime(450), "07:30");
  assert.equal(minutesToTime(0), "00:00");
  assert.equal(snoozeState({ until: 0 }, 1), "Alerts are not snoozed.");
  assert.equal(snoozeState({ until: at(2026, 6, 10, 22, 5) }, at(2026, 6, 10, 20)), "Alerts snoozed until 22:05.");
  assert.equal(quietState({ on: true, from: 1320, to: 420, tz: "UTC" }), "Quiet hours are on: 22:00 to 07:00.");
  assert.equal(quietState({ on: false, from: 1320, to: 420, tz: "UTC" }), "Quiet hours are off.");
});

test("SnoozeControls source: labelled time inputs, aria-pressed, role=status, the exact hint, no style attribute; the panel rows; tap-size CSS", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const src = read("SnoozeControls.tsx");
  for (const id of ["snooze-1h", "snooze-morning", "snooze-cancel", "quiet-switch", "quiet-from", "quiet-to", "snooze-status", "quiet-status"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
  assert.match(src, /<label class="quiet-time">From <input type="time"/);
  assert.match(src, /<label class="quiet-time">To <input type="time"/);
  assert.match(src, /aria-pressed=/);
  assert.match(src, /role="status" data-testid="snooze-status"/);
  assert.match(src, /Applies to all your devices; the time zone is that of the device that saved it\. Stored time zone: \{q\.tz\}/);
  assert.doesNotMatch(src, /\bstyle=|dangerouslySetInnerHTML|localStorage/);
  const panel = read("SettingsPanel.tsx");
  assert.match(panel, /id: "snooze", title: "Snooze alerts", Control: SnoozeControl/);
  assert.match(panel, /id: "quiet", title: "Quiet hours", Control: QuietHoursControl/);
  const css = read("app.css");
  const block = css.slice(css.indexOf("/* snooze */"));
  for (const sel of [".snooze-btn, .quiet-switch", ".quiet-input"]) assert.ok(block.includes(sel), sel);
  assert.match(block, /\.snooze-btn, \.quiet-switch \{ min-height: var\(--tap\); \}/);
  assert.match(/\.quiet-input \{([^}]*)\}/.exec(block)?.[1] ?? "", /font-size: max\(16px, 1em\)/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

// ---- code review item 2: a repeated put that the server would call `unchanged` is never sent ----
test("review 2: tapping `Until 07:00` twice sends once and never ends as Not confirmed", () => {
  snoozeMorning();
  const m = puts("snooze")[0];
  pushSettings({ snooze: m });
  assert.deepEqual(snoozeStatus.get(), { kind: "saved", text: "Saved" });
  snoozeMorning();
  mock.timers.tick(5000);
  assert.equal(puts("snooze").length, 1, "the same value is not sent again");
  assert.notEqual(snoozeStatus.get().kind, "error");
});

test("review 2: tapping it again while the first save is still awaited sends nothing and the one save is confirmed normally", () => {
  snoozeMorning();
  snoozeMorning();
  assert.equal(puts("snooze").length, 1);
  pushSettings({ snooze: puts("snooze")[0] });
  assert.deepEqual(snoozeStatus.get(), { kind: "saved", text: "Saved" });
});

test("review 2: snoozeHour compares too (an equal value is skipped)", () => {
  const src = readFileSync(new URL("snooze.ts", import.meta.url), "utf8");
  assert.match(src, /const saveSnooze = \(v: Snooze\): void => \{ if \(changed\(snoozePending, sameSnooze, v\)\) snoozePending\.save\(v\); \}/);
  for (const fn of ["snoozeHour", "snoozeMorning", "cancelSnooze"]) assert.match(src, new RegExp(`export function ${fn}\\(\\): void \\{ saveSnooze\\(`), fn);
  assert.doesNotMatch(src, /snoozePending\.save\(/.source === "" ? /x/ : /export function \w+\(\): void \{ snoozePending\.save/);
});

// ---- code review item 8: the Settings rows see a snooze end ----
test("review 8: SnoozeControl re-evaluates at `until` (a one-shot timer like the status bar's, cleared on change/unmount, capped at 2^31-1)", () => {
  const src = readFileSync(new URL("SnoozeControls.tsx", import.meta.url), "utf8");
  assert.match(src, /msUntilSnoozeEnds\(s, Date\.now\(\)\)/);
  assert.match(src, /setTimeout\(\(\) => setNow\(Date\.now\(\)\), Math\.min\(ms \+ 50, 2_147_483_647\)\)/);
  assert.match(src, /return \(\) => clearTimeout\(t\)/);
  assert.match(src, /\[s\.until\]/);
  assert.match(src, /const kind = snoozeKind\(s\.until, now\)/, "the buttons follow the state clock, not a render-time Date.now()");
  assert.doesNotMatch(src.slice(src.indexOf("export function SnoozeControl"), src.indexOf("export function QuietHoursControl")), /const now = Date\.now\(\)/);
});
