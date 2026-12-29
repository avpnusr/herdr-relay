#!/usr/bin/env bash
# [lc94-p3a] Offline tests for the team script: record-aware roles, adopt, and locking.
# Runs only against a fake herdr, a temp HOME and a temp project dir. No real session.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(dirname "$HERE")"
REAL_GIT="$(command -v git)"; export REAL_GIT   # the fake git in tests/fakebin execs it
SMALL="$ROOT/herdr-team-small.sh"; FULL="$ROOT/herdr-team-full.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/agents" "$TMP/home" "$TMP/bin" "$TMP/nosleep"
printf '#!/bin/sh\nexit 0\n' > "$TMP/nosleep/sleep"; chmod +x "$TMP/nosleep/sleep"
for p in architect planner explorer backend-developer frontend-developer test-engineer code-reviewer security-reviewer debugger senior-developer; do echo "# $p" > "$TMP/agents/$p.md"; done
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/pi"; chmod +x "$TMP/bin/pi"
export FAKE_HERDR_LOG="$TMP/herdr.log" HERDR_TEAM_AGENTS_DIR="$TMP/agents" HOME="$TMP/home"
export PATH="$TMP/nosleep:$HERE/fakebin:$TMP/bin:$PATH"
unset ${!HERDR_TEAM_MODEL_@} HERDR_BIN HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_SOCKET_PATH HERDR_ENV HERDR_TEAM_DATA_DIR
export HERDR_SESSION="ht-leaked-env"   # must never reach herdr
FD="$TMP/fx"; PROJ="$TMP/proj"; REC="$HOME/.local/share/herdr-webui/teams/T/record.json"; TEAMS="$HOME/.local/share/herdr-webui/teams/T"
pass=0; fail=0; out=""; rc=0
ok()   { pass=$((pass+1)); printf 'ok   %s\n' "$1"; }
bad()  { fail=$((fail+1)); printf 'FAIL %s\n' "$1"; }
has()  { if grep -qF -- "$2" <<<"$out"; then ok "$1"; else bad "$1 (missing: $2)"; fi; }
hasnt(){ if grep -qF -- "$2" <<<"$out"; then bad "$1 (unexpected: $2)"; else ok "$1"; fi; }
cnt()  { local n; n=$(grep -cE -- "$3" <<<"$out"); [ "$n" = "$2" ] && ok "$1" || bad "$1 (want $2, got $n for $3)"; }
logcnt(){ local n; n=$(grep -cE -- "$3" "$FAKE_HERDR_LOG"); [ "$n" = "$2" ] && ok "$1" || bad "$1 (want $2, got $n for $3)"; }
run()  { : > "$FAKE_HERDR_LOG"; out=$("$@" 2>&1); rc=$?; }
rc0()  { [ "$rc" = 0 ] && ok "$1" || bad "$1 (rc=$rc: $(head -2 <<<"$out"))"; }
rcN()  { [ "$rc" != 0 ] && ok "$1" || bad "$1 (rc=0, wanted failure)"; }
fxrun(){ run env FAKE_DIR="$FD" "$@"; }

mk_fixture() {
  rm -rf "$FD" "$PROJ" "$HOME"
  mkdir -p "$FD/pane" "$FD/agent" "$PROJ/.herdr-team" "$HOME"
  git -C "$PROJ" init -q
  echo 9 > "$FD/seq"; echo "# rules" > "$PROJ/.herdr-team/team.md"
  printf '{"pane_id":"w1:p1","tab_id":"w1:t1","terminal_id":"term_1","workspace_id":"w1","cwd":"%s"}\n' "$PROJ" > "$FD/pane/w1_p1"
  local n nm
  for n in 2 3 4 5; do
    printf '{"pane_id":"w1:p%s","tab_id":"w1:t2","terminal_id":"term_%s","workspace_id":"w1","cwd":"%s"}\n' "$n" "$n" "$PROJ" > "$FD/pane/w1_p$n"
  done
  for nm in lead:1 explorer:2 builder:3 tests:4 reviewer:5; do
    printf '{"agent":"pi","name":"%s","pane_id":"w1:p%s","agent_status":"idle"}\n' "${nm%%:*}" "${nm##*:}" > "$FD/agent/${nm%%:*}"
  done
  jq -n --arg d "$PROJ" '{version:2,variant:"small",session:"T",prefix:"T",dir:$d,workspace:"w1",lead_pane:"w1:p1",lead_terminal:"term_1",created_session:false,unit:"",rename:{},
    tabs:[{label:"crew",tab_id:"w1:t2"}],
    panes:[{pane:"w1:p2",terminal:"term_2",tab_id:"w1:t2"},{pane:"w1:p3",terminal:"term_3",tab_id:"w1:t2"},{pane:"w1:p4",terminal:"term_4",tab_id:"w1:t2"},{pane:"w1:p5",terminal:"term_5",tab_id:"w1:t2"}],
    roles:{explorer:{pane:"w1:p2",tab_id:"w1:t2",terminal:"term_2"},builder:{pane:"w1:p3",tab_id:"w1:t2",terminal:"term_3"},tests:{pane:"w1:p4",tab_id:"w1:t2",terminal:"term_4"},reviewer:{pane:"w1:p5",tab_id:"w1:t2",terminal:"term_5"}}}' > "$PROJ/.herdr-team/state.json"
}

