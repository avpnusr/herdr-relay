# Spike: herdr `agent.prompt` for the reply box (T1)

Run 2026-12-04, herdr 0.9.5, Linux, throwaway sessions `webui-test-reply<6 alnum>` only (every CLI call `herdr --session <name>`, `HERDR_*` and the launcher's API tokens removed from the child env;
every socket call goes through one function that asserts the socket path of `session list --json` contains the throwaway name and `/sessions/<name>/`). Tool: `scripts/spike-reply-trace.mjs [core|pi|all]`.
Three earlier throwaways (a failed first design, a Ctrl-D key-name probe, a symlink probe) were stopped and deleted the same way; `herdr session list --json` before and after every run is identical
(`default`, `myproject`, `docs-site`, `trading-bot` running, `release-bot` stopped), no `webui-test-reply*` left.

## Decision (D1-D7)

- **D1 A proven: YES.** `agent.prompt {target: "<pane id>", text}` over the socket (`requestOnce`) works with a pane id as `target`, no `wait`; it answers `{type:"agent_prompted", agent:{...}}` after the input was typed
  and Enter sent: **about 300-400 ms** (a refusal takes about 100 ms), independent of the text length up to the 4000 characters tried (403 ms). The CLI `herdr agent prompt <pane> <text>` behaves the same (rc 0; errors are JSON on stderr).
  **Caveat for every fixture:** herdr only accepts the prompt when the agent is the pane's **foreground process, judged by its name** (see D2). A `cat -v` pane marked with `report-agent --agent pi` is REFUSED (`agent_not_ready`, "no longer the pane foreground process"). A fixture needs a process NAMED `pi`: a symlink `pi` -> `/bin/cat` run as `<dir>/pi -v` works (also `pi` -> node and `pi` -> bash). `tests/e2e/stubs/pi` (the lifecycle stub) is a script named `pi` too.
- **D2 guards: herdr refuses non-agent panes itself -> freshGuard: not required.** A plain shell (never marked): `agent_not_found`. An agent whose program exited back to the shell prompt: herdr drops the agent entry **by itself within about 1 s** (the snapshot showed `unknown` and no `agents[]` entry 1 s after Ctrl-D), so there is **no stale agent status** after an exit, and the call gives `agent_not_found`. A shell marked as an agent with no process named like it: `agent_not_ready`. The agent process present but another program in front (`sleep 30` in a bash named `pi`): `agent_not_ready`, nothing typed. So herdr checks "an agent of this kind is the live foreground process" at call time; the hub's tree may be up to 5 s behind but herdr's check is live. Not testable here: an agent process in front that shows a permission dialog while reported `idle`/`done` (no way to make pi do that); `blocked` is refused (D5).
- **D3 delivery: raw pty keystrokes, NO bracketed paste, Enter separate -> `PROMPT_PASTE: false`.** A byte recorder (raw-mode process named `pi`) saw `"SPIKE-LF-1"` as one chunk and then `"\r"` as its own chunk about 300 ms later, for every call. LF inside the text arrives as a raw `\n` byte (`"SPIKE-LF-1\nSPIKE-LF-2"` one chunk), TAB as a raw TAB, **and ESC as a raw ESC** (`"x\u001b[201~y"` arrived verbatim: herdr passes everything through, so the normaliser must strip ESC and the other controls, as the design says). Effect of a raw LF: in bash it **submits early** (`echo L1\necho L2` ran two commands, the second typed after the first ran); in `cat -v` it is a line break; in real pi it is a newline inside ONE message (the model answered "one two" for both lines). TAB in bash is inserted as a tab character (`echo X<TAB>Y` printed `X Y`); in pi the message was submitted normally. Since other agents may submit on LF, keep the design's rule: TAB -> space and runs of LF -> one space.
- **D4 working agent: herdr neither queues nor refuses -> `PROMPT_STATUSES: ["idle","done"]` (keep `working` refused).** Marked-`working` stub pane: the text was typed into the pty like any other. Real pi mid-turn (a `sleep 14` tool call running): `agent.prompt` returned ok (402 ms) and pi showed `Steering: SPIKE-MID-TURN ...` in its own queue, delivered after the running tool call finished; it then answered "queued". That is pi's own steering feature, not herdr's: another agent could take the text as an answer to a prompt, a dialog or a running program. Allowing `working` for pi only would be a later, explicit decision. Superseded for pi agents on 2026-12-19: working is allowed when `agent === "pi"`; reason: pi's own steering queue.
- **D5 error codes (exact strings, `requestOnce` rejects with `Error(code)`):** missing pane id `w9:p99` -> `agent_not_found`; malformed target `not-a-pane` -> `agent_not_found`; plain shell -> `agent_not_found`; exited agent -> `agent_not_found`; blocked-marked pane -> `agent_blocked` (nothing typed); agent not the foreground process (child program in front, or no process named like the agent) -> `agent_not_ready`; empty text -> `empty_agent_prompt`; missing/wrongly typed params -> `invalid_request`. No timeout or `agent_prompt_stalled` without `wait`. Map for T3: `agent_blocked` -> `blocked`; `agent_not_found` and `agent_not_ready` -> `not_found` (the pane is not a promptable agent right now); `empty_agent_prompt`, `invalid_request` -> `failed` (our own validation should never let them through); anything else, and a broken connection after the request was written -> `unconfirmed`/`failed` as the plan says. The error `message` carries the pane id, never the text.
- **D6 pane id reuse: NO, within one server.** Six split+close cycles in one tab gave `w9:p2 ... w9:p7` (distinct, increasing); four workspace create+close gave `wB..wE` (pane `wX:p1`); each pane has a new `terminal_id` (`term_<hex>`, monotonic). Known from the M0 spike: after a server restart the same pane id comes back with a NEW `terminal_id`, so `gen` (hash of `terminal_id`) still protects that case. Keep `gen`.
- **D7 other.** (1) `agent.prompt` answers **after** the text and Enter were written to the pty (about 300 ms later), not after the agent accepted or answered it: "ok" means "typed", the turn starts afterwards (`working` appeared within the next read). (2) A refusal types nothing (screens unchanged for `agent_blocked`, `agent_not_found`, `agent_not_ready`). (3) E2E fixture for T7: run `<dir>/pi -v` (symlink to `cat`) in the pane and `report-agent --agent pi --state idle`; the text appears twice (tty echo plus cat output) and a second marked pane with `--state blocked` gives `agent_blocked`. A bare `cat -v` pane does not work (D1). (4) The one herdr error message read (`agent_not_ready`) names the pane id and never the text.

