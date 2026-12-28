#!/usr/bin/env bash
# Copy team-setup/ into the read-only deploy dir that the web UI's trust check accepts (the dev
# checkout is group-writable and refused). Default target = the config key teamSetupDir.
# [S10/P6] decide by <repo>/.git, never by asking git: a release (no .git) needs a valid
# release.json with a 40-hex commit and copies the same fixed list of paths; symlinks and
# missing files refuse.
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
src="$(cd "$script_dir/../team-setup" && pwd)"
repo="$(cd "$script_dir/.." && pwd)"
dest="${1:-$HOME/.local/share/herdr-team-setup}"
tmp=""
cleanup() { [ -n "$tmp" ] && rm -rf -- "$tmp"; }
trap cleanup EXIT
if [ -e "$repo/.git" ]; then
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
else
  command -v node >/dev/null 2>&1 || { echo "team-setup release needs node to read release.json" >&2; exit 1; }
  if [ -L "$repo/release.json" ] || [ ! -f "$repo/release.json" ]; then
    echo "team-setup release: release.json is missing or a symlink" >&2; exit 1
  fi
  rev="$(node -e '
const fs = require("fs");
const path = require("path");
let j;
try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch { process.exit(1); }
if (!j || typeof j !== "object" || Array.isArray(j)) process.exit(1);
if (Object.keys(j).sort().join(",") !== "builtAt,commit,source,v" || j.v !== 1) process.exit(1);
if (typeof j.commit !== "string" || !/^[0-9a-f]{40}$/.test(j.commit)) process.exit(1);
if (typeof j.source !== "string" || !j.source.startsWith("/") || j.source.length > 1024 || /[\x00-\x1f\x7f]/.test(j.source) || j.source !== path.resolve(j.source)) process.exit(1);
if (typeof j.builtAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(j.builtAt) || Number.isNaN(Date.parse(j.builtAt))) process.exit(1);
process.stdout.write(j.commit);
' "$repo/release.json" 2>/dev/null)" || { echo "team-setup release: release.json is missing or invalid (needs a 40-hex commit)" >&2; exit 1; }
  tmp="$(mktemp -d "$dest.new.XXXXXX")"
  for entry in herdr-team-full.sh herdr-team-small.sh specialists.json lib templates personas; do
    p="$src/$entry"
    if [ -L "$p" ]; then echo "team-setup/$entry is a symlink" >&2; exit 1; fi
    if [ ! -e "$p" ]; then echo "team-setup/$entry is missing" >&2; exit 1; fi
    if [ -d "$p" ]; then
      bad="$(find "$p" -mindepth 1 ! -type d ! -type f -print -quit)"
      if [ -n "$bad" ]; then echo "team-setup/$entry contains a symlink or special file: ${bad#"$src"/}" >&2; exit 1; fi
      if [ -z "$(find "$p" -type f -print -quit)" ]; then echo "team-setup/$entry is missing files" >&2; exit 1; fi
      while IFS= read -r -d '' f; do
        rel="${f#"$src"/}"
        install -D -m 0644 "$f" "$tmp/$rel"
      done < <(find "$p" -type f -print0)
    elif [ -f "$p" ]; then
      install -D -m 0644 "$p" "$tmp/$entry"
    else
      echo "team-setup/$entry is not a regular file or directory" >&2
      exit 1
    fi
  done
fi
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
