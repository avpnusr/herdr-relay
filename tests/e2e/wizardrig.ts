// The first-run rig of setupwizard.test.ts: a temp HOME, a copy of this checkout (committed to its own git repo), and the real door `deploy/setup.sh web`.
// Stubs: npm, pi, loginctl, systemd-run and the engine's systemctl (which starts and stops the app as the unit would). herdr is real, with its
// sessions under the temp HOME. The session units the app starts are real transient units; cleanup() stops exactly the ones it recorded.
// Safety: the engine runs only when `systemctl` and `loginctl` on its PATH are the stubs (checked in the fake systemd-run, exit 97).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBinary } from "../../src/server/setup/resolve.ts";
import { realFs } from "../../src/server/setup/types.ts";
import { PROBE_MODELS, cleanEnv } from "./harness.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const UID = process.getuid!();
const RUNTIME = `/run/user/${UID}`;

export interface Rig {
  url: string;
  port: number;
  base: string;
  /** the rig's state dir: stub logs, models file, login marker, badcred marker */
  stateDir: string;
  home: string;
  code: string;
  /** the next `systemctl restart` leaves the app down (once) */
  failNextStart(): void;
  read(path: string): string;
  log(name: "app" | "engine" | "systemctl" | "web" | "pi-input" | "pi"): string;
  /** herdr against the temp config only */
  herdr(...args: string[]): string;
  /** the herdr binary the rig runs (copied into its bin folder) */
  herdrBin: string;
  cleanup(): void;
}

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});