**Gate: D1 is YES, the plan continues (approach A).**

## Q1-Q7 table (case | call | reply or error code | what the pane showed | ms)

| # | case | call | reply | pane | ms |
|---|---|---|---|---|---|
| 1 | cat-named-pi pane marked idle | socket `agent.prompt {target: w2:p1, text: "SPIKE-LF-1"}` | `agent_prompted` | `SPIKE-LF-1` twice (tty echo + cat output): typed and Enter arrived | 402 |
| 1 | same pane | CLI `herdr agent prompt w2:p1 SPIKE-CLI-1` | rc 0 | `SPIKE-CLI-1` twice | not timed |
| 1 | a `cat -v` pane (process NOT named pi) marked idle | socket | `agent_not_ready` | nothing typed | 102 |
| 2a | plain shell, never marked | socket | `agent_not_found` | nothing typed | 101 |
| 2b | marked cat-named-pi, then Ctrl-D (`send-keys ctrl+d`): shell prompt back | socket | `agent_not_found` (snapshot: `unknown`, no agent entry after 1 s) | nothing typed | 101 |
| 2c | missing pane `w9:p99`; malformed `not-a-pane` | socket | `agent_not_found` both | - | 101 |
| 2d | blocked-marked | socket | `agent_blocked` | nothing typed | 100 |
| 2e | shell marked as agent, no process named pi | socket | `agent_not_ready` | nothing typed | 101 |
| 2f | bash named pi, `sleep 30` in front | socket | `agent_not_ready`; without `sleep` the same pane: ok | nothing typed | 101 / 401 |
| 3 | raw recorder named pi | one line / LF inside / TAB / ESC | all ok | chunks `text`, then `"\r"` 300 ms later; LF `\n`, TAB, ESC verbatim; no `ESC[200~` | 401 each |
| 4a | bash named pi | `echo X<TAB>Y` | ok | tab char inserted, output `X Y` | 302 |
| 4a | same | `echo L1<LF>echo L2` | ok | two commands ran (LF submits early) | 402 |
| 4b | cat -v | `a<TAB>b`, `SPIKE-LF-1<LF>SPIKE-LF-2` | ok | tab and a line break shown | 402 / 301 |
| 4c | real pi | `Reply with ok.<TAB>No tools.` | ok | submitted, pi worked | 402 |
| 4c | real pi | `Reply with the word one.<LF>Then reply with the word two. No tools.` | ok | ONE message with two lines, pi answered "one two" | 402 |
| 5 | working-marked cat-named-pi | socket | ok | text typed into the pty (echoed twice) | 302 |
| 5 | real pi mid-turn (`sleep 14` running) | socket | ok | `Steering: SPIKE-MID-TURN ...` queued in pi, answered "queued" after the tool call | 402 |
| 6 | six split+close in one tab; four workspace create+close | CLI | - | ids `wA:p2..p7`, `wB..wE`, never reused; new `terminal_id` each | - |
| 7 | codes | see D5 | `empty_agent_prompt`, `invalid_request` for bad params; 4000 chars ok | one delivery of 4000 chars, 403 ms | 403 |

