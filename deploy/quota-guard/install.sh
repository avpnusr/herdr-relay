#!/usr/bin/env bash
# Installs the quota guard, the usage exporter, the budget guard, the model switch and the team member extension as pi extensions for THIS user (no sudo,
# idempotent, never touches anything it did not create). The OWNER runs it; a test only ever runs it with
# HOME = a temp dir.
#   ~/.pi/agent/extensions/quota-guard/   index.ts + a COPY of the tree the guard imports (src/shared, deploy/lib,
#                                         deploy/quota-guard) with paths.ts BAKED with four ABSOLUTE paths
#                                         (claude, ollama, radius, settings)
#   ~/.pi/agent/extensions/usage-export/  index.ts + a COPY of the exporter tree with its path baked
#   ~/.pi/agent/extensions/budget-guard/  index.ts + a COPY of the budget guard's tree with the state file path
#                                         baked (budget-state.json next to the claude usage file)
#   ~/.pi/agent/extensions/model-switch/  index.ts + a COPY of the model switch's tree with its socket directory
#                                         baked (agent-links/ next to the claude usage file)
#   ~/.pi/agent/extensions/team-member/   index.ts + a COPY of the role-text extension's tree with the teams directory
#                                         (~/.local/share/herdr-webui/teams) and the herdr-queue command (~/.local/bin/herdr-queue) baked
# Everything is COPIED (no symlinks into the working copy): an agent editing the repo cannot change what every pi
# loads or disable the guard's input. The old usage-export.ts symlink into THIS repo is removed (the new directory
# replaces it); any other usage-export.ts is refused. Running pis must be restarted (or /reload) to load it.
# Paths: the config file is HERDR_WEBUI_CONFIG or ~/.config/herdr-webui/config.json (the server's own rule); its
# `claudeUsageFile` (default ~/.cache/herdr-webui/claude-usage.json) is where the exporter writes and the guard
# reads; the Ollama and Radius files lie next to it; settings.json lies next to the config file.
set -euo pipefail

die() { echo "quota-guard install: $*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
home="$(printf '%s' "$home" | tr -s /)"
while [ "$home" != "/" ] && [ "${home%/}" != "$home" ]; do home="${home%/}"; done
[ "$home" != "/" ] || die "HOME is '/': refusing to install into the root"
home="$(cd "$home" 2>/dev/null && pwd -P)" || die "HOME does not exist or is not a directory"

node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || die "node not found in PATH"
case "$node_bin" in /*) ;; *) die "node resolves to '$node_bin', not an absolute path (alias, function or a relative PATH entry)" ;; esac
node_v="$("$node_bin" --version 2>/dev/null || true)"
case "$node_v" in v[0-9]*.[0-9]*.*) ;; *) die "could not read the node version (got '$node_v')" ;; esac
node_major="${node_v#v}"; node_major="${node_major%%.*}"; node_rest="${node_v#v*.}"; node_minor="${node_rest%%.*}"
{ [ "$node_major" -gt 22 ] || { [ "$node_major" -eq 22 ] && [ "$node_minor" -ge 18 ]; }; } || die "Node >= 22.18 is required (the extensions run .ts directly), found $node_v"

# one normal form for a baked path: absolute, plain characters, no //, no /./, no /../, no trailing slash
check_path() { # name path
  local n="$1" p="$2"
  case "$p" in /*) ;; *) die "$n is '$p', not an absolute path" ;; esac
  case "$p" in *[!A-Za-z0-9._/+-]*) die "refusing $n '$p': only letters, digits and ._/+- are allowed" ;; esac
  case "$p" in *//*|*/./*|*/../*|*/.|*/..|*/) die "refusing $n '$p': not a normalised path" ;; esac
}

ext="$home/.pi/agent/extensions"
qg="$ext/quota-guard"
ue="$ext/usage-export"
bg="$ext/budget-guard"
ms="$ext/model-switch"
tm="$ext/team-member"
oldlink="$ext/usage-export.ts"
marker=".herdr-webui-installed"
repo_exp="$repo/deploy/pi-extension/usage-export.ts"

cfg="${HERDR_WEBUI_CONFIG:-$home/.config/herdr-webui/config.json}"
check_path "the config path" "$cfg"
claude="$home/.cache/herdr-webui/claude-usage.json"
if [ -e "$cfg" ] || [ -L "$cfg" ]; then
  # the config path goes to node as an ARGUMENT, never into the script text
  val="$("$node_bin" --no-warnings -e '
