# Development and testing

> Build the project, run the unit tests and the browser tests, run the container tests from a copy of the checkout, and find your way around the code.

## What it is

herdr-webui is a Node service (TypeScript, run directly by Node 22.18 or newer, no build step for the server) and a Preact client built with Vite.
There are three kinds of tests: **unit tests** (fast, no external tools), **browser end-to-end tests** (a real herdr session and a real Chromium)
and **container tests** (a real Podman and a real systemd user manager). This page shows how to run each.

## How to use it

### The commands

```bash
npm ci --ignore-scripts      # install the packages
npm run build                # build the checkout's client into dist/web (a release is built by deploy/setup.sh deploy)
npm test                     # unit tests (src, deploy, web, scripts); takes several minutes (over 9,000 tests)
npm run e2e                  # browser tests against a throwaway herdr session
npm run dev                  # the Vite dev server for the client
npx tsc --noEmit             # type check
```

**`npm run build` replaces `dist/web` in the checkout.** Before the first `deploy`, a service that runs from the checkout serves that folder, so never build in the checkout your live service runs from while you are testing. Once the service runs a release (`~/.local/share/herdr-webui/app/current`, after `deploy/setup.sh deploy`, or `deploy --no-restart` with `deploy/install.sh` and a restart), a checkout build is harmless to it; a real deployment is `deploy/setup.sh deploy` (or `update`), which builds its own copy under `~/.local/share/herdr-webui/app/releases/`. Use a copy for tests either way.

### Unit tests

`npm test` runs `node --test` over `src/**/*.test.ts`, `deploy/**/*.test.ts`, `web/**/*.test.ts` and `scripts/**/*.test.ts`. They need no Podman, no systemd and no root.
Container logic is tested with a fake Podman (a state file and an argv log), a fake systemd runner and injected file system seams, so the exact `podman`
command line and the mount table are pinned without starting anything. Run one file with `node --test path/to/file.test.ts`.

### Browser end-to-end tests

`npm run e2e` runs every file in `tests/e2e/` one after another (`--test-concurrency=1`, a 240 s timeout per test). It starts the real app with a
real Chromium (through `playwright-core`) against a **throwaway herdr session**. You need:

- the built client (`npm run build`), herdr 0.9.5 at `~/.local/bin/herdr` or on `PATH`, and a Chromium. The harness looks for the Playwright browser
  cache and adds user-space libraries to the library path when they exist;
- a shell of any kind. The harness strips every `HERDR_*` variable, so it also works inside a herdr pane.

