# New sessions and teams

> Start, stop and delete herdr sessions from the browser, and start a whole team of agents from a preset.

## What it is

A [session](Home.md#session) is one herdr server with its [spaces](Home.md#space), [tabs](Home.md#tab) and [panes](Home.md#pane). From the browser you can start a new one in a project folder, stop a running one and delete a stopped one. A **Solo** start opens one workspace (herdr's word for a space) with one agent (pi). A **Team** start also starts the [workers](Home.md#agent-lead-and-worker) you pick.

## How to use it

**Start a session**

1. In the sidebar, in the **sessions** header, tap **new**.
2. **Start directory**: type an absolute path such as `/home/<user>/myproject`. The field suggests directories your running sessions already use.
3. **Session name**: the app suggests one from the last part of the path (for example `myproject`, then `myproject-2` if taken). You can change it.
4. In a **Solo** start you can pick a model (**Choose a model**, below). Left alone, the session follows the Relay default: with **Keep the current model mix** pi starts its default; with **Use Pi's default** pi starts without a model flag and the hint names the model it expects; with **Use this model in Relay** pi starts that model.
5. Tap **Create session**. A list shows the steps: **starting server**, **opening workspace** (herdr's word for a space; with the resolved path) and **starting pi**.
6. When it is done, the app opens the new session. You can also press **Close (keeps running)**: the server keeps going, and the sidebar shows the outcome.

**Stop, start or delete a session**

1. Tap the **⋯** button on the session's row in the sidebar.
2. A running session offers **Stop**. A stopped one offers **Start** and **Delete**.
3. Stop and Delete ask you to **type the session name** before the button works, so a mis-tap on a phone does nothing.
4. Stop ends the herdr server of the session and **every agent and shell in it**. Delete removes the saved layout for good.

**Start a team**

1. Open **new**. If the server has a team script set up, the dialog has a **Team** choice with **Solo** and **Team**.
2. Choose **Team** and tap a preset card: **Pair**, **Small**, **Medium** or **Full**. Each card has a face, the number of members (the lead counts) and one line about what the size is for. The preset ticks its roles and puts every role on its default model (its standard role model while **Keep the current model mix** is set; the Relay default otherwise). A new install that chose a Relay default starts at **Pair** (2 members: the lead and one read-only reviewer, the smallest team); an install that kept the current model mix starts with no card pressed until you tap one.
3. Then change what you like. Every role is one row with a checkbox, a short description and its own **model button**; the **Lead** has one too. Roles and models are independent: untick a role, pick another model (**Choose a model**, below) for a role, add a role the preset left out. The line under the presets says **Pair: 1 worker.**, **Small: 4 workers.**, **Medium: 6 workers.**, **Full: 9 workers.**, or **Custom: N workers.** once your choice matches no preset.
4. Below the sizes sits **Saved presets**: your own teams. Tap one to fill the picker with its roles and models, then change it as you like. **Save as preset** stores the current choice under a name; **Manage** offers **Rename**, **Duplicate** and **Delete** (which asks first). Saving never starts a team: the picker is filled, **Create** is still your click.
5. Tap **Review team**. A confirm screen names the number of agents (the workers **plus the lead**) and lists every role with the model it will use and, with a Relay default chosen, where that model came from (**your choice**, **from the saved preset**, **the template's model**, **Relay default**, **Pi's default on this computer** or **standard role model**). It adds load lines: "Up to N model requests can run at the same time, one per agent."; a provider that is not built in on your own computer may answer one at a time; a team of 5 or more agents notes that costs add up. Under **Keep the current model mix**, if pi does not list a standard model, the screen names those models and says these agents may not start or may not answer and pi will not use another provider for them; it offers **Choose one model for all** and the start button reads **Start anyway**. If pi's model list could not be read, it says the standard models were not checked. With a Relay default chosen, a model that pi does not list blocks the Start button and offers **Choose another**. Otherwise the button reads **Start N agents**. **Back** returns to the form. A container team with a Relay default chosen is refused: run it on this machine or choose **Keep the current model mix** in Settings, **Providers & models**.
6. The dialog shows the steps, now with **starting the team**. When it finishes a result panel says what happened. **Open session** takes you there.
7. Ask the lead to read `.herdr-team/lead.md`; the result panel says so. Nothing is typed into the lead for you. The workers get their task from the team script.

The two pictures show the dialog with the **Team** choice and the confirm screen that follows it.

![The new session dialog with the Team choice: the preset cards Pair (2 members), Small (5 members), Medium (7 members) and Full (10 members, picked here), the status line Full: 9 workers., the Saved presets section, the Use one model for all 10… button, one row per role with a checkbox, a short description and its model button showing the provider, model id and default, and below them More specialists with the built-in specialists](../screenshots/team-dialog.png)

![The confirm screen: Start 10 agents (the lead + 9 workers)? with the model tally, the list of every role and its model, two notes on parallel model requests and the cost of a large team, and the Back and Start 10 agents buttons](../screenshots/team-confirm.png)

**Choose a model**

1. Tap the model button: **Model** in a Solo start, or the button of a role or of the Lead in a team.
2. Pick a provider, then a model; both lists have a search field. A row shows the model's name and id and, when pi reports them, its context size, **Reasoning** and **Images**. A provider whose usage limit is used up says **Quota used up**.
3. In a team, **Use one model for all N…** sets the lead, every picked worker and the chosen **More specialists** at once. Without it each specialist keeps its own template model; if that model is not in pi's list, that specialist is not added, and **Try again** in the result lets you choose another model for it. With a Relay default chosen, a **Built-in mix** card also appears: it gives the lead and every picked role its standard role model as an explicit choice; tap it again to take that out.
4. **Use the default** goes back to the default for that slot: the role's standard model under **Keep the current model mix**, or the Relay default (or Pi's default on a Solo start) when one is chosen.

**Where the model comes from.** One order decides every slot: your explicit choice for this start, then a saved preset's model, then the Relay default, then the default of the mode. With **Keep the current model mix**, a team role and the lead use their standard role model from the catalogue, a Solo start passes no model flag and pi starts its own default, a specialist added at start keeps its template model (or none), and a member added later uses pi's default. With **Use Pi's default**, lead, roles, specialists and members use pi's listed default; a Solo start still passes no flag and the hint shows the expected model when pi's list has one. With **Use this model in Relay**, every slot without a choice or template uses that model. The role rows and the confirm screen show which of these applies. A chosen or saved model that is not in pi's fresh list is kept in its slot, blocks the start and offers **Choose another**; it is never replaced by another provider. Under **Keep the current model mix** a standard model pi does not list is instead named before start (see **Start a team**).

**Model refs.** A model ref is `provider/id`, split at the first slash (the id may contain slashes). `openrouter/anthropic/x` is provider `openrouter` with model id `anthropic/x`; a hand-written `anthropic/x` names the `anthropic` provider, so with only an OpenRouter login it fails. The picker note "Not in pi's list right now: it may not start or not answer." marks a model pi no longer lists.

The list is what **your pi has set up**, so it depends on your pi sign-ins and keys. Relay does not test the providers by itself; the optional **Test reply** and **Test tools** in setup step 4 or Settings do. The server reuses a list for up to 10 minutes. When a list could not be read, is old because a new read failed, or is empty, the picker offers **Retry** or **Refresh**, which lets pi fetch its lists again.

## Good to know

**Sessions**

- **Name rules.** Letters, digits, `.`, `_` and `-`; start with a letter or digit; at most 64 characters; no `..`. A name that exists already is refused.
- **Directory.** An absolute path. If the server resolves it to another folder (a symlink), the dialog asks "Use this path?" and resends it on your yes.
- **Limits.** At most 16 running sessions and 64 in total; the dialog then says a limit was reached. Only one session operation runs at a time ("busy" otherwise).
- **You cannot delete** a running session or herdr's own default session.
- **If pi does not start**, the new session is removed again.
- **Not connected.** If the page is offline when you submit, the request is not sent and the dialog says so.

**Saved presets**

- A saved preset is your own team: a name, the ticked roles and (where the models are shown) the model per role. At most **12** presets; a name is 1 to 40 plain characters and must be unique.
- The list lives on the **server**, so every device sees the same presets. Until the server has sent the list, nothing is written: a save cannot overwrite a list that was never read.
- **Using** a preset only fills the picker. A role or a model this server does not offer is skipped and **named** in the line under the picker; the default model for the current choice is used instead.
- **Saving** under a name that exists replaces that preset (the button says **Replace preset**); a **rename** to a name that exists is refused. **Duplicate** copies a preset under a new name ("<name> (copy)").
- A container team (no model choice) saves no models: the form says so, and a preset that already has models keeps them.

**Teams**

- **The presets** (the roles your team script offers today; the lead is always on):

| Preset | Card | Workers |
|---|---|---|
| **Pair** | 2 members. "A second pair of eyes: the reviewer only reads." | the code reviewer (`reviewer`, read-only) |
| **Small** | 5 members. "Build, test and review one change." | main developer (`backend`, DeepSeek V4.1 flash 1214), senior developer (Sonnet 5.5), tester (`tests`, minimax-m3.1-flash), reviewer (Opus 5.5) |
| **Medium** | 7 members. "Adds frontend work and a security review." | Small plus the frontend developer (Sonnet 5.5) and the security reviewer (`secrev`, Opus 5.5) |
| **Full** | 10 members. "Large jobs: design, planning, debugging." | the nine roles: architect, planner, explorer, backend, frontend, tests, reviewer, secrev, debugger (no senior; you can still tick it) |

  A role the server cannot offer is grayed out ("not available on this server"); a preset skips it and the status line says so.
- **The senior developer** is a role of its own, in any team. The team rules tell the main developer and the frontend developer: after **two failed attempts at the same task** (tests still red, or the reviewer rejected it twice), hand the task to the senior over intercom with what was tried and the error, and tell the lead. The senior takes it over and does not escalate further. With no senior in the team they tell the lead. This is a rule in the team's rule file, not something the server enforces.
- **Models.** The server checks every model ref before anything starts. Under **Keep the current model mix** a role's own standard model always passes and the browser sends only the choices that differ from it; a chosen or saved model that is not in pi's list refuses the whole start with "That model is not available. Pick another one." With a Relay default chosen the browser sends every ref explicitly and any ref that is not in pi's fresh list blocks the start with **Choose another**. A specialist's own template model is checked when the specialist is added: without **Use one model for all N…**, a specialist whose template model is not in the list is not added, and the result offers **Try again** so you can choose another model. A model in pi's list can still fail when used; Relay calls a provider only when you press **Test reply** or **Test tools**.
- **After a team start.** The result panel shows the launch check for each agent: `Lead: <model>` (or a role's label) when the started agent reported the model it was asked for, `asked for <a>, runs <b>` with **Set the model** and **Stop** when it reports another, and `<a>, not confirmed` while the agent has not reported its model. Only the first is a confirmation; nothing reported is never shown as OK. The panel also offers a sample task to copy; nothing is typed into the lead for you.
- **The lead's model.** With **Keep the current model mix**, every team start starts the lead on the catalogue's lead model, or on the one you pick; a Solo start uses pi's default unless you pick a model. With **Use Pi's default**, lead, roles and specialists use pi's listed default; with **Use this model in Relay**, they use the Relay default unless you pick another.
- **Relaunch keeps your models.** The script records each role's model when the team starts, and `relaunch` reuses it unless you pass `--model`.
- **Containers.** A session or team in a container uses the default models; you cannot choose one there, and the running agents cannot change it. With a Relay default chosen (**Use Pi's default** or **Use this model in Relay**) a team in a container is refused; choose **Keep the current model mix** in Settings, **Providers & models**, or run the team on this machine.
- **An older team script** lacks the lead's row and the senior role (the senior is then grayed out). Run `scripts/deploy-team-setup.sh` after updating (it also installs the senior persona into `~/.pi/agent/agents/` when it is not there yet; an existing file is never overwritten).
- **Limits.** At most **3 team starts per hour** for one login and **6 per hour** over the whole server. The agent cap counts the agents already running on the host plus the new team and its lead; the default cap is 30 (`teamAgentCap`, 0 turns the guard off).
- **With a team** the session name can have at most 41 characters, and the path may only contain letters, digits and `. _ / @ + : = , -`.
- **The lead** is started as `<session>.lead`.
- **Files.** The script writes `.herdr-team/` into the project folder and adds it to the project's `.git/info/exclude` (only when the repository's git folder lies inside the project), so `git status` stays clean and no tracked file is touched. A project whose `.herdr-team/state.json` belongs to a session that still exists (running or stopped) is refused: delete that session or use another folder. Deleting a session in Relay renames that file to `state.json.old`; a file left by a session that no longer exists is renamed the same way when you start the next session in that folder. A queue log left by a deleted session of the same name goes to the queue history with its open briefs cancelled, so the new session gets none of them.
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

- [Managing your team](Managing-your-team.md): add, edit and remove members later, and **More specialists** at the start
- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Container sessions](Container-sessions.md)
- [Configuration reference](Configuration-reference.md)
