#!/usr/bin/env bash
# herdr-team-lib.sh - shared code of herdr-team-full.sh / herdr-team-small.sh (sourced, never run directly).
# The sourcing script defines: HT_VARIANT, HT_LEAD_MODEL, HT_LEAD_THINKING and HT_ROLES (one
# "role|persona|model|thinking|tools|tab|lane" line per role). The tabs and the pane order are derived from the tab column
# (first appearance = tab order, table order = pane order, at most 4 roles per tab).
# Rules this code obeys: every herdr call goes through hd/hg (HERDR_* of the calling pane UNSET, --session explicit),
# no eval, every value that reaches a command is validated first, dry-run executes nothing that changes state.

[ -n "${HT_LIB_LOADED:-}" ] && return 0
HT_LIB_LOADED=1
{ [ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 4 ]; }; } || { echo "herdr-team: bash >= 4.4 is required" >&2; exit 1; }
shopt -u patsub_replacement 2>/dev/null || true # a literal '&' in a rendered value must stay literal

HT_ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
HT_MIN_HERDR="0.9.5"

HT_NAME_RE='^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$'
HT_ID_RE='^w[0-9A-Za-z]+(:[A-Za-z0-9]+)?$'
HT_MODEL_RE='^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$'
HT_THINK_RE='^(off|minimal|low|medium|high|xhigh)$'
HT_TOOLS_RE='^[a-z0-9_,-]*$'
HT_TERM_RE='^[A-Za-z0-9_]{1,64}$'          # herdr terminal id (term_<hex>): identifies one pane's terminal, never reused
HT_PATH_RE='^/[A-Za-z0-9._/@+:=,-]*$'      # absolute; no whitespace or shell-special characters (herdr types the command into a shell)
HT_RO_TOOLS='read,grep,find,ls,intercom,hand_in'    # read-only allowlist (same as RO in the scripts)
HT_RECORD_MAX_BYTES=262144                  # record.json cap (RECORD_MAX_BYTES in src/shared/members.ts)
# lc94-p3a: record-backed roles, adopt and lock state
HT_TEAMS_DIR=""; REC_FILE=""; REC_PRESENT=0; REC_LEAD_SESSION_FILE=""; REC_LEAD_PANE=""
declare -gA REC_KEY=() REC_ACCESS=() REC_MODEL=() REC_THINK=() REC_PROMPT_FROM=() REC_PERSONA=() REC_SESSION_FILE=() REC_ROLE=() REC_MODEL_RECORDED=() REC_STATE=() REC_FOREIGN=() REC_ALL_SF=()
declare -ga ADOPT_PENDING=()
TABLE_DISABLED=0; LOCK_FILE=""; LOCK_TAKEN=0

# ---------------------------------------------------------------- messages
die()  { printf 'herdr-team: error: %s\n' "$*" >&2; exit 1; }
q()    { printf '%q' "$1"; }   # untrusted text (state.json, herdr answers) is only ever printed through this
warn() { printf 'herdr-team: warning: %s\n' "$*" >&2; }
say()  { printf '%s\n' "$*"; }
need_val() { [ "$#" -ge 2 ] || die "option $1 needs a value"; }

ht_usage() {
  cat <<EOF
Usage: $(basename "$0") <command> [options]
Starts a herdr team ($HT_VARIANT variant): a lead plus workers, unique intercom names, coordination files.

Commands:
  roles --json         print the role catalogue of this script as one JSON object (no session, no herdr call; used by the web UI)
  plan                 print every herdr command 'up' would run; change nothing (same as: up --dry-run)
  up                   build the team in the target session
  status               table of roles: pane, tab, model, agent state, intercom name
  relaunch [--keep ROLE] [role ...]  quit and restart workers' pi in the same pane (fresh context); --keep resumes the pi session (only when its session file exists); skips busy ones unless --force
  down                 close the panes 'up' created (never the lead, never a session)
  lead-alias           name the lead's pi <prefix>.lead (sends '/alias <prefix>.lead' to the lead pane)
  adopt [--dry-run]    after a herdr restart: take the new terminal ids of the recorded panes (also run by status, relaunch and down)
  member-add KEY       add a joining member from the record (--init creates the team around the one lead pi)
  member-remove KEY    quit (idle/done only) and close a member's pane, remove it from the state
  set-model KEY MODEL  save the model a later relaunch of KEY uses

Options:
  --session NAME          target herdr session (default: \$HERDR_SESSION; there is no other fallback)
  --create-session NAME   start a NEW herdr server for NAME first (needs --dir); the lead pi starts in its first pane
  --dir PATH              project directory (default: the lead pane's cwd, else \$PWD)
  --prefix NAME           intercom prefix (default: the session name)
  --roles A,B,C           (up/plan only) start only these roles (table order, at most 4 share one 'crew' tab); never with --rename
  --rename ROLE=NEW       rename a role (herdr agent name, intercom suffix, state key); persona stays. repeatable
  --model ROLE=MODEL      model override, e.g. backend=ollama-cloud/glm-5.3 (ROLE may be lead); env HERDR_TEAM_MODEL_<ROLE>.
                          repeatable. relaunch keeps the model recorded in state.json unless this is given; a seeded record
                          member (modelRecorded: true) also uses the state.json model, an owner-saved record model wins
                          and relaunch prints that the team record still says <model>
  --dry-run               print instead of doing; works for up (= plan), relaunch, down and lead-alias
  --yes                   do not ask for confirmation (down)
  --force                 relaunch / lead-alias even if the agent is busy
  --keep ROLE             relaunch ROLE with its recorded pi session file (session kept)
  --init --lead-pane P    member-add: create the team around the one pi in pane P (or the only pi in the session)
  --no-scaffold           do not write project.md and board.md into <dir>/.herdr-team (state.json, team.md, lead.md
                          and the git exclude entry are always written)
  -h, --help              this text
EOF
}

# ---------------------------------------------------------------- git
# ht_git is the ONLY way these scripts run git: no fsmonitor program and no hooks from the (untrusted) repository, English messages for the one
# message we match ("not a git repository").
ht_git() { LC_ALL=C LANGUAGE="" git -c core.fsmonitor=false -c core.hooksPath=/dev/null "$@"; }
# the uid the owner checks compare with; HERDR_TEAM_TEST_UID is a TEST SEAM (tests/test-plan.sh), never to be set in a service environment
ht_uid() { printf '%s' "${HERDR_TEAM_TEST_UID:-$(id -u)}"; }

# ---------------------------------------------------------------- herdr calls
# hd: session-scoped call. HERDR_* of the calling pane are removed (otherwise herdr silently targets the caller's own session).
hd() {
  env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV \
    "$HERDR" --session "$SESSION" "$@" 9>&-
}
# hg: global call (session list), same environment hygiene
hg() {
  env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV \
    "$HERDR" "$@" 9>&-
}
plan_line() { # raw when the word is plain, %q otherwise
  local w; { printf 'PLAN '; for w in "$@"; do if [[ "$w" =~ ^[A-Za-z0-9._/:=,@+\<\>-]+$ ]]; then printf ' %s' "$w"; else printf ' %q' "$w"; fi; done; printf '\n'; } >&3
} # fd 3 = the real stdout, so plan lines survive $(...)
# hd_mut: a call that changes state; dry-run only prints it
hd_mut() {
  if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" "$@"; return 0; fi
  hd "$@"
}

# A failed call is not an answer: "gone" is only herdr's own not_found code (it writes errors to stderr), an agent list only a real array.
ht_pane_gone() { local out; out="$(hd pane get "$1" 2>&1)" && return 1; grep -qF '"code":"pane_not_found"' <<<"$out"; }
ht_agent_gone() { local out; out="$(hd agent get "$1" 2>&1)" && return 1; grep -qF '"code":"agent_not_found"' <<<"$out"; }
ht_agent_list() { # -> AGENTS_JSON; 1 when herdr gave no list (never read that as "no agents")
  AGENTS_JSON="$(hd agent list 2>/dev/null)" && jq -e '.result.agents | type == "array"' >/dev/null 2>&1 <<<"$AGENTS_JSON"
}
ht_agent_list_or_die() { ht_agent_list || die "herdr did not list the agents of session '$SESSION'; refusing"; }

# ---------------------------------------------------------------- argument parsing
ht_kv() { # ht_kv FLAG VALUE -> KV_K, KV_V
  [[ "$2" == ?*=?* ]] || die "$1 needs ROLE=VALUE, got '$2'"
  KV_K="${2%%=*}"; KV_V="${2#*=}"
  [[ "$KV_K" =~ $HT_NAME_RE ]] || die "$1: bad role name '$KV_K'"
}

# --roles A,B,C: a comma list of role names, no empty element, no duplicate; SEL_ROLES keeps the argument order (the table order is applied later).
# Unknown role names are refused in ht_build_roles, where the table is known.
ht_parse_roles() {
  local v="$1" r; local -a parts=(); local -A seen=()
  [[ "$v" != *$'\n'* ]] || die "--roles: a line break is not allowed" # read would stop at the first line and silently drop the rest
  [ -n "$v" ] && [[ "$v" != ,* && "$v" != *, && "$v" != *,,* ]] || die "--roles needs a comma list of role names without empty elements"
  IFS=, read -r -a parts <<<"$v"
  [ "${#parts[@]}" -le 16 ] || die "--roles: at most 16 roles"
  for r in "${parts[@]}"; do
    [[ "$r" =~ $HT_NAME_RE ]] || die "--roles: bad role name '$r'"
    [ -z "${seen[$r]:-}" ] || die "--roles: '$r' is listed twice"
    seen["$r"]=1
  done
  SEL_ROLES=("${parts[@]}"); ROLES_GIVEN=1
}

ht_key_ok() {
  local k="$1"
  case "$k" in *$'\n'*|lead|constructor|prototype|tostring|valueof|hasownproperty|isprototypeof|propertyisenumerable|tolocalestring) return 1 ;; esac
  [[ "$k" =~ ^[a-z][a-z0-9]{0,19}$ ]]
}
ht_parse() {
  SESSION=""; CREATE=""; DIR=""; PREFIX=""; DRY=0; YES=0; FORCE=0; NOSCAFFOLD=0; ARG_ROLES=(); SEL_ROLES=(); ROLES_GIVEN=0; CREW_OK=0
  TABLE_DISABLED=0; LOCK_TAKEN=0
  INIT=0; LEAD_PANE_ARG=""; KEEP_ROLE=""; KEEP=0; MEMBER_KEY=""; SET_MODEL_VAL=""
  declare -gA RENAME=() MODEL_OVR=()
  [ "$#" -gt 0 ] || { ht_usage >&2; exit 2; }
  HT_CMD="$1"; shift
  case "$HT_CMD" in
    -h|--help|help) ht_usage; exit 0 ;;
    roles) # the catalogue: no session, no herdr, no other option; decided here so nothing below (session requirement, tools) ever runs
      [ "$#" -eq 1 ] && [ "$1" = --json ] || die "roles takes exactly one option, --json (usage: $(basename "$0") roles --json)"
      return 0 ;;
    plan) DRY=1; HT_CMD=up ;;
    up|status|relaunch|down|lead-alias|adopt|member-add|member-remove|set-model) ;;
    *) ht_usage >&2; die "unknown command '$HT_CMD'" ;;
  esac
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --session) need_val "$@"; SESSION="$2"; shift 2 ;;
      --create-session) need_val "$@"; CREATE="$2"; shift 2 ;;
      --dir) need_val "$@"; DIR="$2"; shift 2 ;;
      --prefix) need_val "$@"; PREFIX="$2"; shift 2 ;;
      --rename) need_val "$@"; ht_kv "$1" "$2"; RENAME["$KV_K"]="$KV_V"; shift 2 ;;
      --model) need_val "$@"; ht_kv "$1" "$2"; MODEL_OVR["$KV_K"]="$KV_V"; shift 2 ;;
      --roles) need_val "$@"; ht_parse_roles "$2"; shift 2 ;;
      --dry-run) DRY=1; shift ;;
      --yes|-y) YES=1; shift ;;
      --force) FORCE=1; shift ;;
      --no-scaffold) NOSCAFFOLD=1; shift ;;
      --init) [ "$HT_CMD" = member-add ] || die "--init only works with member-add"; INIT=1; shift ;;
      --lead-pane) need_val "$@"; [ "$HT_CMD" = member-add ] || die "--lead-pane only works with member-add"; [[ "$2" =~ $HT_ID_RE ]] || die "bad --lead-pane '$2'"; LEAD_PANE_ARG="$2"; shift 2 ;;
      --keep) need_val "$@"; [ "$HT_CMD" = relaunch ] || die "--keep only works with relaunch"; [ -z "$KEEP_ROLE" ] || die "--keep given twice"; [[ "$2" =~ $HT_NAME_RE ]] || die "bad role for --keep: '$2'"; KEEP_ROLE="$2"; shift 2 ;;
      -h|--help) ht_usage; exit 0 ;;
      -*) die "unknown option '$1'" ;;
      *)
        if [ "$HT_CMD" = relaunch ] && [[ "$1" =~ $HT_NAME_RE ]]; then ARG_ROLES+=("$1"); shift
        elif [ "$HT_CMD" = member-add ] || [ "$HT_CMD" = member-remove ]; then
          [ -z "$MEMBER_KEY" ] || die "$HT_CMD takes one KEY"
          [[ "$1" =~ ^[a-z][a-z0-9]{0,19}$ ]] || die "bad member key '$1'"
          MEMBER_KEY="$1"; shift
        elif [ "$HT_CMD" = set-model ]; then
          if [ -z "$MEMBER_KEY" ]; then [[ "$1" =~ ^[a-z][a-z0-9]{0,19}$ ]] || die "bad member key '$1'"; MEMBER_KEY="$1"; shift
          elif [ -z "$SET_MODEL_VAL" ]; then SET_MODEL_VAL="$1"; shift
          else die "set-model takes KEY MODEL"; fi
        else die "unexpected argument '$1'"; fi ;;
    esac
  done
  if [ -n "$KEEP_ROLE" ]; then
    [ "${#ARG_ROLES[@]}" -eq 0 ] || die "--keep names the role; do not pass another role"
    ARG_ROLES=("$KEEP_ROLE"); KEEP=1
  fi
  case "$HT_CMD" in
    member-add|member-remove) [ -n "$MEMBER_KEY" ] || die "$HT_CMD takes KEY (usage: $(basename "$0") $HT_CMD KEY)" ;;
    set-model)
      [ -n "$MEMBER_KEY" ] && [ -n "$SET_MODEL_VAL" ] || die "set-model takes KEY MODEL (usage: $(basename "$0") set-model KEY MODEL)"
      [[ "$SET_MODEL_VAL" =~ $HT_MODEL_RE ]] || die "bad model '$SET_MODEL_VAL' (provider/model, no spaces)" ;;
  esac
  if [ "$ROLES_GIVEN" = 1 ]; then # decided on the command-line flags only (a recorded rename of a team made without --roles stays valid)
    [ "$HT_CMD" = up ] || die "--roles only works with up/plan"
    [ "${#RENAME[@]}" -eq 0 ] || die "--roles and --rename cannot be combined"
    CREW_OK=1
  fi
  if [ -n "$CREATE" ]; then
    [ "$HT_CMD" = up ] || die "--create-session only works with up/plan"
    [ -z "$SESSION" ] || [ "$SESSION" = "$CREATE" ] || die "--session and --create-session name different sessions"
    SESSION="$CREATE"
    [ -n "$DIR" ] || die "--create-session needs --dir PATH"
  elif [ -z "$SESSION" ]; then
    SESSION="${HERDR_SESSION:-}"
    [ -n "$SESSION" ] || die "no target session: pass --session NAME (or run inside a pane of the session, or use --create-session NAME --dir PATH)"
  fi
  [[ "$SESSION" =~ $HT_NAME_RE ]] || die "bad session name '$SESSION' (allowed: letters, digits, . _ -; max 41 chars)"
  [ -n "$PREFIX" ] || PREFIX="$SESSION"
  [[ "$PREFIX" =~ $HT_NAME_RE ]] || die "bad prefix '$PREFIX'"
}

