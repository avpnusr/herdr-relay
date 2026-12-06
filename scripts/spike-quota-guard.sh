#!/usr/bin/env bash
# THROWAWAY runner for docs/spike-quota-guard.md. Usage: spike-quota-guard.sh <hook|none> <ms> [turn] -- [pi args...]
# Runs one real pi (print mode, no session, extension-tool only) against ollama-cloud/glm-5.3-flash with HERDR_* unset
# and an isolated --agent-dir; the key is passed through the environment only, never printed.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
HOOK="$1"; MS="$2"; shift 2
TURN=""; if [ "${1:-}" != "--" ] && [ -n "${1:-}" ]; then TURN="$1"; shift; fi
[ "${1:-}" = "--" ] && shift
W=/tmp/qg-spike; mkdir -p "$W/agent/extensions" "$W/cwd"
export PROBE_LOG="$W/log.$HOOK.jsonl"; : > "$PROBE_LOG"
export PROBE_SLEEP_HOOK="$HOOK" PROBE_SLEEP_MS="$MS"
[ -z "$TURN" ] || export PROBE_SLEEP_TURN="$TURN"
OLLAMA_API_KEY="$(jq -r '."ollama-cloud".key // empty' ~/.pi/agent/auth.json)"; [ -z "${QG_BADKEY:-}" ] || OLLAMA_API_KEY=invalid-key-probe; export OLLAMA_API_KEY
cd "$W/cwd"
UNSET=(); for v in $(env | grep '^HERDR_' | cut -d= -f1); do UNSET+=(-u "$v"); done
NOEXT=(--no-extensions); [ -z "${QG_AUTOEXT:-}" ] || NOEXT=() # QG_AUTOEXT=1: keep discovery of <agent-dir>/extensions
env "${UNSET[@]}" \
  timeout "${QG_TIMEOUT:-120}" pi --agent-dir "$W/agent" --no-session --no-builtin-tools --no-mcp --no-skills --no-prompt-templates --no-context-files --offline \
  "${NOEXT[@]}" -e ~/.pi/agent/npm/node_modules/pi-ollama-cloud/index.ts -e "$HERE/spike-quota-guard.probe.ts" \
  --model "${QG_MODEL:-ollama-cloud/glm-5.3-flash}" --thinking off "$@"
echo "exit=$?"
