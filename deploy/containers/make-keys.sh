#!/usr/bin/env bash
# Creates the DEDICATED key pair the container sessions use for git signing and as a deploy key
# (spec rev 2, credentials O2): an unencrypted ed25519 pair `container-signing` in a 0700 directory
# (default ~/.config/herdr-webui/container-keys). It NEVER reads or touches ~/.ssh, never overwrites an existing
# key, and prints the PUBLIC key plus the steps to register it. The OWNER runs it; tests run it with HOME = a temp dir.
#   usage: make-keys.sh [--key-dir DIR]
set -euo pipefail

die() { echo "make-keys: $*" >&2; exit 1; }

key_dir=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --key-dir) [ "$#" -ge 2 ] || die "--key-dir needs a value"; key_dir="$2"; shift 2 ;;
    *) die "unknown argument '$1' (usage: make-keys.sh [--key-dir DIR])" ;;
  esac
done

home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
[ -n "$key_dir" ] || key_dir="$home/.config/herdr-webui/container-keys"

# one normal form: absolute, plain characters (no spaces: the path also reaches --mount rows and a unit file), no .. segments
case "$key_dir" in /*) ;; *) die "the key dir '$key_dir' is not an absolute path" ;; esac
case "$key_dir" in *[!A-Za-z0-9._@+=/-]*) die "refusing the key dir '$key_dir': only letters, digits and ._@+=/- are allowed (no spaces)" ;; esac
case "$key_dir" in *//*|*/./*|*/../*|*/.|*/..|*/) die "refusing the key dir '$key_dir': not a normalised path" ;; esac
case "$key_dir" in "$home/.ssh"|"$home/.ssh/"*) die "refusing the key dir '$key_dir': ~/.ssh is never used" ;; esac

# no symlink anywhere in the path: the nearest EXISTING ancestor (or the dir itself) must be its own realpath
anc="$key_dir"
while [ ! -e "$anc" ] && [ ! -L "$anc" ]; do anc="$(dirname -- "$anc")"; done
real="$(realpath -- "$anc")" || die "cannot resolve '$anc'"
[ "$real" = "$anc" ] || die "'$anc' is or contains a symlink (it resolves to '$real'): pass the real path with --key-dir"

command -v ssh-keygen >/dev/null 2>&1 || die "ssh-keygen not found in PATH"
key="$key_dir/container-signing"

if [ -L "$key_dir" ]; then die "the key dir '$key_dir' is a symlink"; fi
if [ -e "$key_dir" ]; then
  [ -d "$key_dir" ] || die "the key dir '$key_dir' exists and is not a directory"
  mode="$(stat -c '%a' "$key_dir")"
  [ "$mode" = "700" ] || die "the key dir '$key_dir' has mode $mode, expected 700 (fix it: chmod 700 '$key_dir')"
  [ "$(stat -c '%u' "$key_dir")" = "$(id -u)" ] || die "the key dir '$key_dir' is not owned by you"
else
  (umask 077; mkdir -p -- "$key_dir")
  chmod 700 -- "$key_dir"
fi

if [ -L "$key" ] || [ -L "$key.pub" ]; then die "a key path in '$key_dir' is a symlink"; fi
if [ -e "$key" ]; then
  [ -f "$key" ] || die "'$key' exists and is not a regular file"
  [ "$(stat -c '%a' "$key")" = "600" ] || die "'$key' has mode $(stat -c '%a' "$key"), expected 600"
  if [ ! -e "$key.pub" ]; then
    (umask 022; ssh-keygen -y -f "$key" > "$key.pub")
  fi
  state="kept (an existing key is never overwritten)"
else
  [ ! -e "$key.pub" ] || die "'$key.pub' exists without a private key: remove it or restore the key"
  (umask 077; ssh-keygen -q -t ed25519 -N "" -C "herdr-webui-container" -f "$key")
  chmod 600 -- "$key"
  state="created"
fi
chmod 644 -- "$key.pub"

pub="$(cut -d' ' -f1,2 "$key.pub")"
fp="$(ssh-keygen -l -f "$key.pub" | cut -d' ' -f2)"
cat <<TXT
container key pair: $state
  private key : $key   (mode 600, unencrypted by design: a host-wide ssh-agent unit holds it; it never enters a container)
  public key  : $key.pub
  fingerprint : $fp

PUBLIC KEY (this is the only part to copy anywhere):
$pub

The owner's own key is never used: this pair exists only for container sessions.

READ THIS BEFORE YOU REGISTER IT. The key is deliberately shared:
  (i)  ONE agent holds it and its socket is visible to EVERY container session. Any container can therefore authenticate as this
       key, sign any data with it, and push to EVERY repository where it is registered as a deploy key. Register it ONLY where you
       accept that, with the least privilege: a read-only deploy key where pushes are not needed, write access only for the
       repositories you choose. (A key per project would need a per-session agent: not what is installed here.)
  (ii) The private key is an unencrypted 0600 file, readable by EVERY process of your user on this host (every host pi / agent / tool),
       so those can use it too. It never enters a container, but it is not protected from your own host processes.

Register it (placeholders: your Git host is git.example.internal, ssh port 2222):
  1. As a SIGNING key, so commits signed by container sessions show as verified:
       Gitea:   Settings > SSH / GPG Keys > Add Key (paste the public key), then verify it if Gitea asks.
       GitHub:  Settings > SSH and GPG keys > New SSH key > Key type "Signing Key".
  2. As a DEPLOY key with write access, per repository the containers should push to:
       Gitea:   Repository > Settings > Deploy Keys > Add Deploy Key (tick "Enable Write Access").
       GitHub:  Repository > Settings > Deploy keys > Add deploy key (tick "Allow write access").
     Never add this key to your user account's login keys if a deploy key is enough.
  3. Install the agent unit (it holds ONLY this key): deploy/containers/install-keys.sh

Verify a container-made signature on the host (no network needed):
  allowed="\$(mktemp)"; printf 'container@example.invalid %s\n' "$pub" > "\$allowed"
  git -c gpg.ssh.allowedSignersFile="\$allowed" log --show-signature -1; rm -f "\$allowed"
  # or on a raw signature file:  ssh-keygen -Y verify -f "\$allowed" -I container@example.invalid -n git -s <sig-file> < <payload>
Optional: let the agent ask before every use:  ssh-add -c $key   (a headless unit cannot answer, so this is off by default).
TXT