const fs = require("fs");
let t; try { t = fs.readFileSync(process.argv[1], "utf8"); } catch { console.error("cannot read the config file"); process.exit(2); }
let j; try { j = JSON.parse(t); } catch { console.error("the config file is not valid JSON"); process.exit(2); }
if (j === null || typeof j !== "object" || Array.isArray(j)) { console.error("the config file is not a JSON object"); process.exit(2); }
const v = j.claudeUsageFile;
if (v === undefined) process.exit(0);
if (typeof v !== "string" || !v.startsWith("/")) { console.error("claudeUsageFile must be an absolute path"); process.exit(2); }
process.stdout.write(v);
' "$cfg")" || die "cannot use the config file $cfg (see above): fix it or point HERDR_WEBUI_CONFIG at the right one"
  [ -z "$val" ] || claude="$val"
fi
check_path "claudeUsageFile" "$claude"
ollama="$(dirname "$claude")/ollama-usage.json"
radius="$(dirname "$claude")/radius-usage.json"
budget_state="$(dirname "$claude")/budget-state.json"
links="$(dirname "$claude")/agent-links"
settings="$(dirname "$cfg")/settings.json"
teams="$home/.local/share/herdr-webui/teams"
queue_cmd="$home/.local/bin/herdr-queue" # installed by deploy/queue/install.sh; the hand_in tool says so when it is missing
for p in "$repo" "$home" "$node_bin" "$ext" "$claude" "$ollama" "$radius" "$settings" "$budget_state" "$links" "$teams" "$queue_cmd"; do check_path "a path" "$p"; done

sources=(src/shared/quotaguard.ts src/shared/usage.ts src/shared/budgets.ts deploy/lib/readbounded.ts deploy/quota-guard/quota-guard.ts deploy/pi-extension/usage-export.ts deploy/budget-guard/budget-guard.ts src/shared/modellink.ts deploy/model-switch/model-switch.ts src/shared/members.ts src/shared/team.ts src/shared/teampresets.ts src/shared/queue.ts src/shared/queueassign.ts deploy/team-member/member.ts deploy/team-member/paths.ts)
for f in "${sources[@]}"; do [ -f "$repo/$f" ] && [ ! -L "$repo/$f" ] || die "missing source file $repo/$f"; done

# ---- refuse BEFORE changing anything: only our own installation may be replaced
for d in "$qg" "$ue" "$bg" "$ms" "$tm"; do
  if [ -e "$d" ] || [ -L "$d" ]; then
    { [ -d "$d" ] && [ ! -L "$d" ] && [ -f "$d/$marker" ] && [ ! -L "$d/$marker" ]; } || die "$d exists and was not installed by this script (no $marker file): not replacing it"
  fi
done
if [ -e "$oldlink" ] || [ -L "$oldlink" ]; then
  [ -L "$oldlink" ] || die "$oldlink is a regular file or directory, not the symlink this installer replaces: check it, move it away (your own copy of the exporter would load twice), and run the installer again"
  [ "$(readlink -f -- "$oldlink")" = "$repo_exp" ] || die "$oldlink is a symlink to '$(readlink -f -- "$oldlink")', not to this repository's exporter ($repo_exp): check it, remove it if it is not needed, and run the installer again"
fi
if [ -f "$ext/package.json" ]; then
  ptype="$("$node_bin" --no-warnings -e 'try { const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).type; process.stdout.write(typeof t === "string" ? t : ""); } catch {}' "$ext/package.json")" || ptype=""
  [ "$ptype" != "commonjs" ] || die "$ext/package.json says \"type\": \"commonjs\": node would refuse the .ts modules (pi's own loader would still load them). Remove that line (or set \"module\") and run the installer again"
fi

mkdir -p "$home/.pi/agent" "$ext"
# stage and move-aside OUTSIDE extensions/ (same filesystem, so every mv is a rename): pi never sees a half-installed dir
stage="$(mktemp -d "$home/.pi/agent/.herdr-webui-stage.XXXXXX")"
keep_stage=0
trap 'if [ "$keep_stage" = 0 ]; then rm -rf "$stage"; fi' EXIT

# the swap below must be a pure rename (atomic): across two filesystems mv is copy + delete, and a pi starting meanwhile
# could load a half-copied directory
[ "$(stat -c %d "$stage")" = "$(stat -c %d "$ext/.")" ] || die "$ext and the staging area $stage are on different filesystems: refusing (a move between them is not atomic). Make extensions/ a plain directory of the same filesystem as ~/.pi/agent, or move it there"

