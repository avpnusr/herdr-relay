# Alert delay: only alert if the lead is still waiting after N minutes

Status: approved by the owner's go ("follow your suggestion, start with feature two"), 2026-12-04. Size: a small change.

## Intent
The lead finishes after every reply. When the owner works from the desktop terminal (not the web app), every reply pushes an alert to the phone: the spam the owner wanted to avoid. The alert should mean "the lead is **still** waiting for you", so it waits N minutes and is dropped if the owner answers meanwhile.

## What changes
- A new global setting **Alert delay** (Settings > Notifications, row "Wait before alerting"): `Right away`, `1 min`, `2 min` (default), `5 min`, `10 min`, `15 min`. Stored server-side in `settings.json` like the palette (all devices share it; the alert rule is server-side, so it is not per device).
- Notifier: the **finished** alert waits the chosen delay instead of the 3 s debounce (`Right away` = the 3 s as today). The timer starts when the pane enters the finished class (`working|blocked -> done|idle`), and is **cancelled when the pane leaves the class** (back to `working`/`blocked`: the owner answered). A new finish restarts the full delay. At expiry the existing checks run unchanged (same instance, still in the class, not viewing, cooldown, budget).
- **Blocked** alerts keep the 3 s debounce (a blocked agent waits for an approval; it should not be held back). A change of the setting applies to the next finish, pending timers keep their time.
- The test notification is unaffected.

## Non-goals
Per-session or per-pane delays, quiet hours, a delay for blocked, persisting pending timers across a service restart (a restart drops pending alerts; accepted), alert history.

## My calls (owner may change)
- Default **2 minutes** (the owner's goal is less spam; "Right away" restores today's behaviour).
- Blocked stays immediate.
- Setting values are fixed enum strings `"0" | "1" | "2" | "5" | "10" | "15"` (minutes), validated like the palette.

## Testing
Unit: settings parse/validate (unknown value dropped to default, existing settings.json with only a palette gets the default delay), notifier with a manual clock (finish waits the delay, answer within the delay cancels, re-finish restarts, blocked unaffected, `0` = 3 s, delay read at transition time, viewing/cooldown unchanged), panel row (radio group, keyboard, saved state), e2e: the row persists across a reload. Not testable here: waiting real minutes on a phone (covered by the clock tests).

## Addendum (2026-12-04): the team must be quiet, not only the lead
Owner request: no "Finished" alert while workers still run tasks. The lead often stops (waiting for its workers) long before the work is done.

**Rule:** the finished alert fires only when the lead is in the finished class **and no worker of the same session is `working`**, and then only after the team has been quiet for the delay. "Quiet" starts at the later of: the lead finished, the last worker stopped working.
- A *worker* is any agent pane (`status !== undefined`) of the same session that is not a lead pane (`!isLeadPane`). Only `working` holds the alert back: a `blocked` worker does not (the team is stalled and the owner should know), `unknown` is ignored like everywhere else.
- Per lead pane a flag **awaiting** = "the lead finished (working|blocked -> done|idle) and no alert was sent or cancelled yet". It is set on that transition and cleared when the lead leaves the finished class (answered/working again) or when the alert fires. A lead first seen already finished (baseline) is NOT awaiting: no alert for old finishes.
- The delay timer (the setting; `Right away` = 3 s) runs only while `awaiting && no worker is working`. A worker turning `working` cancels it; when no worker is working any more and a lead is awaiting, a fresh full timer starts. At expiry the fire-time checks run unchanged plus a re-check that no worker is working.
- Blocked alerts of the lead stay immediate (3 s) and ignore the workers. Alerts stay per lead pane; one working worker holds every lead pane of that session.
- A session without any worker behaves exactly as before.

My calls: only `working` holds (not `blocked`); the delay is counted from the moment the team became quiet (so "2 min" means "2 minutes of the whole team standing still").
