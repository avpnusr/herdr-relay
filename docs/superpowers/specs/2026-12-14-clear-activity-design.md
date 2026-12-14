# Clear the activity log [lc48]

Date: 2026-12-14. Owner request: "a button in the left sidebar that clears the activity log; its function is just to delete all entries at once."

## What it does
A **clear all** chip in the header of the Activity view (owner change after the first build put it in the sidebar foot). It shows only while the feed has entries. It deletes every entry of the activity log on the server (memory ring and `events.jsonl`) and every connected device's Activity view and unread count go empty at once. Nothing else changes: no setting, no alert, no push subscription.

## Design
- **Message:** a new client message `{ t: "activity.clear" }` (no other keys; `hasOnlyKeys`). It is the first write message of the feed, so it is a deliberate exception to "there is NO write message" in `protocol.ts` (update that comment). It needs the login like every message; it shares the per-connection `activity.list` window (4/s) as its rate limit (`limit` error as for a list).
- **Store:** `ActivityStore.clear(): "ok" | "empty" | "failed"`. It rewrites the file empty (`rewriteActivity(dir, [])`), empties the ring, sets `newest = 0` and `fileLines = 0`, and **restarts the numbering at 1** (like `wrap()`: on head 0 every online client's cursor goes to 0, so a kept counter of 501 would show one new event as "500"; an offline device follows the existing restart rule `seq < cursor`). Clearing an already empty log (`"empty"`) writes nothing, logs nothing and broadcasts nothing. If the store is `bad` (unreadable), a successful empty rewrite also clears `bad` (like `wrap()`), and the numbering restarts at 1. On a failed rewrite nothing changes in memory and `clear()` returns `"failed"`; the handler answers `{ t: "error", code: "failed", ref: "activity.clear" }` (a ref the client ignores for list bookkeeping: check `activityHooks.error`).
- **Broadcast:** after a successful clear the store calls its `onEvent` listeners with `newest` = 0, so every connection sends `activity.head` with `newest: 0`. The client treats a head of 0 as "the log is empty": it sets `activityEvents` to `[]` (an open Activity view shows its empty text at once; the unread count is 0 by the restart rule).
- **Audit:** one audit line `activity_cleared` (no fields beyond a fixed word, never any entry text).
- **Client chip:** `data-testid="activity-clear"`, a `button.chip.activity-clear` at the right of the `.activity-head` heading of `ActivityView.tsx`, shown only while `events.length > 0`. Two taps: the first changes its text to "tap again to clear all" and arms it for 4 seconds (it disarms on its own, on a blur and when the view closes); the second tap sends the message and disarms. No `window.confirm`. No style attributes. The sidebar has no clear button.
- Entries added after the clear start again at seq 1.

## Non-goals
Per-entry delete, undo, a clear for a single session, any change to the retention (`ACTIVITY_MAX`) or to what is recorded, a button in the sidebar.

## Tests
Store (`clear` empties ring and file, restarts the numbering at 1, an empty clear is a no-op, a failed rewrite leaves memory unchanged and reports `failed`, a `bad` store is recovered, listeners get 0, a throwing listener never breaks it); protocol (`activity.clear` parses only with exactly `t`); ws handler (clears and broadcasts to a second connection, shares the rate window, a logged-out connection never reaches it); client (head 0 empties the list, two-tap arming and disarming); e2e (two pages: clear on one, the other's open Activity view and badge go empty; a new event after the clear shows up).
