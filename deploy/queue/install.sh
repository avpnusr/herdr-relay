#!/usr/bin/env bash
# Installs the herdr-queue command and its pi skill for THIS user (no sudo, idempotent, never touches anything it did not create).
# Called by deploy/ideas/install.sh (ONE wizard step) but works standalone too:
#   ~/.local/share/herdr-webui/queue-cli/   the program: a COPY of the tree it imports (src/shared/queue.ts, src/shared/queueassign.ts, src/shared/team.ts, src/shared/members.ts, src/shared/teampresets.ts, src/shared/modellink.ts, src/server/queuefile.ts, src/server/assignfile.ts, src/server/blobstore.ts, src/shared/ideas.ts, src/server/ideasfile.ts, src/server/ids.ts, deploy/queue/herdr-queue.ts)
#                                           plus dir.ts with the ABSOLUTE queue dir baked in and a package.json {"type":"module"}
#   ~/.pi/agent/skills/herdr-queue/         SKILL.md (running pis must be restarted to load it)
#   ~/.local/bin/herdr-queue                the wrapper: `exec '<absolute node>' '<absolute program>' "$@"`
#   ~/.local/share/herdr-webui/queue/       the data dir (mode 0700), the same dir the web app's worker queue reads and writes
# Everything is COPIED (no symlinks into the working copy): an agent editing the repo cannot change what every pi loads.
# It refuses (exit 1, naming what it found, changing nothing) to replace a wrapper without our marker line, or a program or skill dir without our marker file.
set -euo pipefail

