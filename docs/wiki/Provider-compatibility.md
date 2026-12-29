# Provider compatibility

> Which model providers Relay can set up through pi, what each provider row tells you, and what has been tested with stand-ins rather than a real provider account. Treat this table as guidance: only a passing reply or tool test with your own login and model proves that a provider answers.

## What it is

Relay has no provider clients of its own. It asks pi for the model list, starts pi with the model you chose, and lets pi store logins and model entries in its own files (`~/.pi/agent/auth.json` and `~/.pi/agent/models.json`). That has three consequences:

- **A provider works in Relay when pi supports it.** Relay lists the models pi lists. A provider that pi does not know, or that is not signed in, will not appear as a usable model.
- **Relay adds controls only for provider ids it knows.** The billing line, destination line, browser **Enter API key** field and **Manage connection** buttons depend on the provider id and on what Relay recorded when it connected a local or custom endpoint.
- **The billing and destination lines are fixed words, not readings from the provider.** Relay does not read prices or terms. Check your own plan and your provider's bill.

Relay never shows a provider's error text or a model's answer text in the provider rows.

## Providers Relay knows by name

**Sign in** on a row opens a pi terminal for `/login <id>`. **Enter API key** is the browser field that saves a key through pi's own login (see [Install pi and providers](Install-pi-and-providers.md#3-connect-a-provider)). An OAuth or subscription login always goes through pi in a terminal, because the provider asks for a link or code in your browser on your own device.

| Provider (id) | Where it comes from | Sign in on the row | Enter API key | Relay's billing line |
|---|---|---|---|---|
| Anthropic (`anthropic`) | pi | **Sign in** or `/login anthropic` | yes | **Billed per use**; with a Claude subscription login, **Billed per use as extra usage, not from your Claude plan** |
| OpenAI (`openai`) | pi | **Sign in** or `/login openai` | yes | **Billed per use** with an API key; **Uses your plan** when pi reports a subscription login; **Usually billed per use** while the login is unknown |
| OpenAI Codex (`openai-codex`) | pi (the ChatGPT subscription login) | **Sign in** or `/login openai-codex` | no | **Uses your plan** |
| OpenRouter (`openrouter`) | pi; its row is shown from the start in step 4 and Settings | **Sign in** or `/login openrouter` | yes | **Billed per use** |
| Radius (`radius`) | pi; its row appears when pi lists a Radius model or you add it under **Another provider** | **Sign in** or `/login radius` (when pi knows the provider) | no | **Billing not known** |
| Claude Code (`claude-bridge`) | optional package `pi-claude-bridge` 0.13.4 | no; run `claude` in a terminal and sign in there. The row says **Uses the login of `claude` itself** | no | **Uses your plan** |
| Ollama Cloud (`ollama-cloud`) | optional package `pi-ollama-cloud` 0.13.1 | **Sign in** or `/login ollama-cloud` | no; sign in with pi | **Uses your plan** |

Notes on the rows:

- **Radius** is also the provider of the optional failover. Relay's model ids for it today are `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3` and `glm-5.3-flash`. Its meter and failover use a separate `radiusKeyFile` in [Configuration reference](Configuration-reference.md); that file is not the same thing as signing pi in to Radius.
- **Claude Code (claude-bridge)** sends prompts and code wherever the `claude` program sends them. Relay's destination line says so; it has no browser key field and no **Sign in** button.
- **Ollama Cloud** is the hosted service, not a local Ollama server. A model on your own computer is added under **Local and custom models** instead ([Local models and offline use](Local-models-and-offline.md)).
- **OpenRouter** model ids can contain slashes. A hand-written model ref is split at the first slash for the provider, so write `openrouter/anthropic/x` when you mean the model `anthropic/x` on OpenRouter.
- **A key only in the service's environment** is not used by Relay. If the service environment has a provider key variable and pi has no saved login, the row says so and tells you to save the key in pi with `/login <id>`. Use the browser field where it is offered, or pi's `/login`.

## Other providers and connections

