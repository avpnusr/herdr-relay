#!/usr/bin/env bash
# Manual live smoke test. Usage: tests/smoke-live.sh [small|full]
# COST: starts a throwaway herdr session (ht-smoke-<random>) and real, IDLE pi agents (4 for small, 9 for full);
# no model calls are made. It never touches another session. Run the full variant rarely.
# Sequence: up --create-session -> status -> second up (all skipped) -> relaunch tests -> lead-alias -> down -> stop+delete
# ONLY the throwaway session -> leftovers check.
set -uo pipefail
VARIANT="${1:-small}"; case "$VARIANT" in small|full) ;; *) echo "usage: $0 [small|full]" >&2; exit 2;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(dirname "$HERE")"; SCRIPT="$ROOT/herdr-team-$VARIANT.sh"
for v in HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV; do unset "$v"; done
HERDR="${HERDR_BIN:-$(command -v herdr)}"; command -v jq >/dev/null && [ -x "$HERDR" ] && command -v pi >/dev/null || { echo "need herdr, jq and pi" >&2; exit 2; }
S="ht-smoke-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$S" =~ ^ht-smoke-[0-9a-f]{8}$ ]] || { echo "bad session name" >&2; exit 2; }
PROJ="$(mktemp -d /tmp/ht-smoke-dir.XXXXXX)" || exit 2
[[ "$PROJ" == /tmp/ht-smoke-dir.* ]] || exit 2
git -C "$PROJ" init -q || exit 2
MINE=0   # set to 1 only once this run is about to create the session: cleanup never stops/deletes anything else
pass=0; fail=0
ok()  { pass=$((pass+1)); echo "ok   $1"; }
bad() { fail=$((fail+1)); echo "FAIL $1"; }
chk() { local msg="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$msg"; else bad "$msg"; fi; }
hd() { "$HERDR" --session "$S" "$@"; }
case "$VARIANT" in small) N=4; TABS=1; RO_ROLE=tests;; full) N=9; TABS=3; RO_ROLE=tests;; esac

# shortcut: pi names its session directory after the cwd (--<path with / as ->--) and writes it only once there is a conversation; if that layout changes the leftover check below can miss a directory pi did create
x="${PROJ#/}"; x="${x//\//-}"; PISESS="$HOME/.pi/agent/sessions/--$x--"
cleanup() {
  echo "# cleanup ($S)"
  [ "$MINE" = 1 ] && "$SCRIPT" down --session "$S" --dir "$PROJ" --yes >/dev/null 2>&1
  # stop + delete ONLY our own throwaway session, and only if this run created it
  if [ "$MINE" = 1 ] && "$HERDR" session list --json 2>/dev/null | jq -e --arg n "$S" '.sessions[]? | select(.name == $n)' >/dev/null 2>&1; then
    "$HERDR" session stop "$S" >/dev/null 2>&1 || true; sleep 1
    "$HERDR" session delete "$S" >/dev/null 2>&1 || true
  fi
  [ "$MINE" = 1 ] && systemctl --user stop "herdr-team-$S.service" >/dev/null 2>&1
  [[ "$PROJ" == /tmp/ht-smoke-dir.* ]] && rm -rf "$PISESS" "$PROJ"
  return 0
}
trap cleanup EXIT

echo "# smoke $VARIANT: session $S, project $PROJ"
"$SCRIPT" plan --create-session "$S" --dir "$PROJ" >/dev/null && ok "plan" || bad "plan"
t0=$SECONDS
"$HERDR" session list --json | jq -e --arg n "$S" '.sessions[]? | select(.name == $n)' >/dev/null 2>&1 && { echo "session $S already exists?!" >&2; exit 2; }
MINE=1
"$SCRIPT" up --create-session "$S" --dir "$PROJ"; rc=$?
[ "$rc" = 0 ] && ok "up exits 0 ($((SECONDS-t0)) s)" || bad "up exits $rc"
chk "state.json written" test -s "$PROJ/.herdr-team/state.json"
chk "coord files scaffolded" test -f "$PROJ/.herdr-team/team.md" -a -f "$PROJ/.herdr-team/lead.md" -a -f "$PROJ/.herdr-team/board.md" -a -f "$PROJ/.herdr-team/project.md"
chk "team rules have the session name" grep -q "$S.lead" "$PROJ/.herdr-team/team.md"
chk ".herdr-team excluded from git" grep -qxF '.herdr-team/' "$PROJ/.git/info/exclude"
agents="$(hd agent list)"
[ "$(jq '.result.agents | length' <<<"$agents")" = "$((N+1))" ] && ok "agent list: lead + $N workers" || bad "agent count: $(jq '.result.agents | length' <<<"$agents")"
[ "$(jq -r '[.result.agents[] | select(.agent_status == "idle")] | length' <<<"$agents")" = "$((N+1))" ] && ok "all agents idle" || bad "not all idle: $(jq -c '[.result.agents[]|{name,agent_status}]' <<<"$agents")"
chk "terminal titles carry the intercom name $S.$RO_ROLE" jq -e --arg t "$S.$RO_ROLE" '[.result.agents[] | select(.terminal_title | contains($t))] | length == 1' <<<"$agents"
[ "$(hd tab list | jq '.result.tabs | length')" = "$((TABS+1))" ] && ok "tabs: lead tab + $TABS" || bad "tab count"
[ "$(hd tab list | jq '[.result.tabs[].pane_count] | max')" -le 4 ] && ok "no tab has more than 4 panes" || bad "a tab has more than 4 panes"
chk "status prints every role" bash -c "[ \"\$('$SCRIPT' status --session '$S' --dir '$PROJ' | grep -c \"$S\\.\")\" = $((N+1)) ]"
"$SCRIPT" status --session "$S" --dir "$PROJ"