## Raw logs (statuses, codes and timestamps only; no env, no prompts beyond the fixed markers)

`core` run (cat/bash/recorder panes, named-pi symlinks):

```
+     3 init  sessions before: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":true}
+    11 init  throwaway webui-test-replyc7aeyu, socket path checked
+   115 scen  Q1: agent.prompt {target: pane id, text} on a cat -v pane marked idle
+  1431 snap  pane.status=idle agents[]=pi/idle terminal_id=term_661d4e2840ca12
+  1834 prompt Q1 socket, no wait target=w2:p1 text="SPIKE-LF-1" -> ok (402 ms)
+  2941 cli   herdr agent prompt rc=0 (ok)
+  3745 scen  Q2: guards
+  4650 snap  plain shell: pane.status=unknown agents[]=absent terminal_id=term_661d4e2bb6d8b3
+  4751 prompt Q2a plain shell (unmarked) target=w3:p1 text="echo SPIKE-SHELL-A" -> ERR code=agent_not_found (101 ms)
+  7469 snap  Q2b after the agent program exited: pane.status=unknown agents[]=absent terminal_id=term_661d4e2d3fa0d4
+  7570 prompt Q2b marked pane, agent exited (shell prompt back) target=w4:p1 text="echo SPIKE-EXITED-B" -> ERR code=agent_not_found (101 ms)
+  8374 prompt Q2c missing pane id target=w9:p99 text="SPIKE-MISSING" -> ERR code=agent_not_found (101 ms)
+  8475 prompt Q2c2 malformed target target=not-a-pane text="SPIKE-MISSING" -> ERR code=agent_not_found (101 ms)
+  9685 snap  blocked: pane.status=blocked agents[]=pi/blocked terminal_id=term_661d4e3039b8d5
+  9786 prompt Q2d blocked-marked pane target=w5:p1 text="SPIKE-BLOCKED" -> ERR code=agent_blocked (100 ms)
+ 12199 prompt Q2f agent process (named pi) is the foreground target=w6:p1 text="echo SPIKE-FG-OK" -> ok (401 ms)
+ 13804 prompt Q2f agent process named pi, but `sleep 30` is the foreground (a program in front of the agent) target=w6:p1 text="echo SPIKE-FG-SLEEP" -> ERR code=agent_not_ready (101 ms)
+ 14410 scen  Q3: delivery, raw bytes with chunk boundaries (node raw-mode recorder)
+ 16519 prompt Q3 one line target=w7:p1 text="SPIKE-LF-1" -> ok (401 ms)
+ 17622 prompt Q3 LF inside target=w7:p1 text="SPIKE-LF-1\nSPIKE-LF-2" -> ok (402 ms)
+ 18724 prompt Q3 TAB inside target=w7:p1 text="a\tb" -> ok (401 ms)
+ 19826 prompt Q3 ESC inside (NOT an input rule, only to see what herdr passes) target=w7:p1 text="x\u001b[201~y" -> ok (401 ms)
+ 20530 scen  Q7: parameter errors, long text
+ 20631 prompt Q7 empty text params={"target":"w7:p1","text":""} -> ERR code=empty_agent_prompt (101 ms)
+ 20731 prompt Q7 text missing params={"target":"w7:p1"} -> ERR code=invalid_request (100 ms)
+ 20832 prompt Q7 target missing params={"text":"SPIKE-NOTARGET"} -> ERR code=invalid_request (101 ms)
+ 20933 prompt Q7 text is a number params={"target":"w7:p1","text":5} -> ERR code=invalid_request (101 ms)
+ 21336 prompt Q7 4000 chars params={"target":"w7:p1","text":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx -> ok (403 ms)
+ 22140 chunk last chunks after the 4000-char prompt: ["CHUNK 40937 \"x\\u001b[201~y\"","CHUNK 41237 \"\\r\"","CHUNK 42447 \"x*106","CHUNK 42747 \"\\r\""]
+ 22140 scen  Q4: LF and TAB in bash (marked agent) and cat -v
+ 24551 snap  bash marked: pane.status=idle agents[]=pi/idle terminal_id=term_661d4e3d420088
+ 24853 prompt Q4a bash TAB target=w8:p1 text="echo X\tY" -> ok (302 ms)
+ 26156 prompt Q4a bash LF target=w8:p1 text="echo L1\necho L2" -> ok (402 ms)
+ 27761 prompt Q4b cat -v TAB target=w2:p1 text="a\tb" -> ok (402 ms)
+ 28062 prompt Q4b cat -v LF target=w2:p1 text="SPIKE-LF-1\nSPIKE-LF-2" -> ok (301 ms)
+ 28966 scen  Q5 stub: a working-marked cat -v pane
+ 30176 snap  working: pane.status=working agents[]=pi/working terminal_id=term_661d4e43c46749
+ 30478 prompt Q5 working-marked pane target=w9:p1 text="SPIKE-WORKING" -> ok (302 ms)
+ 31283 snap  working after: pane.status=working agents[]=pi/working terminal_id=term_661d4e43c46749
+ 31283 scen  Q6: pane id reuse after close+recreate (one tab; then workspaces)
+ 31296 reuse split #1: pane_id=wA:p2 terminal_id=term_661d4e45faeaab
+ 31558 reuse split #2: pane_id=wA:p3 terminal_id=term_661d4e463c035c
+ 31819 reuse split #3: pane_id=wA:p4 terminal_id=term_661d4e467bb4dd
+ 32082 reuse split #4: pane_id=wA:p5 terminal_id=term_661d4e46bb64de
+ 32345 reuse split #5: pane_id=wA:p6 terminal_id=term_661d4e46fbae9f
+ 32606 reuse split #6: pane_id=wA:p7 terminal_id=term_661d4e473bd3410
+ 32862 reuse pane ids across 6 create+close: wA:p2 wA:p3 wA:p4 wA:p5 wA:p6 wA:p7 -> distinct=6
+ 32866 reuse workspace #1: wB pane_id=wB:p1 terminal_id=term_661d4e477b92511
+ 33125 reuse workspace #2: wC pane_id=wC:p1 terminal_id=term_661d4e47bafe112
+ 33384 reuse workspace #3: wD pane_id=wD:p1 terminal_id=term_661d4e47fa3cc13
+ 33644 reuse workspace #4: wE pane_id=wE:p1 terminal_id=term_661d4e483985314
+ 33899 reuse workspace/pane ids: wB/wB:p1 wC/wC:p1 wD/wD:p1 wE/wE:p1 -> distinct=4
+ 35105 clean session delete rc=0
+ 35108 clean sessions after: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":true}
+ 35108 clean other sessions unchanged: true; throwaway gone: true
```

