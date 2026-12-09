#!/usr/bin/env bash
# Builds the agent image as localhost/herdr-webui-agent with the HOST user's uid/gid (so keep-id mounts keep their owner), then
# prints the image id and digests. The OWNER runs it (rootless podman, never root); needs network once (apt inside the build).
#   usage: build.sh [--tag NAME[:TAG]]       default tag localhost/herdr-webui-agent
set -euo pipefail

die() { echo "build: $*" >&2; exit 1; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
tag="localhost/herdr-webui-agent"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tag) [ "$#" -ge 2 ] || die "--tag needs a value"; tag="$2"; shift 2 ;;
    *) die "unknown argument '$1' (usage: build.sh [--tag NAME[:TAG]])" ;;
  esac
done
[[ "$tag" =~ ^[a-z0-9./:_@-]{1,128}$ ]] || die "the tag '$tag' is not a valid image name"

uid="$(id -u)"; gid="$(id -g)"
[ "$uid" -ne 0 ] || die "refusing to build as root: container sessions are rootless"
[ "$uid" -ge 1000 ] && [ "$gid" -ge 1000 ] || die "uid $uid / gid $gid are below 1000 and would collide with system users of the base image"
command -v podman >/dev/null 2>&1 || die "podman not found in PATH"

podman build --pull=missing --build-arg "UID=$uid" --build-arg "GID=$gid" -t "$tag" -f "$here/Containerfile" "$here"

echo
echo "image    : $tag"
echo "image id : $(podman image inspect "$tag" --format '{{.Id}}')"
echo "digest   : $(podman image inspect "$tag" --format '{{.Digest}}')"
echo "size     : $(podman image inspect "$tag" --format '{{.Size}}') bytes"
echo "user     : agent ($uid:$gid)"
echo
echo "installed packages (dpkg-query -W) of $tag, for your record:"
podman run --rm --pull=never --network none --cap-drop=ALL --security-opt=no-new-privileges --read-only "$tag" dpkg-query -W | sed 's/^/  /'
echo
echo "Set containers.image in config.json only if you used another tag; the default is localhost/herdr-webui-agent."
