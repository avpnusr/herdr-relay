# Spike S2 (network): `--network none` + a policy proxy on a unix socket ([lc35] task 0)

Scope: spike S2.1 to S2.3 of the container sessions plan (+ Amendments A1) for the design `docs/superpowers/specs/2026-12-08-container-sessions-design.md` (rev 2); isolation half in `docs/spike-container-isolation.md`.
Host: Debian 13, Podman 5.4.2 rootless, node 22.23.5 (the pi-managed node), git 2.47.3, OpenSSH 10.0, socat 1.8. Everything throwaway: temp dir, units `hspike-*`, a test CA, fake origins (a node HTTPS server, a throwaway `sshd` on a loopback port restricted to `git-shell`, a bare repo), a FAKE Ollama-compatible and a FAKE Anthropic endpoint, fake tokens only. The only real traffic: public GETs to `https://example.com` and the public npm registry metadata (`npm view left-pad version`), never with credentials. Test addresses: TEST-NET-1/-3 and the host loopback; the "web UI address" case is stood in for by TEST-NET-3 and described in words (no real address is written here). The owner's Gitea host is written `git.example.internal`.
The prototype proxy is `scripts/spike-container-netproxy.mjs` (about 120 lines, a throwaway model of T11/T12, not product code).

Container: `--network none` (only `lo`), mounts the proxy's socket DIRECTORY read-only at `/net`; inside, a forwarder `socat TCP-LISTEN:3128,fork,reuseaddr,bind=127.0.0.1 UNIX-CONNECT:/net/proxy.sock` (entry.sh's job) and the environment `HTTPS_PROXY=http://127.0.0.1:3128`, `https_proxy=...`, `NODE_USE_ENV_PROXY=1`, `NODE_EXTRA_CA_CERTS=<test CA>` (test only). The proxy runs as a sibling unit on the host.

## Result table

