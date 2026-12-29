# Install pi and providers

> The agent behind Relay is pi. This guide gets pi, its add-ons and a model provider ready from the browser wizard: connect a provider or a local model, choose the default model, and start your first team from **Pair**.

## What it is

Relay starts pi for sessions, teams, assignments, the conversation and team feed, model choice and the guard extensions. Without pi you can still watch and control existing herdr sessions and answer other agents; you cannot start a pi session, team or assignment from the browser. The wizard states this on step 1: **pi is the agent needed to fully work with the web UI.**

The recommended path is the browser wizard (`deploy/setup.sh web`). The terminal wizard (`deploy/setup.sh`) does the same installs and feature setup but does not install pi or the three pi packages below. Everything can also be done by hand.

## How to use it

### 1. Start with the browser wizard

If you have not started the app yet, follow [Setup wizard](Setup-wizard.md#first-start-in-the-browser):

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh web
```

Open the printed address, enter the one-time setup code and save the login token the page shows once. On a first run, step 1 asks **What do you want to do first?**:

![Setup step 1 of 8 on a first run, on a desktop: Welcome and system checks, what needs pi and what works without it, the question What do you want to do first? with the four choices Use my existing Pi setup, Connect a provider, Run a local model and Monitor existing sessions, and the first system checks](../screenshots/setup-welcome-desktop.png)

| Choice | What it does | Where it goes next |
|---|---|---|
| **Use my existing Pi setup** | You already have pi installed and signed in. The wizard checks what pi has and lets you pick a default model | step 4 (or step 2 when herdr or pi still needs attention) |
| **Connect a provider** | You want to sign in to a model provider with a subscription or an API key | step 4 (or step 2 first) |
| **Run a local model** | You run Ollama, LM Studio, vLLM or another OpenAI-compatible server on your computer or network | step 4 (or step 2 first), with a **Go to local models** button |
| **Monitor existing sessions** | You do not want a model or pi set up now; watch and control the herdr sessions you have | ends setup after **Finish without a model** |

**Monitor existing sessions** sets up nothing about pi or a provider. If a sign-in session exists, it says **The sign-in session is deleted.** To add pi later, open **Settings > System health** and press **Run setup again**. A rerun does not ask the four ways; it starts at the system checks and keeps the model choice you had.

### 2. Install pi and its add-ons

In step 2, **Herdr and service**, the pi row offers **Install pi** when pi is missing. In step 4, **Providers and models**, **pi packages** offers **Install**. Each install asks for one confirmation naming the exact package, version, source and public registry, and says that it is downloaded and runs as your user.

| What | Version | How the web wizard installs it |
|---|---|---|
| pi (`@earendil-works/pi-coding-agent`) | 1.12.0 | `npm install -g --prefix ~/.local` with scripts off, from the public npm registry |
| `pi-intercom` | 0.19.0 | `pi install npm:pi-intercom@0.19.0` |
| `pi-claude-bridge` | 0.13.4 | `pi install npm:pi-claude-bridge@0.13.4` |
| `pi-ollama-cloud` | 0.13.1 | `pi install npm:pi-ollama-cloud@0.13.1` |

**pi-intercom** is needed for teams: the team script refuses to start a team without it. **pi-claude-bridge** and **pi-ollama-cloud** are optional unless your chosen models or saved default need them; in that case the check is **Needs attention**, otherwise **pi-... is not installed (optional)**.

Also in step 2, install herdr's pi integration with **Add herdr's pi integration**. It runs `herdr integration install pi`. Without it herdr reports no pi session, so the conversation, activity and team feed stay empty.

After installing pi, check that `pi --version` works in a terminal or that the pi row in step 2 is **OK**. The tool folders in step 2 must include the directory of your `pi` launcher (usually `~/.local/bin`) so herdr sessions can find it; the wizard can add it with **Add the folders where pi, jq and claude were found, so herdr sessions find them?**

To install by hand instead, install [pi](https://pi.dev) so that `pi` is on your `PATH`, then run the three `pi install` commands above and `herdr integration install pi` yourself. If you use the terminal wizard, `quota`, `ideas` and `team` still require pi to exist already.

### 3. Connect a provider

All provider rows, their billing and destination lines, and what has and has not been tested are in [Provider compatibility](Provider-compatibility.md). The short version:

**A built-in provider or an extension package**

1. In step 4 or **Settings > Providers & models**, find the provider row.
2. Choose one of:
   - **Sign in** on the row: Relay starts or reuses a solo session named `setup-<8 hex>` in your working folder, opens its terminal and, when pi is idle, sends `/login <id>`. Follow the prompts in that terminal. On a remote server, open the link pi shows on your own device and paste the final address or code back into pi. When it is done, press **Check again**; the terminal page has **Back to setup**. From Settings, the terminal has **Back to Settings**.
   - **Enter API key** on the row (OpenAI, Anthropic, OpenRouter or a Relay local/custom connection): press it, paste the key, press **Save key**, read the confirmation and press **Yes, save it**. If a login is already saved, Relay asks you to paste the key again and then asks **Replace the saved ...? It cannot be brought back.** before **Yes, replace it**. The key lives only in the field, is cleared when you cancel or leave, and is sent once to the Relay server. The confirm says that pi keeps it as plain text in its `auth.json` on the Relay computer. Use a browser on the Relay computer or an `https://` address through a proxy on that computer; plain `http://` from another computer is refused.
   - Or type `/login <id>` in pi in any terminal. The provider must be one pi knows; otherwise `/login` opens a list of other providers.
3. **Claude Code (claude-bridge)** has no **Sign in** button or key field: run `claude` in a terminal and sign in there, then press **Check again**.
4. Press **Test reply** to prove that the provider answers with a listed model. Choose the model under **Model to test** when more than one is listed. Press **Test tools** if the row offers it. Each test asks first, sends a real request and may cost a very small amount.

**A local model or custom server**

Use **Local and custom models**, below the provider rows: **Add local Ollama** or **Add LM Studio, vLLM or another server**. See [Local models and offline use](Local-models-and-offline.md) for the fields, preview, key and disconnect steps. Relay does not install or start the model server for you.

**Another provider**

The **Another provider** field adds a provider id pi lists (letters, digits and `. _ -`, at most 40 characters). If pi does not know it, sign in with pi in a terminal and add the package that provides it. A provider pi does not know gets the reply test with your installed extensions loaded and shows **Tool support not verified** instead of a tool test.

**Nothing yet**

Choose **Monitor existing sessions** in step 1 and **Finish without a model**, or simply skip setting up a provider and choose **Keep the current model mix** on an existing install. You can add pi and a provider later from **Settings > System health > Run setup again**.

### 4. Choose the default model

Step 4 ends with **Which model should new sessions use?** (the same choice is under **Settings > Providers & models**):

![Setup step 4 on a desktop, lower part: a Local Ollama provider row with Enter API key, the reply and tool tests not yet verified and their Test reply and Test tools buttons, the Local and custom models box, the Another provider field, and Default model: Which model should new sessions use? with Use Pi's default selected, Use this model in Relay and Choose a model, two hint lines and the Back, Save and close and Next buttons](../screenshots/setup-models-desktop.png)

- **Use Pi's default (usually <provider/id>)**: pi starts without a model flag, so new sessions and team agents use pi's own default. A new install has this preselected, and leaving step 4 with **Next**, **Back** or **Save and close** saves `{ mode: "pi" }` when no saved presets exist and the settings have arrived.
- **Use this model in Relay**: choose a model with **Choose a model**. Every agent without an explicit model of its own starts on it.
- **Keep the current model mix**: only on an existing install. Each team role keeps its standard model, a Solo start uses pi's default, and nothing changes from older versions.

The choice is saved at once as `modelDefault` in `settings.json` and never changes pi's own default model. Changing away from **Keep the current model mix** first lists saved presets whose open roles would change and asks before saving. With a Relay default chosen (Pi's default or a specific model), a team in a container is refused until you choose **Keep the current model mix** again.

### 5. Start a Pair team

Step 5, **Agents and teams**, asks **Start a team from the browser?** It is pre-answered yes when pi, `pi-intercom` and the team role catalogue are available. A new install starts with the **Pair** card selected: the lead plus one read-only reviewer (**A second pair of eyes: the reviewer only reads.**).

1. Leave **Pair** selected (or choose another preset: **Small**, **Medium** or **Full**).
2. With **Use Pi's default** in step 4, the lead and reviewer start on pi's default unless you pick another model for a role; a model pi does not list blocks the start and asks you to choose another. With **Keep the current model mix**, every role keeps its standard model exactly as in older versions.
3. Press **Save as team preset "Default team"** if you want the same choice in the New session dialog.
4. In step 8, **Create your first team** opens the New session dialog filled with your working folder and that preset. Confirm the agent count and models to start it. The team opens in its Team room; the sample task can be copied into an assignment.

A team makes real model requests: the lead and each worker count against your plan or bill. You can also start a team later from the **New session** dialog ([New sessions and teams](New-sessions-and-teams.md)).

If your provider is a local server or custom endpoint and no team is needed, skip step 5; a solo session uses your default model.

### 6. Check the result

Before you finish:

- **Test reply** passes on the provider you plan to use. **Login saved** alone does not prove the provider answers.
- **Test tools** passes if you rely on tool use (not offered for an unknown extension provider).
- **Start a test session** in step 8 starts pi in your working folder without a model call and deletes it again. It proves pi starts, not that your provider answers.
- The launch check after a team start shows the model each started agent reported. `not confirmed` is not proof; a different model than asked is flagged with **Set the model** and **Stop**.

## Good to know

- **pi's files stay pi's.** Relay reads pi's model list and login state. When you connect, change or disconnect a local model in Relay it writes only Relay's block in pi's `models.json`; a key you save with **Enter API key** goes into pi's `auth.json` through pi's login. Relay does not rewrite the rest of either file.
- **Key entry expects the default pi folder.** Relay manages `~/.pi/agent`. If `PI_CODING_AGENT_DIR` points elsewhere, key entry refuses with a fixed message; use `/login` in the pi that uses that folder.
- **Saving a key clears that provider's old test marks** and asks pi for a new model list. Test again after saving or replacing a key.
- **Test marks survive a restart.** Reply and tool results are kept in `~/.config/herdr-webui/provider-marks.json`; after seven days they add **Old result: test again**.
- **Exact package versions are fixed** in the wizard. What the packages depend on is resolved by npm at install time. Updates use `deploy/setup.sh update`; the web wizard's **Install** buttons are for missing packages, not for upgrading pi.
- **A new install saves Pi's default when leaving step 4** only if there are no saved presets and the settings have arrived. If neither is true, nothing is saved until you choose.
- **Containers need the current model mix.** With `Use Pi's default` or `Use this model in Relay`, a container team is refused; choose **Keep the current model mix** to run container teams.

## See also

- [Setup wizard](Setup-wizard.md): every step, button, limit and exit code.
- [Provider compatibility](Provider-compatibility.md): each provider row, sign-in path and what was tested.
- [Local models and offline use](Local-models-and-offline.md): Ollama, LM Studio, vLLM or another server, and running without network calls.
- [New sessions and teams](New-sessions-and-teams.md): presets, model choices and starting a team.
- [Troubleshooting](Troubleshooting.md): provider tests, key entry, pi and team starts.
