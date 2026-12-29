#!/usr/bin/env bash
# Offline tests: runs `plan` of both scripts against a fake herdr. Nothing real is touched.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(dirname "$HERE")"
FULL="$ROOT/herdr-team-full.sh"; SMALL="$ROOT/herdr-team-small.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/agents" "$TMP/proj" "$TMP/home"
for p in architect planner explorer backend-developer frontend-developer test-engineer code-reviewer security-reviewer debugger senior-developer; do echo "# $p" > "$TMP/agents/$p.md"; done
export FAKE_HERDR_LOG="$TMP/herdr.log" FAKE_CWD="$TMP/proj" HERDR_TEAM_AGENTS_DIR="$TMP/agents" HOME="$TMP/home"
REAL_GIT="$(command -v git)"; export REAL_GIT   # the fake git in tests/fakebin execs it
# relaunch looks at the editor before /quit: a running pi shows an empty one; a pane without an agent shows its shell prompt
mkdir -p "$TMP/ed"
cat > "$TMP/ed/herdr" <<EOF
#!/usr/bin/env bash
case "\$*" in
  *"pane read "*" --source visible"*)
    pane=""; prev=""; for a in "\$@"; do [ "\$prev" = read ] && pane="\$a"; prev="\$a"; done
    "$HERE/fakebin/herdr" "\$@" >/dev/null 2>&1 || true
    if [ -n "\${FAKE_DIR:-}" ] && [ -n "\$pane" ] && grep -qs "\"pane_id\":\"\$pane\"" "\$FAKE_DIR"/agent/* 2>/dev/null; then
      printf '──────\n\n──────\n'
    else
      cat "\${FAKE_DIR:-/nonexistent}/screen_\${pane//:/_}" 2>/dev/null
      printf 'user@host:~\$ \n'
    fi
    exit 0 ;;
esac
exec "$HERE/fakebin/herdr" "\$@"
EOF
chmod +x "$TMP/ed/herdr"
mkdir -p "$TMP/nosleep"; printf '#!/bin/sh\nexit 0\n' > "$TMP/nosleep/sleep"; chmod +x "$TMP/nosleep/sleep"
export PATH="$TMP/ed:$TMP/nosleep:$HERE/fakebin:$PATH"
unset ${!HERDR_TEAM_MODEL_@}
unset HERDR_BIN HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_SOCKET_PATH HERDR_ENV
export HERDR_SESSION="ht-test-leaked-env"   # must never reach herdr
pass=0; fail=0; out=""; rc=0
ok()   { pass=$((pass+1)); printf 'ok   %s\n' "$1"; }
bad()  { fail=$((fail+1)); printf 'FAIL %s\n' "$1"; }
has()  { if grep -qF -- "$2" <<<"$out"; then ok "$1"; else bad "$1 (missing: $2)"; fi; }
hasnt(){ if grep -qF -- "$2" <<<"$out"; then bad "$1 (unexpected: $2)"; else ok "$1"; fi; }
cnt()  { local n; n=$(grep -cE -- "$3" <<<"$out"); [ "$n" = "$2" ] && ok "$1" || bad "$1 (want $2, got $n for $3)"; }
run()  { : > "$FAKE_HERDR_LOG"; out=$("$@" 2>&1); rc=$?; }
rc0()  { [ "$rc" = 0 ] && ok "$1" || bad "$1 (rc=$rc)"; }
rcN()  { [ "$rc" != 0 ] && ok "$1" || bad "$1 (rc=0, wanted failure)"; }

echo "# full plan"
run "$FULL" plan --session T --dir "$TMP/proj"
rc0 "full plan exits 0"
cnt "full: 10 agent starts" 10 'agent start [a-z]+ --kind pi'
for r in architect planner explorer backend frontend tests senior reviewer secrev debugger; do has "full: intercom name T.$r" "--name T.$r"; done
cnt "full: 3 tabs created" 3 'tab create --workspace w1'
for t in design build verify; do has "full: tab $t" "--label $t"; done
cnt "full: 3 right splits" 3 'pane split .*--direction right'
cnt "full: 4 down splits (the build tab is a 2x2 with senior)" 4 'pane split .*--direction down'
cnt "full: read-only roles use the allowlist (5)" 5 '--tools read,grep,find,ls,intercom,hand_in'
cnt "full: --provider-qualified models" 10 '--provider (claude-bridge|ollama-cloud) --model '
has "full: backend model" "--provider ollama-cloud --model deepseek-v4.1-flash:1214"
has "full: architect model" "--provider claude-bridge --model claude-opus-5-6"
[ "$(grep -o -- '--append-system-prompt' <<<"$out" | wc -l)" = 30 ] && ok "full: persona, team rules and project rules per agent" || bad "full: append-system-prompt count"
has "full: persona path" "$TMP/agents/security-reviewer.md"
has "full: team rules path" "--append-system-prompt $TMP/proj/.herdr-team/team.md"
has "full: project rules path" "--append-system-prompt $TMP/proj/.herdr-team/project.md"
has "full: architect gets the left tall pane" "agent start architect --kind pi --pane <pane:design:1>"
has "full: planner gets the right top pane" "agent start planner --kind pi --pane <pane:design:2>"
has "full: explorer gets the right bottom pane" "agent start explorer --kind pi --pane <pane:design:3>"
has "full: tests is third in build" "agent start tests --kind pi --pane <pane:build:3>"
has "full: debugger is third in verify" "agent start debugger --kind pi --pane <pane:verify:3>"
[ ! -e "$TMP/proj/.herdr-team" ] && ok "plan writes nothing into the project dir" || bad "plan created .herdr-team"
# read-only guarantee: only these herdr subcommands may be called by plan
bad_calls=$(grep -vE ' (status --json|session list --json|workspace list|pane get [^ ]+|agent list|agent get [^ ]+|--version)$' "$FAKE_HERDR_LOG" | grep -v '^$' || true)
[ -z "$bad_calls" ] && ok "plan only calls read-only herdr commands" || bad "plan called mutating commands: $bad_calls"
grep -q ' --session T ' "$FAKE_HERDR_LOG" && ok "every herdr call carries --session T" || bad "--session missing"
[ -z "$(grep -v -E '^env\[HERDR_SESSION= HERDR_PANE_ID=\] --(session T|version)' "$FAKE_HERDR_LOG")" ] && ok "HERDR_* env never reaches herdr, --session always first" || bad "env leak or missing --session: $(cat "$FAKE_HERDR_LOG" | head -3)"

echo "# small plan"
run "$SMALL" plan --session T --dir "$TMP/proj"
rc0 "small plan exits 0"
cnt "small: 4 agent starts" 4 'agent start [a-z]+ --kind pi'
for r in explorer builder tests reviewer; do has "small: intercom name T.$r" "--name T.$r"; done
cnt "small: 1 tab" 1 'tab create --workspace w1'
has "small: tab crew" "--label crew"
cnt "small: 2x2 = 1 right + 2 down splits" 1 'pane split .*--direction right'
cnt "small: down splits" 2 'pane split .*--direction down'
cnt "small: read-only roles (explorer, reviewer)" 2 '--tools read,grep,find,ls,intercom,hand_in'
has "small: builder persona" "backend-developer.md"
has "small: explorer top-left" "agent start explorer --kind pi --pane <pane:crew:1>"
has "small: builder top-right" "agent start builder --kind pi --pane <pane:crew:2>"
has "small: tests bottom-left" "agent start tests --kind pi --pane <pane:crew:3>"
has "small: reviewer bottom-right" "agent start reviewer --kind pi --pane <pane:crew:4>"

echo "# overrides"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend=api --model api=ollama-cloud/other-model --model tests=ollama-cloud/t-model
rc0 "rename + model plan exits 0"
has "rename: new intercom name" "--name T.api"
hasnt "rename: old intercom name gone" "--name T.backend"
has "rename: agent name is the new role" "agent start api --kind pi"
has "rename: persona unchanged" "backend-developer.md"
has "model override by renamed key" "--provider ollama-cloud --model other-model "
has "model override by role" "--provider ollama-cloud --model t-model "
HERDR_TEAM_MODEL_SECREV="claude-bridge/x-model" run "$FULL" plan --session T --dir "$TMP/proj"
has "env model override" "--provider claude-bridge --model x-model "
run "$FULL" plan --session T --dir "$TMP/proj" --prefix proj
has "prefix replaces the session name in intercom names" "--name proj.backend"
HERDR_SESSION=T2 run "$FULL" plan --dir "$TMP/proj"
has "HERDR_SESSION is the default session" "--session T2 "
HERDR_SESSION=T2 run "$FULL" plan --session T3 --dir "$TMP/proj"
has "--session wins over HERDR_SESSION" "--session T3 "

echo "# refusals"
run env -u HERDR_SESSION "$FULL" plan --dir "$TMP/proj"
rcN "no session given and no HERDR_SESSION: refuses (no silent fallback)"
run "$FULL" plan --session 'bad name' --dir "$TMP/proj"; rcN "session with space refused"
run "$FULL" plan --session 'a;b' --dir "$TMP/proj"; rcN "session with ; refused"
run "$FULL" plan --session '-x' --dir "$TMP/proj"; rcN "session starting with - refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend='x/y'; rcN "rename to bad name refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename nonesuch=zzz; rcN "rename of unknown role refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend=lead; rcN "rename to lead refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend=tests; rcN "rename onto an existing role refused"
run "$FULL" plan --session T --dir "$TMP/proj" --model nonesuch=a/b; rcN "model for unknown role refused"
run "$FULL" plan --session T --dir "$TMP/proj" --model 'backend=a b'; rcN "model with space refused"
run "$FULL" plan --session T --dir "$TMP/proj" --bogus; rcN "unknown option refused"
run "$FULL" plan --session T --dir "$TMP/nonexistent"; rcN "missing --dir refused"
run "$FULL" plan --session T --dir "relative/path"; rcN "relative --dir refused"
run "$FULL" frobnicate --session T; rcN "unknown command refused"
mv "$TMP/agents/security-reviewer.md" "$TMP/agents/sr.bak"
run "$FULL" plan --session T --dir "$TMP/proj"
rcN "missing persona file: full plan fails"
has "missing persona is named" "security-reviewer"
run "$SMALL" plan --session T --dir "$TMP/proj"
rc0 "small team does not need the security persona"
mv "$TMP/agents/sr.bak" "$TMP/agents/security-reviewer.md"

echo "# create-session plan"
run "$SMALL" plan --create-session T --dir "$TMP/proj"
rc0 "create-session plan exits 0"
has "plans systemd-run" "systemd-run"
has "unit name" "--unit=herdr-team-T"
has "server command" "--session T server"
has "workspace create" "workspace create"
has "lead start" "agent start lead"
leadline="$(grep -m1 'agent start lead' <<<"$out")"
[[ "$leadline" == *"/.herdr-team/team.md"*"/.herdr-team/lead.md"*"/.herdr-team/project.md"* ]] && ok "lead gets team, lead and project rules" || bad "lead rules: $leadline"
run "$SMALL" plan --create-session default --dir "$TMP/proj"
rcN "create-session on an existing session name (default) refused"
bad_calls=$(grep -vE ' (status --json|session list --json|workspace list|pane get [^ ]+|agent list|agent get [^ ]+|--version)$' "$FAKE_HERDR_LOG" | grep -v '^$' || true)
[ -z "$bad_calls" ] && ok "create-session plan calls no mutating herdr command" || bad "mutating: $bad_calls"

echo "# --model lead"
run "$SMALL" plan --create-session T --dir "$TMP/proj" --model lead=claude-bridge/lead-model
rc0 "--model lead= is accepted"
has "--model lead= reaches the lead start" "--name T.lead --provider claude-bridge --model lead-model"
HERDR_TEAM_MODEL_LEAD=claude-bridge/env-lead run "$SMALL" plan --create-session T --dir "$TMP/proj"
has "HERDR_TEAM_MODEL_LEAD env" "--provider claude-bridge --model env-lead"

run "$SMALL" plan --create-session T --dir "$TMP/proj" --no-scaffold
hasnt "--no-scaffold without a project.md loads none (workers and lead)" ".herdr-team/project.md"
mkdir -p "$TMP/proj-ln/.herdr-team" && echo other > "$TMP/elsewhere.md" && ln -s "$TMP/elsewhere.md" "$TMP/proj-ln/.herdr-team/project.md"
run "$SMALL" plan --session T --dir "$TMP/proj-ln" --no-scaffold
rc0 "plan with a symlinked project.md exits 0"
hasnt "a symlinked project.md is not loaded" ".herdr-team/project.md"

echo "# tab layout comes from the role table"
mkscript() { # mkscript NAME 'extra role line' -> a copy of the small script with one more role
  awk -v extra="$2" -v src="$ROOT/lib/herdr-team-lib.sh" '/^source /{print "source \"" src "\""; next} {print} /^HT_ROLES=\(/{print "  \"" extra "\""}' "$SMALL" > "$TMP/$1"; chmod +x "$TMP/$1"; }
mkscript five.sh 'extra|explorer|ollama-cloud/x|low||crew|extra lane'
run "$TMP/five.sh" plan --session T --dir "$TMP/proj"
rcN "a fifth role in one tab is refused (max 4 panes per tab)"
mkscript two.sh 'extra|explorer|ollama-cloud/x|low||second|extra lane'
run "$TMP/two.sh" plan --session T --dir "$TMP/proj"
rc0 "a role with a new tab label gets its own tab"
has "new tab is created from the table" "--label second"
cnt "two tabs" 2 'tab create --workspace w1'

echo "# roles --json"
run env -u HERDR_SESSION "$FULL" roles --json
rc0 "roles --json exits 0 with no session at all"
[ ! -s "$FAKE_HERDR_LOG" ] && ok "roles --json makes no herdr call" || bad "roles --json called herdr: $(head -2 "$FAKE_HERDR_LOG")"
RJ="$out"
jq -e . >/dev/null 2>&1 <<<"$RJ" && ok "roles --json: stdout parses (stderr merged in)" || bad "roles --json is not JSON: ${RJ:0:200}"
[ "$(jq -r '.roles | map(.key) | join(" ")' <<<"$RJ")" = "architect planner explorer backend frontend tests senior reviewer secrev debugger" ] && ok "roles --json: 10 roles in table order" || bad "role keys: $(jq -c '[.roles[].key]' <<<"$RJ")"
[ "$(jq -r '[.roles[] | keys | join(",")] | unique | join(";")' <<<"$RJ")" = "access,available,key,lane,model,persona,tab,thinking" ] && ok "roles --json: every entry has exactly the eight fields" || bad "fields: $(jq -c '[.roles[] | keys] | unique' <<<"$RJ")"
[ "$(jq -r '.roles[] | select(.key=="backend") | .access' <<<"$RJ")" = write ] && ok "roles --json: open role access write" || bad "backend access"
[ "$(jq -r '.roles[] | select(.key=="reviewer") | .access' <<<"$RJ")" = read ] && ok "roles --json: read-only role access read" || bad "reviewer access"
[ "$(jq -r '[.roles[].available] | all' <<<"$RJ")" = true ] && ok "roles --json: all available with the test personas" || bad "available: $(jq -c '[.roles[].available]' <<<"$RJ")"
[ "$(jq -r '[.roles[].tab] | join(" ")' <<<"$RJ")" = "design design design build build build build verify verify verify" ] && ok "roles --json: tabs design x3, build x4, verify x3" || bad "tabs: $(jq -c '[.roles[].tab]' <<<"$RJ")"
[ "$(jq -r '.roles[] | select(.key == "backend") | .model' <<<"$RJ")" = "ollama-cloud/deepseek-v4.1-flash:1214" ] && ok "roles --json: backend model from the table" || bad "backend model"
[ "$(jq -r '.roles[] | select(.key == "backend") | .persona' <<<"$RJ")" = "backend-developer" ] && ok "roles --json: persona name without .md" || bad "backend persona"
[ "$(jq -r '.roles[] | select(.key == "architect") | .thinking' <<<"$RJ")" = "high" ] && ok "roles --json: thinking level" || bad "thinking"
[ "$(jq -r '[.roles[] | select(.lane | type != "string" or length == 0)] | length' <<<"$RJ")" = 0 ] && ok "roles --json: every lane is a non-empty string" || bad "lane"
HERDR_TEAM_MODEL_BACKEND="claude-bridge/x" run env -u HERDR_SESSION "$FULL" roles --json
[ "$(jq -r '.roles[] | select(.key == "backend") | .model' <<<"$out")" = "claude-bridge/x" ] && ok "roles --json: HERDR_TEAM_MODEL_<ROLE> is honoured" || bad "env model override not in roles --json"
# [lc51] the senior role and the lead entry
[ "$(jq -r '.roles[] | select(.key == "senior") | [.persona,.model,.thinking,.tab] | join(" ")' <<<"$RJ")" = "senior-developer claude-bridge/claude-sonnet-5-6 high build" ] && ok "roles --json: senior row" || bad "senior row: $(jq -c '.roles[] | select(.key == "senior")' <<<"$RJ")"
[ "$(jq -c '.lead' <<<"$RJ")" = '{"model":"claude-bridge/claude-sonnet-5-6"}' ] && ok "roles --json: lead entry carries the lead model" || bad "lead entry: $(jq -c '.lead' <<<"$RJ")"
[ "$(jq -r 'keys | join(",")' <<<"$RJ")" = "lead,roles" ] && ok "roles --json: top-level keys are exactly roles and lead" || bad "top-level keys: $(jq -c 'keys' <<<"$RJ")"
HERDR_TEAM_MODEL_LEAD="claude-bridge/claude-opus-5-6" run env -u HERDR_SESSION "$FULL" roles --json
[ "$(jq -r '.lead.model' <<<"$out")" = "claude-bridge/claude-opus-5-6" ] && ok "roles --json: the lead entry follows HERDR_TEAM_MODEL_LEAD" || bad "lead env: $out"
run "$FULL" plan --session T --dir "$TMP/proj" --roles backend,senior
rc0 "plan --roles backend,senior exits 0"
has "senior has an agent start line" "agent start senior --kind pi"
has "senior gets its intercom name" "--name T.senior"
has "senior model" "--provider claude-bridge --model claude-sonnet-5-6 --thinking high --name T.senior"
run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend --model backend=ollama-cloud/glm-5.3
has "up --dry-run shows the overridden model in the plan" "--provider ollama-cloud --model glm-5.3 --thinking high --name T.backend"
run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend
has "positive control: without --model the plan shows the table model" "--provider ollama-cloud --model deepseek-v4.1-flash:1214 --thinking high --name T.backend"
mv "$TMP/agents/security-reviewer.md" "$TMP/agents/sr.bak"
run env -u HERDR_SESSION "$FULL" roles --json
rc0 "roles --json with a missing persona still exits 0"
[ "$(jq -r '[.roles[] | select(.available == false) | .key] | join(",")' <<<"$out")" = "secrev" ] && ok "roles --json: only secrev is unavailable" || bad "unavailable: $(jq -c '[.roles[] | select(.available == false) | .key]' <<<"$out")"
mv "$TMP/agents/sr.bak" "$TMP/agents/security-reviewer.md"
env -u HERDR_SESSION "$FULL" roles --json >"$TMP/roles.out" 2>"$TMP/roles.err"
[ ! -s "$TMP/roles.err" ] && ok "roles --json: stderr stays empty" || bad "roles --json wrote to stderr: $(head -c 200 "$TMP/roles.err")"
[ "$(wc -l < "$TMP/roles.out")" = 1 ] && jq -e 'type == "object" and (keys == ["lead","roles"])' "$TMP/roles.out" >/dev/null && ok "roles --json: exactly one JSON object on stdout" || bad "roles --json shape"
run env -u HERDR_SESSION "$FULL" roles;                              rcN "roles without --json is refused"
run env -u HERDR_SESSION "$FULL" roles --json --session T;           rcN "roles --json --session is refused"
run env -u HERDR_SESSION "$FULL" roles --json --dir /x;              rcN "roles --json --dir is refused"
run env -u HERDR_SESSION "$FULL" roles --json --roles backend;       rcN "roles --json --roles is refused"
run env -u HERDR_SESSION "$FULL" roles --session T --json;           rcN "roles --session T --json is refused"
run env -u HERDR_SESSION "$FULL" roles --json --json;                rcN "roles --json --json is refused"
run env -u HERDR_SESSION "$FULL" roles --bogus;                      rcN "roles --bogus is refused"
run env -u HERDR_SESSION "$SMALL" roles --json
rc0 "small script: roles --json exits 0"
[ "$(jq -r '.roles | map(.key) | join(" ")' <<<"$out")" = "explorer builder tests reviewer" ] && ok "small script: roles --json lists 4 roles with builder" || bad "small roles: $(jq -c '[.roles[].key]' <<<"$out")"
[ "$(jq -r '[.roles[].tab] | unique | join(",")' <<<"$out")" = "crew" ] && ok "small script: all roles on the crew tab" || bad "small tabs"
run env -u HERDR_SESSION PATH="$(dirname "$(command -v jq)"):/usr/bin:/bin" "$FULL" roles --json
rc0 "roles --json needs neither herdr nor pi on PATH"

echo "# --roles (plan mode)"
RP="explorer,backend,tests,reviewer"
run "$FULL" plan --session T --dir "$TMP/proj" --roles "$RP"
rc0 "--roles of 4 exits 0"
R4="$out"
cnt "--roles 4: 4 agent starts" 4 'agent start [a-z]+ --kind pi'
cnt "--roles 4: exactly one tab" 1 'tab create --workspace w1'
has "--roles 4: the tab is crew" "--label crew"
hasnt "--roles 4: no design tab" "--label design"
cnt "--roles 4: 1 right split" 1 'pane split .*--direction right'
cnt "--roles 4: 2 down splits" 2 'pane split .*--direction down'
has "--roles 4: explorer pane 1" "agent start explorer --kind pi --pane <pane:crew:1>"
has "--roles 4: backend pane 2" "agent start backend --kind pi --pane <pane:crew:2>"
has "--roles 4: tests pane 3" "agent start tests --kind pi --pane <pane:crew:3>"
has "--roles 4: reviewer pane 4" "agent start reviewer --kind pi --pane <pane:crew:4>"
for r in explorer backend tests reviewer; do has "--roles 4: intercom name T.$r" "--name T.$r"; done
hasnt "--roles 4: no architect" "--name T.architect"
hasnt "--roles 4: no secrev" "--name T.secrev"
run "$FULL" plan --session T --dir "$TMP/proj" --roles reviewer,tests,backend,explorer
[ "$out" = "$R4" ] && ok "--roles: argument order is ignored (table order)" || bad "--roles: a different order gave a different plan"
run "$FULL" plan --session T --dir "$TMP/proj" --roles backend
rc0 "--roles backend exits 0"
cnt "--roles 1: one start" 1 'agent start [a-z]+ --kind pi'
has "--roles 1: crew" "--label crew"
cnt "--roles 1: no split" 0 'pane split'
run "$FULL" plan --session T --dir "$TMP/proj" --roles explorer,backend
cnt "--roles 2: one right split" 1 'pane split .*--direction right'
cnt "--roles 2: no down split" 0 'pane split .*--direction down'
run "$FULL" plan --session T --dir "$TMP/proj" --roles architect,planner,explorer
rc0 "--roles of 3 design roles exits 0"
has "--roles 3 design roles: crew, not design" "--label crew"
hasnt "--roles 3 design roles: no design tab" "--label design"
cnt "--roles 3: 1 right split" 1 'pane split .*--direction right'
cnt "--roles 3: 1 down split" 1 'pane split .*--direction down'
run "$FULL" plan --session T --dir "$TMP/proj" --roles architect,planner,explorer,backend,tests
rc0 "--roles of 5 exits 0"
hasnt "--roles 5: no crew" "--label crew"
has "--roles 5: design tab" "--label design"
has "--roles 5: build tab" "--label build"
hasnt "--roles 5: no verify tab" "--label verify"
cnt "--roles 5: two tabs" 2 'tab create --workspace w1'
cnt "--roles 5: 5 starts" 5 'agent start [a-z]+ --kind pi'
run "$FULL" plan --session T --dir "$TMP/proj"; PLAIN="$out"
run "$FULL" plan --session T --dir "$TMP/proj" --roles debugger,secrev,reviewer,senior,tests,frontend,backend,explorer,planner,architect
[ "$out" = "$PLAIN" ] && ok "--roles with all ten = the plain plan" || bad "--roles with all ten differs from the plain plan"
run "$SMALL" plan --session T --dir "$TMP/proj" --roles explorer,reviewer
rc0 "small script: --roles subset exits 0"
cnt "small --roles 2: 2 starts" 2 'agent start [a-z]+ --kind pi'
for bad_roles in nonesuch 'backend,backend' '' 'a,,b' 'backend,' ',backend' 'backend,,tests' 'a b' '../x' 'Backend' 'backend tests' '-x' 'backend;tests' 'a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p,q'; do
  run "$FULL" plan --session T --dir "$TMP/proj" --roles "$bad_roles"; rcN "--roles '$bad_roles' is refused"
done
run "$FULL" plan --session T --dir "$TMP/proj" --roles; rcN "--roles without a value is refused"
run "$FULL" plan --session T --dir "$TMP/proj" --roles backend --rename backend=x; rcN "--roles then --rename is refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend=x --roles backend; rcN "--rename then --roles is refused"
run "$FULL" plan --session T --dir "$TMP/proj" --rename backend=x --roles tests; rcN "--rename of another role then --roles is refused too"
for c in status down relaunch lead-alias; do
  run "$FULL" "$c" --roles backend --session T --dir "$TMP/proj"; rcN "--roles on $c is refused"
done
run env -u HERDR_SESSION "$FULL" roles --json --roles backend; rcN "--roles on roles is refused"
mv "$TMP/agents/security-reviewer.md" "$TMP/agents/sr.bak"
run "$FULL" plan --session T --dir "$TMP/proj" --roles "$RP"
rc0 "a missing persona of an UNSELECTED role is no error"
run "$FULL" plan --session T --dir "$TMP/proj" --roles secrev
rcN "a missing persona of a SELECTED role refuses"
has "the refusal names the persona" "security-reviewer"
mv "$TMP/agents/sr.bak" "$TMP/agents/security-reviewer.md"
run "$FULL" plan --session T --dir "$TMP/proj" --roles nonesuch
has "an unknown role names the roles" "unknown role"

echo "# state-driven commands (fake herdr in fixture mode)"
PROJ2=""
fx_new() { # fx_new -> fixture for the small team, session T, lead pane w1:p1
  rm -rf "$TMP/fx" "$TMP/proj-fx"; FD="$TMP/fx"; PROJ2="$TMP/proj-fx"
  mkdir -p "$FD/pane" "$FD/agent" "$PROJ2/.herdr-team"; git -C "$PROJ2" init -q
  local n=1 id t
  for id in 1 2 3 4 5; do
    t=$([ "$id" = 1 ] && echo w1:t1 || echo w1:t2)
    printf '{"pane_id":"w1:p%s","tab_id":"%s","terminal_id":"term_%s","workspace_id":"w1","cwd":"%s","agent_status":"unknown"}\n' "$id" "$t" "$id" "$PROJ2" > "$FD/pane/w1_p$id"
  done
  local a=(lead:1:idle explorer:2:idle builder:3:idle tests:4:working reviewer:5:idle) x
  for x in "${a[@]}"; do IFS=: read -r nm pn st <<<"$x"; printf '{"name":"%s","pane_id":"w1:p%s","agent_status":"%s"}\n' "$nm" "$pn" "$st" > "$FD/agent/$nm"; done
  echo 9 > "$FD/seq"; echo "# rules" > "$PROJ2/.herdr-team/team.md"
  jq -n --arg d "$PROJ2" '{version:2,variant:"small",session:"T",prefix:"T",dir:$d,workspace:"w1",lead_pane:"w1:p1",lead_terminal:"term_1",created_session:false,unit:"",rename:{},
    tabs:[{label:"crew",tab_id:"w1:t2"}],
    panes:[{pane:"w1:p2",terminal:"term_2",tab_id:"w1:t2"},{pane:"w1:p3",terminal:"term_3",tab_id:"w1:t2"},{pane:"w1:p4",terminal:"term_4",tab_id:"w1:t2"},{pane:"w1:p5",terminal:"term_5",tab_id:"w1:t2"}],
    roles:{explorer:{pane:"w1:p2",tab_id:"w1:t2",terminal:"term_2"},builder:{pane:"w1:p3",tab_id:"w1:t2",terminal:"term_3"},tests:{pane:"w1:p4",tab_id:"w1:t2",terminal:"term_4"},reviewer:{pane:"w1:p5",tab_id:"w1:t2",terminal:"term_5"}}}' > "$PROJ2/.herdr-team/state.json"
}
sj() { jq "$@" "$PROJ2/.herdr-team/state.json" > "$PROJ2/st.tmp" && mv "$PROJ2/st.tmp" "$PROJ2/.herdr-team/state.json"; } # edit the fixture state
fxrun() { run env FAKE_DIR="$FD" "$@"; }

fx_new
fxrun "$SMALL" status --session T --dir "$PROJ2"
rc0 "status exits 0"
cnt "status: header + lead + 4 roles" 6 '^(ROLE|lead|explorer|builder|tests|reviewer) '
has "status: shows the working agent" "working"
has "status: intercom name" "T.builder"
fx_new; printf '{"pane_id":"w1:p3","tab_id":"w1:t2","terminal_id":"term_OTHER","workspace_id":"w1","cwd":"/x"}\n' > "$FD/pane/w1_p3"
fxrun "$SMALL" status --session T --dir "$PROJ2"
has "status: a pane with another terminal id is marked stale" "stale pane"

echo "# down"
fx_new
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes --dry-run
rc0 "down --dry-run exits 0"
cnt "down dry-run: 4 pane closes planned" 4 'PLAN .*pane close'
hasnt "down dry-run: lead pane never closed" "pane close w1:p1"
[ -f "$PROJ2/.herdr-team/state.json" ] && ok "down --dry-run keeps state" || bad "down --dry-run removed state"
fx_new
HERDR_SESSION=T HERDR_PANE_ID=w1:p3 fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
rc0 "down (caller sits in the builder pane) exits 0"
has "down protects the caller's pane" "SKIP  builder: that is a protected pane"
hasnt "down never closes the caller's pane" "pane close w1:p3"
fx_new
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
rc0 "down --yes exits 0"
cnt "down closes exactly the 4 recorded panes" 4 '^closed [a-z]+ [(]'
[ ! -f "$FD/pane/w1_p2" ] && [ -f "$FD/pane/w1_p1" ] && ok "down: workers' panes gone, lead pane still there" || bad "down closed the wrong panes"
[ ! -e "$PROJ2/.herdr-team/state.json" ] && ok "down removes state after success" || bad "state not removed"
fx_new; sj '.lead_pane="w1:p2"'
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
has "down protects the recorded lead pane too" "SKIP  explorer: that is a protected pane"
fx_new; jq '.tab_id="w1:t9"' "$FD/pane/w1_p4" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p4"
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
rcN "down with a moved pane exits non-zero"
has "down skips a pane moved to another tab" "SKIP  tests"
has "down prints a manual close hint for the skipped pane" "herdr --session T pane close w1:p4"
[ -f "$FD/pane/w1_p4" ] && ok "moved pane not closed" || bad "moved pane was closed"
[ -f "$PROJ2/.herdr-team/state.json" ] && ok "down keeps state after skipping a pane" || bad "state removed although a pane was skipped"
[ "$(jq '.panes | length' "$PROJ2/.herdr-team/state.json")" = 1 ] && ok "closed panes are pruned from the kept state" || bad "state panes: $(jq -c .panes "$PROJ2/.herdr-team/state.json")"
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
cnt "second down closes nothing more" 0 '^closed [a-z]+ [(]'
fx_new; jq '.terminal_id="term_REUSED"' "$FD/pane/w1_p5" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p5"
fxrun "$SMALL" down --session T --dir "$PROJ2" --yes
rcN "down with a recycled pane id exits non-zero"
has "down skips a reused pane id (terminal id differs)" "SKIP  reviewer"
[ -f "$FD/pane/w1_p5" ] && ok "foreign pane with a recycled id not closed" || bad "recycled pane id was closed"
fx_new
run env FAKE_DIR="$FD" FAKE_FAIL_CLOSE=w1:p3 "$SMALL" down --session T --dir "$PROJ2" --yes
rcN "down returns non-zero when a close fails"
[ -f "$PROJ2/.herdr-team/state.json" ] && ok "down keeps state after a failed close" || bad "state removed after failed close"
fx_new
fxrun "$SMALL" down --session T --dir "$PROJ2"
rcN "down without --yes and no terminal refuses"
[ "$(grep -c 'pane close' "$FAKE_HERDR_LOG")" = 0 ] && ok "refused down closes nothing" || bad "down closed panes without confirmation"

echo "# relaunch"
fx_new
fxrun "$SMALL" relaunch tests --session T --dir "$PROJ2" --dry-run
has "relaunch skips a busy worker" "SKIP  tests: state 'working'"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2" --dry-run
rc0 "relaunch builder --dry-run"
has "relaunch plans the quit" "PLAN  quit pi in w1:p3"
has "relaunch restarts with the table's persona" "agent start builder --kind pi --pane w1:p3"
has "relaunch keeps the name" "--name T.builder"
has "relaunch loads the team rules" "--append-system-prompt $PROJ2/.herdr-team/team.md"
hasnt "no project rules when there is no project.md" ".herdr-team/project.md"
[ "$(cat "$PROJ2/.herdr-team/team.md")" = "# rules" ] && ok "relaunch --dry-run writes nothing" || bad "dry-run rewrote team.md"
echo mine > "$PROJ2/.herdr-team/project.md"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2" --dry-run
has "relaunch loads the project rules" "--append-system-prompt $PROJ2/.herdr-team/project.md"
rm -f "$PROJ2/.herdr-team/project.md" "$PROJ2/.herdr-team/team.md"
fxrun "$SMALL" relaunch tests --force --session T --dir "$PROJ2" --dry-run
has "relaunch --force takes a busy worker" "PLAN  quit pi in w1:p4"
fxrun "$SMALL" relaunch builder --model builder=ollama-cloud/other --session T --dir "$PROJ2" --dry-run
has "relaunch honours --model" "--provider ollama-cloud --model other"
fxrun "$SMALL" relaunch --model nonesuch=a/b --session T --dir "$PROJ2" --dry-run
rcN "relaunch --model for an unknown role is an error"
fxrun "$SMALL" relaunch nonesuch --session T --dir "$PROJ2" --dry-run
rcN "relaunch of an unknown role is an error"
run env FAKE_DIR="$FD" FAKE_FAIL_SEND=1 "$SMALL" relaunch builder --session T --dir "$PROJ2"
rcN "relaunch: a failed send-text is a FAIL, not a crash"
has "relaunch reports the failed role" "FAIL  builder"
grep -q 'T.lead' "$PROJ2/.herdr-team/team.md" && grep -q 'T.lead' "$PROJ2/.herdr-team/lead.md" && ok "relaunch renders the team rules (also for a team started before them)" || bad "relaunch did not render the rules"
grep -q 'global-constraints.md' "$PROJ2/.herdr-team/team.md" && grep -q 'PROTOCOL.md' "$PROJ2/.herdr-team/team.md" && ok "team rules: an older team's rule files still apply without project.md" || bad "older rule files are dropped silently"
fx_new; jq '.terminal_id="term_NEW"' "$FD/pane/w1_p3" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p3"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2" --dry-run
rcN "relaunch refuses a pane that is not the recorded one"
has "relaunch says why" "not the pane"

fx_new; rm -f "$FD/agent/builder"; echo '{"name":null,"pane_id":"w1:p3","agent_status":"idle"}' > "$FD/agent/stranger"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2"
rcN "relaunch refuses to start into a pane where another agent runs"
has "relaunch says another agent runs there" "another agent"
hasnt "relaunch types nothing into it" "agent start builder"

echo "# lead-alias"
fx_new
HERDR_SESSION=T HERDR_PANE_ID=w1:p3 fxrun "$SMALL" lead-alias --dry-run --session T --dir "$PROJ2"
rc0 "lead-alias from a worker pane exits 0"
has "lead-alias targets the recorded lead pane" "pane send-text w1:p1 /alias\\ T.lead"
hasnt "lead-alias never targets the calling pane" "send-text w1:p3"
fx_new; echo '{"name":"lead","pane_id":"w1:p1","agent_status":"working"}' > "$FD/agent/lead"
fxrun "$SMALL" lead-alias --dry-run --session T --dir "$PROJ2"
rcN "lead-alias refuses a working lead"
fx_new; rm -f "$FD/agent/lead"
fxrun "$SMALL" lead-alias --dry-run --force --session T --dir "$PROJ2"
rcN "lead-alias refuses a pane without a running agent, even with --force"
fx_new; sj '.lead_pane=""'
fxrun "$SMALL" lead-alias --dry-run --session T --dir "$PROJ2"
rcN "lead-alias without a recorded lead pane refuses (never guesses)"
fx_new
run env FAKE_DIR="$FD" FAKE_FAIL_SEND=1 "$SMALL" lead-alias --session T --dir "$PROJ2"
rcN "lead-alias: a failed send is an error"

echo "# state.json is untrusted"
fx_new; sj '.roles.evil={pane:"w1:p2",tab_id:"w1:t2",terminal:"term_2"}'
fxrun "$SMALL" status --session T --dir "$PROJ2"
rcN "a role key outside the role table is refused"
has "refusal names the key" "evil"
fx_new; sj '.roles.builder.persona="/etc/passwd" | .roles.explorer.tools=""'  # [lc51] a recorded model is now honoured (own test below); persona and tools never are
fxrun "$SMALL" relaunch builder explorer --force --session T --dir "$PROJ2" --dry-run
rc0 "persona/tools in state.json are ignored"
hasnt "no persona from state.json" "/etc/passwd"
has "persona comes from the role table" "$TMP/agents/backend-developer.md"
has "read-only allowlist comes from the role table" "agent start explorer --kind pi --pane w1:p2 --timeout 90000 -- --provider ollama-cloud --model glm-5.3-flash --thinking low --name T.explorer --append-system-prompt $TMP/agents/explorer.md --append-system-prompt $PROJ2/.herdr-team/team.md --tools read,grep,find,ls,intercom,hand_in"
fx_new; sj '.session="other"'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "state of another session refused"
fx_new; sj '.variant="full"'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "state of the other variant refused"
fx_new; sj '.roles.builder.pane="w1:p3; rm -rf /"'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "bad pane id in state refused"
fx_new; sj '.roles.builder.terminal="x y"'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "bad terminal id in state refused"
fx_new; sj '.panes[0].pane="../x"'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "bad pane id in the pane list refused"
fx_new; printf '%s' '{not json' > "$PROJ2/.herdr-team/state.json"
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "corrupt state refused"
fx_new; printf '{"version":2,"session":"T","variant":"small","prefix":"T\\u001b[2J","roles":{},"panes":[],"tabs":[]}' > "$PROJ2/.herdr-team/state.json"
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "escape sequence in a state value refused"
hasnt "no raw escape reaches the terminal" $'\033'
fx_new; sj '.prefix="foo"'
fxrun "$SMALL" status --session T --dir "$PROJ2"
rcN "a state with another team's prefix is refused without --prefix"
has "refusal tells to pass --prefix" "--prefix"
hasnt "no foreign names printed" "foo.builder"
fxrun "$SMALL" status --session T --dir "$PROJ2" --prefix foo
rc0 "the same --prefix is accepted"
has "explicit prefix is used" "foo.builder"
fxrun "$SMALL" status --session T --dir "$PROJ2" --prefix bar; rcN "a --prefix that differs from the state is refused"
fx_new; sj '.rename={nonesuch:"x"}'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a recorded rename of an unknown role is refused"
fx_new; sj '.rename={builder:"tests"}'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a recorded rename onto an existing role is refused"
fx_new; sj '.rename={builder:"lead"}'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a recorded rename to lead is refused"
fx_new; sj '.rename={builder:"a b"}'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a recorded rename with a bad name is refused"
fx_new; sj '.rename={builder:"maker"} | .roles.maker=.roles.builder | del(.roles.builder)'
fxrun "$SMALL" status --session T --dir "$PROJ2"
has "renames are adopted from the state" "T.maker"
fxrun "$SMALL" status --session T --dir "$PROJ2" --rename builder=other; rcN "a different --rename than the state is refused"
fx_new; mv "$PROJ2/.herdr-team" "$PROJ2/real-coord"; ln -s "$PROJ2/real-coord" "$PROJ2/.herdr-team"
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a symlinked .herdr-team is refused (status)"
fxrun "$SMALL" plan --session T --dir "$PROJ2"; rcN "a symlinked .herdr-team is refused (plan)"
fx_new; git -C "$PROJ2" -c user.name=t -c user.email=t@t -c commit.gpgsign=false add -f .herdr-team/state.json && git -C "$PROJ2" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m x
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a repository that tracks .herdr-team is refused"
has "refusal says tracked" "tracked"

echo "# rule files: hardening"
fx_new; mkdir "$TMP/outside-rules"; rm -f "$PROJ2/.herdr-team/team.md"; ln -s "$TMP/outside-rules" "$PROJ2/.herdr-team/team.md"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2"
[ ! -L "$PROJ2/.herdr-team/team.md" ] && [ -f "$PROJ2/.herdr-team/team.md" ] && [ -z "$(ls "$TMP/outside-rules")" ] && ok "a team.md symlinked to a directory is replaced, nothing is written outside" || bad "wrote through a symlinked team.md: $(ls "$TMP/outside-rules")"
fx_new; echo mine > "$PROJ2/.herdr-team/project.md"; chmod 0666 "$PROJ2/.herdr-team/project.md"
fxrun "$SMALL" status --session T --dir "$PROJ2"
rcN "a world-writable entry in .herdr-team is refused"
has "refusal says writable" "writable by others"
rm -rf "$TMP/nt" && cp -a "$ROOT" "$TMP/nt" && rm -f "$TMP/nt/templates/lead.md"
fx_new
fxrun "$TMP/nt/$(basename "$SMALL")" relaunch builder --session T --dir "$PROJ2"
rcN "relaunch with a missing template fails"
has "says which template" "missing template"
[ "$(cat "$PROJ2/.herdr-team/team.md")" = "# rules" ] && ok "the old team rules survive a missing template" || bad "team.md was overwritten"

echo "# up with the stateful fake"
rm -rf "$TMP/fx" "$TMP/proj-up"; FD="$TMP/fx"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-up"; git -C "$TMP/proj-up" init -q
PU="$TMP/proj-up"
fxrun "$SMALL" up --session T --dir "$PU"
rc0 "up (fake) exits 0"
cnt "up: 4 agents started" 4 '^OK    (explorer|builder|tests|reviewer) '
[ "$(jq '.panes | length' "$PU/.herdr-team/state.json")" = 4 ] && ok "state lists the 4 created panes" || bad "state panes: $(jq -c .panes "$PU/.herdr-team/state.json")"
[ "$(jq -r '.roles.tests.terminal' "$PU/.herdr-team/state.json")" != null ] && ok "state records terminal ids" || bad "no terminal id in state"
[ "$(jq -r '.rename|length' "$PU/.herdr-team/state.json")" = 0 ] && ok "state records renames (none)" || bad "state rename"
grep -qxF '.herdr-team/' "$PU/.git/info/exclude" && ok ".herdr-team excluded from git" || bad "no git exclude"
R="$PU/.herdr-team"
[ -f "$R/team.md" ] && [ -f "$R/lead.md" ] && [ -f "$R/project.md" ] && [ -f "$R/board.md" ] && ok "three rule files and the board written" || bad "rule files missing"
[ ! -e "$R/PROTOCOL.md" ] && [ ! -e "$R/global-constraints.md" ] && [ ! -e "$R/lead-guidelines.md" ] && ok "no old rule files written" || bad "old rule files written"
# [lc67 P5 T8] the lead is told how to ask the owner
grep -q 'herdr-queue ask' "$PU/.herdr-team/lead.md" && ok "lead rules: ask the owner with herdr-queue ask" || bad "lead rules without the ask rule"
# [lc67 P5 T8b] what the lead receives and what a tap does to several open asks
grep -q 'Answer to <task> (<id>): <your answer>' "$PU/.herdr-team/lead.md" && ok "lead rules: what the lead receives" || bad "lead rules without the answer text"
grep -q 'An answer closes only its own question' "$PU/.herdr-team/lead.md" && ok "lead rules: an answer closes only its question" || bad "lead rules without the answer rule"
! grep -lE '\{(S|ROLES|NAMES|VARIANT)\}' "$PU"/.herdr-team/*.md >/dev/null && ok "no unrendered placeholders" || bad "unrendered placeholder left"
grep -q 'T.builder' "$PU/.herdr-team/team.md" && ok "team rules list the names" || bad "team rules names"
grep -qi 'they report only by' "$PU/.herdr-team/team.md" && ok "protocol: read-only roles report by intercom only" || bad "protocol wording"
grep -q 'Never use `noWake` for a message to `T.lead`' "$PU/.herdr-team/team.md" && ok "protocol: no noWake to the lead" || bad "protocol noWake rule"
grep -q 'herdr-queue progress' "$R/team.md" && grep -q 'herdr-queue done' "$R/team.md" && ok "team rules: workers report progress and done" || bad "team rules without progress/done"
echo stale > "$R/team.md"; echo stale > "$R/lead.md"; echo mine > "$R/project.md"
fxrun "$SMALL" up --session T --dir "$PU"
rc0 "second up exits 0"
cnt "second up skips all 4" 4 '^SKIP  '
hasnt "second up creates no tab" "tab create"
grep -q 'T.lead' "$R/team.md" && grep -q 'T.lead' "$R/lead.md" && ok "up refreshes team and lead rules" || bad "team/lead rules not refreshed"
[ "$(cat "$R/project.md")" = mine ] && ok "up keeps the project rules" || bad "project.md overwritten"
# a foreign agent in a recorded pane: FAIL that role only
P3="$(jq -r '.roles.builder.pane' "$PU/.herdr-team/state.json")"; cp "$FD/agent/builder" "$TMP/builder.agent"; rm -f "$FD/agent/builder"
echo "{\"name\":null,\"pane_id\":\"$P3\",\"agent_status\":\"idle\"}" > "$FD/agent/stranger"
fxrun "$SMALL" up --session T --dir "$PU"
rcN "up fails the role whose pane already runs another agent"
has "up says another agent runs there" "builder: another agent"
cnt "up still skips the other three" 3 '^SKIP  '
hasnt "up starts nothing over the stranger" "agent start builder"
rm -f "$FD/agent/stranger"; cp "$TMP/builder.agent" "$FD/agent/builder"
jq '.roles.tests.terminal="term_STALE"' "$PU/.herdr-team/state.json" > "$PU/x" && mv "$PU/x" "$PU/.herdr-team/state.json"
fxrun "$SMALL" up --session T --dir "$PU"
rcN "up refuses to reuse a pane whose terminal id differs"
has "up says the pane is not ours" "tests: its pane is not the one 'up' created"
hasnt "up starts nothing in the foreign pane" "agent start tests"
jq '.roles[].terminal="term_STALE" | .panes[].terminal="term_STALE"' "$PU/.herdr-team/state.json" > "$PU/x" && mv "$PU/x" "$PU/.herdr-team/state.json"
fxrun "$SMALL" up --session T --dir "$PU"
rc0 "up with only stale recorded panes builds a fresh team"
has "up warns that old panes may still be open" "may still be open"
[ "$(jq '.panes | length' "$PU/.herdr-team/state.json")" = 4 ] && ok "stale panes are no longer tracked after the fresh team" || bad "tracked panes: $(jq -c .panes "$PU/.herdr-team/state.json")"
cnt "fresh team: 4 agents started" 4 '^OK    (explorer|builder|tests|reviewer) '
grep -q " tab create " "$FAKE_HERDR_LOG" && ok "fresh team: a new tab was created" || bad "fresh team: no tab create"
# lead pane recording: only a pane with an agent counts as the lead
rm -rf "$TMP/fx" "$TMP/proj-ld"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-ld"; PL="$TMP/proj-ld"
printf '{"pane_id":"w1:p1","tab_id":"w1:t1","terminal_id":"term_L1","workspace_id":"w1","cwd":"%s"}\n' "$PL" > "$FD/pane/w1_p1"
run env FAKE_DIR="$FD" HERDR_SESSION=T HERDR_PANE_ID=w1:p1 "$SMALL" up --session T --dir "$PL"
rc0 "up from a plain shell pane exits 0"
has "up warns that the pane has no agent" "no agent runs in this pane"
[ "$(jq -r '.lead_pane' "$PL/.herdr-team/state.json")" = "" ] && ok "a plain shell is not recorded as the lead" || bad "shell recorded as lead"
echo '{"name":null,"pane_id":"w1:p1","agent_status":"idle"}' > "$FD/agent/lead"
run env FAKE_DIR="$FD" HERDR_SESSION=T HERDR_PANE_ID=w1:p1 "$SMALL" up --session T --dir "$PL"
rc0 "up from the lead pane exits 0"
[ "$(jq -r '.lead_pane' "$PL/.herdr-team/state.json")" = "w1:p1" ] && [ "$(jq -r '.lead_terminal' "$PL/.herdr-team/state.json")" = term_L1 ] && ok "a later up from the lead pane records it" || bad "lead not recorded: $(jq -c '[.lead_pane,.lead_terminal]' "$PL/.herdr-team/state.json")"
printf '{"pane_id":"w1:p1","tab_id":"w1:t1","terminal_id":"term_L2","workspace_id":"w1","cwd":"%s"}\n' "$PL" > "$FD/pane/w1_p1"
run env FAKE_DIR="$FD" HERDR_SESSION=T HERDR_PANE_ID=w1:p1 "$SMALL" up --session T --dir "$PL"
[ "$(jq -r '.lead_terminal' "$PL/.herdr-team/state.json")" = term_L2 ] && ok "up refreshes the recorded lead terminal id" || bad "lead terminal not refreshed"
HERDR_SESSION=T HERDR_PANE_ID=w1:p1 fxrun "$SMALL" lead-alias --dry-run --session T --dir "$PL"
rc0 "lead-alias works after the refresh"
rm -rf "$TMP/fx" "$TMP/proj-up2"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-up2"; PU2="$TMP/proj-up2"
run env FAKE_DIR="$FD" FAKE_FAIL_AGENT=tests "$SMALL" up --session T --dir "$PU2"
rcN "up exits non-zero when one role fails"
cnt "the other roles still start" 3 '^OK    (explorer|builder|reviewer) '
rm -rf "$TMP/fx" "$TMP/proj-up3"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-up3"; PU3="$TMP/proj-up3"
run env FAKE_DIR="$FD" FAKE_FAIL_SPLIT=2 "$SMALL" up --session T --dir "$PU3"
rcN "up with a failing split exits non-zero"
[ "$(jq '.panes | length' "$PU3/.herdr-team/state.json")" = 2 ] && ok "orphan panes are recorded as soon as they exist" || bad "panes recorded: $(jq -c .panes "$PU3/.herdr-team/state.json")"
fxrun "$SMALL" down --session T --dir "$PU3" --yes
rc0 "down cleans up an orphaned tab"
[ -z "$(ls "$FD/pane")" ] && ok "no pane left after down" || bad "panes left: $(ls "$FD/pane")"
rm -rf "$TMP/fx" "$TMP/proj-ns"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-ns"; git -C "$TMP/proj-ns" init -q
fxrun "$SMALL" up --session T --dir "$TMP/proj-ns" --no-scaffold
rc0 "up --no-scaffold exits 0"
[ ! -e "$TMP/proj-ns/.herdr-team/project.md" ] && [ -s "$TMP/proj-ns/.herdr-team/state.json" ] && [ -s "$TMP/proj-ns/.herdr-team/team.md" ] && [ -s "$TMP/proj-ns/.herdr-team/lead.md" ] && ok "--no-scaffold: templates skipped, state and protocol written" || bad "--no-scaffold files"
grep -qxF '.herdr-team/' "$TMP/proj-ns/.git/info/exclude" && ok "--no-scaffold still excludes .herdr-team from git" || bad "no exclude with --no-scaffold"
rm -rf "$TMP/fx" "$TMP/proj-rn"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-rn"
fxrun "$SMALL" up --session T --dir "$TMP/proj-rn" --rename builder=maker
fxrun "$SMALL" up --session T --dir "$TMP/proj-rn"
cnt "second up adopts the renames of the state (all skipped)" 4 '^SKIP  '

echo "# --roles with the stateful fake (full script)"
RF() { rm -rf "$TMP/fx" "$TMP/proj-rf"; FD="$TMP/fx"; PROJ2="$TMP/proj-rf"; mkdir -p "$FD/pane" "$FD/agent" "$PROJ2"; git -C "$PROJ2" init -q; echo 1 > "$FD/seq"; }
nolog() { if grep -qE -- "$2" "$FAKE_HERDR_LOG"; then bad "$1 (the herdr log has: $2)"; else ok "$1"; fi; }
RF
fxrun "$FULL" up --session T --dir "$PROJ2" --roles "$RP"
rc0 "up --roles 4 exits 0"
cnt "up --roles 4: 4 OK lines" 4 '^OK    (explorer|backend|tests|reviewer) '
ST="$PROJ2/.herdr-team/state.json"
[ "$(jq -c '.selected_roles' "$ST")" = '["explorer","backend","tests","reviewer"]' ] && ok "state records selected_roles in table order" || bad "selected_roles: $(jq -c '.selected_roles' "$ST")"
[ "$(jq -r '.tabs[0].label' "$ST")" = crew ] && [ "$(jq '.tabs | length' "$ST")" = 1 ] && ok "state: one tab, labelled crew" || bad "state tabs: $(jq -c .tabs "$ST")"
[ "$(jq '.roles | length' "$ST")" = 4 ] && ok "state: 4 roles" || bad "state roles"
fxrun "$FULL" status --session T --dir "$PROJ2"
rc0 "status of a crew team exits 0"
cnt "status shows crew in the TAB column of every role" 4 '^(explorer|backend|tests|reviewer) +w1:p[0-9]+ +crew '
fxrun "$FULL" up --session T --dir "$PROJ2" --roles "$RP"
rc0 "the same up again exits 0"
cnt "the same up again: 4 SKIP" 4 '^SKIP  '
nolog "the same up again creates no tab" ' tab create '
nolog "the same up again starts no agent" ' agent start '
fxrun "$FULL" up --session T --dir "$PROJ2" --roles explorer,backend
rcN "up with another selection over the state is refused"
has "the refusal says run down first" "run 'down' first"
nolog "the refused up changes nothing (no tab)" ' tab create '
nolog "the refused up changes nothing (no agent)" ' agent start '
nolog "the refused up changes nothing (no split)" ' pane split '
fxrun "$FULL" up --session T --dir "$PROJ2"
rcN "a plain up over a subset state is refused"
has "plain up: run down first" "run 'down' first"
mv "$TMP/agents/security-reviewer.md" "$TMP/agents/sr.bak"
fxrun "$FULL" status --session T --dir "$PROJ2"
rc0 "status of the subset needs no persona of an unselected role"
fxrun "$FULL" relaunch explorer --dry-run --session T --dir "$PROJ2"
rc0 "relaunch --dry-run of the subset needs no persona of an unselected role"
cnt "relaunch plans only the chosen role" 1 'agent start [a-z]+ --kind pi'
mv "$TMP/agents/sr.bak" "$TMP/agents/security-reviewer.md"
fxrun "$FULL" down --session T --dir "$PROJ2" --yes
rc0 "down --yes on the subset state exits 0"
cnt "down closes exactly the 4 recorded panes" 4 '^closed [a-z]+ [(]'
[ ! -e "$ST" ] && ok "down removes the subset state" || bad "state kept"
# an old v2 state (no selected_roles) means the full table
RF
fxrun "$FULL" up --session T --dir "$PROJ2"
rc0 "plain up (full) exits 0"
[ "$(jq -c '.selected_roles | length' "$ST")" = 10 ] && ok "plain up records all ten in selected_roles" || bad "plain up selected_roles: $(jq -c .selected_roles "$ST")"
sj 'del(.selected_roles)'
fxrun "$FULL" up --session T --dir "$PROJ2"
rc0 "plain up over an OLD state (no selected_roles) exits 0"
cnt "old state: everything is skipped" 10 '^SKIP  '
fxrun "$FULL" up --session T --dir "$PROJ2" --roles explorer
rcN "up --roles over an OLD state without selected_roles is refused"
has "old state: run down first" "run 'down' first"
nolog "old state: nothing changed" ' agent start | tab create '
fxrun "$FULL" status --session T --dir "$PROJ2"
rc0 "status over an OLD state exits 0 (full table)"
cnt "old state: status lists the 10 roles" 10 '^(architect|planner|explorer|backend|frontend|tests|senior|reviewer|secrev|debugger) '
# [lc51] state.json records each role's model and relaunch reuses it
RF
fxrun "$FULL" up --session T --dir "$PROJ2" --roles backend,senior --model backend=ollama-cloud/glm-5.3
rc0 "up with a model override exits 0"
ST="$PROJ2/.herdr-team/state.json"
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/glm-5.3" ] && ok "state records the overridden model" || bad "state backend model: $(jq -c .roles "$ST")"
[ "$(jq -r '.roles.senior.model' "$ST")" = "claude-bridge/claude-sonnet-5-6" ] && ok "state records the table model of a role without an override" || bad "state senior model: $(jq -c .roles.senior "$ST")"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run
rc0 "relaunch --dry-run exits 0"
has "relaunch without --model reuses the recorded model" "--provider ollama-cloud --model glm-5.3 --thinking high --name T.backend"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run --model backend=ollama-cloud/glm-5.3-flash
has "relaunch --model wins over the recorded one" "--provider ollama-cloud --model glm-5.3-flash --thinking high --name T.backend"
sj '.roles.backend.model = "bad model;rm"'
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run
rc0 "relaunch with a malformed recorded model exits 0"
has "a malformed recorded model falls back to the table model" "--provider ollama-cloud --model deepseek-v4.1-flash:1214 --thinking high --name T.backend"
sj 'del(.roles.backend.model)'
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run
has "an old state without a model falls back to the table model (positive control)" "--provider ollama-cloud --model deepseek-v4.1-flash:1214 --thinking high --name T.backend"
# [lc51 t2c] a state from before the senior role (no selected_roles, no senior pane) is a 9-role team: nothing may need senior-developer.md
rm -f "$TMP/agents/senior-developer.md"
sj 'del(.selected_roles) | del(.roles.senior)'
fxrun "$FULL" up --session T --dir "$PROJ2" --dry-run
rc0 "old 9-role state: plain up --dry-run exits 0 without the senior persona"
hasnt "old 9-role state: up does not start senior" "agent start senior"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run
rc0 "old 9-role state: relaunch --dry-run exits 0 without the senior persona"
has "old 9-role state: relaunch plans backend" "agent start backend --kind pi"
fxrun "$FULL" status --session T --dir "$PROJ2"
rc0 "old 9-role state: status exits 0 without the senior persona"
hasnt "old 9-role state: status lists no senior row" "T.senior"
fxrun "$FULL" up --session T --dir "$PROJ2" --dry-run --roles backend
rcN "old 9-role state: up --roles is still refused (run down first)"
# positive controls: a state that records senior needs its persona; a selection listing senior (no pane yet) starts it
sj '.roles.senior = {pane:"w1:p4",tab_id:"w1:t2",terminal:"term_4"}'
fxrun "$FULL" relaunch senior --session T --dir "$PROJ2" --dry-run
rcN "recorded senior without its persona file: relaunch dies"
has "...with the missing-persona message" "missing persona files"
echo "# senior" > "$TMP/agents/senior-developer.md"
fxrun "$FULL" relaunch senior --session T --dir "$PROJ2" --dry-run
rc0 "recorded senior with its persona file: relaunch exits 0"
# status shows the model the state recorded (valid only), else the table model
sj 'del(.selected_roles) | .roles.backend.model = "ollama-cloud/glm-5.3"'
fxrun "$FULL" status --session T --dir "$PROJ2"
cnt "status shows the recorded model" 1 '^backend .*ollama-cloud/glm-5.3 '
sj '.roles.backend.model = "bad model;rm"'
fxrun "$FULL" status --session T --dir "$PROJ2"
cnt "status: a malformed recorded model shows the table model" 1 '^backend .*ollama-cloud/deepseek-v4.1-flash:1214 '
sj 'del(.roles.backend.model)'
fxrun "$FULL" status --session T --dir "$PROJ2"
cnt "status: no recorded model shows the table model (positive control)" 1 '^backend .*ollama-cloud/deepseek-v4.1-flash:1214 '
sj '.roles = {} | .panes = [] | .tabs = [] | .selected_roles = ["senior"]'
fxrun "$FULL" up --session T --dir "$PROJ2" --dry-run --roles senior
rc0 "selected_roles listing senior (no pane yet): up --dry-run exits 0"
has "...and senior is started" "agent start senior"
fxrun "$FULL" down --session T --dir "$PROJ2" --yes

# [lc51 t9b] relaunch --model records the model in state.json; a plain relaunch reuses it, status shows it
RF
fxrun "$FULL" up --session T --dir "$PROJ2" --roles backend,tests
rc0 "t9b: up --roles backend,tests exits 0"
ST="$PROJ2/.herdr-team/state.json"
rm -f "$FD/agent/backend"   # the fake never ends a pi: a missing agent = a pi that already quit
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --dry-run --model backend=ollama-cloud/dry
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/deepseek-v4.1-flash:1214" ] && ok "relaunch --dry-run records nothing" || bad "dry-run recorded: $(jq -c .roles.backend "$ST")"
fxrun env FAKE_FAIL_AGENT=backend "$FULL" relaunch backend --session T --dir "$PROJ2" --model backend=ollama-cloud/failed
rcN "t9b: relaunch with a failing start fails"
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/deepseek-v4.1-flash:1214" ] && ok "a failed start does not record the model" || bad "failed start recorded: $(jq -c .roles.backend "$ST")"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --model backend=ollama-cloud/glm-5.3
rc0 "t9b: relaunch backend --model exits 0"
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/glm-5.3" ] && ok "relaunch --model records the model" || bad "not recorded: $(jq -c .roles.backend "$ST")"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2" --model backend='bad model;x'
rcN "relaunch --model with a malformed model is refused"
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/glm-5.3" ] && ok "a refused model is not recorded" || bad "bad model recorded: $(jq -c .roles.backend "$ST")"
rm -f "$FD/agent/backend"
fxrun "$FULL" relaunch backend --session T --dir "$PROJ2"
rc0 "t9b: plain relaunch exits 0"
cnt "a plain relaunch starts with the recorded model" 1 '^OK    backend .* ollama-cloud/glm-5.3$'
[ "$(jq -r '.roles.backend.model' "$ST")" = "ollama-cloud/glm-5.3" ] && ok "positive control: a plain relaunch keeps the recorded model" || bad "plain relaunch changed it: $(jq -c .roles.backend "$ST")"
[ "$(jq -r '.roles.tests.model' "$ST")" = "ollama-cloud/minimax-m3.1-flash" ] && ok "the other role keeps its own model" || bad "tests model: $(jq -c .roles.tests "$ST")"
fxrun "$FULL" status --session T --dir "$PROJ2"
cnt "status prints the relaunched model" 1 '^backend .*ollama-cloud/glm-5.3 '
fxrun "$FULL" down --session T --dir "$PROJ2" --yes

# [lc51 t2c] a role key `lead` in the table is refused (the lead is not a worker row)
sed 's/"architect|architect|/"lead|architect|/' "$FULL" > "$ROOT/.leadtab.tmp.sh"; chmod +x "$ROOT/.leadtab.tmp.sh"
run env -u HERDR_SESSION "$ROOT/.leadtab.tmp.sh" roles --json
rcN "a table with a role named lead is refused"
has "the refusal names lead" "lead"
rm -f "$ROOT/.leadtab.tmp.sh"
run env -u HERDR_SESSION "$FULL" roles --json
rc0 "positive control: the real table is accepted"

# a team created with --rename keeps working with its recorded selection
RF
fxrun "$FULL" up --session T --dir "$PROJ2" --rename backend=maker
rc0 "up --rename (fresh) exits 0"
[ "$(jq -c '.selected_roles | index("backend")' "$ST")" = 3 ] && ok "selected_roles records the ORIGINAL role name" || bad "selected_roles with a rename: $(jq -c .selected_roles "$ST")"
fxrun "$FULL" status --session T --dir "$PROJ2"
rc0 "status of a renamed team exits 0"
has "status shows the renamed role" "T.maker"
fxrun "$FULL" down --session T --dir "$PROJ2" --yes
rc0 "down of a renamed team exits 0"
# invalid selected_roles in the state are refused (the state is untrusted)
for sel in '"x y"' '{"a":1}' '["nonesuch"]' '["explorer","explorer"]' '[]' '[1]' '["../x"]' '[range(17) | "r\(.)"]' 'null'; do
  fx_new; sj ".selected_roles = $sel"
  fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "selected_roles $sel in the state is refused"
done
fx_new; sj '.selected_roles = ["explorer","builder"] | del(.roles.tests, .roles.reviewer)'
fxrun "$SMALL" status --session T --dir "$PROJ2"
rc0 "a valid subset in the state is accepted (only the recorded roles are needed)"
cnt "the subset state lists lead + its 2 roles" 3 '^(lead|explorer|builder) '
fx_new; sj '.selected_roles = ["explorer","builder"]'
fxrun "$SMALL" status --session T --dir "$PROJ2"
rcN "a state role outside the recorded selection is refused"

echo "# git hardening and project-directory checks"
GP='-c core.fsmonitor=false -c core.hooksPath=/dev/null '
gitlog_ok() { # gitlog_ok LABEL FILE: non-empty, and every line starts with the hardening options
  if [ ! -s "$2" ]; then bad "$1 (no git call was logged)"; return; fi
  local n; n="$(grep -vcF -- "$GP" "$2")"
  [ "$n" = 0 ] && ok "$1" || bad "$1 ($n git call(s) without the hardening options: $(grep -vF -- "$GP" "$2" | head -2))"
}
GL="$TMP/git.log"
rm -rf "$TMP/fx" "$TMP/proj-g"; FD="$TMP/fx"; PG="$TMP/proj-g"; mkdir -p "$FD/pane" "$FD/agent" "$PG"; git -C "$PG" init -q; echo 1 > "$FD/seq"
: > "$GL"; run env FAKE_GIT_LOG="$GL" "$SMALL" plan --session T --dir "$PG"
rc0 "plan in a repository exits 0"; gitlog_ok "plan: every git call is hardened" "$GL"
: > "$GL"; run env FAKE_DIR="$FD" FAKE_GIT_LOG="$GL" "$SMALL" up --session T --dir "$PG"
rc0 "up in a repository exits 0"; gitlog_ok "up: every git call is hardened" "$GL"
grep -qF 'rev-parse --git-path info/exclude' "$GL" && ok "up: the exclude lookup goes through the hardened git too" || bad "up: no exclude lookup logged"
: > "$GL"; run env FAKE_DIR="$FD" FAKE_GIT_LOG="$GL" "$SMALL" status --session T --dir "$PG"
rc0 "status in a repository exits 0"; gitlog_ok "status: every git call is hardened" "$GL"
# a git that refuses (dubious ownership): a fixed refusal, never git's own text
for c in status plan up; do
  run env FAKE_DIR="$FD" FAKE_GIT_MODE=dubious "$SMALL" "$c" --session T --dir "$PG"
  rcN "$c: a git error that is not 'not a git repository' refuses"
  has "$c: the refusal text is fixed" "git failed in the project directory"
  hasnt "$c: git's own text never appears" "dubious"
done
# a plain directory that is no repository at all still works
rm -rf "$TMP/proj-nogit"; mkdir -p "$TMP/proj-nogit"
run "$SMALL" plan --session T --dir "$TMP/proj-nogit"; rc0 "a directory that is no git repository still works (plan)"
run env FAKE_GIT_MODE=dubious "$SMALL" plan --session T --dir "$TMP/proj-nogit"; rcN "dubious git refuses even for a non-repository directory"
# a foreign-owned .herdr-team (HERDR_TEAM_TEST_UID is a TEST SEAM that makes the owner check fail)
FOREIGN=$(( $(id -u) + 1 ))
fx_new
run env FAKE_DIR="$FD" HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" status --session T --dir "$PROJ2"; rcN "status refuses a .herdr-team that is not ours"
has "foreign refusal text" "not owned by you"
run env HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" plan --session T --dir "$PROJ2"; rcN "plan refuses a .herdr-team that is not ours"
for c in down lead-alias; do run env FAKE_DIR="$FD" HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" "$c" --dry-run --session T --dir "$PROJ2"; rcN "$c refuses a .herdr-team that is not ours"; done
run env FAKE_DIR="$FD" HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" relaunch --dry-run --session T --dir "$PROJ2"; rcN "relaunch refuses a .herdr-team that is not ours"
run env HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" plan --session T --dir "$TMP/proj-nogit"; rc0 "a foreign uid changes nothing while .herdr-team does not exist"
run env FAKE_DIR="$FD" "$SMALL" status --session T --dir "$PROJ2"; rc0 "the real owner is accepted"
# an entry INSIDE .herdr-team that is not ours is refused too (the seam makes every entry foreign, so this shows the check reaches the entries)
fx_new; : > "$PROJ2/.herdr-team/extra.md"
run env FAKE_DIR="$FD" HERDR_TEAM_TEST_UID="$FOREIGN" "$SMALL" status --session T --dir "$PROJ2"; rcN "entries inside .herdr-team are checked too"
# an unreadable .herdr-team is a refusal, not a silent pass (find's exit status is checked)
if [ "$(id -u)" != 0 ]; then
  fx_new; chmod 000 "$PROJ2/.herdr-team"
  run env FAKE_DIR="$FD" "$SMALL" status --session T --dir "$PROJ2"; rcN "an unreadable .herdr-team refuses"
  chmod 755 "$PROJ2/.herdr-team"
fi
# the git exclude line is written only when the git dir lies inside the project
rm -rf "$TMP/fx" "$TMP/proj-par"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-par/sub"; git -C "$TMP/proj-par" init -q; echo 1 > "$FD/seq"
fxrun "$SMALL" up --session T --dir "$TMP/proj-par/sub"
rc0 "up in a SUBDIRECTORY of a repository exits 0"
has "the skipped exclude is announced" "skip   git exclude: the git dir lies outside the project"
! grep -qF '.herdr-team' "$TMP/proj-par/.git/info/exclude" 2>/dev/null && ok "the parent repository's exclude file is NOT touched" || bad "the parent's .git/info/exclude was changed"
[ -s "$TMP/proj-par/sub/.herdr-team/state.json" ] && ok "the team itself was still built" || bad "no state in the subdirectory"
rm -rf "$TMP/fx" "$TMP/proj-root"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-root"; git -C "$TMP/proj-root" init -q; echo 1 > "$FD/seq"
fxrun "$SMALL" up --session T --dir "$TMP/proj-root"
grep -qxF '.herdr-team/' "$TMP/proj-root/.git/info/exclude" && ok "a project that is the repository root still gets the exclude line" || bad "no exclude line at the repository root"
hasnt "no skip message at the repository root" "skip   git exclude"
bash -n "$ROOT/tests/fakebin/git" && ok "bash -n fakebin/git" || bad "bash -n fakebin/git"

echo "# review fixes: exclude symlink, newline in --roles and in selected_roles"
rm -rf "$TMP/fx" "$TMP/proj-xs" "$TMP/outside"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-xs"; git -C "$TMP/proj-xs" init -q; echo 1 > "$FD/seq"
printf 'original\n' > "$TMP/outside"; rm -f "$TMP/proj-xs/.git/info/exclude"; ln -s "$TMP/outside" "$TMP/proj-xs/.git/info/exclude"
fxrun "$SMALL" up --session T --dir "$TMP/proj-xs"
rc0 "up with a symlinked git exclude file exits 0"
has "a symlinked exclude file is skipped" "skip   git exclude"
[ "$(cat "$TMP/outside")" = original ] && ok "the file the exclude symlink points at is unchanged" || bad "the exclude symlink was followed: $(cat "$TMP/outside")"
[ -s "$TMP/proj-xs/.herdr-team/state.json" ] && ok "the team is still built" || bad "no state after the skipped exclude"
for v in $'backend\narchitect' $'backend\n' $'\nbackend'; do
  run "$FULL" plan --session T --dir "$TMP/proj" --roles "$v"; rcN "--roles with a newline is refused ($(printf '%q' "$v"))"
done
fx_new; sj '.selected_roles = ["explorer\nbuilder"] | del(.roles.tests, .roles.reviewer)' # the rest of the state matches the two names it would split into
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "ONE selected_roles element holding a newline is refused (it must not become two names)"
fx_new; sj '.selected_roles = ["explorer\n"] | del(.roles.builder, .roles.tests, .roles.reviewer)'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rcN "a selected_roles element with a trailing newline is refused"
fx_new; sj '.selected_roles = ["explorer"] | del(.roles.builder, .roles.tests, .roles.reviewer)'
fxrun "$SMALL" status --session T --dir "$PROJ2"; rc0 "a clean one-role selection is still accepted"

echo "# selection check before the persona check"
RF
fxrun "$FULL" up --session T --dir "$PROJ2" --roles "$RP"
rc0 "subset team up (fixture)"
mv "$TMP/agents/security-reviewer.md" "$TMP/agents/sr.bak"
fxrun "$FULL" up --session T --dir "$PROJ2"
rcN "plain up over a subset state with an unselected persona missing is refused"
has "...with the 'run down first' message" "run 'down' first"
hasnt "...not with the persona error" "missing persona files"
nolog "...and nothing was changed" ' tab create | agent start | pane split '
fxrun "$FULL" up --session T --dir "$PROJ2" --roles "$RP"
rc0 "the same subset up still works with the unselected persona missing"
cnt "the same subset up skips its 4 roles" 4 '^SKIP  '
fxrun "$FULL" up --session T --dir "$PROJ2" --roles nonesuch
rcN "an unknown role over a state is still refused"
has "...naming the unknown role" "unknown role"
mv "$TMP/agents/sr.bak" "$TMP/agents/security-reviewer.md"

echo "# started mark [lc59 q2]"
STJ() { jq -r ".roles.$2.started // \"none\"" "$1/.herdr-team/state.json"; } # STJ DIR ROLE
RE13='^[0-9]{13}$'
rm -rf "$TMP/fx" "$TMP/proj-sm"; FD="$TMP/fx"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-sm"; git -C "$TMP/proj-sm" init -q
PSM="$TMP/proj-sm"
fxrun "$SMALL" up --session T --dir "$PSM" --dry-run
[ ! -e "$PSM/.herdr-team/state.json" ] && ok "started: up --dry-run writes no state" || bad "started: dry-run wrote a state"
fxrun "$SMALL" up --session T --dir "$PSM"
rc0 "started: up exits 0"
for r in explorer builder tests reviewer; do
  [[ "$(STJ "$PSM" "$r")" =~ $RE13 ]] && ok "started: up marks $r with 13 digits" || bad "started: $r mark is '$(STJ "$PSM" "$r")'"
done
# relaunch of one role that is not running; old marks are seeded so "later" cannot flake
fx_new; sj '.roles[].started = 1000000000000'
rm -f "$FD/agent/builder"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2" --dry-run
rc0 "started: relaunch --dry-run exits 0"
[ "$(STJ "$PROJ2" builder)" = 1000000000000 ] && ok "started: relaunch --dry-run leaves the mark" || bad "started: dry-run changed it: $(STJ "$PROJ2" builder)"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ2"
rc0 "started: relaunch of a non-running role exits 0"
b="$(STJ "$PROJ2" builder)"
[[ "$b" =~ $RE13 ]] && [ "$b" -gt 1000000000000 ] && ok "started: relaunch writes a later mark" || bad "started: builder mark is '$b'"
[ "$(STJ "$PROJ2" explorer)$(STJ "$PROJ2" tests)$(STJ "$PROJ2" reviewer)" = 100000000000010000000000001000000000000 ] && ok "started: the other roles are untouched" || bad "started: others: $(jq -c '[.roles[].started]' "$PROJ2/.herdr-team/state.json")"
# a busy role is SKIPped: no new mark
fx_new; sj '.roles[].started = 1000000000000'
fxrun "$SMALL" relaunch tests --session T --dir "$PROJ2"
has "started: the busy role is skipped" "SKIP  tests"
[ "$(STJ "$PROJ2" tests)" = 1000000000000 ] && ok "started: a SKIPped role keeps its mark" || bad "started: skipped role mark $(STJ "$PROJ2" tests)"
# a start that fails still has the mark (it is written before the start)
fx_new; sj '.roles[].started = 1000000000000'; rm -f "$FD/agent/builder"
run env FAKE_DIR="$FD" FAKE_FAIL_AGENT=builder "$SMALL" relaunch builder --session T --dir "$PROJ2"
rcN "started: a failing start exits non-zero"
b="$(STJ "$PROJ2" builder)"; [[ "$b" =~ $RE13 ]] && [ "$b" -gt 1000000000000 ] && ok "started: a failed start still has the mark" || bad "started: failed-start mark is '$b'"
rm -rf "$TMP/fx" "$TMP/proj-sm2"; FD="$TMP/fx"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-sm2"; git -C "$TMP/proj-sm2" init -q
run env FAKE_DIR="$FD" FAKE_FAIL_AGENT=tests "$SMALL" up --session T --dir "$TMP/proj-sm2"
[[ "$(STJ "$TMP/proj-sm2" tests)" =~ $RE13 ]] && ok "started: up marks a role whose start fails" || bad "started: up failed-start mark '$(STJ "$TMP/proj-sm2" tests)'"
# a failed /quit: no mark
fx_new; sj '.roles[].started = 1000000000000'
run env FAKE_DIR="$FD" FAKE_FAIL_SEND=1 "$SMALL" relaunch builder --session T --dir "$PROJ2"
rcN "started: a failed /quit exits non-zero"
[ "$(STJ "$PROJ2" builder)" = 1000000000000 ] && ok "started: a failed /quit writes no mark" || bad "started: quit-failure mark $(STJ "$PROJ2" builder)"
# a broken clock / a failing jq: the run still completes and writes no mark
mkdir -p "$TMP/fakedate" "$TMP/fakedate2" "$TMP/fakejq"
printf '#!/bin/sh\necho 3N\n' > "$TMP/fakedate/date"; chmod +x "$TMP/fakedate/date"
printf '#!/bin/sh\necho 42\n' > "$TMP/fakedate2/date"; chmod +x "$TMP/fakedate2/date" # valid JSON, not 13 digits: only the digit check stops it
REAL_JQ="$(command -v jq)"
printf '#!/bin/sh\ncase "$*" in *started*) exit 1 ;; esac\nexec %s "$@"\n' "$REAL_JQ" > "$TMP/fakejq/jq"; chmod +x "$TMP/fakejq/jq"
for bk in fakedate fakedate2 fakejq; do
  rm -rf "$TMP/fx" "$TMP/proj-sm3"; FD="$TMP/fx"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-sm3"; git -C "$TMP/proj-sm3" init -q
  run env FAKE_DIR="$FD" PATH="$TMP/$bk:$PATH" "$SMALL" up --session T --dir "$TMP/proj-sm3"
  rc0 "started ($bk): up still exits 0"
  cnt "started ($bk): every role is handled" 4 '^OK    (explorer|builder|tests|reviewer) '
  [ "$(jq '[.roles[] | has("started")] | any' "$TMP/proj-sm3/.herdr-team/state.json")" = false ] && ok "started ($bk): no mark written" || bad "started ($bk): $(jq -c '[.roles[].started]' "$TMP/proj-sm3/.herdr-team/state.json")"
done

echo "# [lc130] pi gets the ref's provider as its own flag (split at the first slash)"
run "$FULL" plan --session T --dir "$TMP/proj" --create-session T
cnt "provider flag: every agent start (10 roles + lead) names the provider" 11 'agent start .*--provider (claude-bridge|ollama-cloud) --model [^ /]+ '
cnt "provider flag: no joined ref left on a pi command line" 0 'agent start .*--model (claude-bridge|ollama-cloud)/'
run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend --model backend=openrouter/openai/gpt-4.1
has "id with a slash: only the first slash splits" "--provider openrouter --model openai/gpt-4.1 --thinking high"
run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend --model backend=lm/hf.co/x/y-GGUF:Q4_K_M
has "id with slashes and a tag" "--provider lm --model hf.co/x/y-GGUF:Q4_K_M --thinking high"
run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend --model backend=lm/qwen:high
has "id ending in :high" "--provider lm --model qwen:high --thinking high"
HERDR_TEAM_MODEL_BACKEND=sonnet run "$FULL" up --dry-run --session T --dir "$TMP/proj" --roles backend
has "a ref without a slash stays a bare --model" "agent start backend --kind pi --pane <pane:crew:1> --timeout 90000 -- --model sonnet "

echo "# [lc130] a provider pi does not know: said once, not retried, its other roles skipped"
NP="ollama-cloud: pi does not know the provider ollama-cloud (install its package or choose another model)"; NP="${NP#ollama-cloud: }"
starts() { grep -cE " agent start $1 " "$FAKE_HERDR_LOG"; }
np_up() { rm -rf "$TMP/fx" "$TMP/proj-np"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-np"; NPD="$TMP/proj-np"
  run env FAKE_DIR="$FD" "$@" "$SMALL" up --session T --dir "$TMP/proj-np" --model reviewer=lm/m1; }
np_up FAKE_UNKNOWN=ollama-cloud
rcN "unknown provider: up exits non-zero"
[ "$(starts explorer)" = 1 ] && ok "unknown provider: one start, no retry" || bad "explorer starts: $(starts explorer)"
[ "$(starts builder)$(starts tests)" = 00 ] && ok "unknown provider: no start for its other roles" || bad "builder/tests starts: $(starts builder)/$(starts tests)"
for k in explorer builder tests; do has "unknown provider: the line for $k" "FAIL  $k: $NP"; done
hasnt "unknown provider: no second FAIL line" "pi did not start"
has "unknown provider: another provider still starts" "OK    reviewer "
[ "$(jq -c '[.roles.explorer.started, .roles.builder.started]' "$NPD/.herdr-team/state.json")" = '[null,null]' ] && ok "unknown provider: nothing recorded as started" || bad "started recorded: $(jq -c .roles "$NPD/.herdr-team/state.json")"
np_up FAKE_UNKNOWN=ollama-cloud FAKE_WRAP=1
[ "$(starts explorer)$(starts builder)" = 10 ] && ok "a wrapped message is still found" || bad "wrapped: $(starts explorer)/$(starts builder)"
np_up FAKE_FAIL_AGENT=explorer
[ "$(starts explorer)$(starts builder)" = 21 ] && ok "another failure: two tries, the others start" || bad "other failure: $(starts explorer)/$(starts builder)"
# an old message still on the screen is not this start's: retried as before
np_up FAKE_FAIL_AGENT=explorer
EP="$(jq -r .roles.explorer.pane "$NPD/.herdr-team/state.json")"
printf 'Error: Unknown provider "ollama-cloud". Use --list-models\n' > "$FD/screen_${EP//:/_}"
run env FAKE_DIR="$FD" FAKE_FAIL_AGENT=explorer "$SMALL" up --session T --dir "$NPD" --model reviewer=lm/m1
[ "$(starts explorer)" = 2 ] && ok "a stale message on the screen: still two tries" || bad "stale: $(starts explorer)"
hasnt "a stale message is not reported" "$NP"
# relaunch: the second role of that provider is not quit for a start that cannot work
np_up FAKE_NONE=1
rc0 "relaunch setup: up"
BP="$(jq -r .roles.builder.pane "$NPD/.herdr-team/state.json")"
rm -f "$FD/agent/explorer"
run env FAKE_DIR="$FD" FAKE_UNKNOWN=ollama-cloud "$SMALL" relaunch explorer builder --session T --dir "$NPD"
rcN "unknown provider: relaunch fails"
has "unknown provider: relaunch says it for the second role" "FAIL  builder: $NP"
nolog "unknown provider: the second role's running pi is not quit" "pane send-text $BP /quit"

echo "# [lc130] one provider is enough: personas name no model, the lead rules do not demand several"
if grep -lE '^(model|thinking):|runs on (opus|sonnet|glm)' "$ROOT"/personas/*.md >/dev/null; then bad "a persona still names a model or thinking level"; else ok "no persona names a model or thinking level"; fi
grep -qF 'different model families when available' "$ROOT/templates/lead.md" && ok "lead rules: model families when available" || bad "lead.md still demands different model families"

echo "# shell hygiene"
for f in "$FULL" "$SMALL" "$ROOT"/lib/herdr-team-lib.sh "$ROOT"/tests/*.sh; do
  bash -n "$f" && ok "bash -n $(basename "$f")" || bad "bash -n $f"
done
if grep -nE '(^|[^a-z_])eval[ (]' "$FULL" "$SMALL" "$ROOT"/lib/herdr-team-lib.sh >/dev/null; then bad "eval found in scripts"; else ok "no eval in scripts"; fi
# run from the repository root: `source ./lib/...` in the scripts is followed relative to the working directory, so the result must not depend on where the tests are started
if command -v shellcheck >/dev/null; then (cd "$ROOT" && shellcheck -x herdr-team-full.sh herdr-team-small.sh lib/herdr-team-lib.sh) && ok shellcheck || bad shellcheck; fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