The harness starts `herdr --session webui-test-<id> server`, creates a temporary config (a free port, `cookieSecure: false`), runs `init` to get a
token, logs in once through the API and reuses the cookie. Afterwards it stops and deletes every throwaway session it made and removes its temp
directory, also on a crash or Ctrl-C. **Safety:** every herdr call is checked first and refused unless the session is named `webui-test-<letters/digits>`,
so the tests never touch your real sessions. Wrap manual runs in `timeout 2400` so a hang cannot block your shell, and run one file with
`node --test --test-concurrency=1 --test-timeout=240000 tests/e2e/<file>.test.ts`. A full run is about 20 to 25 minutes (over 600 tests, plus the container rows' timeouts when an image is present).

The table of every test and what it checks is in [docs/e2e.md](../e2e.md).

### Container tests

Two files need Podman: `tests/integration/container.test.ts` (real shapes of `podman inspect`, the pin proof, the real systemd unit behavior; **outside**
the `npm test` and `npm run e2e` globs on purpose) and `tests/e2e/container.test.ts` (a container session in a real browser; part of `npm run e2e`).
Both **skip with a clear line** instead of failing when something is missing. The integration file skips without Podman, without the image or
without a systemd user manager. The e2e also skips without cgroup delegation of `cpu memory pids`, without a pi install to mount read-only, or
without a writable `/dev/shm`. A skip is **not** a pass: at a release both must really run.

**Build the image once** (`deploy/containers/build.sh`, see [setup](Container-sessions-setup.md#2-build-the-image)); set `TEST_CONTAINER_IMAGE` to use another tag
and `TEST_PODMAN_BIN` for another binary. Then run from **a copy of the checkout**, never from the live one:

```bash
D="$HOME/.cache/hw-run-container"; rm -rf "$D"; mkdir -p "$D"
git archive HEAD | tar -x -C "$D"          # the committed tree; copy uncommitted test files over it if needed
ln -s "$PWD/node_modules" "$D/node_modules"
(cd "$D" && npm run build)
(cd "$D" && timeout 1100 node --test --test-concurrency=1 --test-timeout=600000 \
   tests/integration/container.test.ts tests/e2e/container.test.ts)
rm -rf "$D"
```

Three rules come from how the proxy unit and the sockets work:

1. **The copy must be under your home, not under `/tmp`.** The proxy unit has a private `/tmp`, so a script under `/tmp` is invisible to it
   (`Cannot find module`).
2. **The e2e harness uses a short home under `/dev/shm`** (it starts with `shortBase`), because a container's socket path must fit 107 characters and
   because a home under `/tmp` breaks the unit (`status=226/NAMESPACE`).
3. **Session names stay short.** With the harness home under `/dev/shm` (16 characters, so a data directory of 41) the limit is 21 characters, and
   the test uses exactly that. The rule is data directory length + 45 + name length at most
   107 ([session names](Container-sessions-daily-use.md#session-names)).

The e2e writes **fake** credentials only (fake token, fake keys, example hosts) into temporary directories and refuses a credentials path under your real
home. The container e2e runs these rows in order, sharing one container session: forbidden folders, create from the dialog, works like a session (a
pty size check), isolation seen from inside the pane, network, the planted-symlink proof, a restart of the web UI (the container is re-adopted and
a second Start answers that it exists), stop and start with a corrupt mode file, the cap and limits, and delete.

**Clean up after a run:** `podman ps -a` shows no `herdr-webui-*` containers, `systemctl --user list-units 'herdr-webui-*'` shows no test units, and
your real `~/.local/share/herdr-webui/container-*` directories are untouched. Remove the copy and any test image you built on purpose.

### Background notes

Findings and design notes that explain why the code behaves as it does. They are historical records written while the features were built:

- [herdr behavior we rely on](../spike-m0.md): what was verified against herdr 0.9.5 (protocol 22): sockets, the CLI, events.
- [Session lifecycle results](../spike-lifecycle.md): how sessions are started as systemd units and what was measured.
- [Fill mode against the herdr terminal UI](../spike-fill-tui.md): what happens when a web view resizes a pane that a TUI also shows.
- [Push alert trace](../spike-push-trace.md): which agent statuses a lead really reports, and why only "Finished" fires in practice.
- [Reply box trace](../spike-reply-trace.md) and [tab rename trace](../spike-tab-rename-trace.md): how herdr's prompt and rename calls behave.
- [Quota guard facts](../spike-quota-guard.md) and the [live check](../live-quota-guard.md): the facts and the six-minute wait test behind the guard.
- [Terminal backgrounds](../spike-terminal-backgrounds.md) and the [badge path in headless Chromium](../spike-activity-badge.md).
- Container sessions: [isolation](../spike-container-isolation.md), [network](../spike-container-network.md) and
  [sessions in Podman](../spike-container-sessions.md).
- The design documents, one per feature, are in [the design documents folder](../superpowers/specs/); the main ones are the
  [overall design](../superpowers/specs/2026-11-28-herdr-webui-design.md), the
  [session lifecycle](../superpowers/specs/2026-11-28-session-lifecycle-and-pane-frames-design.md) and the
  [container sessions design](../superpowers/specs/2026-12-08-container-sessions-design.md).

### Screenshots for the docs

`docs/screenshots/` is produced by `scripts/shoot-docs.mts`, which runs a fully **isolated demo**: its own herdr config directory, its own home and its
own app server, all under `/tmp/demo`, with made-up content, so nothing of your real machine (sessions, users, hosts, paths) can show up. It refuses to
start when `/tmp/demo` exists and removes only what it created. It needs the built client, herdr 0.9.5 on your `PATH` and a Chromium. Run it from **a copy of the
checkout** that you built there (see the container tests above), then copy the new pictures back:

```bash
(cd "$D" && timeout 600 node scripts/shoot-docs.mts)       # D is the build copy; the pictures land in $D/docs/screenshots
```

The Home and Setup pictures (`home-desktop.png`, `setup-*-desktop.png`, `phone-home.png`, `phone-setup-*.png`) come from `node scripts/shoot-docs-setup.mts`, which needs no server or herdr; the avatar animations come from `scripts/shoot-docs-avatars.mts <existing output dir>`.

For the background pictures set `DOCS_BG_PICTURE=<path to a JPEG>`; the file is only read. Without it those shots are skipped and the rest still run. `node scripts/make-docs-bg.mts /tmp/docs-bg.jpg` draws a neutral picture for that. The Team room pictures (`team-room-*.png`, `command-menu.png`, `room-queue.png`) come from
`scripts/shoot-docs-room.mts`: it starts fake `pi` agents (a `sleep` named `pi`) in the demo herdr, plants their session files and a worker queue, and shoots the room;
`DOCS_ONLY_ROOM=1` runs only those shots. With `DOCS_THEMES_DIR=<dir>` it also saves the desktop room as `light.png` and `dark.png` for the blended `team-room-themes.png`.
The Team Room 3.0 pictures (`new-assignment-dialog.png`, `mission-page.png`, `deliverable-viewer.png`, `activity-highlights.png`, `team-member-menu.png`, `team-add-member.png`) come from `scripts/shoot-docs-work.mts`,
called at the end of `shoot-docs.mts`: it seeds the demo home with a mission, assignments, deliverables and queue events through the product's file rules, restarts the demo app and shoots them. A full run takes a few minutes.

### Where things are

| Path | What |
|---|---|
| `src/server/` | the service: HTTP and WebSocket, login, the herdr client, the session lifecycle, push, usage, the container runtime and proxy |
| `src/shared/` | code used by both server and browser (the container reasons, the activity vocabulary, settings rules) |
| `web/src/` | the Preact client; `web/` also holds the Vite config and the static files |
| `deploy/` | the systemd unit, `install.sh`, `setup.sh` (wizard plus `deploy` and `back`), the release helpers under `src/server/setup/`, the Caddy example, the quota guard, `herdr-ideas` and `herdr-queue` installers, and `deploy/containers/` (image, signing agent, bridge) |
| `tests/e2e/`, `tests/integration/` | the browser and container tests |
| `docs/` | the guides and design notes; `docs/wiki/` is the source of this wiki, `docs/screenshots/` its pictures |
| `scripts/` | helper scripts (screenshots, probes, the wiki tool) |

### Editing the wiki

The pages are plain Markdown files in `docs/wiki/`. Link between pages with the flat file name of the target page and `.md` (for example the target `Install.md`), to repository files with a relative
path, and never with `[[...]]` wiki links. `node scripts/wiki.ts check` finds broken links, missing pictures, pages that are not in the sidebar and text
that must not be published.

## Good to know

- Everything in the examples is a placeholder: `myproject`, `/home/<user>`, `git.example.internal`. The install pages use LAN examples such as
  `192.168.1.x`; the container pages use only documentation ranges and example names. Keep it that way in anything you add.
- The unit tests of the container code use fakes, so they do **not** prove the real shapes of Podman and systemd. That is why the integration file
  exists: it checks the real `podman inspect` output, the real unit states and the real kernel behavior. When you change container code, run both.
- A throwaway test never uses the `default` session or any session you did not create for the test.

## See also

- [Container sessions: setup](Container-sessions-setup.md)
- [Troubleshooting](Troubleshooting.md#tests)
- Test tables and the harness in detail: [docs/e2e.md](../e2e.md)
- How the container code is built, for maintainers: [architecture notes](../container-sessions-architecture.md)
- The deployment notes: [deploy/README.md](../../deploy/README.md)
