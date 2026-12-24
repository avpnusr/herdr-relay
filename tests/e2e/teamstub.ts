// The stub of the herdr-team-setup checkout for the team e2e (start team spec). NEVER the real scripts and never a model call: the app runs `herdr-team-full.sh` of THIS directory.
// The directory lives under os.tmpdir() with mode 0700, owned by the test user, so the app's trust chain (`/`, the sticky root-owned `/tmp`, this dir) accepts it:
//   herdr-team-full.sh        `roles --json` prints the canned catalogue; `up ...` logs its argv as one JSON line to calls.log, then behaves by the file `mode`
//   lib/herdr-team-lib.sh     a stub file (the trust check wants a regular file there)
//   templates/                an empty directory
//   bin/pi                    a copy of tests/e2e/stubs/pi: the app's sessionPath must hold `pi`, and the repo's own stubs dir is NOT trusted (a umask-002 checkout makes
//                             tests/e2e/stubs and its ancestors group-writable, which the trust check refuses on purpose)
// Modes (setMode): ok = exit 0; fail = a marker on stderr, exit 1; sleep = `sleep 60` under a unique per-run marker (argv0), for the process-group checks.
// The catalogue carries the REAL table's models and persona names (herdr-team-full.sh), so the persona files the app checks are named like the real ones.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface StubRole { key: string; persona: string; model: string; thinking: string; tab: string; lane: string; available: boolean }
export type StubMode = "ok" | "fail" | "sleep";

const OPUS = "claude-bridge/claude-opus-5-5";
const SONNET = "claude-bridge/claude-sonnet-5-5";
const LEAD_MODEL = SONNET; // the real script's HT_LEAD_MODEL: the catalogue's optional lead entry
/** The real table of herdr-team-full.sh (key, persona, model, thinking, tab, lane). */
export const REAL_ROLES: StubRole[] = [
  { key: "architect", persona: "architect", model: OPUS, thinking: "high", tab: "design", lane: "design, trade-offs, whole-branch review (read-only). Ask: design intent, \"is this the right shape\"", available: true },
  { key: "planner", persona: "planner", model: SONNET, thinking: "high", tab: "design", lane: "plans and task breakdown (read-only). Ask: plan/spec ambiguity, ordering, acceptance wording", available: true },
  { key: "explorer", persona: "explorer", model: "ollama-cloud/glm-5.3-flash", thinking: "low", tab: "design", lane: "fast read-only code lookup on a cheap model. Ask: where is X defined, who calls Y, repo maps", available: true },
  { key: "backend", persona: "backend-developer", model: "ollama-cloud/deepseek-v4.1-flash:1214", thinking: "high", tab: "build", lane: "server-side code and its unit tests, protocol, lifecycle. Ask: server behaviour, message shapes, CLI wrappers", available: true },
  { key: "frontend", persona: "frontend-developer", model: SONNET, thinking: "high", tab: "build", lane: "client / UI code. Ask: client behaviour, UI state, layout", available: true },
  { key: "tests", persona: "test-engineer", model: "ollama-cloud/minimax-m3.1-flash", thinking: "medium", tab: "build", lane: "tests, harnesses, fixtures, test and deploy docs. Ask: how to test X, fixture questions", available: true },
  { key: "senior", persona: "senior-developer", model: SONNET, thinking: "high", tab: "build", lane: "takes over tasks the main developer could not finish; fixes root causes. Ask: a stuck task handed over after two failed attempts", available: true },
  { key: "reviewer", persona: "code-reviewer", model: OPUS, thinking: "high", tab: "verify", lane: "code review of one diff (read-only). Ask: a scoped review", available: true },
  { key: "secrev", persona: "security-reviewer", model: OPUS, thinking: "high", tab: "verify", lane: "security review (read-only). Ask: a scoped opinion on a risky plan or diff", available: true },
  { key: "debugger", persona: "debugger", model: SONNET, thinking: "high", tab: "verify", lane: "root cause of failures and flakes. Ask: repros, why does this fail or flake", available: true },
];