| Kind | How it appears | What Relay offers | Billing line |
|---|---|---|---|
| **Another provider** (an id you add in step 4 or Settings) | id made of letters, digits and `. _ -`, at most 40 characters. Its name and mark come from pi, or its id and a neutral mark | **Sign in** when pi reports a sign-in state for it, or (in setup step 4) when a known extension package is installed. **Test reply** when models are listed. If pi does not know it, the reply test loads your installed pi extensions, the confirm says so, and tool support reads **Tool support not verified** | **Billing not known** |
| Other pi built-in provider (not in the table above) | shown when pi lists it | **Sign in** while pi's sign-in state can be read; reply and tool tests when models are listed | **Billing not known** |
| An extension provider pi knows but Relay does not | shown by pi's display name with a neutral mark | **Sign in** in setup when its models are listed or its package check passed; in Settings only when its models are listed. Reply and tool tests as offered; unknown extension providers get the reply test with installed extensions and no tool test | **Billing not known** |
| **Local and custom models** (a local Ollama, LM Studio, vLLM or another OpenAI-compatible server) | id `relay-<name>-<8 hex>`, a **Manage connection** button in Settings | **Enter API key**; **Sign in** only while the row lists no models or its last test was refused for login; reply and tool tests once models are listed; **Change or repair** and **Disconnect…** | **Billing not known** |
| A provider you wrote into pi's own `models.json` | custom provider when Relay has no record of making it | no browser key field and no **Manage connection**; Relay says it did not make the connection and points to pi's `models.json`. Sign in with pi | **Billing not known** |

Provider rows with a **custom** or **endpoint** destination show where prompts and code go: **your server on this computer**, **the server on your network** or **that server on the internet**. If the provider has its own base URL in pi's `models.json`, the row says prompts and code go to the address set there.

## What has been tested

Stand-ins mean a fake pi, fake terminal, fake model server or a real pi against a stand-in loopback server. No real provider account, billing plan or live cloud endpoint has been used in these tests.

| Area | Tested with stand-ins | Not tried live |
|---|---|---|
| Provider rows, login words, billing and destination lines | browser and server unit tests, and browser end-to-end tests with a fake pi | real provider accounts and real plans |
| **Enter API key** | server and browser tests with a fake pi helper and fake `auth.json`; transport rules; replacing, refusing and retrying; the key helper and its server endpoints with the real pi 1.12.0 in a throwaway home (save, replace, remove, refused cases and a held lock) | the browser key-entry screen against a real pi install; using the saved key at a real provider |
| **Sign in** and `/login` | browser and server tests with a fake pi terminal and a fake sign-in state | a real provider login from the browser, especially on a phone |
| **Test reply** and **Test tools** | unit tests for every fixed result word; browser journeys with a fake pi; a real pi 1.12.0 with a stand-in loopback server, where **Test tools** passed on a tool-calling model and **Test reply** returned **Not reachable** with the server stopped | any real provider answering a reply or tool test |
| **Local and custom models** | browser and server tests; a real pi 1.12.0 against a stand-in loopback server, including a Pair team, a prompt, stopping and starting the server | a real Ollama, LM Studio, vLLM or other server; a server that needs a key; a LAN or public server |
| **Change or repair**, **Disconnect** and key removal | browser and server tests with fake pi files and fake model lists | an installation with several real providers and running teams |
| **Monitor existing sessions** and the rest of the browser wizard | browser end-to-end runs with stand-ins for `npm`, `pi`, `systemctl`, `loginctl` and `systemd-run` | a real clean machine and account through all eight steps with real network services |

More limits and what was not tried are in [Known limits and untested cases](Known-limits-and-untested-cases.md).

## Good to know

- **A saved login is not proof.** **Login saved (API key)** or **Login saved (subscription)** means pi stores a credential; it can be expired or refused. Only a passed reply test proves that a provider answers, and only a passed tool test proves tool calling for that model.
- **A listed model is not proof either.** Relay asks pi for the list; a model pi lists can still fail when used, for example because of no credit, a rate limit or a model the server does not serve.
- **One model per test.** When a provider lists several models, choose **Model to test** before pressing **Test reply** or **Test tools**. Both tests use a real request and may cost a very small amount; each asks first.
- **Unknown extension providers load your extensions.** For a provider pi does not know, the reply test runs with everything installed in pi and shows **Tool support not verified**. A known extension provider's package is loaded only for its test.
- **Saving a new key clears that provider's old test marks** and asks pi for a fresh model list. A result older than seven days says **Old result: test again**.
- **pi is not changed to another provider when a test fails.** Relay records the fixed result word and shows it with the model and date; it does not retry by itself.

## See also

- [Install pi and providers](Install-pi-and-providers.md): install pi and its add-ons, connect a provider, pick a default model and start a Pair team.
- [Local models and offline use](Local-models-and-offline.md): a model on your own computer and the network calls pi still makes at start.
- [Setup wizard](Setup-wizard.md): step 4 and the test limits.
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#providers-and-models): the same rows and connection controls in Settings.
- [Known limits and untested cases](Known-limits-and-untested-cases.md)
