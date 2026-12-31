# Secure agent API: threat model and security requirements

Written before the design (`2026-12-31-agent-api-design.md`, whose amendments win where they differ). Code: the working tree on branch `agentapi` (brief names HEAD 9a568764). **Nothing was run.** Everything is from reading, and I did not check with `git` that the tree equals that commit.
Marks: **[V]** verified by reading the cited line, **[I]** inference, **[U]** unknown. Paths without a folder are in `src/server/`. Standards were read as copies downloaded 2026-12-31.

## 0. The short version

1. Against **remote and network attackers and against other API clients**, Relay can enforce real boundaries: identity, scope, approval, ownership, limits, release.
2. Against **a process of Relay's own OS user** (every agent in a host session) it can enforce nothing. Such a process can already queue work, type into the lead, plant a login or replace the server. The API must say so and must not call itself isolation.
3. The largest new risk is not a stolen token. It is this chain: **hostile brief, owner approves, agent with the owner's full rights reads a private file, puts it into a report, the client downloads it.** Only two human steps break it: approval of the exact text, and a separate release of the exact bytes. Both must exist, and status answers must not carry agent-written text around them.
4. Three traps in the present code would break the design if it simply calls `assignCreate`:
   - external text would be stored and announced as the **owner's** (W1);
   - records are keyed by **session name** and outlive the session (W2);
   - the last check before typing does **not** repeat the brief check, so a revocation in that window is missed (W3).
5. My recommendation: do not ship unattended dispatch in this release (decision D-1). Ship REST and stdio first, and remote MCP with OAuth behind its own switch and its own review (D-2).

## 1. Trust boundaries, actors, assets

### 1.1 Actors

| Id | Actor | Trust |
|---|---|---|
| O | Owner in a browser, with the login token or a valid cookie | full |
| C1, C2 | Authorized client (assistant), each with its own credential | only what its grant says; its text is hostile |
| T | Thief of a client credential | equals that client until revoked |
| K | Thief of a browser cookie | equals the owner today |
| N | Network attacker, web page in the owner's browser (CSRF, DNS rebinding) | none |
| L, W | Lead or worker agent in a **host** session; runs as Relay's OS user; may be prompt-injected | none in theory, everything in practice |
| X | Agent in a **container** session | none; cannot receive assignments today (`workwrites.ts` `load`, code `container`) [V] |
| P | Reverse proxy that ends TLS | trusted for transport only |
| A | OAuth authorization server, if external | trusted to authenticate, not to authorize Relay objects |

### 1.2 Assets
Owner login and cookies; client verifiers and tokens; grants; admission records and approvals; brief text; agent output and hand-ins; session and project names; provider keys on the host; provider money; the owner's queue and store capacity; the audit trail.

### 1.3 Boundaries
- B1 network or proxy to HTTP server. B2 browser routes against machine routes. B3 client against client. B4 session against session, **including an old and a new session of the same name**. B5 pending request to queued work (approval). B6 queued work to typed prompt (dispatch). B7 agent output to client (release). B8 Relay to its files and to agents of the same user: **not an enforceable boundary**.

### 1.4 What an agent of the same OS user can do today

| Object | Read | Write or forge | Evidence |
|---|---|---|---|
| Unit and sandbox | - | No filesystem sandbox, on purpose. `NoNewPrivileges` covers the app only, not web-started sessions | `deploy/herdr-webui.service:13-15,43` [V] |
| `token.hash` | yes | Replace. Takes effect only after a restart, since the hash is read once at start | `auth.ts` comment above `loadTokenHash` [V] |
| `sessions.json` | yes (hashes) | Plant a login that works after a restart; it does not change `token_fingerprint` | `docs/wiki/Security-model.md`, "Residual risks" [V] |
| `config.json`, `settings.json`, `push.json`, `vapid.json` | yes | yes | same page, "Where things are stored" [V] |
| Server memory | possible where `/proc/sys/kernel/yama/ptrace_scope` is `0` | yes | kernel setting [V]; that the Node process is attachable was not tried [I]. Hosts differ [U] |
| Queue log | yes | Any line. The CLI writes it directly by design | `queuefile.ts` `appendQueue`, used by the CLI [V] |
| Caller identity of the CLI | - | The pane id comes from the environment; `callerOf` only compares strings | `queuefile.ts:189-196`, `deploy/queue/herdr-queue.ts:238` [V] |
| Work log (the "owner proof") | yes | A `request` line with a planned id **is** the proof; file checks are only owner, mode and size | `workstore.ts:368-372`, `:175` [V]. A forged line counts once the cached fold is dropped, at the latest after a restart [I] |
| Brief file in the project | yes | Yes. The hash is checked at delivery, but the agent opens the file **later** | `workwrites.ts:107-113`, `workerqueue.ts:465-475` [V] |
| `.herdr-team/state.json` | yes | Yes; it names the lead pane and terminal. Checks are owner and mode only | `queuefile.ts:204-222` [V] |
| Blob store | yes | Add and delete. A changed blob is detected: the hash is recomputed on read | `blobstore.ts:201-214` [V] |
| Terminals | yes | Type into any pane through herdr directly, with no Relay involved | `Security-model.md`, first and last section [V as documented] |
| Built app, unit file, pi extensions | yes | yes | same section [V as documented] |
| Journal | yes | "Agents cannot edit" it (`audit.ts` header). Not tested [U]. Adding look-alike lines is likely possible [I] |
| Client token on the same host | yes, from the adapter's file, environment or memory | - | consequence of the above [I] |