export interface TeamStub {
  /** the `teamSetupDir` of the app's config */
  dir: string;
  /** the `sessionPath` of the app's config: a trusted bin dir holding `pi`, then the system dirs */
  sessionPath: string;
  /** every `up` call so far, as argv arrays (without the script name) */
  calls(): string[][];
  /** every `member-add` and `member-remove` call so far (lc94-p14a), as argv arrays (without the script name) */
  memberCalls(): string[][];
  setMode(m: StubMode): void;
  /** a unique-per-run string: the argv0 of the sleeping process in `sleep` mode (pgrep -f finds it) */
  sleepMarker: string;
  /** a unique-per-run string the `fail` mode writes to stderr: it must appear nowhere in the app */
  stderrMarker: string;
  /** the persona files of the catalogue's roles under `<home>/.pi/agent/agents/` (dirs 0700, files 0600; `home` itself is chmod 0700); asserts `home` lies under os.tmpdir() */
  installPersonas(home: string, o?: { shm?: boolean }): void;
  cleanup(): void;
}

/** Throws a clear message unless every directory of the session PATH is closed to group and world writers (the app's trust check would refuse it with the bare token `path`). */
function assertTrustedPath(sessionPath: string): void {
  for (const d of sessionPath.split(":").filter(Boolean)) {
    let st;
    try { st = statSync(d); } catch { continue; } // a missing PATH entry is fine for the app too
    if ((st.mode & 0o022) !== 0) throw new Error(`the session PATH directory ${d} is group/world-writable (mode ${(st.mode & 0o7777).toString(8)}): the app's team trust check would refuse it. Fix the mode, or (as this e2e does) use a trusted copy under ${tmpdir()}`);
  }
}

/**
 * `shape: "deployed"` ([lc40] T9, the container team e2e): the team dir holds ONLY what scripts/deploy-team-setup.sh deploys (`herdr-team-full.sh`, `herdr-team-small.sh`,
 * `lib/herdr-team-lib.sh`, `templates/`, `specialists.json`, `personas/`, `DEPLOYED_FROM`; nothing else, so the container team capability check accepts it) and is mounted read-only at /opt/hw/team.
 * `roles --json` (run by the APP on the host) prints the catalogue embedded in the script; `up` (run INSIDE the container by team-run.sh) appends its argv, as one JSON line
 * (`jq -cn '$ARGS.positional' --args -- "$@"`), to `$PWD/.hw-team-calls.log` (the project, rw in the container) and behaves by the file `$PWD/.hw-stub-mode`
 * (`sleep` = a non-exec'd `sleep 60`, anything else = exit 0). Because the script runs in the container, `calls()` is always empty and `setMode` throws: read the project's
 * log and write the project's mode file instead. The stub `pi` lives in a SEPARATE trusted bin dir (`sessionPath`), never inside the team dir.
 */
