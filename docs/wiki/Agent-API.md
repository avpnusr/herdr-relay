# Agent API

> What a connected assistant can do through Herdr Relay, what stays in your hands, and what the API cannot protect against. This page covers the agreed v1 contract and how to connect an assistant.

## What it is

The agent API is Herdr Relay's interface for authorized assistants. A client with its own credential and a grant for a session can:

- list the sessions it is allowed to see (opaque session id, display name, `readiness` and permitted actions only);
- submit an assignment request for that session's lead;
- read the status of its own requests (state, terminal flag, delivery, counted progress, required human action, cancellation and released result references);
- cancel its own pending or running request;
- list and download files you explicitly released for its own request.

**What Relay can claim:** a remote client can do only the five operations, only on granted sessions and its own requests; nothing from a client is sent by Relay to an agent before the owner approved that exact text; revocation stops Relay from dispatching and answering; Relay hands out only bytes the owner released.

Nothing reaches an agent before you approve the exact visible text. Every request needs your approval in this release; unattended dispatch is refused. Status answers contain no agent-written text: no summary, progress label, question, unreleased file name or error. Nothing is released by default; you release a file version separately.

## What it is not

The agent API protects your Relay against remote clients and against each other. It does not protect it against programs that run as your own user on this computer, and that includes the agents in host sessions.

**What Relay must not claim:** isolation from local agents; that a token on the same machine is secret from agents there; that a local agent cannot forge an approval, a request or a result; that approved text is byte for byte what the agent read; that the audit trail is evidence against a local agent; that a spend limit is hard.

- A host-session agent already runs with your user's rights. It can read Relay's files, write queue lines or the integration and request records, type into the lead without Relay, and read a client credential stored on this computer. Relay makes no isolation claim for host sessions.
- A local process can forge an approval, a request or a result around Relay. A forged approval in a request file counts only after a restart, or when Turn on, saving the port settings or Continue reads the files again; a forged queue line with an outside marker is refused and dropped while the service is running. The approval digest is not a signature, and a key would sit in the same home directory anyway.
- The brief is checked when it is dispatched, but the agent opens the file later. Relay cannot promise that an agent read exactly the text you approved.
- The audit trail and spend limits are not a boundary against a local process: the spend pause is a courtesy brake, not a hard ceiling.
- Relay has no failure signal from an agent that gives up. A request may show as completed or waiting instead.
- Deleting a session ends access to its released results.
- An approval page shows spend only as an estimate, not as a limit, or does not show it at all.

## States

A request moves through these public states. `terminal: true` means it will not move again.

| State | Meaning | Terminal |
|---|---|---|
| `pending_approval` | accepted; nothing has reached an agent | no |
| `queued` | approved; waits for the lead to be free | no |
| `running` | handed to the lead | no |
| `cancel_requested` | stop asked, not confirmed | no |
| `in_review` | result handed in; review or approval is open | no |
| `needs_inspection` | Relay cannot tell what happened | no |
| `completed` | closed as done | yes |
| `cancelled` | withdrawn, or closed after a cancel | yes |
| `rejected` | you said no | yes |
| `expired` | not approved or not started in time, or the session ended before the start | yes |
| `failed` | you closed it after `needs_inspection`, or a dispatched request's session ended | yes |

`queued` can return to `pending_approval` when the entry is dropped or Integrations is switched off. `in_review` can return to `running` for rework. `completed` never goes back, but new released results may still appear. An approval is valid for 72 hours.

### What needs you: `requiredAction`

The status field `requiredAction` tells an assistant what is waiting on your side:

| Value | Meaning |
|---|---|
| `owner_approval` | the request is pending your decision |
| `owner_decision` | the agent asked an open question |
| `owner_review` | the work is in review and waits for you |
| `owner_attention` | Relay cannot tell what happened, or the agent finished without a result |
| `owner_release` | the request completed, nothing has been released yet, and there is a file you can release |
| `null` | nothing needs you right now |

`progress` is `{ partsDone, partsTotal }` counted by Relay from recorded parts, or `null`. Poll with `pollAfterSeconds`: 30 while the request is open, 300 when it is `completed` and nothing is released, and `null` when nothing more will come. On a `202 Accepted` the same value is in `Retry-After`.

### Cancel and stop

`POST /api/v1/requests/{id}/cancel` answers with `cancellation: { effect, stopped }`:

| Situation | `effect` | `stopped` | HTTP |
|---|---|---|---|
| pending | `withdrawn` | `confirmed` | 200 |
| queued, not sent | `dequeued` | `confirmed` | 200 |
| handed to the lead | `stop_requested` | `no` | 202 |
| Stop could not be typed | `stop_not_delivered` | `no` | 202 |
| later closed by the agent after a Stop, or by you | state `cancelled` | `reported` (agent) or `no` (you) | on GET |
| already cancelled | the recorded answer | as recorded | 200 |
| another terminal state | problem `already-finished` | | 409 |

`stopped` is `confirmed` when the entry was withdrawn or dequeued, `reported` when the agent closed it after a Stop, and `no` otherwise, including when you closed it yourself. "Stopped" means the assignment is closed; Relay cannot prove that a process the agent started has ended. Relay types the existing Stop for a client once per request, with a shared limit of 2 per minute for all clients.

## Idempotency

`POST /api/v1/sessions/{id}/assignments` requires an `Idempotency-Key` header: 1 to 128 visible ASCII characters. The key is scoped to the integration, the operation and the session, and only its SHA-256 hash is stored.

- The payload digest is a SHA-256 of canonical JSON of the normalised request with defaults filled in, prefixed `v1`.
- The same key and the same digest return `202` with the original request id and its **current** state, plus `Idempotency-Replayed: true`, after authorization runs again.
- The same key with different content is `409 idempotency-conflict` and writes nothing. The first request stands: do not send the task again under another key; repeat the exact original content to get it.
- After a timeout, connection loss, 5xx or 429, repeat the submission with the **same** key. A cancel has no `Idempotency-Key` and can simply be repeated.

A closed request is kept for 30 days and then becomes a tombstone for 90 days. A retry with a tombstoned key answers `410 idempotency-key-expired`, not new work. After 90 days the key is unknown; use a new UUID for each task. Even then a repeat only creates a new request that needs your approval.

**After a 404 for a request you know, wait and ask again, never resubmit with a new key.** A client's own request or replayed key in a granted, not-ended session that is briefly unreadable answers `503 busy` with `Retry-After` rather than 404; everything else stays `not-found`.

## Limits

| Limit | Per client | All clients |
|---|---|---|
| Requests | 5/s, 60/min | 20/s, 240/min |
| In flight | 4 | 16 |
| Body | 200 KiB, 10 s | 8 at once |
| New requests per day | 20 (you may set 1 to 50) | 100 |
| Open requests (pending, queued, running) | 3 (you may set 1 to 10) | 20 |
| Approved and unsent per session | | 5 of the lead's 20 places |
| Downloads at once | 2 | 4 |

- Limits shared by all clients answer a fixed `Retry-After` (60 seconds for the short limits, 3600 for the daily and open-request limits), so one client cannot learn about another's activity.
- A request the web server itself refuses (headers too large, too slow) can answer 400, 408, 417 or 431 without a problem body.
- Outside work is refused when the work log reports near full (80 %) or the session's blob folder is over 75 %. Your own work keeps the rest.
- The owner's write and prompt budgets are never used by the API.
- Bad credentials are rejected cheaply, denial audit lines are capped, and there is no per-address lock-out behind a proxy.

Request content limits:

- `title`: 1 to 80 characters from the queue title set. It is refused, not cleaned, so you see what was sent.
- `brief` plus `expectedOutcome`: at most 32,000 characters after CRLF becomes LF. Control, zero-width, bidi, tag and filler characters are refused; a full Relay credential in the text is refused too.
- `priority`: `normal` (default) or `low`. `review` is a boolean wish; you pick the reviewer.
- Unknown fields are refused at every level. A request returns at most 40 results and at most 10 validation errors.
- The sessions list takes `limit` 1 to 50 (default 20) and a cursor; the response carries `nextCursor` or `null`.

## Permissions

"Own" means created by this client (same integration id). "Granted" means the grant names this session incarnation and the session is eligible now. Everything not listed is denied.

| Action | Object | You (browser) | Client (scope needed) |
|---|---|---|---|
| Discover sessions | sessions | all | `sessions:read`, granted only: opaque id, display name, readiness word, permitted actions |
| Submit an assignment | assignment for the lead | direct, as today | `requests:create`, granted; creates an admission record |
| Read status | request | all | `requests:read`, own |
| Withdraw pending or queued | request | all | `requests:cancel`, own |
| Ask to stop running work | request | all | `requests:cancel`, own; recorded as asked, never as stopped |
| List and download a released result | released version | all versions | `results:read`, own, and released |
| Approve, reject or edit | pending request | yes | never |
| Release or withdraw a release | file version | yes | never |
| Approve before closure, reviews | assignment | as today | never |
| Turn on, create, widen or add a grant, extend, rotate, raise limits, remote switch, port or proxy settings, register an OAuth client, continue after login token change | integration | yes, with the login token in the same request | never |
| Revoke, narrow, switch off | integration | yes, no extra step | never; only you can revoke a token, in Settings > Integrations |
| See audit activity | integrations | yes | never |
| Everything else (terminals, prompts, files, settings, providers, team, sessions, missions, ideas, questions) | - | as today | never |

