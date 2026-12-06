# Snooze and quiet hours for push alerts

Status: design rev 2 (after Opus design + security reviews), awaiting the owner's approval. Date: 2026-12-05. Size: a small change on top of the groundwork (S0).

## Intent
The owner got spam early on and wants control: a quick **snooze** and daily **quiet hours**, without unsubscribing devices.

## Goals
- **Snooze:** **1 hour** or **until the next 07:00** (the owner's local time: at 01:00 that is 6 hours away, not 30), and **Cancel**. While snoozed, no alert push goes to any device.
- **Quiet hours:** an on/off switch and a from/to time (default 22:00-07:00) repeating daily; at most **16 hours** long (a longer window is refused).
- A **persistent indicator outside Settings on every device**: a chip in the sidebar header / status bar "Alerts snoozed until 14:32" or "Quiet hours now" (the settings broadcast already reaches every page); tapping it opens Settings > Notifications. It clears itself when the snooze runs out (a client timer at `until`).
- **Server-side and global**: the rule lives in the notifier and in `settings.json`.

## What is suppressed
All alert pushes: "needs your input", "finished" and the usage alerts. **Not** suppressed: the "Test notification" button (it never meets the notifier). A suppressed alert is **dropped, not queued**: in `notify.ts`, `fire()` clears the lead's `awaiting` flag before the checks, so a snoozed drop leaves nothing armed and nothing fires by itself afterwards. **Consequence to know:** a lead that finished during the night stays silent at 07:00 (the "Needs you" list still shows it). Audit `push_dropped {why:"snoozed"}` or `{why:"quiet"}`, rate-limited.

## Non-goals
Per-session/per-agent/per-device mutes, several ranges, weekday schedules, an 8-hour preset, a status-bar bell button.

## Anti-goals
Alerts sent during a snooze or quiet hours; a snooze that silences the owner without being visible; a near-permanent mute (quiet hours spanning almost the whole day, a snooze years ahead); a wrong time zone (the server runs on UTC); `isQuiet` throwing inside a timer callback (kills the process) or silencing alerts after a bug.

## Design
- **Two separate keys** (no single message carrying both: a stale page would overwrite a fresh snooze), written with the groundwork's `settings.put`: `snooze: { until: number }` (epoch ms, `0` = none; a value that is not an integer, in the past or **more than 7 days ahead of the server clock** is `0` on the wire AND in the file; a slightly past value from a behind device clock is accepted as "none", not refused) and `quietHours: { on: boolean; from: number; to: number; tz: string }` (`from`/`to` integers 0..1439, `from == to` means none, wrap past midnight allowed, window length at most 16 h else refused; `tz` an IANA name of at most 64 characters, stored **canonical** via `new Intl.DateTimeFormat("en-US",{timeZone}).resolvedOptions().timeZone`, validated once per write in try/catch, else `"UTC"`). Defaults `{until:0}` and `{on:false, from:1320, to:420, tz:"UTC"}`.
- **`isQuiet(settings, nowMs): boolean`** (pure, shared by the notifier and the usage alerts): snooze first, then the quiet window in `tz` through ONE cached `Intl.DateTimeFormat` per tz (a module map of at most 2 entries) with `formatToParts` and **`hourCycle: "h23"`** (never "24"); it **never throws and fails open** (a try/catch returns `false` so the alert is sent and one fixed-reason audit line per minute is written). It is read at fire time through an injected getter (like `finishedDelayMs`), before cooldown and budget, so a changed snooze applies to pending waits; a snoozed alert consumes neither.
- **Revocation and trace.** "Log out all browsers" also clears `snooze` (quiet hours stay). Audit `settings_change {key:"snooze", until}` and `{key:"quietHours", on, from, to}` (not secret).
- **The tz is that of the device that saved last** (a phone abroad moves the window): the panel line says so.
- **Settings UI** (Notifications section, each group its own titled row; `aria-pressed` on the snooze buttons, `role=status` on the state line, labelled time inputs at font >= 16 px, time inputs debounced): `1 h`, `Until 07:00`, `Cancel`, the state text from the server value, the quiet-hours switch and two time inputs, one line "Applies to all your devices; the time zone is that of the device that saved it."

## My calls (owner may change)
Presets 1 h and until the next 07:00; quiet hours default 22:00-07:00 off, max 16 h; dropped not queued; global; no announcement push when a snooze is set (the indicator, the audit line, the 7-day cap and the logout-all clear cover the abuse case).

## Testing
Unit: `isQuiet` (snooze on/off/past/future cap, window inside/outside/wrapping/from==to/over 16 h refused, a DST change day, a bad tz, a forced throw fails open and audits once), the validators (integers, ranges, the 7-day rule, tz canonicalisation), `put` + the stale-device overwrite case (snooze and quietHours are separate), notifier (snoozed and quiet drops, no cooldown/budget consumed, the pending wait respects a new snooze, the Test notification still goes), logout-all clears the snooze, the indicator state machine incl. the timer at `until`. e2e: set a snooze, a second page shows the indicator live, a lead finishing during it logs `push_dropped snoozed` and no `push_sent`. Not testable here: real alerts arriving or not at night, iOS time-input behaviour.
