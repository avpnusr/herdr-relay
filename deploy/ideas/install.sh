#!/usr/bin/env bash
# Installs the herdr-ideas command and its pi skill for THIS user (no sudo, idempotent, never touches anything it did not create),
# then calls deploy/queue/install.sh for the herdr-queue command (ONE wizard step, TWO commands):
#   ~/.local/share/herdr-webui/ideas-cli/   the program: a COPY of the tree it imports (src/shared/ideas.ts, src/server/ideasfile.ts, src/server/ids.ts, deploy/ideas/herdr-ideas.ts)
#                                           plus dir.ts with the ABSOLUTE data dir baked in and a package.json {"type":"module"}
#   ~/.pi/agent/skills/herdr-ideas/         SKILL.md (running pis must be restarted to load it)
#   ~/.local/bin/herdr-ideas                the wrapper: `exec '<absolute node>' '<absolute program>' "$@"`
#   ~/.local/share/herdr-webui/ideas/       the data dir (mode 0700), the same dir the web app uses
#   (the queue step adds ~/.local/share/herdr-webui/queue-cli, skills/herdr-queue, bin/herdr-queue, the queue data dir)
# Everything is COPIED (no symlinks into the working copy): an agent editing the repo cannot change what every pi loads.
# It refuses (exit 1, naming what it found, changing nothing) to replace a wrapper without our marker line, or a program or skill dir without our marker file.
set -euo pipefail

