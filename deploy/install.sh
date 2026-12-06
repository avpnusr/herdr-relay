#!/usr/bin/env bash
# Writes ~/.config/systemd/user/herdr-webui.service for this checkout and reloads systemd.
# It does NOT enable or start the service: do that yourself (see deploy/README.md).
set -euo pipefail

die() { echo "$*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config_dir="$HOME/.config/herdr-webui" # where the service looks (HERDR_WEBUI_CONFIG points there)
node_bin="$(command -v node || true)"
node_dir="$(dirname "${node_bin:-/usr/bin/node}")" # node's directory goes into the unit's PATH

[ -n "$node_bin" ] || die "node not found in PATH"
case "$node_bin" in /*) ;; *) die "node resolves to '$node_bin', not an absolute path (alias, function or a relative PATH entry): the unit needs the real path" ;; esac
# only plain path characters: anything else would need escaping in the unit (%, $, quotes, spaces) or in the substitution
for p in "$repo" "$node_bin"; do
  case "$p" in *[!A-Za-z0-9._/+-]*) die "refusing path '$p': only letters, digits and ._/+- are allowed in the unit's paths" ;; esac
done
"$node_bin" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || die "Node >= 22.18 is required (the server runs .ts directly), found $("$node_bin" -p process.versions.node)"
[ -f "$repo/dist/web/index.html" ] || die "dist/web is missing: run 'npm ci && npm run build' in $repo first"
[ -f "$config_dir/token.hash" ] || die "No login token yet: run 'node $repo/src/server/main.ts init' once in a terminal first"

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
text="${text//@@REPO@@/$repo}"
printf '%s\n' "$text" > "$unit.tmp" || { rm -f "$unit.tmp"; die "could not write the unit"; }
mv -f "$unit.tmp" "$unit" # atomic: an installed unit is never left half-written
systemctl --user daemon-reload

echo "Installed $unit (node: $node_bin)."
[ -z "$notes" ] || printf 'Notes:\n%s' "$notes"
cat <<MSG
Next steps:
  systemctl --user enable --now herdr-webui
  journalctl --user -u herdr-webui -f
  loginctl enable-linger \$USER      # so the service survives logout
MSG
