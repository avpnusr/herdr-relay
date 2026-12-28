#!/usr/bin/env bash
# OWNER-RUN: builds the derived install of the pi packages a container session loads, ONE tree (spec rev 2 + A3, [lc40] 4.3):
#   npm install --omit=dev --prefix <data dir>/container-assets/bridge pi-claude-bridge@<v> pi-intercom@<v> pi-ollama-cloud@<v>
# (pi-intercom brings tsx with esbuild's linux-x64 binary). The versions are read from YOUR installed packages (only their
# package.json files are read; nothing else of ~/.pi/agent is touched).
# The result (node_modules, about 500 MB with the SDK's own claude binary) is mounted READ-ONLY at /opt/hw/bridge/node_modules
# in every container session; the owner's own ~/.pi/agent/npm (every package you ever installed) is never mounted.
#   usage: bridge.sh [--from DIR] [--data-dir DIR] [--unlocked]
#     --from      the installed pi-claude-bridge dir (default ~/.pi/agent/npm/node_modules/pi-claude-bridge); pi-intercom and
#                 pi-ollama-cloud are read from its SIBLING dirs (the same node_modules)
#     --unlocked  install from the registry WITHOUT your lock file (see below); never the default
#     --data-dir  the app data dir            (default ~/.local/share/herdr-webui)
# SUPPLY CHAIN: the tree is downloaded from the public npm registry (the registry is forced on the command line, YOUR ~/.npmrc and
# any global npmrc are NOT read: they may carry a registry override or a token) with --ignore-scripts (no install script runs).
# LOCKED mode (the default and the only one without a flag): the subtree of the three packages is cut out of the package-lock.json next
# to YOUR installed pi packages (bridge-lock.mjs, which refuses a link, an entry without an integrity hash and any source other than
# the public npm registry) and installed with `npm ci`: the very versions and integrity hashes you already run. It FAILS CLOSED: no lock
# file, a lock that cannot be cut or a failed `npm ci` stops the script with the old tree kept. Only an explicit `--unlocked` runs
# `npm install <name>@<exact version>` for the three packages, their dependency ranges resolved by npm NOW; it prints UNLOCKED.
# Peer dependencies are not installed (pi supplies them), the musl build of the SDK's claude binary is skipped.
# That code runs inside the container next to the Claude token, so treat it like any dependency you run: compare the printed
# sha256 of node_modules/.package-lock.json with the last run, re-run this script to update, delete <data dir>/container-assets/bridge
# to remove it. The new tree replaces the old one atomically only after a successful install; a failed run keeps the old tree.
set -euo pipefail

die() { echo "bridge: $*" >&2; exit 1; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
from="$home/.pi/agent/npm/node_modules/pi-claude-bridge"
data="$home/.local/share/herdr-webui"
unlocked=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --from) [ "$#" -ge 2 ] || die "--from needs a value"; from="$2"; shift 2 ;;
    --data-dir) [ "$#" -ge 2 ] || die "--data-dir needs a value"; data="$2"; shift 2 ;;
    --unlocked) unlocked=1; shift ;;
    *) die "unknown argument '$1' (usage: bridge.sh [--from DIR] [--data-dir DIR] [--unlocked])" ;;
  esac
done

check_path() { # name path
  local n="$1" p="$2"
  case "$p" in /*) ;; *) die "the $n '$p' is not an absolute path" ;; esac
  case "$p" in *[!A-Za-z0-9._@+=/-]*) die "refusing the $n '$p': only letters, digits and ._@+=/- are allowed (no spaces)" ;; esac
  case "$p" in *//*|*/./*|*/../*|*/.|*/..|*/) die "refusing the $n '$p': not a normalised path" ;; esac
}
check_path "source dir" "$from"
nm="$(dirname -- "$from")"
check_path "data dir" "$data"

node_bin="$(command -v node || true)"; npm_bin="$(command -v npm || true)"
[ -n "$node_bin" ] || die "node not found in PATH"
[ -n "$npm_bin" ] || die "npm not found in PATH"

