# Today's usage by session (design v2)

Date: 2026-12-14. Size: small to medium. Status: built (v2, after an architect review: v1 was not ready, the matching key was wrong).

## Intent
Settings > Quota gets a list "Today by session": for each herdr session, what share of today's total pi spend it caused. It is a "good to know" overview, no time range, no alerts. (Owner: "what percentage of today's usage was spent in the session ... just good to know".)

## Goals / non-goals / anti-goals
- Goals: one percentage per session for the current day; the shares add up to 100 % (an "Other" row holds pi work in directories no herdr session works in).
- Non-goals: per agent, per model, history or trend, any link to the provider quota percentages (files hold tokens and dollars, the quota readings are percent), alerts, push, container sessions (their pi files are not under the host sessions folder).
- Anti-goals: a scan that gets slow or heavy as the sessions folder grows; a number that is silently wrong (double-counted or capped without saying so); a reader that a hostile file can steer.

## Facts verified (architect, in real files and the pi / herdr sources)
- File: `~/.pi/agent/sessions/<dir>/<time>_<id>.jsonl`. Line 1 `{"type":"session","version":3,"id","timestamp":"<ISO Z>","cwd":"/abs"}`; branch/fork files also carry `"parentSession":"<parent file>"`.
- A reply is `{"type":"message","timestamp":"<ISO Z>","message":{"role":"assistant","provider","model","usage":{...,"cost":{...,"total":<usd>}}}}`. `cost.total` is **per reply**, not cumulative.
- Entries `{"type":"custom","customType":"tps","data":{..."cost":{"total"}}}` repeat the SAME spend: only `type:"message"` with `role:"assistant"` counts (pinned by a test).
- Subagent children live at `<dir>/<parentBase>/<runId>/run-N/session.jsonl` and fork copies at `<dir>/<parentBase>/forks/<runId>/<file>.jsonl` (up to 4 levels below `<dir>`). **Fork copies and top-level branch files contain the parent's replies verbatim** (same ids and timestamps, written before the copy's own header timestamp): counting them would double the spend and put it into the wrong session.
- **`SessionSummary.directory` is herdr's own state folder (`session_dir`, e.g. `~/.config/herdr/sessions/<name>`), not the project directory.** The project directories of a session are the `cwd` of its panes (`PaneNode.cwd`, from `hub.tree(name)`).
- Today's files: 9, about 23 MB; one long file started on an earlier day and is still written, so the day filter uses the reply's own timestamp.

## Approaches
A. Quota-tab section, server reads the pi files on demand and incrementally (**chosen**).
B. A percentage on each sidebar row: always visible, needs constant scanning or a push, clutters the sidebar.
C. Make the usage-export extension write one line per reply: only counts from the install day, changes the pi extension, duplicates what pi keeps.

