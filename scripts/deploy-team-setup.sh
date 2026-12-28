#!/usr/bin/env bash
# Copy team-setup/ into the read-only deploy dir that the web UI's trust check accepts (the dev
# checkout is group-writable and refused). Default target = the config key teamSetupDir.
set -euo pipefail
src="$(cd "$(dirname "$0")/../team-setup" && pwd)"
dest="${1:-$HOME/.local/share/herdr-team-setup}"
# [af2-host A4-4] never ship uncommitted edits labelled as HEAD (the copy is the working tree)
if ! git -c core.fsmonitor=false -c core.hooksPath=/dev/null -C "$src" diff --quiet HEAD -- .; then
  echo "team-setup has uncommitted changes" >&2
  exit 1
fi
rev="$(git -c core.fsmonitor=false -c core.hooksPath=/dev/null -C "$src" rev-parse --short HEAD)"
tmp="$(mktemp -d "$dest.new.XXXXXX")"
git -c core.fsmonitor=false -c core.hooksPath=/dev/null -C "$src" ls-files -- herdr-team-full.sh herdr-team-small.sh lib templates specialists.json personas | while read -r f; do
  install -D -m 0644 "$src/$f" "$tmp/$f"
done
chmod 0755 "$tmp/herdr-team-full.sh" "$tmp/herdr-team-small.sh"
echo "from $rev" > "$tmp/DEPLOYED_FROM"
chmod -R go-w "$tmp"; chmod 0755 "$tmp"
rm -rf "$dest.old"; [ ! -e "$dest" ] || mv "$dest" "$dest.old"
mv "$tmp" "$dest"; rm -rf "$dest.old"
# the personas live in the user's pi agents dir (not in the deploy dir): 0644 (the persona trust check refuses group-writable files), each only when absent so the user's edits survive
agents="$HOME/.pi/agent/agents"
# a missing parent is created 0755 whatever the umask (a group-writable chain makes the trust check refuse every persona), and a symlink (even a dangling one) is never written through
(umask 022; install -d -m 0755 "$agents")
for src_persona in "$src"/personas/*.md; do
  persona="$agents/${src_persona##*/}"
  if [ ! -e "$persona" ] && [ ! -L "$persona" ]; then
    install -m 0644 "$src_persona" "$persona"; echo "installed $persona"
  fi
done
echo "deployed $rev -> $dest"
