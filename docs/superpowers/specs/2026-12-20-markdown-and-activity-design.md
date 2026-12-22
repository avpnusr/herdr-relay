# Markdown in every message view, and the Recent activity of an agent [lc65] (design)

Status: built.

## Intent

1. **Markdown.** Agents write markdown (`**bold**`, `` `code` ``, fenced blocks, lists). Every window that shows agent text shows the raw marks today. The owner wants them interpreted and displayed nicely: Messages page, the conversation thread (drawer and phone chat), card and drawer message lines, the needs-you card, and the Reply dialog's last message.
2. **Recent activity.** The card row "Recent activity" only repeats herdr's status line. The owner wants it like the first design picture: a small bar chart and a line of what was done, with how often the agent is used and how active it is. Window: **the last 24 hours**.

## Goals / non-goals / anti-goals

- Goals: one safe markdown renderer used by every view; activity derived only from facts in the pi session files; a card row and a drawer block.
- Non-goals: links that open (links stay plain text, as the wiki promises), images, tables, HTML, a week or longer window, activity for non-pi agents and container sessions (they keep the status line and say "No activity data for this agent"), live token streaming.
- Anti-goals: any HTML string insertion (`innerHTML`, `dangerouslySetInnerHTML`); a new dependency; inline `style` attributes; invented summaries ("tests passed", "pushed 3 commits": the room says what it can prove: tool names and counts).

## Approaches (decided by the lead, stated to the owner)

- Markdown: (a) a library (marked/markdown-it + sanitizer): new dependency, an HTML path, rejected. (b) **a small own parser that returns an AST rendered as Preact elements**: no HTML anywhere, linear time, ~250 lines. Chosen.
- Activity: (a) a second read in the browser: impossible (files are on the host). (b) extend the feed scanner: would couple two reviewed modules and change the feed version on every tool call. (c) **a separate incremental scanner `activityscan.ts` over the same guarded `readFrom`, its own wire frame `team.activity`**. Chosen (the feed stays untouched).

## Markdown (the parser: `web/src/md.ts`, pure)

