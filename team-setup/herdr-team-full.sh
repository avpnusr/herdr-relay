#!/usr/bin/env bash
# herdr-team-full.sh - start a herdr team: lead + 10 workers in three tabs (design / build / verify).
# Run `./herdr-team-full.sh -h` for the commands. Edit the role table below to adapt personas, models and lanes.
set -euo pipefail
HT_VARIANT=full
HT_LEAD_MODEL="claude-bridge/claude-sonnet-5-5"; HT_LEAD_THINKING=high
RO="read,grep,find,ls,intercom"   # read-only workers: builtins + intercom (an allowlist hides extension tools, so intercom must be listed)
# role | persona (file in ~/.pi/agent/agents, without .md) | model | thinking | tools allowlist ("" = all) | tab | lane (shown in the who-is-who table)
# The tab column drives the layout: tabs in order of first appearance, panes in table order (3 = left tall + right stacked, 4 = 2x2; max 4 per tab).
HT_ROLES=(
  "architect|architect|claude-bridge/claude-opus-5-5|high|$RO|design|design, trade-offs, whole-branch review (read-only). Ask: design intent, \"is this the right shape\""
  "planner|planner|claude-bridge/claude-sonnet-5-5|high|$RO|design|plans and task breakdown (read-only). Ask: plan/spec ambiguity, ordering, acceptance wording"
  "explorer|explorer|ollama-cloud/glm-5.3-flash|low|$RO|design|fast read-only code lookup on a cheap model. Ask: where is X defined, who calls Y, repo maps"
  "backend|backend-developer|ollama-cloud/deepseek-v4.1-flash:1214|high||build|server-side code and its unit tests, protocol, lifecycle. Ask: server behaviour, message shapes, CLI wrappers"
  "frontend|frontend-developer|claude-bridge/claude-sonnet-5-5|high||build|client / UI code. Ask: client behaviour, UI state, layout"
  "tests|test-engineer|ollama-cloud/minimax-m3.1-flash|medium||build|tests, harnesses, fixtures, test and deploy docs. Ask: how to test X, fixture questions"
  "senior|senior-developer|claude-bridge/claude-sonnet-5-5|high||build|takes over tasks the main developer could not finish; fixes root causes. Ask: a stuck task handed over after two failed attempts"
  "reviewer|code-reviewer|claude-bridge/claude-opus-5-5|high|$RO|verify|code review of one diff (read-only). Ask: a scoped review"
  "secrev|security-reviewer|claude-bridge/claude-opus-5-5|high|$RO|verify|security review (read-only). Ask: a scoped opinion on a risky plan or diff"
  "debugger|debugger|claude-bridge/claude-sonnet-5-5|high||verify|root cause of failures and flakes. Ask: repros, why does this fail or flake"
)
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/herdr-team-lib.sh"
ht_main "$@"
