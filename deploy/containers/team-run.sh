#!/bin/bash
# `team-run.sh <session> <roles-csv> <deadline-s> <project dir>`: what the host's `podman exec` runs inside a team container ([lc40]).
# Repeats every argument rule of the host (entry.sh's session rule, the role-key rule, the deadline 1..600, an absolute real project
# dir), then REPLACES itself with `timeout ... herdr-team-full.sh up`: no fork, no setsid, no pid file, so the exec ends exactly when `up`
# ends, with its exit code (124 when the timeout fired). Never evals, never echoes an argument, never prints the environment.
set -eu

refuse() { echo "team-run: invalid arguments" >&2; exit 2; }

[ "$#" -eq 4 ] || refuse
s="$1"; roles="$2"; deadline="$3"; dir="$4"

# the session-name rule of entry.sh / src/server/ids.ts
[[ "$s" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] && [[ "$s" != *..* ]] || refuse
# 1..16 role keys, each ^[a-z][a-z0-9]{0,19}$
[[ "$roles" =~ ^[a-z][a-z0-9]{0,19}(,[a-z][a-z0-9]{0,19}){0,15}$ ]] || refuse
[[ "$deadline" =~ ^[1-9][0-9]{0,2}$ ]] && [ "$deadline" -le 600 ] || refuse
# an absolute, normalised, symlink-free directory that exists
[[ "$dir" =~ ^/[A-Za-z0-9._@+=/-]{1,1024}$ ]] && [[ "$dir" != *..* ]] || refuse
cd "$dir" 2>/dev/null || refuse
[ "$(pwd -P)" = "$dir" ] || refuse

export HERDR_BIN=/usr/local/bin/herdr
exec /usr/bin/timeout -s TERM -k 2 "$deadline" /bin/bash /opt/hw/team/herdr-team-full.sh up --session "$s" --dir "$dir" --roles "$roles"