| Item | Result | One line |
|---|---|---|
| S2.1 curl | **PASS** | public GET through the proxy 200; fake origin OK; a non-allowlisted host: `CONNECT tunnel failed, response 403`; without the proxy variable: `Could not resolve host` |
| S2.1 node `fetch` | **PASS with a warning** | `NODE_USE_ENV_PROXY=1` works in node 22.23.5 (undici `EnvHttpProxyAgent`), prints `[UNDICI-EHPA] Warning ... experimental` once per process; without the variable: `EAI_AGAIN` |
| S2.1 node core `https.get`, child processes | **PASS** | core https honours it too; a child node process inherits it through the env |
| S2.1 pi (Ollama-compatible) | **PASS** | a REAL `pi -p "say hi"` turn against a fake OpenAI-compatible endpoint over the proxy returned `FAKE-OLLAMA-REPLY` |
| S2.1 Claude client | **PASS** | the Bun binaries (CLI and the SDK's bundled one) honour `HTTPS_PROXY`; TLS to a private CA fails without `NODE_EXTRA_CA_CERTS` as expected; token path = `Authorization: Bearer` |
| S2.1 git over https | **PASS** | smart-HTTP clone through the proxy (git honours `https_proxy`) |
| S2.1 git over ssh | **PASS** | `ProxyCommand='socat - PROXY:127.0.0.1:%h:%p,proxyport=3128'`, key from the mounted agent socket, a non-443 port (12222), pinned `known_hosts`, `proto: ssh` entry |
| S2.1 npm | **PASS** | `npm view left-pad version` through the proxy -> `1.3.0` |
| S2.2 SNI mismatch / no SNI / ECH / non-TLS | **PASS** | refused (reasons `sni_mismatch`, `no_sni`, `ech`, `no_hello`); nothing reaches the origin |
| S2.2 name forms, private and own-interface addresses | **PASS** | all refused as designed |
| S2.2 raw TCP/UDP/DNS, host services, the web UI address | **PASS** | `Network is unreachable` / no resolution; the host's loopback service is unreachable |
| S2.2 systemd ordering and proxy restart | **PASS** | BindsTo + After + Restart as in A1; the ro dir mount follows a re-created socket |
| S2.3 nftables alternative | **EVALUATED** | works as an extra layer for ranges, cannot do domains |

## Gates (my recommendation)

- **Proxy design: GO, with six adjustments** (details below): (1) every entry carries `proto` and ssh entries are `proto: "ssh"` (a `tls` entry for an ssh port deadlocks until the 5 s timeout); (2) for a TLS entry answer `200` and, when the ClientHello policy fails, **close the connection silently** (the prototype wrote an HTTP 403 text into the already-established tunnel: harmless but confusing; log the reason only); (3) refuse at once when the first byte is not `0x16` (the prototype waited the full 5 s for non-TLS bytes); (4) lowercase `connect` and absolute-form HTTP stay refused (verified); (5) set `NODE_OPTIONS=--disable-warning=UNDICI-EHPA` next to `NODE_USE_ENV_PROXY=1`; (6) `socat` goes into the image and is the only in-container helper.
- **`NODE_USE_ENV_PROXY=1` in the pi-managed node: GO** for `fetch`, core `http(s)` and child processes, in node 22.23.5 (experimental warning only, silenced as above). Set BOTH `HTTPS_PROXY` and `https_proxy` (curl, git and npm differ in what they read) and leave `NO_PROXY` empty.
- **SNI fronting: refused by the ClientHello check** (CONNECT `allowed.example` + SNI `other.example` -> `sni_mismatch`; no SNI -> `no_sni`; the ECH extension -> `ech`). Residual (documented in the spec): a different `Host:` header INSIDE the TLS session to a shared CDN is not visible to the proxy.
- **ssh behaviour:** the OpenSSH client works through `ProxyCommand` + `socat PROXY:`; both sides send their banner at once, so a proxy that peeks for a ClientHello first deadlocks (measured: `no_hello` after 5 s, `Could not read from remote repository`). `proto: "ssh"` entries must connect upstream immediately after the `200`.
- **systemd ordering: A1's version is GO.** Container unit with no dependency on the net unit; the net unit started after it with `BindsTo=<container unit> After=<container unit> Restart=on-failure RestartSec=1`.
- **Credentials/clients:** pi to an Ollama-compatible endpoint and the Claude bridge clients need nothing but the proxy variables (+ the CA of the origin in the test).

## S2.1 details

### In-container environment that made everything work
```
HTTPS_PROXY=http://127.0.0.1:3128  https_proxy=http://127.0.0.1:3128  NODE_USE_ENV_PROXY=1  (NODE_OPTIONS=--disable-warning=UNDICI-EHPA)
GIT_SSH_COMMAND="ssh -o ProxyCommand='socat - PROXY:127.0.0.1:%h:%p,proxyport=3128' -o IdentityAgent=$SSH_AUTH_SOCK -o UserKnownHostsFile=<pinned file> -o StrictHostKeyChecking=yes -o BatchMode=yes -p <port>"
```
(in the product the ssh options live in the generated `~/.ssh/config`; the host key of the Gitea host must be pinned in a copied `known_hosts`, there is no DNS and no TOFU inside).

### The measured rows (inside a pane of the hardened container; `proxy` = the sibling unit)
- curl: `https://example.com` -> `http=200` (the proxy resolved the public name and tunnelled); `https://allowed.example:18443/` (fake origin, test CA) -> `ORIGIN-OK allowed.example:18443`; `https://example.org` (not allowlisted) -> `curl: (56) CONNECT tunnel failed, response 403`; the same without a proxy variable -> `curl: (6) Could not resolve host`.
- node: `fetch("https://example.com")` without `NODE_USE_ENV_PROXY` -> `ERR EAI_AGAIN`; with it -> `status 200`; `fetch` to the fake origin -> body; a child `node` spawned by a node process (env inherited) -> `child: ORIGIN-OK ...`; core `https.get` -> `status 200` (without the variable `EAI_AGAIN`). Note: the response must be consumed or the process exited, else the keep-alive socket keeps node alive (a test artefact, not a proxy problem).
- pi: models.json `{"providers":{"fakeollama":{"baseUrl":"https://allowed.example:18443/v1","api":"openai-completions","apiKey":"fake-ollama-0000","models":[{"id":"fake-model"}]}}}`; `pi -p "say hi" --provider fakeollama --model fake-model --no-session` -> `FAKE-OLLAMA-REPLY` (a complete pi turn: request through socat -> unix socket -> proxy -> TLS origin, SSE answer back). This is the closest I can get to the real Ollama path without a credential; the real host is `ollama.com:443`.
- Claude: `ANTHROPIC_BASE_URL=https://allowed.example:18443 claude -p hello` (CLI and the SDK's bundled binary) -> the origin saw `POST /v1/messages?beta=true` with a Bearer token and answered the fake 401: `Failed to authenticate. API Error: 401 invalid token (fake server)`; with `NODE_EXTRA_CA_CERTS` unset: `SSL certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)` (the private test CA; the real endpoint has a public chain). The bridge launches the CLI/SDK binary with the parent's env (`ccChildEnv` copies `process.env`), so the proxy variables reach it; `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` is already forced by the bridge. While pi's default provider `claude-bridge` was configured, the proxy journal also recorded refused probes to `api.anthropic.com:443` before the allowlist had it: that is exactly the evidence the per-session journal is meant to give.
- git https: `git clone https://allowed.example:18443/git/gitrepo.git` (fake smart-HTTP via `git http-backend`, `GIT_SSL_CAINFO` = test CA) -> cloned, `git log` shows the commits.
- git ssh: `git clone ssh://<user>@git.example.internal/<path>` with `GIT_SSH_COMMAND` above, the throwaway key held by a host `ssh-agent` whose socket DIR is mounted -> cloned. The entry was `{ "host": "git.example.internal", "ports": [12222], "proto": "ssh", "allowPrivate": true }` (the name resolved, in the test, to a loopback address through the prototype's test DNS map).
- ssh against a `tls` entry (`sshtls.example:12222`): `fatal: Could not read from remote repository` and the journal line `refused ... why: no_hello` 5 s later (banner deadlock).
- npm: `npm view left-pad version --prefer-online` -> `1.3.0` through `registry.npmjs.org:443`.

## S2.2 details

Handcrafted probes from inside the container (a node script writing `CONNECT host:port` and a hand-built ClientHello to `127.0.0.1:3128`):

| Probe | Answer | Journal reason |
|---|---|---|
| CONNECT `allowed.example:18443`, ClientHello SNI `allowed.example` | `200`, bytes from the origin | (tunnel) |
| same, SNI `other.example` (fronting) | `200` then closed (prototype wrote a 403 text into the tunnel) | `sni_mismatch` |
| same, no SNI | closed | `no_sni` |
| same, with the ECH extension 0xfe0d | closed | `ech` |
| same, first bytes `GET / HTTP/1.1` (not TLS) | closed after 5 s | `no_hello` |
| same, silence | closed after 5 s | `no_hello` |
| `private.example` (allowlisted, resolves to loopback, no `allowPrivate`) | `403` | `private` |
| `ownif.example` (allowlisted, resolves to the HOST'S OWN interface address, a public one) | `403` | `private` (own interface) |
| `127.0.0.1:18443`, `2130706433:18443` (IP forms) | `403` | `bad_name` |
| `allowed.example.:18443` (trailing dot), `ALLOWED.example:18443` | accepted as `allowed.example` | (tunnel) |
| `allowed.example:443` (port off the entry) | `403` | `not_allowed` |
| `allowed.example:18443@evil.example`, `xn--...` IDN | `403` | `bad_target` / `not_allowed` |
| absolute-form `GET http://allowed.example:18443/`, lowercase `connect` | `403` | `not_connect` |

Raw network from inside (`--network none`): `ip -br addr` shows only `lo`; `getent hosts example.com` -> no resolution; TCP to TEST-NET-1 `192.0.2.1:443` and UDP to `192.0.2.1:53` -> `Errno 101 Network is unreachable`; TCP to the host's loopback test server (`127.0.0.1:18801` on the HOST) -> `Connection refused` (the container's own loopback); TCP to TEST-NET-3 `203.0.113.9:8787` (stand-in for the web UI address; any non-loopback address behaves the same) -> `Network is unreachable`. Contrast with [lc34]: the default pasta network reached every host-routable address; `--network none` closes all of that, the proxy is the only way out and it refuses private/own-interface destinations unless an entry says `allowPrivate`.

Systemd (S1.2 (6)): (a) stopping the container unit stopped the net unit (BindsTo); (b) `herdr session stop` made the container exit and the net unit stopped with it; (c) `kill -9` of the proxy: the net unit went `activating` and was `active` again 1 s later (`NRestarts=1`), the container unit unaffected, a client then reached the new socket through the SAME read-only directory mount (a directory mount follows a re-created socket file; a single-file mount would not); (d) starting the net unit when the container unit no longer exists fails with `Unit ... not found`, so an orphan proxy cannot be created. The prototype unlinks and re-binds its socket at start; the product must also unlink on exit.

Refusal journal lines are one JSON object per line, e.g. `{"ts":...,"event":"refused","host":"allowed.example","port":18443,"why":"sni_mismatch"}`, readable with `journalctl --user -u <net unit>`.

## S2.3 the rootless-netns nftables alternative

A container with the default pasta network started as root-in-userns with `--cap-drop=ALL --cap-add=NET_ADMIN --cap-add=SETUID --cap-add=SETGID` loaded an `inet` output chain dropping `10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, 127/8`: afterwards a host service reached through `host.containers.internal` (HTTP 200 before) was blocked (`000`) while `https://example.com` still worked (`200`); after `setpriv --reuid=1000 --regid=1000` (no capabilities) `nft flush ruleset` failed with `Operation not permitted`, the rule stayed. So an init step with `CAP_NET_ADMIN` can pin a range-based blocklist the agent cannot remove. What it cannot do: domain allowlists (no names, no SNI), exfiltration to ANY public address stays open, and it needs a root-in-userns entry step. Recommendation: not a replacement; at most a belt-and-braces layer for a future "open network with a private-range block" mode. The v1 design (`--network none` + proxy) is strictly stronger.

## Not tested (S2)
The real `ollama.com`, `api.anthropic.com`, `github.com`/`ssh.github.com` and the owner's real Gitea host (no credentials; the paths were exercised with fakes and loopback origins; DNS for the real names is done by the proxy on the host and was only exercised for `example.com` and the npm registry); HTTP/2- or QUIC-only endpoints (HTTP/3 over UDP cannot pass by construction); a real Claude turn; a very large body or long-lived stream through the proxy (idle/byte caps are T12 work); concurrency limits and slowloris caps beyond the 5 s checks; IPv6 destinations; a corporate/transparent TLS-inspecting upstream; Docker/rootless Docker.
