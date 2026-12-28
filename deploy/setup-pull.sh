#!/usr/bin/env bash
# The pull phase of `setup.sh update` ([lc41] T8): SOURCED by the door, which then runs the NEW cli.ts in a fresh process. Function-wrapped
# for the same reason as the door (a pull may rewrite this file while it runs): nothing but comments and ONE function at the top level.
# A host agent can write .git/config, so before ANY git call: .git must be a REAL directory and its config must hold no key that runs a program
# or redirects the fetch (the containerpaths.ts denylist, widened). Hardened git: absolute resolved git, a fixed PATH, no system/global config, no
# hooks, no fsmonitor, no pager, no ext-diff/textconv, no signature program, an allowlist of transports, the fetch target pinned to the URL shown
# (and to install.json's), and the merge is `--ff-only` of EXACTLY the commit that was shown and confirmed (no second fetch, no pull.* settings).
# Everything printed from the remote is stripped of control characters. EVERY external command runs with `9>&-` (a child must not keep the door's lock).
#   usage (door): setup_pull GIT NODE REPO CFGDIR [the door's arguments...]; GIT is empty for a checkout without .git.
#   returns 1 = refuse (the reason is on stdout/stderr); after a real pull sets PULL_ARGS=(--prev-commit <old sha> --pulled).
# shellcheck disable=SC2034  # PULL_ARGS is read by the door that sourced this file
setup_pull() {
  local git=$1 node=$2 repo=$3 cfgdir=$4 a force=0 yes=0 dry=0 repin=0 mode=ask old new url shown rec rc st branch ans pin f su sm sch rest auth have ui err legacy ld entries frc idx
  shift 4; PULL_ARGS=()
  for a in "$@"; do case $a in --force) force=1 ;; --yes) yes=1 ;; --pull) mode=yes ;; --no-pull) mode=no ;; --dry-run) dry=1 ;; --repin-remote) repin=1 ;; esac; done
  [ "$dry" = 0 ] || mode=dry # a dry run never pulls, whatever else was passed
  if [ "$repin" = 1 ]; then # re-pinning is the wizard's job after YOU checked the URL: the door neither pulls nor compares the pin, and a pull in the same run is a contradiction
    [ "$mode" != yes ] || { echo "setup: --repin-remote cannot be combined with --pull: re-pin first (update --repin-remote), then pull" >&2; return 2; }
    echo "repin: the pull is skipped; the wizard re-pins the remote"; return 0
  fi
  [ -n "$git" ] || { echo "setup: not a git checkout: no dirty check and no pull (updating from the files as they are)"; return 0; }
  clean() { LC_ALL=C /usr/bin/tr -d '\000-\010\013-\037\177' 9>&-; } # remote-controlled text must not repaint the terminal
  g() { /usr/bin/env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0 \
      "$git" --no-pager --no-optional-locks --git-dir="$repo/.git" --work-tree="$repo" -C "$repo" \
      -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.pager=cat -c log.showSignature=false \
      -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always -c protocol.git.allow=always "$@" 9>&-; }
  scan() { # FILE: git itself parses the config; refuse a key that can run a program, redirect the fetch or rewrite the URL
    local out line k
    [ -e "$1" ] || return 0
    out=$(/usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null "$git" config --file "$1" --no-includes --list 9>&-) \
      || { echo "setup: $1 does not parse: refusing to run git on it" >&2; return 1; }
    while IFS= read -r line; do
      k=${line%%=*}; k=${k,,}
      case $k in
        core.hookspath|core.fsmonitor|core.sshcommand|core.askpass|core.editor|core.pager|core.gitproxy|core.worktree|core.alternaterefscommand) ;;
        gpg.program|gpg.openpgp.program|gpg.x509.program|gpg.ssh.program|gpg.ssh.defaultkeycommand) ;; # only program keys run code: gpg.format, allowedSignersFile, user.signingkey, commit.gpgsign are data
        credential.*|diff.external|sequence.editor|interactive.difffilter|log.showsignature|filter.*|pager.*|include.*|includeif.*|url.*|http.proxy|http.*.proxy) ;;
        diff.*.command|trailer.*) ;; # an external diff driver by another name, and trailer.<token>.cmd (a command run by interpret-trailers)
        http.ssl*|http.*.ssl*|submodule.*) ;; # TLS verification/CA/client-cert knobs (a MITM of the shown range) and submodule settings
        *.proxy|*.sshcommand|*.textconv|*.driver|*.uploadpack|*.receivepack|remote.*.vcs|remote.*:*|protocol.allow|protocol.*.allow) ;;
        alias.*) [[ ${line#*=} == '!'* ]] || continue ;;
        *) continue ;;
      esac
      echo "setup: $1 sets '$k', which can run a program or redirect git: refusing to pull (review the file, or pass --no-pull)" >&2; return 1
    done <<<"$out"
  }
  # the scan, the dirty check and every git call happen ONLY when a pull will really run: --no-pull, --dry-run and the skip notes never touch .git
  case $mode in
    no) return 0 ;;
    dry) echo "setup: dry run: not pulling"; return 0 ;;
    ask)
      [ "$yes" = 0 ] || { echo "setup: not pulling: --yes alone does not imply --pull (pass --pull to pull)"; return 0; }
      [ -t 0 ] || { echo "setup: not pulling: no terminal to ask on (pass --pull or --no-pull)"; return 0; } ;;
  esac
  { [ -d "$repo/.git" ] && [ ! -L "$repo/.git" ]; } || { echo "setup: $repo/.git is not a plain directory (a gitdir file or a symlink): refusing to run git on it (pass --no-pull to update from the files as they are)" >&2; return 1; }
  if [ -e "$repo/.git/commondir" ] || [ -L "$repo/.git/commondir" ]; then
    echo "setup: $repo/.git/commondir exists (git would read its config from another folder): refusing to run git on it (pass --no-pull to update from the files as they are)" >&2; return 1
  fi
  for legacy in remotes branches; do
    ld="$repo/.git/$legacy"
    [ -L "$ld" ] || [ -e "$ld" ] || continue
    if [ ! -d "$ld" ]; then
      echo "setup: $repo/.git/$legacy is not a directory, so it may hold legacy remote files: refusing to run git on it (pass --no-pull to update from the files as they are)" >&2; return 1
    fi
    entries=$(/usr/bin/find "$ld" -mindepth 1 -maxdepth 1 -print -quit 9>&- 2>/dev/null) && frc=0 || frc=$?
    if [ "$frc" != 0 ]; then
      echo "setup: cannot list $repo/.git/$legacy (legacy remote folder), so it may hold files git would use: refusing to run git on it (pass --no-pull to update from the files as they are)" >&2; return 1
    fi
    if [ -n "$entries" ]; then
      echo "setup: $repo/.git/$legacy holds legacy remote files, which git uses instead of the scanned config: refusing to run git on it (pass --no-pull to update from the files as they are)" >&2; return 1
    fi
  done
  scan "$repo/.git/config" || return 1; scan "$repo/.git/config.worktree" || return 1
  idx=$(g ls-files -s) || { echo "setup: git ls-files failed in $repo" >&2; return 1; }
  if [[ $'\n'$idx == *$'\n'"160000 "* ]]; then
    echo "setup: the index holds a gitlink (mode 160000), which git status would enter and run its config: refusing to pull (pass --no-pull to update from the files as they are)" >&2; return 1
  fi
  st=$(g status --porcelain) || { echo "setup: git status failed in $repo" >&2; return 1; }
  if [ -n "$st" ] && [ "$force" = 0 ]; then
    echo "setup: the checkout has local changes (git status --porcelain below); commit or stash them, or pass --force" >&2; printf '%s\n' "$st" | clean >&2; return 1
  fi
  url=$(g config --get remote.origin.url) || { echo "setup: no remote.origin.url: cannot pull (pass --no-pull)" >&2; return 1; }
  shown=$url; ui="" # never print credentials embedded in the URL: drop the userinfo (everything up to the LAST @ of the authority)
  if [[ $url == *://* ]]; then sch=${url%%://*}; rest=${url#*://}; auth=${rest%%/*}; shown=$sch://${auth##*@}${rest#"$auth"}; [[ $auth == *@* ]] && ui=${auth%@*}@; fi
  echo "setup: remote.origin.url = $(printf '%s' "$shown" | clean)"
  case $url in /*|./*|../*|file:*) echo "setup: the remote is a local path, which the hardened pull refuses (protocol.file.allow=never): use a git://, https:// or ssh:// remote, or pull by hand and pass --no-pull" >&2; return 1 ;; -*) echo "setup: refusing a remote URL that starts with '-'" >&2; return 1 ;; esac
  if [[ $url =~ ^[A-Za-z0-9+.-]+:: ]]; then echo "setup: refusing a remote URL with a helper transport (name::address), which can run a program or redirect git (pass --no-pull to update from the files as they are)" >&2; return 1; fi
  f=$cfgdir/install.json
  if [ -e "$f" ] || [ -L "$f" ]; then # the pin: a plain file of ours, mode 0600, strict JSON; remoteUrlSha256 (64 hex) is the pin, a legacy raw remoteUrl is still compared
    if [ -f "$f" ] && [ ! -L "$f" ]; then read -r su sm < <(/usr/bin/stat -c '%u %a' -- "$f" 9>&-); else su=""; sm=""; fi
    if [ "$su" != "$(/usr/bin/id -u 9>&-)" ] || [ "$sm" != 600 ]; then rc=3; else
      pin=$("$node" -e 'let j; try { j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch (e) { process.exit(3); }
        if (typeof j !== "object" || j === null) process.exit(3);
        const h = j.remoteUrlSha256;
        if (h !== undefined && h !== null) {
          if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) process.exit(3);
          process.stdout.write("h:" + h);
        } else if (typeof j.remoteUrl === "string") process.stdout.write("u:" + j.remoteUrl);
        else process.exit(4);' "$f" 9>&-); rc=$?
    fi
  else rc=4; fi
  case $rc in
    0) case $pin in
         h:*) have=$(printf '%s' "$url" | /usr/bin/sha256sum 9>&-); [ "h:${have%% *}" = "$pin" ] || { echo "setup: the remote URL differs from the one install.json pinned (sha256): refusing to pull (fix the remote, or pass --no-pull)" >&2; return 1; } ;;
         *) [ "u:$url" = "$pin" ] || { echo "setup: the remote URL differs from the one install.json recorded: refusing to pull (fix the remote, or pass --no-pull)" >&2; return 1; } ;;
       esac ;;
    4) echo "setup: WARNING remote not pinned: install.json records no remote URL, so the remote is NOT checked against anything" ;;
    *) echo "setup: install.json is unreadable or not a plain 0600 file of yours: run 'setup.sh adopt --force' first (or pass --no-pull)" >&2; return 1 ;;
  esac
  branch=$(g symbolic-ref --short -q HEAD) || { echo "setup: HEAD is detached: cannot pull (pass --no-pull)" >&2; return 1; }
  old=$(g rev-parse HEAD) || return 1
  if ! err=$(g fetch --quiet -- "$url" "refs/heads/$branch" 2>&1 >/dev/null); then # git's own message can quote the URL: the userinfo is cut out of it
    [ -z "$ui" ] || err=${err//"$ui"/}
    printf '%s\n' "$err" | clean >&2; echo "setup: git fetch failed (pass --no-pull to update from the files as they are)" >&2; return 1
  fi
  new=$(g rev-parse 'FETCH_HEAD^{commit}') || return 1
  if [ "$new" = "$old" ] || g merge-base --is-ancestor "$new" "$old"; then echo "setup: already up to date"; return 0; fi
  g merge-base --is-ancestor "$old" "$new" || { echo "setup: cannot fast-forward (local commits diverge from the remote): refusing" >&2; return 1; }
  g log --oneline --no-show-signature "$old..$new" | clean
  g diff --stat --no-ext-diff --no-textconv "$old..$new" -- deploy scripts team-setup package-lock.json | clean
  if [ "$mode" = ask ]; then
    read -r -p "Pull these changes (fast-forward only) up to ${new:0:12}? [y/N] " ans || ans=n
    case $ans in y|Y|yes|YES) ;; *) echo "setup: not pulling"; return 0 ;; esac
  fi
  g merge --ff-only --quiet "$new" || { echo "setup: git merge --ff-only failed" >&2; return 1; } # exactly the commit that was shown: no second fetch
  [ "$(g rev-parse HEAD)" = "$new" ] || { echo "setup: HEAD is not the confirmed commit after the merge" >&2; return 1; }
  PULL_ARGS=(--prev-commit "$old" --pulled)
}
