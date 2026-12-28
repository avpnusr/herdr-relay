#!/usr/bin/env bash
# The door of the setup wizard ([lc41] T8): `setup.sh [install|update|status|adopt|web] [options]`, and of the release core: `deploy|back` ([lc109]). Thin on purpose: refuse what cannot work, resolve
# node/flock/git with the trusted-binary rule of src/server/setup/resolve.ts, take the lock, run the pull phase for `update`, then EXEC the wizard.
# The whole body is in main() so a pull that rewrites this file cannot corrupt the running bash. EVERY external command runs with `9>&-`: a
# background child of the door would otherwise inherit the lock (fd 9) and keep it after the door is gone. coreutils are called by absolute path.
main() {
  die() { printf 'setup: %s\n' "$*" >&2; exit 1; }
  # resolver:begin  (the bash port of resolveBinary; setup.test.ts runs the shared resolve.table.json through exactly this block)
  chain() { # DIR: every component from / down: a symlink by its owner only, a real dir by the dir rule (only the LAST has no sticky exception)
    local w="" p u m i cs; IFS=/ read -ra cs <<<"${1#/}"
    for i in -1 "${!cs[@]}"; do
      if [ "$i" = -1 ]; then p=/; else w+=/${cs[i]}; p=$w; fi
      [ -d "$p" ] || [ -L "$p" ] || { RB_WHY=not_found; return 1; }
      read -r u m < <(/usr/bin/stat -c '%u %a' -- "$p" 9>&-)
      [ "$u" = 0 ] || [ "$u" = "$uid" ] || { RB_WHY=foreign_owner; return 1; }
      [ -L "$p" ] || [ -d "$p" ] || { RB_WHY=not_found; return 1; }
      if [ ! -L "$p" ] && (( 8#$m & 8#022 )); then (( i != ${#cs[@]} - 1 && u == 0 && (8#$m & 8#1000) )) || { RB_WHY=writable_dir; return 1; }; fi
    done
  }
  rb() { # NAME [REFUSED_DIR...] -> RB_PATH (the PATH hit) and RB_REAL (canonical); on refusal returns 1 with RB_WHY = the table's reason word
    local n=$1 e c r d p u m bad=0 ents; shift; RB_WHY=not_found
    IFS=: read -ra ents <<<"$PATH"
    for e in "${ents[@]}"; do
      case $e in /*) ;; *) bad=1; continue ;; esac
      c=${e%/}/$n; [ -e "$c" ] || [ -L "$c" ] || continue
      [[ $bad == 0 && $e != *//* && $e != */./* && $e != */../* && $e != */. && $e != */.. ]] || { RB_WHY=relative_path_entry; return 1; }
      r=$(/usr/bin/readlink -f -- "$c" 9>&-) || return 1 # the canonical file; the PATH form is checked as well, and only the REAL path is ever exec'd
      [ -f "$r" ] || return 1
      read -r u m < <(/usr/bin/stat -c '%u %a' -- "$r" 9>&-)
      (( 8#$m & 8#111 )) || { RB_WHY=not_executable; return 1; }
      for d in "${e%/}" "${r%/*}"; do for p in "$@"; do [[ ${d:-/} == "$p" || $d == "$p"/* ]] && { RB_WHY=forbidden_dir; return 1; }; done; done
      chain "${e%/}" && chain "${r%/*}" || return 1
      RB_PATH=$c; RB_REAL=$r; return 0
    done
    return 1
  }
  # resolver:end
  (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )) || die "bash >= 4.4 is required (this is $BASH_VERSION)"
  # shellcheck disable=SC2034  # RB_REAL is read by the table test
  local a c1="" dry=0 lk=0 want got tf="" nxt=0 uid repo d config cfgdir data node flock git="" u m RB_PATH RB_REAL RB_WHY PULL_ARGS=() refused=()
  for a in "$@"; do case $a in --help) printf '%s\n' "usage: setup.sh [install|update|status|adopt] [--yes] [--features a,b] [--no-features] [--accept-risk a,b] [--answers FILE]" "  [--dry-run] [--no-start] [--no-restart] [--token-file PATH] [--local] [--origin URL] [--help]   update only: [--pull|--no-pull] [--force] [--accept-token-change] [--repin-remote]   (docs/wiki/Setup-wizard.md)" "       setup.sh web [--local | --origin URL]   (one-command first start: installs, prints URL + setup code)" "       setup.sh wizard-check|wizard-plan|wizard-apply|wizard-fix --request FILE   (the setup engine)" "       setup.sh deploy [<commit>] [--no-restart] | back   (build a commit into its own release folder and run it; back: the one before)"; return 0 ;;
    --pulled|--prev-commit|--prev-commit=*) printf 'setup: %s is set by the door itself and cannot be passed\n' "$a" >&2; return 2 ;;
    --dry-run) dry=1 ;; install|update|status|adopt|web|deploy|back|wizard-check|wizard-plan|wizard-apply|wizard-fix) c1=${c1:-$a} ;; esac; done
  c1=${c1:-install}
  [ "$(/usr/bin/uname -s 9>&-)" = Linux ] || die "this installer supports Linux only"
  uid=$(/usr/bin/id -u 9>&-)
  { [ "$uid" != 0 ] && [ -z "${SUDO_USER:-}${SUDO_UID:-}${DOAS_USER:-}${PKEXEC_UID:-}" ]; } || die "do not run this as root or through sudo/doas/pkexec: it installs a per-user service"
  case ${HOME:-} in /?*) ;; *) die "HOME is not an absolute path" ;; esac
  read -r u m < <(/usr/bin/stat -c '%u %a' -- "$HOME" 9>&-); { [ "$u" = "$uid" ] && ! (( 8#$m & 8#022 )); } || die "HOME must be yours and not writable by group or others"
  config=${HERDR_WEBUI_CONFIG:-$HOME/.config/herdr-webui/config.json}; case $config in /*/*) ;; *) die "HERDR_WEBUI_CONFIG must be an absolute path" ;; esac
  [[ ${BASH_SOURCE[0]} == */* ]] && d=${BASH_SOURCE[0]%/*} || d=.
  repo=$(cd "$d/.." 9>&- && pwd -P) || die "cannot find the checkout"
  cfgdir=${config%/*}; data=$HOME/.local/share/herdr-webui; refused=("$data" "$repo/dist" "$repo/node_modules" "$cfgdir") # the same set as checks.ts refusedDirs, plus the roots and session dirs read below
  grab() { # FILE KEY: the paths of `"KEY": [".."]` / `"KEY": ".."` become refused dirs (a container runs as us and may plant a node there); FAIL CLOSED on anything odd
    local f=$1 k=$2 t y x re x2 n=0 occ; [ -e "$f" ] || return 0
    [ -f "$f" ] && [ ! -L "$f" ] || die "$f is not a plain file"
    read -r u m < <(/usr/bin/stat -c '%u %a' -- "$f" 9>&-); { [ "$u" = "$uid" ] && ! (( 8#$m & 8#022 )); } || die "$f must be yours and not writable by group or others"
    t=$(<"$f"); y=${t//\"$k\"/}; occ=$(( (${#t} - ${#y}) / (${#k} + 2) )); re="\"$k\"[[:space:]]*:[[:space:]]*(\\[[^]]*\\]|\"[^\"]*\")"
    while [[ $t =~ $re ]]; do
      x=${BASH_REMATCH[1]}; t=${t#*"${BASH_REMATCH[0]}"}; n=$((n + 1))
      while [[ $x =~ \"([^\"]*)\" ]]; do x2=${BASH_REMATCH[1]}; [[ $x2 =~ ^/[A-Za-z0-9._@+=/-]+$ ]] || die "$f: a \"$k\" entry is not a plain absolute path"; refused+=("$x2"); x=${x/\"$x2\"/}; done
      [[ $x =~ ^[][[:space:],]*$ ]] || die "$f: unexpected content in \"$k\""
    done
    [ "$k" != roots ] || [ "$n" = "$occ" ] || die "$f: \"roots\" is present but cannot be read: refusing (fail closed)"
  }
  grab "$config" roots; grab "$data/session-backends.json" dir; grab "$cfgdir/session-backends.json" dir
  rb node "${refused[@]}" || die "node: $RB_WHY (it must come from an absolute, root- or user-owned PATH directory that nobody else can write to)"
  node=$RB_REAL; unset NODE_OPTIONS NODE_PATH
  "$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 9>&- || die "Node >= 22.18 is required"
  case $c1 in install|update|adopt|web|wizard-apply|wizard-fix) lk=$((1 - dry)) ;; deploy|back) lk=1 ;; esac # status, wizard-check/plan and --dry-run need no lock (and write nothing)
  if [ "$lk" = 1 ]; then
    rb flock "${refused[@]}" || die "flock: $RB_WHY (install util-linux)"; flock=$RB_REAL
    # refuse BEFORE anything is created (the same texts and exit 2 as the wizard): a config dir the service never reads, a --token-file that cannot work
    want=$(/usr/bin/readlink -f -- "$HOME/.config/herdr-webui" 9>&-) || want=$HOME/.config/herdr-webui; got=$(/usr/bin/readlink -f -- "$cfgdir" 9>&-) || got=$cfgdir
    [ "$got" = "$want" ] || { printf 'refused: HERDR_WEBUI_CONFIG points at %s but the service only ever reads %s (the unit pins %%h/.config/herdr-webui/config.json) - unset it or point it there\n' "$cfgdir" "$want" >&2; return 2; }
    for a in "$@"; do [ "$nxt" = 1 ] && tf=$a; nxt=0; [ "$a" = --token-file ] && nxt=1; done
    if [ "$c1" = install ] && [ -n "$tf" ]; then
      d=${tf%/*}; read -r u m < <(/usr/bin/stat -c '%u %a' -- "$d" 2>/dev/null 9>&-)
      { [[ $tf == /* ]] && [ -d "$d" ] && [ ! -L "$d" ] && [ "$u" = "$uid" ] && [ "$m" = 700 ] && [ ! -e "$tf" ] && [ ! -L "$tf" ]; } || { printf "refused: --token-file's directory %s must be an existing 0700 directory owned by this user, and the file must not exist yet\n" "$d" >&2; return 2; }
    fi
    [ -e "$cfgdir" ] || (umask 077; /usr/bin/mkdir -p -- "$cfgdir" 9>&-) || die "cannot create $cfgdir"
    read -r u m < <(/usr/bin/stat -c '%u %a' -- "$cfgdir" 9>&-); { [ -d "$cfgdir" ] && [ ! -L "$cfgdir" ] && [ "$u" = "$uid" ] && [ "$m" = 700 ]; } || die "$cfgdir must be a real directory of yours with mode 0700 (chmod 700 it)"
    [ ! -L "$cfgdir/.setup.lock" ] || die "$cfgdir/.setup.lock is a symlink"
    exec 9>>"$cfgdir/.setup.lock" || die "cannot open the lock file"
    "$flock" -n 9 || die "another setup is running (lock: $cfgdir/.setup.lock)"
    export HERDR_SETUP_LOCK_FD=9
  fi
  if [ "$c1" = update ]; then # dirty check + optional pull, then the NEW cli.ts runs in a fresh process
    if [ -e "$repo/.git" ] || [ -L "$repo/.git" ]; then rb git "${refused[@]}" || die "git: $RB_WHY"; git=$RB_REAL; fi
    # shellcheck disable=SC1091  # the pull block of the same checkout
    . "$repo/deploy/setup-pull.sh" || die "cannot load setup-pull.sh"
    setup_pull "$git" "$node" "$repo" "$cfgdir" "$@" || exit $? # sets PULL_ARGS (--prev-commit <sha> --pulled) only when a pull ran
  fi
  case $c1 in deploy|back) export HERDR_WEBUI_CONFIG=$config; exec "$node" "$repo/src/server/setup/release.ts" "$@" ;; esac
  exec "$node" "$repo/src/server/setup/cli.ts" "$@" "${PULL_ARGS[@]}"
}
main "$@"; exit $?