## Design
- **Measure (my call):** sum of `message.usage.cost.total` of assistant replies timestamped at or after local midnight of the server (`new Date(y, m, d).getTime()`, DST-safe; the reply's outer ISO `timestamp`, parsed with `Date.parse`; epoch ms only as a fallback). Copy: "estimated cost at API prices, all providers, since midnight; not a bill" (Claude subscription use is shown at API price).
- **Messages (my call):** client `{ t: "usage.today" }` (only `t`), server `{ t: "usage.day"; day: { totalUsd, rows: [{ names: string[]; usd }], otherUsd, partial: boolean } }` (a different name from the ask, so guards and logs stay unambiguous). `names` = the herdr session names that share the matched directories (usually one), sorted; sessions with 0 spend today are left out. No path, model or file name leaves the server.
- **Matching (fixed after review):** the server builds a map from the running sessions' panes: for each session in `hub.tree(name)`, the set of `PaneNode.cwd` (normalised: no trailing slash; both sides are physical paths). A file `cwd` belongs to a session when it equals a pane cwd or lies below it (`startsWith(key + "/")`); the **longest key wins**. No match: `otherUsd`. The mapping is applied when the result is built, never stored in the per-file cache (panes change). Because a session stopped earlier today loses its panes, the server keeps a `Map<cwd, Set<session name>>` of every mapping seen today and resets it at local midnight, so its spend does not move to Other.
- **Scan (server, `src/server/usagetoday.ts`):** pure `collect` over seams plus a real async reader.
  - Walks the sessions root up to 4 levels below each project folder, `lstat` only (no symlinks, regular `.jsonl` files, owned by the server's uid, real path inside the real root: the `conversation.ts` rules), only files modified at or after local midnight minus 1 minute; a walk-entry cap (20 000) and a file cap (300).
  - Per file the cache key is `(dev, ino)` plus size; a different inode or a smaller size restarts that file; later scans read only appended bytes up to the last `\n`.
  - Reads: `O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, `fstat` on the same fd, 4 MiB chunks, async, yielding between files (`setImmediate`); ONE server-wide scan in flight at a time (concurrent asks share one promise) plus a 5 s result cache.
  - A line is parsed (`JSON.parse`, in a try) only when it contains `"role":"assistant"` and `"usage"`; lines over 1 MiB are skipped and set `partial`. A reply counts only when `type` is `message`, `role` is `assistant`, the timestamp is today, and `cost.total` is a finite number from 0 to 1000.
  - **Forks:** in a file whose header has `parentSession`, only replies with `timestamp >=` the header timestamp count, so copied history is never counted.
  - `partial: true` when a cap was hit, a line was skipped as too long or the walk was cut; the tab then says "incomplete".
  - Never throws; failure gives an empty result; no path or error text in the message or any log.
- **Ask rules:** `askWindow("usage.today", 4)` (the ref in the limit error is the one passed in), a malformed message maps to `ref: "usage.today"` only for exactly `r.t === "usage.today"` (not `usage.sub`), not replayable, behind login. Optional dep `usageToday?` in `ServerDeps` / ctx like `diag`, a fake in the HTTP fixture. In `store.ts` the `usage.today` ref branch sits BEFORE `failInFlight` (like diag); the same version-skew handling (a bare `bad_request` while an ask is in flight = "not available, restart the server").
- **Client:** `web/src/usagetoday.ts` (signal + loop: ask when the Quota tab opens, every 30 s while visible and the tab is shown, stop on hide/unmount, restart after a reconnect, 5 s no-answer = skew message). Pure `shares(day)`: sorted by share, "Other" last, whole percent by the largest-remainder method so the rows add up to 100. The bar is the app's existing `<progress class="usage-progress ...">` with a neutral class (a share is not a level); no `style=` attributes. Heading line: total in dollars and "incomplete" when `partial`.
- **Empty states:** no replies today: "No usage yet today"; total 0: no percentages.
- **Docs:** README line, wiki `Usage-and-quota.md` section, `Security-model.md` (what is read, hardening, only names and dollars leave), `Known-limits-and-untested-cases.md`.

## Known limits (to document)
- Cost is pi's own estimate; Claude subscription use shows an API-equivalent price, not a bill.
- Two herdr sessions with panes in one directory share one row; a pi run in a directory no session has (now or earlier today) lands in "Other".
- Container sessions and pi runs on another machine are not counted; async subagent runs without a parent session file are not counted.
- A reply is attributed to the directory of its file, not to the model or the agent; a sub-directory counts for its session, the longest matching pane directory wins.

## Tests planned
`collect` with temp dirs and fakes: day boundary by reply timestamp (an old file with replies today), the `custom`/`tps` duplicate not counted, **fork fixture** (copied replies before the header, new ones after) and subagent child at depth 4, incremental append reads only new bytes, truncation / new inode restart, partial last line waits, hostile files (symlink, FIFO at depth 4, oversized line, negative / NaN / huge cost, wrong role) refused with positive controls, caps set `partial`, mapping (longest key wins, below a key, shared directory, no match, mapping kept for a session stopped today), no path in the JSON; ws (own window with `ref: "usage.today"`, only `t`, malformed maps to the ref, `usage.sub` untouched, absent dep silent, 4 asks plus one `activity.list` still answers, two concurrent asks cause one scan); `shares` rounding (sums to 100, zero total, one row, Other last); client loop (no answer, hidden, reconnect); source pins (no `style=`, text nodes); e2e (section visible in the Quota tab, rows add to 100, phone width without overflow).

## Left to the builder
CSS details of the row, file names beyond those named, the wording of the empty and skew texts.