A client may not choose a member, mission, `replaces`, `idea`, `start: now` or `steerLead`. A review request is a wish and cannot name a reviewer key, because that would disclose team members. Local agents through Relay have no client actions; anonymous requests get nothing.

## Problems

Errors use `application/problem+json` (RFC 9457): `type`, `title`, `status`, fixed `detail`, `instance` (`urn:uuid:<correlation id>`) and the extension `code`. Validation errors add `errors: [{ pointer, code }]`, at most 10, never the input value. `type` is the absolute URL of the matching heading on this page, so its anchor is the problem code below.

Every answer carries `Cache-Control: no-store` and a Relay `Relay-Correlation-Id`. `401 invalid-credential` adds `WWW-Authenticate: Bearer`; `405 method-not-allowed` adds `Allow`; `429` answers and `503 busy` add `Retry-After`.

### bad-request

400. The request is malformed or a value, such as a query limit or cursor, is outside the contract.

### idempotency-key-required

400. A submission has no `Idempotency-Key` header.

### invalid-credential

401. The credential is missing, unknown, expired or revoked; all look the same. The response carries `WWW-Authenticate: Bearer`. Requests authenticate with a Bearer credential only; a cookie is never read.

### origin-not-allowed

403. The request carried an `Origin` header. The API refuses any Origin and sends no CORS headers.

### secure-transport-required

403. The request did not arrive over HTTPS at the configured public name. Clients use only the HTTPS address.

### insufficient-scope

403. The credential and session are valid, but the grant lacks the scope the action needs. A missing scope for a session the client cannot already see is `not-found` instead. Listing sessions returns this only if nothing is left to list and a session was hidden for a lacking `sessions:read`; no grants gives an empty `200`.

### not-found

404. A missing, foreign, ungranted, ended or deleted object gives the same answer, so a client cannot learn that another client's request or another session exists. After a 404 for a request you know, wait and ask again; never resubmit under a new key.

### method-not-allowed

405. The method is not in the route table, including `OPTIONS` and `HEAD`. The `Allow` header lists the allowed methods for that path.

### idempotency-conflict

409. The same `Idempotency-Key` was used with different content. Nothing is written and the first request stands. Do not send the task again under another key; repeat the exact original content to get it.

### session-not-ready

409. The granted session cannot accept an assignment right now.

### already-finished

409. The request is in another terminal state. Cancelling an already-cancelled request returns its recorded answer with `200` instead.

### idempotency-key-expired

410. The request was closed and its key is now a tombstone. A retry with the same content gets this answer, not new work. After 90 days the key is unknown; use a new UUID for each task.

### result-unavailable

410. A released blob is missing or damaged; the released hash must match the bytes.

### length-required

411. A POST body did not declare its length.

### too-large

413. The body is over 200 KiB.

### unsupported-media-type

415. A POST body is not `application/json`.

### misdirected

421. The `Host` header does not name this Relay. A foreign Host is refused before a credential is read.

### invalid-content

422. The content failed validation: unknown fields, lengths or patterns, or refused characters such as control, zero-width, bidi, tag and filler characters, or a copied Relay credential. `errors` lists at most 10 pointers and fixed codes, never the value. CRLF is normalised to LF before checking.

### rate-limited

429. A rate or count limit was reached, always with `Retry-After`. Limits shared by all clients use a fixed value: 60 for the short limits, 3600 for the daily and open-request limits.

### backlog-full

429. The request store is full. The oldest closed request is turned into a tombstone early to make room; if that is not enough, this answer is returned with `Retry-After`. A tombstone is never dropped to make room.

### internal

500. An internal error; the problem body carries fixed text and never echoes input.

### busy

503. Relay is temporarily unable to answer safely, for example for your own request or replayed key while its session is briefly unreadable, or when work facts cannot be read. It carries `Retry-After`; wait and ask again, and never resubmit under a new key.

## Threat model in plain words