wrap_run(){ run env FAKE_DIR="$FD" FAKE_CWD="$PROJ" FAKE_REAL="$HERE/fakebin/herdr" PATH="$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$@"; }
fxrun_cwd(){ run env FAKE_DIR="$FD" FAKE_CWD="$PROJ" "$@"; }
mkdir -p "$TMP/wrap"
cat > "$TMP/wrap/herdr" <<'EOF'
#!/usr/bin/env bash
args=("$@")
if [ "${args[0]:-}" = "--session" ]; then args=("${args[@]:2}"); fi
# like real herdr: an error is {"error":{"code":...}} on STDERR, exit 1
boom() { printf '{"error":{"code":"%s","message":"fake"},"id":"cli"}\n' "$1" >&2; exit 1; }
case "${args[*]}" in
  "agent list") [ -z "${WRAP_FAIL_LIST:-}" ] || boom internal ;;
  "tab create "*) [ -z "${WRAP_FAIL_TAB:-}" ] || boom internal ;;
  "pane get "*|"agent get "*)
    [ "${args[1]}" != get ] || [ "${args[0]}" != pane ] || [ "${args[2]}" != "${WRAP_FAIL_PANE_GET:-}" ] || boom internal
    [ "${args[0]}" != agent ] || [ -z "${WRAP_FAIL_AGENT_GET:-}" ] || boom internal
    o="$("$FAKE_REAL" "$@")"; rc=$?
    if [ "$rc" = 0 ]; then printf '%s\n' "$o"; else printf '%s\n' "$o" >&2; fi
    exit "$rc" ;;
  "pane read "*)
    case " ${args[*]} " in
      *" --lines 8 "*) echo 'user@host:~$ '; exit 0 ;;
    esac
    [ ! -f "$FAKE_DIR/quit_${args[2]//:/_}" ] || { echo 'user@host:~$ '; exit 0; }
    if [ -f "$FAKE_DIR/killed_${args[2]//:/_}" ]; then
      case "${WRAP_EDITOR:-none}" in
        half|redir|baretyped|typeddollar|wrapped) echo 'user@host:~$ '; exit 0 ;;
      esac
      if [ -n "${WRAP_FAIL_START_ONCE:-}" ] && [ -f "$WRAP_FAIL_START_ONCE.dirty" ]; then echo 'user@host:~$ '; exit 0; fi
    fi
    if [ -n "${WRAP_FAIL_START_ONCE:-}" ] && [ -f "$WRAP_FAIL_START_ONCE.dirty" ]; then printf 'user@host:~$ rm -rf build \n'; exit 0; fi
    [ "${args[2]}" != "${WRAP_DRAFT_PANE:-}" ] || { printf '──────\ndraft text\n──────\n'; exit 0; }
    case "${WRAP_EDITOR:-none}" in
      draft) printf '──────\ndraft text\n──────\n'; exit 0 ;;
      empty) printf '──────\n\n──────\n'; exit 0 ;;
      none) echo 'user@host:~$ '; exit 0 ;;
      blank) exit 0 ;;
      half) printf 'user@host:~$ rm -rf build \n'; exit 0 ;;
      wrapped) printf 'user@host:~$ echo abcdefghijk\nlmno\n'; exit 0 ;;
      redir) printf 'user@host:~$ echo foo >\n'; exit 0 ;;
      baretyped) printf 'echo foo >\n'; exit 0 ;;
      typeddollar) printf 'user@host:~$ echo $\n'; exit 0 ;;
      promptspace) printf 'user@host:~$   \n'; exit 0 ;;
      zsh) printf 'host%% \n'; exit 0 ;;
      robby) printf '➜  dir git:(main) \n'; exit 0 ;;
      lambda) printf 'λ \n'; exit 0 ;;
      powerline) printf 'dir  main \n'; exit 0 ;;
      starship) printf '~/proj ❯ \n'; exit 0 ;;
      fish) printf 'user@host ~/proj> \n'; exit 0 ;;
      cursorstart)
        if [ -f "$FAKE_DIR/killed_${args[2]//:/_}" ]; then echo 'user@host:~$ '; exit 0; fi
        printf 'user@host:~$ rm -rf build \n'; exit 0 ;;
      lateclear)
        if [ -f "$FAKE_DIR/late_${args[2]//:/_}" ]; then
          f="$FAKE_DIR/laterem_${args[2]//:/_}"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$f"
          if [ "$n" -le 3 ]; then printf 'user@host:~$ rm -rf build \n'; else echo 'user@host:~$ '; fi; exit 0
        fi
        printf 'user@host:~$ rm -rf build \n'; exit 0 ;;
      growchange)
        if [ -f "$FAKE_DIR/changed_${args[2]//:/_}" ]; then printf 'user@host:~$ 12:01 \n'; else printf 'user@host:~$ \n'; fi; exit 0 ;;
      sameoutput)
        if [ -f "$FAKE_DIR/changed_${args[2]//:/_}" ]; then printf 'cmd output\nuser@host:~$ \n'; else printf 'user@host:~$ \n'; fi; exit 0 ;;
      contbackslash) printf 'user@host:~$ echo hi \\\n> \n'; exit 0 ;;
      contquote) printf 'user@host:~$ echo "unterminated\nquote> \n'; exit 0 ;;
      contdquote) printf 'user@host:~$ echo "unterminated\ndquote> \n'; exit 0 ;;
      contcmdsubst) printf 'user@host:~$ echo $(\ncmdsubst> \n'; exit 0 ;;
      contcustomps) printf 'user@host:~$ echo hi \\\n... \n'; exit 0 ;;
      afteroutput) printf 'cmd output\nPROBE-UNSENT\nuser@host:~$ \n'; exit 0 ;;
      slowfresh)
        f="$FAKE_DIR/readcnt_${args[2]//:/_}"
        n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$f"
        if [ "$n" = 1 ]; then printf 'painting...\n'; elif [ "$n" = 2 ]; then printf 'painting....\n'; else echo 'user@host:~$ '; fi; exit 0 ;;
      longtyped) printf '────────\n─ aaaaaaaaaaaaaaaaaaaa\n────────\n'; exit 0 ;; # typed line: 22 characters, as many BYTES as the border
      shortrule) printf '────────\nmy draft\n────\n────────\n'; exit 0 ;;
      scrolled) printf '─── ↑ 3 more ───\n\n────────────────\n'; exit 0 ;;
      spinner) printf '─ ⠋ thinking ───\n\n────────────────\n'; exit 0 ;;
      overlay) printf '  ╭──────────────╮\n  │ Esc to cancel │\n  ╰──────────────╯\n\n──────\n\n──────\n'; exit 0 ;;
      menu) printf '──────\n\n──────\n  ↑↓/jk select · enter inspect · esc back\n'; exit 0 ;;
      shortlabel) printf '────────────────────────────────────────\n── a ──\n\n────────────────────────────────────────\n'; exit 0 ;;
      labelledtop) printf '──────────────────── a ──────────────────\n\n────────────────────────────────────────\n'; exit 0 ;;
    esac ;;
  "agent start "*)
    if [ -n "${WRAP_FAIL_START_ONCE:-}" ]; then
      n=$(cat "$WRAP_FAIL_START_ONCE.n" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$WRAP_FAIL_START_ONCE.n"
      if [ -n "${WRAP_REUSE_TERM_AFTER_FAIL:-}${WRAP_REUSE_TAB_AFTER_FAIL:-}" ]; then
        pa=""; prev=""; for a in "${args[@]}"; do [ "$prev" = --pane ] && pa="$a"; prev="$a"; done
        if [ -n "$pa" ] && [ -f "$FAKE_DIR/pane/${pa//:/_}" ]; then
          if [ -n "${WRAP_REUSE_TERM_AFTER_FAIL:-}" ]; then jq '.terminal_id="term_REUSED"' "$FAKE_DIR/pane/${pa//:/_}" > "$FAKE_DIR/x" && mv "$FAKE_DIR/x" "$FAKE_DIR/pane/${pa//:/_}"; fi
          if [ -n "${WRAP_REUSE_TAB_AFTER_FAIL:-}" ]; then jq '.tab_id="w1:t9"' "$FAKE_DIR/pane/${pa//:/_}" > "$FAKE_DIR/x" && mv "$FAKE_DIR/x" "$FAKE_DIR/pane/${pa//:/_}"; fi
        fi
      else
        : > "$WRAP_FAIL_START_ONCE.dirty"
      fi
      exit 1
    fi ;;
  "pane send-keys "*)
    "$FAKE_REAL" "$@"; rc=$?
    if [ "$rc" = 0 ]; then
      case " ${args[*]} " in
        *" ctrl+u "*)
          case "${WRAP_EDITOR:-none}" in
            half|redir|baretyped|typeddollar|cursorstart|wrapped)
              if [ "${WRAP_EDITOR:-none}" != cursorstart ] || [ -f "$FAKE_DIR/ateol_${args[2]//:/_}" ]; then : > "$FAKE_DIR/killed_${args[2]//:/_}"; fi ;;
            lateclear) : > "$FAKE_DIR/late_${args[2]//:/_}" ;;
            growchange|sameoutput) : > "$FAKE_DIR/changed_${args[2]//:/_}" ;;
            *)
              if [ -n "${WRAP_FAIL_START_ONCE:-}" ] && [ -f "$WRAP_FAIL_START_ONCE.dirty" ]; then : > "$FAKE_DIR/killed_${args[2]//:/_}"; fi ;;
          esac ;;
        *" ctrl+e "*) : > "$FAKE_DIR/ateol_${args[2]//:/_}" ;;
        *" ctrl+y "*) rm -f "$FAKE_DIR/killed_${args[2]//:/_}" "$FAKE_DIR/late_${args[2]//:/_}" "$FAKE_DIR/laterem_${args[2]//:/_}" ;;
        *" ctrl+c "*) : > "$FAKE_DIR/ctrlc_${args[2]//:/_}" ;;
      esac
    fi
    exit "$rc" ;;
  "pane send-text "*)
    "$FAKE_REAL" "$@"; rc=$?
    if [ "$rc" = 0 ] && [ "${args[3]:-}" = "/quit" ] && [ "${WRAP_QUIT:-exit}" = exit ]; then
      : > "$FAKE_DIR/quit_${args[2]//:/_}"
      if [ -n "${WRAP_QUIT_REUSE:-}" ] && [ -f "$FAKE_DIR/pane/${args[2]//:/_}" ]; then
        if [ "$WRAP_QUIT_REUSE" = term ]; then jq '.terminal_id="term_REUSED"' "$FAKE_DIR/pane/${args[2]//:/_}" > "$FAKE_DIR/x" && mv "$FAKE_DIR/x" "$FAKE_DIR/pane/${args[2]//:/_}"; else jq '.tab_id="w1:t9"' "$FAKE_DIR/pane/${args[2]//:/_}" > "$FAKE_DIR/x" && mv "$FAKE_DIR/x" "$FAKE_DIR/pane/${args[2]//:/_}"; fi
      fi
      for f in "$FAKE_DIR"/agent/*; do
        [ -f "$f" ] && [ "$(jq -r .pane_id "$f")" = "${args[2]}" ] && rm -f "$f"
      done
    fi
    exit "$rc" ;;
esac
exec "$FAKE_REAL" "$@"
EOF
chmod +x "$TMP/wrap/herdr"
mk_prompt(){ mkdir -p "$TEAMS/prompts"; chmod 700 "$TEAMS" "$TEAMS/prompts" 2>/dev/null || true; echo "Role $1" > "$TEAMS/prompts/$1.md"; chmod 600 "$TEAMS/prompts/$1.md"; }
mk_session_file(){ mkdir -p "$(dirname "$1")"; printf '{"type":"session","id":"s","cwd":"%s"}\n' "$2" > "$1"; chmod 600 "$1"; }

put_record() { # put_record JQ-EXPR (applied to a base record with all v1 fields)
  mkdir -p "$TEAMS/prompts"; chmod 700 "$HOME/.local/share" "$HOME/.local/share/herdr-webui" "$HOME/.local/share/herdr-webui/teams" "$TEAMS" 2>/dev/null || true
  jq -n --arg d "$PROJ" '{v:1,session:"T",dir:$d,prefix:"T",rev:1,order:[],sort:"manual",
    lead:{name:"Lead",avatar:"kit",pane:"w1:p1",rules:true},members:[],former:[],history:[]}' | jq "$1" > "$REC"
  chmod 600 "$REC"
}

echo "# A: unknown role without record, managed role from record"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"low",prompt:{from:"persona",persona:"explorer"},promptRev:1,state:"active",joinedAt:1}]'
jq '.roles.ghost={pane:"w1:p6",tab_id:"w1:t2",terminal:"term_6"} | .panes += [{pane:"w1:p6",terminal:"term_6",tab_id:"w1:t2"}]' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
printf '{"pane_id":"w1:p6","tab_id":"w1:t2","terminal_id":"term_6","workspace_id":"w1","cwd":"%s"}\n' "$PROJ" > "$FD/pane/w1_p6"
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "unknown role with a record file but no entry: status works"
has "unknown role is warned and skipped" "ghost"
fxrun "$SMALL" up --session T --dir "$PROJ"
rc0 "unknown role: up does not die"
[ "$(jq -r '.roles.ghost.terminal' "$PROJ/.herdr-team/state.json")" = "term_6" ] && ok "unknown role key survives a state save" || bad "ghost lost from state"

mk_fixture
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer",thinking:"medium",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["designer"]'
mkdir -p "$TEAMS/prompts"; echo "Design things." > "$TEAMS/prompts/designer.md"; chmod 600 "$TEAMS/prompts/designer.md"
jq '.roles.designer={pane:"w1:p6",tab_id:"w1:t2",terminal:"term_6"} | .panes += [{pane:"w1:p6",terminal:"term_6",tab_id:"w1:t2"}]' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
printf '{"pane_id":"w1:p6","tab_id":"w1:t2","terminal_id":"term_6","workspace_id":"w1","cwd":"%s"}\n' "$PROJ" > "$FD/pane/w1_p6"
printf '{"name":"designer","pane_id":"w1:p6","agent_status":"idle"}\n' > "$FD/agent/designer"
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "managed role from record: status exits 0"
has "managed role is listed" "designer"
has "managed role shows the record model" "rec/designer"
fxrun "$SMALL" relaunch designer --session T --dir "$PROJ" --dry-run
rc0 "managed role: relaunch --dry-run exits 0"
has "managed role starts with record model/thinking" "--provider rec --model designer --thinking medium --name T.designer"
has "managed role gets read-only tools from access" "--tools read,grep,find,ls,intercom,hand_in"
has "managed role uses prompts/<key>.md rebuilt from the key" "--append-system-prompt $TEAMS/prompts/designer.md"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rc0 "down closes managed members too"
has "managed pane closed" "closed designer (w1:p6)"
[ ! -f "$FD/pane/w1_p6" ] && ok "managed pane is gone after down" || bad "managed pane still exists"

echo "# B2: record wins for a table key (access read, persona/model/thinking/tools)"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"read",model:"rec/table-model",thinking:"low",prompt:{from:"persona",persona:"explorer"},promptRev:1,state:"active",joinedAt:1}] | .order=["builder"]'
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ" --dry-run
rc0 "table key with record: relaunch --dry-run exits 0"
has "record wins model/thinking" "--provider rec --model table-model --thinking low --name T.builder"
has "record persona wins over the table" "--append-system-prompt $TMP/agents/explorer.md"
has "record access read wins: no write tools" "--tools read,grep,find,ls,intercom,hand_in"
hasnt "no table model for the recorded key" "--model deepseek-v4.1-flash:1214"

echo "# record trust: symlink, loose mode, foreign owner, bad schema, oversize"
mk_fixture
put_record '.members=[]'
rm -f "$REC"; echo '{"v":1}' > "$TMP/rec-target"; ln -s "$TMP/rec-target" "$REC"
fxrun "$SMALL" status --session T --dir "$PROJ"; rcN "symlinked record refused"
hasnt "record symlink target not printed" "{"
mk_fixture; put_record '.members=[]'; chmod 664 "$REC"
fxrun "$SMALL" status --session T --dir "$PROJ"; rcN "group/world-writable record refused"
mk_fixture; put_record '.members=[]'
run env FAKE_DIR="$FD" HERDR_TEAM_TEST_UID="$(( $(id -u) + 1 ))" "$SMALL" status --session T --dir "$PROJ"; rcN "record not owned by us refused"
mk_fixture; put_record '.members=[{key:"Bad Key"}]'
fxrun "$SMALL" status --session T --dir "$PROJ"; rcN "bad record schema refused"
mk_fixture; put_record '.members=[]'; head -c 270000 /dev/zero | tr '\0' ' ' > "$REC"; chmod 600 "$REC"
fxrun "$SMALL" status --session T --dir "$PROJ"; rcN "oversize record refused"

echo "# B: adopt"
# all recorded terminals gone, agents match by herdr name: all adopted (status and lead)
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "adopt on status exits 0"
cnt "adopt prints one line per role and lead" 5 '^(ADOPT|SKIP) +(lead|explorer|builder|tests|reviewer) '
has "role adopted" "ADOPT explorer w1:p2 term_NEW_2"
has "lead adopted" "ADOPT lead w1:p1 term_LNEW"
[ "$(jq -r '.roles.explorer.terminal' "$PROJ/.herdr-team/state.json")" = "term_NEW_2" ] && ok "state role terminal updated" || bad "role terminal not adopted"
[ "$(jq -r '.panes[] | select(.pane=="w1:p4") | .terminal' "$PROJ/.herdr-team/state.json")" = "term_NEW_4" ] && ok "state pane terminal updated" || bad "pane terminal not adopted"
[ "$(jq -r '.lead_terminal' "$PROJ/.herdr-team/state.json")" = "term_LNEW" ] && ok "state lead terminal updated" || bad "lead terminal not adopted"
[ "$(jq -r '.roles.explorer.pane' "$PROJ/.herdr-team/state.json")" = "w1:p2" ] && ok "adopt changes only terminal ids" || bad "adopt changed a pane id"

# one recorded terminal still present: no adopt, stale pane as today
mk_fixture
for n in 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
before="$(cat "$PROJ/.herdr-team/state.json")"
fxrun "$SMALL" status --session T --dir "$PROJ"
hasnt "one terminal still present: no ADOPT lines" "ADOPT "
has "one terminal still present: stale pane shown as today" "stale pane"
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "one still present: state unchanged" || bad "state changed without full restart"

# foreign cwd refused; others still adopted
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
jq '.cwd="/elsewhere"' "$FD/pane/w1_p3" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p3"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "adopt: foreign cwd refused for that role only"
has "foreign cwd line" "SKIP  builder"
hasnt "foreign cwd not adopted" "ADOPT builder"
has "other role still adopted" "ADOPT explorer w1:p2 term_NEW_2"
[ "$(jq -r '.roles.builder.terminal' "$PROJ/.herdr-team/state.json")" = "term_3" ] && ok "foreign cwd terminal unchanged" || bad "foreign cwd adopted"

# wrong agent name refused
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
printf '{"name":"stranger","pane_id":"w1:p4","agent_status":"idle"}\n' > "$FD/agent/tests"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "adopt: wrong agent name skipped"
has "wrong name line" "SKIP  tests"
hasnt "wrong agent name not adopted" "ADOPT tests"
[ "$(jq -r '.roles.tests.terminal' "$PROJ/.herdr-team/state.json")" = "term_4" ] && ok "wrong name terminal unchanged" || bad "wrong agent adopted"

# B5: agent-less pane adopted only with one other member matched by herdr name + recorded session file
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
put_record '.members=[
  {key:"explorer",name:"Explorer",avatar:"kit",role:"Explorer",access:"read",model:"rec/explorer",thinking:"low",prompt:{from:"persona",persona:"explorer"},promptRev:1,state:"active",joinedAt:1,sessionFile:"/sessions/explorer.jsonl"},
  {key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1},
  {key:"tests",name:"Tests",avatar:"kit",role:"Tests",access:"write",model:"rec/tests",thinking:"medium",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1},
  {key:"reviewer",name:"Reviewer",avatar:"kit",role:"Reviewer",access:"read",model:"rec/reviewer",thinking:"high",prompt:{from:"persona",persona:"code-reviewer"},promptRev:1,state:"active",joinedAt:1}
] | .order=["explorer","builder","tests","reviewer"]'
rm -f "$FD/agent/builder"
printf '{"name":"explorer","pane_id":"w1:p2","agent_status":"idle","agent_session":{"kind":"path","source":"flag","value":"/sessions/explorer.jsonl"}}\n' > "$FD/agent/explorer"
for x in tests reviewer; do printf '{"name":"%s","pane_id":"w1:p%s","agent_status":"idle"}\n' "$x" "$( [ "$x" = tests ] && echo 4 || echo 5 )" > "$FD/agent/$x"; done
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "B5: agent-less pane with one session-confirmed member"
has "agent-less builder adopted" "ADOPT builder w1:p3 term_NEW_3"
has "agent-less line says why" "ADOPT builder"
# now no session confirmation: agent-less builder refused
printf '{"name":"explorer","pane_id":"w1:p2","agent_status":"idle"}\n' > "$FD/agent/explorer"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
put_record '.members=[{key:"explorer",name:"Explorer",avatar:"kit",role:"Explorer",access:"read",model:"rec/explorer",thinking:"low",prompt:{from:"persona",persona:"explorer"},promptRev:1,state:"active",joinedAt:1,sessionFile:"/sessions/explorer.jsonl"},{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["explorer","builder"]'
printf '{"name":"explorer","pane_id":"w1:p2","agent_status":"idle"}\n' > "$FD/agent/explorer"
rm -f "$FD/agent/builder"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "B5: agent-less pane without a session-confirmed member skipped"
has "agent-less refused" "SKIP  builder"
[ "$(jq -r '.roles.builder.terminal' "$PROJ/.herdr-team/state.json")" = "term_3" ] && ok "agent-less refused terminal unchanged" || bad "agent-less adopted without confirmation"

# recreated session with a plain shell at an old id: refused, down leaves that pane open
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
rm -f "$FD"/agent/explorer "$FD"/agent/builder "$FD"/agent/tests "$FD"/agent/reviewer
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rcN "plain shell at old id: down refuses stale panes"
has "down skips the plain shell pane" "SKIP  explorer: no agent and no other member confirmed"
[ -f "$FD/pane/w1_p2" ] && ok "down leaves the plain shell pane open" || bad "plain shell pane was closed"
[ -f "$PROJ/.herdr-team/state.json" ] && ok "state kept after refused down" || bad "state removed by refused down"

echo "# G + B9: lock"
mk_fixture
ln -s "$TMP/lock-target" "$PROJ/.herdr-team/.lock"; echo original > "$TMP/lock-target"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rcN "symlinked lock refused"
[ "$(cat "$TMP/lock-target")" = "original" ] && ok "symlinked lock target untouched" || bad "wrote through symlinked lock"
fxrun "$SMALL" status --session T --dir "$PROJ"; rc0 "status works with no lock needed"

mk_fixture
exec 8>>"$PROJ/.herdr-team/.lock"; flock -n 8
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
[ "$rc" = 75 ] && ok "busy lock: writing verb exits 75" || bad "busy lock exit $rc (want 75)"
[ -f "$FD/pane/w1_p2" ] && ok "busy lock: down closes nothing" || bad "busy lock still closed panes"
exec 8>&-
mkdir -p "$TMP/fdcheck"
cat > "$TMP/fdcheck/herdr" <<'EOF'
#!/bin/sh
[ -e /proc/self/fd/9 ] && echo OPEN >> "$FD9_LOG" || echo CLOSED >> "$FD9_LOG"
exec "$REAL_FAKE_HERDR" "$@"
EOF
chmod +x "$TMP/fdcheck/herdr"
# the lock fd must not be inherited by a child (herdr call while the lock is held)
REAL_FAKE_HERDR="$HERE/fakebin/herdr" FD9_LOG="$TMP/fd9.log" PATH="$TMP/fdcheck:$HERE/fakebin:$TMP/bin:$PATH" \
  FAKE_DIR="$FD" HERDR_BIN="$TMP/fdcheck/herdr" "$SMALL" adopt --dry-run --session T --dir "$PROJ" >/dev/null 2>&1
# dry-run takes no lock, so check a writing adopt (needs a restart fixture)
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
: > "$TMP/fd9.log"
run env FAKE_DIR="$FD" REAL_FAKE_HERDR="$HERE/fakebin/herdr" FD9_LOG="$TMP/fd9.log" PATH="$TMP/fdcheck:$HERE/fakebin:$TMP/bin:$PATH" HERDR_BIN="$TMP/fdcheck/herdr" "$SMALL" adopt --session T --dir "$PROJ"
rc0 "adopt with lock exits 0"
! grep -qx OPEN "$TMP/fd9.log" && ok "lock fd is closed for every herdr child" || bad "fd 9 leaked to a herdr child"
[ -s "$TMP/fd9.log" ] && ok "fd check wrapper was used" || bad "fd check wrapper not used"
rm -f "$PROJ/.herdr-team/.lock"

echo "# create-session: the saved stdout (fd 3) is not inherited by the new herdr server"
mk_fixture; rm -rf "$PROJ/.herdr-team" "$FD/pane" "$FD/agent"; mkdir -p "$FD/pane" "$FD/agent"
mkdir -p "$TMP/fd3check"
cat > "$TMP/fd3check/herdr" <<'EOF'
#!/bin/sh
case " $* " in
  *" server "*)
    if [ -e /proc/self/fd/3 ]; then echo "server OPEN" >> "$FD3_LOG"; else echo "server CLOSED" >> "$FD3_LOG"; fi
    exit 0 ;;
  *" workspace create "*)
    printf '{"pane_id":"w1:p1","tab_id":"w1:t1","terminal_id":"term_1","workspace_id":"w1","cwd":"%s"}\n' "$FAKE_CWD" > "$FAKE_DIR/pane/w1_p1"
    echo '{"id":"cli:workspace:create","result":{"workspace":{"workspace_id":"w1"},"root_pane":{"pane_id":"w1:p1","terminal_id":"term_1"},"type":"workspace_created"}}'
    exit 0 ;;
esac
exec "$REAL_FAKE_HERDR" "$@"
EOF
chmod +x "$TMP/fd3check/herdr"
cat > "$TMP/fd3check/systemd-run" <<'EOF'
#!/bin/sh
# force the setsid fallback after recording whether fd 3 reached systemd-run
if [ -e /proc/self/fd/3 ]; then echo "systemd-run OPEN" >> "$FD3_LOG"; else echo "systemd-run CLOSED" >> "$FD3_LOG"; fi
exit 1
EOF
chmod +x "$TMP/fd3check/systemd-run"
: > "$TMP/fd3.log"
run env FAKE_DIR="$FD" FAKE_CWD="$PROJ" REAL_FAKE_HERDR="$HERE/fakebin/herdr" FD3_LOG="$TMP/fd3.log" \
  PATH="$TMP/fd3check:$HERE/fakebin:$TMP/bin:$PATH" HERDR_BIN="$TMP/fd3check/herdr" \
  "$SMALL" up --create-session T --dir "$PROJ"
rc0 "create-session up exits 0 (with the setsid fallback)"
i=0; while [ "$i" -lt 50 ] && ! grep -q '^server ' "$TMP/fd3.log" 2>/dev/null; do i=$((i+1)); /bin/sleep 0.1; done
grep -qx 'systemd-run CLOSED' "$TMP/fd3.log" && ok "systemd-run call closes fd 3" || bad "fd 3 reached systemd-run: $(tr '\n' ' ' < "$TMP/fd3.log")"
grep -qx 'server CLOSED' "$TMP/fd3.log" && ok "setsid server does not inherit fd 3" || bad "fd 3 reached the setsid herdr server: $(tr '\n' ' ' < "$TMP/fd3.log")"

echo "# [lc130] the lead of a created session counts: its provider's roles are not started"
rm -rf "$TMP/fx" "$TMP/proj-npl"; mkdir -p "$FD/pane" "$FD/agent" "$TMP/proj-npl"
run env FAKE_DIR="$FD" FAKE_CWD="$TMP/proj-npl" REAL_FAKE_HERDR="$HERE/fakebin/herdr" FD3_LOG="$TMP/fd3.log" FAKE_UNKNOWN=lm \
  PATH="$TMP/fd3check:$HERE/fakebin:$TMP/bin:$PATH" HERDR_BIN="$TMP/fd3check/herdr" \
  "$SMALL" up --create-session T --dir "$TMP/proj-npl" --model lead=lm/a --model explorer=lm/b
rcN "unknown lead provider: up exits non-zero"
has "unknown lead provider: said for the lead" "FAIL  lead: pi does not know the provider lm (install its package or choose another model)"
has "unknown lead provider: said for its other role" "FAIL  explorer: pi does not know the provider lm "
grep -q ' agent start explorer ' "$FAKE_HERDR_LOG" && bad "the role of the lead's unknown provider was started" || ok "the role of the lead's unknown provider is not started"
has "another provider still starts" "OK    builder "

echo "# B27: a foreign record member is treated as not in the record"
mk_fixture
put_record '.members=[{key:"gate",name:"Gate",avatar:"kit",role:"Gate",access:"read",model:"rec/gate",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,foreign:true}] | .order=["gate"]'
jq '.roles.gate={pane:"w1:p6",tab_id:"w1:t2",terminal:"term_6"} | .panes += [{pane:"w1:p6",terminal:"term_6",tab_id:"w1:t2"}]' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
printf '{"pane_id":"w1:p6","tab_id":"w1:t2","terminal_id":"term_6","workspace_id":"w1","cwd":"%s"}\n' "$PROJ" > "$FD/pane/w1_p6"
printf '{"name":"gate","pane_id":"w1:p6","agent_status":"idle"}\n' > "$FD/agent/gate"
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "B27: foreign record member is not a record role"
has "B27: foreign member key is warned/skipped" "gate"
hasnt "B27: foreign member record model is not shown" "rec/gate"
hasnt "B27: foreign member prompt is never read" "prompts/gate.md"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rc0 "B27: down succeeds"
[ -f "$FD/pane/w1_p6" ] && [ -f "$PROJ/.herdr-team/state.json" ] && ok "B27: foreign member pane left open, state kept (P2-1)" || bad "foreign member pane closed or state removed"
mk_fixture
rm -f "$PROJ/.herdr-team/state.json"
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"read",model:"rec/builder",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,foreign:true}] | .order=["builder"]'
fxrun "$SMALL" plan --session T --dir "$PROJ" --roles builder
rc0 "B27: foreign table key does not override the table"
has "B27: table model used for a foreign key" "--provider ollama-cloud --model deepseek-v4.1-flash:1214"
hasnt "B27: foreign record tools not applied to a table key" "--tools read,grep,find,ls,intercom,hand_in"

echo "# P1-3: a record from another dir/prefix is ignored"
mk_fixture
rm -f "$PROJ/.herdr-team/state.json"
put_record '.dir="/other/project" | .members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"read",model:"rec/builder",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["builder"]'
fxrun "$SMALL" plan --session T --dir "$PROJ" --roles builder
rc0 "P1-3: record with another dir is ignored (plan exits 0)"
has "P1-3: table model planned" "--provider ollama-cloud --model deepseek-v4.1-flash:1214"
hasnt "P1-3: record tools not applied" "--tools read,grep,find,ls,intercom,hand_in"
mk_fixture
rm -f "$PROJ/.herdr-team/state.json"
put_record '.prefix="OTHER" | .members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"read",model:"rec/builder",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["builder"]'
fxrun "$SMALL" plan --session T --dir "$PROJ" --roles builder
rc0 "P1-3: record with another prefix is ignored"
hasnt "P1-3: prefix mismatch record tools not applied" "--tools read,grep,find,ls,intercom,hand_in"

echo "# P2-5: record regexes are whole-string (no trailing newline)"
mk_fixture
put_record '.members=[{key:"designer\n",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["designer\n"]'
fxrun "$SMALL" status --session T --dir "$PROJ"
rcN "P2-5: record key with a trailing newline is refused"
mk_fixture
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer\n",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["designer"]'
fxrun "$SMALL" status --session T --dir "$PROJ"
rcN "P2-5: record model with a trailing newline is refused"

echo "# P2-6: managed persona prompt uses agents/<persona>.md; prompt files checked only for chosen roles"
mk_fixture
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer",thinking:"medium",prompt:{from:"persona",persona:"explorer"},promptRev:1,state:"active",joinedAt:1}] | .order=["designer"]'
jq '.roles.designer={pane:"w1:p6",tab_id:"w1:t2",terminal:"term_6"} | .panes += [{pane:"w1:p6",terminal:"term_6",tab_id:"w1:t2"}]' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
printf '{"pane_id":"w1:p6","tab_id":"w1:t2","terminal_id":"term_6","workspace_id":"w1","cwd":"%s"}\n' "$PROJ" > "$FD/pane/w1_p6"
printf '{"name":"designer","pane_id":"w1:p6","agent_status":"idle"}\n' > "$FD/agent/designer"
fxrun "$SMALL" relaunch designer --session T --dir "$PROJ" --dry-run
rc0 "P2-6: persona prompt managed relaunch dry-run exits 0"
has "P2-6: managed persona prompt is agents/<persona>.md" "--append-system-prompt $TMP/agents/explorer.md"
hasnt "P2-6: managed persona prompt is not prompts/<key>.md" "$TEAMS/prompts/designer.md"
mk_fixture
put_record '.members=[{key:"ghost",name:"Ghost",avatar:"kit",role:"Ghost",access:"write",model:"rec/ghost",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["ghost"]'
jq '.roles.ghost={pane:"w1:p6",tab_id:"w1:t2",terminal:"term_6"} | .panes += [{pane:"w1:p6",terminal:"term_6",tab_id:"w1:t2"}]' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ" --dry-run
rc0 "P2-6: missing prompt of an unchosen managed member is ignored"

echo "# P1-4: a resumed lead does not unlock agent-less panes"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
put_record '.lead.sessionFile="/sessions/lead.jsonl" | .members=[]'
printf '{"name":"lead","pane_id":"w1:p1","agent_status":"idle","agent_session":{"kind":"path","source":"flag","value":"/sessions/lead.jsonl"}}\n' > "$FD/agent/lead"
rm -f "$FD/agent/explorer"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "P1-4: adopt with resumed lead exits 0"
has "P1-4: lead does not unlock agent-less explorer" "SKIP  explorer: no agent and no other member confirmed"
hasnt "P1-4: explorer is not adopted" "ADOPT explorer"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rcN "P1-4: down leaves the unadopted plain shell pane open"
[ -f "$FD/pane/w1_p2" ] && ok "P1-4: plain shell pane still open after down" || bad "P1-4: plain shell pane was closed"
[ -f "$PROJ/.herdr-team/state.json" ] && ok "P1-4: state kept after down refused" || bad "P1-4: state removed"

echo "# P2-8: down --dry-run applies the planned adopt in memory"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
before="$(cat "$PROJ/.herdr-team/state.json")"
fxrun "$SMALL" down --session T --dir "$PROJ" --dry-run
rc0 "P2-8: down --dry-run after restart exits 0"
has "P2-8: dry-run plans closing the adopted pane" "PLAN  herdr --session T pane close w1:p2"
hasnt "P2-8: no stale SKIP for the adopted pane" "SKIP  explorer: pane w1:p2 is not the one 'up' created"
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "P2-8: down --dry-run wrote no state" || bad "P2-8: dry-run changed state"

echo "# Step 1: roles --json access"
run env -u HERDR_SESSION "$SMALL" roles --json
rc0 "roles --json with access exits 0"
[ "$(jq -r '.roles[] | select(.key=="explorer") | .access' <<<"$out")" = read ] && ok "roles --json: read-only role access read" || bad "explorer access: $out"
[ "$(jq -r '.roles[] | select(.key=="builder") | .access' <<<"$out")" = write ] && ok "roles --json: open role access write" || bad "builder access: $out"

echo "# B22: editor check before typing"
mk_fixture
fxrun "$SMALL" lead-alias --session T --dir "$PROJ"
rcN "B22: lead-alias with no editor found refuses"
has "B22: fixed message on no editor" "has unsent text in the terminal"
grep -q "pane send-text" "$FAKE_HERDR_LOG" && bad "B22: sent text with no editor" || ok "B22: nothing sent with no editor"
mk_fixture
wrap_run env WRAP_EDITOR=draft "$SMALL" lead-alias --session T --dir "$PROJ"
rcN "B22: lead-alias with a draft refuses"
has "B22: fixed message on draft" "has unsent text in the terminal"
grep -q "pane send-text" "$FAKE_HERDR_LOG" && bad "B22: sent text with a draft" || ok "B22: nothing sent with a draft"
mk_fixture
wrap_run env WRAP_EDITOR=empty "$SMALL" lead-alias --session T --dir "$PROJ"
rc0 "B22: lead-alias with an empty editor succeeds"

echo "# Step 3: member-add"
mk_fixture
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer",thinking:"medium",prompt:{from:"own"},promptRev:1,state:"joining",joinedAt:1}] | .order=["designer"]'
before="$(cat "$PROJ/.herdr-team/state.json")"
fxrun_cwd "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "member-add: missing prompt file refused"
has "member-add: refusal names the prompt file" "prompts/designer.md"
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "member-add missing prompt: state unchanged" || bad "state changed on missing prompt"
grep -q "tab create" "$FAKE_HERDR_LOG" && bad "member-add created a tab before prompt check" || ok "member-add: no tab before prompt check"

mk_fixture
put_record '.members = (["m1","m2","m3","m4","m5"] | map({key:.,name:("Member "+.),avatar:"kit",role:("Member "+.),access:"write",model:("rec/"+.),thinking:"low",prompt:{from:"own"},promptRev:1,state:"joining",joinedAt:1})) | .order=["m1","m2","m3","m4","m5"]'
for n in 1 2 3 4 5; do mk_prompt "m$n"; done
fxrun_cwd "$SMALL" member-add m1 --session T --dir "$PROJ"
rc0 "member-add m1 exits 0"
jq -e '.pane=="w1:p11" and .tab=="w1:t10" and (keys==["pane","tab"])' >/dev/null 2>&1 <<<"$out" && ok "member-add m1 prints one JSON line {pane,tab}" || bad "member-add m1 output: $out"
[ "$(jq -r '.tabs[]? | select(.label=="more") | .tab_id' "$PROJ/.herdr-team/state.json")" = "w1:t10" ] && ok "member-add m1 creates the more tab" || bad "more tab missing"
[ "$(jq -r '.roles.m1.pane // ""' "$PROJ/.herdr-team/state.json")" = "w1:p11" ] && ok "member-add m1 records state before/after start" || bad "m1 role not in state"
[ -f "$FD/agent/m1" ] && ok "member-add m1 starts pi in the new pane" || bad "m1 agent missing"
for n in 2 3 4 5; do fxrun_cwd "$SMALL" member-add "m$n" --session T --dir "$PROJ"; [ "$rc" = 0 ] || bad "member-add m$n failed: $out"; done
[ "$(jq -r '[.panes[] | select(.tab_id=="w1:t10") | .pane] | join(" ")' "$PROJ/.herdr-team/state.json")" = "w1:p11 w1:p12 w1:p13 w1:p14" ] && ok "member-add: members 1-4 share the more tab" || bad "more tab panes: $(jq -c '[.panes[] | select(.tab_id=="w1:t10") | .pane]' "$PROJ/.herdr-team/state.json")"
[ "$(jq -r '.roles.m3.tab_id // ""' "$PROJ/.herdr-team/state.json")" = "w1:t10" ] && ok "member-add: third member goes into the same tab" || bad "m3 not in more tab"
[ "$(jq -r '.roles.m5.pane // ""' "$PROJ/.herdr-team/state.json")" = "w1:p16" ] && ok "member-add: fifth member goes into a new pane/tab" || bad "m5 pane wrong"
[ "$(jq -r '.tabs[]? | select(.label=="more2") | .tab_id' "$PROJ/.herdr-team/state.json")" = "w1:t15" ] && ok "member-add: fifth member creates more2 tab" || bad "more2 tab missing"

mk_fixture
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"write",model:"rec/designer",thinking:"medium",prompt:{from:"own"},promptRev:1,state:"joining",joinedAt:1}] | .order=["designer"]'
mk_prompt designer
before="$(cat "$PROJ/.herdr-team/state.json")"
run env FAKE_DIR="$FD" FAKE_CWD="$PROJ" FAKE_FAIL_AGENT=designer "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "member-add: start failure exits nonzero"
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "member-add start failure: state unchanged" || bad "state changed on start failure"
[ ! -f "$FD/pane/w1_p11" ] && ok "member-add start failure: new pane closed" || bad "orphan pane left after start failure"
[ ! -f "$FD/agent/designer" ] && ok "member-add start failure: no agent" || bad "agent exists after failure"

mk_fixture
rm -f "$PROJ/.herdr-team/state.json" "$FD/agent/explorer" "$FD/agent/builder" "$FD/agent/tests" "$FD/agent/reviewer"
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"read",model:"rec/designer",thinking:"medium",prompt:{from:"own"},promptRev:1,state:"joining",joinedAt:1}] | .order=["designer"]'
mk_prompt designer
fxrun_cwd "$SMALL" member-add designer --init --lead-pane w1:p1 --session T --dir "$PROJ"
rc0 "member-add --init exits 0"
jq -e '.pane=="w1:p11" and .tab=="w1:t10"' >/dev/null 2>&1 <<<"$out" && ok "member-add --init prints {pane,tab}" || bad "init output: $out"
[ "$(jq -r '.lead_pane // ""' "$PROJ/.herdr-team/state.json" 2>/dev/null)" = "w1:p1" ] && ok "member-add --init records the lead pane" || bad "init lead_pane wrong"
[ "$(jq -r '.selected_roles | length' "$PROJ/.herdr-team/state.json" 2>/dev/null)" = 0 ] && ok "member-add --init writes empty selected_roles" || bad "init selected_roles wrong"
[ "$(jq -r '.roles.designer.pane // ""' "$PROJ/.herdr-team/state.json" 2>/dev/null)" = "w1:p11" ] && ok "member-add --init records the managed member" || bad "init role missing"
[ -f "$FD/agent/designer" ] && ok "member-add --init starts the member" || bad "init agent missing"

echo "# Step 4: member-remove"
mk_fixture
jq '.agent_status="working"' "$FD/agent/builder" > "$FD/x" && mv "$FD/x" "$FD/agent/builder"
wrap_run "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "member-remove: working member refused"
has "member-remove working says working" "working"
grep -q "pane send-text" "$FAKE_HERDR_LOG" && bad "member-remove sent /quit to a working pi" || ok "member-remove: nothing sent while working"
[ -f "$FD/pane/w1_p3" ] && [ -f "$FD/agent/builder" ] && ok "member-remove working: pane and agent kept" || bad "working member touched"
mk_fixture
wrap_run "$SMALL" member-remove lead --session T --dir "$PROJ"
rcN "member-remove: lead refused"
has "member-remove lead message" "the lead cannot be removed"
[ -f "$FD/agent/lead" ] && [ -f "$FD/pane/w1_p1" ] && ok "member-remove lead: lead kept" || bad "lead touched"
mk_fixture
wrap_run env HERDR_SESSION=T HERDR_PANE_ID=w1:p3 "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "member-remove: caller's own pane refused"
has "member-remove caller message" "calling pane"
mk_fixture
wrap_run env WRAP_EDITOR=draft "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "member-remove: draft in editor refused"
has "member-remove B22 message" "has unsent text in the terminal"
grep -q "pane send-text" "$FAKE_HERDR_LOG" && bad "member-remove sent /quit with a draft" || ok "member-remove: nothing sent with a draft"
[ -f "$FD/pane/w1_p3" ] && [ -f "$FD/agent/builder" ] && ok "member-remove draft: pane and agent kept" || bad "draft member touched"
mk_fixture
wrap_run env WRAP_EDITOR=empty "$SMALL" member-remove builder --session T --dir "$PROJ"
rc0 "member-remove: idle member removed"
[ ! -f "$FD/pane/w1_p3" ] && ok "member-remove: pane closed" || bad "member-remove pane still open"
[ ! -f "$FD/agent/builder" ] && ok "member-remove: agent gone" || bad "member-remove agent still there"
jq -e '(.roles | has("builder") | not) and ([.panes[] | select(.pane=="w1:p3")] | length == 0) and ((.selected_roles // []) | index("builder") | not)' >/dev/null 2>&1 "$PROJ/.herdr-team/state.json" && ok "member-remove: state entries removed" || bad "member-remove state not cleaned"
after_state="$(cat "$PROJ/.herdr-team/state.json")"
wrap_run env WRAP_EDITOR=empty "$SMALL" member-remove builder --session T --dir "$PROJ"
rc0 "member-remove: second run succeeds (idempotent)"
[ "$after_state" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "member-remove second run: state unchanged" || bad "second remove changed state"

echo "# Step 5: relaunch --keep and set-model"
mk_fixture
SF="$HOME/.pi/agent/sessions/proj/builder.jsonl"; mk_session_file "$SF" "$PROJ"
jq --arg sf "$SF" '. + {agent_session:{kind:"path",source:"flag",value:$sf}}' "$FD/agent/builder" > "$FD/x" && mv "$FD/x" "$FD/agent/builder"
fxrun "$SMALL" relaunch --keep builder --session T --dir "$PROJ" --dry-run
rc0 "relaunch --keep dry-run exits 0"
has "relaunch --keep passes --session" "--session $SF"
has "relaunch --keep keeps the flags" "--provider ollama-cloud --model deepseek-v4.1-flash:1214 --thinking high --name T.builder"
mk_fixture
OUTSF="$TMP/outside/s.jsonl"; mk_session_file "$OUTSF" "$PROJ"
jq --arg sf "$OUTSF" '. + {agent_session:{kind:"path",source:"flag",value:$sf}}' "$FD/agent/builder" > "$FD/x" && mv "$FD/x" "$FD/agent/builder"
fxrun "$SMALL" relaunch --keep builder --session T --dir "$PROJ"
rcN "relaunch --keep: session file outside the sessions dir refused"
has "relaunch --keep outside message" "sessions dir"
grep -q "pane send-text" "$FAKE_HERDR_LOG" && bad "relaunch --keep sent /quit before session check" || ok "relaunch --keep: nothing sent for an outside session file"
mk_fixture
MISS="$HOME/.pi/agent/sessions/proj/missing.jsonl"
jq --arg sf "$MISS" '. + {agent_session:{kind:"path",source:"flag",value:$sf}}' "$FD/agent/builder" > "$FD/x" && mv "$FD/x" "$FD/agent/builder"
fxrun "$SMALL" relaunch --keep builder --session T --dir "$PROJ" --dry-run
rc0 "relaunch --keep: missing session file starts without --session"
hasnt "relaunch --keep missing file omits --session" "--session $MISS"
has "relaunch --keep missing file still starts pi" "--provider ollama-cloud --model deepseek-v4.1-flash:1214 --thinking high --name T.builder"
mk_fixture
SF="$HOME/.pi/agent/sessions/proj/dead.jsonl"; mk_session_file "$SF" "$PROJ"
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,sessionFile:"'"$SF"'"}] | .order=["builder"]'
mk_prompt builder
rm -f "$FD/agent/builder"
fxrun "$SMALL" relaunch --keep builder --session T --dir "$PROJ" --dry-run
rc0 "relaunch --keep: dead pi uses the record session file"
has "relaunch --keep record session file passed" "--session $SF"
mk_fixture
SF="$HOME/.pi/agent/sessions/proj/builder.jsonl"; mk_session_file "$SF" "$PROJ"
jq --arg sf "$SF" '. + {agent_session:{kind:"path",source:"flag",value:$sf}}' "$FD/agent/builder" > "$FD/x" && mv "$FD/x" "$FD/agent/builder"
wrap_run env WRAP_EDITOR=empty "$SMALL" relaunch --keep builder --session T --dir "$PROJ"
rc0 "relaunch --keep actual run succeeds"
grep -q -- "--session $SF" "$FAKE_HERDR_LOG" && ok "relaunch --keep actual start receives --session" || bad "actual keep did not pass --session: $(tail -5 "$FAKE_HERDR_LOG")"
[ -f "$FD/agent/builder" ] && ok "relaunch --keep actual: builder restarted" || bad "builder missing after keep relaunch"

mk_fixture
fxrun "$SMALL" set-model builder claude-bridge/new-model --session T --dir "$PROJ"
rc0 "set-model exits 0"
[ "$(jq -r '.roles.builder.model' "$PROJ/.herdr-team/state.json")" = "claude-bridge/new-model" ] && ok "set-model writes roles.<key>.model" || bad "set-model state model wrong"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ" --dry-run
has "set-model value used by later relaunch" "--provider claude-bridge --model new-model"
before="$(cat "$PROJ/.herdr-team/state.json")"
fxrun "$SMALL" set-model builder "bad model" --session T --dir "$PROJ"
rcN "set-model: bad model refused"
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "set-model bad model: state unchanged" || bad "set-model bad model changed state"
fxrun "$SMALL" set-model ghost claude-bridge/new-model --session T --dir "$PROJ"
rcN "set-model: unknown key refused"

echo "# lock for the new writing verbs"
mk_fixture
exec 8>>"$PROJ/.herdr-team/.lock"; flock -n 8
put_record '.members=[{key:"designer",name:"Designer",avatar:"kit",role:"Designer",access:"write",model:"rec/designer",thinking:"low",prompt:{from:"own"},promptRev:1,state:"joining",joinedAt:1}] | .order=["designer"]'
mk_prompt designer
fxrun_cwd "$SMALL" member-add designer --session T --dir "$PROJ"
[ "$rc" = 75 ] && ok "member-add busy lock exits 75" || bad "member-add busy lock exit $rc"
fxrun "$SMALL" set-model builder claude-bridge/new-model --session T --dir "$PROJ"
[ "$rc" = 75 ] && ok "set-model busy lock exits 75" || bad "set-model busy lock exit $rc"
fxrun "$SMALL" member-remove builder --session T --dir "$PROJ"
[ "$rc" = 75 ] && ok "member-remove busy lock exits 75" || bad "member-remove busy lock exit $rc"
exec 8>&-
rm -f "$PROJ/.herdr-team/.lock"

echo "# R1: record fields modelRecorded and foreign are optional, only literal true"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,modelRecorded:true},{key:"gate",name:"Gate",avatar:"kit",role:"Gate",access:"read",model:"rec/gate",thinking:"low",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,foreign:true}] | .order=["builder","gate"]'
mk_prompt builder
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "R1: row with modelRecorded true and row with foreign true pass status"
has "R1: record model shown" "rec/builder"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/builder",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,modelRecorded:false}] | .order=["builder"]'
fxrun "$SMALL" status --session T --dir "$PROJ"
rcN "R1: modelRecorded false is refused"

echo "# R3: partial adopt stores skipped keys in adopt_pending and retries them"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
rm -f "$FD/agent/builder"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "R3: partial adopt exits 0"
has "R3: other role adopted" "ADOPT explorer w1:p2 term_NEW_2"
has "R3: missing agent role skipped" "SKIP  builder"
[ "$(jq -c '.adopt_pending // []' "$PROJ/.herdr-team/state.json")" = '["builder"]' ] && ok "R3: skipped key stored in adopt_pending" || bad "R3: adopt_pending wrong: $(jq -c '.adopt_pending' "$PROJ/.herdr-team/state.json")"
printf '{"name":"builder","pane_id":"w1:p3","agent_status":"idle"}\n' > "$FD/agent/builder"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "R3: second adopt exits 0"
has "R3: pending role adopted after agent appears" "ADOPT builder w1:p3 term_NEW_3"
[ "$(jq -r '.roles.builder.terminal' "$PROJ/.herdr-team/state.json")" = "term_NEW_3" ] && ok "R3: builder terminal adopted" || bad "R3: builder terminal not adopted"
[ "$(jq -r '(.adopt_pending // []) | length' "$PROJ/.herdr-team/state.json")" = "0" ] && ok "R3: adopted key removed from adopt_pending" || bad "R3: adopt_pending not cleared"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
rm -f "$FD"/agent/*
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "R3: adopt with every role skipped exits 0"
[ "$(jq -r '.adopt_pending | sort | join(",")' "$PROJ/.herdr-team/state.json")" = "builder,explorer,lead,reviewer,tests" ] && ok "R3: all skipped keys stored in adopt_pending" || bad "R3: all-skipped adopt_pending wrong: $(jq -c '.adopt_pending' "$PROJ/.herdr-team/state.json")"

echo "# R4: modelRecorded lets state.json win; owner-saved record model prints the record model"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/record-model",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1}] | .order=["builder"]'
mk_prompt builder
jq '.roles.builder.model="claude-bridge/state-model"' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ" --dry-run
rc0 "R4: owner-saved record model relaunch dry-run exits 0"
has "R4: record model still wins without modelRecorded" "--provider rec --model record-model"
has "R4: message names the record model" "the team record still says rec/record-model"
mk_fixture
put_record '.members=[{key:"builder",name:"Builder",avatar:"kit",role:"Builder",access:"write",model:"rec/record-model",thinking:"high",prompt:{from:"own"},promptRev:1,state:"active",joinedAt:1,modelRecorded:true}] | .order=["builder"]'
mk_prompt builder
jq '.roles.builder.model="claude-bridge/state-model"' "$PROJ/.herdr-team/state.json" > "$PROJ/x" && mv "$PROJ/x" "$PROJ/.herdr-team/state.json"
fxrun "$SMALL" relaunch builder --session T --dir "$PROJ" --dry-run
rc0 "R4: modelRecorded member relaunch dry-run exits 0"
has "R4: state.json model wins for a seeded member" "--provider claude-bridge --model state-model"
hasnt "R4: no record-wins warning for modelRecorded member" "the team record still says"

echo "# R5: status skips adopt on a busy lock and still prints the table"
mk_fixture
for n in 2 3 4 5; do jq --arg t "term_NEW_$n" '.terminal_id=$t' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
jq '.terminal_id="term_LNEW"' "$FD/pane/w1_p1" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p1"
before="$(cat "$PROJ/.herdr-team/state.json")"
exec 8>>"$PROJ/.herdr-team/.lock"; flock -n 8
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "R5: status with a busy lock exits 0"
has "R5: status still prints the table" "explorer"
hasnt "R5: status skips adopt while the lock is busy" "ADOPT "
[ "$before" = "$(cat "$PROJ/.herdr-team/state.json")" ] && ok "R5: busy status wrote no state" || bad "R5: busy status changed state"
exec 8>&-
rm -f "$PROJ/.herdr-team/.lock"

# [lc94-r4fix] review findings
ST() { printf '%s' "$PROJ/.herdr-team/state.json"; }
sj() { jq "$@" "$(ST)" > "$PROJ/x" && mv "$PROJ/x" "$(ST)"; }
aj() { jq "$2" "$FD/agent/$1" > "$FD/x" && mv "$FD/x" "$FD/agent/$1"; } # edit one fake agent
add_role() { # KEY N [agent]: pane w1:pN in the state, with an idle pi when "agent" is given
  sj --arg k "$1" --arg p "w1:p$2" --arg t "term_$2" '.roles[$k]={pane:$p,tab_id:"w1:t2",terminal:$t} | .panes += [{pane:$p,terminal:$t,tab_id:"w1:t2"}]'
  printf '{"pane_id":"w1:p%s","tab_id":"w1:t2","terminal_id":"term_%s","workspace_id":"w1","cwd":"%s"}\n' "$2" "$2" "$PROJ" > "$FD/pane/w1_p$2"
  [ "${3:-}" != agent ] || printf '{"agent":"pi","name":"%s","pane_id":"w1:p%s","agent_status":"idle"}\n' "$1" "$2" > "$FD/agent/$1"
}
mem() { # mem KEY STATE [EXTRA jq object]: one record member object
  jq -cn --arg k "$1" --arg s "$2" --argjson x "${3:-null}" '{key:$k,name:("M "+$k),avatar:"kit",role:("M "+$k),access:"write",model:("rec/"+$k),thinking:"low",prompt:{from:"own"},promptRev:1,state:$s,joinedAt:1} + ($x // {})'
}
members() { local IFS=,; put_record ".members=[$*] | .order=[.members[].key]"; }
sent()  { grep -q "pane send-text" "$FAKE_HERDR_LOG"; }
nosent(){ sent && bad "$1" || ok "$1"; }
same()  { [ "$before" = "$(cat "$(ST)")" ] && ok "$1" || bad "$1: $(jq -c '{roles:(.roles|keys),panes:[.panes[].pane]}' "$(ST)" 2>&1)"; }
mkdir -p "$TMP/nosleep"

echo "# P1-1: a herdr failure is never 'nothing there'"
mk_fixture; aj builder '.agent_status="working"'; before="$(cat "$(ST)")"
wrap_run env WRAP_FAIL_LIST=1 "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "P1-1: member-remove with a failing agent list refuses"
[ -f "$FD/pane/w1_p3" ] && [ -f "$FD/agent/builder" ] && ok "P1-1: the working member's pane stays open" || bad "P1-1: working member closed"
same "P1-1: state unchanged (agent list failed)"
mk_fixture; before="$(cat "$(ST)")"
wrap_run env WRAP_FAIL_PANE_GET=w1:p3 "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "P1-1: member-remove with a failing pane get refuses"
hasnt "P1-1: a failed pane get is not 'gone'" "gone  builder"
same "P1-1: state unchanged (pane get failed)"
mk_fixture; rm -f "$FD/pane/w1_p3" "$FD/agent/builder"
wrap_run "$SMALL" member-remove builder --session T --dir "$PROJ"
rc0 "P1-1: herdr's own pane_not_found is gone"
has "P1-1: says gone" "gone  builder"
mk_fixture
wrap_run env WRAP_FAIL_PANE_GET=w1:p3 "$SMALL" down --session T --dir "$PROJ" --yes
rcN "P1-1: down with a failing pane get exits non-zero"
[ "$(jq -r '[.panes[].pane] | join(" ")' "$(ST)" 2>/dev/null)" = "w1:p3" ] && ok "P1-1: down keeps the unanswered pane in the state" || bad "P1-1: down dropped the pane"
hasnt "P1-1: an unanswered pane is not called 'not the pane up created'" "(not the pane 'up' created)"
mk_fixture; before="$(cat "$(ST)")"
wrap_run env WRAP_EDITOR=empty WRAP_QUIT=stay WRAP_FAIL_AGENT_GET=1 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "P1-1: failing agent get calls are not 'pi quit'"
[ -f "$FD/pane/w1_p3" ] && ok "P1-1: pane kept while pi may still run" || bad "P1-1: pane closed under a running pi"
same "P1-1: state unchanged (agent get failed)"
mk_fixture; members "$(mem designer joining)"; mk_prompt designer; before="$(cat "$(ST)")"
wrap_run env WRAP_FAIL_LIST=1 "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "P1-1: member-add with a failing agent list refuses"
grep -q "tab create" "$FAKE_HERDR_LOG" && bad "P1-1: member-add went on without the agent list" || ok "P1-1: member-add creates nothing"

echo "# P1-2 / P2-1: keys the script does not manage"
mk_fixture; members "$(mem designer joining)"; add_role ghost 6 agent; before="$(cat "$(ST)")"
wrap_run "$SMALL" member-remove ghost --session T --dir "$PROJ"
rcN "P1-2: member-remove of an unknown state key fails"
has "P1-2: says not managed" "not managed by this script"
same "P1-2: state unchanged"
mk_fixture; members "$(mem gate active '{"foreign":true}')"; add_role gate 6 agent; before="$(cat "$(ST)")"
for c in "relaunch gate" "set-model gate a/b" "member-remove gate"; do
  wrap_run env WRAP_EDITOR=empty "$SMALL" $c --session T --dir "$PROJ"
  rcN "P2-1: '$c' on a foreign member is refused"
  has "P2-1: '$c' says not managed" "not managed by this script"
  nosent "P2-1: '$c' types nothing"
done
same "P2-1: state unchanged by refused commands"
mk_fixture; members "$(mem builder active '{"foreign":true}')"; before="$(cat "$(ST)")"
for c in "relaunch builder" "set-model builder a/b" "member-remove builder"; do
  wrap_run env WRAP_EDITOR=empty "$SMALL" $c --session T --dir "$PROJ"
  rcN "P2-1: '$c' on a foreign table key is refused"
  has "P2-1: '$c' says not managed (table key)" "not managed by this script"
done
same "P2-1: foreign table key: state unchanged"
rm -f "$FD/agent/builder"
wrap_run "$SMALL" up --session T --dir "$PROJ"
has "P2-1: up skips a foreign table key" "SKIP  builder: not managed by this script"
hasnt "P2-1: up starts nothing for it" "OK    builder"
[ "$(jq -r '.roles.builder.pane' "$(ST)")" = w1:p3 ] && ok "P2-1: up keeps the foreign entry" || bad "P2-1: up overwrote the foreign entry"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rc0 "P2-1: down with a foreign pane succeeds"
has "P2-1: down says it skips the pane" "SKIP  builder: not managed by this script"
has "P2-1: the list to confirm marks the pane" "role builder (not managed: stays open)"
has "P2-1: down says the state is kept" "state kept"
[ -f "$FD/pane/w1_p3" ] && [ ! -f "$FD/pane/w1_p2" ] && ok "P2-1: foreign pane open, the others closed" || bad "P2-1: wrong panes closed"
[ "$(jq -r '.roles.builder.pane // ""' "$(ST)" 2>/dev/null)" = w1:p3 ] && ok "P2-1: state file kept with the foreign role" || bad "P2-1: state file lost"

echo "# P2-2 / P2-3 / R1 / R2: relaunch --keep"
SF="$HOME/.pi/agent/sessions/proj/builder.jsonl"
keep_fx() { # builder running with its own session file
  mk_fixture; mk_session_file "$SF" "$PROJ"; aj builder '.agent_session={kind:"path",value:"'"$SF"'"}'
}
keep() { wrap_run env WRAP_EDITOR=empty "$SMALL" relaunch --keep builder --session T --dir "$PROJ"; }
for who in former foreign; do
  keep_fx
  if [ "$who" = former ]; then put_record '.former=[{key:"old",name:"Old",avatar:"kit",role:"Old",leftAt:1,sessionFile:"'"$SF"'"}]'
  else members "$(mem gate active '{"foreign":true,"sessionFile":"'"$SF"'"}')"; fi
  keep
  rcN "P2-2: --keep refuses the session file of a $who member"; nosent "P2-2: nothing typed ($who)"
done
keep_fx; put_record '.lead.sessionFile="'"${SF%/*}/./builder.jsonl"'"'; keep
rcN "P2-2: --keep refuses the lead's file, however the record spells it"; nosent "P2-2: nothing typed (lead)"
keep_fx; aj tests '.agent_session={kind:"path",value:"'"$SF"'"}'; keep
rcN "P2-2: --keep refuses a session another live agent uses"; nosent "P2-2: nothing typed (live agent)"
keep_fx; members "$(mem builder active '{"sessionFile":"'"$SF"'"}')"; mk_prompt builder; rm -f "$FD/agent/builder"; aj tests '.agent_session={kind:"path",value:"'"$SF"'"}'; keep
rcN "P2-2: dead pi: refuses a record file another live agent uses"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "P2-2: started on somebody else's session" || ok "P2-2: nothing started"
mk_fixture; keep
rcN "P2-3: --keep refuses a running pi without a session path"; nosent "P2-3: nothing typed"
mk_fixture; rm -f "$FD/agent/builder"; keep
rcN "R2: --keep with a dead pi and no record file fails"
has "R2: says so" "no saved conversation; use plain relaunch"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "R2: started a new conversation" || ok "R2: nothing started"
mk_fixture; members "$(mem builder active '{"sessionFile":"'"$HOME/.pi/agent/sessions/proj/none.jsonl"'"}')"; mk_prompt builder; rm -f "$FD/agent/builder"; keep
rcN "R2: --keep with a dead pi and a missing file fails"
has "R2: says so (missing file)" "no saved conversation; use plain relaunch"
keep_fx; sj '.roles.builder.started=1000000000000'; keep
rc0 "R1: --keep succeeds"
[ "$(jq -r '.roles.builder.started' "$(ST)")" = 1000000000000 ] && ok "R1: a kept conversation keeps roles.builder.started" || bad "R1: started changed"

echo "# B22 for default relaunch; detector rules"
mk_fixture
wrap_run env WRAP_EDITOR=empty WRAP_DRAFT_PANE=w1:p3 "$SMALL" relaunch --session T --dir "$PROJ"
rc0 "B22: relaunch with one draft succeeds"
has "B22: the role with a draft is skipped with the message" "SKIP  builder: the pane has unsent text"
grep -q "pane send-text w1:p3" "$FAKE_HERDR_LOG" && bad "B22: typed over a draft" || ok "B22: nothing typed into the draft pane"
cnt "B22: the other three are relaunched" 3 '^OK    (explorer|tests|reviewer) '
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=half "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r9fix: a pane without pi and unsent text refuses"
has "r9fix: says unsent text" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r9fix: typed over unsent text" || ok "r9fix: nothing typed"
for e in shortrule scrolled longtyped overlay menu shortlabel; do
  mk_fixture; wrap_run env WRAP_EDITOR=$e "$SMALL" lead-alias --session T --dir "$PROJ"
  rcN "B22: '$e' counts as unsent text"; nosent "B22: nothing sent ($e)"
done
for e in spinner labelledtop; do
  mk_fixture; wrap_run env WRAP_EDITOR=$e "$SMALL" lead-alias --session T --dir "$PROJ"
  rc0 "B22: '$e' is an empty editor"
done

echo "# r9fix: dead pi / shell prompt guard before agent start"
for e in half redir typeddollar; do
  mk_fixture; rm -f "$FD/agent/builder"
  wrap_run env WRAP_EDITOR=$e "$SMALL" relaunch builder --session T --dir "$PROJ"
  rcN "r9fix: a dead pi with '$e' text refuses"
  has "r9fix: says unsent text ($e)" "unsent text in the terminal"
  grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r9fix: typed over '$e'" || ok "r9fix: nothing typed ($e)"
  grep -q "pane send-keys w1:p3 ctrl+u" "$FAKE_HERDR_LOG" && ok "r9fix: probed with ctrl+u ($e)" || bad "r9fix: ctrl+u probe missing ($e)"
  grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && ok "r9fix: restored with ctrl+y ($e)" || bad "r9fix: ctrl+y restore missing ($e)"
  grep -q "ctrl+c" "$FAKE_HERDR_LOG" && bad "r9fix: sent ctrl+c ($e)" || ok "r9fix: never ctrl+c ($e)"
  [ ! -f "$FD/killed_w1_p3" ] && ok "r9fix: typed line restored afterwards ($e)" || bad "r9fix: line left cleared ($e)"
done
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=baretyped "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r9fix: a dead pi with 'baretyped' text refuses"
has "r9fix: says unsent text (baretyped)" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r9fix: typed over 'baretyped'" || ok "r9fix: nothing typed (baretyped)"
grep -q "pane send-keys w1:p3 ctrl+u" "$FAKE_HERDR_LOG" && ok "r9fix: probed with ctrl+u (baretyped)" || bad "r9fix: ctrl+u probe missing (baretyped)"
grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && bad "r9fix: ctrl+y after a line that got longer (baretyped)" || ok "r9fix: no ctrl+y when the line got longer (baretyped)"
grep -q "ctrl+c" "$FAKE_HERDR_LOG" && bad "r9fix: sent ctrl+c (baretyped)" || ok "r9fix: never ctrl+c (baretyped)"
for e in blank promptspace zsh robby lambda powerline starship fish afteroutput slowfresh; do
  mk_fixture; rm -f "$FD/agent/builder"
  wrap_run env WRAP_EDITOR=$e "$SMALL" relaunch builder --session T --dir "$PROJ"
  rc0 "r9fix: an empty shell prompt '$e' allows the start"
  has "r9fix: started after '$e'" "OK    builder"
done
# the shell must be the only foreground process; busy or unreadable process info is retried, then refuses before any key
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env FAKE_BUSY_PANE=w1:p3 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r9fix: a running foreground command blocks the start"
has "r9fix: busy foreground says a program runs" "a program is still running in the pane"
hasnt "r9fix: running program not called unsent text" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r9fix: started with a command running" || ok "r9fix: nothing started with a command running"
grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r9fix: sent keys while a command runs" || ok "r9fix: no probe keys while a command runs"
logcnt "r9fix: busy process-info is retried 20 times" 20 'pane process-info --pane w1:p3'
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env FAKE_BUSY_PANE=w1:p3 FAKE_PROC_BUSY_N=2 "$SMALL" relaunch builder --session T --dir "$PROJ"
rc0 "r9fix: a shell still running rc files is retried"
has "r9fix: started after busy retry" "OK    builder"
logcnt "r9fix: transient busy process-info retried until shell" 5 'pane process-info --pane w1:p3'
for v in FAKE_FAIL_PROC FAKE_BAD_PROC; do
  mk_fixture; rm -f "$FD/agent/builder"
  wrap_run env "$v=1" PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
  rcN "r9fix: unreadable process info refuses ($v)"
  has "r9fix: unreadable process info says unsent text ($v)" "unsent text in the terminal"
  grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r9fix: started without process info ($v)" || ok "r9fix: nothing started ($v)"
  grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r9fix: sent keys without process info ($v)" || ok "r9fix: no probe keys ($v)"
  logcnt "r9fix: unreadable process-info retried 20 times ($v)" 20 'pane process-info --pane w1:p3'
done
# a fresh pane with a slow shell (blank screen) and member-add into a fresh tab
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=blank "$SMALL" up --session T --dir "$PROJ"
rc0 "r9fix: up into a still blank pane exits 0"
has "r9fix: up started builder" "OK    builder"
mk_fixture; members "$(mem designer joining)"; mk_prompt designer
wrap_run env WRAP_EDITOR=blank "$SMALL" member-add designer --session T --dir "$PROJ"
rc0 "r9fix: member-add into a fresh blank pane exits 0"
grep -q "agent start designer" "$FAKE_HERDR_LOG" && ok "r9fix: member-add started designer" || bad "r9fix: member-add did not start designer"
mk_fixture; members "$(mem designer joining)"; mk_prompt designer
wrap_run env WRAP_EDITOR=half "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "r9fix: member-add into a pane with unsent text refuses"
has "r9fix: member-add says unsent text" "unsent text in the terminal"
grep -q "agent start designer" "$FAKE_HERDR_LOG" && bad "r9fix: member-add typed over unsent text" || ok "r9fix: member-add typed nothing"
[ ! -f "$FD/agent/designer" ] && [ ! -f "$FD/pane/w1_p11" ] && ok "r9fix: member-add closed its pane and started nothing" || bad "r9fix: member-add left a pane or agent"
# try 1 fails, the pane then holds typed text: try 2 must not start either
mk_fixture; rm -f "$FD/agent/builder"; rm -f "$TMP/r9start.n" "$TMP/r9start.dirty"
wrap_run env WRAP_FAIL_START_ONCE="$TMP/r9start" PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r9fix: a dirty pane before try 2 fails"
has "r9fix: names unsent text before try 2" "unsent text in the terminal"
[ "$(cat "$TMP/r9start.n" 2>/dev/null)" = 1 ] && ok "r9fix: agent start was called once" || bad "r9fix: agent start count '$(cat "$TMP/r9start.n" 2>/dev/null)'"

echo "# r11fix: busy pane removal, slow redraw, cursor at start, repeated checks, continuations, started"
# F1: member-remove never closes a pane with no agent unless the shell is alone and the line is empty
mk_fixture; rm -f "$FD/agent/builder"; before="$(cat "$(ST)")"
wrap_run env FAKE_BUSY_PANE=w1:p3 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "r11fix F1: member-remove refuses a busy pane without an agent"
has "r11fix F1: busy pane says a program runs" "a program is still running in the pane"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r11fix F1: closed a busy pane" || ok "r11fix F1: busy pane not closed"
grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r11fix F1: sent keys to a busy pane" || ok "r11fix F1: no keys sent to a busy pane"
same "r11fix F1: state kept after busy pane refusal"
mk_fixture; rm -f "$FD/agent/builder"; before="$(cat "$(ST)")"
wrap_run env WRAP_EDITOR=half PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "r11fix F1: member-remove refuses unsent text without an agent"
has "r11fix F1: unsent text named" "unsent text in the terminal"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r11fix F1: closed pane with unsent text" || ok "r11fix F1: unsent pane not closed"
same "r11fix F1: state kept after unsent refusal"
mk_fixture; rm -f "$FD/agent/builder"; before="$(cat "$(ST)")"
wrap_run env WRAP_EDITOR=none PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rc0 "r11fix F1: member-remove removes an empty shell pane"
has "r11fix F1: removed empty shell pane" "removed builder"
[ ! -f "$FD/pane/w1_p3" ] && ok "r11fix F1: empty shell pane closed" || bad "r11fix F1: empty shell pane not closed"

# F2: unchanged is accepted only after ~1 s of unchanged reads; a redraw after 3 reads is text
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=lateclear PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix F2: a redraw after 3 reads is not an empty line"
has "r11fix F2: says unsent text" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r11fix F2: started after a late redraw" || ok "r11fix F2: nothing started after late redraw"
grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && ok "r11fix F2: restored after late redraw" || bad "r11fix F2: ctrl+y restore missing"
[ ! -f "$FD/late_w1_p3" ] && ok "r11fix F2: late screen restored" || bad "r11fix F2: late screen left cleared"

# F3 / L1: cursor at the start of the line; ctrl+e before ctrl+u and ctrl+y restores
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=cursorstart PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix F3: cursor at line start does not hide text"
has "r11fix F3: says unsent text" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r11fix F3: started with text at cursor start" || ok "r11fix F3: nothing started at cursor start"
ln_e=$(grep -n 'pane send-keys w1:p3 ctrl+e' "$FAKE_HERDR_LOG" | head -1 | cut -d: -f1)
ln_u=$(grep -n 'pane send-keys w1:p3 ctrl+u' "$FAKE_HERDR_LOG" | head -1 | cut -d: -f1)
ln_y=$(grep -n 'pane send-keys w1:p3 ctrl+y' "$FAKE_HERDR_LOG" | head -1 | cut -d: -f1)
[ -n "$ln_e" ] && [ -n "$ln_u" ] && [ "$ln_e" -lt "$ln_u" ] && ok "r11fix F3: ctrl+e comes before ctrl+u" || bad "r11fix F3: ctrl+e/ctrl+u order wrong ($ln_e/$ln_u)"
[ -n "$ln_u" ] && [ -n "$ln_y" ] && [ "$ln_u" -lt "$ln_y" ] && ok "r11fix F3: ctrl+y comes after ctrl+u" || bad "r11fix F3: ctrl+u/ctrl+y order wrong ($ln_u/$ln_y)"
[ ! -f "$FD/killed_w1_p3" ] && ok "r11fix F3: text restored after cursor-start probe" || bad "r11fix F3: text left cleared"

# L2: pending continuation lines (prompt alone or previous line ending in backslash) are refused
for e in contbackslash contquote contdquote contcmdsubst contcustomps; do
  mk_fixture; rm -f "$FD/agent/builder"
  wrap_run env WRAP_EDITOR=$e PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
  rcN "r11fix L2: continuation '$e' refuses"
  has "r11fix L2: says unsent text ($e)" "unsent text in the terminal"
  grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r11fix L2: started on continuation ($e)" || ok "r11fix L2: nothing started ($e)"
  grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r11fix L2: sent keys into continuation ($e)" || ok "r11fix L2: no keys into continuation ($e)"
done

# F4: process-info is checked again before ctrl+u, before ctrl+y and before reporting empty
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env FAKE_BUSY_FROM=2 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix F4: busy before ctrl+u refuses"
has "r11fix F4: names running program before ctrl+u" "a program is still running in the pane"
grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r11fix F4: sent probe keys after busy before ctrl+u" || ok "r11fix F4: no probe keys after busy before ctrl+u"
[ "$(grep -c 'pane process-info --pane w1:p3' "$FAKE_HERDR_LOG")" -ge 2 ] && ok "r11fix F4: process-info repeated before ctrl+u" || bad "r11fix F4: process-info not repeated before ctrl+u"
logcnt "r12fix S2: busy before ctrl+u gets one recheck" 2 'pane process-info --pane w1:p3'
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=half FAKE_BUSY_FROM=3 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix F4: busy before ctrl+y refuses"
has "r11fix F4: names running program before ctrl+y" "a program is still running in the pane"
grep -q "pane send-keys w1:p3 ctrl+u" "$FAKE_HERDR_LOG" && ok "r11fix F4: ctrl+u sent before busy" || bad "r11fix F4: ctrl+u missing"
grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && bad "r11fix F4: sent ctrl+y after busy" || ok "r11fix F4: no ctrl+y after busy"
logcnt "r12fix S2: busy before ctrl+y gets one recheck" 3 'pane process-info --pane w1:p3'
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=blank FAKE_BUSY_FROM=3 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix F4: busy before returning empty refuses"
has "r11fix F4: names running program before returning empty" "a program is still running in the pane"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r11fix F4: started after busy before empty return" || ok "r11fix F4: nothing started after busy before empty return"
grep -q "pane send-keys w1:p3 ctrl+u" "$FAKE_HERDR_LOG" && ok "r11fix F4: ctrl+u sent before busy return" || bad "r11fix F4: ctrl+u missing before busy return"
logcnt "r12fix S2: busy before empty return gets one recheck" 3 'pane process-info --pane w1:p3'

# F4: ownership (pane, terminal, tab) is re-checked at the start of try 2
for mode in term tab; do
  mk_fixture; rm -f "$FD/agent/builder"; rm -f "$TMP/r11own.n" "$TMP/r11own.dirty"
  if [ "$mode" = term ]; then extra=WRAP_REUSE_TERM_AFTER_FAIL=1; else extra=WRAP_REUSE_TAB_AFTER_FAIL=1; fi
  wrap_run env WRAP_FAIL_START_ONCE="$TMP/r11own" "$extra" PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
  rcN "r11fix F4: reused $mode before try 2 refuses"
  has "r11fix F4: names reused pane ($mode)" "not the pane 'up' created"
  [ "$(cat "$TMP/r11own.n" 2>/dev/null)" = 1 ] && ok "r11fix F4: no second agent start after $mode reuse" || bad "r11fix F4: second agent start after $mode reuse ($(cat "$TMP/r11own.n" 2>/dev/null))"
done

# L3: refused relaunch/up keep the old started value; a successful relaunch updates it
mk_fixture; rm -f "$FD/agent/builder"; sj '.roles.builder.started=1000000000000'
wrap_run env WRAP_EDITOR=half PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r11fix L3: refused relaunch fails"
[ "$(jq -r '.roles.builder.started' "$(ST)")" = 1000000000000 ] && ok "r11fix L3: refused relaunch keeps started" || bad "r11fix L3: refused relaunch bumped started to $(jq -r '.roles.builder.started' "$(ST)")"
mk_fixture; rm -f "$FD/agent/builder"; sj '.roles.builder.started=1000000000000 | .selected_roles=["builder"] | del(.roles.explorer,.roles.tests,.roles.reviewer) | .panes |= map(select(.pane=="w1:p3"))'
wrap_run env WRAP_EDITOR=half PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" up --roles builder --session T --dir "$PROJ"
rcN "r11fix L3: refused up fails"
[ "$(jq -r '.roles.builder.started' "$(ST)")" = 1000000000000 ] && ok "r11fix L3: refused up keeps started" || bad "r11fix L3: refused up bumped started to $(jq -r '.roles.builder.started' "$(ST)")"
mk_fixture; rm -f "$FD/agent/builder"; sj '.roles.builder.started=1000000000000'
wrap_run env WRAP_EDITOR=none PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rc0 "r11fix L3: successful relaunch starts"
new_st="$(jq -r '.roles.builder.started' "$(ST)")"
[ "$new_st" != 1000000000000 ] && [ "$new_st" -gt 1000000000000 ] && ok "r11fix L3: successful relaunch bumps started" || bad "r11fix L3: successful relaunch kept started ($new_st)"

echo "# r12fix: pane close guards, one-attempt rechecks, ctrl+y only after a shorter line"
# S1: directly before pane close both ownership and shell-only are required; otherwise the pane and state stay
for mode in term tab; do
  mk_fixture
  wrap_run env WRAP_EDITOR=empty WRAP_QUIT_REUSE=$mode PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
  rcN "r12fix S1: member-remove keeps a reused pane after /quit ($mode)"
  has "r12fix S1: names reused pane ($mode)" "not the one 'up' created"
  has "r12fix S1: says pane kept ($mode)" "pane kept"
  grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r12fix S1: closed reused pane ($mode)" || ok "r12fix S1: reused pane not closed ($mode)"
  [ -f "$FD/pane/w1_p3" ] && ok "r12fix S1: reused pane stays ($mode)" || bad "r12fix S1: reused pane closed ($mode)"
  [ "$(jq -r '.roles.builder.pane // ""' "$(ST)" 2>/dev/null)" = "w1:p3" ] && ok "r12fix S1: state entry kept ($mode)" || bad "r12fix S1: state entry dropped ($mode)"
done
mk_fixture
wrap_run env WRAP_EDITOR=empty FAKE_BUSY_PANE=w1:p3 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "r12fix S1: member-remove keeps a pane that became busy after /quit"
has "r12fix S1: names running program after /quit" "a program is still running in the pane"
has "r12fix S1: says pane kept after /quit" "pane kept"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r12fix S1: closed a busy pane after /quit" || ok "r12fix S1: busy pane not closed after /quit"
[ -f "$FD/pane/w1_p3" ] && ok "r12fix S1: busy pane stays after /quit" || bad "r12fix S1: busy pane closed after /quit"
[ "$(jq -r '.roles.builder.pane // ""' "$(ST)" 2>/dev/null)" = "w1:p3" ] && ok "r12fix S1: state entry kept after /quit busy" || bad "r12fix S1: state entry dropped after /quit busy"

mk_fixture; members "$(mem designer joining)"; mk_prompt designer
wrap_run env WRAP_EDITOR=none FAKE_FAIL_AGENT=designer FAKE_BUSY_AFTER_FAIL=1 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "r12fix S1: member-add keeps a pane that became busy after a failed start"
has "r12fix S1: member-add names running program" "a program is still running in the pane"
has "r12fix S1: member-add says the entry stays recorded" "stays recorded"
grep -q "agent start designer" "$FAKE_HERDR_LOG" && ok "r12fix S1: member-add tried to start" || bad "r12fix S1: member-add never tried to start"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r12fix S1: closed a busy pane after failed start" || ok "r12fix S1: busy pane not closed after failed start"
[ -f "$FD/pane/w1_p11" ] && ok "r12fix S1: busy pane stays after failed start" || bad "r12fix S1: busy pane closed after failed start"
[ "$(jq -r '.roles.designer.pane // ""' "$(ST)" 2>/dev/null)" = "w1:p11" ] && ok "r12fix S1: state entry kept after failed start" || bad "r12fix S1: state entry lost after failed start"

# S3: a changed screen sends ctrl+y only when the last non-empty line got shorter than the baseline
for e in growchange sameoutput; do
  mk_fixture; rm -f "$FD/agent/builder"
  wrap_run env WRAP_EDITOR=$e PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
  rcN "r12fix S3: changed screen '$e' refuses"
  has "r12fix S3: says unsent text ($e)" "unsent text in the terminal"
  grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r12fix S3: started on '$e'" || ok "r12fix S3: nothing started on '$e'"
  grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && bad "r12fix S3: pasted killed text after '$e'" || ok "r12fix S3: no ctrl+y when the line did not get shorter ($e)"
done
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=half PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r12fix S3: a shorter line still refuses"
grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && ok "r12fix S3: shorter line restored with ctrl+y" || bad "r12fix S3: ctrl+y restore missing on a shorter line"
[ ! -f "$FD/killed_w1_p3" ] && ok "r12fix S3: shorter line text restored" || bad "r12fix S3: shorter line left cleared"

echo "# r13fix: wrapped typed lines keep ctrl+y; unreadable process-info is not called unsent text"
# T1: a typed line that wraps to a shorter tail is restored with ctrl+y
mk_fixture; rm -f "$FD/agent/builder"
wrap_run env WRAP_EDITOR=wrapped PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch builder --session T --dir "$PROJ"
rcN "r13fix T1: wrapped typed line refuses"
has "r13fix T1: says unsent text" "unsent text in the terminal"
grep -q "agent start" "$FAKE_HERDR_LOG" && bad "r13fix T1: started over wrapped text" || ok "r13fix T1: nothing started over wrapped text"
grep -q "pane send-keys w1:p3 ctrl+u" "$FAKE_HERDR_LOG" && ok "r13fix T1: probed with ctrl+u" || bad "r13fix T1: ctrl+u probe missing"
grep -q "pane send-keys w1:p3 ctrl+y" "$FAKE_HERDR_LOG" && ok "r13fix T1: wrapped line restored with ctrl+y" || bad "r13fix T1: ctrl+y missing after wrapped line"
[ ! -f "$FD/killed_w1_p3" ] && ok "r13fix T1: wrapped text restored" || bad "r13fix T1: wrapped text left cleared"
grep -q "ctrl+c" "$FAKE_HERDR_LOG" && bad "r13fix T1: sent ctrl+c" || ok "r13fix T1: never ctrl+c"

# T3: shell_only rc 1 means process-info was unreadable, not unsent text
mk_fixture; rm -f "$FD/agent/builder"; before="$(cat "$(ST)")"
wrap_run env FAKE_FAIL_PROC=1 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "r13fix T3: member-remove refuses unreadable process-info"
has "r13fix T3: member-remove names unreadable process-info" "herdr could not say what runs in the pane"
hasnt "r13fix T3: unreadable process-info is not called unsent text" "unsent text in the terminal"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r13fix T3: closed pane without process info" || ok "r13fix T3: pane not closed without process info"
grep -q "pane send-keys" "$FAKE_HERDR_LOG" && bad "r13fix T3: sent keys without process info" || ok "r13fix T3: no keys sent without process info"
same "r13fix T3: state kept after unreadable process-info"
mk_fixture
wrap_run env WRAP_EDITOR=empty FAKE_FAIL_PROC=1 PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" member-remove builder --session T --dir "$PROJ"
rcN "r13fix T3: member-remove keeps pane when close guard cannot read process-info"
has "r13fix T3: close guard names unreadable process-info" "herdr could not say what runs in the pane"
has "r13fix T3: close guard says pane kept" "pane kept"
hasnt "r13fix T3: close guard does not call it unsent text" "unsent text in the terminal"
grep -q "pane close" "$FAKE_HERDR_LOG" && bad "r13fix T3: closed pane in unreadable close guard" || ok "r13fix T3: unreadable close guard kept pane"
[ -f "$FD/pane/w1_p3" ] && ok "r13fix T3: pane file stays after unreadable close guard" || bad "r13fix T3: pane file gone after unreadable close guard"
[ "$(jq -r '.roles.builder.pane // ""' "$(ST)" 2>/dev/null)" = "w1:p3" ] && ok "r13fix T3: state entry kept after unreadable close guard" || bad "r13fix T3: state entry dropped after unreadable close guard"

echo "# P2-4..P2-7, R6: member-add"
init_fx() { # no team yet: only the lead runs; designer is joining
  mk_fixture; rm -f "$(ST)" "$FD/agent/explorer" "$FD/agent/builder" "$FD/agent/tests" "$FD/agent/reviewer"
  members "$(mem designer joining)"; mk_prompt designer
}
init() { fxrun_cwd "$SMALL" member-add designer --init --lead-pane "${1:-w1:p1}" --session T --dir "$PROJ"; }
init_fx; fxrun_cwd "$SMALL" member-add designer --init --lead-pane w1:p1 --dry-run --session T --dir "$PROJ"
rcN "P2-4: member-add --dry-run is refused"
[ ! -e "$(ST)" ] && [ ! -e "$PROJ/.herdr-team/lead.md" ] && ok "P2-4: nothing written" || bad "P2-4: dry run wrote files"
init_fx; aj lead '.agent="claude"'; init
rcN "P2-5: --init refuses a lead pane that does not run pi"
[ ! -e "$(ST)" ] && ok "P2-5: no state written (not pi)" || bad "P2-5: state written"
init_fx; aj lead '.name="pi"'; init w1:p1
rc0 "F: --init accepts a lead agent named pi"
[ -f "$(ST)" ] && ok "F: state written for a pi-named lead" || bad "F: no state written"
init_fx; aj lead '.name="pi"'; fxrun_cwd "$SMALL" member-add designer --init --session T --dir "$PROJ"
rc0 "F: --init finds the only pi candidate named pi"
[ -f "$(ST)" ] && ok "F: state written without --lead-pane" || bad "F: no state without --lead-pane"
init_fx; rm -f "$FD/agent/lead"; printf '{"agent":"pi","name":"lead","pane_id":"w1:p2","agent_status":"idle"}\n' > "$FD/agent/lead"; init w1:p2
rcN "P2-5: --init refuses a pane that is not record.lead.pane"
[ ! -e "$(ST)" ] && ok "P2-5: no state written (other pane)" || bad "P2-5: state written"
init_fx; wrap_run env WRAP_FAIL_TAB=1 "$SMALL" member-add designer --init --lead-pane w1:p1 --session T --dir "$PROJ"
rcN "R6: --init with a failing tab create fails"
[ ! -e "$(ST)" ] && ok "R6: the state it created is removed" || bad "R6: state.json left behind"
init
rc0 "R6: a retry works"
mk_fixture; sj 'del(.roles.builder) | .panes |= map(select(.pane != "w1:p3"))'; rm -f "$FD/agent/builder"; members "$(mem builder joining)"; mk_prompt builder
fxrun_cwd "$SMALL" member-add builder --session T --dir "$PROJ"
rcN "P2-6: member-add refuses a role table key"
has "P2-6: names the way back for a removed table role" "removed table roles come back with 'down' and 'up', or add a member with a new key"
grep -qE "tab create|pane split|agent start" "$FAKE_HERDR_LOG" && bad "P2-6: made a pane first" || ok "P2-6: no pane created"
mk_fixture; members "$(mem designer joining)"; mk_prompt designer
run env FAKE_DIR="$FD" FAKE_CWD="$PROJ" FAKE_FAIL_AGENT=designer FAKE_FAIL_CLOSE=w1:p11 "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "P2-7: failed start with a failing close fails"
has "P2-7: says the entry is kept" "stays recorded"
[ "$(jq -r '.roles.designer.pane // ""' "$(ST)")" = w1:p11 ] && ok "P2-7: the open pane stays in the state" || bad "P2-7: open pane forgotten"

echo "# R8: 2x2 in a more tab"
mk_fixture; members "$(mem m1 joining)" "$(mem m2 joining)" "$(mem m3 joining)" "$(mem m4 joining)"
for n in 1 2 3 4; do mk_prompt "m$n"; done
splits=""
for n in 1 2 3 4; do fxrun_cwd "$SMALL" member-add "m$n" --session T --dir "$PROJ"; splits+="$(grep -o 'pane split [^ ]* --direction [a-z]*' "$FAKE_HERDR_LOG" | awk '{print $3":"$5}') "; done
[ "$splits" = " w1:p11:right w1:p11:down w1:p12:down " ] && ok "R8: right, first down, second down" || bad "R8: splits were '$splits'"

echo "# Remy 7: member-add of an active member that is not running"
mk_fixture; members "$(mem designer active)"; mk_prompt designer
fxrun_cwd "$SMALL" member-add designer --session T --dir "$PROJ"
rc0 "Remy 7: an active member without pane and agent is started"
fxrun_cwd "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "Remy 7: not twice"
mk_fixture; members "$(mem designer leaving)"; mk_prompt designer
fxrun_cwd "$SMALL" member-add designer --session T --dir "$PROJ"
rcN "Remy 7: a leaving member is not started"

echo "# R3 / R4 / R5 / R9a"
mk_fixture; members "$(mem designer active)"; mk_prompt designer; add_role designer 6 agent
fxrun "$SMALL" relaunch designer --model designer=prov/other --session T --dir "$PROJ" --dry-run
rc0 "R3: relaunch --model for an added member"
has "R3: the given model is used" "--provider prov --model other"
mk_fixture; sj '.rename={builder:"maker"} | .selected_roles=["explorer","builder","tests","reviewer"] | .roles.maker=.roles.builder | del(.roles.builder)'
mv "$FD/agent/builder" "$FD/agent/maker"; aj maker '.name="maker"'
wrap_run env WRAP_EDITOR=empty "$SMALL" member-remove maker --session T --dir "$PROJ"
rc0 "R4: member-remove of a renamed role"
[ "$(jq -c '.selected_roles' "$(ST)")" = '["explorer","tests","reviewer"]' ] && ok "R4: the original name leaves selected_roles" || bad "R4: selected_roles $(jq -c .selected_roles "$(ST)")"
fxrun "$SMALL" status --session T --dir "$PROJ"; rc0 "R4: status still works"
init_fx; init; members "$(mem designer active)" "$(mem gate active '{"foreign":true}')"; add_role gate 6 agent; add_role ghost 7 agent
fxrun "$SMALL" status --session T --dir "$PROJ"
rc0 "R5: status of an --init team with foreign and unknown roles"
has "R5: still lists the member" "T.designer"
wrap_run env WRAP_EDITOR=empty "$SMALL" member-remove designer --session T --dir "$PROJ"
rc0 "R5: member-remove works there"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rc0 "R5: down works there"
[ -f "$FD/pane/w1_p6" ] && [ -f "$FD/pane/w1_p7" ] && ok "R5: foreign and unknown panes left open" || bad "R5: closed a pane it does not manage"
mk_fixture; sj '.selected_roles=[] | .roles={} | .panes=[] | .tabs=[]'
fxrun "$SMALL" status --session T --dir "$PROJ"; rc0 "R5: an emptied team without a record: status"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes; rc0 "R5: ...and down"
mk_fixture; rm -rf "$PROJ/.herdr-team"
for c in "member-remove builder" "set-model builder a/b" "relaunch" "down --yes" "member-add designer" "lead-alias" "adopt"; do
  fxrun_cwd "$SMALL" $c --session T --dir "$PROJ"
  [ "$rc" != 0 ] && [ ! -e "$PROJ/.herdr-team" ] && ok "R9a: '$c' without a team leaves nothing" || bad "R9a: '$c' left files (rc=$rc: $(ls -A "$PROJ/.herdr-team" 2>&1))"
  rm -rf "$PROJ/.herdr-team"
done

echo "# adopt_pending: gone roles stay pending, only moved ones are dropped"
mk_fixture
for n in 1 2 3 4 5; do jq '.terminal_id="new_'"$n"'"' "$FD/pane/w1_p$n" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p$n"; done
rm -f "$FD/pane/w1_p3"                                          # builder: gone
jq '.tab_id="w1:t9"' "$FD/pane/w1_p4" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p4" # tests: moved
jq '.cwd="/elsewhere"' "$FD/pane/w1_p5" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p5" # reviewer: retryable
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "adopt after a restart exits 0"
[ "$(jq -c '.adopt_pending' "$(ST)")" = '["builder","reviewer"]' ] && ok "full adopt keeps gone and retryable roles, drops moved ones" || bad "adopt_pending: $(jq -c .adopt_pending "$(ST)")"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
rc0 "a later not-full adopt exits 0"
[ "$(jq -c '.adopt_pending' "$(ST)")" = '["builder","reviewer"]' ] && ok "r8fix: a later not-full adopt keeps the still-gone role" || bad "adopt_pending: $(jq -c .adopt_pending "$(ST)")"
# herdr restores panes in steps: builder comes back after the full run and after one not-full run
jq '.pane_id="w1:p3" | .terminal_id="new_3b" | .cwd="'"$PROJ"'"' "$FD/pane/w1_p2" > "$FD/pane/w1_p3"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
has "r8fix: a pane restored later is adopted" "ADOPT builder w1:p3 new_3b"
[ "$(jq -c '.adopt_pending' "$(ST)")" = '["reviewer"]' ] && ok "r8fix: the adopted role leaves adopt_pending" || bad "adopt_pending: $(jq -c .adopt_pending "$(ST)")"
jq '.tab_id="w1:t9" | .cwd="'"$PROJ"'"' "$FD/pane/w1_p5" > "$FD/x" && mv "$FD/x" "$FD/pane/w1_p5"
fxrun "$SMALL" adopt --session T --dir "$PROJ"
[ "$(jq -r 'has("adopt_pending")' "$(ST)")" = false ] && ok "r8fix: a pending role that moved to another tab is dropped" || bad "adopt_pending kept: $(jq -c .adopt_pending "$(ST)")"

echo "# Remy C: keep/start failures name the conversation"
mk_fixture; mk_session_file "$SF" "$PROJ"; aj builder '.agent_session={kind:"path",value:"'"$SF"'"}'
wrap_run env WRAP_EDITOR=empty WRAP_QUIT=stay PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch --keep builder --session T --dir "$PROJ"
rcN "Remy C: /quit timeout fails"
has "Remy C: /quit FAIL names the conversation" "(conversation: $SF)"
mk_fixture; mk_session_file "$SF" "$PROJ"; aj builder '.agent_session={kind:"path",value:"'"$SF"'"}'
wrap_run env WRAP_EDITOR=empty FAKE_FAIL_AGENT=builder PATH="$TMP/nosleep:$TMP/wrap:$HERE/fakebin:$TMP/bin:$PATH" "$SMALL" relaunch --keep builder --session T --dir "$PROJ"
rcN "Remy C: start after /quit fails"
has "Remy C: start FAIL names the conversation" "(conversation: $SF)"

echo "# P2-A: a herdr failure on a recorded pane stops up before any tab is made"
mk_fixture
sj '.selected_roles=["builder"] | del(.roles.explorer, .roles.tests, .roles.reviewer) | .panes |= map(select(.pane=="w1:p3"))'
before="$(cat "$(ST)")"
wrap_run env WRAP_FAIL_PANE_GET=w1:p3 "$SMALL" up --roles builder --session T --dir "$PROJ"
rcN "P2-A: up with a failing pane get refuses"
has "P2-A: says herdr did not answer" "herdr did not answer"
grep -q "tab create" "$FAKE_HERDR_LOG" && bad "P2-A: created a tab on a failed pane get" || ok "P2-A: no tab created"
same "P2-A: state unchanged"

echo "# run 'down' first explains an open foreign pane"
mk_fixture; members "$(mem builder active '{"foreign":true}')"
fxrun "$SMALL" down --session T --dir "$PROJ" --yes
rc0 "down with a foreign pane succeeds and keeps state"
[ -f "$(ST)" ] && ok "foreign pane: state kept" || bad "foreign pane: state removed"
fxrun "$SMALL" up --roles explorer --session T --dir "$PROJ"
rcN "up after down is still refused"
has "run 'down' first names the open foreign pane" "an open foreign pane keeps the state file"

# [lc94-r4fix2 P1] the shell detector must agree with src/server/editorstate.ts on all real screens
echo "# P1: shell editor detector matches editorState on every fixture"
source "$ROOT/lib/herdr-team-lib.sh"
REPO="$(cd "$ROOT/.." && pwd)"
EXP="$(cd "$REPO" && node --input-type=module -e '
import { readFileSync, readdirSync } from "node:fs";
import { editorState } from "./src/server/editorstate.ts";
const dir = "./src/server/fixtures/editor/";
for (const f of readdirSync(dir).filter((x) => x.endsWith(".txt")).sort()) console.log(f + "\t" + editorState(readFileSync(dir + f, "utf8")));
' 2>/dev/null)" || EXP=""
[ -n "$EXP" ] && ok "fixture verdicts came from editorState" || bad "could not read editorState fixture verdicts"
editor_bad=0
while IFS=$'\t' read -r f verdict; do
  [ -n "$f" ] || continue
  got="$(awk "${HT_EDITOR_AWK:-}" "$REPO/src/server/fixtures/editor/$f" 2>/dev/null)"
  case "$verdict" in empty) want=EMPTY ;; draft) want=DRAFT ;; none) want=NO_EDITOR ;; esac
  if [ "$got" != "$want" ]; then bad "editor awk $f: want $want got $got"; editor_bad=1; fi
  if [ "$verdict" != empty ] && [ "$got" = EMPTY ]; then bad "editor awk $f: EMPTY where editorState says $verdict"; editor_bad=1; fi
done <<<"$EXP"
[ "$editor_bad" = 0 ] && ok "editor awk matches editorState on every fixture" || true

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
