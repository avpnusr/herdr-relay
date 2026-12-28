#!/usr/bin/env bash
# Writes ~/.config/systemd/user/herdr-webui.service and reloads systemd. The unit runs the deployed release
# (~/.local/share/herdr-webui/app/current, made by `setup.sh deploy`) when there is one, else this checkout, wherever this
# script is run from. A unit it changes is kept as herdr-webui.service.prev.
# It does NOT enable or start the service: do that yourself (see deploy/README.md).
set -euo pipefail

die() { echo "$*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config_dir="$HOME/.config/herdr-webui" # where the service looks (HERDR_WEBUI_CONFIG points there)
node_bin="$(command -v node || true)"
node_dir="$(dirname "${node_bin:-/usr/bin/node}")" # node's directory goes into the unit's PATH

run="$repo" # the folder the unit runs
current="$HOME/.local/share/herdr-webui/app/current"
if [ -e "$current" ] || [ -L "$current" ]; then
  # the LINK path goes into the unit: the next deploy moves the link, not the unit. A broken link never falls back to the checkout.
  # `setup.sh back` and `deploy` refuse a dangling or non-link `current` too: only removing it helps there
  { [ -L "$current" ] && [ -d "$current" ]; } \
    || die "$current is not a release link: remove $current, then run $repo/deploy/setup.sh deploy (or install.sh again to run from the checkout)"
  { [ -f "$current/src/server/main.ts" ] && [ -f "$current/dist/web/index.html" ]; } \
    || die "$current is not a usable release: run '$repo/deploy/setup.sh back'"
  run="$current"
fi

[ -n "$node_bin" ] || die "node not found in PATH"
case "$node_bin" in /*) ;; *) die "node resolves to '$node_bin', not an absolute path (alias, function or a relative PATH entry): the unit needs the real path" ;; esac
# only plain path characters: anything else would need escaping in the unit (%, $, quotes, spaces) or in the substitution
for p in "$run" "$node_bin"; do
  case "$p" in *[!A-Za-z0-9._/+-]*) die "refusing path '$p': only letters, digits and ._/+- are allowed in the unit's paths" ;; esac
done
"$node_bin" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || die "Node >= 22.18 is required (the server runs .ts directly), found $("$node_bin" -p process.versions.node)"
[ -f "$run/dist/web/index.html" ] || die "dist/web is missing: run 'npm ci && npm run build' in $repo first"
[ -f "$config_dir/token.hash" ] || [ -f "$config_dir/setup.code" ] || die "No login token yet: run 'node $run/src/server/main.ts init' once in a terminal first"

notes=""
if [ ! -f "$config_dir/config.json" ]; then
  notes+=$'  - '"$config_dir"$'/config.json not found: the service refuses to start without it. Create it with at least {"herdrBin": "'"$HOME"'/.local/bin/herdr"} (deploy/README.md)\n'
fi

unit_dir="$HOME/.config/systemd/user"
unit="$unit_dir/herdr-webui.service"
mkdir -p "$unit_dir"
text="$(cat "$repo/deploy/herdr-webui.service")"
text="${text//@@NODE@@/$node_bin}"
text="${text//@@NODEDIR@@/$node_dir}"
text="${text//@@REPO@@/$run}"
printf '%s\n' "$text" > "$unit.tmp" || { rm -f "$unit.tmp"; die "could not write the unit"; }
if [ -f "$unit" ] && ! cmp -s -- "$unit.tmp" "$unit"; then # an unchanged unit must not overwrite the saved one
  { cp -- "$unit" "$unit.prev.tmp" && mv -f -- "$unit.prev.tmp" "$unit.prev"; } || { rm -f "$unit.tmp" "$unit.prev.tmp"; die "could not save the old unit"; }
fi
mv -f "$unit.tmp" "$unit" # atomic: an installed unit is never left half-written
systemctl --user daemon-reload

echo "Installed $unit (node: $node_bin, code: $run)."
[ -z "$notes" ] || printf 'Notes:\n%s' "$notes"
cat <<MSG
Next steps:
  systemctl --user enable --now herdr-webui
  journalctl --user -u herdr-webui -f
  loginctl enable-linger \$USER      # so the service survives logout
MSG
