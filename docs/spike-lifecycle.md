# Lifecycle spike results (Task 0, herdr 0.9.5, Linux, 2026-11-28)

Run against throwaway sessions `webui-test-spk*` only (started as the spec's transient service unless noted); the user's sessions (`default`, `myproject`, `release-action`)
were only read with `session list --json`, `status --json` and `pane list`. Every throwaway session, unit and temp dir was removed afterwards.
Each item: `observed:` what happened, `decision:` what the tasks do with it. Never printed: secret values (only whether the launcher's warning line appears).

Common recipe: `systemd-run --user --collect --quiet --unit=herdr-webui-<name>-<8hex>.service --property=Type=simple --property=KillMode=control-group
--property=TimeoutStopSec=15s --property=StandardOutput=null --property=UnsetEnvironment="HERDR_SESSION ..." --setenv=PATH=<p> --setenv=HOME --setenv=LANG -- herdr --session <name> server`,
called with the caller's `HERDR_*` removed. After it the unit is `active` with a MainPID within about 0.3 s.

## (a) The real launcher and the secrets

observed:
- `~/.local/bin/pi` is a shell script: `sops -d ... | jq ...` then `exec ~/.pi/agent/bin/pi`; on failure it prints `pi: secrets not loaded (...)` to stderr and starts pi anyway.
  `sops` lives only in `~/.linuxbrew/bin`, `jq` in `/usr/bin`.
- Launcher run with `env -i HOME=$HOME PATH=~/.local/bin:<node dir>:/usr/local/bin:/usr/bin:/bin` (the unit's default path, no linuxbrew): **`pi: secrets not loaded` appears**, `pi --version` still prints `1.7.0`.
  The same with `~/.linuxbrew/bin` in that PATH: **the line is absent**.
- The server (and so every pane) gets exactly `PATH` as set by `--setenv`, `HOME`, `LANG`, and the manager's own `SSH_AUTH_SOCK` (pointing at herdr's own `herdr.sock.agent`), `INVOCATION_ID`; no `HERDR_*`.
- **The pane is the user's interactive bash** (`~/.bashrc`: `alias pi=~/.local/bin/pi`, prepends `~/.local/bin`, runs `brew shellenv`). Typing `pi` in a web-started pane (`pi --version` with
  `sessionPath` = unit default) printed no warning line: the shell restores the linuxbrew PATH itself, so the secrets load even without linuxbrew in `sessionPath`.

decision: keep `~/.linuxbrew/bin` in the default `sessionPath` when it exists (spec default): it is what makes a pane with a bare shell (no brew in its rc files) work, and costs nothing.
A default-value test (Task 1) should pin that the default contains the `sops` directory. Task 3 does not need to check the warning line at runtime. Document that the pane's own shell startup files decide the PATH of `pi`.

## (b) `--setenv=LANG` with LANG unset, and `UnsetEnvironment=`

observed:
- `env -u LANG systemd-run ... --setenv=LANG` does **not** skip the variable: the unit gets `LANG=` (empty), overriding the manager's `en_US.UTF-8`. (An empty `LANG` means the C locale in every pane.)
  The same holds for any name-only `--setenv=NAME` whose value is not in the caller's environment, e.g. `XDG_CONFIG_HOME`.
- `--property=UnsetEnvironment="A B C"` (ONE argv element, names separated by spaces) works, also for names set by `--setenv` in the same call, and names that are not set are fine.
  A comma list (`A,B`) fails: `Failed to start transient service unit: Invalid UnsetEnvironment= list.`

decision: Task 3 builds `--setenv=LANG` and `--setenv=XDG_CONFIG_HOME` **only when `process.env` has a non-empty value** (otherwise the manager's value applies); `HOME` is always set. The `UnsetEnvironment` value is one space-joined argv element exactly as in the spec.

## (c) What `herdr server` writes

observed: stdout stays empty. stderr gets a 4-line banner (`herdr server running ...`, `api socket: <path>`, `client socket: <path>`, `logs: <path>`, `did you mean to open the Herdr TUI?`).
A marker echoed in a pane, a failed command and an `agent start` appeared in neither stream (0 hits) nor in `herdr-server.log` (which holds only request metadata). Under the unit the journal contains only systemd's `Started ...` line.
A SIGKILLed server leaves its session dir with stale sockets: the session lists `running:false` and `session delete` works.

decision: `StandardOutput=null` as in the spec is right; stderr may go to the journal (no pane data).

## (d) How herdr decides pi is ready (`agent start`)

observed:
- `herdr agent start <name> --kind pi --pane <id> [--timeout MS]` requires the pane at an **interactive shell prompt** and **types the bare word `pi`** into it. Proof: `--kind kimi` printed `bash: kimi: command not found`
  in the pane, then `{"error":{"code":"timeout","message":"timed out waiting for agent startup"}}` after `--timeout`. `--timeout` must be above 3000 and at most 300000 ms (default 30000); a smaller value is
  `invalid_agent_timeout` immediately.
- Success needs the pane's **foreground process name** to be `pi` (`herdr pane process-info --pane P`): a stub `#!/bin/sh` script named `pi` that prints a marker and then **runs** `sleep 600` (no `exec`) was
  ready after **3.6 s** (`agent_started`, `interactive_ready:true`, `agent_status:"idle"`). The same stub with `exec sleep 600` (foreground name `sleep`) was **never** ready: it ran to the full `--timeout` and failed with the `timeout` error.
- The shell resolves `pi` through its own startup files: with the user's `~/.bashrc` the alias `pi=~/.local/bin/pi` wins over any stub directory in `sessionPath` (`type -a pi` shows the alias first, then `~/.local/bin/pi`, `~/.pi/agent/bin/pi`).
- With `--setenv=HOME=<tmp home> --setenv=XDG_CONFIG_HOME=/home/<user>/.config`: herdr honours `XDG_CONFIG_HOME` (the session dir stays `~/.config/herdr/sessions/<name>`, `session list` shows it), the pane shell reads the tmp home's `.bashrc`
  (`export PATH=<stubdir>:$PATH`, no alias) and `type -a pi` is the stub only. `herdr agent start pi --kind pi` then returned `agent_started` in 3.6 s and the marker file was written.
- Not run: the real pi through `agent start` (it would load the user's extensions and secrets); the spec's note "pi starts in about 3 s" stands.

decision: the e2e (Task 10) runs the app with `HOME=<tmp home>` (`.bashrc` + `.profile` putting the stub dir first; the stub must **not** `exec` its long-running child, e.g. `sleep 600` as a child, and writes the marker file) and `XDG_CONFIG_HOME` set to the real config dir so the
server, the app and the harness agree on the session dir. `sessionPath` alone cannot inject a stub. The app passes `XDG_CONFIG_HOME` through (spec) and Task 3 maps the `timeout` error of `agent start` to its own `agent_unavailable`/`timeout`
(the CLI exits non-zero with `{error:{code:"timeout"}}`); its `agent start` timeout may stay at 75 s (`--timeout 75000`; the CLI default is only 30 s).

## (e) Default session addressing

observed: `herdr --session default pane list` and `herdr --session default status --json` return exactly what the same commands return without `--session` (socket `~/.config/herdr/herdr.sock`, `pane list` shows the same pane `wD:p1`).
`herdr session list --json` returns `{"sessions":[{"default":true,"name":"default","running":true,"session_dir":"/home/<user>/.config/herdr","socket_path":".../herdr.sock"}, {"default":false,"name":"myproject",...}, ...]}`; only `default` carries `true`.
`status --json` reports `"session": null` for both forms.

decision: `--session default` is fine for every command (start of the default session too: `herdr --session default server` was not run, it would touch the user's running default; the spec's fallback "start without `--session`" is not needed for addressing).
The CLI wrapper must map the `default` flag from `session list --json` (`cli.ts` drops it today), never the literal name.

## (f) Horizontal clipping

Probe: `scripts/spike-clip.mts` and `scripts/spike-stale.mts`, run from a scratch copy of HEAD with two patches (not committed to the product): `PaneTerminal.tsx` records `frame.width`, `fit.proposeDimensions()`, `bufferCols`, `term.cols` and the font in `window.__dbg[pane]`;
`streams.ts` reads the observe width from `OBS_COLS`. Throwaway session, pty widened to **250** columns with the harness `widen()`, a line of exactly 250 characters ending in `E` (`stty size` confirmed `40 250`).

| view @ window | observe width | frame.width | term.cols | bufferCols | fit.cols | font | visible line | `E` visible |
|---|---|---|---|---|---|---|---|---|
| single @1400 | 200 | 200 | 200 | 200 | 234 | 9 | 200 chars | no |
| zoom @1400 | 200 | 200 | 200 | 200 | 234 | 9 | 200 | no |
| single/zoom @2200 | 200 | 200 | 200 | 200 | 218 | 15 | 200 | no |
| single/zoom @1400 | **320** | 320 | 320 | **250** | 234 | **8** | 250 | yes in the buffer, **but the last ~12 columns lie outside the body** |
| single/zoom @2200 | 320 | 320 | 320 | 250 | 281 | 12 | 250 | yes, fits |

observed:
1. **Cause 1 (proven):** with observe at 200 the frame is cropped by herdr to 200 columns while the pty is 250: the last 50 characters (including the `E`) never reach the client; nothing in the client can show them. At 320 the frame is 320 wide, `bufferCols` is the correct used width (250, not 320), the whole line is in the buffer.
2. **Cause 2 (proven, `spike-stale.mts`):** after control + release (server records `appliedSizes` = 119 cols for the pane), the pty was widened to 250 from outside and the pane observed again: `frame.width` stayed **119**. Observe uses `appliedSizes` before the generous 200.
3. **Cause 3 (new, client):** at 320 observe in a 1400 px window (stage 1188 px) the font hits the **8 px floor** (5.0 px per column): 250 columns need 1250 px, the stage is 1188 px and `scrollWidth == clientWidth` (the body clips, it does not scroll): the right 62 px (about 12 columns) are hidden. At 2200 px the font is 12 and the line fits.
   The stale used-width estimate (suspect 3) was not the cause here: `bufferCols` followed the content (200 -> 250).

decision:
- Observe width 200 -> **320** is allowed by this evidence (cause 1); the memory cost stays as the spec estimates it. Task 3/2: `streams.test.ts` expectation moves to 320.
- Observe streams must **not** take their size from `appliedSizes` (cause 2): only control (re)spawns use it; or drop the entry on release/pty change. Task 2/backend decides, with a test: control+release, widen, observe -> requested width stays 320.
- Task 9: when the used columns do not fit the stage at the 8 px floor the frame must scroll horizontally (or be cropped knowingly with a hint); it must not clip silently (cause 3). Test with a 250-column line at 1400 px.

## Cleanup

All `webui-test-spk*` sessions and `herdr-webui-webui-test-spk*` units were stopped and deleted (`systemctl --user list-units 'herdr-webui-*'` empty, `~/.config/herdr/sessions` holds only `myproject`, `release-action`); scratch dir `/tmp/spk` removed.

## Appendix: the scratch patches of the clipping probe

In a copy of HEAD (`git archive HEAD | tar -x -C <dir>`, `node_modules` symlinked, `npx vite build --config web/vite.config.ts`), never in the product:
- `src/server/streams.ts`: `cols: 200` in `spawnSize` -> `cols: Number(process.env.OBS_COLS ?? 200)`.
- `web/src/PaneTerminal.tsx`: at the end of `refit` set `window.__dbg[pane] = { variant, fitCols, fitRows (fit.proposeDimensions()), bufCols (bufferCols(...)), termCols, termRows, font, wrapW, parentW, screenW }`
  and right after `L.made?.applyFrame(m)` add `frameW: m.width, frameH: m.height` to the same object.
Then `OBS_COLS=200|320 timeout 300 node scripts/spike-clip.mts` and `OBS_COLS=200 timeout 250 node scripts/spike-stale.mts` from the copy.