# name + version from YOUR installed package (the path goes to node as an argument, never into the script text)
pkg_version() { # name dir -> prints the version, or dies
  local n="$1" d="$2" info
  [ -f "$d/package.json" ] || die "no package.json in '$d' (is $n installed? use --from)"
  info="$("$node_bin" --no-warnings -e '
const fs = require("fs");
let p; try { p = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); } catch { console.error("not valid JSON"); process.exit(2); }
if (p.name !== process.argv[1] || typeof p.version !== "string") { console.error("not the " + process.argv[1] + " package"); process.exit(3); }
console.log(p.version);
' "$n" "$d/package.json" 2>&1)" || die "cannot read the package: $info"
  [[ "$info" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "the installed version '$info' of $n is not a plain semver"
  echo "$info"
}
ver="$(pkg_version pi-claude-bridge "$from")"
iver="$(pkg_version pi-intercom "$nm/pi-intercom")"
over="$(pkg_version pi-ollama-cloud "$nm/pi-ollama-cloud")"
specs=("pi-claude-bridge@$ver" "pi-intercom@$iver" "pi-ollama-cloud@$over")

assets="$data/container-assets"
dest="$assets/bridge"
prev="$assets/bridge.prev"
if [ -L "$assets" ] || [ -L "$dest" ] || [ -L "$prev" ]; then die "'$assets', '$dest' or '$prev' is a symlink"; fi
(umask 077; mkdir -p -- "$assets")
chmod 700 -- "$assets"
# [af2-host A4-2 + af2-host-r rev 5 / sec P2-2] keep ONE old generation: running
# containers hold a bind mount of the old tree's inode, so deleting it empties
# /opt/hw/bridge/node_modules inside them. The previous tree is removed only in the
# swap (after a successful install); bridge.prev also restores a missing bridge tree
# after an interrupted swap. Restart container sessions BEFORE running bridge.sh again.
if [ ! -e "$dest" ] && [ -e "$prev" ]; then
  mv -- "$prev" "$dest" || die "could not restore the previous bridge tree from '$prev'"
fi
stage="$assets/.bridge-stage.$$"
npmrc="$assets/.bridge-npmrc.$$"
cleanup() { rm -rf -- "$stage" "$npmrc"; }
trap cleanup EXIT
mkdir -m 700 -- "$stage" "$npmrc"
# two DIFFERENT empty files (npm refuses the same file as user and global config): none of the owner's npm settings or tokens apply
: > "$npmrc/user.npmrc"; : > "$npmrc/global.npmrc"
npm_safe=(--userconfig="$npmrc/user.npmrc" --globalconfig="$npmrc/global.npmrc" --registry=https://registry.npmjs.org/ --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund)

mode="LOCKED"
if [ "$unlocked" = 1 ]; then
  mode="UNLOCKED"
  echo "bridge: installing ${specs[*]} (network: the public npm registry; --unlocked: dependency ranges are resolved NOW, not by your lock)"
  (cd "$stage" && "$npm_bin" install "${npm_safe[@]}" --prefix "$stage" "${specs[@]}")
else
  # the owner's lock file lies next to the node_modules that holds the package: <root>/node_modules/pi-claude-bridge
  lock=""
  case "$from" in */node_modules/pi-claude-bridge) lock="${from%/node_modules/pi-claude-bridge}/package-lock.json" ;; esac
  [ -n "$lock" ] && [ -f "$lock" ] || die "no package-lock.json next to '$from': refusing to install unlocked from the registry. Re-run with --unlocked to accept that (the dependency ranges are then resolved by npm now)"
  cut="$("$node_bin" --no-warnings "$here/bridge-lock.mjs" "$lock" "$stage" "${specs[@]}" 2>&1)" || die "the lock file cannot be used: $cut. Fix it or re-run with --unlocked"
  (cd "$stage" && "$npm_bin" ci "${npm_safe[@]}") || die "the locked install failed (npm ci). Nothing was replaced. Fix the cause or re-run with --unlocked"
fi

for spec in "${specs[@]}"; do
  n="${spec%@*}"; want="${spec##*@}"
  got="$("$node_bin" --no-warnings -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$stage/node_modules/$n/package.json" 2>/dev/null || true)"
  [ "$got" = "$want" ] || die "the installed tree holds $n '$got', expected '$want': nothing was replaced"
done
# pi-intercom runs through tsx, which needs esbuild's linux-x64 binary package (--ignore-scripts leaves no postinstall fallback)
[ -f "$stage/node_modules/tsx/package.json" ] || die "the installed tree has no tsx (pi-intercom needs it): nothing was replaced"
[ -d "$stage/node_modules/@esbuild/linux-x64" ] || die "the installed tree has no @esbuild/linux-x64 (tsx needs it): nothing was replaced"
sdk="$stage/node_modules/@anthropic-ai/claude-agent-sdk/package.json"
sdkver="(not found)"
[ -f "$sdk" ] && sdkver="$("$node_bin" --no-warnings -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$sdk" 2>/dev/null || echo '?')"
bin="$stage/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude"
[ -f "$bin" ] || echo "bridge: warning: the SDK's linux-x64 claude binary is not in the tree (claudeCli must then be configured)" >&2

# swap in: the old tree is moved aside to bridge.prev and kept for running containers;
# the older bridge.prev is removed only here, after a successful install
if [ -e "$prev" ]; then rm -rf -- "$prev"; fi
if [ -e "$dest" ]; then mv -- "$dest" "$prev"; fi
if ! mv -- "$stage" "$dest"; then
  [ -e "$prev" ] && mv -- "$prev" "$dest"
  die "could not move the new tree into place; the old tree was restored"
fi
rm -rf -- "$npmrc"
trap - EXIT

size="$(du -sk -- "$dest" | cut -f1)"
sha="$(sha256sum -- "$dest/node_modules/.package-lock.json" 2>/dev/null | cut -d' ' -f1)"
echo
echo "bridge tree     : $dest/node_modules   (mounted read-only at /opt/hw/bridge/node_modules)"
echo "pi-claude-bridge: $ver (read from $from)"
echo "pi-intercom     : $iver"
echo "pi-ollama-cloud : $over"
echo "claude-agent-sdk: $sdkver"
echo "size            : $((size / 1024)) MiB"
echo "install mode    : $mode$([ "$mode" = LOCKED ] && echo " (npm ci from your package-lock.json: your versions and integrity hashes)" || echo " (npm install of the exact version: dependency ranges were resolved just now)")"
echo "tree sha256     : ${sha:-(no .package-lock.json)}   (node_modules/.package-lock.json: compare with the last run)"
echo "note            : restart container sessions to use the new tree; restart them BEFORE running bridge.sh again (the next run removes the previous tree)"
echo "Supply chain: from the public npm registry only (your npmrc is ignored), scripts disabled; review it, re-run to update."
