# Local models and offline use

> Connect Ollama, LM Studio, vLLM or another OpenAI-compatible server from Relay, test it, use it as your default, and remove it again. Also: what pi 1.12.0 still contacts at every session start, even with a local model, and how to stop it.

## What it is

Relay does not run a model and does not ship a model server. It writes one provider entry into pi's `models.json` for a server you already run, asks pi for its models, and then starts pi with that model like any other. The server can be:

- **on this computer** (loopback, for example `http://localhost:11434/v1` for Ollama);
- **on your network** (a private address); or
- **on the internet** (an `https://` address).

Relay keeps a record of the connection in `~/.config/herdr-webui/providers.json` (mode `0600`, no key) so it can show **Manage connection**, **Change or repair** and **Disconnect…** later. A connection Relay did not make stays pi's own and is never removed by Relay.

## How to use it

### Connect a local or custom server

1. Start your server and note its OpenAI-compatible base address, for example `http://localhost:11434/v1`, `http://localhost:1234/v1` or `https://models.example.lan/v1`. `localhost` in the field means the computer Relay runs on, not your phone or the computer you browse from.
2. Open **Settings > Providers & models** (or setup step 4) and find **Local and custom models** below the provider rows. Press **Add local Ollama** (fills in `Ollama (local)` and `http://localhost:11434/v1`) or **Add LM Studio, vLLM or another server**.
3. Fill in:
   - **Name** up to 80 characters, plain text, no `$`, not starting with `!`.
   - **Server address** up to 512 characters with `http://` or `https://`, no user name or password, no `?` or `#`. A path defaults to `/v1`. Plain `http://` is allowed only for this computer or your network; a server on the internet needs `https://`. Relay refuses link-local and metadata addresses and its own port.
   - **This server needs a key** if your server requires an API key. Relay takes no key in this form; after connecting, use **Enter API key** on its row or `/login <id>` in pi.
   - **Model id** as the server names it, for example `qwen3:8b`, or press **Find models** first. **Find models** makes one bounded `GET` to the address's model list (5 seconds, at most 256 KiB and 200 models, no key sent, no redirects or proxy). If the server asks for a key, it says so and you type the model id yourself.
   - **Context window (tokens)** as set in the server, from 1024 to 1,000,000. A value larger than the server's makes pi compact too late.
4. Press **Preview**. Relay saves nothing yet. The preview shows the address class (**this computer (the server, not your phone)**, **a computer on your network** or **a server on the internet**), the saved address, the billing line **Billing not known**, where prompts and code go, and the exact block to be written into pi's `models.json`. Other providers in the file stay as they are; Relay writes only this block.
   - If `models.json` has comments, is not valid JSON, is a symlink or is readable by others, the preview refuses and says how to fix it. Relay never writes through a symlink or deletes comments; you can add the shown block by hand and press **Check again**.
   - For a server on your network or the internet you must tick the consent line: what the agents read, code included, is sent to that computer; a server on the internet may cost money.
5. Press **Yes, connect**. Relay writes the block into pi's `models.json` with mode `0600`, records the connection and asks pi for a fresh model list. The new row appears as `relay-<name>-<8 hex>`.
6. If the server needs a key, press **Enter API key** on its row (or type `/login relay-...` in pi), then press **Yes, save it** on the confirmation. pi lists the model once the key is saved.
7. Choose the model under **Default model**, or pick it for a role or team, then press **Test reply** and **Test tools** to prove the server answers.

If you have a server with several models, connect the server again with another model id; with the same host and port it stays the same connection and keeps its other models. If you enter a different host or port under **Change or repair**, Relay says it makes a new connection and leaves the old one as it is; disconnect the old one afterwards if you no longer use it.

### When the server is stopped

Tested with a real pi 1.12.0 and a stand-in local server:

- A prompt accepted while the server is down fails: pi retries for a short time, its terminal shows `ECONNREFUSED 127.0.0.1:<port>`, and the Team room shows **Reply failed: the provider could not be reached.** while pi is still working, and **Reply failed: the provider could not be reached. Check that it runs and the network, then send again.** once it has given up (with the number of tries when there were several).
- **Test reply** saves **Not reachable** (`offline`).
- pi still lists the models and does not switch to another provider.
- When the server is back, the next prompt is answered by the same model without a restart.

Start the server again and send the prompt again; a failed prompt is not queued.

### Change, repair or disconnect a connection

In **Settings > Providers & models**, press **Manage connection** on a local or custom row:

- **Uses this connection** lists what the default model, saved team presets, templates and running sessions use. Agents that do not report their model are not listed. If nothing uses it, the panel says **No default, preset, template or running session listed here uses it.**
- **Change or repair** opens the form again. Enter the server address again (pi's `models.json` already holds it). The same host and port keeps the same connection and its other models; tick **This server needs a key** if it needs one now.
- **Disconnect…** asks **Disconnect <name>? Relay cannot bring the entry back.** and removes only the entry Relay wrote in pi's `models.json`. Your other providers and logins pi manages stay. If you use it, the confirm warns that a running session loses this model and that after a restart pi may move it to another provider with only a warning line; choose another model wherever it was used.
  - If Relay saved the key for this connection, the confirm offers **Also remove the key Relay saved for it (date)**. Removing it here does not cancel the key at the provider.
  - A key you saved with **Sign in** or `/login` stays in pi; type `/logout` there to remove it.
  - If the entry in `models.json` has fields added by hand, the panel warns **That entry has fields added by hand. They are removed too.**
- A custom entry pi lists but Relay did not make is marked **Added by hand** and says **Relay has no record of this connection, so it removes nothing. Change or remove it in pi's models.json.**

### What pi contacts at every session start

Pi 1.12.0 makes its own startup network calls **even when the session uses a local model and no cloud provider**:

- **`pi.dev`**: the version check and, when needed, the model catalog refresh.
- **`github.com`**: if `fd` or `ripgrep` (`rg`) is missing from pi's tools folder and from `PATH`, pi downloads it into `<agent dir>/bin` at session start. On x86-64 and arm64 Linux that download works; the terminal shows `fd not found. Downloading...` and the same for ripgrep. Other architectures are warned to install it themselves.

A test journey with the real pi saw only these hosts leaving the computer; no model traffic went anywhere else. Relay's own model probe runs `pi --offline`; its provider checks, reply and tool tests set `PI_OFFLINE=1`; its key helper sets `PI_OFFLINE=1`.

### Run fully offline

1. **Install `fd` and `ripgrep` on the Relay computer.** Put them in `~/.pi/agent/bin` (or `<agent dir>/bin` if you changed pi's agent dir) as `fd` and `rg`, or make them available on `PATH`. Pi accepts the command names `fd` or `fdfind` and `rg` on `PATH`; Debian and Ubuntu call the `fd` package `fd-find` and the command `fdfind`. In a container session, the host's `~/.pi/agent` supplies `fd` and `rg` (see `credentials.piAgentFrom` in [Configuration reference](Configuration-reference.md)).
2. **Set `PI_OFFLINE=1` in the environment where pi starts**, or pass `--offline` to a pi you start by hand. Both do the same thing: the pi 1.12.0 docs define `PI_OFFLINE` as "Disable automatic startup network requests to `pi.dev`, including both latest-version checks and model catalog refreshes" and `--offline` as equivalent to `PI_OFFLINE=1`. There is no `settings.json` key for this in pi 1.12.0; it is an environment variable or a flag.
   - For pi you run yourself: `PI_OFFLINE=1 pi` or `pi --offline`.
   - For sessions started from Relay: the pane is your interactive shell, so an `export PI_OFFLINE=1` in its startup file (for example `~/.bashrc` for bash) reaches `pi` started in that shell. If you start pi through your own wrapper, set `PI_OFFLINE=1` in that wrapper too.
   - **A setting only in the Relay service does not reach sessions.** Relay passes an allowlist of variables to herdr and session commands (`PATH`, `HOME`, `USER`, `LANG`, `TERM`, `XDG_RUNTIME_DIR`, `XDG_CONFIG_HOME` and `LC_*`), and there is no Relay config key for offline mode. Setting `PI_OFFLINE=1` only in the `herdr-webui` systemd unit is not enough.
3. **Check the result.** With `PI_OFFLINE=1` and no `fd` or `rg`, pi prints `fd not found. Offline mode enabled, skipping download.` (and the ripgrep line) and runs without those tools. With both installed, no such warning appears and pi does not contact `github.com` for them. `PI_SKIP_VERSION_CHECK=1` disables only the `pi.dev` latest-version check on interactive start; it does **not** stop model catalog refreshes. `PI_OFFLINE=1` does.

**What `PI_OFFLINE=1` does not stop:** model requests themselves, to the local server or cloud provider you chose; network requests made by pi extensions, skills or packages you installed; and `git` or other tools inside a team. The cached model catalog remains available offline; `pi update --models` forces a refresh, so run that online when you want newer catalog data.

## Good to know

- **Relay's address rules are deliberate.** Addresses must resolve to one class only (all loopback, all private network or all public). Link-local addresses, cloud metadata addresses and Relay's own port are refused. A public server using `http://` is refused.
- **Discovery never sends a key.** **Find models** sends no credential, never follows redirects and never uses a proxy; Relay connects only to the address it checked. A server that needs a key makes discovery answer **The server wants a key, so Relay cannot read its model list. Type the model id by hand.**
- **The preview is what gets written.** No other provider block in `models.json` is changed. If the file changes between Preview and **Yes, connect**, Relay asks you to preview again.
- **No key in the form.** The connection form has no key field. Use **Enter API key** on the row or `/login` in pi.
- **One connection per origin.** Relay knows a connection by its server's scheme, host and port; connecting the same origin again with another model or name keeps the id and the other models. A different origin is a new connection.
- **The model count is pi's.** Relay asks pi for the model list; `pi` caches a good list for 10 minutes and a failed probe for 30 seconds. A connected server's models appear after Relay asks for a fresh list; a **Check again** asks again.
- **A local model in a team.** Select it under **Default model** or per role. In the tested local journey a Pair team started with zero model requests during start, then one request per prompt, and no fallback to another provider when the server was stopped.
- **Not tried live:** a real Ollama, LM Studio or vLLM server; a server that needs a key; a LAN or public endpoint; and container sessions with a local model. See [Known limits and untested cases](Known-limits-and-untested-cases.md).

## See also

- [Provider compatibility](Provider-compatibility.md): what has been tested and what each provider row says.
- [Install pi and providers](Install-pi-and-providers.md): pi, provider sign-in, default model and Pair.
- [Configuration reference](Configuration-reference.md): `credentials.piAgentFrom` and all other config keys.
- [Known limits and untested cases](Known-limits-and-untested-cases.md)
