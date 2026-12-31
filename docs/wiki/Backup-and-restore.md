# Backup and restore

> One encrypted file holds the whole service configuration. Copy it to a new host and restore it there, and the new host has the same login, the same paired phones, the same settings, ideas and look.

## What it is

Two commands in the service itself:

```bash
node src/server/main.ts backup backup.hwbak
node src/server/main.ts restore backup.hwbak
```

`backup` writes one file. `restore` reads it back into a host. The file is encrypted with a passphrase you choose, so it is safe to keep on a disk or a USB stick.

The purpose is to **move herdr-webui to a new host, or to another machine, quickly**. A backup against disk failure is a welcome side effect, not the goal.

Both commands run **on the host**, in the checkout of the service. There is **no web endpoint**: nothing is downloaded through the browser, and no secret ever travels over the network.

If your build does not know these commands, update the checkout first.

## What is inside the file

The file is one encrypted archive. The names, the sizes and the counts of the files inside are not visible without the passphrase.

**Always inside:**

- `config.json`: the service configuration
- `settings.json`: your settings (palettes, text size, order, backgrounds, session icons, the alert choices including the two opt-in question and result switches, the monthly spend limits, your saved team presets and the Relay default model). The state file of the pause (`budget-state.json`) is not inside: the server writes it again on its own
- the ideas files of every session
- the activity log (the alerts behind the timeline markers)
- the pictures in the picture store (backgrounds, session icons and your own picture), up to **40 MiB** per backup; each picture beyond the limit is listed as left out ("left out: the pictures are over their size limit")
- the work records of every session: the worker queue log (`queue/<session>.jsonl`), its archive segments (`queue/archive/<session>/NNNNNN.jsonl`) and the mission work log (`work/<session>/log.jsonl`). They are read from the service's data folder (`~/.local/share/herdr-webui`). The records keep assignments, missions, reviews, decisions and the list of handed-in file names, but **not the handed-in files themselves**

**Inside only when you do not use `--no-secrets`:**

- the login token hash (the token itself is never stored)
- the VAPID key of the push notifications
- the push subscriptions of your phones
- the Ollama key file
- the Radius key file
- the container key directory

**Never inside, with or without `--no-secrets`:**

- the **handed-in files** of the deliverables (`work/<session>/blobs/`): the backup lists them as left out ("handed-in files are not backed up"). After a restore into a host without them the viewer shows **File no longer available.**
- the Claude OAuth credentials file (`~/.claude/.credentials.json`)
- the Claude token of the container sessions
- `install.json` (the record of the install on this host)
- the session backends
- the uploaded pictures (`uploads/`)
- the container assets (`container-assets/`)
- the caches (`~/.cache/herdr-webui/`)
- the signing agent and the ideas CLI (installed code and sockets, not state)
- Relay's provider records and test marks (`providers.json`, `provider-marks.json`): after a restore, reconnect local/custom servers and test providers again
- the agent API files (`integrations.json` and `agent-oauth.json` in the config folder and everything under `agent-api/` in the data folder): they are never backed up or written by a restore and are listed as left out when they exist (`config/integrations.json`, `config/agent-oauth.json`, `data/agent-api/*`), so a new host starts with Integrations off and assistants and remote clients are set up again
- pi's own files (`~/.pi/agent/auth.json`, `~/.pi/agent/models.json`): provider keys and local connections live there, pi manages them and Relay's backup does not include them. On the new host sign in or enter keys again and reconnect local servers; a Relay local/custom connection Relay wrote into `models.json` needs its connection record too

**The Claude credentials are not copied.** The path stays in the configuration, but the secret behind it stays on the old host. **Log in to Claude again on the new host.**

A file that does not exist on the source host (for example no `push.json` yet) is skipped and listed. A backup of a fresh install is valid.

## How to use it

### The commands

```
node src/server/main.ts backup <file> [--no-secrets] [--passphrase-file <path>] [--force]
node src/server/main.ts restore <file> [--passphrase-file <path>] [--force] [--dry-run] [--skip-service-check]
```

### The options