Input is already cleaned text (control and bidi characters removed, at most 4000 UTF-16 units per entry; the reply dialog's text is cut the same way). Blocks: paragraph, heading (`#`..`####`, rendered as bold text blocks, never real `h1`..`h4` of the page), fenced code (``` and ~~~, language word ignored), unordered list (`-`, `*`, `+`), ordered list (`1.`), blockquote (`>`), thematic break `---` (rendered as a rule), blank-line paragraph breaks, soft line breaks kept as line breaks. Inlines: `**bold**`/`__bold__`, `*italic*`/`_italic_`, `` `code` ``, `~~strike~~`; a link `[text](url)` renders as `text (url)` in plain text; a bare URL stays text. Escaping `\*` works. An unclosed marker is literal text. Bounds: at most 200 blocks, nesting depth 3 (lists in lists in lists), inline nesting depth 2, single pass with no backtracking regexes on the whole text; anything over a bound falls back to plain text for the rest. The parser never throws; every unknown thing is text.
`mdPlain(text)` strips the marks for one-line previews (card lines, strip rows, hero context when clipped to a line).
Rendering (`web/src/Markdown.tsx`, shared by the room and the Reply dialog): AST -> Preact elements only; text as text nodes; wrapper `class="md"` with `dir="auto"`; CSS: `overflow-wrap: anywhere`, code blocks scroll inside the box (`overflow: auto`, `max-width: 100%`), `unicode-bidi: isolate`, tokens only, no colour literal, tap targets unchanged. Collapsed bodies keep their clipping (`max-height` + `overflow: hidden`), expanded ones keep `overflow: hidden`/scroll as today.

## Activity (server)

- `src/server/activityparse.ts` (pure, a thin mapper over `parseThread`): lines of a pi session file -> `Tick { at, kind: "tool" | "reply" | "prompt" | "msg-in" | "msg-out", name?, gist? }`. `at` is the OUTER timestamp (same rule as `parseAt`). `tool`: an assistant message's tool-call blocks (name + the same gist whitelist as `threadtool.ts`); `reply`: an assistant message with text; `prompt`: a user message; `msg-in`/`msg-out`: the intercom markers (no text kept). Lines with `"role":"toolResult"` and lines over `LINE_MAX` are skipped before the parse; a substring prefilter (`"toolCall"`, `"role":"user"`, `"role":"assistant"`, `"intercom_`) runs before JSON.parse.
- `src/server/activityscan.ts`: per-session incremental scanner over `ThreadReader.readFrom` (same guard, budget 64 MiB per call with continuation, `SCAN_SESSIONS_MAX` 8, `SCAN_FILES_MAX` 32, files grouped by path, a retired file stays while its pane lives, same eviction and idle rules as `feedscan.ts`). Per file it keeps counters per 10-minute bucket over 24 h (`Map<bucketStart, {tool, reply, prompt, in, out}>` pruned on every scan: bounded to 144 buckets) and the **last 8 tool ticks** (time, name, gist).
- `src/server/activityservice.ts`: `get(session)` returns per pane `ActivityItem { pane, at (last tick), since? (oldest kept tick when the 4000 cap is reached and it is newer than now - 23 h), recent: number[12] (tool+reply per 10 min, last 2 h, oldest first), hourly: number[24] (tool+reply per hour, last 24 h, oldest first), counts { tools, replies, prompts, msgIn, msgOut } over 24 h, last?: { at, summary } }`. The **summary** is plain words from the last tool ticks inside 30 minutes of the newest one: tool names grouped by verb, counting calls not files: read -> "Read once" / "Read N times", edit/write -> "Edited once" / "Edited N times", bash -> "Ran 1 command" / "Ran N commands", grep/find/ls -> "Searched" / "Searched N times", other -> "Used <name>" / "Used <name> N times"; one verb per summary (the most frequent), never a result. Cache 2 s, single-flight, answers capped at 64 KiB, `version` hash of the sent items (`same` when unchanged).
- Wire: client `{t:"team.activity", session, version?}`, server `{t:"team.activity", session, ok, items?, version, same?}` via one shared builder (`activityFrame()` in `src/shared/teamactivity.ts`, like `feedFrame`); refusals `no_conversation` / `limit` with ref `teamactivity:<session>` / bare `teamactivity`; per-connection cooldown 2 s, server-wide counter 2, no `historyInFlight` slot, no audit/log. The client polls every 5 s while a room is open.
- Security: the same guard as every other reader (own uid, not world-writable, one link, realpath containment); nothing of the text is kept (gists only through the existing whitelist and `cleanText`); counters only; no path/uid in any answer.

## Activity (client)

- `web/src/activitystore.ts` (hold/poll like `feedstore.ts`, `ACTIVITY_POLL_MS = 5000`, max 2 sessions, swallows `limit`/`no_conversation`).
- `RosterCard.tsx`: the row "Recent activity": 12 bars (`recent`), the summary + age ("Edited 3 times · 2m ago"), and a second small line "12 tool calls in the last hour" (sum of the last 6 `recent` buckets that are tool+reply; wording: "actions"). No data (non-pi, no file, feed not loaded): the old status line, unchanged. Bars are CSS classes with 8 levels (no `style` attribute) or SVG attributes; colour from tokens; bars are `aria-hidden`, the text carries the meaning.
- `AgentDrawer.tsx`: block **Activity (24 h)**: 24 hourly bars with the labels "24 h ago" and "now", the counts line "Tool calls N · Replies N · Asked N · Sent N", "Busiest hour: 14:00 (N actions)" when counts > 0, and "No activity in the last 24 hours" when all zero (honest empty). A pi agent with no readable file: "No activity data for this agent".
- Honesty rules: "actions" = tool calls + replies from the agent's own session file; "Asked" = messages and prompts it received; nothing about success; the file is the agent's own record (same limit as the thread).

## Known limits (to document)

pi agents of host sessions only; 24 hours only; the first read after a server restart is bounded to 64 MiB per file in total budget (bars fill in over a few polls); a file claimed by two panes is attributed to neither; counts are the agent's own record (a same-uid process can write the file); hours follow the server clock (the browser shows them in its own zone).

## What is left to the builders

Bucket maths details, exact class names and levels, CSS values (tokens only), the verb table edge cases.