`pi` run (real pi, `--no-extensions` plus the model provider and herdr's state extension, `ollama-cloud/glm-5.3-flash`):

```
+     3 init  sessions before: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":true}
+    11 init  throwaway webui-test-replyboq7m3, socket path checked
+   111 scen  real pi: Q4c (LF/TAB) and Q5 (mid-turn)
+  3835 snap  pi ready: pane.status=idle agents[]=pi/idle terminal_id=term_661d4df30d7e82
+  4237 prompt Q1 real pi target=w2:p1 text="Reply with the single word ok. No tools." -> ok (402 ms)
+  6798 snap  pi after Q1: pane.status=done agents[]=pi/done terminal_id=term_661d4df30d7e82
+  7199 prompt Q4c real pi TAB target=w2:p1 text="Reply with ok.\tNo tools." -> ok (401 ms)
+  9659 prompt Q4c real pi LF target=w2:p1 text="Reply with the word one.\nThen reply with the word two. No tools." -> ok (402 ms)
+ 12169 scen  Q5 real pi: a prompt while pi is mid-turn
+ 12571 prompt Q5 start a long turn target=w2:p1 text="Run the bash command `sleep 14` and then reply with the word done." -> ok (402 ms)
+ 16927 snap  pi mid-turn: pane.status=working agents[]=pi/working terminal_id=term_661d4df30d7e82
+ 17328 prompt Q5 MID-TURN prompt target=w2:p1 text="SPIKE-MID-TURN reply with the word queued. No tools." -> ok (401 ms)
+ 34879 snap  pi later: pane.status=done agents[]=pi/done terminal_id=term_661d4df30d7e82
+ 36012 clean session delete rc=0
+ 36015 clean sessions after: {"default":true,"myproject":true,"docs-site":true,"release-bot":false,"trading-bot":true}
+ 36015 clean other sessions unchanged: true; throwaway gone: true
```