# ---------------------------------------------------------------- environment checks
ht_find_tools() {
  command -v jq >/dev/null || die "jq not found on PATH"
  HERDR="${HERDR_BIN:-$(command -v herdr || true)}"
  [ -n "$HERDR" ] || die "herdr not found on PATH (or set HERDR_BIN)"
  case "$HERDR" in /*) ;; *) HERDR="$(readlink -f "$HERDR")" ;; esac
  [ -x "$HERDR" ] || die "herdr binary '$HERDR' is not executable"
  local v; v="$(hg --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)"
  [ -n "$v" ] || die "cannot read the herdr version"
  [ "$(printf '%s\n%s\n' "$HT_MIN_HERDR" "$v" | sort -V | head -n 1)" = "$HT_MIN_HERDR" ] || die "herdr $v is older than $HT_MIN_HERDR"
}

ht_check_pi() { command -v pi >/dev/null || die "pi not found on PATH"; }

ht_resolve_dir() {
  if [ -z "$DIR" ]; then
    DIR="$LEAD_CWD"; [ -n "$DIR" ] || DIR="$PWD"
  fi
  case "$DIR" in /*) ;; *) die "--dir must be an absolute path, got '$DIR'" ;; esac
  [ -d "$DIR" ] || die "directory '$DIR' does not exist"
  DIR="$(cd "$DIR" && pwd -P)"
  [[ "$DIR" =~ $HT_PATH_RE ]] || die "directory '$DIR' contains characters herdr would have to quote (use a path of letters, digits and . _ - / @ + : = , only; a symlink works)"
  COORD="$DIR/.herdr-team"
  STATE_FILE="$COORD/state.json"
  [ ! -L "$COORD" ] || die "$COORD is a symlink; refusing (writes could escape the project directory)"
  [ ! -e "$COORD" ] || [ -d "$COORD" ] || die "$COORD exists and is not a directory"
  [ ! -L "$STATE_FILE" ] || die "$STATE_FILE is a symlink; refusing"
  # nothing in .herdr-team may belong to someone else: a foreign-owned state, protocol or template could steer this script (find's own failure refuses too)
  if [ -e "$COORD" ]; then
    local foreign
    foreign="$(find "$COORD" -maxdepth 1 \( ! -uid "$(ht_uid)" -o ! -type l -perm -0002 \) 2>/dev/null)" || die "cannot inspect $COORD (permissions?); refusing"
    [ -z "$foreign" ] || die "$COORD, or an entry in it, is not owned by you or is writable by others; refusing (such a file could steer this script and the agents; a world-writable one: chmod o-w it)"
  fi
  local tracked="" errf grc=0
  if command -v git >/dev/null; then
    errf="$(mktemp)" || die "cannot create a temporary file"
    tracked="$(ht_git -C "$DIR" ls-files -- .herdr-team 2>"$errf")" || grc=$?
    # only "not a git repository" is fine; any other git failure (dubious ownership, a broken repository) refuses with a FIXED text, never git's own
    if [ "$grc" -ne 0 ]; then
      if grep -qF 'not a git repository' "$errf"; then tracked=""; else rm -f "$errf"; die "git failed in the project directory (not a plain 'not a repository'); refusing"; fi
    fi
    rm -f "$errf"
  fi
  [ -z "$tracked" ] || die ".herdr-team is tracked by git in $DIR: a repository that ships it could steer this script; use another --dir or untrack it"
  ht_set_proto
  ht_record_load
}
ht_set_proto() { PROTO_FILE="$COORD/team.md"; }

# Lead pane: only when this script runs inside a pane of the TARGET session (HERDR_SESSION must match).
ht_lead_pane() {
  LEAD_PANE=""; LEAD_CWD=""; WORKSPACE=""; LEAD_TERM=""
  [ -n "$CREATE" ] && return 0
  if [ -n "${HERDR_PANE_ID:-}" ] && [ "${HERDR_SESSION:-}" = "$SESSION" ] && [[ "$HERDR_PANE_ID" =~ $HT_ID_RE ]]; then
    local j
    if j="$(hd pane get "$HERDR_PANE_ID" 2>/dev/null)" && jq -e '.result.pane.pane_id' >/dev/null 2>&1 <<<"$j"; then
      LEAD_PANE="$HERDR_PANE_ID"
      LEAD_CWD="$(jq -r '.result.pane.cwd // empty' <<<"$j")"
      LEAD_TERM="$(jq -r '.result.pane.terminal_id // empty' <<<"$j")"; [[ "$LEAD_TERM" =~ $HT_TERM_RE ]] || LEAD_TERM=""
      WORKSPACE="$(jq -r '.result.pane.workspace_id // empty' <<<"$j")"
    fi
  fi
}

ht_require_running() {
  local j
  j="$(hd status --json 2>/dev/null)" || j=""
  jq -e '.server.running == true' >/dev/null 2>&1 <<<"$j" \
    || die "session '$SESSION' is not running (start it first, or use --create-session $SESSION --dir PATH)"
}

# ---------------------------------------------------------------- record and lock (lc94-p3a)
# record.json lives in ~/.local/share/herdr-webui/teams/<session>/. It is read like state.json:
# regular file, own uid, no symlink, not group/world-writable, size cap, every value by regex,
# and no path is ever taken from the file (prompt paths are rebuilt from the validated key).
ht_record_load() {
  HT_TEAMS_DIR="$HOME/.local/share/herdr-webui/teams/$SESSION"
  REC_FILE="$HT_TEAMS_DIR/record.json"
  REC_PRESENT=0; REC_LEAD_SESSION_FILE=""; REC_LEAD_PANE=""
  declare -gA REC_KEY=() REC_ACCESS=() REC_MODEL=() REC_THINK=() REC_PROMPT_FROM=() REC_PERSONA=() REC_SESSION_FILE=() REC_ROLE=() REC_MODEL_RECORDED=() REC_STATE=() REC_FOREIGN=() REC_ALL_SF=()
  if [ -L "$REC_FILE" ]; then die "record $REC_FILE is a symlink; refusing"; fi
  if [ ! -e "$REC_FILE" ]; then return 0; fi
  local d du dm
  for d in "$HOME/.local/share/herdr-webui" "$HOME/.local/share/herdr-webui/teams" "$HT_TEAMS_DIR"; do
    [ ! -L "$d" ] || die "record path $REC_FILE is a symlink; refusing"
    [ ! -e "$d" ] || [ -d "$d" ] || die "record path $REC_FILE is not a directory; refusing"
    if [ -e "$d" ]; then
      du="$(stat -c '%u' -- "$d" 2>/dev/null)" || die "cannot inspect record path $REC_FILE; refusing"
      [ "$du" = "$(ht_uid)" ] || die "record path $REC_FILE is not owned by you; refusing"
      dm="$(stat -c '%a' -- "$d" 2>/dev/null)" || die "cannot inspect record path $REC_FILE; refusing"
      [[ "$dm" =~ ^[0-7]+$ ]] || die "record path $REC_FILE has an unknown mode; refusing"
      (( (8#$dm & 8#022) == 0 )) || die "record path $REC_FILE is writable by others; refusing"
    fi
  done
  [ -f "$REC_FILE" ] || die "record $REC_FILE is not a regular file; refusing"
  local u m sz
  u="$(stat -c '%u' -- "$REC_FILE" 2>/dev/null)" || die "cannot inspect record $REC_FILE; refusing"
  [ "$u" = "$(ht_uid)" ] || die "record $REC_FILE is not owned by you; refusing"
  m="$(stat -c '%a' -- "$REC_FILE" 2>/dev/null)" || die "cannot inspect record $REC_FILE; refusing"
  [[ "$m" =~ ^[0-7]+$ ]] || die "record $REC_FILE has an unknown mode; refusing"
  (( (8#$m & 8#022) == 0 )) || die "record $REC_FILE is writable by others; refusing"
  sz="$(stat -c '%s' -- "$REC_FILE" 2>/dev/null)" || die "cannot inspect record $REC_FILE; refusing"
  { [[ "$sz" =~ ^[0-9]+$ ]] && [ "$sz" -le "$HT_RECORD_MAX_BYTES" ]; } || die "record $REC_FILE is too large; refusing"
  local json prog
  json="$(<"$REC_FILE")" || die "cannot read record $REC_FILE; refusing"
  prog="$(cat <<'JQ'
def noproto: . as $k | ["constructor","prototype","tostring","valueof","hasownproperty","isprototypeof","propertyisenumerable","tolocalestring"] | index($k) == null;
def key_ok: type=="string" and test("\\A[a-z][a-z0-9]{0,19}\\z") and . != "lead" and noproto;
def name_ok:
  type=="string" and (length <= 40) and
  test("\\A(?!.*[\u115F\u1160\u3164\uFFA0\u202A-\u202E\u2066-\u2069])(?!.*  )[\\p{L}\\p{N} .,:;'()/+_&!?%#@-]{1,40}\\z") and
  test("[\\p{L}\\p{N}]") and (test("\\A ")|not) and (test(" \\z")|not);
def desc_ok:
  type=="string" and (length <= 200) and
  test("\\A(?!.*[\u115F\u1160\u3164\uFFA0\u202A-\u202E\u2066-\u2069])(?!.*  )[\\p{L}\\p{N} .,:;'()/+_&!?%#@-]{1,200}\\z") and
  test("[\\p{L}\\p{N}]") and (test("\\A ")|not) and (test(" \\z")|not);
def path_ok: type=="string" and length <= 1024 and test("\\A/[A-Za-z0-9._/@+:=,-]*\\z") and ((split("/") | index("..")) == null);
def avatars: ["ada","coral","indigo","kit","lime","milo","peach","pearl","pip","rose","ruby","sky","slate","sunny","teal"];
def avatar_ok: type=="string" and (. as $a | avatars | index($a) != null);
def int_ok: type=="number" and (. == (. | floor)) and . >= 0 and . <= 9007199254740991;
def ts_ok: type=="number" and (. == (. | floor)) and . >= 0 and . <= 8640000000000000;
def thinking_ok: type=="string" and test("\\A(off|minimal|low|medium|high|xhigh)\\z");
def model_ok: type=="string" and test("\\A[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}\\z");
def pane_ok: type=="string" and test("\\Aw[0-9A-Z]+:p[0-9A-Z]+\\z");
def tab_ok: type=="string" and test("\\Aw[0-9A-Z]+:t[0-9A-Z]+\\z");
def prompt_ok:
  type=="object" and
  (((.from == "own") and ((keys | length) == 1)) or
   ((.from == "persona") and ((keys | length) == 2) and (.persona | (type == "string") and test("\\A[a-z][a-z0-9-]{0,40}\\z"))));
def keys_exact($req; $opt):
  type=="object" and (($req - keys) | length == 0) and ((keys - $req - $opt) | length == 0);
def member_ok:
  keys_exact(["key","name","avatar","role","access","model","thinking","prompt","promptRev","state","joinedAt"];
             ["description","pane","tab","sessionFile","template","foreign","modelRecorded"]) and
  (.key | key_ok) and (.name | name_ok) and (.avatar | avatar_ok) and (.role | name_ok) and
  (.access == "write" or .access == "read") and (.model | model_ok) and (.thinking | thinking_ok) and
  (.prompt | prompt_ok) and (.promptRev | int_ok) and
  (.state == "joining" or .state == "active" or .state == "leaving") and (.joinedAt | ts_ok) and
  ((has("description") | not) or (.description | desc_ok)) and
  ((has("pane") | not) or (.pane | pane_ok)) and
  ((has("tab") | not) or (.tab | tab_ok)) and
  ((has("sessionFile") | not) or (.sessionFile | path_ok)) and
  ((has("foreign") | not) or (.foreign == true)) and
  ((has("modelRecorded") | not) or (.modelRecorded == true)) and
  ((has("template") | not) or (.template | type == "string" and test("\\A[a-z][a-z0-9-]{0,39}\\z")));
def former_ok:
  keys_exact(["key","name","avatar","role","leftAt"]; ["joinedAt","sessionFile"]) and
  (.key | key_ok) and (.name | name_ok) and (.avatar | avatar_ok) and (.role | name_ok) and
  (.leftAt | ts_ok) and ((has("joinedAt") | not) or (.joinedAt | ts_ok)) and
  ((has("sessionFile") | not) or (.sessionFile | path_ok));
def history_ok:
  keys_exact(["at","kind","key"]; ["fields"]) and (.at | ts_ok) and (.key | key_ok) and
  (.kind == "joined" or .kind == "edited" or .kind == "leaving" or .kind == "left") and
  ((has("fields") | not) or
    ((.fields | type == "array") and ((.fields | length) <= 9) and
     ((.fields | unique | length) == (.fields | length)) and
     all(.fields[]; type == "string" and (. as $f | ["name","avatar","role","description","text","model","thinking","access","template"] | index($f) != null))));
def lead_ok:
  keys_exact(["name","avatar","pane","rules"]; ["sessionFile"]) and
  (.name | name_ok) and (.avatar | avatar_ok) and (.pane | pane_ok) and
  (.rules | type == "boolean") and ((has("sessionFile") | not) or (.sessionFile | path_ok));
. as $r |
keys_exact(["v","session","dir","prefix","rev","order","sort","lead","members","former","history"]; []) and
(.v == 1) and (.session == $session) and (.session | type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\z") and ((contains("..")) | not)) and
(.dir | path_ok) and (.prefix | type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,40}\\z")) and
(.rev | int_ok) and (.sort == "manual" or .sort == "name" or .sort == "role" or .sort == "activity") and
(.lead | lead_ok) and
((.members | type == "array") and ((.members | length) <= 24) and all(.members[]; member_ok)) and
((.former | type == "array") and ((.former | length) <= 100) and all(.former[]; former_ok)) and
((.history | type == "array") and ((.history | length) <= 200) and all(.history[]; history_ok)) and
((.order | type == "array") and ((.order | length) <= 24) and
 ((.order | unique | length) == (.order | length)) and
 all(.order[]; type == "string" and (. as $k | [$r.members[].key] | index($k) != null))) and
(([$r.members[].key, $r.former[].key] | length) == ([$r.members[].key, $r.former[].key] | unique | length))
JQ
)"
  jq -e --arg session "$SESSION" "$prog" >/dev/null 2>&1 <<<"$json" || die "record $REC_FILE is not a valid v1 record; refusing"
  local rdir rprefix
  rdir="$(jq -r '.dir' <<<"$json" 2>/dev/null)" || die "cannot read record $REC_FILE; refusing"
  rprefix="$(jq -r '.prefix' <<<"$json" 2>/dev/null)" || die "cannot read record $REC_FILE; refusing"
  if [ "$rdir" != "$DIR" ] || [ "$rprefix" != "$PREFIX" ]; then
    warn "record $REC_FILE belongs to directory $(q "$rdir") with prefix $(q "$rprefix"), not this team's $(q "$DIR")/$(q "$PREFIX"); ignoring it"
    return 0
  fi
  REC_PRESENT=1
  REC_LEAD_SESSION_FILE="$(jq -r '.lead.sessionFile // ""' <<<"$json")"
  REC_LEAD_PANE="$(jq -r '.lead.pane' <<<"$json")"
  local sep=$'\x1f' key access model think pfrom persona pstate sfile role mrec
  while IFS="$sep" read -r key access model think pfrom persona pstate sfile role mrec; do
    [ -n "$key" ] || continue
    REC_KEY["$key"]=1; REC_ACCESS["$key"]="$access"; REC_MODEL["$key"]="$model"; REC_THINK["$key"]="$think"
    REC_PROMPT_FROM["$key"]="$pfrom"; REC_PERSONA["$key"]="$persona"; REC_STATE["$key"]="$pstate"
    REC_SESSION_FILE["$key"]="$sfile"; REC_ROLE["$key"]="$role"
    if [ "$mrec" = true ]; then REC_MODEL_RECORDED["$key"]=1; fi
    :
  done < <(jq -r '[.members[] | select((.foreign // false) != true) | [.key, .access, .model, .thinking, .prompt.from, (.prompt.persona // ""), .state, (.sessionFile // ""), .role, (.modelRecorded // false)] | join("\u001f")][]' <<<"$json")
  while IFS= read -r key; do [ -z "$key" ] || REC_FOREIGN["$key"]=1; done < <(jq -r '.members[] | select(.foreign == true) | .key' <<<"$json")
  while IFS="$sep" read -r key sfile; do [ -z "$key" ] || REC_ALL_SF["$key"]="$sfile"; done < <(jq -r '(.members + .former)[] | select(has("sessionFile")) | [.key, .sessionFile] | join("\u001f")' <<<"$json")
}

# flock -n on .herdr-team/.lock (owned by the team coordinator; refused when a symlink).
# Busy writers leave with 75 (systemd style "EX_TEMPFAIL"), so the server maps it to busy.
ht_lock_take_soft() {
  [ "$DRY" = 1 ] && return 0
  [ "$LOCK_TAKEN" = 1 ] && return 0
  LOCK_FILE="$COORD/.lock"
  [ ! -L "$COORD" ] || die "$COORD is a symlink; refusing"
  [ ! -L "$LOCK_FILE" ] || die "$LOCK_FILE is a symlink; refusing"
  mkdir -p "$COORD" || die "cannot create $COORD"
  [ ! -L "$LOCK_FILE" ] || die "$LOCK_FILE is a symlink; refusing"
  exec 9>>"$LOCK_FILE" || die "cannot open $LOCK_FILE"
  if ! flock -n 9; then
    exec 9>&-
    return 1
  fi
  LOCK_TAKEN=1
}
ht_lock_take() {
  [ "$DRY" = 1 ] && return 0
  [ "$LOCK_TAKEN" = 1 ] && return 0
  if ! ht_lock_take_soft; then
    warn "another team command is running (lock $LOCK_FILE is busy)"
    exit 75
  fi
}

# ---------------------------------------------------------------- roles
ht_role_env_name() { local v="${1^^}"; printf 'HERDR_TEAM_MODEL_%s' "${v//[^A-Z0-9_]/_}"; }

# ht_build_roles CHECK_PERSONAS(0|1): role table + renames + overrides -> ROLE_KEYS, R_*
ht_build_roles() {
  local check_personas="${1:-1}"
  ROLE_KEYS=(); declare -gA R_ORIG=() R_PERSONA=() R_MODEL=() R_THINK=() R_TOOLS=() R_TAB=() R_LANE=() R_FROM_RECORD=() R_ADDED=()
  local agents="${HERDR_TEAM_AGENTS_DIR:-$HOME/.pi/agent/agents}" line orig persona model think tools tab lane key envv missing=""
  local ppath over
  local -A origs=() newnames=() want=()
  for line in "${HT_ROLES[@]}"; do
    IFS='|' read -r orig persona model think tools tab lane <<<"$line"
    [ "$orig" != lead ] || die "role table: a role must not be named 'lead' (the lead is not a worker row)"
    origs["$orig"]=1
  done
  for orig in "${SEL_ROLES[@]}"; do
    [ -n "${origs[$orig]:-}" ] || die "--roles: unknown role '$orig' (roles: ${!origs[*]})"
    want["$orig"]=1
  done
  for orig in "${!RENAME[@]}"; do
    [ -n "${origs[$orig]:-}" ] || die "--rename: unknown role '$orig' (roles: ${!origs[*]})"
    [[ "${RENAME[$orig]}" =~ $HT_NAME_RE ]] || die "--rename: bad name '${RENAME[$orig]}'"
    [ "${RENAME[$orig]}" != lead ] || die "--rename: 'lead' is reserved"
  done
  for line in "${HT_ROLES[@]}"; do
    IFS='|' read -r orig persona model think tools tab lane <<<"$line"
    [ "$TABLE_DISABLED" = 1 ] && continue # selected_roles is explicitly empty: only managed record roles exist
    [ "${#SEL_ROLES[@]}" -eq 0 ] || [ -n "${want[$orig]:-}" ] || continue # an unselected role takes part in nothing: no persona check, no rename, no name clash
    key="${RENAME[$orig]:-$orig}"
    [ -z "${newnames[$key]:-}" ] || die "two roles would be named '$key'"
    newnames["$key"]=1
    envv="$(ht_role_env_name "$orig")"
    over=0
    if [ -n "${MODEL_OVR[$key]:-}" ]; then model="${MODEL_OVR[$key]}"; over=1
    elif [ -n "${MODEL_OVR[$orig]:-}" ]; then model="${MODEL_OVR[$orig]}"; over=1
    elif [ -n "${!envv:-}" ]; then model="${!envv}"; over=1; fi
    ppath="$agents/$persona.md"
    if [ "$REC_PRESENT" = 1 ] && [ -n "${REC_KEY[$key]:-}" ]; then
      # B2: a record entry wins over the table for persona, model, thinking and tools (CLI/env model stays explicit)
      R_FROM_RECORD["$key"]=1
      think="${REC_THINK[$key]}"
      case "${REC_ACCESS[$key]:-}" in
        read) tools="$HT_RO_TOOLS" ;;
        write) tools="" ;;
        *) die "record $REC_FILE: invalid access for role '$key'; refusing" ;;
      esac
      if [ "${REC_PROMPT_FROM[$key]}" = persona ]; then
        persona="${REC_PERSONA[$key]}"; ppath="$agents/$persona.md"
      else
        ppath="$HT_TEAMS_DIR/prompts/$key.md"
      fi
      [ "$over" = 1 ] || model="${REC_MODEL[$key]}"
    fi
    [[ "$model" =~ $HT_MODEL_RE ]] || die "bad model '$model' for role '$key' (provider/model, no spaces)"
    [[ "$think" =~ $HT_THINK_RE ]] || die "bad thinking level '$think' for role '$key'"
    [[ "$tools" =~ $HT_TOOLS_RE ]] || die "bad tools list '$tools' for role '$key'"
    [[ "$persona" =~ $HT_NAME_RE ]] || die "bad persona '$persona' for role '$key'"
    [[ "$tab" =~ $HT_NAME_RE ]] || die "bad tab label '$tab' for role '$key'"
    [[ "$agents" =~ $HT_PATH_RE ]] || die "agents dir '$agents' contains characters herdr would have to quote"
    [ -f "$ppath" ] || missing+=" $(basename "$ppath")($key)"
    ROLE_KEYS+=("$key"); R_ORIG["$key"]="$orig"; R_PERSONA["$key"]="$ppath"; R_MODEL["$key"]="$model"
    R_THINK["$key"]="$think"; R_TOOLS["$key"]="$tools"; R_TAB["$key"]="$tab"; R_LANE["$key"]="$lane"
  done
  [ "$check_personas" = 0 ] || [ -z "$missing" ] || die "missing persona files in $agents:$missing"
  # --roles with at most 4 roles (a fresh `up --roles`): all of them share ONE 2x2 tab, whatever the table says
  if [ "$CREW_OK" = 1 ] && [ "${#SEL_ROLES[@]}" -gt 0 ] && [ "${#ROLE_KEYS[@]}" -le 4 ]; then
    for key in "${ROLE_KEYS[@]}"; do R_TAB["$key"]=crew; done
  fi
  local k
  for k in "${!MODEL_OVR[@]}"; do
    [ "${HT_CMD:-}" != relaunch ] || [ "$REC_PRESENT" != 1 ] || [ -z "${REC_KEY[$k]:-}" ] || continue
    [ "$k" = lead ] || [ -n "${origs[$k]:-}" ] || [ -n "${newnames[$k]:-}" ] || die "--model: unknown role '$k'"
  done
  LEAD_MODEL="${MODEL_OVR[lead]:-${HERDR_TEAM_MODEL_LEAD:-$HT_LEAD_MODEL}}"
  [[ "$LEAD_MODEL" =~ $HT_MODEL_RE ]] || die "bad lead model '$LEAD_MODEL'"
  [[ "$HT_LEAD_THINKING" =~ $HT_THINK_RE ]] || die "bad lead thinking"
}

# tabs come from the tab column of the role table: TAB_LABELS[i], TAB_ROLES[i]="key key key" (table order = pane order)
ht_build_tabs() {
  TAB_LABELS=(); TAB_ROLES=()
  local k t i found n
  for k in "${ROLE_KEYS[@]}"; do
    t="${R_TAB[$k]}"; found=-1
    for i in "${!TAB_LABELS[@]}"; do [ "${TAB_LABELS[$i]}" = "$t" ] && found="$i"; done
    if [ "$found" -lt 0 ]; then TAB_LABELS+=("$t"); TAB_ROLES+=("$k"); else TAB_ROLES[found]+=" $k"; fi
  done
  for i in "${!TAB_LABELS[@]}"; do
    n="$(wc -w <<<"${TAB_ROLES[$i]}")"
    [ "$n" -le 4 ] || die "tab '${TAB_LABELS[$i]}' would hold $n roles; at most 4 panes per tab (the web UI streams four terminals)"
  done
}

# ---------------------------------------------------------------- templates
ht_roles_table() {
  printf '| intercom name | lane / ask it for |\n|---|---|\n'
  # shellcheck disable=SC2016 # the backticks are literal markdown in the rendered table, not a command substitution
  printf '| `%s.lead` | the controller; only source of tasks and scope. Decisions, priorities, anything that changes scope or the user'"'"'s goals |\n' "$PREFIX"
  local k
  # shellcheck disable=SC2016 # the backticks are literal markdown in the rendered table, not a command substitution
  for k in "${ROLE_KEYS[@]}"; do printf '| `%s.%s` | %s |\n' "$PREFIX" "$k" "${R_LANE[$k]}"; done
}
ht_names_list() {
  local out="$PREFIX.lead" k
  for k in "${ROLE_KEYS[@]}"; do out+=", $PREFIX.$k"; done
  printf '%s' "$out"
}
ht_render() { # ht_render TEMPLATE -> stdout
  local t; t="$(<"$1")"
  t="${t//'{S}'/$PREFIX}"; t="${t//'{VARIANT}'/$HT_VARIANT}"
  t="${t//'{NAMES}'/$NAMES_LIST}"; t="${t//'{ROLES}'/$ROLES_TABLE}"
  printf '%s\n' "$t"
}
ht_write_atomic() { # ht_write_atomic FILE < content
  local f="$1" tmp; tmp="$(mktemp "$f.XXXXXX")" || die "cannot write in $(dirname "$f")"
  # shellcheck disable=SC2015 # cat/mv failure and the cleanup are meant as one chain: rm and die only run when the write failed
  cat > "$tmp" && mv -fT "$tmp" "$f" || { rm -f "$tmp"; die "cannot write $f"; }
}
# team.md and lead.md are generated: rewritten by every up and relaunch; an agent reads them when it starts, so rule changes reach it at its next relaunch
ht_check_rule_templates() { local t; for t in team.md lead.md; do [ -f "$HT_ROOT/templates/$t" ] || die "missing template $HT_ROOT/templates/$t"; done; }
ht_write_rules() {
  ht_check_rule_templates # before any write: a failed render would install an empty file
  NAMES_LIST="$(ht_names_list)"; ROLES_TABLE="$(ht_roles_table)"
  ht_render "$HT_ROOT/templates/team.md" | ht_write_atomic "$PROTO_FILE"
  ht_render "$HT_ROOT/templates/lead.md" | ht_write_atomic "$COORD/lead.md"
}
# project.md is the project's own file: loaded when it is a real file (a dry run assumes the scaffold would create it)
ht_has_project_rules() { { [ "$DRY" = 1 ] && [ "$NOSCAFFOLD" = 0 ]; } || { [ -f "$COORD/project.md" ] && [ ! -L "$COORD/project.md" ]; }; }
ht_scaffold() {
  mkdir -p "$COORD"
  [ ! -L "$COORD" ] || die "$COORD is a symlink; refusing"
  ht_write_rules
  local gx gd
  if command -v git >/dev/null && gx="$(ht_git -C "$DIR" rev-parse --git-path info/exclude 2>/dev/null)"; then
    case "$gx" in /*) ;; *) gx="$DIR/$gx" ;; esac
    gd="$(readlink -m -- "$(dirname "$gx")")"
    # the exclude FILE may itself be a symlink (>> would follow it and append outside the project): it must be a real file path under the project too
    if [ -L "$gx" ]; then gd="/symlink-refused"; else case "$(readlink -m -- "$gx")/" in "$DIR"/*) ;; *) gd="/outside" ;; esac; fi
    case "$gd/" in
      "$DIR"/*) # DIR is already physical (pwd -P): the git dir lies under the project
        if ! grep -qxF '.herdr-team/' "$gx" 2>/dev/null; then
          mkdir -p "$(dirname "$gx")" && printf '.herdr-team/\n' >> "$gx" && say "exclude .herdr-team/ in $gx"
        fi ;;
      *) say "skip   git exclude: the git dir lies outside the project" ;; # a subdirectory of a repository, or a worktree: never write outside the project
    esac
  fi
  [ "$NOSCAFFOLD" = 1 ] && return 0
  local f
  for f in project.md board.md; do
    if [ -e "$COORD/$f" ] || [ -L "$COORD/$f" ]; then say "keep   $COORD/$f (exists)"; continue; fi
    ht_render "$HT_ROOT/templates/coord/$f" | (set -C; cat > "$COORD/$f") 2>/dev/null && say "create $COORD/$f"
  done
  return 0
}

# ---------------------------------------------------------------- ids from JSON answers (never guessed)
ht_id() { # ht_id JSON JQ-PATH -> prints a validated herdr id
  local v; v="$(jq -r "$2 // empty" <<<"$1" 2>/dev/null)" || return 1
  [[ "$v" =~ $HT_ID_RE ]] || return 1
  printf '%s' "$v"
}
ht_term() { # ht_term JSON JQ-PATH -> prints a validated terminal id
  local v; v="$(jq -r "$2 // empty" <<<"$1" 2>/dev/null)" || return 1
  [[ "$v" =~ $HT_TERM_RE ]] || return 1
  printf '%s' "$v"
}

# ---------------------------------------------------------------- state.json
# Identity of a pane: herdr ids are sequential per session and restart at w1:p1 after a session is deleted and recreated,
# so a pane id alone proves nothing. The terminal id is random per terminal: a recorded pane is OURS only if herdr still
# reports the same terminal id and tab id for it.
ht_pane_ours() { # PANE TERMINAL TAB
  local j; j="$(hd pane get "$1" 2>/dev/null)" || return 1
  [ "$(jq -r '.result.pane.pane_id // ""' <<<"$j")" = "$1" ] && [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$j")" = "$2" ] && [ "$(jq -r '.result.pane.tab_id // ""' <<<"$j")" = "$3" ]
}
ht_pane_ours_strict() { # PANE TERMINAL TAB: 0 ours, 1 other ids or pane_not_found; die when herdr did not answer
  local j term tab pid
  if j="$(hd pane get "$1" 2>/dev/null)"; then
    pid="$(jq -r '.result.pane.pane_id // ""' <<<"$j" 2>/dev/null)" || pid=""
    term="$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" || term=""
    tab="$(jq -r '.result.pane.tab_id // ""' <<<"$j" 2>/dev/null)" || tab=""
    [ -n "$pid" ] && [ -n "$term" ] && [ -n "$tab" ] || die "herdr did not answer for pane $1; refusing to continue"
    [ "$pid" = "$1" ] && [ "$term" = "$2" ] && [ "$tab" = "$3" ]
    return
  fi
  ht_pane_gone "$1" || die "herdr did not answer for pane $1; refusing to continue"
  return 1
}
ht_state_new() {
  local ren='{}' k sel='[]'
  for k in "${!RENAME[@]}"; do ren="$(jq --arg k "$k" --arg v "${RENAME[$k]}" '.[$k] = $v' <<<"$ren")"; done
  for k in "${ROLE_KEYS[@]}"; do sel="$(jq -c --arg o "${R_ORIG[$k]}" '. + [$o]' <<<"$sel")"; done # the ORIGINAL role names, table order
  STATE="$(jq -n --arg v "$HT_VARIANT" --arg s "$SESSION" --arg p "$PREFIX" --arg d "$DIR" --arg w "$WORKSPACE" \
    --arg lp "$LEAD_PANE" --arg lt "$LEAD_TERM" --argjson cs "$([ -n "$CREATE" ] && echo true || echo false)" --arg unit "${UNIT:-}" --argjson ren "$ren" --argjson sel "$sel" \
    '{version:2,variant:$v,session:$s,prefix:$p,dir:$d,workspace:$w,lead_pane:$lp,lead_terminal:$lt,created_session:$cs,unit:$unit,rename:$ren,selected_roles:$sel,tabs:[],panes:[],roles:{}}')"
}
ht_state_save() { [ "$DRY" = 1 ] && return 0; mkdir -p "$COORD"; printf '%s\n' "$STATE" | ht_write_atomic "$STATE_FILE"; }
ht_state_add_tab() { STATE="$(jq --arg l "$1" --arg t "$2" '.tabs = ([.tabs[] | select(.label != $l)] + [{label:$l,tab_id:$t}])' <<<"$STATE")"; }
ht_state_add_pane() { STATE="$(jq --arg p "$1" --arg t "$2" --arg tab "$3" '.panes = ([.panes[] | select(.pane != $p)] + [{pane:$p,terminal:$t,tab_id:$tab}])' <<<"$STATE")"; }
ht_state_set_role() { # key pane tab_id terminal [model]: the model is what `relaunch` reuses; one that fails the pattern is not stored
  local m="${5:-}"; [[ "$m" =~ $HT_MODEL_RE ]] || m=""
  STATE="$(jq --arg k "$1" --arg pane "$2" --arg tid "$3" --arg term "$4" --arg m "$m" '.roles[$k] = ({pane:$pane,tab_id:$tid,terminal:$term} + (if $m == "" then {} else {model:$m} end))' <<<"$STATE")"
}
ht_state_mark_started() { # key: the moment pi is about to be started in this role's pane (epoch ms); never aborts a run (set -euo pipefail is on)
  if [ "$DRY" = 1 ]; then return 0; fi
  local v new
  v="$(date +%s%3N 2>/dev/null)" || return 0
  [[ "$v" =~ ^[0-9]{13}$ ]] || return 0
  new="$(jq --arg k "$1" --argjson v "$v" '.roles[$k].started = $v' <<<"$STATE" 2>/dev/null)" || return 0
  STATE="$new"
  ht_state_save || true
}
ht_state_restore_started() { # KEY OLD-JSON (empty = remove): undo mark_started when the guard refused before any start
  if [ "$DRY" = 1 ]; then return 0; fi
  local new
  if [ -n "$2" ]; then
    new="$(jq --arg k "$1" --argjson v "$2" '.roles[$k].started = $v' <<<"$STATE" 2>/dev/null)" || return 0
  else
    new="$(jq --arg k "$1" 'del(.roles[$k].started)' <<<"$STATE" 2>/dev/null)" || return 0
  fi
  STATE="$new"
  ht_state_save || true
}
# ht_state_selected: S_SELECTED = the original role names the state records, in TABLE order; a state without `selected_roles` (every older
# version-2 state) means the variant's full table. The recorded list is untrusted: an array of 1..16 names, each a role of THIS table, no duplicates.
ht_state_selected() {
  local line orig r n; local -A tab=() got=(); local -a recs=()
  S_SELECTED=(); S_LEGACY9=0
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; tab["$orig"]=1; done
  if jq -e 'has("selected_roles")' >/dev/null 2>&1 <<<"$STATE"; then
    # every element is checked INSIDE jq, whole-string (\\A..\\z: a `$` would stop before a trailing newline): one element holding a line break must not
    # become two names when it is read back line by line
    jq -e '(.selected_roles | type) == "array" and (.selected_roles | length) <= 16
      and all(.selected_roles[]; type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,40}\\z"))' >/dev/null 2>&1 <<<"$STATE" \
      || die "state: selected_roles must be a list of 0 to 16 role names"
    while IFS= read -r r; do recs+=("$r"); done < <(jq -r '.selected_roles[]' <<<"$STATE")
    [ "${#recs[@]}" -eq "$(jq '.selected_roles | length' <<<"$STATE")" ] || die "state: selected_roles has an entry with a line break"
    for r in "${recs[@]}"; do
      [[ "$r" =~ $HT_NAME_RE ]] || die "state: bad entry in selected_roles"
      [ -n "${tab[$r]:-}" ] || die "state: selected role $(q "$r") is not in this script's role table"
      [ -z "${got[$r]:-}" ] || die "state: selected_roles lists $(q "$r") twice"
      got["$r"]=1
    done
    if [ "${#recs[@]}" -eq 0 ]; then
      # lc94-p3a A: table selection may be empty when only managed record members exist
      [ "$REC_PRESENT" = 1 ] || jq -e '.roles == {}' >/dev/null 2>&1 <<<"$STATE" || die "state: selected_roles is empty"
      TABLE_DISABLED=1
    fi
    S_SELECTED_GIVEN=1
  else
    for orig in "${!tab[@]}"; do got["$orig"]=1; done
    # a state from before the `senior` role is a 9-role team: a plain `up` must not try to add a 10th pane to its build tab
    # (S_LEGACY9 makes status/relaunch/down/up use that 9-role selection too, so none of them asks for senior-developer.md)
    if [ -n "${tab[senior]:-}" ] && ! jq -e '.roles | has("senior")' >/dev/null 2>&1 <<<"$STATE"; then unset 'got[senior]'; S_LEGACY9=1; fi
    S_SELECTED_GIVEN=0
  fi
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; [ -z "${got[$orig]:-}" ] || S_SELECTED+=("$orig"); done
  n="${#S_SELECTED[@]}"; { [ "$n" -ge 1 ] || [ "$TABLE_DISABLED" = 1 ]; } || die "state: selected_roles is empty"
}
# ht_effective_selection: what THIS run selects (--roles, else the full table), original names in table order
ht_effective_selection() {
  local line orig; EFF_SELECTED=(); local -A want=() known=()
  [ "$TABLE_DISABLED" = 1 ] && return 0 # selected_roles is explicitly empty: only managed record roles
  if [ "${#SEL_ROLES[@]}" -eq 0 ] && [ "$S_LEGACY9" = 1 ]; then SEL_ROLES=("${S_SELECTED[@]}"); fi # an old 9-role team stays 9 roles
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; known["$orig"]=1; done
  for orig in "${SEL_ROLES[@]}"; do
    [ -n "${known[$orig]:-}" ] || die "--roles: unknown role '$orig' (roles: ${!known[*]})" # the same refusal ht_build_roles gives
    want["$orig"]=1
  done
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; if [ "${#SEL_ROLES[@]}" -eq 0 ] || [ -n "${want[$orig]:-}" ]; then EFF_SELECTED+=("$orig"); fi; done
}

# ht_state_read: reads and validates the header of the state file into STATE; adopts its prefix and renames. 1 = no state file.
ht_state_read() {
  [ -f "$STATE_FILE" ] || return 1
  STATE="$(<"$STATE_FILE")"
  jq -e 'type == "object" and .version == 2 and (.roles | type) == "object" and (.panes | type) == "array" and (.tabs | type) == "array"' >/dev/null 2>&1 <<<"$STATE" \
    || die "$STATE_FILE is not a valid state file (version 2); remove it if it is stale"
  local s v p
  s="$(jq -r '.session | strings' <<<"$STATE")"; v="$(jq -r '.variant | strings' <<<"$STATE")"; p="$(jq -r '.prefix | strings' <<<"$STATE")"
  [ "$s" = "$SESSION" ] || die "$STATE_FILE belongs to session $(q "$s"), not '$SESSION' (use another --dir)"
  [ "$v" = "$HT_VARIANT" ] || die "$STATE_FILE was written by the $(q "$v") variant, this is the $HT_VARIANT script"
  [[ "$p" =~ $HT_NAME_RE ]] || die "state: bad prefix $(q "$p")"
  # the state is untrusted: a recorded prefix is never adopted silently (it names the intercom identities that get typed into panes)
  [ "$p" = "$PREFIX" ] || die "state was created with prefix $(q "$p"), this run uses '$PREFIX': pass --prefix $(q "$p") explicitly (or run 'down' first; an open foreign pane keeps the state file)"
  ht_state_selected
  local sr="" cr="" k v2 sep=$'\x1f'
  while IFS="$sep" read -r k v2; do
    [ -n "$k" ] || continue
    [[ "$k" =~ $HT_NAME_RE && "$v2" =~ $HT_NAME_RE ]] || die "state: bad rename entry $(q "$k")"
    sr+="$k=$v2,"
  done < <(jq -r '(.rename // {}) | to_entries | sort_by(.key)[] | [.key, (.value | tostring)] | join("\u001f")' <<<"$STATE")
  for k in $(printf '%s\n' "${!RENAME[@]}" | sort); do cr+="$k=${RENAME[$k]},"; done
  if [ "${#RENAME[@]}" -eq 0 ]; then
    while IFS="$sep" read -r k v2; do [ -z "$k" ] || RENAME["$k"]="$v2"; done < <(jq -r '(.rename // {}) | to_entries[] | [.key, (.value | tostring)] | join("\u001f")' <<<"$STATE")
  elif [ "$sr" != "$cr" ]; then die "--rename differs from the renames recorded in the state (use the same ones, or run 'down' first; an open foreign pane keeps the state file)"; fi
  return 0
}
# ht_record_add_role KEY: an unknown table key found in record.json runs as a managed member; the
# prompt path is always rebuilt from the validated key (never taken from the record).
ht_record_add_role() {
  local key="$1" rk agents
  for rk in "${ROLE_KEYS[@]}"; do [ "$rk" = "$key" ] && return 0; done
  [[ "${REC_MODEL[$key]:-}" =~ $HT_MODEL_RE ]] || die "record $REC_FILE: bad model for '$key'; refusing"
  [[ "${REC_THINK[$key]:-}" =~ $HT_THINK_RE ]] || die "record $REC_FILE: bad thinking level for '$key'; refusing"
  case "${REC_ACCESS[$key]:-}" in
    read) R_TOOLS["$key"]="$HT_RO_TOOLS" ;;
    write) R_TOOLS["$key"]="" ;;
    *) die "record $REC_FILE: invalid access for '$key'; refusing" ;;
  esac
  ROLE_KEYS+=("$key"); R_ORIG["$key"]="$key"
  local envv model; envv="$(ht_role_env_name "$key")"; model="${MODEL_OVR[$key]:-${!envv:-${REC_MODEL[$key]}}}"
  [[ "$model" =~ $HT_MODEL_RE ]] || die "bad model '$model' for role '$key' (provider/model, no spaces)"
  R_MODEL["$key"]="$model"; R_THINK["$key"]="${REC_THINK[$key]}"
  if [ "${REC_PROMPT_FROM[$key]}" = persona ]; then
    agents="${HERDR_TEAM_AGENTS_DIR:-$HOME/.pi/agent/agents}"
    [[ "$agents" =~ $HT_PATH_RE ]] || die "agents dir contains characters herdr would have to quote; refusing"
    R_PERSONA["$key"]="$agents/${REC_PERSONA[$key]}.md"
  else
    R_PERSONA["$key"]="$HT_TEAMS_DIR/prompts/$key.md"
  fi
  R_TAB["$key"]="${R_TAB[$key]:-managed}"; R_LANE["$key"]="${REC_ROLE[$key]:-managed}"
  R_FROM_RECORD["$key"]=1; R_ADDED["$key"]=1
}
# ht_state_parse: fills S_* and P_* from STATE (roles must be built already); every value is validated, unknown role keys are refused
ht_state_parse() {
  S_KEYS=(); declare -gA S_PANE=() S_TAB=() S_TERM=() S_OTHER=()
  P_PANE=(); P_TERM=(); P_TAB=()
  S_LEAD_PANE="$(jq -r '.lead_pane | strings' <<<"$STATE")"; S_LEAD_TERM="$(jq -r '.lead_terminal | strings' <<<"$STATE")"
  S_WORKSPACE="$(jq -r '.workspace | strings' <<<"$STATE")"
  [ -z "$S_LEAD_PANE" ] || [[ "$S_LEAD_PANE" =~ $HT_ID_RE ]] || die "state: bad lead pane id $(q "$S_LEAD_PANE")"
  [ -z "$S_LEAD_TERM" ] || [[ "$S_LEAD_TERM" =~ $HT_TERM_RE ]] || die "state: bad lead terminal id $(q "$S_LEAD_TERM")"
  [ -z "$S_WORKSPACE" ] || [[ "$S_WORKSPACE" =~ $HT_ID_RE ]] || die "state: bad workspace id $(q "$S_WORKSPACE")"
  local k pane tid term sep=$'\x1f' known
  while IFS="$sep" read -r k pane tid term; do
    [ -n "$k" ] || continue
    [[ "$pane" =~ $HT_ID_RE && "$tid" =~ $HT_ID_RE && "$term" =~ $HT_TERM_RE ]] || die "state: bad ids for role '$k'"
    [[ "$k" =~ $HT_NAME_RE ]] || die "state: bad role key $(q "$k")"
    if [ "$REC_PRESENT" = 1 ] && [ -n "${REC_FOREIGN[$k]:-}" ]; then
      warn "state: role $(q "$k") is a foreign member, not managed by this script; skipping it (kept in state.json)"
      S_OTHER["$k"]="$pane"; continue
    fi
    known=0; local rk; for rk in "${ROLE_KEYS[@]}"; do [ "$rk" = "$k" ] && known=1; done
    if [ "$known" != 1 ]; then
      if [ "$REC_PRESENT" = 1 ] && [ -n "${REC_KEY[$k]:-}" ]; then
        ht_record_add_role "$k"; known=1
      elif [ "$REC_PRESENT" = 1 ]; then
        warn "state: role $(q "$k") is not in this script's role table or the record, so not managed by this script; skipping it (kept in state.json)"
        S_OTHER["$k"]="$pane"; continue
      else
        die "state: role $(q "$k") is not in this script's role table (state files are untrusted; use the same --rename as at 'up')"
      fi
    fi
    S_KEYS+=("$k"); S_PANE["$k"]="$pane"; S_TAB["$k"]="$tid"; S_TERM["$k"]="$term"
  done < <(jq -r '.roles | to_entries[] | [.key, (.value.pane | tostring), (.value.tab_id | tostring), (.value.terminal | tostring)] | join("\u001f")' <<<"$STATE")
  while IFS="$sep" read -r pane term tid; do
    [ -n "$pane" ] || continue
    [[ "$pane" =~ $HT_ID_RE && "$tid" =~ $HT_ID_RE && "$term" =~ $HT_TERM_RE ]] || die "state: bad entry in the pane list"
    P_PANE+=("$pane"); P_TERM+=("$term"); P_TAB+=("$tid")
  done < <(jq -r '.panes[] | [(.pane | tostring), (.terminal | tostring), (.tab_id | tostring)] | join("\u001f")' <<<"$STATE")
  ADOPT_PENDING=()
  if jq -e 'has("adopt_pending")' >/dev/null 2>&1 <<<"$STATE"; then
    jq -e '(.adopt_pending | type) == "array" and (.adopt_pending | length) <= 32
      and all(.adopt_pending[]; type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,40}\\z"))' >/dev/null 2>&1 <<<"$STATE" \
      || die "state: adopt_pending must be a list of role names"
    local pk
    while IFS= read -r pk; do
      [ -n "$pk" ] || continue
      if [ "$pk" = lead ]; then ADOPT_PENDING+=("$pk"); continue; fi
      known=0; for rk in "${S_KEYS[@]}"; do if [ "$rk" = "$pk" ]; then known=1; fi; done
      if [ "$known" = 1 ]; then ADOPT_PENDING+=("$pk"); fi
      :
    done < <(jq -r '.adopt_pending[]' <<<"$STATE")
  fi
}

ht_refuse_unmanaged() { # KEY: a foreign member, or a state role outside table and record, is left alone
  [ -z "${S_OTHER[$1]:-}" ] && [ -z "${REC_FOREIGN[$1]:-}" ] || die "'$(q "$1")' is not managed by this script; nothing was done"
}

# ht_state_prune_stale: stop tracking recorded panes that are not ours any more; warn about those that still exist
ht_state_prune_stale() {
  local i stale=() gone_n=0 id
  for i in "${!P_PANE[@]}"; do
    id="${P_PANE[$i]}"
    if ht_pane_ours_strict "$id" "${P_TERM[$i]}" "${P_TAB[$i]}"; then continue; fi
    if hd pane get "$id" >/dev/null 2>&1; then stale+=("$id"); else gone_n=$((gone_n+1)); fi
    STATE="$(jq --arg p "$id" '.panes |= map(select(.pane != $p))' <<<"$STATE")"
  done
  if [ "${#stale[@]}" -gt 0 ]; then
    warn "recorded panes ${stale[*]} exist but are not the ones 'up' created (the session was restarted or recreated?). They are no longer tracked: old team panes may still be open, close them yourself (herdr --session $SESSION pane close <id>) if they are"
  fi
}

# ---------------------------------------------------------------- agent helpers
ht_agent_running() { # name pane -> 0 when herdr lists an agent of that name in that pane
  local j; j="$(hd agent get "$1" 2>/dev/null)" || return 1
  [ "$(jq -r '.result.agent.pane_id // ""' <<<"$j")" = "$2" ]
}
ht_agent_state() { local j; j="$(hd agent get "$1" 2>/dev/null)" || { printf 'not running'; return 0; }; jq -r '.result.agent.agent_status // "unknown"' <<<"$j"; }
# B22: mirror src/server/editorstate.ts on the visible screen (mawk counts bytes, so cwidth strips UTF-8 continuation bytes).
# A complete bordered overlay with a dialog hint, a select footer below the border, a labelled top rule about full width,
# scrolled rules and any non-blank line between the borders all count as unsent text. No editor found is not empty either.
read -r -d '' HT_EDITOR_AWK <<'AWK' || true
  function cwidth(s, t) { t = s; gsub(/[\200-\277]/, "", t); return length(t) }
  { line[NR] = $0 }
  END {
    start = NR - 199; if (start < 1) start = 1
    for (i = start; i <= NR; i++) {
      if (cwidth(line[i]) > 4096) { print "NO_EDITOR"; exit }
      sub(/[[:space:]]+$/, "", line[i])
    }
    open = 0; hint = 0
    for (i = start; i <= NR; i++) {
      l = line[i]
      # alternations, not classes: mawk matches bytes
      if (!open) { if (l ~ /(╭|┌|╔)(─|═|-)*(╮|┐|╗)/) open = 1; continue }
      if (!hint) {
        tmp = l; n = gsub(/│/, "", tmp)
        if (n >= 2) {
          inside = l
          sub(/^[^│]*│/, "", inside)
          sub(/│[^│]*$/, "", inside)
          low = tolower(inside)
          if (low ~ /^[ \t]*enter: /) hint = 1
          if (low ~ /(^|[^a-z0-9_])esc(ape)?(\/ctrl\+c)?:?[ \t]+(to[ \t]+)?(cancels?|closes?|go back)([^a-z0-9_]|$)/) hint = 1
        }
      }
      if (hint && l ~ /(╰|└|╚)(─|═|-)*(╯|┘|╝)/) { print "DRAFT"; exit }
    }
    bottom = 0
    for (i = NR; i >= start; i--) if (line[i] ~ /^─/) { bottom = i; break }
    if (!bottom) { print "NO_EDITOR"; exit }
    bw = cwidth(line[bottom])
    top = 0
    for (i = bottom - 1; i >= start; i--) {
      l = line[i]
      if (l !~ /^─/) continue
      rest = l; gsub(/─/, "", rest)
      if (cwidth(l) == bw || (l ~ /─$/ && rest != "" && cwidth(l) * 2 >= bw)) { top = i; break }
    }
    if (!top) { print "NO_EDITOR"; exit }
    if (line[top] ~ /(↑|↓) [0-9]+ more/ || line[bottom] ~ /(↑|↓) [0-9]+ more/) { print "DRAFT"; exit }
    for (i = top + 1; i < bottom; i++) if (line[i] != "") { print "DRAFT"; exit }
    for (i = bottom + 1; i <= NR; i++) {
      if (line[i] ~ /(↑|↓)\/[^[:space:]]+[[:space:]]+select([^A-Za-z0-9_]|$)/) { print "DRAFT"; exit }
    }
    for (i = bottom + 1; i <= NR; i++) if (line[i] ~ /^[ \t]*enter submit([ \t]|$)/) { print "DRAFT"; exit }
    print "EMPTY"
  }
AWK
ht_editor_empty() { # PANE -> 0 only for an editor that is visibly there and empty (rules: src/server/editorstate.ts)
  local out body
  out="$(hd pane read "$1" --source visible 2>/dev/null)" || out=""
  body="$(awk "$HT_EDITOR_AWK" <<<"$out")"
  [ "$body" = EMPTY ]
}
ht_editor_guard() { ht_editor_empty "$1" || die "the pane has unsent text in the terminal; not sending anything"; }

# ht_shell_only PANE [TRIES]: 0 only the shell is the only foreground process, 2 another program runs, 1 unreadable.
# A fresh pane's shell may still be running rc files; the normal retry is 20 attempts (about 10 s).
# The rechecks inside ht_shell_empty pass TRIES=1 and refuse on the first bad answer.
ht_shell_only() {
  local pane="$1" tries="${2:-20}" pi i why=1
  [[ "$tries" =~ ^[1-9][0-9]*$ ]] || tries=20
  for ((i = 1; i <= tries; i++)); do
    pi="$(hd pane process-info --pane "$pane" 2>/dev/null)" || { why=1; [ "$i" = "$tries" ] || sleep 0.5; continue; }
    if jq -e '
        (.result.process_info.shell_pid // null) as $s
        | (($s | type) == "number") and ($s > 0)
          and ((.result.process_info.foreground_processes | type) == "array")
          and ((.result.process_info.foreground_processes | length) > 0)
          and all(.result.process_info.foreground_processes[]; .pid == $s)
      ' <<<"$pi" >/dev/null 2>&1; then return 0; fi
    if jq -e '
        (.result.process_info.shell_pid // null) as $s
        | (($s | type) == "number") and ($s > 0)
          and ((.result.process_info.foreground_processes | type) == "array")
          and ((.result.process_info.foreground_processes | length) > 0)
          and all(.result.process_info.foreground_processes[]; (.pid | type) == "number")
          and any(.result.process_info.foreground_processes[]; .pid != $s)
      ' <<<"$pi" >/dev/null 2>&1; then why=2; else why=1; fi
    [ "$i" = "$tries" ] || sleep 0.5
  done
  return "$why"
}
# ht_shell_continuation SCREEN: 0 when the last non-empty line is only a continuation prompt,
# or the line before it ends in a backslash (pending command continuation).
ht_shell_continuation() {
  local screen="$1" last prev re='^(>|quote>|dquote>|cmdsubst>|heredoc>|subst>|for>|while>|if>|case>|select>|until>|function>|then>|else>|elif>|do>)$'
  last="$(grep -v '^[[:space:]]*$' <<<"$screen" | tail -n 1 || true)"
  [ -n "$last" ] || return 1
  prev="$(grep -v '^[[:space:]]*$' <<<"$screen" | tail -n 2 | head -n 1 || true)"
  last="${last#"${last%%[![:space:]]*}"}"
  last="${last%"${last##*[![:space:]]}"}"
  [[ "$last" =~ $re ]] && return 0
  [[ "$prev" =~ \\[[:space:]]*$ ]] && return 0
  return 1
}

# ht_shell_empty PANE: 0 only when the shell is the only foreground process and a ctrl+e + ctrl+u probe
# leaves the settled visible screen unchanged (empty input line). Prompt independent; on a change,
# ctrl+y restores the typed text only when the last non-empty line got shorter, then refuses. Never sends ctrl+c.
# Only the first ht_shell_only call may retry; the rechecks before ctrl+u, ctrl+y and return 0 get one attempt.
# Returns 2 when another foreground program is still running, 1 for typed text, continuation or unreadable pane.
ht_shell_empty() {
  local pane="$1" prev cur i got stable before unchanged=0 same=0 base_last cur_last
  ht_shell_only "$pane" || return $?
  # a fresh pane may still be painting: wait for two agreeing reads, bounded
  prev=""; got=0; stable=0
  for i in 1 2 3 4 5 6; do
    cur="$(hd pane read "$pane" --source visible 2>/dev/null)" || return 1
    if [ "$got" = 1 ] && [ "$cur" = "$prev" ]; then stable=1; break; fi
    prev="$cur"; got=1
    sleep 0.1
  done
  [ "$stable" = 1 ] || return 1
  before="$cur"
  ht_shell_continuation "$before" && return 1
  ht_shell_only "$pane" 1 || return $?
  hd pane send-keys "$pane" ctrl+e >/dev/null 2>&1 || return 1
  hd pane send-keys "$pane" ctrl+u >/dev/null 2>&1 || return 1
  # wait for a redraw; accept unchanged only after about 1 s of equal reads (20 * 0.05 s)
  prev=""; got=0; stable=0; same=0
  for i in $(seq 1 40); do
    cur="$(hd pane read "$pane" --source visible 2>/dev/null)" || return 1
    if [ "$cur" = "$before" ]; then
      if [ "$got" = 1 ] && [ "$cur" = "$prev" ]; then same=$((same+1)); else same=0; fi
      if [ "$same" -ge 20 ]; then unchanged=1; break; fi
    else
      same=0
      if [ "$got" = 1 ] && [ "$cur" = "$prev" ]; then stable=1; break; fi
    fi
    prev="$cur"; got=1
    sleep 0.05
  done
  if [ "$unchanged" = 1 ]; then
    ht_shell_only "$pane" 1 || return $?
    return 0
  fi
  [ "$stable" = 1 ] || return 1
  ht_shell_only "$pane" 1 || return $?
  base_last="$(grep -v '^[[:space:]]*$' <<<"$before" | tail -n 1 || true)"
  cur_last="$(grep -v '^[[:space:]]*$' <<<"$cur" | tail -n 1 || true)"
  base_lines="$(grep -cv '^[[:space:]]*$' <<<"$before" || true)"
  cur_lines="$(grep -cv '^[[:space:]]*$' <<<"$cur" || true)"
  # a clock or late status change on an empty prompt must not paste old killed text into it;
  # a wrapped typed line shrinks the line count even when its short tail was shorter than the prompt
  if [ "${#cur_last}" -lt "${#base_last}" ] || [ "${cur_lines:-0}" -lt "${base_lines:-0}" ]; then
    hd pane send-keys "$pane" ctrl+y >/dev/null 2>&1 || true
  fi
  return 1
}

# ht_close_guard PANE TERM TAB: 0 only when the pane is still ours and its shell is the only foreground process.
# Sets HT_CLOSE_REASON on refusal; the caller keeps the pane and its state entry.
HT_CLOSE_REASON=""
ht_close_guard() {
  local pane="$1" term="$2" tab="$3" shell_rc=0
  HT_CLOSE_REASON=""
  if ! ht_pane_ours "$pane" "$term" "$tab"; then
    HT_CLOSE_REASON="pane $pane is not the one 'up' created (moved or the id was reused)"
    return 1
  fi
  ht_shell_only "$pane" || shell_rc=$?
  if [ "$shell_rc" = 2 ]; then
    HT_CLOSE_REASON="a program is still running in the pane $pane"
    return 1
  fi
  if [ "$shell_rc" != 0 ]; then
    HT_CLOSE_REASON="herdr could not say what runs in the pane $pane"
    return 1
  fi
  if ! ht_pane_ours "$pane" "$term" "$tab"; then
    HT_CLOSE_REASON="pane $pane is not the one 'up' created (moved or the id was reused)"
    return 1
  fi
  return 0
}

# ht_model_args REF -> MODEL_ARGS: the ref's provider goes to pi as its own flag (split at the FIRST slash), so pi never
# sends the id to another provider. A ref without a slash stays a bare --model. State and record keep the joined ref.
ht_model_args() {
  if [[ "$1" == */?* ]]; then MODEL_ARGS=(--provider "${1%%/*}" --model "${1#*/}"); else MODEL_ARGS=(--model "$1"); fi
}