| Situation | What Relay does | What is left |
|---|---|---|
| A client credential is stolen | It can use only the five operations, only on granted sessions and its own requests. It expires, can be revoked at once, and every submission still needs your approval. | Until you revoke it, the thief can read released results and send texts to you. |
| A browser cookie is stolen | It cannot turn Integrations on, create or widen an integration, or rotate it. It can approve and release, like you can. | It equals you today; use **Log out all browsers** and change the login token. |
| A hostile brief tries to instruct the lead | You approve the full visible text; hidden characters are refused; the text is quoted; outside work gets its own GO text naming the integration. | You can still approve something harmful. |
| A private file ends up in a report | Nothing is released by default. You release a file version separately, with preview and hash; status carries no agent-written text. | You can still release a file you should not. |
| One client tries to read or cancel another's work | Every lookup starts from the integration; Relay creates its own session id tied to the session folder, not just its name; foreign, missing and ungranted objects give the same 404. | A local process can read the files on this computer. |
| A submission is retried or a crash happens | The key and digest live in one record written atomically; the dispatch mark is written before typing; an unclear delivery is held instead of resent. | After 90 days a repeated key is unknown and creates a new request that still needs your approval. |
| A client tries to exhaust the queue or disk | The limits above apply, and outside work never gets the last share of the queue, work log or blob folder. | A local process can still fill the disk. |
| An agent on your team or a package Relay uses is compromised | Only the bytes you released are handed to a client. | It has your user's rights, so it is covered by the limits in "What it is not". |

## Revoke and switch off

- **Revoke an integration (you):** ends the integration, all its credentials and all its unfinished requests; queued entries are dropped. Its id is never used again. Downloads re-check after reading the blob and before sending. Work already running goes on; the page says "Work already running goes on. Stop it here." with the existing Stop. Revoke and switch off do not stop the review of work already delivered. Only you can revoke a token or an assistant, in Settings > Integrations; a client has no revoke operation.
- **Switch off Integrations (you):** works at once from the browser. Machine paths vanish, unsent outside entries are dropped and their requests go back to `pending_approval`. No approval waits while off, and an older Relay finds nothing in the queue. While it is off, another account on the same computer can take the loopback port; a process that cannot bind its port has the API off, never writes API files and skips outside queue entries instead of dropping them.
- **Rotate:** rotating a client credential makes a new secret in the same integration; the old one ends at once, or after 1 or 24 hours if you choose. Rotating the login token leaves the API paused until you confirm with the new login token; confirming signs every remote client (`/mcp`) out, and it signs in again. "Log out all browsers" says connected assistants stay and offers "Also turn off Integrations" in the same dialog.

## Rollback

Versions 0.6.5 and older have no agent API. Do not roll back to one of them while an outside work entry is in the queue. Older versions do not deliver that work, and a forgotten outside entry blocks the lead's queue in the old version until it is cancelled. Switch Integrations off and make sure no outside work remains before rolling back.

If you did not, and you cancelled or dropped an outside entry in the older version, the newer version shows its request as waiting for approval again: reject it there. An entry you left in the queue is delivered once by the newer version after you return to it. A review of outside work does not start in the older version.

On a computer with several accounts, another account can take the loopback port while the API is off.

## Set up

This section connects one assistant for the first time. Examples use `shop` for a session, `docs` for the assistant, `lead` for its lead and `relay.example` for the API address.

### 1. Turn Integrations on, add an assistant and copy its token once

1. Open **Settings > Integrations**.
2. On a fresh Relay, open **Port and proxy** first. Set **Port for assistants** (a number from 1024 to 32767); leave **Public name of your https proxy (empty: none)** and **Proxy addresses (empty: this computer only)** empty for a local-only connection. Click **Save port and proxy**, enter **Your Relay login token** and confirm. The page shows the new address. This saves the port while Integrations is still off.
3. Click **Turn on**, enter **Your Relay login token** and confirm. The page shows **On** and **Address for assistants, on this computer only:** followed by `http://127.0.0.1:<port>` for the port you chose. A later visit only needs **Turn on**.
4. Under **Connected assistants**, click **Add assistant**. Fill **Name** (for example `docs`) and **Token is valid for (days)** (default 90; 1 to 365). For each session the assistant may use, tick the session's rights: **See this session**, **Send requests**, **Follow its requests**, **Cancel its requests** and **Download released results**. A session with no ticked right is not granted; with no grant at all the card says **No session is granted: it can do nothing.** You may set **Open requests at once (empty: default)** and **New requests a day (empty: default)**; empty uses the default of 3 open and 20 new a day. Click **Add assistant** and enter **Your Relay login token**.
5. A **New token** box appears with **New token for docs.** and the warning **It is shown only now: put it into the assistant before you leave this tab.** Click **Copy** (or select it) and store it in the assistant's secret configuration, never in a prompt, a chat message or your notes. Click **Done**. The token is not shown again; if you lose it, use **New token** on the assistant's card.

Never give the assistant **Your Relay login token**. The assistant gets only the token from the **New token** box; that token cannot open the Relay browser pages, approve requests or change settings.

