# Diagnostics

> One page (**Diagnostics** in the sidebar foot, also the **System health** tab in Settings) that answers: is this installation healthy, and do the running parts agree on their version?

## What it is

**Settings > System health** is advice, not a gate: it turns real readings of the machine, the running service, the deployed release and the web build into one
verdict line with reasons, plus a list of plain numbers. Nothing here blocks anything - the app keeps working while the page says Not ready.

The page asks the server for a fresh snapshot as soon as it is opened, then every 15 seconds while it is visible; the **Refresh** button asks again at
once. The line under the versions says how old the reading is.

## The verdict

The coloured dot and the word at the top, with the reasons that produce it:

| Verdict | Meaning |
|---|---|
| **Ready** | no rule below applies |
| **Busy** | worth watching; you can keep working |
| **Not ready** | expect failures; fix it soon |
| **Unknown** | no reading: the connection is down, the page just opened, or the reading is older than 45 seconds |

The rules and their exact numbers (each disk rule takes the smaller of its two limits: on a 931 GB disk 19 GB free is Busy, on a 100 GB disk 4 GB free is Not ready):

| Signal | Rule | Verdict |
|---|---|---|
| Disk | free below min(5 GB, 5 % of that disk) | Not ready - *Disk … is almost full* |
| Disk | free below min(20 GB, 15 % of that disk) | Busy - *Disk … is getting full* |
| Quota | **every** provider with a reading is at 100 % or more **and** no money is left to spend | Not ready - *All quotas are used up* |
| Quota | any provider's reading above 90 % | Busy - *A quota is nearly used up* |
| Load | 5-minute load average above 1 per core | Busy - *High load* |
| Memory | free below 10 % of the total | Busy - *Low free memory* |
| herdr sessions | no session is running **and** one is lost (disconnected or incompatible) | Not ready |
| herdr sessions | a lost session next to running ones | Busy - *A herdr session is lost* |
| Container `.git` | a container project was flagged as changed (its next start is refused) | Not ready - *A container project was flagged: review it before its next start* |
| Container `.git` | a container project could not be checked at its stop | Busy - *A container project could not be checked: review it before its next start* |

A GB is 1024³ bytes and the disk row is shown like `df`: *412.3 GB free of 931.5 GB (519.2 GB used, 56 %)*. A provider is not called exhausted while
money is left to spend (an Ollama credit purchase, or a Radius overflow allowance). Stopped sessions are deliberately ignored by the verdict.

**Problems now** appears above the rows when there is something to act on, or when everything it checks is clear. It lists lost sessions with **Open terminals** and blocked agents with **Open agent**. When no agent is blocked, no session is lost, the connection is up and the session list has loaded, it says **No agent is blocked and no session is lost.** The heading is left out while it is still loading. It is the current state only: the browser keeps no history of earlier problems, and there is no communication-health row.

## Summary to share

The **System health** tab also has **Summary to share** with **Show the summary** and **Copy**. It is built on the server from labels, versions, fixed words and dates only: no provider name, id, address, host, path, session, model, key or error text. A local/custom connection appears as `custom endpoint 1`, `custom endpoint 2` and so on (counted by creation time), other providers as `built-in provider 1`, `extension provider 1` or `custom provider 1`; the address column is only the class words **this computer**, **a computer on your network** or **a server on the internet**).

The block starts with `Herdr Relay <version> · pi <version> · model list <ok|failed|models_json>`. Each provider line gives its label, the address class when known, the status word when known, the login word, and `reply test <word|not run> (<YYYY-MM-DD>)` and `tool test ...` from the saved test marks. The last line is `Checks: not read` while the setup checks have not answered, `Failed checks: <ids>` when any check is open, or is left out when all checks passed. The box lists each failed check with **Fix in setup, step N** and each failed test with **Providers & models**, or says **No failed check or test.** If the summary cannot be made it says **The summary could not be made. Try again in a moment.**

## The rows

- **Disk home / Disk root:** real free, total and used bytes of each distinct filesystem (the root row appears only when `/` and your home are on
  different disks).
- **Claude / Ollama / Radius / OpenAI:** the same percent the Usage & budget page derives; *n/a* when a provider is unconfigured or its reading is stale.
- **Load (5 min):** the 5-minute load average per core, with the core count.
- **Memory:** free of total.
- **herdr:** running / stopped / lost session counts.
- **Worker queue:** one line for the selected session with the queue summary the app already has: the session name, the counts **sent from the queue** (open queue entries that were not dropped; assignments recorded without the queue are not counted) and **queued**, **all on hold** or **N on hold**, **N entries skipped** when they apply, and how old the answer is. The row is absent without a readable answer for that session; it adds no request of its own.
- **Agents:** how many agents are working or blocked, over the running sessions.
- **Uptime:** how long the web service has been up.
- **Container projects to review:** a box that appears only when a [container session](Container-sessions-daily-use.md)'s `.git` guard has flagged a project. It lists the session names with the same sentence the app showed in the old Activity feed: *Container session flagged a .git change* or *Container session stopped without the .git review completing*. The names are herdr session names; the box shows no path. It comes from the persisted container state, so it stays until you have reviewed the project and the mark is cleared (see the container page).

## The versions

Four commit ids of the same codebase, each cut to 7 hex characters: **Server running** (read once when the service started: the release's own `release.json`, or the checkout's `.git` before the first deploy), **Deployed** (the commit of the current release, `~/.local/share/herdr-webui/app/current/release.json`, falling back to the checkout's `.git` when no release is deployed), **Web build on disk** (written next to the web bundle at build time), **This browser** (baked into the app this browser loaded).

The one-line summary compares them in a fixed order - an unreadable id first, then Deployed against running, then build against running, then browser
against build:

- *Version could not be read:* one of the four ids is missing (for example a release built from a tarball with no commit, or a build made outside git).
- *A newer release is deployed but not running yet, restart needed:* Deployed differs from the running server - `deploy/setup.sh deploy --no-restart` (or an update where you skipped the restart) switched `app/current`, and the service still runs the old process; restart it.
- *The web build is not from the running code, rebuild and restart:* the build on disk differs from the running server.
- *Reload this app:* the browser bundle differs from the build on disk - reload the page (or reinstall the Home Screen app).
- *Everything is the same version:* all four agree.

## See also

- [Usage and quota](Usage-and-quota.md): where the quota percentages come from.
- [Provider compatibility](Provider-compatibility.md): what the provider status and login words mean.
- [Security model](Security-model.md): what this page reveals and how the version ids are read.
- [Troubleshooting](Troubleshooting.md)