# ---- swap state and rollback (defined BEFORE the signal trap that uses them): old dirs are MOVED ASIDE into the stage, never deleted first
old_q="$stage/old-q"; old_u="$stage/old-u"; old_b="$stage/old-b"; old_m="$stage/old-m"; old_t="$stage/old-t"; new_q=0; new_u=0; new_b=0; new_m=0; new_t=0
rollback() {
  local ok=1
  if [ -d "$old_q" ]; then
    rm -rf "$qg"
    mv "$old_q" "$qg" || { ok=0; echo "quota-guard install: could not restore $qg from $old_q" >&2; }
  elif [ "$new_q" = 1 ]; then rm -rf "$qg"; fi
  if [ -d "$old_u" ]; then
    rm -rf "$ue"
    mv "$old_u" "$ue" || { ok=0; echo "quota-guard install: could not restore $ue from $old_u" >&2; }
  elif [ "$new_u" = 1 ]; then rm -rf "$ue"; fi
  if [ -d "$old_b" ]; then
    rm -rf "$bg"
    mv "$old_b" "$bg" || { ok=0; echo "quota-guard install: could not restore $bg from $old_b" >&2; }
  elif [ "$new_b" = 1 ]; then rm -rf "$bg"; fi
  if [ -d "$old_m" ]; then
    rm -rf "$ms"
    mv "$old_m" "$ms" || { ok=0; echo "quota-guard install: could not restore $ms from $old_m" >&2; }
  elif [ "$new_m" = 1 ]; then rm -rf "$ms"; fi
  if [ -d "$old_t" ]; then
    rm -rf "$tm"
    mv "$old_t" "$tm" || { ok=0; echo "quota-guard install: could not restore $tm from $old_t" >&2; }
  elif [ "$new_t" = 1 ]; then rm -rf "$tm"; fi
  if [ "$ok" = 1 ]; then keep_stage=0; fi # a failed restore keeps the stage (and the old dirs in it) for the owner
}
abort() { rollback; die "$1 failed: the previous installation was put back"; }
# Ctrl-C or a stop at any point puts the old install back before the stage is removed
trap 'rollback; exit 130' INT TERM