### 1.5 What the API can honestly claim
**May claim:** a remote client can do only the five operations, only on granted sessions and its own requests; nothing from a client is sent by Relay to an agent before the owner approved that exact text; revocation stops Relay from dispatching and answering; Relay hands out only bytes the owner released.
**Must not claim:** isolation from local agents; that a token on the same machine is secret from agents there; that a local agent cannot forge an approval, a request or a result; that approved text is byte for byte what the agent read; that the audit trail is evidence against a local agent; that a spend limit is hard.
Wording proposal: *"The agent API protects your Relay against remote clients and against each other. It does not protect it against programs that run as your own user on this computer, and that includes the agents in host sessions."*

## 2. Permission matrix

"own" means created by this client (same integration id). "granted" means the grant names this session **incarnation** and the session is eligible now. Everything not listed is denied.

| Action | Object | Owner (browser) | Client, scope needed | Local agent (L, W) through Relay | Anonymous |
|---|---|---|---|---|---|
| Discover | sessions | all | `sessions:read`, granted only: opaque id, display name, readiness word, permitted actions | - | no |
| Submit | assignment for the lead | direct, as today | `requests:create`, granted; result is an admission record | - | no |
| Read status | request | all | `requests:read`, own | - | no |
| Withdraw pending or queued | request | all | `requests:cancel`, own | - | no |
| Ask to stop running work | request | all | `requests:cancel`, own; recorded as asked, never as stopped | - | no |
| List and download result | released version | all versions | `results:read`, own, and released | - | no |
| Approve, reject, edit | pending request | yes | **never** | **never** (no CLI verb) | no |
| Release, withdraw release | file version | yes | **never** | **never** | no |
| Approve before closure, reviews | assignment | as today | **never** | as today | no |
| Create, widen, rotate, extend, unattended | integration | yes, **with fresh login** | **never** | **never** | no |
| Revoke, narrow, global off | integration | yes, no extra step | revoking its own token is allowed | - | no |
| See audit activity | integrations | yes | **never** | - | no |
| Everything else (terminals, prompts, files, settings, providers, team, sessions, missions, ideas, questions) | - | as today | **never** | as today | no |

Notes:
- "Never" for local agents means Relay offers no way. Section 1.4 says what they can do around Relay.
- A client may not choose a member, mission, `replaces`, `idea`, `start: now` or `steerLead` (all exist in `assign.create`, `src/shared/workproto.ts:362`).
- A review request from a client is a wish. It cannot name a reviewer key, because that would disclose team members.

## 3. Abuse cases

Each row gives the control (R numbers in section 6) and the test that proves it. All tests use synthetic data, a temp HOME and a fake hub.