![Settings, Integrations on a phone: under Waiting for you the request Check the guest checkout from docs for the session shop; below it the assistant docs, marked Active, with its expiry and last use, its request counts, its access to the session shop with the rights in words, and the buttons Add access, Remove access, Raise limits, Extend, New token and Revoke](../screenshots/phone-integrations.png)

### 2. Approve a request and release a result

When an assistant submits a request, **Waiting for you** lists it as **Waiting for your approval**. Open it, read **Request** and **Expected outcome**, and check the session, rights and limits shown above them. The page warns **It runs with your user's rights on this computer. A spend limit is only a soft brake.** Pick a **Reviewer** or **No reviewer** and tick **Require my approval before closing** if you want that extra step. Click **Approve** to queue it for the lead, or **Reject** to end it; the note says **Ends the request. The assistant sees it was rejected.** After approval the page says **Approved ...: your approval is required before closing** or **it closes without your approval**.

![A request from a connected assistant on a phone: Check the guest checkout, Waiting for your approval, the note that it runs with your user's rights on this computer, who it is from, the session, the assistant's rights and limits, when its access ends, when the request arrived and expires, and the start of the request text](../screenshots/phone-request-approval.png)

When the work has files, the request page shows **Files** with **Nothing is released by itself. The assistant can download what you release.** Tick a file, use **Preview** to check it, then click **Release to docs**. **Released** lists it; **Withdraw** removes future downloads, and the note says **Withdraw stops further downloads, not copies already taken.**

Read a file with **Preview** before you release it: the page warns about hidden characters only in a file you opened, and only in the part it loaded (large files are not loaded whole). If you use **Assign again** on outside work in the Team room, the new assignment keeps the outside mark, but its files cannot be released to the assistant's request.

### 3. Reach the API on this computer or through a private HTTPS proxy

**On the Relay computer:** use the address shown under **Address for assistants**, `http://127.0.0.1:<port>`. Write `127.0.0.1`: the MCP adapter refuses `localhost`. No other computer reaches this loopback address.

**From another computer:** use only HTTPS through a TLS reverse proxy on a private network, such as WireGuard. Give the API its own name (for example `relay.example`) and forward **only** the agent API paths to the **Port for assistants**. Never forward the web app's port, and never expose this name to the public internet.

In **Settings > Integrations > Port and proxy**:

- **Public name of your https proxy (empty: none)** is the exact `Host` clients use, for example `relay.example`; it must match the name in the Caddy block below.
- **Proxy addresses (empty: this computer only)** lists the private-network address(es) of the proxy machine, at most 4. For a proxy on another computer, Relay's own `host` in `config.json` must be one specific address on a WireGuard interface, not loopback, a wildcard or a host name. The settings note says why when this is not true. Saving **Port and proxy** needs **Your Relay login token** and is audited.
- With proxy addresses saved, Relay listens on the agent port on loopback and also on Relay's own `host` address. On that address it accepts a request only from a listed proxy address, with `Host` exactly the public name and exactly one `X-Forwarded-Proto: https` header. Everything else is refused before the token is looked at.
- TLS ends at the proxy. The last hop to Relay is plain HTTP over WireGuard or a private network, or over loopback; it is not TLS. The strict alternative is a TLS proxy on the Relay computer itself, or passing TLS through to a TLS proxy on the Relay computer.

A Caddy block in the style of `deploy/Caddyfile.example`:

```caddy
# relay.example = Public name of your https proxy
# <agent-port> = Port for assistants
# On the Relay computer: reverse_proxy 127.0.0.1:<agent-port>.
# On another computer of the private network: replace 127.0.0.1 with
# Relay's WireGuard address (the host in config.json).
# Caddy sends the original Host unchanged. Do NOT add "header_up Host ...":
# Relay checks that Host is exactly the public name.
# Close port 80 and do not publish this name publicly.
relay.example {
	tls internal
	@agent_api path /api/v1/*
	# For remote sign-in (/mcp) use this line instead of the one above:
	# @agent_api path /api/v1/* /mcp /oauth/* /.well-known/oauth-authorization-server /.well-known/oauth-protected-resource/mcp
	handle @agent_api {
		reverse_proxy 127.0.0.1:<agent-port> {
			header_up X-Forwarded-Proto https
		}
	}
	respond 404
}
```

`tls internal` issues a certificate from Caddy's internal authority; install that root certificate on the assistant's computer, or set `NODE_EXTRA_CA_CERTS` for the stdio adapter. Without `tls internal`, Caddy tries for a public certificate, which needs public DNS and ports; do not do that for a private address. The block forwards only `/api/v1/*` to the agent port (with the second line also `/mcp` and the sign-in paths) and answers 404 for everything else, so the web app is never reachable through this name.