# [lc130] providers this run's pi did not know. Starting another role of one only costs herdr's full wait again.
declare -gA HT_NOPROV=()
ht_noprov_say() { say "FAIL  $1: pi does not know the provider $2 (install its package or choose another model)${3:+ (conversation: $3)}"; }
# how often pi's error for PROVIDER is on the pane's screen; all blanks and line breaks removed (the pane wraps it)
ht_noprov_count() { # PANE PROVIDER
  local text want="Unknownprovider\"$2\"" n=0
  text="$(hd pane read "$1" --source visible 2>/dev/null | tr -d '[:space:]')" || text=""
  while [[ "$text" == *"$want"* ]]; do text="${text#*"$want"}"; n=$((n+1)); done
  printf '%s' "$n"
}
# ht_noprov_new PANE PROVIDER COUNT-BEFORE: true (and remembered) when pi printed the error since the count was
# taken; an old one still on the screen does not count
ht_noprov_new() {
  [ -n "$2" ] && [ "$(ht_noprov_count "$1" "$2")" -gt "$3" ] || return 1
  HT_NOPROV["$2"]=1
}
# the provider MODEL_ARGS names, empty for a bare --model
ht_args_provider() { [ "${MODEL_ARGS[0]}" != --provider ] || printf '%s' "${MODEL_ARGS[1]}"; }