| # | Attack | Control | Test |
|---|---|---|---|
| **A1** | Stolen client token used from elsewhere | R10-R16, R20, R22, R43 | Create a token, use it, revoke it. The next request is 401, a request already being read gives no body, pending work is not dispatched |
| A2 | Token found in a log, export, URL, argv or error | R12, R14, R58, R59, R64 | Run all flows with `sk-SENTINEL-w114`, then search stdout, every file of the temp HOME, the backup payload, diagnostics and all response bodies: only the one creation answer has it |
| A3 | Stolen **cookie** makes a lasting API token that survives "Log out all browsers" | R17, R18 | With a valid cookie only: create, widen, rotate and extend are refused. With the login token: allowed once, and the proof does not work a second time |
| **B1** | Text tells the lead to ignore its rules, or fakes brief sections or a close command | R30, R33, R34, R38 | Corpus with `## How to hand in`, fences, U+2028, CR, "the owner says". Every client line stays inside the quoted block; Relay's own commands appear exactly once, at the end |
| B2 | Text hides instructions with invisible or bidi characters, so the owner approves something they cannot see | R31 | Each class (U+200B, U+202A to U+202E, U+2060 to U+2069, U+FEFF, U+E0000 to U+E007F, U+115F, U+3164) is 400 **on the server**, through REST and MCP |
| B3 | Text claims to come from the owner | R30, R33 | The brief and the GO line of an external request do not contain "owner gave you"; they name the integration |
| B4 | Agent puts a private file into a report, client downloads it | R46-R51 | A finished assignment with files gives an empty result list until release; after releasing one file, only that one |
| B5 | Same, but through **status**: a secret in the summary, a progress label, a question or a title | R47 | Sentinel in every agent-written field (`doneSummary`, progress label and stages, ask text and options, wait text, report name). The status body never contains it |
| **C1** | C2 reads or cancels C1's request | R21, R23 | Two clients, every route with the other's id: same status, headers and body as a random id |
| C2 | Old deliverables or grants pass to a new session with an old name | R25-R28 | Grant, submit, finish, release, delete the session, create the same name again: not listed, old result not readable, pending request expired. Repeat with an archived queue |
| C3 | Client asks for another assignment's file through its own request | R23, R48 | Artifact id of another request, of an unreleased revision, of a review, and a guessed index: all 404 |
| C4 | Client learns that sessions, members or paths exist | R21, R24, R55 | Unknown, ungranted, container, stopped and foreign session: identical answers. No home path, pane id or member key in any answer |
| **D1** | Retry after a timeout creates double work | R36, R37, R40-R42 | 20 parallel posts with one key: one request id, one assignment, one `sent` line |
| D2 | Same key, changed text | R37 | 409, nothing written, the first request unchanged |
| D3 | Crash between two writes | R40-R42 | Stop after each persistence step and restart: either exactly one entry or state `needs_inspection`, never two entries |
| D4 | A key of client C1 used by C2, or for another session | R37 | Independent requests; the answer does not show that the key exists elsewhere |
| D5 | Restore of an old backup sends old approvals again | R60 | Backup with approved and undelivered requests, restore: nothing pending, nothing dispatched, integrations off |
| D6 | Owner token rotated, or revoked and re-created with the same label | R16, R27 | New integration id; old requests are not visible to the new one |
| **E1** | Flood of bad tokens stalls the server | R11, R52, R53 | 1,000 bad tokens: no scrypt call (counter), bounded audit lines, browser login still works |
| E2 | One client fills the owner's queue, work log or file store | R44, R45, R54 | Fill the client's limits: the owner's own `assign.create` still works in the same session |
| E3 | Slow bodies, deep JSON, long lists, many connections | R52, R56 | Slow body ends by the deadline; over-size is 413 before buffering; the in-flight cap holds; the slot is freed on abort |
| E4 | "Stop" spam uses up the prompt budget shared with the owner | R45 | A client cancels many times; an owner prompt still goes out |
| E5 | Money: a client starts expensive work | R35, R44, D-1 | No dispatch without approval; unknown budget state means none |
| **F1** | Compromised worker forges a request, approval or result | Not preventable (1.4). R61, R62, R65 limit accidents and make traces | Documentation test: the exact limit text is on the Settings page and in the guide. A changed integrations file is refused, reported and never loaded at run time |
| F2 | Worker's file name or content attacks the client or browser | R50, R51 | HTML, SVG, script and odd names: `text/plain` or `attachment`, `nosniff`, `sandbox`, encoded name |
| F3 | Worker hands in more files after the release | R48, R49 | After release, hand in a new file and a late copy: the client still gets only the released hash |
| **G1** | Client approves itself through another route | R1, R2, R7 | Bearer token on `/ws`, `/api/me`, `/api/artifact`, `/api/login`: as anonymous. Cookie on `/api/v1/*` and `/mcp`: 401 |
| G2 | Text changed after approval, or approval used for another session or limit | R35, R38 | Change each bound field in turn: approval no longer valid, nothing dispatched |
| G3 | Revoked, session replaced or expired between approval and typing | R39 | Revoke **while the screen read is pending** (injected await): no `sent` line, no prompt |
| G4 | Two devices approve and reject at once | R36 | One decision wins; the other gets "already decided" |
| G5 | A push alert or link approves with one tap | R57 | The alert has no text and no action; opening it needs a login and shows the full text |
| **H1** | Confused deputy: a hostile page or client gets a code through the owner's earlier consent | R66-R72 | Second client with another `client_id` or redirect: consent page every time; nothing granted by an earlier consent |
| H2 | Code theft, replay, PKCE downgrade, redirect tricks | R68, R69 | Reused code revokes its tokens; missing or `plain` challenge refused; verifier without challenge refused; redirect differing by a slash, port, case or user-info refused |
| H3 | Refresh token replay | R70 | Using an old refresh token ends the whole family |
| **I1** | DNS rebinding to 127.0.0.1 | R3, R5 | Foreign `Host` gives 421 on `/api/v1/*`, `/mcp`, `/.well-known/*` and every OAuth route, before the token is looked at |
| I2 | A web page posts to a machine route | R4-R6 | Any `Origin` on REST: 403. `text/plain` and form bodies: 415. `OPTIONS`: no CORS header |
| I3 | Clickjacking or CSRF on approve and consent | R4, R67 | Frame refused by CSP; a consent POST with foreign or missing `Origin`, or a stale nonce, refused |
| **J1** | Client sends a token made for another service, or Relay passes a token on | R66, R71, R72 | Wrong audience, wrong issuer, a REST token at `/mcp` and an OAuth token at REST: 401. The adapter's outgoing requests are recorded: the token goes only to the configured Relay |
| J2 | `Mcp-Session-Id` or another handle used as identity | R66 | A valid-looking handle without a token: 401 |
| J3 | Closing the MCP connection cancels the assignment | R42 | Disconnect during submit: the request exists once and is not cancelled |

## 4. Existing weaknesses the new surface would widen

