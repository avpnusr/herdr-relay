#!/usr/bin/env bash
# THROWAWAY live check of the quota guard (docs/live-quota-guard.md). Usage: live-quota-guard.sh A|B [reset-seconds]
#   A: the over file exists at start, the guard waits at turn 0.  B: the file is under at start, the `ping` tool writes
#   the over file, the guard waits at turn 1 of a tool loop (bridge query parked). One tiny claude-haiku-5-5 conversation.
# Everything lives in a unique mktemp dir; the guard is the INSTALLED layout (install.sh into a temp HOME); pi gets an
# isolated --agent-dir, HERDR_* unset, the real HOME only for the Claude login. Nothing secret is printed or kept.
set -u
MODE="${1:-}"; RESET_S="${2:-360}"
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/.." && pwd)"
if [ -n "${QG_CLEANUP_ONLY:-}" ]; then W="$QG_CLEANUP_ONLY"; else W="$(mktemp -d /tmp/qg-live.XXXXXX)"; fi # QG_CLEANUP_ONLY: the unit test runs just the cleanup
TOKEN="${W##*.}"
cleanup() {
  rm -rf -- "$W"
  # the ONE Claude Code project dir the bridge wrote for the temp cwd: its WHOLE name is the encoded cwd (/ and . become -), never a substring match
  local proj="-tmp-qg-live-$TOKEN-cwd"
  if [ -d "$HOME/.claude/projects/$proj" ] && [ ! -L "$HOME/.claude/projects/$proj" ]; then
    rm -rf -- "$HOME/.claude/projects/$proj"
    echo "cleanup: removed 1 Claude Code project dir"
  fi
}
if [ -n "${QG_CLEANUP_ONLY:-}" ]; then cleanup; exit 0; fi
case "$MODE" in A|B) ;; *) echo "usage: live-quota-guard.sh A|B [reset-seconds]" >&2; exit 2 ;; esac
[ -n "${QG_KEEP:-}" ] || trap cleanup EXIT
mkdir -p "$W/home" "$W/agent" "$W/cwd" "$W/cache" "$W/cfg"
printf '{"claudeUsageFile":"%s/cache/claude-usage.json"}\n' "$W" > "$W/cfg/config.json"
CLAUDE_FILE="$W/cache/claude-usage.json"
env -i HOME="$W/home" PATH="$PATH" HERDR_WEBUI_CONFIG="$W/cfg/config.json" bash "$REPO/deploy/quota-guard/install.sh" > "$W/install.out" 2>&1 || { cat "$W/install.out"; exit 1; }
ENTRY="$W/home/.pi/agent/extensions/quota-guard/index.ts"
BRIDGE="$(ls -d "$HOME"/.pi/agent/npm/node_modules/pi-claude-bridge/src/index.ts)"
mkdir -p "$W/cache"; chmod 700 "$W/cache"
now="$(date +%s)"
if [ "$MODE" = A ]; then
  printf '{"updatedAt":%s,"windows":{"5h":{"utilization":0.99,"resetsAt":%s,"readAt":%s}}}\n' "$now" "$((now + RESET_S))" "$now" > "$CLAUDE_FILE"
else
  printf '{"updatedAt":%s,"windows":{"5h":{"utilization":0.1,"resetsAt":%s,"readAt":%s}}}\n' "$now" "$((now + 3600))" "$now" > "$CLAUDE_FILE"
fi
chmod 600 "$CLAUDE_FILE"
export PROBE_LOG="$W/log.jsonl" PROBE_CLAUDE_FILE="$CLAUDE_FILE" PROBE_RESET_S="$RESET_S" PROBE_MODE="$MODE"
: > "$PROBE_LOG"
UNSET=(); for v in $(env | grep '^HERDR_' | cut -d= -f1); do UNSET+=(-u "$v"); done
if [ "$MODE" = A ]; then PROMPT='Reply with the single word ok'; else PROMPT='Call the ping tool once, then reply with the single word done'; fi
echo "mode=$MODE reset_in=${RESET_S}s pi=$(pi --version 2>&1 | head -1) bridge=$(jq -r .version "$(dirname "$(dirname "$BRIDGE")")/package.json")"
START="$(date +%s)"
cd "$W/cwd"
env "${UNSET[@]}" timeout 640 pi --agent-dir "$W/agent" --no-session --no-builtin-tools --no-mcp --no-skills --no-prompt-templates --no-context-files --offline \
  --no-extensions -e "$ENTRY" -e "$BRIDGE" -e "$HERE/live-quota-guard.probe.ts" \
  --model claude-bridge/claude-haiku-5-5 --thinking off -p "$PROMPT" > "$W/out.txt" 2>&1
rc=$?
echo "exit=$rc elapsed=$(( $(date +%s) - START )) s"
if grep -Eq 'sk-ant|Bearer|Authorization' "$W/out.txt"; then echo "WARNING: secret-looking text in the output: not printing it"; else echo "--- pi output (first 400 chars)"; head -c 400 "$W/out.txt"; echo; fi
echo "--- timeline (ms since the probe loaded)"
jq -r '"\(.t)\t\(.ev)\(if .turnIndex != null then " turn=" + (.turnIndex|tostring) else "" end)\(if .status then " status=" + (.status|tostring) else "" end)\(if .keys then " keys=" + (.keys|join(",")) else "" end)"' "$W/log.jsonl"