die() { echo "herdr-ideas install: $*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
# one normal form for every path below and for the baked dir: no `//`, no trailing slash (the web app normalises its ideas dir the same way)
home="$(printf '%s' "$home" | tr -s /)"
while [ "$home" != "/" ] && [ "${home%/}" != "$home" ]; do home="${home%/}"; done
[ "$home" != "/" ] || die "HOME is '/': refusing to install into the root"
# and the real path: the server and the command check the ideas dir with a strict realpath rule, so a HOME behind a symlink (/home -> /var/home) must be baked resolved
home="$(cd "$home" 2>/dev/null && pwd -P)" || die "HOME does not exist or is not a directory"

node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || die "node not found in PATH"
case "$node_bin" in /*) ;; *) die "node resolves to '$node_bin', not an absolute path (alias, function or a relative PATH entry): the wrapper needs the real path" ;; esac

prog="$home/.local/share/herdr-webui/ideas-cli"
skill="$home/.pi/agent/skills/herdr-ideas"
wrapper="$home/.local/bin/herdr-ideas"
data="$home/.local/share/herdr-webui/ideas"
marker=".herdr-webui-installed"
wline="# herdr-webui ideas wrapper"

# only plain path characters: anything else would need escaping in the wrapper or in the baked dir
for p in "$repo" "$home" "$node_bin" "$prog" "$skill" "$wrapper" "$data"; do
  case "$p" in *[!A-Za-z0-9._/+-]*) die "refusing path '$p': only letters, digits and ._/+- are allowed" ;; esac
done
"$node_bin" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || die "Node >= 22.18 is required (the command runs .ts directly), found $("$node_bin" -p process.versions.node 2>/dev/null || echo unknown)"

sources=(src/shared/ideas.ts src/server/ideasfile.ts src/server/ids.ts deploy/ideas/herdr-ideas.ts deploy/ideas/SKILL.md deploy/queue/install.sh deploy/queue/herdr-queue.ts deploy/queue/SKILL.md src/shared/queue.ts src/server/queuefile.ts src/server/assignfile.ts src/server/blobstore.ts src/shared/queueassign.ts src/shared/members.ts src/shared/team.ts src/shared/teampresets.ts src/shared/modellink.ts)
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

share="$home/.local/share/herdr-webui"
if [ -L "$share" ] || { [ -e "$share" ] && { [ ! -d "$share" ] || [ ! -O "$share" ]; }; }; then
  die "$share exists and is not a directory owned by you: not using it"
fi
mkdir -p "$share" "$home/.local/bin" "$home/.pi/agent/skills"
chmod 700 "$share"
stage="$(mktemp -d "$home/.local/share/herdr-webui/.ideas-install.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

# ---- the program: a copy of the tree, the baked dir, a package.json for ESM
mkdir -p "$stage/p/src/shared" "$stage/p/src/server" "$stage/p/deploy/ideas"
cp "$repo/src/shared/ideas.ts" "$stage/p/src/shared/ideas.ts"
for f in members team teampresets modellink; do cp "$repo/src/shared/$f.ts" "$stage/p/src/shared/$f.ts"; done
cp "$repo/src/server/ideasfile.ts" "$stage/p/src/server/ideasfile.ts"
cp "$repo/src/server/ids.ts" "$stage/p/src/server/ids.ts"
cp "$repo/deploy/ideas/herdr-ideas.ts" "$stage/p/deploy/ideas/herdr-ideas.ts"
printf '// written by deploy/ideas/install.sh: the absolute ideas dir this installation reads and writes\nexport const IDEAS_DIR: string | undefined = "%s";\n' "$data" > "$stage/p/deploy/ideas/dir.ts"
printf '{"type":"module"}\n' > "$stage/p/package.json"
printf 'herdr-webui ideas command (installed by deploy/ideas/install.sh)\n' > "$stage/p/$marker"
chmod 755 "$stage/p" "$stage/p/src" "$stage/p/src/shared" "$stage/p/src/server" "$stage/p/deploy" "$stage/p/deploy/ideas"
chmod 644 "$stage/p/src/shared/ideas.ts" "$stage/p/src/shared/members.ts" "$stage/p/src/shared/team.ts" "$stage/p/src/shared/teampresets.ts" "$stage/p/src/shared/modellink.ts" "$stage/p/src/server/ideasfile.ts" "$stage/p/src/server/ids.ts" "$stage/p/deploy/ideas/herdr-ideas.ts" "$stage/p/deploy/ideas/dir.ts" "$stage/p/package.json" "$stage/p/$marker"

# ---- the skill
mkdir -p "$stage/s"
cp "$repo/deploy/ideas/SKILL.md" "$stage/s/SKILL.md"
printf 'herdr-webui ideas skill (installed by deploy/ideas/install.sh)\n' > "$stage/s/$marker"
chmod 755 "$stage/s"
chmod 644 "$stage/s/SKILL.md" "$stage/s/$marker"

# ---- the wrapper
printf '#!/bin/sh\n%s\nexec '"'"'%s'"'"' '"'"'%s/deploy/ideas/herdr-ideas.ts'"'"' "$@"\n' "$wline" "$node_bin" "$prog" > "$stage/w"
chmod 755 "$stage/w"

# ---- swap in: the old program and skill are MOVED ASIDE (never deleted first), the new ones moved in, the wrapper LAST; any failure puts the old ones back
old_p="$prog.old.$$"; old_s="$skill.old.$$"; new_p=0; new_s=0
rollback() {
  if [ "$new_p" = 1 ]; then rm -rf "$prog"; fi
  if [ "$new_s" = 1 ]; then rm -rf "$skill"; fi
  if [ -d "$old_p" ]; then mv "$old_p" "$prog" || echo "herdr-ideas install: could not restore $prog from $old_p" >&2; fi
  if [ -d "$old_s" ]; then mv "$old_s" "$skill" || echo "herdr-ideas install: could not restore $skill from $old_s" >&2; fi
}
abort() { rollback; die "$1 failed: the previous installation was put back"; }
if [ -d "$prog" ]; then mv "$prog" "$old_p" || abort "moving the old program aside"; fi
if [ -d "$skill" ]; then mv "$skill" "$old_s" || abort "moving the old skill aside"; fi
mv "$stage/p" "$prog" || abort "installing the program"; new_p=1
mv "$stage/s" "$skill" || abort "installing the skill"; new_s=1
mv -f "$stage/w" "$wrapper" || abort "installing the wrapper"
rm -rf "$old_p" "$old_s"
[ -d "$data" ] || mkdir -m 700 "$data"
chmod 700 "$data"

echo "installed the program : $prog"
echo "installed the skill   : $skill (restart running pis to load it)"
echo "installed the wrapper : $wrapper (node: $node_bin)"
echo "data dir (0700)       : $data"

# ---- the queue command, as the LAST action: its failure fails the whole installer
if ! bash "$repo/deploy/queue/install.sh"; then
  echo "herdr-ideas install: the herdr-queue installer failed" >&2
  exit 1
fi
