# Spike [lc40]: a whole team inside a container session

Run 2026-12-11, pi 1.9.0, herdr 0.9.5, rootless Podman 5.4, `team-setup/` of this repo. Script: `scripts/spike-container-team.sh up [roles] | models | status | down` (throwaway container + image `hspike-*`, `--network none`, fake auth key, idle agents, no model call). Spike shortcut: the host's `~/.pi/agent/npm/node_modules` is mounted read-only (production needs a reduced tree like `deploy/containers/bridge.sh`).

## Result: GO, with six prerequisites
`herdr-team-full.sh up --roles ...` run **inside** the container (`podman exec`, script mounted read-only at `/opt/hw/team`, `HERDR_BIN=/usr/local/bin/herdr`, `XDG_CONFIG_HOME=/cfg`) built the 4-role `crew` team in 16 s and the full 9-role team (3 tabs) with `started 9, skipped 0, failed 0`. All panes `idle`; every file the script writes (`.herdr-team/`, `.git/info/exclude`) is owned by the host user (keep-id).

| Question | Measured |
|---|---|
| Does `up` work inside the container? | Yes, unchanged script. Needs `jq` in the image (not there today). |
| Intercom? | `pi-intercom` loads from a mounted tree; its broker starts inside the container (`node --import tsx/loader broker`, so `tsx` + `esbuild` + `@esbuild/linux-x64` must be in the tree). `pi-intercom list` shows lead + all workers on the container-local broker. The team cannot see host pi sessions (by design). |
| Personas | Copied into `$AGENT_HOME/.pi/agent/agents/`; the script found them. |
| Ollama roles (backend, tests, explorer) | **Do not work with today's agent home**: `Error: Model "ollama-cloud/glm-5.3" not found`, the script retries and ends `FAIL ... pi did not start`. The derived `auth.json` carries the key, but the provider is defined by the `pi-ollama-cloud` package, which the container does not load. With that package in `settings.json` the models exist and the team starts. |
| Resources, 10 idle pi (lead + 9) | 924 MB RSS, 164 pids, 2 GB / 4096-pid limits not hit. 5 idle pi: 493 MB, 95 pids. Under load each Claude role also runs a claude CLI: expect several GB; the defaults (`memory 2g, cpus 2`) are far too low for a working team. |

## Prerequisites / findings
1. **`file:` package sources are not loaded by pi (1.8.0 and 1.9.0, host and container).** `containerassets.ts` writes `"packages": ["file:/opt/hw/bridge/node_modules/pi-claude-bridge"]`; with that, `pi --list-models` shows no `claude-bridge` models. A plain absolute path (`/opt/hw/npm/node_modules/pi-claude-bridge`) works, like the host settings' local entries. **Confirmed on the real bridge tree (`bridge.sh` output) with the exact production settings string, in a `--network none` container: `file:` gives "No models available", the plain path lists the claude-bridge models. Solo container sessions were affected (no unit/e2e row used a Claude model). Fixed in `containerassets.ts` (plain path) 2026-12-11; a restart of the service picks it up; existing agent homes are rebuilt on the next start.**
2. Add `pi-ollama-cloud` and `pi-intercom` (+ `tsx`, esbuild) to the read-only package tree and to the in-container `settings.json` (plain paths).
3. Add `jq` to the `Containerfile`.
4. Mount the team scripts read-only (`/opt/hw/team`) and the persona files into the agent home; the app starts `up` through `podman exec` (server-built argv) instead of the host `bash`, because the host must not run the script against a hostile project dir (planted symlinks in `.herdr-team/`).
5. A team limits preset (memory/cpus/pids) and a decision on the quota guard (v1 containers have no quota-guard wait).
6. Lift the `team_container` refusal (lifecycle + `web/src/containers.ts` + the picker) and add an e2e row with the real image.

Not tested here: a real model call, the proxy/allowlist path, the host reach (web UI streaming 10 panes of a container), abort/kill of an in-container `up`.
