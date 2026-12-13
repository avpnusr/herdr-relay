# New sessions and teams

> Start, stop and delete herdr sessions from the browser, and start a whole team of agents with three questions.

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
2. Choose **Team**. The app asks three questions, each as one compact row of chips: what the job is, what it touches and how long it takes.
3. It proposes roles, each with the reason it was suggested, in a **Roles (n): ...** fold under the questions. The fold is closed until you tap a role chip; from then on it stays open. Tap a chip to add or remove a role. **Reset to suggestion** puts the proposal back.
4. Tap **Review team**. A confirm screen names the number of agents (the workers **plus the lead**) and the models they use. Tap **Start N agents** or **Back**.
5. The dialog shows the steps, now with **starting the team**. When it finishes a result panel says what happened. **Open session** takes you there.
6. Ask the lead to read `.herdr-team/lead-guidelines.md`; the result panel says so. Nothing is typed into the lead for you. The workers get their task from the team script.

![The new session dialog with the Team choice: the three questions as chip rows, the suggestion line and the closed Roles fold](../screenshots/team-dialog.png)

![The confirm screen: the number of agents, the model tally, the role list and the Back and Start buttons](../screenshots/team-confirm.png)

## Good to know

**Sessions**

- **Name rules.** Letters, digits, `.`, `_` and `-`; start with a letter or digit; at most 64 characters; no `..`. A name that exists already is refused.
- **Directory.** An absolute path. If the server resolves it to another folder (a symlink), the dialog asks "Use this path?" and resends it on your yes.
- **Limits.** At most 16 running sessions and 64 in total; the dialog then says a limit was reached. Only one session operation runs at a time ("busy" otherwise).
- **You cannot delete** a running session or herdr's own default session.
- **If pi does not start**, the new session is removed again.
- **Not connected.** If the page is offline when you submit, the request is not sent and the dialog says so.

**Teams**

- **Roles and when they are suggested** (the roles your team script offers today):

| Role | Suggested when |
|---|---|
| architect | a new project, several days, or three areas touched |
| planner | a new project, a feature or a cleanup that lasts more than hours |
| explorer | everything but a new project |
| frontend | the job touches the UI |
| backend | the job touches the backend, the data or the deploy; otherwise it builds something |
| tests | everything but a review |
| reviewer | everything but a short bug fix |
| secrev | the job is security-sensitive, or it is a new project that deploys |
| debugger | a bug fix that lasts more than hours |

- A **review** keeps only the explorer, the reviewer, the security review (when the job is security-sensitive) and the architect (when it lasts several days). A role the server cannot offer is grayed out and never suggested.
- **The size label** counts the workers: **Solo** (nothing picked), **Small** (exactly explorer, backend, tests and reviewer), **Full** (all nine roles) or **Custom (N workers)**.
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
