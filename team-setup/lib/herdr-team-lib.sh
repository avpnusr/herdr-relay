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
  relaunch [role ...]  quit and restart workers' pi in the same pane (fresh context); skips busy ones unless --force
  down                 close the panes 'up' created (never the lead, never a session)
  lead-alias           name the lead's pi <prefix>.lead (sends '/alias <prefix>.lead' to the lead pane)

Options:
  --session NAME          target herdr session (default: \$HERDR_SESSION; there is no other fallback)
  --create-session NAME   start a NEW herdr server for NAME first (needs --dir); the lead pi starts in its first pane
  --dir PATH              project directory (default: the lead pane's cwd, else \$PWD)
  --prefix NAME           intercom prefix (default: the session name)
  --roles A,B,C           (up/plan only) start only these roles (table order, at most 4 share one 'crew' tab); never with --rename
  --rename ROLE=NEW       rename a role (herdr agent name, intercom suffix, state key); persona stays. repeatable
  --model ROLE=MODEL      model override, e.g. backend=ollama-cloud/glm-5.3 (ROLE may be lead); env HERDR_TEAM_MODEL_<ROLE>.
                          repeatable. relaunch keeps the model recorded in state.json unless this is given
  --dry-run               print instead of doing; works for up (= plan), relaunch, down and lead-alias
  --yes                   do not ask for confirmation (down)
  --force                 relaunch / lead-alias even if the agent is busy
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
    "$HERDR" --session "$SESSION" "$@"
}
# hg: global call (session list), same environment hygiene
hg() {
  env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV \
    "$HERDR" "$@"
}
plan_line() { # raw when the word is plain, %q otherwise
  local w; { printf 'PLAN '; for w in "$@"; do if [[ "$w" =~ ^[A-Za-z0-9._/:=,@+\<\>-]+$ ]]; then printf ' %s' "$w"; else printf ' %q' "$w"; fi; done; printf '\n'; } >&3
} # fd 3 = the real stdout, so plan lines survive $(...)
# hd_mut: a call that changes state; dry-run only prints it
hd_mut() {
  if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" "$@"; return 0; fi
  hd "$@"
}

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

ht_parse() {
  SESSION=""; CREATE=""; DIR=""; PREFIX=""; DRY=0; YES=0; FORCE=0; NOSCAFFOLD=0; ARG_ROLES=(); SEL_ROLES=(); ROLES_GIVEN=0; CREW_OK=0
  declare -gA RENAME=() MODEL_OVR=()
  [ "$#" -gt 0 ] || { ht_usage >&2; exit 2; }
  HT_CMD="$1"; shift
  case "$HT_CMD" in
    -h|--help|help) ht_usage; exit 0 ;;
    roles) # the catalogue: no session, no herdr, no other option; decided here so nothing below (session requirement, tools) ever runs
      [ "$#" -eq 1 ] && [ "$1" = --json ] || die "roles takes exactly one option, --json (usage: $(basename "$0") roles --json)"
      return 0 ;;
    plan) DRY=1; HT_CMD=up ;;
    up|status|relaunch|down|lead-alias) ;;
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
      -h|--help) ht_usage; exit 0 ;;
      -*) die "unknown option '$1'" ;;
      *) if [ "$HT_CMD" = relaunch ] && [[ "$1" =~ $HT_NAME_RE ]]; then ARG_ROLES+=("$1"); shift; else die "unexpected argument '$1'"; fi ;;
    esac
  done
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

# ---------------------------------------------------------------- roles
ht_role_env_name() { local v="${1^^}"; printf 'HERDR_TEAM_MODEL_%s' "${v//[^A-Z0-9_]/_}"; }

