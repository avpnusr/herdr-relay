# Backup and restore of the service state: design [lc43]

Idea `86f5f345` ("Backup and restore of the service state"). Status: **builder check and Opus design review folded in, waiting for the owner's approval**. Feature tag `[lc43]`.

## Intent and why

The owner wants to **move the configuration to a new host, or to another machine in a short time**. After a restore the new host should have the same login, the same paired phones, the same settings, ideas and look, with as few manual steps as possible. A disk-failure backup is a welcome side effect, not the goal.

The state lives in three places today: `~/.config/herdr-webui/` (config, login, push, keys), `~/.local/share/herdr-webui/` (ideas, activity, backgrounds, uploads, container assets) and `~/.cache/herdr-webui/` (usage readings the pollers rewrite). Nothing exports or imports it; the only "backups" are the hand-made `config.json.bak-*` files.

## Goals

- One command on the host exports the state to **one file**; one command on another host restores it.
- The file is **encrypted with a passphrase** the owner chooses (owner decision). A switch `--no-secrets` leaves every credential out (owner decision).
- Restore on a machine with another user name or home directory rewrites the absolute paths in `config.json` and tells the owner what it rewrote.
- Nothing is overwritten silently; a wrong passphrase or a damaged file is refused before anything is written.
- No new dependency (Node's built-in `crypto` and `zlib`).

## Non-goals

- A "Download backup" button in the web UI or any new network endpoint (a later idea, separate security review).
- Scheduled or incremental backups, upload to a remote store, rotation of old backup files.
- Backing up pi's own files (`~/.pi/`), the herdr sessions themselves, project directories, container project data, `uploads/` (temporary pictures), `container-assets/` (373 MB, rebuilt by the installer) and `~/.cache/herdr-webui/` (the pollers rewrite it).
- Reinstalling the service, its systemd unit or the pi extensions on the new host. Restore prints the next steps (setup wizard or `install.sh`, start the service); it does not run them.
- **The Claude OAuth credentials file (`claudeCredentialsFile`, `~/.claude/.credentials.json`) is never read, copied or backed up**, with or without `--no-secrets`. Only the path stays in `config.json`; the new host logs in to Claude itself.

## Anti-goals (a failure even if it technically works)

- An archive that can be opened without the passphrase, or that leaks a secret into a log, an error message, `argv`, an audit line or a temp file.
- A restore that overwrites the new host's files without saying so, writes anywhere except the two state directories and the named key-file paths (see "Review hardening"), or follows a symlink.

## Approaches considered

- **A. A host command, export and import (chosen by the owner).** `node src/server/main.ts backup <file>` and `restore <file>`; encrypted single file; restore with the service stopped. No new endpoint, secrets never touch the network.
- **B. A "Download backup" button plus the host command for restore.** Convenient from a phone, but a new endpoint that can hand out secrets; restore cannot be a button because the login is inside the backup. Deferred.
- **C. `tar` plus `gpg` or `age` in a shell script.** Least code, but depends on tools on both hosts, and path rewriting and refusing to overwrite are awkward in shell. Rejected.

## What is in the archive

Names are relative to the two roots `config/` (the directory of `config.json`, normally `~/.config/herdr-webui/`) and `data/` (`~/.local/share/herdr-webui/`).

| Class | Entries | With `--no-secrets` |
|---|---|---|
| config | `config/config.json`, `config/settings.json` | included |
| data | `data/ideas/*.jsonl`, `data/activity/events.jsonl`, `data/backgrounds/*` | included |
| identity (secret) | `config/token.hash`, `config/vapid.json`, `config/push.json` | **left out** |
| key files (secret) | the files named by `ollamaKeyFile` and `radiusKeyFile` in `config.json`, and `config/container-keys/*` | **left out** |

With `--no-secrets` the new host runs `init` for a new login token, creates a new VAPID key at first start, and the phones subscribe to push again; the key files are created by the owner on the new host (the config keeps the paths). A short list says exactly what was left out.

A file that is absent on the source (for example no `push.json` yet) is skipped and listed; a backup of a bare install is valid.

## The file format (one file, `.hwbak`)

- Magic line `HWBAK1`, then a header (one JSON line: `version: 1`, `createdAt`, `withSecrets`, the scrypt parameters and salt, the AES-GCM nonce) and the ciphertext. The header is the GCM additional authenticated data, so changing it breaks the authentication.
- The payload is a JSON manifest plus the file contents, gzip-compressed, then encrypted with AES-256-GCM. Key from the passphrase with scrypt (`N=2^17, r=8, p=1`, random 16-byte salt). Everything inside is encrypted: file names, sizes and counts are not visible. The manifest holds the source `home` directory and `configDir`, the entry list (class, relative name, mode, size) and the tool version.
- Caps (checked before decoding and while decompressing): archive at most 64 MiB, at most 2000 entries, 16 MiB per entry, decompressed total at most 128 MiB. A reader refuses anything beyond them (no decompression bombs).
- The output file is created `0600` with `O_EXCL` (an existing file needs `--force`) and is written complete or not at all (temp file plus rename).

## Commands

```
node src/server/main.ts backup <file> [--no-secrets] [--passphrase-file <path>] [--force]
node src/server/main.ts restore <file> [--passphrase-file <path>] [--force] [--dry-run]
```

- **Passphrase:** read from the terminal without echo (twice on `backup`, once on `restore`), or from `--passphrase-file` (must be `0600`, owned by the user, regular file, not a link). Never from `argv` or the environment. Without a terminal and without `--passphrase-file` the command refuses. At least 12 characters on `backup`.
- **Config location:** the same resolution as the service (`HERDR_WEBUI_CONFIG` or `~/.config/herdr-webui/config.json`) so a test or a second install can use its own paths.
- **`backup`** reads `config.json` through the existing strict validator (an invalid config stops the backup naming the key), collects the entries, writes the file, and prints one summary: the file, the entries per class, what `--no-secrets` left out. It never prints file contents.
- **`restore`** runs in this order and stops at the first failure with nothing written: read the header and check the caps; derive the key and decrypt (a wrong passphrase and a damaged file give the same message: "wrong passphrase or damaged file"); check every entry name against the fixed allowlist of classes (see Safety); rewrite and validate the config (below); check for collisions; then write.
- **Collisions:** without `--force`, a target that already exists is a refusal that lists the paths. With `--force`, each existing target is first copied to `<name>.pre-restore-<UTC stamp>` (`0600`) and then replaced. `--dry-run` does everything except the writes and prints what would happen.
- **Service running:** `restore` refuses while the service answers on the configured port of the restored config, so the stopped-service rule is checked, not only documented. Message: stop the service first.
- **Output of `restore`:** the files written, the rewritten config lines, the left-out secrets (if the archive was made with `--no-secrets`), and the next steps: set up the service (setup wizard or `install.sh`), `init` if no login was restored, start the service, re-run `deploy/quota-guard/install.sh` and restart the pi sessions if the quota guard is used.

## Path rewriting on restore

`config.json` holds absolute paths. If the manifest `home` differs from the current home, every string value in `config.json` (all depths, including `containers.*` and `allowedOrigins` untouched because they are not paths) that equals the old home or starts with `<old home>/` gets the old prefix replaced by the new home. Each change is printed as `key: old -> new`. Values outside the old home (`/usr/bin/systemctl`, `/opt/...`) are left as they are and listed as "not under the old home, check them". The rewritten config must pass `validateConfig` (and `configWarnings` is shown) before anything is written; if it does not, the restore stops and names the key.

The key files named by `ollamaKeyFile` / `radiusKeyFile` are restored to their **rewritten** config paths (mode `0600`), parent directories created `0700`. If such a path would lie outside the new home, restore refuses that entry and says so (a backup file must not be able to place a file at an arbitrary path through a crafted config).

## Safety (the allowlist, the hard rules)

- Entries are accepted only if their class and relative name match the table above (`config/config.json`, `config/settings.json`, `config/token.hash`, `config/vapid.json`, `config/push.json`, `config/container-keys/<name>`, `data/ideas/<name>.jsonl`, `data/activity/events.jsonl`, `data/backgrounds/<name>`, and the two key files by role). Names with `..`, a leading `/`, a NUL, a backslash or a name that is not a plain file name are refused. Modes in the manifest are ignored: files are written `0600`, directories `0700`.
- No write follows a symlink: the target directory chain and the target name are checked with `lstat` before each write; a symlink or a non-regular file at a target is a refusal (also with `--force`).
- Writes are temp file in the target directory plus `fsync` plus `rename`.
- The passphrase and the derived key live in memory only; they are not logged, not put into an error, not written to a temp file. An uncaught error prints the fixed reason, never the data.
- The restore does not touch `~/.cache/herdr-webui/`, `~/.claude/`, `~/.pi/` or anything outside the allowlisted paths.

## Roots, write order and the running service (builder-check answers, the lead's calls)

- **Roots.** `config/` is `dirname(configPath)` (`HERDR_WEBUI_CONFIG` or `~/.config/herdr-webui/`). `data/` is `<canonical home>/.local/share/herdr-webui`, exactly like the stores (`ideasfile.ts`, `backgroundstore.ts`, `activityfile.ts` use the realpath of the home). The code takes a `home` seam for tests; the CLI uses the real one. The manifest records both the raw `homedir()` and its realpath; the path rewrite treats a value that starts with either as "under the old home".
- **Write order, no journal.** Checks first, then one ordered loop: key files, data, identity (`push.json` immediately after `token.hash`, because push subscriptions are bound to a fingerprint of the token), `settings.json`, and `config.json` **last**. Every file is written atomically (temp, `fsync`, rename). If a write fails midway the command stops, prints what was written and which `.pre-restore-<stamp>` copies exist, and exits non-zero; it does **not** try to roll back (a rollback is its own source of damage). Fixing the cause and running `restore --force` again is safe.
- **Running service.** The probe is a TCP connect to `host:port` of the **current** `config.json` on this machine (the service that runs today), or of the restored config if there is no current one. Any successful connect is a refusal ("stop the service first"). A different program on that port is a false refusal, so `--skip-service-check` exists and is documented. Pi sessions can append to ideas files without the service; the atomic rename keeps every file whole, so this is accepted and noted in the wiki.
- **Left out on purpose, and listed in the summary:** `config/container-claude-token` (a Claude secret, handled like the OAuth credentials: never included), `config/install.json` and `data/session-backends.json` (they describe this host: restoring them would make the wizard and the container sessions believe things are installed), `data/signing-agent` and `data/ideas-cli` (installed code and sockets, not state). A key file that is absent, a symlink or not a regular file is skipped and listed.
- **Reads on backup** have the semantics of `readPrivateFile`: no symlink, a regular file, owned by the user, bounded; key files at most 4 KiB, ideas and activity files within the stores' own caps.
- **Writes on restore** check each directory below the state root (`config/` or `data/`) with `lstat`: a symlink or foreign owner there is a refusal; the `config/` root itself may be a symlink (a dotfiles-managed `~/.config/herdr-webui` is allowed, as in the setup wizard); the `data/` root may **not** (the stores `ideasfile.ts` and `activityfile.ts` refuse a symlink anywhere in their chain, so data written there would be rejected as `bad_dir`). A directory that exists with a mode wider than `0700` and is owned by the user is tightened to `0700` and the change is printed.
- **Allowlist names** use the stores' own patterns: ideas `<session>.jsonl` (`isSessionName`), backgrounds `<16 hex>.jpg`, `container-keys/<plain name>`, key files at most 4 KiB.
- **Key files outside the source home** (for example `/run/secrets/...`) are skipped at backup and listed as "copy it by hand"; restore only writes key files at a path under the new home. Two keys that name the same path, or a key path that equals another allowlisted file, stop the backup and name the keys.
- **Path rewrite** also splits `sessionPath` at the colons and rewrites each element; values outside the old home are listed.
- **The hard rule on the Radius key.** "Never copied" is the rule for agents and tests. The owner-run `backup` command copies `radiusKeyFile` into the encrypted archive on purpose (the owner chose to include secrets). Agents never run `backup` or `restore` against a real home; tests use fake key files in a temp home.
- **Implementation notes for the builder:** `crypto.scrypt` with `N=2^17` needs `maxmem` raised to about 256 MiB (the default is 32 MiB). `src/server/setup/prompt.ts` is a line reader without echo suppression, so the passphrase prompt needs its own raw-mode reader. `main.ts` runs `serve()` at the top level, so the logic lives in `src/server/backup/` with seams and is tested there, with one spawn test for the wiring.

## Review hardening (Opus design review, all folded in)

**Key files (the one class written outside the two roots).** `ollamaKeyFile`, `radiusKeyFile` and the container `keyDir` live where the config says. Rules, at backup and at restore:
1. The path must be normalised (`resolve(p) === p`, no `..`); the config validator only checks `isAbsolute`, so this is checked here, before the "under the home" test.
2. Containment is checked against `realpath(new home)`; every existing component from the home down to the target is `lstat`-checked (no symlink, owned by the user), the same rule as the state roots.
3. An existing target is replaced, even with `--force`, only if it is a regular file of the user with mode exactly `0600`. Anything else is a refusal (a crafted config cannot make restore replace `~/.bashrc` or `~/.ssh/authorized_keys`).
4. Two keys that name the same path, or a key path that equals an allowlisted state file, stop the backup.
5. The container signing keys come from `containers.credentials.keyDir` (default `config/container-keys`). A non-default `keyDir` is handled as a key directory under these same rules, or, if outside the home, listed as "copy by hand".

**Format, pinned (v1).** The reader accepts exactly: scrypt `N=2^17, r=8, p=1`, salt 16 bytes, GCM nonce 12 bytes, tag 16 bytes at the end (`authTagLength: 16` is set; a shorter tag is refused), header line at most 1 KiB. Every pin failure is refused **before** scrypt runs (no crafted header can make restore spend memory or CPU). The AAD is the raw bytes of the magic line plus the header line exactly as read (never a re-serialised JSON). The whole ciphertext is decrypted and `final()` succeeds **before** `gunzip` or `JSON.parse` (no unauthenticated plaintext reaches zlib). The payload is JSON `{ manifest, files: [{ name, size, data (base64) }] }`, gzip-compressed; duplicate entry names are refused. Every refusal before and after the KDF (bad magic, bad header JSON, a pin failure, a wrong tag) prints the same text, "wrong passphrase or damaged file", except a version field of a newer format ("this backup is from a newer version").

**Caps on both sides.** The writer enforces the reader's caps (64 MiB file, 2000 entries, 16 MiB per entry, 128 MiB decompressed) and refuses at backup time, naming the entry; a backup that the restore would refuse is the worst failure for a migration.

**Passphrase bytes.** Taken literally: no trimming from the terminal; from `--passphrase-file` exactly one trailing `\n` or `\r\n` is removed (so `echo pw > file` matches a terminal-typed one); an empty passphrase is refused; the terminal mode is restored on SIGINT and on exit.

**Service probe.** A TCP connect to `127.0.0.1` and `::1` on the port of the current config (or of the restored one if there is no current config), and to the configured host only if it is a local interface address (`os.networkInterfaces()`); timeout about 1 second. A source host on the same LAN with `allowExternalBind` is therefore never mistaken for the local service. `--skip-service-check` stays.

**`HERDR_WEBUI_CONFIG`.** The systemd unit pins `%h/.config/herdr-webui/config.json`. `restore` (not `--dry-run`) refuses when `HERDR_WEBUI_CONFIG` points elsewhere, like the setup wizard (`setup/cli.ts`), because the service would otherwise find no login and no config after a "successful" restore. Tests use the `home` / config seam.

**Backup output and `.pre-restore` copies.** The output is written to a temp file and published with `linkSync` (fails if the name exists, then the temp is unlinked), so no race clobbers an existing file without `--force`. `.pre-restore-<stamp>` copies are created `O_EXCL` `0600` and bump the stamp on a collision (the `configmerge.ts` pattern); the success output lists them with "they hold the old secrets, delete them when you have verified the new host".

**Binary reads.** Backgrounds (JPEG) and key files are read as buffers (a Buffer variant of `readPrivateFile`); the byte-equal round-trip test covers it.

**Printed after a restore** (next to `configWarnings`): "check for the new host": `host`, `allowExternalBind`, `cookieSecure`, `allowedOrigins`, `allowedHosts` are copied verbatim (a source bound to `0.0.0.0` behind a firewall is exposed on a host without one). And: the login token, the VAPID key and the push subscriptions are now the same on both machines; **stop or disable the service on the old host** (or run `rotate` on one of them), otherwise every alert is sent twice and both hosts accept the same token.

## Parts the owner decided

- Option A (host command, export and import).
- Encrypted with a passphrase, with a switch `--no-secrets` that leaves all credentials out.
- Purpose: moving the configuration to a new host or another machine quickly.

## Calls I made (the owner may change them)

- The answers to the builder check above.
- Include `activity/events.jsonl` (small, keeps the feed) and leave out `uploads/` (temporary).
- scrypt `N=2^17`, passphrase at least 12 characters, file extension `.hwbak`.
- Restore refuses while the service is running; `--force` replaces existing files after copying them to `.pre-restore-<stamp>`.
- The key files named in the config are included in the encrypted archive; the Claude OAuth credentials never are.
- Path rewriting covers only the old home prefix; other differences are listed for the owner to fix.
- The commands live in `main.ts` next to `init` and `rotate`, the code in `src/server/backup/`.

## Left to the builder

Module layout inside `src/server/backup/` (format and crypto, collect, restore, CLI wiring); the terminal prompt code (a raw-mode no-echo reader of its own; `setup/prompt.ts` does not fit: it echoes and trims); exit codes and message wording in the style of `init`/`rotate`; test fixtures; the wiki page (`docs/wiki/Backup-and-restore.md`, linked from the sidebar and README) and the `main.ts` usage text.

## Tests the builder must write

Round trip into a temp home (all classes, byte-equal, mode `0600`); `--no-secrets` contains no secret file and its entries are listed; wrong passphrase and a flipped byte in header, body and tag all give the same refusal and write nothing; caps (oversized archive, too many entries, a decompression bomb); entry-name allowlist (traversal, absolute, NUL, backslash, unknown class); symlink at a target refused, also with `--force`; collision refusal and `--force` with the `.pre-restore` copy; `--dry-run` writes nothing; path rewriting (different home, values outside the old home listed, an invalid rewritten config stops before any write); key files restored at the rewritten path and refused outside the new home; running-service refusal (fake port probe: a loopback connect refuses, a non-local configured host is not probed); key-path rules (a `..` path, a symlinked intermediate directory, an existing non-`0600` or non-regular target, even with `--force`); the writer refuses a backup the reader would refuse (caps); a crafted header (bad N/r/p, oversized header, short tag) is refused before scrypt runs (spy on the KDF); duplicate entry names refused; a file passphrase with one trailing newline works, an empty one is refused; `HERDR_WEBUI_CONFIG` elsewhere refused; a symlinked `data/` root refused, a symlinked `config/` root allowed; two `.pre-restore` copies in one second do not collide; passphrase never in the output or in `argv`; the Claude credentials file never read (spy on the filesystem seam). No network, no real home, no real `~/.config`.