/** The runtime packages (with their dependencies) of the server, as package-lock.json lists them. */
function runtimePackages(): string[] {
  const lock = (JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8")) as { packages: Record<string, { dependencies?: Record<string, string> }> }).packages;
  const seen = new Set<string>();
  const queue = ["ws", "web-push"];
  while (queue.length > 0) {
    const n = queue.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    queue.push(...Object.keys(lock[`node_modules/${n}`]?.dependencies ?? {}));
  }
  return [...seen];
}

const sh = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;

export interface RigOptions {
  /** Journey 1/3/4 clean first run: no existing Pi login; one OpenAI API key saved by pi's /login; full pi 1.12 events; reports its model to herdr. */
  clean?: boolean;
}

export async function startRig(opts: RigOptions = {}): Promise<Rig> {
  process.umask(0o002); // the default of a Debian login: a release built with it must still pass the server's trust checks
  const base = mkdtempSync(join(tmpdir(), "hw-wz-"));
  const [home, bin, state, repo, webdist] = ["home", "bin", "state", "checkout", "webdist"].map((d) => join(base, d)) as [string, string, string, string, string];
  for (const d of [home, bin, state, repo]) mkdirSync(d, { mode: 0o700 });
  const realHerdr = existsSync(join(homedir(), ".local", "bin", "herdr")) ? join(homedir(), ".local", "bin", "herdr") : spawnSync("which", ["herdr"], { encoding: "utf8", env: cleanEnv() }).stdout.trim();
  const node = process.execPath;
  const nodeDir = dirname(node);
  const doorPath = `${bin}:${nodeDir}:/usr/bin:/bin`;
  const configDir = join(home, ".config", "herdr-webui");
  const env: Record<string, string> = { HOME: home, PATH: doorPath, XDG_RUNTIME_DIR: RUNTIME, XDG_CONFIG_HOME: join(home, ".config"), LANG: "C.UTF-8" };

  // the checkout: what a fresh clone holds, from the working tree, as one commit of its own
  const files = spawnSync("git", ["-C", REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src", "deploy", "scripts", "team-setup", "web", "package.json", "package-lock.json"], { encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  for (const f of files) if (existsSync(join(REPO, f))) cpSync(join(REPO, f), join(repo, f));
  writeFileSync(join(repo, ".gitignore"), "node_modules\ndist\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "clone"]]) {
    const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    assert.equal(r.status, 0, `git ${args[0]} of the checkout failed: ${r.stderr}`);
  }
  symlinkSync(join(REPO, "node_modules"), join(repo, "node_modules")); // for the web build only
  const built = spawnSync(node, [join(REPO, "node_modules", "vite", "bin", "vite.js"), "build", "--config", "web/vite.config.ts", "--outDir", webdist, "--emptyOutDir"], { cwd: repo, encoding: "utf8", timeout: 90_000, env: cleanEnv() });
  assert.equal(built.status, 0, `the web build failed: ${built.stderr.slice(-800)}`);
  rmSync(join(repo, "node_modules"));
  writeFileSync(join(state, "packages"), runtimePackages().join("\n") + "\n");
  const clean = opts.clean === true;
  const cleanModels = {
    default: { p: "openai", id: "gpt-5.2" },
    providers: [{ p: "openai", name: "OpenAI", n: 2 }],
    models: [
      { p: "openai", id: "gpt-5.2", name: "GPT 5.2", ctx: 400_000, reasoning: true },
      { p: "openai", id: "gpt-5.2-mini", name: "GPT 5.2 mini", ctx: 128_000 },
    ],
  };
  writeFileSync(join(state, "models"), clean ? `HERDR-MODELS ${JSON.stringify({ providers: [], models: [] })}\n` : `HERDR-MODELS ${JSON.stringify(PROBE_MODELS)}\n`);
  if (clean) {
    writeFileSync(join(state, "clean"), "1\n");
    writeFileSync(join(state, "openai-models"), `HERDR-MODELS ${JSON.stringify(cleanModels)}\n`);
  }

  const stub = (name: string, body: string) => { writeFileSync(join(bin, name), body, { mode: 0o755 }); chmodSync(join(bin, name), 0o755); };
  const S = sh(state);

  stub("npm", `#!/bin/bash
echo "$* (cwd=$PWD)" >> ${S}/npm.log
case "$1" in
  --version) echo 10.9.0 ;;
  ci) mkdir -p node_modules; while read -r p; do cp -a ${sh(join(REPO, "node_modules"))}/"$p" node_modules/; done < ${S}/packages; cp package-lock.json node_modules/.package-lock.json ;;
  run) mkdir -p dist; cp -a ${sh(webdist)} dist/web ;;
esac
exit 0
`);

  stub("loginctl", `#!/bin/sh
echo "$*" >> ${S}/loginctl.log
exit 0
`);

  // the unit: what deploy/herdr-webui.service would run, started and stopped like systemd does it (9>&-: a service never holds the setup lock)
  stub("systemctl", `#!/bin/bash
echo "$*" >> ${S}/systemctl.log
pidfile=${S}/app.pid
alive() { [ -s "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null; }
stop() {
  if alive; then p=$(cat "$pidfile"); kill "$p" 2>/dev/null; for _ in $(seq 100); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; kill -9 "$p" 2>/dev/null; fi
  rm -f "$pidfile"
}
start() {
  if [ -e ${S}/fail-start ]; then rm -f ${S}/fail-start; return 0; fi
  env -i HOME=${sh(home)} PATH=${sh(`${home}/.local/bin:${nodeDir}:/usr/local/bin:/usr/bin:/bin`)} XDG_CONFIG_HOME=${sh(join(home, ".config"))} XDG_RUNTIME_DIR=${RUNTIME} LANG=C.UTF-8 \\
    HERDR_WEBUI_CONFIG=${sh(join(configDir, "config.json"))} setsid ${sh(node)} ${sh(join(home, ".local", "share", "herdr-webui", "app", "current", "src", "server", "main.ts"))} >> ${S}/app.log 2>&1 </dev/null 9>&- &
  echo $! > "$pidfile"
}
[ "$1" = --user ] && shift
case "$*" in
  "is-active herdr-webui") if alive; then echo active; else echo inactive; exit 3; fi ;;
  "show -p MainPID herdr-webui") echo "MainPID=$(cat "$pidfile" 2>/dev/null || echo 0)" ;;
  "show -p ControlGroup herdr-webui") echo "ControlGroup=" ;;
  "show -p ActiveState,SubState herdr-webui") if alive; then printf 'ActiveState=active\\nSubState=running\\n'; else printf 'ActiveState=failed\\nSubState=failed\\n'; fi ;;
  "enable --now herdr-webui") alive || start ;;
  "restart herdr-webui") stop; start ;;
  daemon-reload|"reset-failed herdr-webui") ;;
  is-system-running) echo running ;;
  *) echo "UNKNOWN $*" >> ${S}/systemctl.log; exit 1 ;;
esac
exit 0
`);

  // engine runs (setup-read/run) run here with only their --setenv values; scopes (model list, sign-in status, test call) run here as given;
  // every other unit is a session of the app: the real systemd-run, and its name recorded for cleanup()
  stub("systemd-run", `#!/bin/bash
args=("$@"); unit=; setenv=(); i=0
while [ $i -lt $# ]; do
  a=\${args[$i]}
  case $a in
    --unit=*) unit=\${a#--unit=} ;;
    --setenv=*) setenv+=("\${a#--setenv=}") ;;
    -p|--property) i=$((i + 1)) ;;
    --) i=$((i + 1)); break ;;
    -*) ;;
    *) break ;;
  esac
  i=$((i + 1))
done
cmd=("\${args[@]:$i}")
case "$*" in *modelprobe-ext.ts*) cat ${S}/models; exit 0 ;; esac
case "$unit" in
  herdr-webui-setup-read-*|herdr-webui-setup-run-*)
    d='$$'; s='$'
    for k in "\${!cmd[@]}"; do cmd[$k]=\${cmd[$k]//"$d"/"$s"}; done
    P=; for e in "\${setenv[@]}"; do case $e in PATH=*) P=\${e#PATH=} ;; esac; done
    for t in systemctl loginctl; do [ "$(PATH=$P command -v $t)" = ${sh(bin)}/$t ] || { echo "refused: $t on the engine PATH is not the stub" >> ${S}/engine.log; exit 97; }; done
    echo "== $unit \${cmd[*]}" >> ${S}/engine.log
    case "$unit" in
      herdr-webui-setup-read-*) exec env -i "\${setenv[@]}" "\${cmd[@]}" ;;
      *) env -i "\${setenv[@]}" setsid "\${cmd[@]}" >> ${S}/engine.log 2>&1 </dev/null &
         p=$!; echo $p > ${S}/run-$unit; wait $p; r=$?; rm -f ${S}/run-$unit; exit $r ;;
    esac ;;
  "") exec "\${cmd[@]}" ;;
  *) echo "$unit" >> ${S}/units.log; exec /usr/bin/systemd-run "$@" ;;
esac
`);

  // the app's own systemctl: the engine runs above are processes, not units, so only "is a run unit active" is answered here
  stub("app-systemctl", `#!/bin/bash
case "$*" in
  "--user list-units "*herdr-webui-setup-run-*)
    for f in ${S}/run-*; do [ -e "$f" ] && kill -0 "$(cat "$f")" 2>/dev/null && echo "\${f##*/run-}.service"; done; exit 0 ;;
esac
exec /usr/bin/systemctl "$@"
`);

  // pi: installed as npm installs it, a link in the bin folder; the version, the sign-in status, package installs, the test call; anything else is an interactive pi whose process is named `pi`
  mkdirSync(join(base, "pi-package"), { mode: 0o755 });
  if (clean) {
    stub("../pi-package/cli", `#!/bin/bash
echo "$*" >> ${S}/pi.log
case "$1" in
  --version) echo 1.12.0; exit 0 ;;
  auth)
    p=; prev=; for a; do [ "$prev" = --provider ] && p=$a; prev=$a; done
    if [ "$p" = openai ] && [ -f ${S}/openai-key ]; then
      if [ -f ${S}/badcred ]; then echo '{"status":"invalid","provider":"openai","reason":"invalid_state"}'; exit 2; fi
      echo '{"status":"ready","provider":"openai","authType":"api_key"}'; exit 0
    fi
    case $p in
      claude-bridge|ollama-cloud) echo '{"status":"not_ready","reason":"provider_not_found"}' ;;
      *) echo '{"status":"not_ready","provider":"'"$p"'","reason":"credentials_not_configured"}' ;;
    esac; exit 0 ;;
  install)
    spec=\${2#npm:}; name=\${spec%@*}; ver=\${spec##*@}; d="$HOME/.pi/agent/npm/node_modules/$name"
    mkdir -p "$d"; printf '{"name":"%s","version":"%s"}' "$name" "$ver" > "$d/package.json"; exit 0 ;;
esac
p=; m=; prev=; json=0; for a; do [ "$prev" = --provider ] && p=$a; [ "$prev" = --model ] && m=$a; [ "$prev" = --mode ] && [ "$a" = json ] && json=1; prev=$a; done
if [ $json = 1 ]; then
  if [ -z "$p" ]; then p=\${m%%/*}; m=\${m#*/}; fi
  now=\$(/usr/bin/date +%s%3N)
  iso=\$(/usr/bin/date -u +%Y-%m-%dT%H:%M:%S.000Z)
  msg_start() { printf '{"type":"message_start","message":{"role":"%s","provider":"%s","model":"%s","stopReason":null,"timestamp":%s,"content":[]}}\\n' "$1" "$2" "$3" "$now"; }
  msg_end() { printf '{"type":"message_end","message":{"role":"%s","provider":"%s","model":"%s","stopReason":"%s","timestamp":%s,"content":%s%s}}\\n' "$1" "$2" "$3" "$4" "$now" "$5" "$6"; }
  printf '{"type":"session","version":3,"id":"e1","timestamp":"%s","cwd":"%s"}\\n' "$iso" "$PWD"
  echo '{"type":"agent_start"}'
  echo '{"type":"turn_start"}'
  if [ -f ${S}/badcred ]; then
    msg_start assistant "$p" "$m"
    msg_end assistant "$p" "$m" error '[{"type":"text","text":"login required: token expired"}]' ',"errorMessage":"login required: token expired"'
    echo '{"type":"agent_end","messages":[],"willRetry":false}'
    exit 0
  fi
  tool=0; case "$*" in *relay_check*) tool=1 ;; esac
  if [ $tool = 1 ]; then
    msg_start assistant "$p" "$m"
    msg_end assistant "$p" "$m" toolUse '[{"type":"toolCall","id":"tc-relay-check","name":"relay_check","arguments":{}}]' ''
    echo '{"type":"tool_execution_start","toolCallId":"tc-relay-check","toolName":"relay_check","args":{}}'
    printf '{"type":"message_start","message":{"role":"toolResult","toolCallId":"tc-relay-check","toolName":"relay_check","timestamp":%s,"content":[]}}\\n' "$now"
    printf '{"type":"message_end","message":{"role":"toolResult","toolCallId":"tc-relay-check","toolName":"relay_check","content":[{"type":"text","text":"maple"}],"details":{},"isError":false,"timestamp":%s}}\\n' "$now"
    echo '{"type":"tool_execution_end","toolCallId":"tc-relay-check","toolName":"relay_check","isError":false,"result":{"content":[{"type":"text","text":"maple"}]}}'
    msg_start assistant "$p" "$m"
    msg_end assistant "$p" "$m" stop '[{"type":"text","text":"The word is maple."}]' ''
  else
    msg_start assistant "$p" "$m"
    printf '{"type":"message_update","message":{"role":"assistant","provider":"%s","model":"%s","timestamp":%s},"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"OK"}}\\n' "$p" "$m" "$now"
    msg_end assistant "$p" "$m" stop '[{"type":"text","text":"OK"}]' ''
  fi
  echo '{"type":"agent_end","messages":[],"willRetry":false}'
  exit 0
fi
# interactive pi (clean first run): report the session and its model to herdr when one was passed
if [ -n "$p" ] && [ -n "$m" ] && [ -n "$HERDR_PANE_ID" ] && [ -n "$HERDR_SOCKET_PATH" ]; then
  d="$HOME/.pi/agent/sessions"; mkdir -p "$d"; chmod 700 "$HOME/.pi/agent" "$d" 2>/dev/null
  sf="$d/e1-$(printf '%s' "$HERDR_PANE_ID" | tr ':/' '__').jsonl"
  iso=\$(/usr/bin/date -u +%Y-%m-%dT%H:%M:%S.000Z)
  printf '{"type":"session","version":3,"id":"e1","timestamp":"%s","cwd":"%s"}\\n' "$iso" "$PWD" > "$sf"; chmod 600 "$sf"
  h=\$(printf '%s' "$sf" | /usr/bin/sha256sum | /usr/bin/cut -c1-16)
  ms=\$(/usr/bin/date +%s%3N)
  /usr/bin/jq -cn --arg pane "$HERDR_PANE_ID" --arg path "$sf" --argjson ms "$ms" \
    '{id:("herdr:pi:session:"+($ms|tostring)+":e1"),method:"pane.report_agent_session",params:{pane_id:$pane,source:"herdr:pi",agent:"pi",seq:($ms*1000),session_start_source:"startup",agent_session_path:$path}}' \
    | /usr/bin/timeout 1 /usr/bin/socat - UNIX-CONNECT:"$HERDR_SOCKET_PATH" >/dev/null 2>&1 || true
  /usr/bin/jq -cn --arg pane "$HERDR_PANE_ID" --arg p "$p" --arg m "$m" --arg h "$h" --argjson ms "$ms" \
    '{id:("herdr-relay:model:"+($ms|tostring)),method:"pane.report_metadata",params:{pane_id:$pane,source:"herdr-relay:model",seq:($ms*1000+1),tokens:{relay_provider:$p,relay_model:$m,relay_session:$h}}}' \
    | /usr/bin/timeout 1 /usr/bin/socat - UNIX-CONNECT:"$HERDR_SOCKET_PATH" >/dev/null 2>&1 || true
fi
# pi's empty input box: the server delivers a task only when it sees one
rule=; for _ in $(seq 30); do rule+='─'; done
box() { printf '%s\\n\\n%s\\n' "$rule" "$rule"; }
printf 'STUB PI READY\\n'; box
while IFS= read -r line; do
  printf '%s\\n' "$line" >> ${S}/pi-input.log
  case "$line" in
    "/login openai")
      mkdir -p "$HOME/.pi/agent"; chmod 700 "$HOME/.pi/agent"
      printf '{"openai":{"type":"api_key","key":"sk-SENTINEL-lc130-api-key-1e7c4a90"}}\\n' > "$HOME/.pi/agent/auth.json"; chmod 600 "$HOME/.pi/agent/auth.json"
      : > ${S}/openai-key
      cp ${S}/openai-models ${S}/models
      printf 'LOGIN SAVED\\n'
      ;;
    "GO "*": "*)
      task="\${line#GO }"; task="\${task%%:*}"
      mkdir -p .herdr-team/reports; chmod 700 .herdr-team .herdr-team/reports 2>/dev/null
      printf 'FIRST-TASK-REPORT\\nRead the README and checked the setup steps.\\n' > .herdr-team/reports/first-task.md
      chmod 600 .herdr-team/reports/first-task.md
      "$HOME/.local/bin/herdr-queue" done "$task" --summary "the health check is in" --report first-task.md >> ${S}/pi-input.log 2>&1
      ;;
  esac
  printf 'STUB PI GOT: %s\\n' "$line"
  box
done
`);
  } else {
  stub("../pi-package/cli", `#!/bin/bash
echo "$*" >> ${S}/pi.log
case "$1" in
  --version) echo 1.12.0; exit 0 ;;
  auth)
    p=; prev=; for a; do [ "$prev" = --provider ] && p=$a; prev=$a; done
    case $p in
      anthropic) echo '{"status":"ready"}' ;;
      claude-bridge|ollama-cloud) echo '{"status":"not_ready","reason":"provider_not_found"}' ;;
      *) echo '{"status":"not_ready","reason":"credentials_not_configured"}' ;;
    esac; exit 0 ;;
  install)
    spec=\${2#npm:}; name=\${spec%@*}; ver=\${spec##*@}; d="$HOME/.pi/agent/npm/node_modules/$name"
    mkdir -p "$d"; printf '{"name":"%s","version":"%s"}' "$name" "$ver" > "$d/package.json"; exit 0 ;;
esac
p=; m=; prev=; json=0; for a; do [ "$prev" = --provider ] && p=$a; [ "$prev" = --model ] && m=$a; [ "$prev" = --mode ] && [ "$a" = json ] && json=1; prev=$a; done
if [ $json = 1 ]; then
  if [ -z "$p" ]; then p=\${m%%/*}; m=\${m#*/}; fi
  printf '{"type":"message_end","message":{"role":"assistant","provider":"%s","model":"%s","stopReason":"stop"}}\\n{"type":"agent_end"}\\n' "$p" "$m"
  exit 0
fi
# pi's empty input box: the server delivers a task only when it sees one
rule=; for _ in $(seq 30); do rule+='─'; done
box() { printf '%s\\n\\n%s\\n' "$rule" "$rule"; }
printf 'STUB PI READY\\n'; box
while IFS= read -r line; do
  printf '%s\\n' "$line" >> ${S}/pi-input.log
  printf 'STUB PI GOT: %s\\n' "$line"
  # an owner's objective: the lead answers with the herdr-queue command that the wizard's Apply installed
  if [[ $line =~ ^GO\\ ([a-z0-9-]+): ]]; then "$HOME/.local/bin/herdr-queue" done "\${BASH_REMATCH[1]}" --summary "the health check is in" >> ${S}/pi-input.log 2>&1; fi
  box
done
`);
  }
  symlinkSync(join(base, "pi-package", "cli"), join(bin, "pi"));
  cpSync(realHerdr, join(bin, "herdr")); // herdr's installer puts a plain binary there
  writeFileSync(join(home, ".bashrc"), `export PATH=${bin}:$PATH\nPS1='e2e$ '\n`);
  writeFileSync(join(home, ".profile"), `[ -f ~/.bashrc ] && . ~/.bashrc\n`);

  // the one seam: what `web` would write for a fresh config, plus the test's port, systemd-run and systemctl (web has no option for them)
  const port = await freePort();
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  chmodSync(configDir, 0o700);
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port, herdrBin: realHerdr, cookieSecure: false, sessionPath: doorPath, systemdRunBin: join(bin, "systemd-run"), systemctlBin: join(bin, "app-systemctl") }) + "\n", { mode: 0o600 });

  const herdr = (...args: string[]) => spawnSync(realHerdr, args, { encoding: "utf8", timeout: 15_000, env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: doorPath } }).stdout;

  const cleanup = () => {
    const read = (f: string) => { try { return readFileSync(join(state, f), "utf8"); } catch { return ""; } };
    // the app, and an engine run still going (a test that failed mid-apply): each leads its own process group
    const runs = existsSync(state) ? readdirSync(state).filter((f) => f.startsWith("run-")) : [];
    for (const f of [...runs, "app.pid"]) {
      const pid = Number(read(f).trim());
      if (pid > 1) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
    }
    // exactly the session units this app started (never a glob): stopping one ends its herdr server and panes
    const units = [...new Set(read("units.log").split("\n").filter((u) => /^herdr-webui-[A-Za-z0-9._-]+-[0-9a-f]{8}\.service$/.test(u)))];
    if (units.length > 0) spawnSync("/usr/bin/systemctl", ["--user", "stop", ...units], { env: cleanEnv(), timeout: 60_000 });
    try {
      for (const s of (JSON.parse(herdr("session", "list", "--json")) as { sessions: { name: string; default: boolean }[] }).sessions) {
        if (s.default) continue;
        herdr("--session", s.name, "session", "stop", s.name, "--json");
        herdr("--session", s.name, "session", "delete", s.name, "--json");
      }
    } catch { /* no session */ }
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  };
  const onExit = () => cleanup();
  process.once("exit", onExit);

  try {
    // nothing runs before the door until both tools resolve to the stubs with the door's own trust rule
    for (const name of ["systemctl", "loginctl", "npm", "pi"]) {
      const r = await resolveBinary(name, { env, uid: UID, fs: realFs(), refuse: [join(home, ".local", "share", "herdr-webui"), configDir] });
      assert.ok(r.ok && r.path === join(bin, name), `${name} must resolve to the stub, got ${JSON.stringify(r)}`);
    }
    const web = await new Promise<{ status: number | null; out: string }>((resolve) => {
      // `web` needs a terminal: `script` gives it a pty
      const p = spawn("/usr/bin/script", ["-qefc", `/bin/bash ${sh(join(repo, "deploy", "setup.sh"))} web`, "/dev/null"], { env: { ...env, SHELL: "/bin/bash", TERM: "dumb" }, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("close", (status) => resolve({ status, out: out.replaceAll("\r", "") }));
    });
    writeFileSync(join(state, "web.log"), web.out);
    const code = /^Setup code: (\S+)$/m.exec(web.out)?.[1];
    assert.ok(web.status === 0 && code !== undefined, `setup.sh web failed (${web.status}):\n${web.out.slice(-1500)}`);
    const log: Rig["log"] = (name) => { try { return readFileSync(join(state, `${name}.log`), "utf8"); } catch { return ""; } };
    return {
      url: `http://127.0.0.1:${port}`, port, base, stateDir: state, home, code: code!,
      failNextStart: () => writeFileSync(join(state, "fail-start"), ""),
      read: (p) => readFileSync(join(home, p), "utf8"),
      log, herdr, herdrBin: join(bin, "herdr"),
      cleanup: () => { process.off("exit", onExit); cleanup(); },
    };
  } catch (err) {
    process.off("exit", onExit);
    cleanup();
    throw err;
  }
}
