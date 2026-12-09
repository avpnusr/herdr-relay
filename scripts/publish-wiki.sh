#!/bin/sh
# [lc37] the thin wrapper for the wiki tooling (the real logic is scripts/wiki.ts)
exec node "$(dirname "$0")/wiki.ts" "$@"