#### Remote MCP with sign-in (`/mcp` and `/oauth`)

An MCP client that can sign in with OAuth can use `https://relay.example/mcp` instead of the stdio adapter. It is off by default and needs the public name and the proxy paths above.

1. In **Settings > Integrations**, under **Remote assistants (sign in)**, click **Turn on remote sign-in** and enter **Your Relay login token**.
2. Register the client: choose the assistant it signs in as, give it a name and its exact redirect address (`https://`, or `http://` to `127.0.0.1`, `localhost` or `[::1]`; plain ASCII). Enter the login token again. Give the assistant the client ID and the address shown.
3. When the assistant signs in, Relay shows its own sign-in page. Enter the login token and press **Continue**, check the sessions and rights it shows, then press **Allow**. Do this only if you started the sign-in yourself just now.

- Remote use works only while the assistant also has a valid access token in Relay. When its last one expires or is revoked by you, remote access for it stops.
- Rotating that token does **not** sign remote clients out. After a leak on their side, click **Remove** on the client. Rights you add to the assistant later apply to a sign-in it already has, as far as that sign-in asked for them.
- **Turn off remote sign-in**, turning Integrations off, or changing the public name signs every remote client out; they sign in again. Changing the login token pauses them; when you confirm with **Continue**, every remote client is signed out and signs in again. The clients stay registered.
- Every assignment still waits for your approval.
- A stranger who reaches this name can flood `/oauth/` and `/mcp`; Relay sees only the proxy's address. If your proxy can limit requests per address, limit these paths there. Someone who knows a client ID can also keep the sign-in page or your login token tries busy for up to ten minutes.
- If the page says Relay cannot use `agent-oauth.json`, move that file (in Relay's settings folder) away. Then turn remote sign-in off and on: it starts with no clients and no sign-ins.
- Clients that only reach public addresses are not covered: keep this name private.

### 4. The MCP adapter (stdio)

Build the single-file adapter in the Relay folder (a checkout with installed `node_modules`):

```sh
node scripts/build-agent-mcp.ts <dir>
```

This writes `<dir>/relay-mcp.mjs` and `<dir>/relay-mcp.mjs.sha256` (default `<dir>` is `dist/agent-mcp`). No installer or deploy step builds it in this release. Copy both files to the assistant's computer, which needs Node 22 or newer. In that folder verify the copy:

```sh
sha256sum -c relay-mcp.mjs.sha256
# macOS:
shasum -a 256 -c relay-mcp.mjs.sha256
```

Create a token file that belongs to you, has mode `0600` and is not a link. For example:

```sh
umask 077; cat > ~/relay-token
# paste the token from the New token box, press Enter, then Ctrl-D
chmod 600 ~/relay-token
```

`umask` does not change an existing file, so keep the `chmod 600`. Give the adapter `RELAY_URL` as `https://relay.example` (or `http://127.0.0.1:<port>` on the Relay computer; `http://localhost` is refused), and exactly one of `RELAY_TOKEN_FILE` (its full path) or `RELAY_TOKEN`. The token is never an argument. With a proxy's own certificate authority, add `NODE_EXTRA_CA_CERTS` pointing to the full path of its root certificate. If the certificate is not trusted, the adapter answers **The certificate is not trusted on this computer. Nothing was sent. Ask the user to install the proxy's root certificate or set NODE_EXTRA_CA_CERTS, and to check RELAY_URL.**

A usual client entry:

```json
{
  "mcpServers": {
    "relay": {
      "command": "node",
      "args": ["/full/path/relay-mcp.mjs"],
      "env": {
        "RELAY_URL": "https://relay.example",
        "RELAY_TOKEN_FILE": "/full/path/relay-token"
      }
    }
  }
}
```

Any assistant or program with a shell on that computer can read the token file or environment. On Windows only `RELAY_TOKEN` is likely to work, because the file mode check expects a private `0600` file. The adapter writes no files; the assistant program may keep large results in its own temporary files.

### 5. Client examples with curl

These use placeholders `RELAY_URL`, `RELAY_TOKEN`, `SESSION_ID`, `REQUEST_ID` and `ARTIFACT_ID`. Check every path, field and header against `docs/openapi/agent-api-v1.json`; this API serves only `Authorization: Bearer`, refuses any `Origin` header, never reads a cookie and answers `OPTIONS` and `HEAD` with 405.

```sh
export RELAY_URL=https://relay.example
export RELAY_TOKEN='<token from the New token box>'
```

**List sessions:** `GET /api/v1/sessions`, with optional `limit` (1 to 50, default 20) and `cursor` (the previous `nextCursor`). Use the returned opaque `id` (for example `ses_...`), not the display name `shop`, in later paths.

```sh
curl -sS "$RELAY_URL/api/v1/sessions?limit=20" \
  -H "Authorization: Bearer $RELAY_TOKEN"
```

The answer has `items` with `id`, `name`, `readiness` (`ready` or `not_ready`) and `actions` (for example `["submit"]`), plus `nextCursor` or `null`.

**Submit a request:** `POST /api/v1/sessions/{id}/assignments`. `Idempotency-Key` is required (1 to 128 visible ASCII characters); `title` and `brief` are required, `expectedOutcome`, `priority` (`normal` or `low`) and `review` are optional. Unknown fields are refused. curl sends `Content-Length` for `-d`; the API refuses a POST without it.

```sh
curl -sS -D - -X POST "$RELAY_URL/api/v1/sessions/$SESSION_ID/assignments" \
  -H "Authorization: Bearer $RELAY_TOKEN" \
  -H "Idempotency-Key: 6f1c2a9e-4b7d-4a1f-9c3e-2d5b8a7f1c40" \
  -H "Content-Type: application/json" \
  -d '{"title":"Check the guest checkout","brief":"Check the checkout page with a new address.","expectedOutcome":"A short list of problems found.","priority":"normal","review":false}'
```

The answer is 202 with `Location`, `Relay-Correlation-Id`, optional `Retry-After` and `Idempotency-Replayed: true` on a replay, and a JSON body with `id`, `state`, `statusUrl` and `pollAfterSeconds`. Repeat a timed-out, lost, 5xx or 429 submission with the **same** key and the same content; a changed payload returns 409 `idempotency-conflict`. A cancel has no `Idempotency-Key` and can simply be repeated.

**Poll status:** `GET /api/v1/requests/{id}` with the `REQUEST_ID` from the answer (or `statusUrl`). Wait `pollAfterSeconds` between calls. A new request is `pending_approval` until you approve it; check `state`, `requiredAction`, `progress`, `cancellation` and `results`.

```sh
curl -sS "$RELAY_URL/api/v1/requests/$REQUEST_ID" \
  -H "Authorization: Bearer $RELAY_TOKEN"
```

A result entry has `artifactId`, `name`, `size`, `mediaType`, `version` and `releasedAt`; status carries no agent-written text and lists only files you released, at most 40.

**Download a released result:** `GET /api/v1/requests/{id}/deliverables/{artifactId}` with the `artifactId` from `results`. The answer is the bytes with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`; a missing or damaged blob is 410 `result-unavailable`.

```sh
curl -sS "$RELAY_URL/api/v1/requests/$REQUEST_ID/deliverables/$ARTIFACT_ID" \
  -H "Authorization: Bearer $RELAY_TOKEN" \
  -o released-file
```

**Cancel:** `POST /api/v1/requests/{id}/cancel` with an empty body or `{}`. It answers 200 or 202 with `cancellation: { effect, stopped }`; 200 means withdrawn or dequeued (`stopped: "confirmed"`), 202 means a stop was requested or could not be typed (`stopped: "no"`). Already cancelled returns its recorded answer; another terminal state returns 409 `already-finished`.

```sh
curl -sS -X POST "$RELAY_URL/api/v1/requests/$REQUEST_ID/cancel" \
  -H "Authorization: Bearer $RELAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

After a 404 for a request you know, wait and ask again; never resubmit the task under a new key. A 429 or 503 `busy` carries `Retry-After`; wait that long before asking again. The full state list, cancel effects and problem codes are above.

### 6. Permission matrix

"Granted" means the grant names this session and it is eligible now; "own" means created by this assistant. Everything not listed is denied. The full table is under [Permissions](#permissions).

| Action | Assistant (`docs`) | You in the browser |
|---|---|---|
| See granted sessions, readiness and permitted actions | `sessions:read` | all sessions |
| Submit an assignment request | `requests:create` on a granted session; creates an admission record only | direct, as today |
| Follow its own requests | `requests:read`, own only | all requests |
| Withdraw pending or queued work, or ask to stop running work | `requests:cancel`, own only; a running stop is requested, never reported as stopped | all |
| List and download released results | `results:read`, own request and released files only | all versions |
| Approve, reject, release or withdraw a release | never | yes, with your logged-in browser |
| Approve before closing, reviews | never | as today |
| Turn on, create an assistant, **Add access**, **Extend**, **New token** (rotate), **Raise limits**, **Save port and proxy**, **Continue** after a login token change | never | yes, **with Your Relay login token in the same request** |
| **Remove access** (narrow), **Revoke**, **Delete** after revoke, **Turn off** | never | yes, logged-in browser is enough |
| See audit activity | never | Settings > Integrations, **Audit log** |
| Terminals, prompts, files on disk, settings, providers, team, sessions, missions, ideas, questions | never | as today |

Only you can revoke a token or an assistant, in Settings > Integrations; a client has no revoke operation. The client token and **Your Relay login token** are separate; the assistant never receives the login token.

### 7. Turning off, revoking, rollback, limits and what the API cannot protect against

**Turn off and revoke.** **Turn off** works at once from **Settings > Integrations**: machine paths vanish, unsent outside work is dropped and its requests go back to **Waiting for your approval** (`pending_approval`). The note says **Approved requests that have not started are not sent; they wait for your approval again. Work already running goes on: stop it from the request.** **Revoke** on an assistant's card, then **Revoke it** (or **Keep it**), says **Its token stops working and its unfinished requests are cancelled. Work already running goes on: stop it from the request.** Its id is never used again; after revoking, **Delete** removes it from the list. **New token** (rotate) offers when the old token stops: **at once**, **after 1 hour** or **after 24 hours**, and **This does not extend the assistant's own access. Use Extend for that.** Turning off or revoking does not stop the review of work already delivered. Details: [Revoke and switch off](#revoke-and-switch-off).

If the page is paused, it says why, for example **The login token changed. Assistants are paused until you confirm with the new one.** (confirm with **Continue**), **Another program uses the port, so assistants are paused.** or **The proxy address is not available, so assistants are paused.** After a login token change, check the assistants and their remote clients, and revoke or remove any you do not know before confirming. Confirming signs every remote client out; each one signs in again.

If the port is taken when Relay starts, **Turn off** reports that it failed, and Integrations comes back on at the next start with a free port. To turn it off for good, choose another port under **Port and proxy**, save it, and then turn it off. Until then the page may show no assistants; they are not deleted.

**Roll back to an older Relay.** Versions 0.6.5 and older have no agent API. Do not roll back to one of them while any outside work entry is still in the queue. Older versions do not deliver that entry and a forgotten outside entry blocks the lead's queue until it is cancelled. First click **Turn off** and make sure no outside work remains; then roll back. Details: [Rollback](#rollback).

**Limits to keep in mind (A21 and general limits).**

- An agent that gives up shows as completed or waiting; Relay has no failure signal from it.
- Deleting a session ends access to its released results.
- On a computer with several accounts, another account can take the loopback port while the API is off. If Relay cannot bind its port, the API is off: it never writes API files and skips outside queue entries instead of dropping them.
- The approval page shows spend only as an estimate, not as a limit, or does not show it at all. The page warns **A spend limit is only a soft brake**.
- Tokens are valid for 90 days by default (1 to 365); an approval is valid for 72 hours; a closed request is kept for 30 days and then becomes a tombstone for 90 days. Request rates, open-request counts, body size, retention and per-session limits are in [Limits](#limits).

**What the API cannot protect against.**

- Programs and agents that run as your own OS user, including agents in host sessions, are not separated from Relay or from each other. They can read Relay's files, write queue lines or integration records, type into the lead without Relay and read a token stored on this computer. Relay makes no process-isolation claim for host sessions.
- A local process can forge an approval, a request or a result around Relay. A forged approval in a request file counts only after a restart, or when Turn on, saving the port settings or Continue reads the files again; a forged queue line with an outside marker is refused and dropped while the service is running. The approval digest is not a signature, and the audit trail is not evidence against a local process.
- Relay checks the brief when it is dispatched, but the agent opens the file later: it cannot promise that the agent read exactly the text you approved.
- A stolen assistant token can use the five operations on granted sessions and its own requests until you revoke it; every submission still needs your approval, but the thief can read released results and send texts to you.
- A stolen browser cookie equals you for approve and release; it cannot turn Integrations on, create or widen an assistant or rotate it. Use **Log out all browsers** and change the login token; the dialog also offers **Also turn off Integrations**.
- A hostile brief can still be harmful if you approve it; hidden characters are refused, the text is quoted and outside work gets its own GO text naming the assistant, but you decide.
- A private file can still be released by mistake; withdrawing stops further downloads, not copies already taken, and deleting a session ends access to its released results.
- A local process can fill the disk; a spend pause is a courtesy brake, not a hard ceiling, and there is no failure signal from an agent that stops trying.

See [What it is not](#what-it-is-not) and [Threat model in plain words](#threat-model-in-plain-words) for the complete list.