# ht_build_roles CHECK_PERSONAS(0|1): role table + renames + overrides -> ROLE_KEYS, R_*
ht_build_roles() {
  local check_personas="${1:-1}"
  ROLE_KEYS=(); declare -gA R_ORIG=() R_PERSONA=() R_MODEL=() R_THINK=() R_TOOLS=() R_TAB=() R_LANE=()
  local agents="${HERDR_TEAM_AGENTS_DIR:-$HOME/.pi/agent/agents}" line orig persona model think tools tab lane key envv missing=""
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
    [ "${#SEL_ROLES[@]}" -eq 0 ] || [ -n "${want[$orig]:-}" ] || continue # an unselected role takes part in nothing: no persona check, no rename, no name clash
    key="${RENAME[$orig]:-$orig}"
    [ -z "${newnames[$key]:-}" ] || die "two roles would be named '$key'"
    newnames["$key"]=1
    envv="$(ht_role_env_name "$orig")"
    if [ -n "${MODEL_OVR[$key]:-}" ]; then model="${MODEL_OVR[$key]}"
    elif [ -n "${MODEL_OVR[$orig]:-}" ]; then model="${MODEL_OVR[$orig]}"
    elif [ -n "${!envv:-}" ]; then model="${!envv}"; fi
    [[ "$model" =~ $HT_MODEL_RE ]] || die "bad model '$model' for role '$key' (provider/model, no spaces)"
    [[ "$think" =~ $HT_THINK_RE ]] || die "bad thinking level '$think' for role '$key'"
    [[ "$tools" =~ $HT_TOOLS_RE ]] || die "bad tools list '$tools' for role '$key'"
    [[ "$persona" =~ $HT_NAME_RE ]] || die "bad persona '$persona' for role '$key'"
    [[ "$tab" =~ $HT_NAME_RE ]] || die "bad tab label '$tab' for role '$key'"
    [[ "$agents" =~ $HT_PATH_RE ]] || die "agents dir '$agents' contains characters herdr would have to quote"
    [ -f "$agents/$persona.md" ] || missing+=" $persona.md($key)"
    ROLE_KEYS+=("$key"); R_ORIG["$key"]="$orig"; R_PERSONA["$key"]="$agents/$persona.md"; R_MODEL["$key"]="$model"
    R_THINK["$key"]="$think"; R_TOOLS["$key"]="$tools"; R_TAB["$key"]="$tab"; R_LANE["$key"]="$lane"
  done
  [ "$check_personas" = 0 ] || [ -z "$missing" ] || die "missing persona files in $agents:$missing"
  # --roles with at most 4 roles (a fresh `up --roles`): all of them share ONE 2x2 tab, whatever the table says
  if [ "$CREW_OK" = 1 ] && [ "${#SEL_ROLES[@]}" -gt 0 ] && [ "${#ROLE_KEYS[@]}" -le 4 ]; then
    for key in "${ROLE_KEYS[@]}"; do R_TAB["$key"]=crew; done
  fi
  local k
  for k in "${!MODEL_OVR[@]}"; do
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
  [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$j")" = "$2" ] && [ "$(jq -r '.result.pane.tab_id // ""' <<<"$j")" = "$3" ]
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
# ht_state_selected: S_SELECTED = the original role names the state records, in TABLE order; a state without `selected_roles` (every older
# version-2 state) means the variant's full table. The recorded list is untrusted: an array of 1..16 names, each a role of THIS table, no duplicates.
ht_state_selected() {
  local line orig r n; local -A tab=() got=(); local -a recs=()
  S_SELECTED=(); S_LEGACY9=0
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; tab["$orig"]=1; done
  if jq -e 'has("selected_roles")' >/dev/null 2>&1 <<<"$STATE"; then
    # every element is checked INSIDE jq, whole-string (\\A..\\z: a `$` would stop before a trailing newline): one element holding a line break must not
    # become two names when it is read back line by line
    jq -e '(.selected_roles | type) == "array" and (.selected_roles | length) >= 1 and (.selected_roles | length) <= 16
      and all(.selected_roles[]; type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,40}\\z"))' >/dev/null 2>&1 <<<"$STATE" \
      || die "state: selected_roles must be a list of 1 to 16 role names"
    while IFS= read -r r; do recs+=("$r"); done < <(jq -r '.selected_roles[]' <<<"$STATE")
    [ "${#recs[@]}" -eq "$(jq '.selected_roles | length' <<<"$STATE")" ] || die "state: selected_roles has an entry with a line break"
    for r in "${recs[@]}"; do
      [[ "$r" =~ $HT_NAME_RE ]] || die "state: bad entry in selected_roles"
      [ -n "${tab[$r]:-}" ] || die "state: selected role $(q "$r") is not in this script's role table"
      [ -z "${got[$r]:-}" ] || die "state: selected_roles lists $(q "$r") twice"
      got["$r"]=1
    done
    S_SELECTED_GIVEN=1
  else
    for orig in "${!tab[@]}"; do got["$orig"]=1; done
    # a state from before the `senior` role is a 9-role team: a plain `up` must not try to add a 10th pane to its build tab
    # (S_LEGACY9 makes status/relaunch/down/up use that 9-role selection too, so none of them asks for senior-developer.md)
    if [ -n "${tab[senior]:-}" ] && ! jq -e '.roles | has("senior")' >/dev/null 2>&1 <<<"$STATE"; then unset 'got[senior]'; S_LEGACY9=1; fi
    S_SELECTED_GIVEN=0
  fi
  for line in "${HT_ROLES[@]}"; do IFS='|' read -r orig _ <<<"$line"; [ -z "${got[$orig]:-}" ] || S_SELECTED+=("$orig"); done
  n="${#S_SELECTED[@]}"; [ "$n" -ge 1 ] || die "state: selected_roles is empty"
}
# ht_effective_selection: what THIS run selects (--roles, else the full table), original names in table order
ht_effective_selection() {
  local line orig; EFF_SELECTED=(); local -A want=() known=()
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
  [ "$p" = "$PREFIX" ] || die "state was created with prefix $(q "$p"), this run uses '$PREFIX': pass --prefix $(q "$p") explicitly (or run 'down' first)"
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
  elif [ "$sr" != "$cr" ]; then die "--rename differs from the renames recorded in the state (use the same ones, or run 'down' first)"; fi
  return 0
}
# ht_state_parse: fills S_* and P_* from STATE (roles must be built already); every value is validated, unknown role keys are refused
ht_state_parse() {
  S_KEYS=(); declare -gA S_PANE=() S_TAB=() S_TERM=()
  P_PANE=(); P_TERM=(); P_TAB=()
  S_LEAD_PANE="$(jq -r '.lead_pane | strings' <<<"$STATE")"; S_LEAD_TERM="$(jq -r '.lead_terminal | strings' <<<"$STATE")"
  S_WORKSPACE="$(jq -r '.workspace | strings' <<<"$STATE")"
  [ -z "$S_LEAD_PANE" ] || [[ "$S_LEAD_PANE" =~ $HT_ID_RE ]] || die "state: bad lead pane id $(q "$S_LEAD_PANE")"
  [ -z "$S_LEAD_TERM" ] || [[ "$S_LEAD_TERM" =~ $HT_TERM_RE ]] || die "state: bad lead terminal id $(q "$S_LEAD_TERM")"
  [ -z "$S_WORKSPACE" ] || [[ "$S_WORKSPACE" =~ $HT_ID_RE ]] || die "state: bad workspace id $(q "$S_WORKSPACE")"
  local k pane tid term sep=$'\x1f' known
  while IFS="$sep" read -r k pane tid term; do
    [ -n "$k" ] || continue
    known=0; local rk; for rk in "${ROLE_KEYS[@]}"; do [ "$rk" = "$k" ] && known=1; done
    [ "$known" = 1 ] || die "state: role $(q "$k") is not in this script's role table (state files are untrusted; use the same --rename as at 'up')"
    [[ "$pane" =~ $HT_ID_RE && "$tid" =~ $HT_ID_RE && "$term" =~ $HT_TERM_RE ]] || die "state: bad ids for role '$k'"
    S_KEYS+=("$k"); S_PANE["$k"]="$pane"; S_TAB["$k"]="$tid"; S_TERM["$k"]="$term"
  done < <(jq -r '.roles | to_entries[] | [.key, (.value.pane | tostring), (.value.tab_id | tostring), (.value.terminal | tostring)] | join("\u001f")' <<<"$STATE")
  while IFS="$sep" read -r pane term tid; do
    [ -n "$pane" ] || continue
    [[ "$pane" =~ $HT_ID_RE && "$tid" =~ $HT_ID_RE && "$term" =~ $HT_TERM_RE ]] || die "state: bad entry in the pane list"
    P_PANE+=("$pane"); P_TERM+=("$term"); P_TAB+=("$tid")
  done < <(jq -r '.panes[] | [(.pane | tostring), (.terminal | tostring), (.tab_id | tostring)] | join("\u001f")' <<<"$STATE")
}

# ht_state_prune_stale: stop tracking recorded panes that are not ours any more; warn about those that still exist
ht_state_prune_stale() {
  local i stale=() gone_n=0 id
  for i in "${!P_PANE[@]}"; do
    id="${P_PANE[$i]}"
    if ht_pane_ours "$id" "${P_TERM[$i]}" "${P_TAB[$i]}"; then continue; fi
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

# ht_start_agent KEY PANE MODEL THINKING TOOLS PERSONA INTERCOM-NAME
ht_start_agent() {
  local key="$1" pane="$2" model="$3" think="$4" tools="$5" persona="$6" name="$7" try
  local a=(--model "$model" --thinking "$think" --name "$name" --append-system-prompt "$persona" --append-system-prompt "$PROTO_FILE")
  if ht_has_project_rules; then a+=(--append-system-prompt "$COORD/project.md"); fi
  [ -z "$tools" ] || a+=(--tools "$tools")
  if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" agent start "$key" --kind pi --pane "$pane" --timeout 90000 -- "${a[@]}"; return 0; fi
  for try in 1 2; do
    if hd agent start "$key" --kind pi --pane "$pane" --timeout 90000 -- "${a[@]}" >/dev/null 2>&1; then return 0; fi
    ht_agent_running "$key" "$pane" && return 0 # pi came up late: do not type 'pi' into a running pi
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
    gone=0; hd agent get "$name" >/dev/null 2>&1 || gone=1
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
    if env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV "${sd[@]}" >/dev/null 2>&1; then started=1; fi
  fi
  if [ "$started" = 0 ]; then
    UNIT=""
    env -u HERDR_SESSION -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV \
      setsid nohup "$HERDR" --session "$SESSION" server >/dev/null 2>&1 &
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
  local had_state=0
  if ht_state_read; then had_state=1; fi
  [ "$had_state" = 0 ] || [ -z "$CREATE" ] || die "$STATE_FILE already exists for session '$SESSION': use 'down' first or another --dir"
  if [ "$had_state" = 1 ]; then # a different team than the recorded one is never built over it: checked BEFORE the persona check, so the clear message wins
    ht_effective_selection
    local rec eff; rec="$(IFS=,; printf '%s' "${S_SELECTED[*]}")"; eff="$(IFS=,; printf '%s' "${EFF_SELECTED[*]}")"
    [ "$rec" = "$eff" ] || die "state records the team ($rec); this run selects ($eff): run 'down' first"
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
    local la=(--name "$PREFIX.lead" --model "$LEAD_MODEL" --thinking "$HT_LEAD_THINKING")
    la+=(--append-system-prompt "$PROTO_FILE" --append-system-prompt "$COORD/lead.md")
    if ht_has_project_rules; then la+=(--append-system-prompt "$COORD/project.md"); fi
    if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" agent start lead --kind pi --pane "$LEAD_PANE" --timeout 90000 -- "${la[@]}"
    elif hd agent start lead --kind pi --pane "$LEAD_PANE" --timeout 90000 -- "${la[@]}" >/dev/null 2>&1; then say "OK    lead ($LEAD_PANE) $LEAD_MODEL"
    else say "FAIL  lead: could not start pi in $LEAD_PANE"; failed=$((failed+1)); fi
    if [ "$DRY" = 0 ]; then
      STATE="$(jq --arg w "$WORKSPACE" --arg lp "$LEAD_PANE" --arg lt "$LEAD_TERM" --arg u "$UNIT" '.workspace=$w|.lead_pane=$lp|.lead_terminal=$lt|.unit=$u' <<<"$STATE")"; ht_state_save
    fi
  fi

  for i in "${!TAB_LABELS[@]}"; do
    local keys fresh=0; read -r -a keys <<<"${TAB_ROLES[$i]}"
    local -A OURS=()
    have=0
    for k in "${keys[@]}"; do
      if [ "$had_state" = 1 ] && [ -n "${S_PANE[$k]:-}" ] && ht_pane_ours "${S_PANE[$k]}" "${S_TERM[$k]}" "${S_TAB[$k]}"; then OURS["$k"]=1; have=$((have+1)); fi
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
      ht_state_mark_started "$k"
      if ht_start_agent "$k" "$pane" "${R_MODEL[$k]}" "${R_THINK[$k]}" "${R_TOOLS[$k]}" "${R_PERSONA[$k]}" "$PREFIX.$k"; then
        [ "$DRY" = 1 ] || say "OK    $k ($pane) ${R_MODEL[$k]} -> $PREFIX.$k"
        ok_n=$((ok_n+1))
      else
        say "FAIL  $k: pi did not start in $pane"; failed=$((failed+1))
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
  local k persona out='[]' av
  for k in "${ROLE_KEYS[@]}"; do
    persona="${R_PERSONA[$k]##*/}"; persona="${persona%.md}"
    if [ -f "${R_PERSONA[$k]}" ]; then av=true; else av=false; fi
    out="$(jq -c --arg k "$k" --arg p "$persona" --arg m "${R_MODEL[$k]}" --arg t "${R_THINK[$k]}" --arg tab "${R_TAB[$k]}" --arg l "${R_LANE[$k]}" --argjson a "$av" \
      '. + [{key:$k,persona:$p,model:$m,thinking:$t,tab:$tab,lane:$l,available:$a}]' <<<"$out")" || die "cannot build the role catalogue"
  done
  jq -cn --argjson r "$out" --arg lm "$LEAD_MODEL" '{roles:$r,lead:{model:$lm}}'
}

ht_names_summary() {
  local k; say "roles (name -> persona, model):"
  for k in "${ROLE_KEYS[@]}"; do printf '  %-10s %s.%-10s %-34s %s\n' "$k" "$PREFIX" "$k" "${R_MODEL[$k]}" "${R_PERSONA[$k]##*/}"; done
}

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
    # the model `up` recorded (it is what relaunch reuses); the table's when the state has none or a malformed one
    mdl="$(jq -r --arg k "$k" '.roles[$k].model | strings' <<<"$STATE" 2>/dev/null)" || mdl=""
    [[ "$mdl" =~ $HT_MODEL_RE ]] || mdl="${R_MODEL[$k]}"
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
  ht_state_read || die "no state file $STATE_FILE (run 'up' first, or pass --dir of the project)"
  # the recorded team decides which roles exist for status / relaunch / down (a subset team needs no persona of an unselected role)
  if [ "$S_SELECTED_GIVEN" = 1 ] || [ "$S_LEGACY9" = 1 ]; then SEL_ROLES=("${S_SELECTED[@]}"); fi
  ht_build_roles "${1:-0}"
  ht_state_parse
}
ht_status() { ht_state_cmd_prepare 0; ht_print_table; }

# ---------------------------------------------------------------- relaunch
ht_relaunch() {
  ht_state_cmd_prepare 1
  [ -z "${MODEL_OVR[lead]:-}" ] || die "relaunch restarts workers only; the lead is not managed here"
  NOSCAFFOLD=1 # relaunch writes no project.md: it is loaded only if it is there
  [ "$DRY" = 1 ] || ht_write_rules
  local k want st bad=0 chosen=() pane
  for want in "${ARG_ROLES[@]}"; do
    [ -n "${S_PANE[$want]:-}" ] || die "role '$want' is not in $STATE_FILE (roles: ${S_KEYS[*]})"
  done
  for k in "${S_KEYS[@]}"; do
    if [ "${#ARG_ROLES[@]}" -gt 0 ] && [[ " ${ARG_ROLES[*]} " != *" $k "* ]]; then continue; fi
    chosen+=("$k")
  done
  local rec envv
  for k in "${chosen[@]}"; do
    pane="${S_PANE[$k]}"
    # the model `up` recorded wins over the table, unless this call names one (--model by key or original name, or the env var); a recorded value that fails the pattern is ignored
    envv="$(ht_role_env_name "${R_ORIG[$k]}")"
    if [ -z "${MODEL_OVR[$k]:-}" ] && [ -z "${MODEL_OVR[${R_ORIG[$k]}]:-}" ] && [ -z "${!envv:-}" ]; then
      rec="$(jq -r --arg k "$k" '.roles[$k].model | strings' <<<"$STATE" 2>/dev/null)" || rec=""
      [[ "$rec" =~ $HT_MODEL_RE ]] && R_MODEL["$k"]="$rec"
    fi
    if ! ht_pane_ours "$pane" "${S_TERM[$k]}" "${S_TAB[$k]}"; then say "FAIL  $k: $pane is not the pane 'up' created (gone, or the id was reused)"; bad=$((bad+1)); continue; fi
    if ! ht_agent_running "$k" "$pane" && ht_agent_pane_has_agent "$pane"; then
      say "FAIL  $k: another agent already runs in $pane; not typing into it"; bad=$((bad+1)); continue
    fi
    if ht_agent_running "$k" "$pane"; then
      st="$(ht_agent_state "$k")"
      case "$st" in idle|done) ;; *) if [ "$FORCE" = 0 ]; then say "SKIP  $k: state '$st' (use --force)"; continue; fi ;; esac
      if [ "$DRY" = 1 ]; then say "PLAN  quit pi in $pane (send /quit + Enter), wait for exit, start it again"; else
        if ! hd pane send-text "$pane" "/quit" >/dev/null 2>&1 || ! hd pane send-keys "$pane" Enter >/dev/null 2>&1; then say "FAIL  $k: could not send /quit to $pane"; bad=$((bad+1)); continue; fi
        if ! ht_wait_exit "$pane" "$k"; then say "FAIL  $k: pi did not exit within 40 s"; bad=$((bad+1)); continue; fi
      fi
    fi
    ht_state_mark_started "$k"
    if ht_start_agent "$k" "$pane" "${R_MODEL[$k]}" "${R_THINK[$k]}" "${R_TOOLS[$k]}" "${R_PERSONA[$k]}" "$PREFIX.$k"; then
      [ "$DRY" = 1 ] || say "OK    $k ($pane) ${R_MODEL[$k]}"
      # a model chosen with --model on this call is what later relaunches and `status` use; only after a successful start, never in a dry run
      if [ "$DRY" = 0 ] && [[ "${R_MODEL[$k]}" =~ $HT_MODEL_RE ]] && { [ -n "${MODEL_OVR[$k]:-}" ] || [ -n "${MODEL_OVR[${R_ORIG[$k]}]:-}" ]; }; then
        STATE="$(jq --arg k "$k" --arg m "${R_MODEL[$k]}" '.roles[$k].model = $m' <<<"$STATE")"; ht_state_save
      fi
    else say "FAIL  $k: pi did not start"; bad=$((bad+1)); fi
  done
  [ "$bad" = 0 ]
}