**W1. External work would be recorded as the owner's.** `assignCreate` calls `addEntry` with `caller: { owner: true }, by: "lead"` (`workwrites.ts:494`). "Owner proof" only means "the server planned this id" (`workstore.ts:368-372`), and automatic reviews already use the same event (`workservice.ts`, `autoReviews`). The lead is told "the owner gave you an objective" (`src/shared/queue.ts:716-719`). Harm: a prompt-injected assistant speaks with the owner's authority, and every later check cannot tell the two apart. [V] R30, R33.

**W2. A session name is the only key, and history outlives the session.** Work log, blobs and queue archive are found by name (`workstore.ts:52-57`, `workservice.ts:241`). Deleting removes the team record only (`memberwiring.ts:454-471`), retiring moves the queue into an archive that is still read (`sessionleftovers.ts:96-123`, `workservice.ts:318`), and the wiki says history stays for a later session of that name (`docs/wiki/New-assignment.md:79`). `TeamRecord` has no unique id (`src/shared/members.ts:75-87`), and the hub's `instance` changes on every reconnect (`hub.ts:7-9`). `artifactLookup` finds old files under the new session (`workservice.ts:916-931`). Fine for one owner, a cross-session leak for a client. [V] R25-R28.

**W3. The brief check is not repeated right before typing.** In `workerqueue.ts` the owner check runs at about line 470. Then the tick awaits a screen read, and earlier prompts of the same tick. The last re-read before the `sent` line (`:603`) covers pause, queue head, hold and lead status, **not** `briefCheck`. A revocation or changed brief in that window is still delivered. [V] R39.

**W4. Steering is a second delivery path.** `steerLead` (`workwrites.ts:533` and its own function) types into a **working** lead and has its own copy of the checks. A hook added only to the tick would miss it. [V] R32, R39.

**W5. Text checks on the server allow invisible characters.** `wireBody` refuses control characters only (`src/shared/workproto.ts:287-292`). The refusal of hidden characters is in the browser's file loader only (`web/src/work/assignlogic.ts`, `withFile`). [V] R31.

**W6. A crash leaves a request that can never finish by itself.** The `request` line is written before the queue entry. After a restart a retry with the same op finds no entry and answers `changed` (`workwrites.ts:391-393`), because `failedCreates` is in memory only (`:77`). Safe against double work, but the client would be told "conflict" for a correct retry. [V] R41.

**W7. "Sent" is written before the prompt.** A crash right after `workerqueue.ts:603` leaves "sent" with nothing typed, and an unclear answer is never resent (`:618`). That is right, but the API must not report it as running. [V code, I for the crash] R41, R42.

**W8. Moving and editing change identity and content.** `assignMove` makes a new id with `replaces` and drops the old one (`workwrites.ts`, `assignMove`); `assignEdit` rewrites a queued brief. A request that stores only the first id loses its work, and an edit would run under the old approval. [V] R38, R43.

**W9. Two limits are shared by everyone.** Work writes are limited **per login with no global budget**, justified by "one owner" (`settingslimits.ts:1-7`). "Stop" uses the global prompt budget of the owner (`workwrites.ts`, `assignCancel`, `takeGlobal`). [V] R45, R54.

**W10. Permanent stores fill up.** The work log is capped at 16 MiB with no compaction (`workstore.ts:20`, `:302-304`), blobs at 512 MiB per session (`blobstore.ts:11`), the queue at 200 per session (`src/shared/queue.ts:17`). When full, the **owner** can no longer assign there. A client with 64,000-character briefs gets there faster. [V] R44, R45.

**W11. Origin rule and machine clients.** Every non-GET without an allowed `Origin` is refused (`http.ts:528`). A machine client sends none. The tempting fix, "missing Origin is fine", would remove CSRF protection from the browser routes. [V] R2, R4.

**W12. Login checks are expensive and block.** `verifyToken` uses `scryptSync` (`auth.ts`). Right for logins with 10 attempts per window, but used for every API call it would stall the server. Limits per address do not help behind a proxy, since `ipOf` is always the proxy (`http.ts:219`). [V] R11, R53.

**W13. "Log out all browsers" does not know API credentials.** `logoutAll` ends cookies, push and team starts (`http.ts:280` ff.). An owner with a lost phone would think all access is gone. [V] R18.

**W14. Audit refuses exact names only.** `DENY_KEYS` (`audit.ts:9-15`) has `token`, `auth`, `cookie`, but not `authorization`, `bearer`, `verifier`, `client_secret`, `code_verifier`, `refresh_token`, `title`, `brief`, `expect`. `code` is used everywhere for reasons, so an OAuth module that logs `{ code }` writes an authorization code to the journal. Internal errors log only the error name; keep it so. [V] R58.

**W15. Late files change a finished result.** `lateCopies` adds a report to a done assignment and makes a new revision (`workservice.ts:972` ff.). Hand-ins are checked by name only (`blobstore.ts:31`, `:115`): any project file with a harmless name can be handed in. "Newest revision" is therefore never a safe thing to release. [V] R48, R49.