# ht_start_agent KEY PANE MODEL THINKING TOOLS PERSONA INTERCOM-NAME [SESSION-FILE]
# 0 started, 1 pi did not start, 2 not started and the reason is already said
ht_start_agent() {
  local key="$1" pane="$2" model="$3" think="$4" tools="$5" persona="$6" name="$7" keep="${8:-}" eterm="${9:-}" etab="${10:-}" try empty_rc msg
  ht_model_args "$model"
  local prov before=0; prov="$(ht_args_provider)"
  local a=("${MODEL_ARGS[@]}" --thinking "$think" --name "$name" --append-system-prompt "$persona" --append-system-prompt "$PROTO_FILE")
  if ht_has_project_rules; then a+=(--append-system-prompt "$COORD/project.md"); fi
  [ -z "$tools" ] || a+=(--tools "$tools")
  [ -z "$keep" ] || a=(--session "$keep" "${a[@]}")
  if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" agent start "$key" --kind pi --pane "$pane" --timeout 90000 -- "${a[@]}"; return 0; fi
  if [ -n "$prov" ] && [ -n "${HT_NOPROV[$prov]:-}" ]; then ht_noprov_say "$key" "$prov" "$keep"; return 2; fi
  for try in 1 2; do
    if [ -z "$eterm" ] || [ -z "$etab" ] || ! ht_pane_ours "$pane" "$eterm" "$etab"; then
      say "FAIL  $key: $pane is not the pane 'up' created (gone, or the id was reused); not sending anything"
      return 2
    fi
    empty_rc=0
    ht_shell_empty "$pane" || empty_rc=$?
    if [ "$empty_rc" != 0 ]; then
      if [ "$empty_rc" = 2 ]; then msg="a program is still running in the pane"
      else msg="the pane has unsent text in the terminal"; fi
      if [ -n "$keep" ]; then say "FAIL  $key: $msg; not sending anything (conversation: $keep)"
      else say "FAIL  $key: $msg; not sending anything"; fi
      return 2
    fi
    [ -z "$prov" ] || before="$(ht_noprov_count "$pane" "$prov")"
    if hd agent start "$key" --kind pi --pane "$pane" --timeout 90000 -- "${a[@]}" >/dev/null 2>&1; then return 0; fi
    ht_agent_running "$key" "$pane" && return 0 # pi came up late: do not type 'pi' into a running pi
    if ht_noprov_new "$pane" "$prov" "$before"; then ht_noprov_say "$key" "$prov" "$keep"; return 2; fi
    [ "$try" = 1 ] && sleep 3
  done
  return 1
}