# ---------------------------------------------------------------- down
ht_down() {
  ht_state_cmd_prepare 0
  local i k n=0 fails=0 j role id
  local skipped=() done_ids=()
  say "will close the panes recorded by 'up' in $STATE_FILE (never the lead pane, never the session):"
  for i in "${!P_PANE[@]}"; do
    role="-"; for k in "${S_KEYS[@]}"; do [ "${S_PANE[$k]}" = "${P_PANE[$i]}" ] && role="$k"; done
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
    if ! j="$(hd pane get "$id" 2>/dev/null)"; then say "gone  $role ($id)"; done_ids+=("$id"); continue; fi
    if [ "$(jq -r '.result.pane.terminal_id // ""' <<<"$j")" != "${P_TERM[$i]}" ] || [ "$(jq -r '.result.pane.tab_id // ""' <<<"$j")" != "${P_TAB[$i]}" ]; then
      say "SKIP  $role: pane $id is not the one 'up' created (moved to another tab, or the id was reused)"; skipped+=("$id"); continue
    fi
    if [ "$DRY" = 1 ]; then plan_line herdr --session "$SESSION" pane close "$id"; continue; fi
    if hd pane close "$id" >/dev/null 2>&1; then say "closed $role ($id)"; n=$((n+1)); done_ids+=("$id"); else say "FAIL  $role: pane close $id"; fails=$((fails+1)); fi
  done
  [ "$DRY" = 1 ] && return 0
  if [ "$fails" -gt 0 ] || [ "${#skipped[@]}" -gt 0 ]; then
    for id in "${done_ids[@]}"; do STATE="$(jq --arg p "$id" '.panes |= map(select(.pane != $p))' <<<"$STATE")"; done
    ht_state_save
    [ "$fails" -eq 0 ] || say "$fails close(s) failed: fix and run 'down' again"
    for id in "${skipped[@]}"; do say "not closed: $id (not the pane 'up' created). If it is an old team pane close it yourself: herdr --session $SESSION pane close $id"; done
    say "state kept ($STATE_FILE); once nothing is left to close, delete it by hand"
    return 1
  fi
  rm -f "$STATE_FILE"
  say "closed $n pane(s); state removed. $COORD files stay. The session itself is untouched$([ "$(jq -r '.created_session' <<<"$STATE")" = true ] && echo " (stop it yourself: herdr session stop $SESSION)")."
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
  if ! hd pane send-text "$lp" "/alias $PREFIX.lead" >/dev/null 2>&1 || ! hd pane send-keys "$lp" Enter >/dev/null 2>&1; then die "could not send to the lead pane $lp"; fi
  say "sent '/alias $PREFIX.lead' to $lp"
}
ht_agent_pane_has_agent() { # PANE -> 0 when herdr lists any agent in that pane
  jq -e --arg p "$1" '[.result.agents[]? | select(.pane_id == $p)] | length > 0' >/dev/null 2>&1 <<<"$(hd agent list 2>/dev/null || echo '{}')"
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
  esac
}