**W16. The page policy will meet the OAuth flow.** The cookie is `SameSite=Strict` (`http.ts`, `cookieFlags`), so a jump from a client's site to `/authorize` arrives **without** the login. The CSP has `form-action 'self'` (`httpcommon.ts:10`), which some browsers also apply to the redirect after a form post, so the way back to the client can be blocked. The risk is that someone loosens either one globally. [V settings, I effect] R67.

Smaller facts:
- `/api/artifact` is a cookie route and names files by session name and index: do not reuse it for clients, only its byte-type and header code. [V]
- `AUTHISH_PARAM` refuses query names with `session`, `key`, `token` and so on (`httpcommon.ts:17`). Keep it, and name cursors and filters accordingly. [V]
- Container agents cannot reach Relay's loopback through the container proxy: own and loopback addresses are always refused (`netallow.ts:115-123`, `:158-168`). Keep it. [V]
- The setup gate answers 404 for unknown `/api/*`, and it answers `/.well-known/*` and `/mcp` through the static handler (`setupgate.ts`, `handle`). It must stay that way. [V]

## 5. The OAuth authorization server for remote MCP

**Fixed points from the specs.** Authorization is optional in MCP; HTTP servers SHOULD follow the spec, stdio SHOULD NOT and takes credentials from the environment (`mcp-basic-authorization-index.md:27-29`). If followed: Protected Resource Metadata (`:80`), audience check on every request (`:311-325`), no tokens in URLs (`:279`), S256 PKCE advertised in metadata (`mcp-basic-authorization-security-considerations.md:57-68`), exact redirect URIs (`:80`), refresh rotation for public clients (`:41`), HTTPS for all endpoints (`:49`). The current protocol has no session header and no handshake any more (`mcp-changelog.md`, major changes 1 and 2).

| Option | For | Against |
|---|---|---|
| **1. Own code** | no dependency; fits Relay's stores | The classic place for serious mistakes: code replay, mix-up, redirects, rotation races, downgrade. The objective asks for a maintained SDK. **Refuse** |
| **2. Embedded maintained library** | Works for a self-hoster with one login; the consent page can show Relay's sessions; revocation is immediate, because issuer and resource share one store | A new dependency tree in the process that can type into terminals; Relay becomes an identity provider on the same origin as the owner's cookie; needs W16 solved |
| **3. External server** | Mature, often with a second factor; Relay stays a pure resource server with the least code | One more service for every user; many setups lack resource indicators [U]; scopes there know nothing about Relay sessions, so a second Relay grant is needed anyway; revocation is only as fast as token lifetime or introspection |

**My view:** build Relay as a **pure resource server** behind a small verifier interface (`token -> integration id, scopes, audience, expiry`). Then add **option 2** as the default, in its own module, off by default, with this narrow profile:
- authorization code with S256 only; no implicit, password or client-credentials grant;
- clients **registered in advance by the owner** in Settings; no dynamic registration, and no Client ID Metadata Documents in the first version (they make Relay fetch a URL a stranger chose: `security-considerations.md:97-99`);
- **opaque** tokens stored as hashes, so no signing keys, no JWT algorithm questions and immediate revocation;
- access tokens for 10 minutes or less, rotating refresh tokens with family revocation;
- the OAuth client maps to an **integration**. The token only proves identity. Sessions, limits and approval stay in Relay's grant and are checked on every call.

Option 3 can come later through the same interface.