| Option | Meaning |
|---|---|
| `--no-secrets` | `backup` only: leave every credential out of the file. See [Without secrets](#without-secrets) |
| `--passphrase-file PATH` | read the passphrase from a file instead of the terminal. The file must be a regular file of yours with mode `0600` and must not be a symlink |
| `--force` | write the file even when it exists (`backup`), or replace existing target files (`restore`) |
| `--dry-run` | `restore` only: do everything except the writes, and print what would happen |
| `--skip-service-check` | `restore` only: do not probe the port of the service. Only needed when another program uses that port |

### The passphrase

- At least **12 characters** on `backup`.
- In a terminal you type it **twice** on `backup` and **once** on `restore`, without echo. Nothing is shown while you type.
- Or you use `--passphrase-file PATH`. The file must be your own regular file with mode `0600`, not a symlink. **Exactly one** trailing newline is removed, so a file made with `echo` works. Keep the passphrase file away from the backup file.
- Never through `argv` and never through the environment: both would leave the passphrase in your shell history or in the process list.
- Without a terminal and without `--passphrase-file` the command refuses.

The passphrase and the key derived from it live in the memory of the command only. They are never logged, never written to a temp file and never part of an error message.

### Moving to a new host

1. On the **old** host, make the backup: `node src/server/main.ts backup backup.hwbak`.
2. On the **new** host, install herdr and the service (the [setup wizard](Setup-wizard.md) or `deploy/install.sh`), but **do not start it**.
3. Copy `backup.hwbak` to the new host.
4. On the new host, try it first: `node src/server/main.ts restore backup.hwbak --dry-run`. It writes nothing and prints what it would do.
5. Restore it: `node src/server/main.ts restore backup.hwbak`.
6. If the restore did not bring a login (an archive made with `--no-secrets`), run `node src/server/main.ts init` and sign in with the new token.
7. Check the lines the restore prints under **check for the new host**: `host`, `allowExternalBind`, `cookieSecure`, `allowedOrigins`, `allowedHosts`. They are copied verbatim. A source that was bound to `0.0.0.0` behind a firewall is exposed on a host without one.
8. Start the service.
9. If you use the quota guard or spend limits: re-run `deploy/quota-guard/install.sh` and restart the pi sessions.
10. Log in to Claude again (the credentials were not copied).
11. Providers and local models: pi's keys and `models.json` and Relay's connections and test marks are not in the backup. Sign in or enter the API keys again, reconnect any Relay local/custom server (it needs the connection record to show **Manage connection**), and run the tests again. See [Install pi and providers](Install-pi-and-providers.md) and [Local models and offline use](Local-models-and-offline.md).
12. On the **old** host: stop or disable the service. See [Two hosts at once](#two-hosts-at-once).

### Two hosts at once

After a restore the **login token and the VAPID key are the same on both machines**, and both hosts accept the same token. Logins are not part of the backup: the restored machine drops the subscriptions that belonged to a login, so sign in there and turn alerts on again on each device. Subscriptions from an earlier version without a login are kept and are alerted by both machines.

**Stop or disable the service on the old host**, or run `node src/server/main.ts rotate` on one of them so that the other one is locked out.

### Without secrets

`--no-secrets` leaves out the login token hash, the VAPID key, the push subscriptions, the Ollama key file, the Radius key file and the container key directory. The backup prints a list of exactly what was left out.

On the new host you set those up by hand:

- the Ollama and the Radius key files: copy them yourself, or create them again at the paths the configuration names
- the container keys: create them again (see [Container sessions setup](Container-sessions-setup.md))
- the login: `node src/server/main.ts init`, then the phones subscribe to the push alerts again

**Work records: what the restore does with them**

- A backup that holds work records **cannot be restored by an older version of herdr-webui**. The old restore refuses the whole backup and writes nothing: `error: entry "…" is not allowed` (for a queue log, an archive segment or a work log). There is no partial restore: update the target host first, then restore.
- The backup's live queue log is **never written as `queue/<session>.jsonl`**. Its segments and the live log become new archive segments with the next free numbers (`queue/archive/<session>/NNNNNN.jsonl`). **After a restore the queue log is history only:** nothing in it is delivered again and an open assignment stays open in the history for ever. Assign open work again if the agents should continue; the pages still show the records.
- A queue or work record the host already holds is skipped ("already there"): a restore on the same host, or twice, adds nothing. An existing work log of the host is kept and the backup's is not written over it ("a work log is already there; it is kept and the one in the backup is not restored"); move the host's log aside and restore again to get the backup's.
- The records have their own limits: **16 MiB** per file, **32 MiB** and **1,000 files** for all work records together. Work logs and live queue logs go first, then the newest archive segments; anything over the limit is listed as left out ("left out: the work records are over their size limit" or "N older segments left out: the work records are over their size limit"), never silently dropped.
- A session whose history on the host cannot be read has its queue records refused; everything else is restored.

## Paths on the new host

The configuration holds absolute paths. If the home directory of the old host was different from the home directory of the new one, every value that pointed under the old home moves to the new home. Each change is printed as `key: old -> new`.

Values **outside** the old home (`/usr/bin/systemctl`, `/opt/...`) are left alone and listed for you to check.

If the rewritten configuration does not pass the validator, the restore stops **before anything is written** and names the key that is wrong.

## Safety

`restore` is careful on purpose:

- It **refuses while the service answers** on its port. Stop the service first.
- It **refuses** when `HERDR_WEBUI_CONFIG` points somewhere else (not with `--dry-run`): the service would otherwise find no login and no configuration after a "successful" restore.
- It **refuses** existing files without `--force` and lists the paths.
- With `--force` every existing file is first copied to `<file>.pre-restore-<stamp>` (mode `0600`) and then replaced. **Those copies hold the OLD secrets: delete them once you have verified the new host.**
- It **never follows a symlink**: the target is checked before every write, also with `--force`.
- Key files (the Ollama and Radius key files and the files in the container key directory) are only written **inside the new home**, and **never over a hidden or login-time path** (`.ssh`, `.config/git`, `.pi`, `.claude`, shell startup files and the like). A key file is **created** only under the config directory (`~/.config/herdr-webui/`, where the setup wizard puts it). A key file at another path is replaced only when it already exists as a regular file of yours with mode `0600`; on a fresh host the restore lists it under **NOT restored** and you copy it by hand. A key path that runs through a directory other users can write to is refused the same way.
- `--dry-run` creates nothing, changes no directory mode and writes no copy.
- Backing up to a USB stick works even on file systems without hard links (FAT, exFAT); there the file keeps whatever permissions the stick gives it, which is fine because it is encrypted.
- It **never rolls back**. The write order is: key files, data, login token, push subscriptions, VAPID key, settings, `config.json` last. If a write fails, the command stops, prints what was written and which `.pre-restore-` copies exist, and exits non-zero. Fix the cause and run `restore --force` again.

## When it refuses

| Message | What it means |
|---|---|
| `wrong passphrase or damaged file` | the passphrase is not the one of this file, or the file is damaged. The text is the same on purpose, so it tells you nothing about which |
| `this backup is from a newer version` | the file was made by a newer build. Update the checkout on the new host |
| `entry "…" is not allowed` | the restore program is older than the backup's work records (a queue log, its archive or a work log). Update the checkout on the new host; an older version refuses the whole backup and writes nothing |
| a limit is hit | the limits are 64 MiB for the file, 2000 entries, 16 MiB per entry and 128 MiB decompressed in total. A bigger archive is refused before anything is decoded |

## Good to know

- The commands live in the service itself (`src/server/main.ts`), next to `init` and `rotate`.
- The configuration is read from the same place the service uses: `HERDR_WEBUI_CONFIG` or `~/.config/herdr-webui/config.json`.
- `backup` reads the configuration through the strict validator: an invalid configuration stops the backup and names the key. `backup` never prints the content of a file.
- The output file is created with mode `0600` and is written completely or not at all.
- **Session icons after going back.** A release from before the session icons does not know the `sessionIcons` setting. If you return to it with `deploy/setup.sh back`, your own icons stay until the first settings change or picture upload on the old version; after that they are lost and you must choose them again. Nothing else is lost. The automatic icons from session names need no stored data.

## See also

- [Setup wizard](Setup-wizard.md): the install on the new host
- [Configuration reference](Configuration-reference.md)
- [Security model](Security-model.md)
- [Troubleshooting](Troubleshooting.md)