export function makeTeamStub(opts: { roles?: StubRole[]; shape?: "plain" | "deployed" } = {}): TeamStub {
  const roles = opts.roles ?? REAL_ROLES;
  if (opts.shape === "deployed") return makeDeployedStub(roles);
  const dir = mkdtempSync(join(tmpdir(), "hw-teamstub-"));
  chmodSync(dir, 0o700);
  const sleepMarker = `STUB-SLEEP-${randomBytes(6).toString("hex")}`;
  const stderrMarker = `STUB-STDERR-${randomBytes(6).toString("hex")}`;
  mkdirSync(join(dir, "lib"), { mode: 0o700 });
  mkdirSync(join(dir, "templates"), { mode: 0o700 });
  mkdirSync(join(dir, "bin"), { mode: 0o700 });
  mkdirSync(join(dir, "member-bin"), { mode: 0o700 });
  writeFileSync(join(dir, "member-bin", "pi"), "#!/bin/bash\nwhile IFS= read -r line; do :; done\n", { mode: 0o755 });
  chmodSync(join(dir, "member-bin", "pi"), 0o755);
  writeFileSync(join(dir, "lib", "herdr-team-lib.sh"), "# stub: the e2e never sources this\n", { mode: 0o600 });
  writeFileSync(join(dir, "catalog.json"), JSON.stringify({ roles, lead: { model: LEAD_MODEL } }), { mode: 0o600 }); // [lc51] the catalogue carries the lead's default
  writeFileSync(join(dir, "mode"), "ok\n", { mode: 0o600 });
  const here = dirname(fileURLToPath(import.meta.url));
  copyFileSync(join(here, "stubs", "pi"), join(dir, "bin", "pi"));
  chmodSync(join(dir, "bin", "pi"), 0o755);
  // run by /usr/bin/bash with an argument array: `roles --json` and `up ...` only
  writeFileSync(join(dir, "herdr-team-full.sh"), `#!/usr/bin/env bash
D="$(dirname "$(readlink -f "$0")")"
case "$1" in
  roles) [ "$2" = "--json" ] || exit 2; cat "$D/catalog.json"; exit 0 ;;
  up)
    jq -cn '$ARGS.positional' --args -- "$@" >> "$D/calls.log"
    case "$(cat "$D/mode" 2>/dev/null)" in
      ok) exit 0 ;;
      fail) echo "${stderrMarker}" >&2; exit 1 ;;
      sleep) exec -a "${sleepMarker}" sleep 60 ;;
      *) exit 3 ;;
    esac ;;
  member-add)
    jq -cn '$ARGS.positional' --args -- "$@" >> "$D/member-calls.log"
    case "$(cat "$D/mode" 2>/dev/null)" in
      fail) echo "${stderrMarker}" >&2; exit 1 ;;
    esac
    shift
    S=""; DIRARG=""; LP=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --session) S="$2"; shift 2 ;;
        --dir) DIRARG="$2"; shift 2 ;;
        --lead-pane) LP="$2"; shift 2 ;;
        --prefix) shift 2 ;;
        --init) shift ;;
        *) shift ;;
      esac
    done
    # an existing team passes no --lead-pane (the real script reads state.json)
    [ -n "$LP" ] || LP="$(jq -r '.lead_pane // empty' "$DIRARG/.herdr-team/state.json" 2>/dev/null)"
    [ -n "$S" ] && [ -n "$DIRARG" ] && [ -n "$LP" ] || exit 2
    J="$("$HERDR_BIN" --session "$S" pane get "$LP" 2>/dev/null)" || exit 1
    WS="$(printf '%s' "$J" | jq -r '.result.pane.workspace_id // empty')"
    [ -n "$WS" ] || exit 1
    C="$("$HERDR_BIN" --session "$S" tab create --workspace "$WS" --cwd "$DIRARG" --label more --no-focus 2>/dev/null)" || exit 1
    PANE="$(printf '%s' "$C" | jq -r '.result.root_pane.pane_id // empty')"
    TAB="$(printf '%s' "$C" | jq -r '.result.tab.tab_id // empty')"
    [ -n "$PANE" ] && [ -n "$TAB" ] || exit 1
    "$HERDR_BIN" --session "$S" pane run "$PANE" "$D/member-bin/pi -v" >/dev/null 2>&1 || exit 1
    printf '{"pane":"%s","tab":"%s"}\n' "$PANE" "$TAB"
    exit 0 ;;
  member-remove)
    jq -cn '$ARGS.positional' --args -- "$@" >> "$D/member-calls.log"
    exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  chmodSync(join(dir, "herdr-team-full.sh"), 0o755);
  const sessionPath = `${join(dir, "bin")}:/usr/local/bin:/usr/bin:/bin`;
  assertTrustedPath(sessionPath);
  return {
    dir, sessionPath, sleepMarker, stderrMarker,
    calls: () => {
      const f = join(dir, "calls.log");
      return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : [];
    },
    memberCalls: () => {
      const f = join(dir, "member-calls.log");
      return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : [];
    },
    setMode: (m) => writeFileSync(join(dir, "mode"), `${m}\n`),
    installPersonas(home, o) {
      if (!home.startsWith(`${tmpdir()}/`) && !(o?.shm === true && /^\/dev\/shm\/h[A-Za-z0-9]+$/.test(home))) throw new Error(`the harness home ${home} is not under ${tmpdir()}: refusing to write persona files there`);
      chmodSync(home, 0o700);
      for (const sub of [".pi", ".pi/agent", ".pi/agent/agents"]) mkdirSync(join(home, sub), { recursive: true, mode: 0o700 });
      for (const sub of [".pi", ".pi/agent", ".pi/agent/agents"]) chmodSync(join(home, sub), 0o700); // mkdir -p applies the umask to what it creates
      for (const r of roles) writeFileSync(join(home, ".pi", "agent", "agents", `${r.persona}.md`), `# ${r.persona}\n`, { mode: 0o600 });
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function makeDeployedStub(roles: StubRole[]): TeamStub {
  const dir = mkdtempSync(join(tmpdir(), "hw-teamstub-"));
  chmodSync(dir, 0o700);
  const binDir = mkdtempSync(join(tmpdir(), "hw-teambin-"));
  chmodSync(binDir, 0o700);
  const here = dirname(fileURLToPath(import.meta.url));
  copyFileSync(join(here, "stubs", "pi"), join(binDir, "pi"));
  chmodSync(join(binDir, "pi"), 0o755);
  mkdirSync(join(dir, "lib"), { mode: 0o700 });
  mkdirSync(join(dir, "templates"), { mode: 0o700 });
  mkdirSync(join(dir, "personas"), { mode: 0o700 });
  writeFileSync(join(dir, "lib", "herdr-team-lib.sh"), "# stub: never sourced\n", { mode: 0o600 });
  writeFileSync(join(dir, "specialists.json"), JSON.stringify({ v: 1, specialists: [] }) + "\n", { mode: 0o600 });
  for (const r of roles) if (/^[a-z][a-z0-9-]{0,40}$/.test(r.persona)) writeFileSync(join(dir, "personas", `${r.persona}.md`), `# ${r.persona}\n`, { mode: 0o600 });
  writeFileSync(join(dir, "DEPLOYED_FROM"), "from stub\n", { mode: 0o600 });
  // the DEPLOYED shape keeps the old catalogue (no lead entry): its team start must not hand a model to the container's lead pi (the container e2e runs a pi without credentials)
  const catalog = JSON.stringify({ roles }).replace(/'/g, "'\\''");
  const body = `#!/usr/bin/env bash
case "$1" in
  roles) [ "$2" = "--json" ] || exit 2; printf '%s\\n' '${catalog}'; exit 0 ;;
  up)
    jq -cn '$ARGS.positional' --args -- "$@" >> "$PWD/.hw-team-calls.log"
    case "$(cat "$PWD/.hw-stub-mode" 2>/dev/null)" in
      sleep) sleep 60; exit 0 ;;
      *) exit 0 ;;
    esac ;;
  *) exit 2 ;;
esac
`;
  for (const f of ["herdr-team-full.sh", "herdr-team-small.sh"]) { writeFileSync(join(dir, f), body, { mode: 0o755 }); chmodSync(join(dir, f), 0o755); }
  const sessionPath = `${binDir}:/usr/local/bin:/usr/bin:/bin`;
  assertTrustedPath(sessionPath);
  const home0 = (home: string, o?: { shm?: boolean }): void => {
    if (!home.startsWith(`${tmpdir()}/`) && !(o?.shm === true && /^\/dev\/shm\/h[A-Za-z0-9]+$/.test(home))) throw new Error(`the harness home ${home} is not under ${tmpdir()} (or /dev/shm/h* with {shm:true}): refusing to write persona files there`);
    chmodSync(home, 0o700);
    for (const sub of [".pi", ".pi/agent", ".pi/agent/agents"]) mkdirSync(join(home, sub), { recursive: true, mode: 0o700 });
    for (const sub of [".pi", ".pi/agent", ".pi/agent/agents"]) chmodSync(join(home, sub), 0o700);
    for (const r of roles) writeFileSync(join(home, ".pi", "agent", "agents", `${r.persona}.md`), `# ${r.persona}\n`, { mode: 0o600 });
  };
  return {
    dir, sessionPath, sleepMarker: "", stderrMarker: "",
    calls: () => [],
    memberCalls: () => [],
    setMode: () => { throw new Error("deployed shape: the script runs in the container; write <project>/.hw-stub-mode instead"); },
    installPersonas: home0,
    cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(binDir, { recursive: true, force: true }); },
  };
}