**Unknown, and must be proved before choosing a library** (I had no network and found no MCP SDK in pi's installed tree): is it maintained; its number of dependencies and install scripts; Node 22.18; does it force PKCE and exact redirects; `resource` in both requests with `invalid_target`; rotation with replay detection; `iss` in the response; can it run without a cookie of its own; which protocol revisions the SDK really speaks. `project.md` also forbids new dependencies without the owner. The objective asks for a maintained SDK, but I would name the exact packages to the owner before installing.

**Risks that stay:** a phished owner can approve a hostile client; a compromised library has the owner's rights; without a second factor the Relay login token protects the consent page; and publishing `/authorize`, `/token` and `/mcp` puts a service on the internet that the wiki says never to publish (`Security-model.md`, "Good to know"). The guide needs a proxy recipe that exposes **only** the machine paths.

## 6. Requirements

MUST blocks the merge. SHOULD needs a written reason if left out.

### Routes and transport
- **R1 MUST** Off by default. While off, and in setup mode, every machine path (`/api/v1/*`, `/mcp`, `/.well-known/oauth-*`, OAuth routes) gives the same 404 as an unknown path, with no token lookup. The global switch works at once, without a restart.
- **R2 MUST** Machine and browser authentication are separate code paths, chosen by exact path **before** authentication. A bearer token is never read on browser routes or `/ws`; a cookie is never read on machine routes. A machine request that carries only a cookie is 401.
- **R3 MUST** The existing `Host`, URL-length and query-name checks (`checkRequest`) run first on every machine route, unchanged.
- **R4 MUST** The Origin rule at `http.ts:528` stays exactly as it is for browser routes. Machine routes are branched off before it. Owner actions (approve, reject, release, grants) go only through browser routes with cookie and Origin.
- **R5 MUST** REST refuses any request with an `Origin` header (403). `/mcp` refuses a present `Origin` that is not on an explicit list (403), and accepts a missing one only with a valid token.
- **R6 MUST** No `Access-Control-Allow-*` header anywhere. `OPTIONS` is 405. Bodies are `application/json` only.
- **R7 MUST** No machine route can reach a ws message handler, `hub.prompt`, the terminal, or a function that takes a path.
- **R8 MUST** Off loopback only with TLS: accept a machine request if peer **and** `Host` are loopback, or if the peer is loopback (a proxy on this computer) and `Host` belongs to an `https://` entry of `allowedOrigins`. Otherwise 403. `X-Forwarded-*` is never used. Document that Relay cannot see whether a local proxy really used TLS.
- **R9 SHOULD** Offer a separate listener or a documented proxy rule, so that a public proxy exposes only machine paths and never the login page.

### Credentials
- **R10 MUST** Tokens have at least 256 random bits from `node:crypto`, a recognizable prefix (for secret scanners) and a public lookup id. Shown once.
- **R11 MUST** Store only id and SHA-256 of the secret part; compare with `timingSafeEqual`; do the same work for an unknown id. **No scrypt** per request.
- **R12 MUST** The token is accepted only in `Authorization: Bearer`. Never in a URL, body, cookie or MCP tool argument.
- **R13 MUST** Every credential has an expiry (proposal: 90 days by default, 1 year at most). Expired and revoked give the same 401.
- **R14 MUST** The creation answer is `no-store`. The page keeps the token in memory only and clears it on leaving. It is not in browser storage, the DOM after closing, the audit, push or activity.
- **R15 MUST** Revocation is saved to disk first and takes effect at once in memory. If the write fails, the credential stays refused in this process and the owner sees the error (as `SessionStore.destroy` does).
- **R16 MUST** Rotation makes a new secret for the same integration and names the overlap: none by default, at most 24 hours if chosen. A deleted integration's id is never used again.
- **R17 MUST** Creating, widening, extending, rotating, turning on unattended mode and registering an OAuth client need **fresh owner authentication**: the login token again, bound to that one change, valid once and for at most 5 minutes, with its own rate limit that cannot lock the normal login. Revoking, narrowing and turning off need none.
- **R18 MUST** "Log out all browsers" says in its dialog that API connections stay and offers to pause them in the same step. `rotate` pauses all integrations until confirmed.
- **R19 MUST** The stdio adapter reads the token from a 0600 file or the environment, never from argv, refuses a looser file, and never puts the token into tool results, errors or logs. The guide says that an agent with a shell on that computer can read it.
- **R20 SHOULD** Show last use (time, and loopback or proxy) and warn about first use after a long pause.

### Authorization and identity
- **R21 MUST** Deny by default. One function decides `(integration, scope, action, object)` for REST and MCP alike and is called inside the shared service, not only in the routes.
- **R22 MUST** Grants are read again on **every** request and on every page of a list. Nothing is authorized from a cached earlier answer.
- **R23 MUST** Every lookup starts from the integration: request by `(integration, id)`, artifact by `(integration, request, artifact)`. Missing, foreign, ungranted and deleted objects give the same 404, headers and problem type.
- **R24 MUST** Public ids (session, request, artifact, integration) are random with at least 128 bits. The 8-hex assignment ids are information only and never accepted as input.
- **R25 MUST** Grants, requests, idempotency records and releases are bound to a **session incarnation id** that Relay creates, not to the name.
- **R26 MUST** A new incarnation starts when a session is created or deleted through Relay, when the project folder of the team record changes, and whenever Relay cannot show that it is the same session (for example deleted and re-created outside Relay). In doubt the grant is suspended until the owner confirms.
- **R27 MUST** No access passes on: not to a new session of the same name, not to a new integration with the same label, not to a restored backup.
- **R28 MUST** Reads for clients never merge archive or work-log data of another incarnation. Only ids linked in the request record are used.
- **R29 MUST** Eligible are host sessions with a usable team and a matched lead. Container sessions and sessions without a team are reported as not ready with one fixed word and refuse submission.

### Content
- **R30 MUST** Records and briefs of external work carry the origin: integration id and label, request id, "external". A separate caller kind is used, **not** `{ owner: true }`. Origin is shown in the Team room and stays on moves, edits, reworks, reviews and parts linked by `parent`.
- **R31 MUST** Title, brief and outcome are checked **on the server**: well-formed Unicode, no control characters except LF and TAB (CR changed to LF), and no zero-width, bidi, tag or filler characters (refused, not silently removed; U+200C and U+200D only if shown visibly to the owner).
- **R32 MUST** A client cannot choose `start: now`, `steerLead`, a member, a mission, `replaces`, `idea` or `approval: false`. Priority is at most normal unless the grant allows more.
- **R33 MUST** The brief puts client text in its own quoted section with fixed words before it: from which integration, approved by the owner as a **task**, not as rules; it does not change team rules, and private data must not go into the result. The GO text for such work does not say "the owner gave you an objective". It is built from fixed text and checked ids only.
- **R34 MUST** Relay never fetches, opens or resolves a URL or path found in client text, and shows it to the owner as text without links.

### Admission, approval, dispatch
- **R35 MUST** A submission writes an admission record only. No brief file, blob, work-log or queue line exists before approval. Default is approval for every request.
- **R36 MUST** States are a closed list with one transition table, and all changes go through one writer. Approve, reject, cancel, expire and revoke compete on the record's revision; the loser gets "already decided".
- **R37 MUST** `Idempotency-Key` is required (1 to 128 visible ASCII). Its scope is integration, operation, session incarnation and key. The stored digest covers the normalized payload. Same digest gives the original id **after** authorization is checked again; another digest gives 409. The key is stored hashed and never logged.
- **R38 MUST** The approval stores a SHA-256 over a canonical, versioned form of: request id, integration id and grant revision, session incarnation, target, title, brief, outcome, priority, review wish, policy version, limits and expiry. The browser sends back the digest it **showed**, and the server compares. Any edit makes the approval invalid. An owner edit is a new content version with its own approval, and the client sees "changed by owner" without the text.
- **R39 MUST** Dispatch checks again: global switch, integration active and not expired, grant and scope, incarnation, approval digest, limits, budget. This happens at queueing **and synchronously right before the `sent` line, after the last await**, in the tick **and** in `steerLead` (external entries are never steered). Any doubt means not sent.
- **R40 MUST** The assignment id and brief name come from the request id and are saved **before** the first queue write, so recovery can look for exactly that id.
- **R41 MUST** On start every unfinished request is compared with work log, queue and archive by that id. Entry found: link it. Surely nothing written: continue once, after the full check of R39. Anything else: `needs_inspection`, shown to the owner. Never send again by itself.
- **R42 MUST** Transport events change nothing: a lost answer, a closed MCP stream or a restart neither cancels nor repeats a request. Over MCP the idempotency key is a **required tool argument**, and an unconfirmed prompt is reported as "delivery unknown", not "running".
- **R43 MUST** Revocation or deleting the integration ends all pending and queued requests of that client (queued entries are dropped before they are sent) and closes all reads. Already running work continues. The page says so and offers Stop to the owner. After a move the request follows the new id.
- **R44 MUST** Unattended mode, if it ships at all (D-1): off by default, per integration **and** session, with fresh login, an end date, a maximum number of runs per day, one at a time, and no automatic release. It is refused if the budget state is unknown, or if the owner asks for a spend ceiling, because Relay's limit is documented as "a courtesy brake, not a security boundary" (`docs/wiki/Spend-limits.md`).

### Limits
- **R45 MUST** Per client **and** global limits: requests per second and minute, pending requests, queued and running work, stored bytes. External work can never use the last part of queue, work log or blob store (proposal: external at most 25 %, refused when the work log reports near full). Client actions never use the owner's prompt or write budget.

### Results
- **R46 MUST** Nothing is released by default. A done, approved or reviewed assignment is not a released one. Release is its own owner action.
- **R47 MUST** Status contains only fixed words, numbers, times and ids made by Relay. **No agent-written text**: no summary, progress label, question, option, wait text, report name or error. "The owner is needed" is one fixed word.
- **R48 MUST** A release names exactly request, revision, index, SHA-256 and size, and the owner sees file names and a preview first. The client gets a new random artifact id. "Newest" is never released.
- **R49 MUST** Late files, rework and new revisions are not released automatically. A release can be withdrawn, which stops further downloads (documented: not copies already taken).
- **R50 MUST** Bytes come only from the blob store through `readBlob`, which recomputes the hash, and must equal the released hash. No project path is opened for a client.
- **R51 MUST** Downloads use `Content-Disposition: attachment`, a type from the bytes, `nosniff`, CSP `default-src 'none'; sandbox`, `no-store` and an encoded name. MCP returns text results as data with a fixed note that the content is untrusted, and has a size limit.

### Input, errors, abuse
- **R52 MUST** Bodies are bounded by declared length before reading and by count while reading, with a deadline and a cap on parallel bodies, per client and in total. The slot is freed on every path.
- **R53 MUST** Failed authentication never locks out others: no lockout by address (behind a proxy all share one), cheap checks, and audit lines limited per reason and second.
- **R54 MUST** A global limiter exists beside the one per client. 429 carries `Retry-After`.
- **R55 MUST** Errors follow RFC 9457 with a fixed list of types, a correlation id made by Relay and no echo of input, paths, names, stack or internal codes. A client's correlation id is never copied into logs or headers.
- **R56 MUST** Strict schemas: unknown and duplicate fields refused, lists and depth bounded, cursors opaque and bound to the integration.
- **R57 MUST** Push and activity entries have fixed text, at most the integration label, and no title or brief. No approval from the notification itself.

### Logging, storage, recovery
- **R58 MUST** Audit uses fixed events and an **allow list** of fields for the new module: ids, integration, action, state, reason word, time, correlation id. Extend `DENY_KEYS` as in W14. No title, brief, file name, label from a client, token, code or raw error.
- **R59 MUST** A sentinel test covers logs, files, backup, diagnostics, errors and push for tokens, brief text and file content (A2, B5).
- **R60 MUST** Verifiers, OAuth data, pending requests and approvals are **not** in a backup, and the omission is listed. After a restore everything external is off and nothing is dispatched. The new file names go into `STATE_FILE_BASES` (`backup/paths.ts:12`), and an old release must still be able to restore (compare `providers.json`).
- **R61 MUST** New files are 0600 in 0700 folders through `privatefile.ts`: no links, own user, bounded, strict parser. Broken or strange means the API stays **off**, never "empty and on".
- **R62 MUST** Memory is authoritative while running. The grant file is read at start only, and a change by someone else is refused, reported and never loaded live. At start the page shows the number of active integrations, so that a planted one can be noticed.
- **R63 MUST** Retention is bounded and documented for requests, idempotency records and audit views. An idempotency record lives at least as long as its request can be read. After it is gone the key gives a clear answer, not silently new work.
- **R64 MUST** Diagnostics show counts and fixed words only.
- **R65 MUST** The limits text of 1.5 is in Settings, Integrations, in the setup guide and in `Security-model.md`.

### MCP and OAuth
- **R66 MUST** The MCP adapter calls the same service with the same checks. No handle, session id, `clientInfo`, tool annotation or header counts as identity. REST tokens and OAuth tokens are not interchangeable.
- **R67 MUST** The consent page is Relay's own: needs the owner's login (fresh, R17), shows client name as **untrusted**, the redirect host, sessions and rights, cannot be framed, and uses a one-time nonce and an Origin check. The global cookie and CSP settings are **not** loosened: solve W16 with a page that continues inside Relay and with a policy for that one response.
- **R68 MUST** Exact string match of redirect URIs, HTTPS only (loopback for native clients, only the port may differ; RFC 9700, 2.1). No open redirect: on a bad client or redirect show an error page and do not redirect.
- **R69 MUST** S256 is required for every client. Codes live at most 60 seconds, work once, and are bound to client, redirect, challenge and resource. Reuse revokes the tokens made from it. A verifier without a challenge is refused (RFC 9700, 2.1.1).
- **R70 MUST** Refresh tokens rotate; replay ends the family. They are bound to client, scope and resource, and expire when unused (RFC 9700, 4.14.2).
- **R71 MUST** The audience is the exact `/mcp` URI: `resource` is needed at authorization and token request, otherwise `invalid_target` (RFC 8707), and it is checked on every call. 401 carries `resource_metadata`. Metadata comes from configuration, never from the `Host` header.
- **R72 MUST** No token passthrough: Relay never sends a received token anywhere, and the remote adapter does not forward it to REST but calls the service directly. The authorization server fetches no URL supplied by a client in this version.

## 7. Decisions for the lead

- **D-1 Unattended dispatch.** The objective allows it "only through explicit owner opt-in with enforceable restrictions". In host sessions Relay cannot enforce tool or data restrictions, since the lead runs with the owner's full rights and no sandbox (1.4), and the spend limit is soft. **Recommendation: leave it out of this release** and say so. Alternative: R44. Risk of the alternative: one stolen token or one injected assistant runs code as the owner without a human. How to check: ask whether any restriction in R44 would stop a brief that says "read a private file"; none does.
- **D-2 Remote MCP.** Release REST and stdio first; OAuth and `/mcp` behind a separate switch, with their own review. **Recommended yes.** The objective asks for remote support, so this is an order of work, not a cut.
- **D-3 Session identity.** There is no unique session id today (W2). Relay has to create one. How to notice a session deleted and re-created **outside** Relay is **[U]**. Recommendation: use the project folder plus the recorded lead terminal as a continuity check and suspend in doubt. To verify: a throwaway herdr session, deleted and re-created with the same name and folder, and one herdr restart, and see which of these values change. The architect should answer this before the data model is fixed.
- **D-4 Status without agent text (R47).** The client then sees "working, 3 of 5 parts" but not what the agent wrote. **Recommended yes.** Otherwise status is a way around the release step.
- **D-5 Remote proxy.** With R8, a proxy on **another** computer is refused, as for provider keys (`http.ts:119-129`). **Recommended yes**; the way to use it is a small local proxy or a tunnel that ends on this computer.
- **D-6 Cancelling running work.** Existing "Stop" types into the pane and depends on the agent. Recommendation: a client's cancel on running work becomes a **stop request**. Relay may send the existing Stop text only from a separate budget, and the state stays `cancel_requested` until the assignment really closes. `mode: final` (`workwrites.ts:883`) only closes the record, so it must never be reported as "stopped".

## 8. Not checked
- Nothing was run: no request, no timing, no crash test, no browser.
- Whether same-user memory reading really works on the Node process, and whether the journal can be changed or imitated.
- The effect of `form-action 'self'` and `SameSite=Strict` in real browsers (W16).
- Any SDK or OAuth library: names, versions, state, features.
- RFC 7636, 8414 and 9728 were searched, not read in full; the OWASP file was only searched.
- I did not talk to the architect and found no design file yet (`docs/superpowers/specs/2026-12-31-*` does not exist).
