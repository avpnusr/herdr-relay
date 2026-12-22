#!/usr/bin/env bash
# herdr-team-small.sh - start a small herdr team: lead + 4 workers in one 2x2 tab (crew).
# Run `./herdr-team-small.sh -h` for the commands. Edit the role table below to adapt personas, models and lanes.
set -euo pipefail
HT_VARIANT=small
HT_LEAD_MODEL="claude-bridge/claude-sonnet-5-6"; HT_LEAD_THINKING=high
RO="read,grep,find,ls,intercom"   # read-only workers: builtins + intercom (an allowlist hides extension tools, so intercom must be listed)
# role | persona (file in ~/.pi/agent/agents, without .md) | model | thinking | tools allowlist ("" = all) | tab | lane (shown in the who-is-who table)
# The tab column drives the layout: tabs in order of first appearance, panes in table order (3 = left tall + right stacked, 4 = 2x2; max 4 per tab).
HT_ROLES=(
  "explorer|explorer|ollama-cloud/glm-5.3-flash|low|$RO|crew|fast read-only code lookup on a cheap model. Ask: where is X defined, who calls Y"
  "builder|backend-developer|ollama-cloud/deepseek-v4.1-flash:1214|high||crew|implements the tasks the lead assigns (the lead names the files per task). Ask: how the code it wrote behaves"
  "tests|test-engineer|ollama-cloud/minimax-m3.1-flash|medium||crew|tests, harnesses, fixtures. Ask: how to test X, fixture questions"
  "reviewer|code-reviewer|claude-bridge/claude-opus-5-6|high|$RO|crew|code review of one diff (read-only). Ask: a scoped review"
)
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/herdr-team-lib.sh"
ht_main "$@"
