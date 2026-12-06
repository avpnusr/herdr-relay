# Spike: herdr tab rename for the tab-rename feature (T1)

Run 2026-12-05, herdr 0.9.5, Linux, one throwaway session `webui-test-tabren<6 alnum>` (every CLI call `herdr --session <name>`, `HERDR_*` and the launcher's API tokens removed from the child env; every socket call goes through one
function that asserts the socket path from `session list --json` contains the throwaway name and `/sessions/<name>/`). Tool: `scripts/spike-tab-rename-trace.mjs`. `herdr session list --json` before and after is identical
(`default`, `myproject`, `docs-site` running, `release-bot` and `trading-bot` stopped, as before the run); no `webui-test-tabren*` left. Only throwaway tabs were renamed.

## Decision (D1-D8)

- **D1 method: YES.** Socket method **`tab.rename`**, params **`{tab_id: "<tab id>", label: "<string>"}`** (both required; the schema `TabRenameParams` says the same). Reply `{type:"tab_info", tab:{tab_id, workspace_id, number, label, focused, pane_count, agent_status}}` with the NEW label,
  **1-2 ms when the socket was just used, about 100 ms on an idle one** (the first call of a burst took 106 ms; herdr's idle tick). Wrong param names (`tab`, `id`), no params, a missing `label`, a non-string `label` -> `invalid_request`; an unknown extra key is **ignored** (the rename happens).
  CLI for comparison: `herdr tab rename <TAB_ID> <LABEL>...` (rc 0, JSON `{id, result:{tab:{...}, type:"tab_info"}}`); the label would sit in the argument list, so the socket stays the path. Gate passed: approach A (socket) continues.
- **D2 label limit: herdr has NONE.** 1, 40, 41, 80, 200 and 1000 characters were all accepted and stored byte-identical; no truncation. An **empty** label and a **whitespace-only** label (`"   "`) are accepted and stored as is; leading/trailing spaces are kept (`"  TABREN-PAD  "`).
  So **`TAB_LABEL_MAX = min(40, herdr's limit) = 40`**, and every rule (empty, whitespace, length, trim) is OURS alone: herdr will not refuse anything.
- **D3 tab id reuse: NO.** Create + close the highest tab 8 times in `w1` gave `w1:t3 ... w1:t9, w1:tA`, and 8 times in `w2` gave `w2:t2 ... w2:t9`: all 16 distinct, increasing (base32 digits). Closing a MIDDLE tab (`w2:tA`, with `w2:tB` still open) and creating again gave `w2:tC`, not `w2:tA`.
  The tab `number` also keeps counting (`12` for `w2:tC`). **`RENAME_NEEDS_FROM = false`** within one server. (After a server restart ids come back as in the M0 spike notes; the hub's `instance` already covers that: the message carries the instance.)
- **D4 error codes (exact strings; `requestOnce` rejects with `Error(code)`):** missing tab `w1:tZZZ`, missing workspace `w99:t1`, wrong shape `not-a-tab`, empty id, a pane id (`w1:p1`) and a workspace id (`w1`) as `tab_id` -> **`tab_not_found`** (all six; a pane or workspace id never renames anything);
  wrong or missing params, wrong types -> **`invalid_request`**; there is **no "bad label" code** (D2). Map for R2: `tab_not_found` -> `not_found`; `invalid_request` and anything else -> `failed`. The messages carry ids, never the label (none seen).
- **D5 `tab.renamed` event: YES.** On an `events.subscribe` connection with `{type:"tab.renamed"}` the event arrives with the **underscore name `tab_renamed`**: `{event:"tab_renamed", data:{label, tab_id, type:"tab_renamed", workspace_id}}` (it carries the new label), **about 100 ms after the call** (same instant as the reply; the measurement is the 50 ms poll). The next `session.snapshot` already shows the new label right after the reply (the first snapshot, taken straight after the call, had it; 105 ms in the event test).
  It **fires for an unchanged label too** (same label renamed again: 1 new event) and for a **CLI rename** (1 event). The hub's `GLOBAL_SUBS` already lists `tab.renamed`, so another client's rename invalidates the tree like any other event.
- **D6 read a label back (e2e):** `herdr --session <throwaway> tab list [--workspace <W>]` -> `{id, result:{tabs:[{tab_id, workspace_id, number, label, focused, pane_count, agent_status}]}}`; `herdr --session <s> tab get <TAB_ID>` -> `{id, result:{tab:{...same fields}, type:"tab_info"}}`. The field is **`label`**.
- **D7 duplicates: herdr does not refuse.** Two tabs with `TABREN-A` in one workspace, the same label in another workspace, and a case variant (`tabren-a`) were all accepted. The duplicate rule (same session, case-insensitive, per the design) is OURS.
- **D8 unusual characters (informational): herdr stores everything raw.** ESC (`\u001b[31m`), U+2028, NBSP, a tag character (U+E0041), a double-width pair (U+6F22 U+5B57), U+200B, a bidi override (U+202E), **NUL, LF and TAB** were all accepted and returned unchanged by the next snapshot. So **the normaliser is the only line of defence** and must strip all of them
  (control characters including NUL/LF/TAB, ESC, C1, line/paragraph separators, NBSP-class spaces, zero-width, tag characters, bidi controls as the design says); team scripts and agents that read tab labels see exactly what is stored.

**Gate: D1 is YES, the plan continues.** Constants: `TAB_LABEL_MAX = 40`, `RENAME_NEEDS_FROM = false`.

## Q1-Q8 table (case | call | reply or error code | what a snapshot showed | ms)

| # | case | call | reply | snapshot | ms |
|---|---|---|---|---|---|
| 1 | existing tab | `tab.rename {tab_id:"w1:t1", label:"TABREN-1"}` | `tab_info` (new label) | label `TABREN-1` | 106 |
| 1 | wrong names / none / missing label / number | `{tab,label}`, `{id,label}`, `{}`, `{tab_id}`, `{tab_id,label:5}` | `invalid_request` each | unchanged | 0-101 |
| 1 | extra key | `{tab_id,label,extra:1}` | ok (key ignored) | renamed | 1 |
| 1 | CLI | `herdr tab rename w1:t1 TABREN-CLI` | rc 0 | renamed | - |
| 2 | 1 / 40 / 41 / 80 / 200 / 1000 chars | `tab.rename` | all ok | stored identical | 1-2 |
| 2 | empty / `"   "` / `"  TABREN-PAD  "` | `tab.rename` | all ok | `""` / `"   "` / kept padding | 1 |
| 3 | 8x create+close top tab in `w1`, 8x in `w2` | CLI | - | `w1:t3..tA`, `w2:t2..t9`, 16 distinct | - |
| 3 | close a middle tab, create | CLI | - | `w2:tC` (no reuse) | - |
| 4 | `events.subscribe {type:"tab.renamed"}` | rename | event `tab_renamed` with the label | label visible | about 100 |
| 4 | same label again / CLI rename | rename | 1 event each | - | - |
| 5 | `w1:tZZZ`, `w99:t1`, `not-a-tab`, `""`, pane id, workspace id | `tab.rename` | `tab_not_found` each | all tabs untouched | 0-1 |
| 6 | same label, other tab / other workspace / case variant | `tab.rename` | ok each | duplicates present | 0-1 |
| 7 | read back | `herdr tab list [--workspace W]`, `herdr tab get <id>` | JSON with `label` | - | - |
| 8 | ESC, U+2028, NBSP, U+E0041, wide, U+200B, U+202E, NUL, LF, TAB | `tab.rename` | all ok | all returned unchanged | 0-1 |

## Raw log (statuses, codes, markers and timestamps only; no env; long labels shortened)

```
+     4 init  sessions before: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":false}
+    12 init  throwaway webui-test-tabren84f205, socket path checked
+   274 init  ws1=w1 ws2=w2 tabA=w1:t1 tabB=w1:t2
+   274 scen  Q1: tab.rename {tab_id, label}
+   380 call  Q1 ok tab.rename {"tab_id":"w1:t1","label":"TABREN-1"} -> ok (106 ms)
+   481 snap  label now: "TABREN-1"
+   582 call  Q1 param tab tab.rename {"tab":"w1:t1","label":"TABREN-X"} -> ERR code=invalid_request (101 ms)
+   583 call  Q1 param id tab.rename {"id":"w1:t1","label":"TABREN-X"} -> ERR code=invalid_request (1 ms)
+   584 call  Q1 no params tab.rename {} -> ERR code=invalid_request (1 ms)
+   685 call  Q1 label missing tab.rename {"tab_id":"w1:t1"} -> ERR code=invalid_request (101 ms)
+   685 call  Q1 label number tab.rename {"tab_id":"w1:t1","label":5} -> ERR code=invalid_request (0 ms)
+   686 call  Q1 extra key tab.rename {"tab_id":"w1:t1","label":"TABREN-1b","extra":1} -> ok (1 ms)
+   787 snap  label now: "TABREN-1b"
+   793 cli   herdr tab rename rc=0 (ok, JSON on stdout)
+   794 scen  Q2: label lengths
+   795 call  Q2 len 1 tab.rename {"tab_id":"w1:t1","label":"L"} -> ok (1 ms)
+   896 snap  len 1: accepted, stored length 1 (identical)
+   898 call  Q2 len 40 tab.rename {"tab_id":"w1:t1","label":"LLLLLLLLLLLLLLLLLLLL\u{2026}"} -> ok (2 ms)
+   900 snap  len 40: accepted, stored length 40 (identical)
+   901 call  Q2 len 41 tab.rename {"tab_id":"w1:t1","label":"LLLLLLLLLLLLLLLLLLLL\u{2026}"} -> ok (1 ms)
+   901 snap  len 41: accepted, stored length 41 (identical)
+   902 call  Q2 len 80 tab.rename {"tab_id":"w1:t1","label":"LLLLLLLLLLLLLLLLLLLL\u{2026}"} -> ok (1 ms)
+   904 snap  len 80: accepted, stored length 80 (identical)
+   909 call  Q2 len 200 tab.rename {"tab_id":"w1:t1","label":"LLLLLLLLLLLLLLLLLLLL\u{2026} -> ok (5 ms)
+  1010 snap  len 200: accepted, stored length 200 (identical)
+  1012 call  Q2 len 1000 tab.rename {"tab_id":"w1:t1","label":"LLLLLLLLLLLLLLLLLLLL\u{2026} -> ok (2 ms)
+  1013 snap  len 1000: accepted, stored length 1000 (identical)
+  1014 call  Q2 empty tab.rename {"tab_id":"w1:t1","label":""} -> ok (1 ms)
+  1014 snap  after empty: ""
+  1015 call  Q2 whitespace tab.rename {"tab_id":"w1:t1","label":"   "} -> ok (1 ms)
+  1016 snap  after whitespace: "   "
+  1016 call  Q2 padded tab.rename {"tab_id":"w1:t1","label":"  TABREN-PAD  "} -> ok (0 ms)
+  1017 snap  after padded: "  TABREN-PAD  "
+  1019 call  Q2 reset tab.rename {"tab_id":"w1:t1","label":"TABREN-A"} -> ok (2 ms)
+  1019 scen  Q3: tab id reuse (create + close the highest tab, 8 times, two workspaces)
+  1027 reuse w1 create #1: tab_id=w1:t3
+  1262 reuse w1 create #2: tab_id=w1:t4
+  1397 reuse w1 create #3: tab_id=w1:t5
+  1535 reuse w1 create #4: tab_id=w1:t6
+  1668 reuse w1 create #5: tab_id=w1:t7
+  1808 reuse w1 create #6: tab_id=w1:t8
+  1942 reuse w1 create #7: tab_id=w1:t9
+  2077 reuse w1 create #8: tab_id=w1:tA
+  2209 reuse w2 create #1: tab_id=w2:t2
+  2342 reuse w2 create #2: tab_id=w2:t3
+  2475 reuse w2 create #3: tab_id=w2:t4
+  2609 reuse w2 create #4: tab_id=w2:t5
+  2741 reuse w2 create #5: tab_id=w2:t6
+  2875 reuse w2 create #6: tab_id=w2:t7
+  3009 reuse w2 create #7: tab_id=w2:t8
+  3141 reuse w2 create #8: tab_id=w2:t9
+  3268 reuse ids: w1:t3 w1:t4 w1:t5 w1:t6 w1:t7 w1:t8 w1:t9 w1:tA w2:t2 w2:t3 w2:t4 w2:t5 w2:t6 w2:t7 w2:t8 w2:t9 -> distinct=16 of 16
+  3394 reuse middle close: created w2:tA and w2:tB, closed w2:tA, created w2:tC -> reused false
+  3394 scen  Q4: tab.renamed event
+  4097 event first rename: 1 event(s), arrived 102 ms after the call, shape {"data":{"label":"TABREN-EV1","tab_id":"w1:t2","type":"tab_renamed","workspace_id":"w1"},"event":"tab_renamed"}
+  4100 snap  snapshot shows the new label 105 ms after the call (polled from 102 ms)
+  5302 event same label again: 1 new event(s)
+  6107 event CLI rename rc=0: 1 new event(s)
+  6107 event subscription lost
+  6107 scen  Q5: bad targets
+  6108 call  Q5 missing tab tab.rename {"tab_id":"w1:tZZZ","label":"TABREN-NOPE"} -> ERR code=tab_not_found (1 ms)
+  6109 call  Q5 missing ws tab.rename {"tab_id":"w99:t1","label":"TABREN-NOPE"} -> ERR code=tab_not_found (1 ms)
+  6109 call  Q5 wrong shape tab.rename {"tab_id":"not-a-tab","label":"TABREN-NOPE"} -> ERR code=tab_not_found (0 ms)
+  6110 call  Q5 empty id tab.rename {"tab_id":"","label":"TABREN-NOPE"} -> ERR code=tab_not_found (1 ms)
+  6111 call  Q5 pane id as tab_id tab.rename {"tab_id":"w1:p1","label":"TABREN-NOPE"} -> ERR code=tab_not_found (0 ms)
+  6112 call  Q5 workspace id as tab_id tab.rename {"tab_id":"w1","label":"TABREN-NOPE"} -> ERR code=tab_not_found (1 ms)
+  6112 snap  tabs untouched: ["TABREN-A","TABREN-EV2","1","TABREN-M2","TABREN-M3"]
+  6112 scen  Q6: duplicate labels
+  6113 call  Q6 same label on another tab (same workspace) tab.rename {"tab_id":"w1:t2","label":"TABREN-A"} -> ok (0 ms)
+  6114 snap  labels: ["TABREN-A","TABREN-A"]
+  6114 call  Q6 same label in the other workspace tab.rename {"tab_id":"w2:tC","label":"TABREN-A"} -> ok (0 ms)
+  6115 call  Q6 case variant tab.rename {"tab_id":"w1:t2","label":"tabren-a"} -> ok (1 ms)
+  6115 call  Q6 restore tab.rename {"tab_id":"w1:t2","label":"TABREN-B"} -> ok (0 ms)
+  6115 scen  Q7: reading labels back through the CLI
+  6119 cli   herdr tab list rc=0 keys=["id","result"] first={"agent_status":"unknown","focused":true,"label":"TABREN-A","number":1,"pane_count":1,"tab_id":"w1:t1","workspace_id":"w1"}
+  6122 cli   herdr tab list --workspace w1 rc=0 labels=[["w1:t1","TABREN-A"],["w1:t2","TABREN-B"]]
+  6125 cli   herdr tab get w1:t2 rc=0 out={"id":"cli:tab:get","result":{"tab":{"agent_status":"unknown","focused":false,"label":"TABREN-B","number":2,"pane_count":1,"tab_id":"w1:t2","workspace_id":"w1"},"type"
+  6126 scen  Q8: unusual characters (raw to herdr)
+  6126 call  Q8 esc tab.rename {"tab_id":"w1:t2","label":"TABREN-\u001b[31mred"} -> ok (0 ms)
+  6127 snap  esc: sent "TABREN-\u001b[31mred" -> stored "TABREN-\u001b[31mred" (accepted; kept as sent)
+  6128 call  Q8 ls tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u{2028}b"} -> ok (1 ms)
+  6129 snap  ls: sent "TABREN-a\u{2028}b" -> stored "TABREN-a\u{2028}b" (accepted; kept as sent)
+  6130 call  Q8 nbsp tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u{A0}b"} -> ok (1 ms)
+  6131 snap  nbsp: sent "TABREN-a\u{A0}b" -> stored "TABREN-a\u{A0}b" (accepted; kept as sent)
+  6131 call  Q8 tag tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u{E0041}b"} -> ok (0 ms)
+  6133 snap  tag: sent "TABREN-a\u{E0041}b" -> stored "TABREN-a\u{E0041}b" (accepted; kept as sent)
+  6133 call  Q8 wide tab.rename {"tab_id":"w1:t2","label":"TABREN-\u{6F22}\u{5B57}"} -> ok (0 ms)
+  6134 snap  wide: sent "TABREN-\u{6F22}\u{5B57}" -> stored "TABREN-\u{6F22}\u{5B57}" (accepted; kept as sent)
+  6135 call  Q8 zwsp tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u{200B}b"} -> ok (1 ms)
+  6135 snap  zwsp: sent "TABREN-a\u{200B}b" -> stored "TABREN-a\u{200B}b" (accepted; kept as sent)
+  6136 call  Q8 bidi tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u{202E}b"} -> ok (1 ms)
+  6137 snap  bidi: sent "TABREN-a\u{202E}b" -> stored "TABREN-a\u{202E}b" (accepted; kept as sent)
+  6137 call  Q8 nul tab.rename {"tab_id":"w1:t2","label":"TABREN-a\u0000b"} -> ok (0 ms)
+  6138 snap  nul: sent "TABREN-a\u0000b" -> stored "TABREN-a\u0000b" (accepted; kept as sent)
+  6139 call  Q8 newline tab.rename {"tab_id":"w1:t2","label":"TABREN-a\nb"} -> ok (1 ms)
+  6140 snap  newline: sent "TABREN-a\nb" -> stored "TABREN-a\nb" (accepted; kept as sent)
+  6140 call  Q8 tab tab.rename {"tab_id":"w1:t2","label":"TABREN-a\tb"} -> ok (0 ms)
+  6141 snap  tab: sent "TABREN-a\tb" -> stored "TABREN-a\tb" (accepted; kept as sent)
+  6141 call  Q8 restore tab.rename {"tab_id":"w1:t2","label":"TABREN-B"} -> ok (0 ms)
+  7249 clean session delete rc=0
+  7252 clean sessions after: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":false}
+  7252 clean other sessions unchanged: true; throwaway gone: true
```