copy() { # repo-relative file, stage dir root
  mkdir -p "$2/$(dirname "$1")"
  cp "$repo/$1" "$2/$1"
}
bake() { # file, content
  printf '%s' "$2" > "$1"
}
# ---- the guard
q="$stage/q"
for f in src/shared/quotaguard.ts src/shared/usage.ts deploy/lib/readbounded.ts deploy/quota-guard/quota-guard.ts; do copy "$f" "$q"; done
bake "$q/deploy/quota-guard/paths.ts" "// written by deploy/quota-guard/install.sh: the absolute files this installation reads
export const PATHS = { claude: \"$claude\", ollama: \"$ollama\", radius: \"$radius\", settings: \"$settings\" } as const;
"
bake "$q/index.ts" "// herdr-webui quota guard (installed by deploy/quota-guard/install.sh)
export { default } from \"./deploy/quota-guard/quota-guard.ts\";
"
printf 'herdr-webui quota guard (installed by deploy/quota-guard/install.sh)\n' > "$q/$marker"
# ---- the exporter
u="$stage/u"
for f in src/shared/quotaguard.ts src/shared/usage.ts deploy/lib/readbounded.ts deploy/pi-extension/usage-export.ts; do copy "$f" "$u"; done
bake "$u/deploy/pi-extension/paths.ts" "// written by deploy/quota-guard/install.sh: the absolute file this installation writes
export const PATHS = { claude: \"$claude\" } as const;
"
bake "$u/index.ts" "// herdr-webui usage exporter (installed by deploy/quota-guard/install.sh)
export { default } from \"./deploy/pi-extension/usage-export.ts\";
"
printf 'herdr-webui usage exporter (installed by deploy/quota-guard/install.sh)\n' > "$u/$marker"
# ---- the budget guard
b="$stage/b"
for f in src/shared/budgets.ts deploy/lib/readbounded.ts deploy/budget-guard/budget-guard.ts; do copy "$f" "$b"; done
bake "$b/deploy/budget-guard/paths.ts" "// written by deploy/quota-guard/install.sh: the absolute state file this installation reads
export const PATHS = { state: \"$budget_state\" } as const;
"
bake "$b/index.ts" "// herdr-webui budget guard (installed by deploy/quota-guard/install.sh)
export { default } from \"./deploy/budget-guard/budget-guard.ts\";
"
printf 'herdr-webui budget guard (installed by deploy/quota-guard/install.sh)\n' > "$b/$marker"
# ---- the model switch
m="$stage/m"
for f in src/shared/modellink.ts deploy/model-switch/model-switch.ts; do copy "$f" "$m"; done
bake "$m/deploy/model-switch/paths.ts" "// written by deploy/quota-guard/install.sh: the absolute socket directory this installation uses
export const PATHS = { links: \"$links\" } as const;
"
bake "$m/index.ts" "// herdr-webui model switch (installed by deploy/quota-guard/install.sh)
export { default } from \"./deploy/model-switch/model-switch.ts\";
"
printf 'herdr-webui model switch (installed by deploy/quota-guard/install.sh)\n' > "$m/$marker"
# ---- the team member extension
t="$stage/t"
for f in deploy/lib/readbounded.ts src/shared/members.ts src/shared/team.ts src/shared/teampresets.ts src/shared/queue.ts src/shared/queueassign.ts src/shared/modellink.ts deploy/team-member/member.ts; do copy "$f" "$t"; done
bake "$t/deploy/team-member/paths.ts" "// written by deploy/quota-guard/install.sh: the absolute team records directory this installation reads
export const PATHS = { teams: \"$teams\", queue: \"$queue_cmd\" } as const;
"
bake "$t/index.ts" "// herdr-webui team member extension (installed by deploy/quota-guard/install.sh)
export { default } from \"./deploy/team-member/member.ts\";
"
printf 'herdr-webui team member extension (installed by deploy/quota-guard/install.sh)\n' > "$t/$marker"
find "$q" "$u" "$b" "$m" "$t" -type d -exec chmod 755 {} +
find "$q" "$u" "$b" "$m" "$t" -type f -exec chmod 644 {} +

# ---- the staged entries must load, and register the events that matter, before anything is swapped
load_check() { # entry, expected event
  "$node_bin" --no-warnings -e '
const { pathToFileURL } = require("url");
import(pathToFileURL(process.argv[1]).href).then((m) => {
  const seen = [];
  m.default({ on: (ev) => { seen.push(ev); } });
  process.exit(seen.includes(process.argv[2]) ? 0 : 3);
}, (e) => { console.error(String(e && e.message ? e.message : e).slice(0, 300)); process.exit(4); });
' "$1" "$2" >/dev/null 2>"$stage/check.err" || { echo "quota-guard install: $1 does not load (node $node_v): $(head -c 300 "$stage/check.err")" >&2; return 1; }
}
load_check "$q/index.ts" turn_start || die "nothing was changed"
load_check "$u/index.ts" after_provider_response || die "nothing was changed"
load_check "$b/index.ts" turn_start || die "nothing was changed"
load_check "$m/index.ts" session_start || die "nothing was changed"
load_check "$t/index.ts" session_start || die "nothing was changed"

# ---- swap in: the new ones renamed in; any failure or interrupt puts the old ones back
keep_stage=1 # from the first mv to the last step the old dirs live in the stage: never delete it before the swap is complete
if [ -d "$qg" ]; then mv "$qg" "$old_q" || abort "moving the old guard aside"; fi
if [ -d "$ue" ]; then mv "$ue" "$old_u" || abort "moving the old exporter aside"; fi
if [ -d "$bg" ]; then mv "$bg" "$old_b" || abort "moving the old budget guard aside"; fi
if [ -d "$ms" ]; then mv "$ms" "$old_m" || abort "moving the old model switch aside"; fi
if [ -d "$tm" ]; then mv "$tm" "$old_t" || abort "moving the old team member extension aside"; fi
mv "$q" "$qg" || abort "installing the guard"; new_q=1
mv "$u" "$ue" || abort "installing the exporter"; new_u=1
mv "$b" "$bg" || abort "installing the budget guard"; new_b=1
mv "$m" "$ms" || abort "installing the model switch"; new_m=1
mv "$t" "$tm" || abort "installing the team member extension"; new_t=1
# the entries must load from their FINAL place too (under the real parent package.json), or everything is put back
load_check "$qg/index.ts" turn_start || abort "loading the installed guard"
load_check "$ue/index.ts" after_provider_response || abort "loading the installed exporter"
load_check "$bg/index.ts" turn_start || abort "loading the installed budget guard"
load_check "$ms/index.ts" session_start || abort "loading the installed model switch"
load_check "$tm/index.ts" session_start || abort "loading the installed team member extension"
# the old symlink goes LAST, and only if it still is the symlink to this repo's exporter right now
removed_link=0
if [ -L "$oldlink" ]; then
  [ "$(readlink -f -- "$oldlink")" = "$repo_exp" ] || abort "re-checking the old usage-export.ts symlink"
  rm -f -- "$oldlink" || abort "removing the old usage-export.ts symlink"
  removed_link=1
fi
keep_stage=0 # complete: the stage (with the old dirs) may go
trap - INT TERM

echo "installed the guard    : $qg"
echo "installed the exporter : $ue$([ "$removed_link" = 1 ] && echo " (replaced the symlink $oldlink)")"
echo "installed the budget guard : $bg"
echo "installed the model switch : $ms"
echo "installed the team member : $tm"
echo "config file used       : $cfg"
echo "exporter writes / guard reads : $claude"
echo "guard reads (server writes)   : $ollama"
echo "guard reads (server writes)   : $radius"
echo "guard reads (web settings)    : $settings"
echo "budget guard reads (server writes) : $budget_state"
echo "model switch sockets   : $links"
echo "team records (server writes)   : $teams"
echo "monthly limits are set on the Usage & budget page (Monthly limits)"
echo "restart running pis (or /reload) to load it (the budget guard only works in a restarted pi; model switching needs a restart or /reload)"