# ht_wait_exit PANE NAME: pi quit = (agent gone from herdr) and ("To resume this session" or a shell prompt line), or gone for 3 s; up to 40 s
ht_wait_exit() {
  local pane="$1" name="$2" i gone_n=0 gone out last re='[$#%>❯»] *$'
  for i in $(seq 1 40); do
    sleep 1
    out="$(hd pane read "$pane" --source visible --lines 8 2>/dev/null || true)"
    gone=0; ! ht_agent_gone "$name" || gone=1
    if [ "$gone" = 1 ]; then gone_n=$((gone_n+1)); else gone_n=0; fi
    last="$(grep -v '^[[:space:]]*$' <<<"$out" | tail -n 1 || true)"
    if [ "$gone" = 1 ] && { grep -q 'To resume this session' <<<"$out" || [[ "$last" =~ $re ]]; }; then sleep 1; return 0; fi
    if [ "$gone_n" -ge 3 ]; then sleep 1; return 0; fi
  done
  return 1
}

# ---------------------------------------------------------------- session creation (like herdr-webui does it)
ht_created_fail() { # the server may already run: say how to stop it, then die
  [ "$DRY" = 1 ] || {
    say "the herdr session '$SESSION' was started and is still running (stop it with: herdr session stop $SESSION$([ -n "$UNIT" ] && echo "   or: systemctl --user stop $UNIT.service"))" >&2
  }
  die "$1"
}
ht_create_session() {
  local j
  j="$(hg session list --json 2>/dev/null)" || die "cannot list herdr sessions"
  jq -e --arg n "$SESSION" '[.sessions[]? | select(.name == $n)] | length == 0' >/dev/null 2>&1 <<<"$j" \
    || die "a herdr session named '$SESSION' already exists; --create-session never touches existing sessions"
  UNIT="herdr-team-$SESSION"
  local env_unset="HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV"
  local sd=(systemd-run --user --collect --quiet "--unit=$UNIT" --property=Type=simple --property=KillMode=control-group
    --property=TimeoutStopSec=15s --property=StandardOutput=null "--property=UnsetEnvironment=$env_unset"
    "--setenv=PATH=$PATH" --setenv=HOME)
  [ -z "${LANG:-}" ] || sd+=(--setenv=LANG)
  [ -z "${XDG_CONFIG_HOME:-}" ] || sd+=("--setenv=XDG_CONFIG_HOME=$XDG_CONFIG_HOME")
  sd+=(-- "$HERDR" --session "$SESSION" server)
  if [ "$DRY" = 1 ]; then
    plan_line "${sd[@]}"
    say "# (if systemd-run is unusable the server is started with: setsid nohup $HERDR --session $SESSION server; an already loaded unit $UNIT.service is an error)"
    plan_line herdr --session "$SESSION" workspace create --cwd "$DIR" --label "$SESSION" --no-focus
    WORKSPACE="<workspace>"; LEAD_PANE="<pane:lead>"; LEAD_TERM="<terminal:lead>"
    return 0
  fi
  if command -v systemctl >/dev/null && [ -n "$(systemctl --user list-units --all --no-legend "$UNIT.service" 2>/dev/null)" ]; then
    UNIT=""; die "a systemd unit herdr-team-$SESSION.service is already loaded; refusing to start a second server (stop it first: systemctl --user stop herdr-team-$SESSION.service)"
  fi
  local started=0
  if command -v systemd-run >/dev/null; then
    if env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV "${sd[@]}" >/dev/null 2>&1 9>&- 3>&-; then started=1; fi
  fi
  if [ "$started" = 0 ]; then
    UNIT=""
    env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV \
      setsid nohup "$HERDR" --session "$SESSION" server >/dev/null 2>&1 9>&- 3>&- &
    warn "systemd-run not usable; started the server with setsid nohup (stop it with: herdr session stop $SESSION)"
  fi
  local i
  for i in $(seq 1 40); do
    j="$(hd status --json 2>/dev/null || true)"
    jq -e '.server.running == true' >/dev/null 2>&1 <<<"$j" && break
    sleep 0.5
  done
  jq -e '.server.running == true' >/dev/null 2>&1 <<<"$j" || ht_created_fail "the herdr server for '$SESSION' did not come up in 20 s"
  j="$(hd workspace create --cwd "$DIR" --label "$SESSION" --no-focus)" || ht_created_fail "workspace create failed"
  WORKSPACE="$(ht_id "$j" '.result.workspace.workspace_id')" || ht_created_fail "no workspace id in the workspace create answer"
  LEAD_PANE="$(ht_id "$j" '.result.root_pane.pane_id')" || ht_created_fail "no root pane id in the workspace create answer"
  LEAD_TERM="$(ht_term "$j" '.result.root_pane.terminal_id')" || ht_created_fail "no terminal id in the workspace create answer"
}

# ---------------------------------------------------------------- tab layout
# ht_split PANE DIRECTION LABEL N TAB -> NEW_PANE, NEW_TERM; the pane is recorded in the state at once (an orphan can be closed by 'down')
ht_split() {
  local j; j="$(hd_mut pane split "$1" --direction "$2" --no-focus)" || return 1
  if [ "$DRY" = 1 ]; then NEW_PANE="<pane:$3:$4>"; NEW_TERM="<terminal:$3:$4>"; return 0; fi
  NEW_PANE="$(ht_id "$j" '.result.pane.pane_id')" || return 1
  NEW_TERM="$(ht_term "$j" '.result.pane.terminal_id')" || return 1
  ht_state_add_pane "$NEW_PANE" "$NEW_TERM" "$5"; ht_state_save
}
# ht_make_tab INDEX -> TAB_ID, PANES[], TERMS[] (left tall / right stacked for 3; 2x2 for 4)
ht_make_tab() {
  local label="${TAB_LABELS[$1]}" keys j root rterm n
  read -r -a keys <<<"${TAB_ROLES[$1]}"; n="${#keys[@]}"
  j="$(hd_mut tab create --workspace "$WORKSPACE" --cwd "$DIR" --label "$label" --no-focus)" || return 1
  if [ "$DRY" = 1 ]; then TAB_ID="<tab:$label>"; root="<pane:$label:1>"; rterm="<terminal:$label:1>"
  else
    TAB_ID="$(ht_id "$j" '.result.tab.tab_id')" || return 1
    root="$(ht_id "$j" '.result.root_pane.pane_id')" || return 1
    rterm="$(ht_term "$j" '.result.root_pane.terminal_id')" || return 1
    ht_state_add_tab "$label" "$TAB_ID"; ht_state_add_pane "$root" "$rterm" "$TAB_ID"; ht_state_save
  fi
  PANES=("$root"); TERMS=("$rterm")
  [ "$n" -ge 2 ] || return 0
  local p1 t1
  ht_split "$root" right "$label" 2 "$TAB_ID" || return 1; p1="$NEW_PANE"; t1="$NEW_TERM"; PANES+=("$p1"); TERMS+=("$t1")
  [ "$n" -ge 3 ] || return 0
  if [ "$n" -eq 3 ]; then ht_split "$p1" down "$label" 3 "$TAB_ID" || return 1; PANES+=("$NEW_PANE"); TERMS+=("$NEW_TERM"); return 0; fi
  ht_split "$root" down "$label" 3 "$TAB_ID" || return 1; PANES+=("$NEW_PANE"); TERMS+=("$NEW_TERM")
  ht_split "$p1" down "$label" 4 "$TAB_ID" || return 1; PANES+=("$NEW_PANE"); TERMS+=("$NEW_TERM")
}

