#!/usr/bin/env bash
# Installs the ONE host-wide signing/auth agent for container sessions: creates the dedicated key pair when absent
# (make-keys.sh), renders deploy/containers/herdr-webui-signing-agent.service.in into the user unit dir, reloads systemd and
# enables the unit. The OWNER runs it; tests run it with HOME, every dir and PATH inside a temp dir (stub systemctl).
#   usage: install-keys.sh [--key-dir D] [--agent-dir A] [--unit-dir U]
#   defaults: key dir ~/.config/herdr-webui/container-keys, agent dir ~/.local/share/herdr-webui/signing-agent
#             (the config key signingAgentDir; its socket DIR is what containers mount), unit dir ~/.config/systemd/user
# It never reads ~/.ssh, never overwrites a key, and does nothing outside those three dirs.
set -euo pipefail

die() { echo "install-keys: $*" >&2; exit 1; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
tmpl="$here/herdr-webui-signing-agent.service.in"
[ -f "$tmpl" ] || die "missing template $tmpl"

key_dir=""; agent_dir=""; unit_dir=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --key-dir) [ "$#" -ge 2 ] || die "--key-dir needs a value"; key_dir="$2"; shift 2 ;;
    --agent-dir) [ "$#" -ge 2 ] || die "--agent-dir needs a value"; agent_dir="$2"; shift 2 ;;
    --unit-dir) [ "$#" -ge 2 ] || die "--unit-dir needs a value"; unit_dir="$2"; shift 2 ;;
    *) die "unknown argument '$1' (usage: install-keys.sh [--key-dir D] [--agent-dir A] [--unit-dir U])" ;;
  esac
done

home="${HOME:-}"
[ -n "$home" ] || die "HOME is not set"
case "$home" in /*) ;; *) die "HOME is '$home', not an absolute path" ;; esac
[ -n "$key_dir" ] || key_dir="$home/.config/herdr-webui/container-keys"
[ -n "$agent_dir" ] || agent_dir="$home/.local/share/herdr-webui/signing-agent"
[ -n "$unit_dir" ] || unit_dir="$home/.config/systemd/user"

check_path() { # name path : the same normal form as make-keys.sh (the paths end up in a unit file and in --mount rows)
  local n="$1" p="$2"
  case "$p" in /*) ;; *) die "the $n '$p' is not an absolute path" ;; esac
  case "$p" in *[!A-Za-z0-9._@+=/-]*) die "refusing the $n '$p': only letters, digits and ._@+=/- are allowed (no spaces)" ;; esac
  case "$p" in *//*|*/./*|*/../*|*/.|*/..|*/) die "refusing the $n '$p': not a normalised path" ;; esac
  case "$p" in "$home/.ssh"|"$home/.ssh/"*) die "refusing the $n '$p': ~/.ssh is never used" ;; esac
}
check_dir() { # name path : a directory we create or write: no symlink anywhere in the path (the nearest EXISTING ancestor, or the path itself, must be its own realpath)
  local n="$1" p="$2" anc real
  check_path "$n" "$p"
  anc="$p"
  while [ ! -e "$anc" ] && [ ! -L "$anc" ]; do anc="$(dirname -- "$anc")"; done
  real="$(realpath -- "$anc")" || die "cannot resolve '$anc'"
  [ "$real" = "$anc" ] || die "the $n '$p' is or contains a symlink ('$anc' resolves to '$real'): pass the real path"
}
check_dir "key dir" "$key_dir"
check_dir "agent dir" "$agent_dir"
check_dir "unit dir" "$unit_dir"
sock="$agent_dir/agent.sock"
[ "${#sock}" -le 100 ] || die "the socket path '$sock' is longer than 100 characters (unix socket limit): use a shorter --agent-dir"

agent_bin="$(command -v ssh-agent || true)"; add_bin="$(command -v ssh-add || true)"
for b in "$agent_bin" "$add_bin"; do case "$b" in /*) ;; *) die "ssh-agent and ssh-add must be found in PATH as absolute paths (got '$b')" ;; esac; done
check_path "ssh-agent path" "$agent_bin"
check_path "ssh-add path" "$add_bin"

# 1. the dedicated key pair (refuses a bad key dir; never overwrites)
"$here/make-keys.sh" --key-dir "$key_dir"
key="$key_dir/container-signing"

# 2. the agent dir (its socket DIR is mounted into the containers) and the unit
if [ -L "$agent_dir" ]; then die "the agent dir '$agent_dir' is a symlink"; fi
(umask 077; mkdir -p -- "$agent_dir")
chmod 700 -- "$agent_dir"
(umask 022; mkdir -p -- "$unit_dir")
unit="$unit_dir/herdr-webui-signing-agent.service"
if [ -L "$unit" ]; then die "'$unit' is a symlink"; fi
text="$(cat "$tmpl")"
text="${text//@AGENTDIR@/$agent_dir}"; text="${text//@SOCK@/$sock}"; text="${text//@AGENT@/$agent_bin}"; text="${text//@ADD@/$add_bin}"; text="${text//@KEY@/$key}"
tmp=""
trap 'rm -f -- "$tmp"' EXIT
tmp="$(mktemp "$unit_dir/.herdr-webui-signing-agent.service.XXXXXX")"
printf '%s\n' "$text" > "$tmp"
chmod 644 -- "$tmp"
mv -f -- "$tmp" "$unit"
trap - EXIT

# 3. systemd (user manager)
systemctl --user daemon-reload
systemctl --user enable --now herdr-webui-signing-agent.service

cat <<TXT

signing agent unit : $unit
agent socket       : $sock  (mount the DIRECTORY $agent_dir; set it as signingAgentDir in the config)
It holds only the dedicated key $key. Check it:  SSH_AUTH_SOCK=$sock ssh-add -l
The owner's own key is never used. Register the public key printed above at your Git host (git.example.internal).
Optional: ssh-add -c (confirm every use) is not possible in a headless unit; see the notes in the unit template.
Remember: every container session can use this agent (sign, authenticate, push to every repository where the key is a deploy key),
and every process of your user can read the private key file. Register the public key with least privilege only.
TXT