die() { echo "herdr-queue install: $*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
# one normal form for every path below and for the baked dir: no `//`, no trailing slash (the web app normalises its queue dir the same way)
home="$(printf '%s' "$home" | tr -s /)"
while [ "$home" != "/" ] && [ "${home%/}" != "$home" ]; do home="${home%/}"; done
[ "$home" != "/" ] || die "HOME is '/': refusing to install into the root"
# and the real path: the server and the command check the queue dir with a strict realpath rule, so a HOME behind a symlink (/home -> /var/home) must be baked resolved
home="$(cd "$home" 2>/dev/null && pwd -P)" || die "HOME does not exist or is not a directory"

node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || die "node not found in PATH"
case "$node_bin" in /*) ;; *) die "node resolves to '$node_bin', not an absolute path (alias, function or a relative PATH entry): the wrapper needs the real path" ;; esac

prog="$home/.local/share/herdr-webui/queue-cli"
skill="$home/.pi/agent/skills/herdr-queue"
wrapper="$home/.local/bin/herdr-queue"
data="$home/.local/share/herdr-webui/queue"
marker=".herdr-webui-installed"
wline="# herdr-webui queue wrapper"

# only plain path characters: anything else would need escaping in the wrapper or in the baked dir
for p in "$repo" "$home" "$node_bin" "$prog" "$skill" "$wrapper" "$data"; do
  case "$p" in *[!A-Za-z0-9._/+-]*) die "refusing path '$p': only letters, digits and ._/+- are allowed" ;; esac
done
"$node_bin" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || die "Node >= 22.18 is required (the command runs .ts directly), found $("$node_bin" -p process.versions.node 2>/dev/null || echo unknown)"

sources=(deploy/queue/herdr-queue.ts deploy/queue/SKILL.md src/server/queuefile.ts src/server/assignfile.ts src/server/blobstore.ts src/shared/queue.ts src/shared/queueassign.ts src/shared/team.ts src/shared/members.ts src/shared/teampresets.ts src/shared/modellink.ts src/shared/ideas.ts src/server/ideasfile.ts src/server/ids.ts)
for f in "${sources[@]}"; do [ -f "$repo/$f" ] && [ ! -L "$repo/$f" ] || die "missing source file $repo/$f"; done

# ---- refuse BEFORE changing anything: only our own installation may be replaced
if [ -e "$wrapper" ] || [ -L "$wrapper" ]; then
  { [ -f "$wrapper" ] && [ ! -L "$wrapper" ] && grep -qxF "$wline" "$wrapper"; } || die "$wrapper exists and is not our wrapper (no '$wline' line): not replacing it"
fi
for d in "$prog" "$skill"; do
  if [ -e "$d" ] || [ -L "$d" ]; then
    { [ -d "$d" ] && [ ! -L "$d" ] && [ -f "$d/$marker" ] && [ ! -L "$d/$marker" ]; } || die "$d exists and was not installed by this script (no $marker file): not replacing it"
  fi
done
if [ -L "$data" ] || { [ -e "$data" ] && [ ! -d "$data" ]; }; then die "$data exists and is not a plain directory: not using it"; fi
# a previous run that was KILLED may have left an aside dir: the user must look at it - this script never
# deletes anything it did not create in THIS run
for d in "$prog".old.* "$skill".old.*; do
  { [ -e "$d" ] || [ -L "$d" ]; } || continue
  die "$d is left over from an earlier install that was killed: inspect it, keep what you need, remove it, then re-run"
done

share="$home/.local/share/herdr-webui"
if [ -L "$share" ] || { [ -e "$share" ] && { [ ! -d "$share" ] || [ ! -O "$share" ]; }; }; then
  die "$share exists and is not a directory owned by you: not using it"
fi
mkdir -p "$share" "$home/.local/bin" "$home/.pi/agent/skills"
chmod 700 "$share"
stage="$(mktemp -d "$home/.local/share/herdr-webui/.queue-install.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

# ---- the program: a copy of the tree, the baked dir, a package.json for ESM
mkdir -p "$stage/p/src/shared" "$stage/p/src/server" "$stage/p/deploy/queue"
cp "$repo/src/shared/queue.ts" "$stage/p/src/shared/queue.ts"
cp "$repo/src/shared/queueassign.ts" "$stage/p/src/shared/queueassign.ts"
cp "$repo/src/shared/team.ts" "$stage/p/src/shared/team.ts"
for f in members teampresets modellink; do cp "$repo/src/shared/$f.ts" "$stage/p/src/shared/$f.ts"; done
cp "$repo/src/shared/ideas.ts" "$stage/p/src/shared/ideas.ts"
cp "$repo/src/server/queuefile.ts" "$stage/p/src/server/queuefile.ts"
cp "$repo/src/server/assignfile.ts" "$stage/p/src/server/assignfile.ts"
cp "$repo/src/server/blobstore.ts" "$stage/p/src/server/blobstore.ts"
cp "$repo/src/server/ideasfile.ts" "$stage/p/src/server/ideasfile.ts"
cp "$repo/src/server/ids.ts" "$stage/p/src/server/ids.ts"
cp "$repo/deploy/queue/herdr-queue.ts" "$stage/p/deploy/queue/herdr-queue.ts"
printf '// written by deploy/queue/install.sh: the absolute queue dir this installation reads and writes\nexport const QUEUE_DIR: string | undefined = "%s";\n' "$data" > "$stage/p/deploy/queue/dir.ts"
printf '{"type":"module"}\n' > "$stage/p/package.json"
printf 'herdr-webui queue command (installed by deploy/queue/install.sh)\n' > "$stage/p/$marker"
chmod 755 "$stage/p" "$stage/p/src" "$stage/p/src/shared" "$stage/p/src/server" "$stage/p/deploy" "$stage/p/deploy/queue"
chmod 644 "$stage/p/src/shared/queue.ts" "$stage/p/src/shared/queueassign.ts" "$stage/p/src/shared/team.ts" "$stage/p/src/shared/members.ts" "$stage/p/src/shared/teampresets.ts" "$stage/p/src/shared/modellink.ts" "$stage/p/src/shared/ideas.ts" "$stage/p/src/server/queuefile.ts" "$stage/p/src/server/assignfile.ts" "$stage/p/src/server/blobstore.ts" "$stage/p/src/server/ideasfile.ts" "$stage/p/src/server/ids.ts" "$stage/p/deploy/queue/herdr-queue.ts" "$stage/p/deploy/queue/dir.ts" "$stage/p/package.json" "$stage/p/$marker"

# ---- the skill
mkdir -p "$stage/s"
cp "$repo/deploy/queue/SKILL.md" "$stage/s/SKILL.md"
printf 'herdr-webui queue skill (installed by deploy/queue/install.sh)\n' > "$stage/s/$marker"
chmod 755 "$stage/s"
chmod 644 "$stage/s/SKILL.md" "$stage/s/$marker"

# ---- the wrapper
printf '#!/bin/sh\n%s\nexec '"'"'%s'"'"' '"'"'%s/deploy/queue/herdr-queue.ts'"'"' "$@"\n' "$wline" "$node_bin" "$prog" > "$stage/w"
chmod 755 "$stage/w"

# ---- swap in: the old program and skill are MOVED ASIDE into ONE fresh backup dir (a unique mktemp name, so
# two runs can never collide), the new ones moved in, the wrapper LAST; any failure puts the old ones back
backup="$(mktemp -d "$home/.local/share/herdr-webui/.queue-backup.XXXXXX")"
new_p=0; new_s=0
rollback() {
  if [ "$new_p" = 1 ]; then rm -rf "$prog"; fi
  if [ "$new_s" = 1 ]; then rm -rf "$skill"; fi
  if [ -d "$backup/p" ]; then mv "$backup/p" "$prog" || echo "herdr-queue install: could not restore $prog from the backup" >&2; fi
  if [ -d "$backup/s" ]; then mv "$backup/s" "$skill" || echo "herdr-queue install: could not restore $skill from the backup" >&2; fi
  rmdir "$backup" 2>/dev/null || true
}
abort() { rollback; die "$1 failed: the previous installation was put back"; }
if [ -d "$prog" ]; then mv "$prog" "$backup/p" || abort "moving the old program aside"; fi
if [ -d "$skill" ]; then mv "$skill" "$backup/s" || abort "moving the old skill aside"; fi
mv "$stage/p" "$prog" || abort "installing the program"; new_p=1
mv "$stage/s" "$skill" || abort "installing the skill"; new_s=1
mv -f "$stage/w" "$wrapper" || abort "installing the wrapper"
rm -rf "$backup"
[ -d "$data" ] || mkdir -m 700 "$data"
chmod 700 "$data"

echo "installed the program : $prog"
echo "installed the skill   : $skill (restart running pis to load it)"
echo "installed the wrapper : $wrapper (node: $node_bin)"
echo "data dir (0700)       : $data"
