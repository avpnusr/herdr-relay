# New sessions and teams

> Start, stop and delete herdr sessions from the browser, and start a whole team of agents from a preset.

## What it is

A [session](Home.md#session) is one herdr server with its [spaces](Home.md#space), [tabs](Home.md#tab) and [panes](Home.md#pane). From the browser you can start a new one in a project folder, stop a running one and delete a stopped one. A **Solo** start opens one workspace (herdr's word for a space) with one agent (pi). A **Team** start also starts the [workers](Home.md#agent-lead-and-worker) you pick.

## How to use it

**Start a session**

1. In the sidebar, in the **sessions** header, tap **new**.
2. **Start directory**: type an absolute path such as `/home/<user>/myproject`. The field suggests directories your running sessions already use.
3. **Session name**: the app suggests one from the last part of the path (for example `myproject`, then `myproject-2` if taken). You can change it.
4. Tap **Create session**. A list shows the steps: **starting server**, **opening workspace** (herdr's word for a space; with the resolved path) and **starting pi**.
5. When it is done, the app opens the new session. You can also press **Close (keeps running)**: the server keeps going, and the sidebar shows the outcome.

**Stop, start or delete a session**

1. Tap the **⋯** button on the session's row in the sidebar.
2. A running session offers **Stop**. A stopped one offers **Start** and **Delete**.
3. Stop and Delete ask you to **type the session name** before the button works, so a mis-tap on a phone does nothing.
4. Stop ends the herdr server of the session and **every agent and shell in it**. Delete removes the saved layout for good.

**Start a team**

1. Open **new**. If the server has a team script set up, the dialog has a **Team** choice with **Solo** and **Team**.
2. Choose **Team** and tap a preset: **Small**, **Medium** or **Full**. The preset ticks its roles and puts every role on its default model.
3. Then change what you like. Every role is one row with a checkbox, a short description and its own **model menu**; the **Lead** has a model menu too. Roles and models are independent: untick a role, pick another model for a role, add a role the preset left out. The line under the presets says **Small: 4 workers.**, or **Custom: N workers.** once your choice matches no preset.
4. Tap **Review team**. A confirm screen names the number of agents (the workers **plus the lead**) and lists every role with the model it will use. Tap **Start N agents** or **Back**.
5. The dialog shows the steps, now with **starting the team**. When it finishes a result panel says what happened. **Open session** takes you there.
6. Ask the lead to read `.herdr-team/lead-guidelines.md`; the result panel says so. Nothing is typed into the lead for you. The workers get their task from the team script.

The two pictures show the dialog with the **Team** choice and the confirm screen that follows it.

![The new session dialog with the Team choice: the three presets (Full picked here), the status line Full: 9 workers. and one row per role with a checkbox, a short description and its model menu](../screenshots/team-dialog.png)

![The confirm screen: Start 10 agents (the lead + 9 workers)? with the model tally, the list of every role and its model, and the Back and Start 10 agents buttons](../screenshots/team-confirm.png)

## Good to know

**Sessions**

- **Name rules.** Letters, digits, `.`, `_` and `-`; start with a letter or digit; at most 64 characters; no `..`. A name that exists already is refused.
- **Directory.** An absolute path. If the server resolves it to another folder (a symlink), the dialog asks "Use this path?" and resends it on your yes.
- **Limits.** At most 16 running sessions and 64 in total; the dialog then says a limit was reached. Only one session operation runs at a time ("busy" otherwise).
- **You cannot delete** a running session or herdr's own default session.
- **If pi does not start**, the new session is removed again.
- **Not connected.** If the page is offline when you submit, the request is not sent and the dialog says so.

**Teams**

- **The presets** (the roles your team script offers today; the lead is always on):

| Preset | Workers |
|---|---|
| **Small** | main developer (`backend`, DeepSeek V4.1 flash 1214), senior developer (Sonnet 5.5), tester (`tests`, minimax-m3.1-flash), reviewer (Opus 5.5) |
| **Medium** | Small plus the frontend developer (Sonnet 5.5) and the security reviewer (`secrev`, Opus 5.5) |
| **Full** | the nine roles: architect, planner, explorer, backend, frontend, tests, reviewer, secrev, debugger (no senior; you can still tick it) |

  A role the server cannot offer is grayed out ("not available on this server"); a preset skips it and the status line says so.
- **The senior developer** is a role of its own, in any team. The protocol tells the main developer and the frontend developer: after **two failed attempts at the same task** (tests still red, or the reviewer rejected it twice), hand the task to the senior over intercom with what was tried and the error, and tell the lead. The senior takes it over and does not escalate further. With no senior in the team they tell the lead. This is a rule in the team's protocol text, not something the server enforces.
- **Models.** Each menu offers a fixed list of models: Claude Sonnet 5.5 and Opus 5.5, GLM 5.3 and GLM 5.3 flash, minimax-m3.1-flash, deepseek-v4.1-flash (and its 1214 release, the main developer's default) and kimi-k3.1-pro (also under the `radius/` provider where there is one). A role's default is always allowed. The server checks every choice against that list before anything starts; an unknown model refuses the whole start with "That model is not available". The browser sends only the choices that differ from the defaults.
- **The lead's model.** Every team start now starts the lead on the catalogue's lead model (Sonnet 5.5), or on the one you pick. A Solo start is unchanged.
- **Relaunch keeps your models.** The script records each role's model when the team starts, and `relaunch` reuses it unless you pass `--model`.
- **Containers.** A team in a container uses the preset's default models; changing a model there is refused for now.
- **An older server.** If the server app is older (no model list in its answer), the model menus are hidden and only roles are sent. An older team script only lacks the lead's row and the senior role (the senior is then grayed out). Update the server first, then run `scripts/deploy-team-setup.sh` (it also installs the senior persona into `~/.pi/agent/agents/` when it is not there yet; an existing file is never overwritten).
- **Limits.** At most **3 team starts per hour** for one login and **6 per hour** over the whole server. The agent cap counts the agents already running on the host plus the new team and its lead; the default cap is 30 (`teamAgentCap`, 0 turns the guard off).
- **With a team** the session name can have at most 41 characters, and the path may only contain letters, digits and `. _ / @ + : = , -`.
- **The lead** is started as `<session>.lead`.
- **Files.** The script writes `.herdr-team/` into the project folder and adds it to the project's `.git/info/exclude` (only when the repository's git folder lies inside the project), so `git status` stays clean and no tracked file is touched. A project that already has `.herdr-team/state.json` is refused: run `down` in a terminal or use another folder.
- **Stop kills a starting team.** A Stop before the team step has registered (while the server, the workspace or the agent is still coming up) answers "busy" instead; that window is up to about two and a half minutes.
- **A restart of the service in the middle of a team** leaves the script's `state.json` behind: finish the team in a terminal, or clean up with `down` there.
- **A closed dialog** loses the result panel; the tree in the sidebar is the truth.
- **Where the script comes from.** It runs from a read-only copy of the bundled `team-setup/` directory (the `teamSetupDir` setting; create the copy with `scripts/deploy-team-setup.sh`). Without that setting the **Team** choice is not shown at all.
- **Teams in a container.** With [container sessions](Container-sessions.md) set up you can tick **Run in a container** together with a team: the lead and all workers then run in ONE container (the confirm screen adds *"N agents in one container; they share one Claude token and one Ollama key; project problems appear after the session exists."*). They share one Claude token, one Ollama key and one signing agent, can impersonate each other, and a reviewer's verdict is not independent. The server does not look into the project folder before the session exists, so an existing `.herdr-team/state.json` or a tracked `.herdr-team` shows up afterwards as a failed team panel. The container's limits are `containers.teamLimits`, the number of team containers `containers.maxTeamSessions`. Needs a rebuilt image and tree and the exact deployed `teamSetupDir`: [setup](Container-sessions-setup.md#teams-in-a-container-optional).

**Container sessions**

- If your server has [container sessions](Home.md#container-session) set up, the dialog also shows a checkbox **Run in a container** under the Team choice. A session that runs in a container has a small **container** tag in the sidebar. Without the setup, the checkbox is not shown. If it is not ready, a hint line says why. See [Container sessions](Container-sessions.md).

## Settings

| Config key | Meaning | Default |
|---|---|---|
| `teamSetupDir` | the deployed copy of `team-setup/`; without it, no Team choice | not set |
| `teamAgentCap` | most agents on the host with the new team and its lead; 0 = off | 30 |
| `containers` | the container block; without it, no container choice | not set |
| `containers.teamLimits` | memory, CPUs and process limit of a team container | 8g / 4 / 4096 |
| `containers.maxTeamSessions` | most team containers at once; 0 = none | 1 |

All keys are described in the [Configuration reference](Configuration-reference.md).

## See also

- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Container sessions](Container-sessions.md)
- [Configuration reference](Configuration-reference.md)