echo "# second up must skip everything"
LEADP="$(hd agent get lead | jq -r '.result.agent.pane_id')"
WORKP="$(hd agent get "$RO_ROLE" | jq -r '.result.agent.pane_id')"
# as if run from the lead's pane: session and project dir come from the environment / the pane's cwd
out="$(HERDR_SESSION="$S" HERDR_PANE_ID="$LEADP" "$SCRIPT" up 2>&1)"; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^SKIP' <<<"$out")" = "$N" ] && ok "second up skips all $N" || { bad "second up (rc=$rc)"; echo "$out" | tail -5; }

echo "# relaunch $RO_ROLE"
"$SCRIPT" relaunch "$RO_ROLE" --session "$S" --dir "$PROJ"; rc=$?
[ "$rc" = 0 ] && ok "relaunch $RO_ROLE" || bad "relaunch rc=$rc"
sleep 2
[ "$(hd agent get "$RO_ROLE" | jq -r '.result.agent.agent_status')" = idle ] && ok "$RO_ROLE idle after relaunch" || bad "$RO_ROLE not idle after relaunch"

echo "# lead-alias"
# called from a WORKER pane (as a user would from another pane): must still target the recorded lead pane
HERDR_SESSION="$S" HERDR_PANE_ID="$WORKP" "$SCRIPT" lead-alias; rc=$?
hd pane read "$WORKP" --source visible --lines 30 | grep -q '/alias' && bad "lead-alias typed into the calling worker pane" || ok "lead-alias did not touch the calling pane"
[ "$rc" = 0 ] && ok "lead-alias sent" || bad "lead-alias rc=$rc"
sleep 1; echo "# lead pane after /alias:"; hd pane read "$LEADP" --source visible --lines 6 | grep -v '^\s*$' | tail -3

echo "# down"
"$SCRIPT" down --session "$S" --dir "$PROJ" --yes; rc=$?
[ "$rc" = 0 ] && ok "down" || bad "down rc=$rc"
sleep 1
[ "$(hd agent list | jq '.result.agents | length')" = 1 ] && ok "only the lead is left" || bad "agents left after down"
[ "$(hd tab list | jq '.result.tabs | length')" = 1 ] && ok "only the lead tab is left" || bad "tabs left after down"
chk "state.json removed" test ! -e "$PROJ/.herdr-team/state.json"

echo "# stop + delete the throwaway session, then leftovers"
# non-vacuous: the things the leftover checks look for must exist before cleanup (pi's session dir may not exist yet: no conversation ran)
[ -d "$HOME/.config/herdr/sessions/$S" ] && ok "precondition: herdr session dir exists" || bad "herdr session dir layout assumption broken"
[ -d "$PROJ" ] && ok "precondition: project dir exists" || bad "project dir missing"
cleanup; trap - EXIT
left=0
"$HERDR" session list --json | jq -e --arg n "$S" '.sessions[]? | select(.name == $n)' >/dev/null 2>&1 && { echo "LEFT session $S"; left=1; }
[ -z "$(systemctl --user list-units --all --no-legend "herdr-team-$S*" 2>/dev/null)" ] || { echo "LEFT unit"; left=1; }
pgrep -f -- "--session $S " >/dev/null && { echo "LEFT process"; left=1; }
[ ! -e "$HOME/.config/herdr/sessions/$S" ] || { echo "LEFT session dir"; left=1; }
[ ! -e "$PISESS" ] || { echo "LEFT pi session dir"; left=1; }
[ ! -e "$PROJ" ] || { echo "LEFT project dir"; left=1; }
[ "$left" = 0 ] && ok "no leftovers" || bad "leftovers"
printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