# ---------------------------------------------------------------- up
ht_up() {
  ht_find_tools; ht_check_pi
  UNIT=""; WORKSPACE=""; LEAD_PANE=""; LEAD_CWD=""; LEAD_TERM=""
  exec 3>&1
  [ -n "$CREATE" ] || { ht_require_running; ht_lead_pane; }
  ht_resolve_dir
  ht_lock_take
  local had_state=0; declare -gA S_OTHER=()
  if ht_state_read; then had_state=1; fi
  [ "$had_state" = 0 ] || [ -z "$CREATE" ] || die "$STATE_FILE already exists for session '$SESSION': use 'down' first or another --dir (an open foreign pane keeps the state file)"
  if [ "$had_state" = 1 ]; then # a different team than the recorded one is never built over it: checked BEFORE the persona check, so the clear message wins
    ht_effective_selection
    local rec eff; rec="$(IFS=,; printf '%s' "${S_SELECTED[*]}")"; eff="$(IFS=,; printf '%s' "${EFF_SELECTED[*]}")"
    [ "$rec" = "$eff" ] || die "state records the team ($rec); this run selects ($eff): run 'down' first (an open foreign pane keeps the state file)"
  fi
  ht_build_roles 1; ht_build_tabs
  NAMES_LIST="$(ht_names_list)"; ROLES_TABLE="$(ht_roles_table)"
  ht_check_rule_templates
  if [ "$had_state" = 1 ]; then ht_state_parse; fi

  if [ -n "$CREATE" ]; then
    ht_create_session
  elif [ -z "$WORKSPACE" ]; then
    local j; j="$(hd workspace list 2>/dev/null)" || die "cannot list workspaces of '$SESSION'"
    WORKSPACE="$(jq -r '[.result.workspaces[]? | select(.focused == true)][0].workspace_id // .result.workspaces[0].workspace_id // empty' <<<"$j")"
    [[ "$WORKSPACE" =~ $HT_ID_RE ]] || die "session '$SESSION' has no workspace; use --create-session or create one in herdr first"
  fi

  # the lead is the pane this runs in, and only if an agent (the lead pi) runs there
  if [ -z "$CREATE" ] && [ -n "$LEAD_PANE" ] && ! ht_agent_pane_has_agent "$LEAD_PANE"; then
    warn "no agent runs in this pane ($LEAD_PANE): it is not recorded as the lead, so lead-alias will not work until 'up' runs from the lead pi's own pane (its bash tool)"
    LEAD_PANE=""; LEAD_TERM=""
  fi
  if [ "$had_state" = 1 ]; then
    say "state:  $STATE_FILE exists, running roles are skipped"
    ht_state_prune_stale
    if [ -z "$CREATE" ] && [ -n "$LEAD_PANE" ] && [ -n "$LEAD_TERM" ] && { [ -z "$S_LEAD_PANE" ] || [ "$S_LEAD_PANE" = "$LEAD_PANE" ]; }; then
      STATE="$(jq --arg lp "$LEAD_PANE" --arg lt "$LEAD_TERM" '.lead_pane=$lp | .lead_terminal=$lt' <<<"$STATE")"; S_LEAD_PANE="$LEAD_PANE"; S_LEAD_TERM="$LEAD_TERM"
    fi
  else ht_state_new; fi
  if [ "$DRY" = 1 ]; then
    say "PLAN  scaffold $COORD: $PROTO_FILE$([ "$NOSCAFFOLD" = 1 ] || echo ", project.md, board.md"), lead.md, state.json"
  else
    ht_scaffold; ht_state_save
  fi

  local failed=0 ok_n=0 skip_n=0 i k idx pane have
  if [ -n "$CREATE" ]; then
    ht_model_args "$LEAD_MODEL"
    local la=(--name "$PREFIX.lead" "${MODEL_ARGS[@]}" --thinking "$HT_LEAD_THINKING")
    la+=(--append-system-prompt "$PROTO_FILE" --append-system-prompt "$COORD/lead.md")
    if ht_has_project_rules; then la+=(--append-system-prompt "$COORD/project.md"); fi
    local lprov lbefore=0; lprov="$(ht_args_provider)"
    if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" agent start lead --kind pi --pane "$LEAD_PANE" --timeout 90000 -- "${la[@]}"
    else
      [ -z "$lprov" ] || lbefore="$(ht_noprov_count "$LEAD_PANE" "$lprov")"
      if hd agent start lead --kind pi --pane "$LEAD_PANE" --timeout 90000 -- "${la[@]}" >/dev/null 2>&1; then say "OK    lead ($LEAD_PANE) $LEAD_MODEL"
      else
        if ht_noprov_new "$LEAD_PANE" "$lprov" "$lbefore"; then ht_noprov_say lead "$lprov"; else say "FAIL  lead: could not start pi in $LEAD_PANE"; fi
        failed=$((failed+1))
      fi
    fi
    if [ "$DRY" = 0 ]; then
      STATE="$(jq --arg w "$WORKSPACE" --arg lp "$LEAD_PANE" --arg lt "$LEAD_TERM" --arg u "$UNIT" '.workspace=$w|.lead_pane=$lp|.lead_terminal=$lt|.unit=$u' <<<"$STATE")"; ht_state_save
    fi
  fi

  for i in "${!TAB_LABELS[@]}"; do
    local keys fresh=0 mine=(); read -r -a keys <<<"${TAB_ROLES[$i]}"
    for k in "${keys[@]}"; do
      if [ -n "${S_OTHER[$k]:-}" ]; then say "SKIP  $k: not managed by this script"; skip_n=$((skip_n+1)); else mine+=("$k"); fi
    done
    [ "${#mine[@]}" -gt 0 ] || continue
    keys=("${mine[@]}"); TAB_ROLES[i]="${mine[*]}"
    local -A OURS=()
    have=0
    for k in "${keys[@]}"; do
      if [ "$had_state" = 1 ] && [ -n "${S_PANE[$k]:-}" ] && ht_pane_ours_strict "${S_PANE[$k]}" "${S_TERM[$k]}" "${S_TAB[$k]}"; then OURS["$k"]=1; have=$((have+1)); fi
    done
    PANES=()
    if [ "$have" = 0 ]; then
      fresh=1
      if ! ht_make_tab "$i"; then
        say "FAIL  tab ${TAB_LABELS[$i]}: could not create the tab/panes (panes created so far are recorded: 'down' closes them)"; failed=$((failed+${#keys[@]})); continue
      fi
      for idx in "${!keys[@]}"; do
        ht_state_set_role "${keys[$idx]}" "${PANES[$idx]}" "$TAB_ID" "${TERMS[$idx]}" "${R_MODEL[${keys[$idx]}]}"
      done
      ht_state_save
    else
      for k in "${keys[@]}"; do if [ -n "${OURS[$k]:-}" ]; then PANES+=("${S_PANE[$k]}"); else PANES+=(""); fi; done
    fi
    for idx in "${!keys[@]}"; do
      k="${keys[$idx]}"; pane="${PANES[$idx]}"
      if [ -z "$pane" ]; then
        say "FAIL  $k: its pane is not the one 'up' created (gone, or the id was reused); run 'down' and 'up' again"; failed=$((failed+1)); continue
      fi
      if [ "$fresh" = 0 ] && ht_agent_running "$k" "$pane"; then say "SKIP  $k ($pane): already running"; skip_n=$((skip_n+1)); continue; fi
      if [ "$fresh" = 0 ] && ht_agent_pane_has_agent "$pane"; then
        say "FAIL  $k: another agent already runs in $pane; not typing into it (quit it, or run 'down' and 'up' again)"; failed=$((failed+1)); continue
      fi
      local eterm etab old_started="" start_rc=0
      if [ "$fresh" = 1 ]; then eterm="${TERMS[$idx]:-}"; etab="$TAB_ID"; else eterm="${S_TERM[$k]:-}"; etab="${S_TAB[$k]:-}"; fi
      old_started="$(jq -c --arg k "$k" '.roles[$k].started // empty' <<<"$STATE" 2>/dev/null || true)"
      ht_state_mark_started "$k"
      ht_start_agent "$k" "$pane" "${R_MODEL[$k]}" "${R_THINK[$k]}" "${R_TOOLS[$k]}" "${R_PERSONA[$k]}" "$PREFIX.$k" "" "$eterm" "$etab" || start_rc=$?
      if [ "$start_rc" = 0 ]; then
        [ "$DRY" = 1 ] || say "OK    $k ($pane) ${R_MODEL[$k]} -> $PREFIX.$k"
        ok_n=$((ok_n+1))
      else
        if [ "$start_rc" = 2 ]; then ht_state_restore_started "$k" "$old_started"; else say "FAIL  $k: pi did not start in $pane"; fi
        failed=$((failed+1))
      fi
    done
  done

  say ""
  if [ "$DRY" = 1 ]; then ht_names_summary; say "(dry run: nothing was changed)"; return 0; fi
  ht_state_parse
  ht_print_table
  say ""
  say "started $ok_n, skipped $skip_n, failed $failed"
  say "intercom names: $NAMES_LIST"
  say "next: the lead reads $COORD/lead.md, fills $COORD/project.md, then dispatches with intercom send to $PREFIX.<role>."
  if [ -z "$CREATE" ]; then say "      name the lead pi for intercom: $(basename "$0") lead-alias --session $SESSION   (or type /alias $PREFIX.lead in the lead)"
  else say "      the session keeps running after 'down'; stop it with: herdr session stop $SESSION"; fi
  [ "$failed" = 0 ]
}

# ht_roles_json: the role catalogue as ONE JSON object on stdout: {"roles":[{key,persona,model,thinking,tab,lane,available}],"lead":{"model"}} in table order.
# `available` = the persona file exists (a missing one is false, never an error). No herdr call, no session, nothing else is printed.
ht_roles_json() {
  command -v jq >/dev/null || die "jq not found on PATH"
  ht_build_roles 0
  local k persona out='[]' av acc
  for k in "${ROLE_KEYS[@]}"; do
    persona="${R_PERSONA[$k]##*/}"; persona="${persona%.md}"
    if [ -f "${R_PERSONA[$k]}" ]; then av=true; else av=false; fi
    if [ "${R_TOOLS[$k]}" = "$HT_RO_TOOLS" ]; then acc="read"; else acc="write"; fi
    out="$(jq -c --arg k "$k" --arg p "$persona" --arg m "${R_MODEL[$k]}" --arg t "${R_THINK[$k]}" --arg tab "${R_TAB[$k]}" --arg l "${R_LANE[$k]}" --argjson a "$av" --arg ac "$acc" \
      '. + [{key:$k,persona:$p,model:$m,thinking:$t,tab:$tab,lane:$l,available:$a,access:$ac}]' <<<"$out")" || die "cannot build the role catalogue"
  done
  jq -cn --argjson r "$out" --arg lm "$LEAD_MODEL" '{roles:$r,lead:{model:$lm}}'
}

ht_names_summary() {
  local k; say "roles (name -> persona, model):"
  for k in "${ROLE_KEYS[@]}"; do printf '  %-10s %s.%-10s %-34s %s\n' "$k" "$PREFIX" "$k" "${R_MODEL[$k]}" "${R_PERSONA[$k]##*/}"; done
}

# ---------------------------------------------------------------- adopt (lc94-p3a B)
# True when NO recorded terminal id exists in the session any more (the herdr restart sign).
# One mismatch stays "stale pane" as today; only a full change is adopted.
ht_recorded_terminals_gone() {
  local -A seenp=() terms=() i k j t p
  for k in "${S_KEYS[@]}"; do seenp["${S_PANE[$k]}"]=1; terms["${S_TERM[$k]}"]=1; done
  for i in "${!P_PANE[@]}"; do seenp["${P_PANE[$i]}"]=1; terms["${P_TERM[$i]}"]=1; done
  if [ -n "${S_LEAD_PANE:-}" ]; then seenp["$S_LEAD_PANE"]=1; [ -z "${S_LEAD_TERM:-}" ] || terms["$S_LEAD_TERM"]=1; fi
  for p in "${!seenp[@]}"; do
    j="$(hd pane get "$p" 2>/dev/null)" || { ht_pane_gone "$p" && continue; return 1; }
    t="$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" || t=""
    if [ -n "$t" ] && [ -n "${terms[$t]:-}" ]; then return 1; fi
  done
  return 0
}

# One line per role; changes only terminal ids in state.json; prints PLAN lines in a dry run.
# Full restart (no recorded terminal left) checks every role and stores the skipped keys in state.adopt_pending;
# while adopt_pending is non-empty, later commands retry exactly those keys and remove each one it adopts.
ht_adopt_run() {
  local full=0
  if ht_recorded_terminals_gone; then full=1; fi
  if [ "$full" = 0 ] && [ "${#ADOPT_PENDING[@]}" -eq 0 ]; then return 0; fi
  local AGENTS j k pane tab cur_pane cur_tab cur_cwd cur_term alist acount aname sfile aval
  local lpane lead_reason="" lead_term="" lead_ok=0 session_confirmed=0 any=0 i p
  local -A r_reason=() r_cand=() r_term=() pending_set=() adopted_set=() r_drop=()
  local -a skipped=() pending_out=()
  AGENTS="$(hd agent list 2>/dev/null || echo '{}')"
  if [ "$full" = 0 ]; then
    for p in "${ADOPT_PENDING[@]}"; do pending_set["$p"]=1; done
  fi
  # B5: only a member (never the lead) matched by herdr name AND its recorded session file confirms an agent-less pane.
  for k in "${S_KEYS[@]}"; do
    sfile="${REC_SESSION_FILE[$k]:-}"; [ -n "$sfile" ] || continue
    aval="$(jq -r --arg p "${S_PANE[$k]}" --arg n "$k" '[.result.agents[]? | select(.pane_id == $p and .name == $n)][0] | if . == null then "" elif (.agent_session | type) == "object" and .agent_session.kind == "path" and (.agent_session.value | type) == "string" then .agent_session.value else "" end' <<<"$AGENTS" 2>/dev/null)" || aval=""
    [ "$aval" = "$sfile" ] && session_confirmed=1
  done
  for k in "${S_KEYS[@]}"; do
    if [ "$full" = 0 ] && [ -z "${pending_set[$k]:-}" ]; then continue; fi
    pane="${S_PANE[$k]}"; tab="${S_TAB[$k]}"
    if ! j="$(hd pane get "$pane" 2>/dev/null)"; then
      if ht_pane_gone "$pane"; then r_reason["$k"]="pane $pane is gone"; else r_reason["$k"]="herdr did not answer for pane $pane"; fi
      continue
    fi
    cur_pane="$(jq -r '.result.pane.pane_id // ""' <<<"$j" 2>/dev/null)" || cur_pane=""
    cur_tab="$(jq -r '.result.pane.tab_id // ""' <<<"$j" 2>/dev/null)" || cur_tab=""
    cur_cwd="$(jq -r '.result.pane.cwd // ""' <<<"$j" 2>/dev/null)" || cur_cwd=""
    cur_term="$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" || cur_term=""
    if [ "$cur_pane" != "$pane" ]; then r_reason["$k"]="not the recorded pane"; continue; fi
    if [ "$cur_tab" != "$tab" ]; then r_reason["$k"]="pane moved to another tab"; r_drop["$k"]=1; continue; fi
    if [ "$cur_cwd" != "$DIR" ]; then r_reason["$k"]="cwd is not the project dir"; continue; fi
    [[ "$cur_term" =~ $HT_TERM_RE ]] || { r_reason["$k"]="bad terminal id"; continue; }
    alist="$(jq -c --arg p "$pane" '[.result.agents[]? | select(.pane_id == $p)]' <<<"$AGENTS" 2>/dev/null)" || alist='[]'
    acount="$(jq 'length' <<<"$alist" 2>/dev/null)" || acount=0
    if [ "$acount" -gt 1 ]; then r_reason["$k"]="more than one agent in the pane"; continue; fi
    if [ "$acount" = 1 ]; then
      aname="$(jq -r '.[0].name // ""' <<<"$alist" 2>/dev/null)" || aname=""
      if [ "$aname" != "$k" ]; then r_reason["$k"]="another agent runs there"; continue; fi
      r_cand["$k"]=named; r_term["$k"]="$cur_term"
    else
      r_cand["$k"]=agentless; r_term["$k"]="$cur_term"
    fi
  done
  if [ -n "${S_LEAD_PANE:-}" ] && { [ "$full" = 1 ] || [ -n "${pending_set[lead]:-}" ]; }; then
    lpane="$S_LEAD_PANE"
    if ! j="$(hd pane get "$lpane" 2>/dev/null)"; then
      if ht_pane_gone "$lpane"; then lead_reason="pane $lpane is gone"; else lead_reason="herdr did not answer for pane $lpane"; fi
    else
      cur_pane="$(jq -r '.result.pane.pane_id // ""' <<<"$j" 2>/dev/null)" || cur_pane=""
      cur_cwd="$(jq -r '.result.pane.cwd // ""' <<<"$j" 2>/dev/null)" || cur_cwd=""
      cur_term="$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" || cur_term=""
      if [ "$cur_pane" != "$lpane" ]; then lead_reason="not the recorded pane"
      elif [ "$cur_cwd" != "$DIR" ]; then lead_reason="cwd is not the project dir"
      elif ! [[ "$cur_term" =~ $HT_TERM_RE ]]; then lead_reason="bad terminal id"
      else
        alist="$(jq -c --arg p "$lpane" '[.result.agents[]? | select(.pane_id == $p)]' <<<"$AGENTS" 2>/dev/null)" || alist='[]'
        acount="$(jq 'length' <<<"$alist" 2>/dev/null)" || acount=0
        if [ "$acount" != 1 ]; then lead_reason="no single agent in the lead pane"
        else
          aname="$(jq -r '.[0].name // ""' <<<"$alist" 2>/dev/null)" || aname=""
          aval="$(jq -r '.[0] | if (.agent_session | type) == "object" and .agent_session.kind == "path" and (.agent_session.value | type) == "string" then .agent_session.value else "" end' <<<"$alist" 2>/dev/null)" || aval=""
          if [ "$aname" = "lead" ] || { [ -n "$REC_LEAD_SESSION_FILE" ] && [ "$aval" = "$REC_LEAD_SESSION_FILE" ]; }; then
            lead_ok=1; lead_term="$cur_term"
          else
            lead_reason="not the recorded lead"
          fi
        fi
      fi
    fi
  fi
  for k in "${S_KEYS[@]}"; do
    if [ "$full" = 0 ] && [ -z "${pending_set[$k]:-}" ]; then continue; fi
    if [ -n "${r_reason[$k]:-}" ]; then
      say "SKIP  $k: ${r_reason[$k]}"
      [ "$full" = 0 ] || [ -n "${r_drop[$k]:-}" ] || skipped+=("$k")
      continue
    fi
    if [ "${r_cand[$k]}" = agentless ] && [ "$session_confirmed" != 1 ]; then
      say "SKIP  $k: no agent and no other member confirmed by herdr name and session file"
      [ "$full" = 0 ] || skipped+=("$k")
      continue
    fi
    if [ "$DRY" = 1 ]; then say "PLAN  adopt $k ${S_PANE[$k]} ${r_term[$k]}"
    else say "ADOPT $k ${S_PANE[$k]} ${r_term[$k]}"; fi
    if [ "$DRY" = 0 ]; then
      STATE="$(jq --arg k "$k" --arg p "${S_PANE[$k]}" --arg t "${r_term[$k]}" '.roles[$k].terminal=$t | .panes = [.panes[] | if .pane==$p then .terminal=$t else . end]' <<<"$STATE")"
      any=1
    fi
    adopted_set["$k"]=1
    S_TERM["$k"]="${r_term[$k]}"
    for i in "${!P_PANE[@]}"; do [ "${P_PANE[$i]}" = "${S_PANE[$k]}" ] && P_TERM[i]="${r_term[$k]}"; done
  done
  if [ -n "${S_LEAD_PANE:-}" ] && { [ "$full" = 1 ] || [ -n "${pending_set[lead]:-}" ]; }; then
    if [ "$lead_ok" = 1 ]; then
      if [ "$DRY" = 1 ]; then say "PLAN  adopt lead $S_LEAD_PANE $lead_term"
      else say "ADOPT lead $S_LEAD_PANE $lead_term"; fi
      if [ "$DRY" = 0 ]; then STATE="$(jq --arg t "$lead_term" '.lead_terminal=$t' <<<"$STATE")"; any=1; fi
      adopted_set["lead"]=1
      S_LEAD_TERM="$lead_term"
    else
      say "SKIP  lead: $lead_reason"
      [ "$full" = 0 ] || [ -n "${r_drop[lead]:-}" ] || skipped+=("lead")
    fi
  fi
  if [ "$full" = 1 ]; then
    pending_out=("${skipped[@]}")
  else
    # a "gone" pane stays pending: herdr may restore panes in steps. Only a moved one is dropped.
    for p in "${ADOPT_PENDING[@]}"; do
      if [ -n "${adopted_set[$p]:-}" ] || [ -n "${r_drop[$p]:-}" ]; then continue; fi
      if [ "$p" = lead ]; then pending_out+=("$p"); continue; fi
      for k in "${S_KEYS[@]}"; do if [ "$k" = "$p" ]; then pending_out+=("$p"); break; fi; done
      :
    done
  fi
  if [ "$DRY" = 0 ] && { [ "$any" = 1 ] || [ "$full" = 1 ] || [ "${#pending_out[@]}" != "${#ADOPT_PENDING[@]}" ]; }; then
    local ap='[]'
    for p in "${pending_out[@]}"; do ap="$(jq -c --arg p "$p" '. + [$p]' <<<"$ap")"; done
    if [ "${#pending_out[@]}" -gt 0 ]; then
      STATE="$(jq --argjson ap "$ap" '.adopt_pending=$ap' <<<"$STATE")"
    else
      STATE="$(jq 'del(.adopt_pending)' <<<"$STATE")"
    fi
    ht_state_save
  fi
  return 0
}

# Auto-adopt for status/relaunch/down: no lock unless adoption is actually needed.
# With soft=1 (status): if the lock is busy, skip the adopt and let the caller print the table.
ht_adopt_auto() {
  local soft="${1:-0}"
  if ! ht_recorded_terminals_gone && [ "${#ADOPT_PENDING[@]}" -eq 0 ]; then return 0; fi
  if [ "$DRY" = 0 ] && [ "$LOCK_TAKEN" != 1 ]; then
    if [ "$soft" = 1 ]; then ht_lock_take_soft || return 0; else ht_lock_take; fi
    ht_state_read || return 0
    ht_state_parse
    if ! ht_recorded_terminals_gone && [ "${#ADOPT_PENDING[@]}" -eq 0 ]; then return 0; fi
  fi
  ht_adopt_run
}

ht_adopt_cmd() { ht_state_cmd_prepare 0; ht_adopt_auto; }

# ---------------------------------------------------------------- status
# the TAB column comes from the state (a crew team shows `crew`): the label of the tab the role's pane sits in; the table's tab when the state has none
ht_tab_label() {
  local l; l="$(jq -r --arg t "${S_TAB[$1]}" '[.tabs[]? | select(.tab_id == $t) | .label | strings][0] // empty' <<<"$STATE" 2>/dev/null)" || l=""
  if [[ "$l" =~ $HT_NAME_RE ]]; then printf '%s' "$l"; else printf '%s' "${R_TAB[$1]}"; fi
}
ht_print_table() {
  local list k st mdl
  list="$(hd agent list 2>/dev/null || echo '{}')"
  printf '%-10s %-8s %-8s %-34s %-12s %s\n' ROLE PANE TAB MODEL STATE INTERCOM
  if [[ "${S_LEAD_PANE:-}" =~ $HT_ID_RE ]]; then
    st="$(jq -r --arg p "$S_LEAD_PANE" '[.result.agents[]? | select(.pane_id == $p)][0].agent_status // "not running"' <<<"$list" 2>/dev/null || echo "?")"
    printf '%-10s %-8s %-8s %-34s %-12s %s\n' lead "$S_LEAD_PANE" - - "$st" "$PREFIX.lead (set with lead-alias if needed)"
  fi
  for k in "${S_KEYS[@]}"; do
    if ht_pane_ours "${S_PANE[$k]}" "${S_TERM[$k]}" "${S_TAB[$k]}"; then
      st="$(jq -r --arg n "$k" --arg p "${S_PANE[$k]}" '[.result.agents[]? | select(.name == $n and .pane_id == $p)][0].agent_status // "not running"' <<<"$list" 2>/dev/null || echo "?")"
    else st="stale pane"; fi
    # the model `up` recorded (it is what relaunch reuses); a record entry wins, except a seeded record member
    # (modelRecorded: true) whose saved state model wins; the table's when the state has none or a malformed one
    mdl="$(jq -r --arg k "$k" '.roles[$k].model | strings' <<<"$STATE" 2>/dev/null)" || mdl=""
    if [ -n "${R_FROM_RECORD[$k]:-}" ] && [ "${REC_MODEL_RECORDED[$k]:-0}" != 1 ]; then mdl="${R_MODEL[$k]}"
    else [[ "$mdl" =~ $HT_MODEL_RE ]] || mdl="${R_MODEL[$k]}"; fi
    printf '%-10s %-8s %-8s %-34s %-12s %s\n' "$k" "${S_PANE[$k]}" "$(ht_tab_label "$k")" "$mdl" "$st" "$PREFIX.$k"
  done
}
# state-driven commands: validated state, role table (personas only when the command starts agents)
ht_state_cmd_prepare() {
  ht_find_tools
  ht_require_running
  ht_lead_pane
  ht_resolve_dir
  exec 3>&1
  if [ "${HT_CMD:-}" != status ] && [ -f "$STATE_FILE" ]; then ht_lock_take; fi # no team: leave no .lock behind
  ht_state_read || die "no state file $STATE_FILE (run 'up' first, or pass --dir of the project)"
  # the recorded team decides which roles exist for status / relaunch / down (a subset team needs no persona of an unselected role)
  if [ "$S_SELECTED_GIVEN" = 1 ] || [ "$S_LEGACY9" = 1 ]; then SEL_ROLES=("${S_SELECTED[@]}"); fi
  ht_build_roles "${1:-0}"
  ht_state_parse
  if [ "${1:-0}" = 1 ]; then
    local k miss=""
    for k in "${S_KEYS[@]}"; do
      if [ "${#ARG_ROLES[@]}" -gt 0 ] && [[ " ${ARG_ROLES[*]} " != *" $k "* ]]; then continue; fi
      [ -z "${R_FROM_RECORD[$k]:-}" ] || [ -f "${R_PERSONA[$k]}" ] || miss+=" ${R_PERSONA[$k]##*/}($k)"
    done
    [ -z "$miss" ] || die "missing persona files in $HT_TEAMS_DIR/prompts:$miss"
  fi
}
ht_status() { ht_state_cmd_prepare 0; ht_adopt_auto 1; ht_print_table; }

# ---------------------------------------------------------------- keep session (B4)
# reads the session file path of the running pi in that pane (before any /quit); empty when herdr reports none
ht_keep_agent_session() {
  local key="$1" j raw p
  j="$(hd agent get "$key" 2>/dev/null)" || { printf ''; return 0; }
  raw="$(jq -r '.result.agent | if has("agent_session") and .agent_session != null then (.agent_session | if type == "object" and .kind == "path" and (.value | type) == "string" then .value else "\u0001bad" end) else "" end' <<<"$j" 2>/dev/null)" || raw=""
  if [ "$raw" = $'\x01bad' ]; then die "cannot read the pi session file of '$key'; refusing (no session kept)"; fi
  if [ -z "$raw" ]; then printf ''; return 0; fi
  [[ "$raw" =~ $HT_PATH_RE ]] || die "session file path of '$key' contains characters herdr would have to quote; refusing"
  p="$raw"
  printf '%s' "$p"
}
# validates a session file path against B4; sets KEEP_SF to the canonical path, or empty when there is no file yet
ht_keep_session_file() { # FILE KEY PANE
  local p="$1" key="$2" pane="$3" sdir rp hdr cwd other live
  KEEP_SF=""
  [[ "$p" =~ $HT_PATH_RE ]] || die "session file path contains characters herdr would have to quote; refusing"
  case "/$p/" in *"/../"*) die "session file path contains '..'; refusing" ;; esac
  sdir="$(readlink -m -- "$HOME/.pi/agent/sessions")" || die "cannot resolve the pi sessions dir; refusing"
  rp="$(readlink -m -- "$p")" || die "cannot resolve the session file $p; refusing"
  case "$rp/" in
    "$sdir"/*) ;;
    *) die "session file $p is not under the pi sessions dir ($sdir); refusing" ;;
  esac
  if [ -L "$p" ]; then die "session file $p is a symlink; refusing"; fi
  if [ ! -e "$p" ]; then return 0; fi # no first turn yet: start without --session
  [ -f "$p" ] || die "session file $p is not a regular file; refusing"
  [ "$rp" = "$p" ] || die "session file $p is a symlink; refusing"
  local u; u="$(stat -c '%u' -- "$p" 2>/dev/null)" || die "cannot inspect session file $p; refusing"
  [ "$u" = "$(ht_uid)" ] || die "session file $p is not owned by you; refusing"
  hdr="$(head -n 1 -- "$p" 2>/dev/null)" || hdr=""
  cwd="$(jq -r '.cwd | strings' <<<"$hdr" 2>/dev/null)" || cwd=""
  [ "$cwd" = "$DIR" ] || die "session file $p belongs to another directory; refusing"
  for other in "${!REC_ALL_SF[@]}"; do
    [ "$other" != "$key" ] || continue
    [ "$(readlink -m -- "${REC_ALL_SF[$other]}")" != "$rp" ] || die "session file $p belongs to another member; refusing"
  done
  ht_agent_list_or_die
  local used
  used="$(jq -r --arg n "$key" --arg pane "$pane" '.result.agents[] | select(.name != $n or .pane_id != $pane) | .agent_session | objects | select(.kind == "path") | .value | strings' <<<"$AGENTS_JSON")" \
    || die "cannot read the agent sessions herdr lists; refusing"
  while IFS= read -r live; do
    [ -z "$live" ] || [ "$(readlink -m -- "$live")" != "$rp" ] || die "session file $p is in use by another agent; refusing"
  done <<<"$used"
  if [ "$key" != lead ] && [ -n "${REC_LEAD_SESSION_FILE:-}" ] && [ "$(readlink -m -- "$REC_LEAD_SESSION_FILE")" = "$rp" ]; then
    die "session file $p belongs to the lead; refusing"
  fi
  KEEP_SF="$p"
}

# ---------------------------------------------------------------- relaunch
ht_member_record_fields() { # KEY -> MEMBER_MODEL MEMBER_THINK MEMBER_TOOLS MEMBER_PERSONA (record access/prompt, validated)
  local key="$1" agents="$HOME/.pi/agent/agents"
  [ "$REC_PRESENT" = 1 ] && [ -n "${REC_KEY[$key]:-}" ] || die "member '$key' is not in the team record"
  [[ "${REC_MODEL[$key]:-}" =~ $HT_MODEL_RE ]] || die "record $REC_FILE: bad model for '$key'; refusing"
  [[ "${REC_THINK[$key]:-}" =~ $HT_THINK_RE ]] || die "record $REC_FILE: bad thinking level for '$key'; refusing"
  MEMBER_MODEL="${REC_MODEL[$key]}"; MEMBER_THINK="${REC_THINK[$key]}"
  case "${REC_ACCESS[$key]:-}" in
    read) MEMBER_TOOLS="$HT_RO_TOOLS" ;;
    write) MEMBER_TOOLS="" ;;
    *) die "record $REC_FILE: invalid access for '$key'; refusing" ;;
  esac
  if [ "${REC_PROMPT_FROM[$key]}" = persona ]; then
    agents="${HERDR_TEAM_AGENTS_DIR:-$HOME/.pi/agent/agents}"
    [[ "$agents" =~ $HT_PATH_RE ]] || die "agents dir contains characters herdr would have to quote; refusing"
    MEMBER_PERSONA="$agents/${REC_PERSONA[$key]}.md"
  else
    MEMBER_PERSONA="$HT_TEAMS_DIR/prompts/$key.md"
  fi
  [[ "$MEMBER_PERSONA" =~ $HT_PATH_RE ]] || die "persona path contains characters herdr would have to quote; refusing"
  if [ ! -f "$MEMBER_PERSONA" ] || [ -L "$MEMBER_PERSONA" ]; then die "missing persona file $MEMBER_PERSONA (for '$key'); refusing"; fi
}
ht_relaunch() {
  ht_state_cmd_prepare 1
  ht_adopt_auto
  [ -z "${MODEL_OVR[lead]:-}" ] || die "relaunch restarts workers only; the lead is not managed here"
  NOSCAFFOLD=1 # relaunch writes no project.md: it is loaded only if it is there
  [ "$DRY" = 1 ] || ht_write_rules
  local k want st bad=0 chosen=() pane keep_sf="" sf_note
  for want in "${ARG_ROLES[@]}"; do
    ht_refuse_unmanaged "$want"
    [ -n "${S_PANE[$want]:-}" ] || die "role '$want' is not in $STATE_FILE (roles: ${S_KEYS[*]})"
  done
  for k in "${S_KEYS[@]}"; do
    if [ "${#ARG_ROLES[@]}" -gt 0 ] && [[ " ${ARG_ROLES[*]} " != *" $k "* ]]; then continue; fi
    chosen+=("$k")
  done
  local rec envv
  for k in "${chosen[@]}"; do
    pane="${S_PANE[$k]}"; keep_sf=""
    # the model `up` recorded wins over the table, unless this call names one (--model by key or original name, or the env var); a recorded value that fails the pattern is ignored
    # R4: a seeded record member (modelRecorded: true) takes the state.json model; an owner-saved record model wins and says so
    envv="$(ht_role_env_name "${R_ORIG[$k]}")"
    if [ -z "${MODEL_OVR[$k]:-}" ] && [ -z "${MODEL_OVR[${R_ORIG[$k]}]:-}" ] && [ -z "${!envv:-}" ]; then
      rec="$(jq -r --arg k "$k" '.roles[$k].model | strings' <<<"$STATE" 2>/dev/null)" || rec=""
      if [ -z "${R_FROM_RECORD[$k]:-}" ]; then
        [[ "$rec" =~ $HT_MODEL_RE ]] && R_MODEL["$k"]="$rec"
      elif [ "${REC_MODEL_RECORDED[$k]:-0}" = 1 ]; then
        [[ "$rec" =~ $HT_MODEL_RE ]] && R_MODEL["$k"]="$rec"
      elif [[ "$rec" =~ $HT_MODEL_RE ]] && [ "$rec" != "${R_MODEL[$k]}" ]; then
        say "the team record still says ${R_MODEL[$k]}"
      fi
    fi
    if ! ht_pane_ours "$pane" "${S_TERM[$k]}" "${S_TAB[$k]}"; then say "FAIL  $k: $pane is not the pane 'up' created (gone, or the id was reused)"; bad=$((bad+1)); continue; fi
    local running=0; ! ht_agent_running "$k" "$pane" || running=1
    if [ "$running" = 0 ] && ht_agent_pane_has_agent "$pane"; then
      say "FAIL  $k: another agent already runs in $pane; not typing into it"; bad=$((bad+1)); continue
    fi
    if [ "$KEEP" = 1 ]; then
      if [ "$running" = 1 ]; then
        keep_sf="$(ht_keep_agent_session "$k" "$pane")"
        [ -n "$keep_sf" ] || { say "FAIL  $k: herdr reports no session file for the running pi; not quitting it (use plain relaunch)"; bad=$((bad+1)); continue; }
      else
        keep_sf="${REC_SESSION_FILE[$k]:-}"
      fi
      if [ -n "$keep_sf" ]; then
        ht_keep_session_file "$keep_sf" "$k" "$pane"
        keep_sf="$KEEP_SF"
      fi
      # a running pi may not have written its file yet; a dead one without a file has nothing to resume
      [ "$running" = 1 ] || [ -n "$keep_sf" ] || { say "FAIL  $k: no saved conversation; use plain relaunch"; bad=$((bad+1)); continue; }
    fi
    sf_note=""; [ -z "$keep_sf" ] || sf_note=" (conversation: $keep_sf)"
    ht_model_args "${R_MODEL[$k]}"
    local prov; prov="$(ht_args_provider)" # [lc130] do not quit a running pi for a start that cannot work
    if [ -n "$prov" ] && [ -n "${HT_NOPROV[$prov]:-}" ]; then ht_noprov_say "$k" "$prov" "$keep_sf"; bad=$((bad+1)); continue; fi
    if [ "$running" = 1 ]; then
      st="$(ht_agent_state "$k")"
      case "$st" in idle|done) ;; *) if [ "$FORCE" = 0 ]; then say "SKIP  $k: state '$st' (use --force)"; continue; fi ;; esac
      if [ "$DRY" = 1 ]; then say "PLAN  quit pi in $pane (send /quit + Enter), wait for exit, start it again"; else
        if [ "$KEEP" = 1 ]; then ht_editor_guard "$pane"
        elif ! ht_editor_empty "$pane"; then say "SKIP  $k: the pane has unsent text in the terminal; not sending anything"; continue; fi
        if ! hd pane send-text "$pane" "/quit" >/dev/null 2>&1 || ! hd pane send-keys "$pane" Enter >/dev/null 2>&1; then say "FAIL  $k: could not send /quit to $pane"; bad=$((bad+1)); continue; fi
        if ! ht_wait_exit "$pane" "$k"; then say "FAIL  $k: pi did not exit within 40 s$sf_note"; bad=$((bad+1)); continue; fi
      fi
    fi
    local old_started="" start_rc=0
    if [ -z "$keep_sf" ]; then # a resumed conversation keeps its start time, and with it its open task
      old_started="$(jq -c --arg k "$k" '.roles[$k].started // empty' <<<"$STATE" 2>/dev/null || true)"
      ht_state_mark_started "$k"
    fi
    ht_start_agent "$k" "$pane" "${R_MODEL[$k]}" "${R_THINK[$k]}" "${R_TOOLS[$k]}" "${R_PERSONA[$k]}" "$PREFIX.$k" "$keep_sf" "${S_TERM[$k]}" "${S_TAB[$k]}" || start_rc=$?
    if [ "$start_rc" = 0 ]; then
      [ "$DRY" = 1 ] || say "OK    $k ($pane) ${R_MODEL[$k]}"
      # a model chosen with --model on this call is what later relaunches and `status` use; only after a successful start, never in a dry run
      if [ "$DRY" = 0 ] && [[ "${R_MODEL[$k]}" =~ $HT_MODEL_RE ]] && { [ -n "${MODEL_OVR[$k]:-}" ] || [ -n "${MODEL_OVR[${R_ORIG[$k]}]:-}" ]; }; then
        STATE="$(jq --arg k "$k" --arg m "${R_MODEL[$k]}" '.roles[$k].model = $m' <<<"$STATE")"; ht_state_save
      fi
    else
      if [ "$start_rc" = 2 ]; then
        [ -n "$keep_sf" ] || ht_state_restore_started "$k" "$old_started"
      else say "FAIL  $k: pi did not start$sf_note"; fi
      bad=$((bad+1))
    fi
  done
  [ "$bad" = 0 ]
}

# ---------------------------------------------------------------- down
ht_down() {
  ht_state_cmd_prepare 0
  ht_adopt_auto
  local i k n=0 fails=0 j role id
  local skipped=() done_ids=() kept=() other
  local -A skip_unanswered=()
  say "will close the panes recorded by 'up' in $STATE_FILE (never the lead pane, never the session):"
  for i in "${!P_PANE[@]}"; do
    role="-"; for k in "${S_KEYS[@]}"; do [ "${S_PANE[$k]}" = "${P_PANE[$i]}" ] && role="$k"; done
    for k in "${!S_OTHER[@]}"; do [ "${S_OTHER[$k]}" != "${P_PANE[$i]}" ] || role="$k (not managed: stays open)"; done
    say "  ${P_PANE[$i]}  tab ${P_TAB[$i]}  role $role"
  done
  if [ "$YES" = 0 ] && [ "$DRY" = 0 ]; then
    [ -t 0 ] || die "not interactive: pass --yes to confirm"
    local a; read -r -p "close these panes? [y/N] " a; [ "$a" = y ] || [ "$a" = Y ] || die "aborted"
  fi
  for ((i=${#P_PANE[@]}-1; i>=0; i--)); do
    id="${P_PANE[$i]}"
    role="-"; for k in "${S_KEYS[@]}"; do [ "${S_PANE[$k]}" = "$id" ] && role="$k"; done
    if { [ -n "$LEAD_PANE" ] && [ "$id" = "$LEAD_PANE" ]; } || { [ -n "${S_LEAD_PANE:-}" ] && [ "$id" = "$S_LEAD_PANE" ]; }; then
      say "SKIP  $role: that is a protected pane (the lead, or the pane this runs in) $id"; continue
    fi
    other=""; for k in "${!S_OTHER[@]}"; do [ "${S_OTHER[$k]}" = "$id" ] && other="$k"; done
    if ! j="$(hd pane get "$id" 2>/dev/null)"; then
      if ht_pane_gone "$id"; then say "gone  $role ($id)"; done_ids+=("$id"); else say "SKIP  $role: herdr did not answer for pane $id"; skipped+=("$id"); skip_unanswered["$id"]=1; fi
      continue
    fi
    [ -z "$other" ] || continue
    if [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$j")" != "${P_TERM[$i]}" ] || [ "$(jq -r '.result.pane.tab_id // ""' <<<"$j")" != "${P_TAB[$i]}" ]; then
      say "SKIP  $role: pane $id is not the one 'up' created (moved to another tab, or the id was reused)"; skipped+=("$id"); continue
    fi
    if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" pane close "$id"; continue; fi
    if hd pane close "$id" >/dev/null 2>&1; then say "closed $role ($id)"; n=$((n+1)); done_ids+=("$id"); else say "FAIL  $role: pane close $id"; fails=$((fails+1)); fi
  done
  for k in "${!S_OTHER[@]}"; do
    ht_pane_gone "${S_OTHER[$k]}" && continue
    say "SKIP  $k: not managed by this script; pane ${S_OTHER[$k]} left open"; kept+=("$k")
  done
  [ "$DRY" = 1 ] && return 0
  if [ "$fails" -gt 0 ] || [ "${#skipped[@]}" -gt 0 ] || [ "${#kept[@]}" -gt 0 ]; then
    for id in "${done_ids[@]}"; do
      STATE="$(jq --arg p "$id" '.panes |= map(select(.pane != $p))' <<<"$STATE")"
      # an added member that was closed leaves the role list, so member-add can start it again
      for k in "${S_KEYS[@]}"; do
        [ "${S_PANE[$k]}" != "$id" ] || [ -z "${R_ADDED[$k]:-}" ] || STATE="$(jq --arg k "$k" '.roles |= del(.[$k])' <<<"$STATE")"
      done
    done
    ht_state_save
    [ "$fails" -eq 0 ] || say "$fails close(s) failed: fix and run 'down' again"
    for id in "${skipped[@]}"; do
      if [ -n "${skip_unanswered[$id]:-}" ]; then
        say "not closed: $id (herdr did not answer for it). If it is an old team pane close it yourself: herdr --session $SESSION pane close $id"
      else
        say "not closed: $id (not the pane 'up' created). If it is an old team pane close it yourself: herdr --session $SESSION pane close $id"
      fi
    done
    say "state kept ($STATE_FILE); an open foreign pane keeps the state file; once nothing is left to close, delete it by hand"
    [ "$fails" -eq 0 ] && [ "${#skipped[@]}" -eq 0 ] || return 1
    return 0
  fi
  rm -f "$STATE_FILE"
  say "closed $n pane(s); state removed. $COORD files stay. The session itself is untouched$([ "$(jq -r '.created_session' <<<"$STATE")" = true ] && echo " (stop it yourself: herdr session stop $SESSION)")."
}

# ---------------------------------------------------------------- members (lc94-p3b C/D/F)
ht_member_may_start() { # KEY: joining, or active with no pane and no agent (checked by the caller): 'down' closed it
  case "${REC_STATE[$1]:-}" in joining|active) ;; *) die "member '$1' is not joining or active in the record (state is '${REC_STATE[$1]:-}')" ;; esac
}
ht_add_die() { # a failed --init that recorded no pane takes its state.json back, so a retry works
  [ "$INIT" != 1 ] || ! jq -e '.panes == []' >/dev/null 2>&1 <<<"$STATE" || rm -f "$STATE_FILE"
  die "$1"
}
# member-add KEY [--init --lead-pane P]: adds a joining record member; prints exactly one JSON line {pane,tab}.
ht_member_add() {
  local key="$MEMBER_KEY" lpane="" lt="" lj agents pane="" term="" tab="" label=""
  local model think tools persona j anchor aterm orig_state=""
  ht_key_ok "$key" || die "bad member key '$key'"
  if [ "$INIT" = 0 ] && [ -n "$LEAD_PANE_ARG" ]; then die "--lead-pane only works with --init"; fi
  [ "$DRY" = 0 ] || die "member-add has no --dry-run"
  local line orig
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; [ "$key" != "$orig" ] || die "'$key' is a role of the team table; removed table roles come back with 'down' and 'up', or add a member with a new key"; done
  ht_find_tools; ht_check_pi
  if [ "$INIT" = 1 ]; then
    ht_require_running
    if [ -z "$DIR" ]; then
      if [ -n "$LEAD_PANE_ARG" ]; then
        j="$(hd pane get "$LEAD_PANE_ARG" 2>/dev/null)" || j=""
        DIR="$(jq -r '.result.pane.cwd // empty' <<<"$j" 2>/dev/null)" || DIR=""
      else
        ht_lead_pane; DIR="$LEAD_CWD"
      fi
    fi
    ht_resolve_dir
    exec 3>&1
    ht_lock_take
    [ ! -e "$STATE_FILE" ] || die "state file $STATE_FILE already exists; --init is only for a session without a team"
    ht_member_record_fields "$key"; model="$MEMBER_MODEL"; think="$MEMBER_THINK"; tools="$MEMBER_TOOLS"; persona="$MEMBER_PERSONA"
    ht_member_may_start "$key"
    ht_agent_list_or_die; agents="$AGENTS_JSON"
    if jq -e --arg k "$key" 'any(.result.agents[]?; .name == $k)' >/dev/null 2>&1 <<<"$agents"; then die "agent '$key' already exists in the session"; fi
    if [ -n "$LEAD_PANE_ARG" ]; then lpane="$LEAD_PANE_ARG"
    else
      local cands=() p
      while IFS= read -r p; do [ -n "$p" ] && cands+=("$p"); done < <(jq -r '.result.agents[]? | select((.name // "") == "lead" or (.name // "") == "pi" or (.name // "") == "") | .pane_id // empty' <<<"$agents" 2>/dev/null)
      [ "${#cands[@]}" -eq 1 ] || die "member-add --init needs --lead-pane P (found ${#cands[@]} pi candidates)"
      lpane="${cands[0]}"
    fi
    j="$(hd pane get "$lpane" 2>/dev/null)" || die "lead pane $lpane not found"
    [ "$(jq -r '.result.pane.pane_id // ""' <<<"$j" 2>/dev/null)" = "$lpane" ] || die "lead pane $lpane not found"
    [ "$(jq -r '.result.pane.cwd // ""' <<<"$j" 2>/dev/null)" = "$DIR" ] || die "lead pane $lpane is not in the project dir"
    lt="$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" || lt=""
    [[ "$lt" =~ $HT_TERM_RE ]] || die "bad terminal id on lead pane $lpane"
    WORKSPACE="$(jq -r '.result.pane.workspace_id // ""' <<<"$j" 2>/dev/null)" || WORKSPACE=""
    [[ "$WORKSPACE" =~ $HT_ID_RE ]] || die "bad workspace id on lead pane $lpane"
    local lagents lacount laname
    [ "$lpane" = "$REC_LEAD_PANE" ] || die "pane $lpane is not the lead pane of the team record"
    lagents="$(jq -c --arg p "$lpane" '[.result.agents[]? | select(.pane_id == $p)]' <<<"$agents" 2>/dev/null)" || lagents='[]'
    lacount="$(jq 'length' <<<"$lagents" 2>/dev/null)" || lacount=0
    { [ "$lacount" = 1 ] && [ "$(jq -r '.[0].agent // ""' <<<"$lagents")" = pi ]; } || die "lead pane $lpane must hold exactly one pi"
    laname="$(jq -r '.[0].name // ""' <<<"$lagents" 2>/dev/null)" || laname=""
    [ "$laname" = lead ] || [ "$laname" = pi ] || [ -z "$laname" ] || die "lead pane $lpane holds agent '$laname', not the lead pi"
    LEAD_PANE="$lpane"; LEAD_TERM="$lt"; LEAD_CWD="$DIR"
  else
    ht_require_running; ht_lead_pane; ht_resolve_dir; exec 3>&1
    [ ! -f "$STATE_FILE" ] || ht_lock_take
    ht_state_read || die "no state file $STATE_FILE (run 'up' first, or pass --dir of the project)"
    if [ "$S_SELECTED_GIVEN" = 1 ] || [ "$S_LEGACY9" = 1 ]; then SEL_ROLES=("${S_SELECTED[@]}"); fi
    ht_build_roles 0
    ht_state_parse
    ht_adopt_auto >/dev/null
    ht_member_record_fields "$key"; model="$MEMBER_MODEL"; think="$MEMBER_THINK"; tools="$MEMBER_TOOLS"; persona="$MEMBER_PERSONA"
    ht_member_may_start "$key"
    jq -e --arg k "$key" '(.roles | has($k)) | not' >/dev/null 2>&1 <<<"$STATE" || die "member '$key' is already in $STATE_FILE"
    ht_agent_list_or_die; agents="$AGENTS_JSON"
    if jq -e --arg k "$key" 'any(.result.agents[]?; .name == $k)' >/dev/null 2>&1 <<<"$agents"; then die "agent '$key' already exists in the session"; fi
    [ -n "${S_WORKSPACE:-}" ] || die "state has no workspace id"
    WORKSPACE="$S_WORKSPACE"
    orig_state="$STATE"
  fi
  # prompt file checked above, before any pane or tab exists
  if [ "$INIT" = 1 ]; then
    ROLE_KEYS=(); declare -gA R_LANE=() R_TAB=()
    ht_state_new
    ht_check_rule_templates
    ht_scaffold >/dev/null 2>&1 || die "cannot write team files in $COORD"
    ht_state_save
  fi
  # choose a pane in a `more`/`more2`... tab that has fewer than 4 panes, else make a new tab (never split design/build/verify)
  local found_more=0 maxsuffix=0 nt="" nl="" s="" dir=""
  while IFS=$'\t' read -r nt nl; do
    [ -n "$nt" ] || continue
    local ncount
    ncount="$(jq -r --arg t "$nt" '[.panes[]? | select(.tab_id == $t)] | length' <<<"$STATE" 2>/dev/null)" || ncount=4
    if [ "$ncount" -ge 4 ]; then continue; fi
    # the 2x2 of ht_make_tab: 1 pane: split it right; 2: the first down; 3: the second down
    local ai=0; dir=down
    [ "$ncount" != 1 ] || dir=right
    [ "$ncount" != 3 ] || ai=1
    anchor="$(jq -r --arg t "$nt" --argjson i "$ai" '[.panes[]? | select(.tab_id == $t)][$i].pane // empty' <<<"$STATE" 2>/dev/null)" || anchor=""
    aterm="$(jq -r --arg t "$nt" --argjson i "$ai" '[.panes[]? | select(.tab_id == $t)][$i].terminal // empty' <<<"$STATE" 2>/dev/null)" || aterm=""
    [ -n "$anchor" ] && [ -n "$aterm" ] || continue
    if ht_pane_ours "$anchor" "$aterm" "$nt"; then
      found_more=1; tab="$nt"; label="$nl"
      break
    fi
  done < <(jq -r '.tabs[]? | select(.label | test("^more([0-9]*)$")) | [.tab_id, .label] | @tsv' <<<"$STATE" 2>/dev/null)
  if [ "$found_more" = 1 ]; then
    j="$(hd_mut pane split "$anchor" --direction "$dir" --no-focus)" || die "could not add a pane for '$key'"
    pane="$(ht_id "$j" '.result.pane.pane_id')" || die "herdr returned no pane id for '$key'"
    term="$(ht_term "$j" '.result.pane.terminal_id')" || die "herdr returned no terminal id for '$key'"
    ht_state_add_pane "$pane" "$term" "$tab"
  else
    # next free moreN label: more, more2, more3 ...
    while IFS= read -r nl; do
      [ -n "$nl" ] || continue
      case "$nl" in more) s=1 ;; more*) s="${nl#more}" ;; esac
      if ! [[ "$s" =~ ^[0-9]+$ ]]; then s=1; fi
      if [ "$s" -gt "$maxsuffix" ]; then maxsuffix="$s"; fi
      :
    done < <(jq -r '.tabs[]? | .label | strings | select(test("^more([0-9]*)$"))' <<<"$STATE" 2>/dev/null)
    if [ "$maxsuffix" = 0 ]; then label="more"; else label="more$((maxsuffix+1))"; fi
    j="$(hd_mut tab create --workspace "$WORKSPACE" --cwd "$DIR" --label "$label" --no-focus)" || ht_add_die "could not create the '$label' tab for '$key'"
    tab="$(ht_id "$j" '.result.tab.tab_id')" || ht_add_die "herdr returned no tab id for '$key'"
    pane="$(ht_id "$j" '.result.root_pane.pane_id')" || ht_add_die "herdr returned no pane id for '$key'"
    term="$(ht_term "$j" '.result.root_pane.terminal_id')" || ht_add_die "herdr returned no terminal id for '$key'"
    ht_state_add_tab "$label" "$tab"
    ht_state_add_pane "$pane" "$term" "$tab"
  fi
  ht_state_set_role "$key" "$pane" "$tab" "$term" "$model"
  ht_state_save
  if ! ht_start_agent "$key" "$pane" "$model" "$think" "$tools" "$persona" "$PREFIX.$key" "" "$term" "$tab"; then
    local closed=0 why=""
    if ht_pane_ours "$pane" "$term" "$tab"; then
      if ! ht_agent_list; then
        why="herdr did not list the agents"
      elif jq -e --arg p "$pane" 'any(.result.agents[]; .pane_id == $p)' >/dev/null 2>&1 <<<"$AGENTS_JSON"; then
        why="an agent is running in the pane"
      elif ht_close_guard "$pane" "$term" "$tab"; then
        if hd pane close "$pane" >/dev/null 2>&1; then closed=1; else why="pane close failed"; fi
      else
        why="$HT_CLOSE_REASON"
      fi
    elif ht_pane_gone "$pane"; then closed=1
    else why="pane $pane is not the one 'up' created (moved or the id was reused)"
    fi
    [ "$closed" = 1 ] || die "could not start pi for member '$key', and pane $pane was not closed${why:+ ($why)}: it stays recorded in $STATE_FILE (remove it with member-remove $key)"
    if [ "$INIT" = 1 ]; then rm -f "$STATE_FILE"; else STATE="$orig_state"; ht_state_save; fi
    die "could not start pi for member '$key' in $pane"
  fi
  printf '{"pane":"%s","tab":"%s"}\n' "$pane" "$tab"
}

# member-remove KEY: quit (idle/done only, B22 guard, B10 wait) and close the pane, clean state; idempotent.
ht_member_remove_state() {
  local key="$1" pane="$2" tab="$3"
  STATE="$(jq --arg k "$key" --arg o "${R_ORIG[$key]:-$key}" --arg p "$pane" --arg tab "$tab" '
    .roles |= del(.[$k])
    | .panes |= map(select(.pane != $p))
    | (if has("selected_roles") then .selected_roles |= map(select(. != $k and . != $o)) else . end)
  ' <<<"$STATE")" || die "could not update state"
  if jq -e --arg tab "$tab" '([.panes[]? | select(.tab_id == $tab)] | length) == 0' >/dev/null 2>&1 <<<"$STATE"; then
    STATE="$(jq --arg tab "$tab" '.tabs |= map(select(.tab_id != $tab))' <<<"$STATE")" || die "could not update state"
  fi
}
ht_member_remove() {
  local key="$MEMBER_KEY" pane tab agents alist acount aname ast j shell_rc=0
  if [ "$key" = lead ]; then die "the lead cannot be removed"; fi
  ht_key_ok "$key" || die "bad member key '$key'"
  ht_state_cmd_prepare 0
  ht_adopt_auto >/dev/null
  ht_refuse_unmanaged "$key"
  pane="${S_PANE[$key]:-}"
  if [ -z "$pane" ]; then printf 'gone  %s\n' "$key"; return 0; fi
  tab="${S_TAB[$key]:-}"
  if [ -n "${S_LEAD_PANE:-}" ] && [ "$pane" = "$S_LEAD_PANE" ]; then die "refusing to remove the lead pane $pane"; fi
  if [ -n "${LEAD_PANE:-}" ] && [ "$pane" = "$LEAD_PANE" ]; then die "refusing to remove the calling pane $pane"; fi
  if ! j="$(hd pane get "$pane" 2>/dev/null)"; then
    ht_pane_gone "$pane" || die "herdr did not answer for pane $pane; refusing to remove '$key'"
    ht_member_remove_state "$key" "$pane" "$tab"; ht_state_save; printf 'gone  %s\n' "$key"; return 0
  fi
  if [ "$(jq -r '.result.pane.pane_id // ""' <<<"$j" 2>/dev/null)" != "$pane" ] \
    || [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$j" 2>/dev/null)" != "${S_TERM[$key]}" ] \
    || [ "$(jq -r '.result.pane.tab_id // ""' <<<"$j" 2>/dev/null)" != "$tab" ]; then
    die "pane $pane is not the one 'up' created (moved or id reused); refusing to remove '$key'"
  fi
  ht_agent_list_or_die; agents="$AGENTS_JSON"
  alist="$(jq -c --arg p "$pane" '[.result.agents[]? | select(.pane_id == $p)]' <<<"$agents" 2>/dev/null)" || alist='[]'
  acount="$(jq 'length' <<<"$alist" 2>/dev/null)" || acount=0
  if [ "$acount" -gt 1 ]; then die "more than one agent runs in $pane; refusing to remove '$key'"; fi
  if [ "$acount" = 1 ]; then
    aname="$(jq -r '.[0].name // ""' <<<"$alist" 2>/dev/null)" || aname=""
    [ "$aname" = "$key" ] || die "pane $pane runs agent $aname, not '$key'; refusing to remove"
    ast="$(jq -r '.[0].agent_status // "unknown"' <<<"$alist" 2>/dev/null)" || ast="unknown"
    case "$ast" in idle|done) ;; *) die "member '$key' is '$ast' (only idle or done can be removed)" ;; esac
  else ast="none"; fi
  if [ "$DRY" = 1 ]; then
    if [ "$acount" = 1 ]; then say "PLAN  quit pi in $pane (send /quit + Enter), wait for exit"; fi
    plan_line herdr --session "$SESSION" pane close "$pane"
    say "PLAN  remove $key from $STATE_FILE"
    return 0
  fi
  if [ "$acount" = 0 ]; then
    ht_shell_only "$pane" || shell_rc=$?
    if [ "$shell_rc" = 2 ]; then die "a program is still running in the pane $pane; refusing to remove '$key'"; fi
    [ "$shell_rc" = 0 ] || die "herdr could not say what runs in the pane $pane; refusing to remove '$key'"
    ht_shell_empty "$pane" || shell_rc=$?
    if [ "$shell_rc" = 2 ]; then die "a program is still running in the pane $pane; refusing to remove '$key'"; fi
    [ "$shell_rc" = 0 ] || die "the pane $pane has unsent text in the terminal; refusing to remove '$key'"
  fi
  if [ "$acount" = 1 ]; then
    ht_editor_guard "$pane"
    if ! hd pane send-text "$pane" "/quit" >/dev/null 2>&1 || ! hd pane send-keys "$pane" Enter >/dev/null 2>&1; then
      say "FAIL  $key: could not send /quit to $pane"; return 1
    fi
    if ! ht_wait_exit "$pane" "$key"; then
      say "FAIL  $key: pi is still running after /quit; pane $pane kept"; return 1
    fi
  fi
  if ! ht_close_guard "$pane" "${S_TERM[$key]:-}" "$tab"; then
    say "FAIL  $key: $HT_CLOSE_REASON; pane kept"
    return 1
  fi
  if ! hd pane close "$pane" >/dev/null 2>&1; then say "FAIL  $key: pane close $pane failed"; return 1; fi
  ht_member_remove_state "$key" "$pane" "$tab"
  ht_state_save
  say "removed $key ($pane)"
}
ht_set_model() {
  local key="$MEMBER_KEY" model="$SET_MODEL_VAL"
  ht_key_ok "$key" || die "bad member key '$key'"
  [[ "$model" =~ $HT_MODEL_RE ]] || die "bad model '$model' (provider/model, no spaces)"
  ht_state_cmd_prepare 0
  ht_refuse_unmanaged "$key"
  [ -n "${S_PANE[$key]:-}" ] || die "role '$key' is not in $STATE_FILE (roles: ${S_KEYS[*]})"
  if [ "$DRY" = 1 ]; then say "PLAN  set model of $key to $model in $STATE_FILE"; return 0; fi
  STATE="$(jq --arg k "$key" --arg m "$model" '.roles[$k].model = $m' <<<"$STATE")" || die "could not update state"
  ht_state_save
  say "OK    $key model $model"
}

# ---------------------------------------------------------------- lead-alias
ht_lead_alias() {
  ht_state_cmd_prepare 0
  local lp="$S_LEAD_PANE" lj st
  [[ "$lp" =~ $HT_ID_RE ]] || die "no lead pane recorded in the state: run 'up' from the lead's own pane (or with --create-session)"
  lj="$(hd pane get "$lp" 2>/dev/null)" || die "recorded lead pane $lp not found"
  if [ -n "$S_LEAD_TERM" ] && [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$lj")" != "$S_LEAD_TERM" ]; then die "pane $lp is not the lead pane recorded by 'up' (the id was reused)"; fi
  if ! ht_agent_pane_has_agent "$lp"; then die "no agent runs in the recorded lead pane $lp; not sending anything"; fi
  st="$(jq -r --arg p "$lp" '[.result.agents[]? | select(.pane_id == $p)][0].agent_status // "unknown"' <<<"$(hd agent list 2>/dev/null || echo '{}')")"
  case "$st" in idle|done) ;; *) [ "$FORCE" = 1 ] || die "the lead is '$st' (a pi that is working would queue the text); run this when the lead is idle, or use --force, or type /alias $PREFIX.lead yourself" ;; esac
  if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" pane send-text "$lp" "/alias $PREFIX.lead"; return 0; fi
  ht_editor_guard "$lp"
  if ! hd pane send-text "$lp" "/alias $PREFIX.lead" >/dev/null 2>&1 || ! hd pane send-keys "$lp" Enter >/dev/null 2>&1; then die "could not send to the lead pane $lp"; fi
  say "sent '/alias $PREFIX.lead' to $lp"
}
ht_agent_pane_has_agent() { # PANE -> 0 when herdr lists any agent in that pane
  ht_agent_list_or_die
  jq -e --arg p "$1" '[.result.agents[]? | select(.pane_id == $p)] | length > 0' >/dev/null 2>&1 <<<"$AGENTS_JSON"
}

# ---------------------------------------------------------------- entry
ht_main() {
  ht_parse "$@"
  case "$HT_CMD" in
    roles) ht_roles_json ;;
    up) ht_up ;;
    status) ht_status ;;
    relaunch) ht_relaunch ;;
    down) ht_down ;;
    lead-alias) ht_lead_alias ;;
    adopt) ht_adopt_cmd ;;
    member-add) ht_member_add ;;
    member-remove) ht_member_remove ;;
    set-model) ht_set_model ;;
  esac
}
