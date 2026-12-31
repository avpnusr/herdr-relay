# Secure agent API: design

Status: agreed 2026-12-31. Requirements (R, W, D numbers): `2026-12-31-agent-api-requirements.md`. Line numbers were read at commit 9a568764.

## Amendments (binding; they win over the text below)

From the design review, a measurement of herdr session folders, a package check, and the assumption that every client of the API can reach Relay over a private network.

**Transport (replaces rules 2 to 4 of section 7)**
- A1. Machine paths are served by their own small HTTP server, never by the main server. No branch in `route()`, no change to the Origin rule. That server has no cookie code, no `/ws` and no login page. It serves `/api/v1/*`, later `/mcp`, `/.well-known/oauth-*` and `/oauth/*`.
- A2. While Integrations is on it listens on `127.0.0.1:<agent port>`, below the ephemeral range. Port and proxy settings live in `integrations.json` as `listen: { port, publicName?, proxies: [] }`, never in `config.json`. It doubles as the instance lock: a process that cannot bind it has the API off, never writes the API files, and skips outside queue entries instead of dropping them.
- A3. Proxy mode, in the first release, empty by default: the same server also listens on the configured address. A request there is accepted only if the peer equals one listed address exactly (at most 4), the local address belongs to a WireGuard interface (`DEVTYPE=wireguard`; refuse to save if that cannot be shown), `Host` is exactly the one public name, and `X-Forwarded-Proto` appears once and is exactly `https`. Changing it needs the login token and is audited. The list is never an identity and does not affect limits or browser routes. Everything else is refused before the token is looked at.
- A4. Clients use only the `https` name. The guide and Settings show only that address. The stdio adapter refuses `http://` to anything but loopback. The proxy example sets the header, closes port 80 and forwards only to the agent port.
- A5. The stdio adapter usually runs on another computer: ship it as one bundled file that runs without the repository, and test it that way.

**Correctness and security**
- A6. A rework of outside work keeps its origin. `reviewChanges` (and `assignMove` of such a rework) passes the origin to `briefText`, sets `ext` and uses `goOutsideText`. "Outside entry that needs the gate" means `ext` present **and** `isOwnerEntry` false, in the tick, in recovery and in the drop on revoke.
- A7. Recovery row C of 3.2 is removed: `dispatching` with an open entry is always `held`.
- A8. While delivery is `unconfirmed` and nothing was recorded for the assignment (progress line, part with this parent, hand-in, done), the public state is `needs_inspection`. A busy lead is not evidence. Owner buttons: "It is running", "Ask me again", "Close".
- A9. For outside entries the prompt's last-moment hook also asks the gate (`paused: () => old() || !gate.stillAllowed(entry)`).
- A10. A cancel writes its mark (fsynced) first; gate and hook refuse when it is set; while a prompt is in flight its outcome decides between "dequeued" and Stop. The Stop is typed at most once.
- A11. `cancellation.stopped` is `"confirmed"` (withdrawn or dequeued), `"reported"` (the agent closed it after a stop) or `"no"` (anything else, also when the owner closed it).
- A12. Before the request text is shown, queued or dispatched, its digest must equal the one in memory; otherwise `held`.
- A13. Creating an assignment does all awaits first and writes steps 2 to 4 of 3.1 in one synchronous block.
- A14. Refusal reasons are two groups. End: revoked, grant gone, session ended, approval expired, text or brief wrong. Wait (approval kept): session briefly unreadable, budget unknown, lead not matched; after 10 minutes of waiting the entry is dropped and the request returns to `pending_approval`, so the owner's own queue is not blocked.
- A15. A full record store turns the oldest closed record into a tombstone early, else 429 `backlog-full`. A tombstone is never dropped to make room.
- A16. The journal says "From <label>" for outside work (`src/shared/journal.ts`); parts derive the mark from their parent.
- A17. The audit has a fixed list of events and allowed fields, the correlation id on each line, and rate-limited denial lines.
- A18. A cancel, revoke or recovery step never relies on an old release reading `ext`. The rollback guide says that a forgotten outside entry blocks the lead's queue in the old version until it is cancelled.
- A23. Request records carry `closedAt` (set exactly when closed; the 30 days count from it) and tombstones carry the session id, because a key is scoped to a session. `approval.login` is the 8-digit browser fingerprint.
- A24. A damaged `last-use.json` starts empty and is logged; it gives no rights, so it does not switch the API off.
- A25. Origin is kept on **every** path that copies outside work, not only rework and move: "Assign again" (`assign.create` with `replaces`), review requests and automatic reviews. `createOutside` refuses an id that already has owner proof. The delivery tick chooses the outside GO text by `ext`, also when there is owner proof.
- A26. Start order (with A2): read only the switch and `listen` (strict, writes nothing), bind the port, read them again and go on only if the port is unchanged, then load the store. When turning on: bind first, load the store again, then write `on`. After a late bind the store is loaded again.
- A27. A request's state is changed with its head only; the store adds the text it reads and verifies. If the text on disk is missing or differs, the record is written with `content: null`, allowed only for `held` and `closed`; text found on disk is never adopted. `rev` must be the stored one plus 1 and identity fields never change. A closed request never reopens and its outcome never changes; only releases may be added or withdrawn. Every settings write, also one that takes access away, carries a change counter, so an older copy is refused.
- A28. Section 6.2: the session folder is read with `stat` (following a link), not `lstat`, so a session re-created behind a link is noticed. The continuity check has a synchronous part for every synchronous gate, and no client access is allowed without its answer `same` (listing may also show `not_ready`), a matching login fingerprint and, over remote `/mcp`, the remote switch.
- A29. The delivery gate answers yes, `end`, `wait` or `skip`; a throw or anything else is `wait`. `skip` (no gate, API not ready, lock not ours) leaves the entry and the owner's next one goes past it for a minute, then the gate is asked again. The 10 minutes of `wait` count while the entry is open. An outside entry with a missing or wrong brief or text is `end`. An automatic review of outside work needs a named reviewer (not "my approval before closing") and a sent source; it is refused only for an ended session or a missing request record. Revoke and switch off do not stop the review of work already delivered.
- A30. A caller's **own** request (or replayed key) in a granted, not ended session whose continuity is `not_ready` answers 503 `busy` with `Retry-After`, not 404: a 404 could make an assistant submit the same work again. Everything else stays `not-found`. The guide says: after a 404 for a request you know, ask again later, never resubmit under a new key.
- A31. A request record is closed when its work is done or cancelled (before limits are counted, on read, cancel and replay, and in the tick); `done` wins over a cancel mark, `completed` never goes back. `owner_review` only when the work waits for the owner. Unreadable work is 503 `busy`, never `running`. Approval sets `expiresAt` to 72 h and refuses when the work log is over 80 % or the blob folder over 75 % full.
- A32. `GET /sessions` leaves out a session whose grant lacks `sessions:read`; 403 only if nothing is left and one was left out for that reason; no grants is an empty 200. Denial audit lines: per integration and reason, at most 20 an hour. The `Retry-After` of an all-clients limit is a fixed 3600. Cursors are bound to the integration. Tombstone file limit 2 MiB. Revoking your own token ends only the token; pending and approved requests go on until the owner revokes the integration.
- A33. With A3: the proxy-mode address is Relay's own listening address (`host` in `config.json`), no second setting. Proxy mode can be saved only when that is one specific address on a WireGuard interface (not loopback, not a wildcard, not a host name), and only with a public name.
- A34. Only dispatched work, or a recorded cancel, closes a request as `cancelled`; an approved one whose entry was dropped goes back per A14 and table 3.2. A dispatched request of an ended session is closed as `failed` (audit reason `session_ended`). One request with unreadable work never blocks other submissions (it counts as open). Every closing writes `request_closed`. The integration `rev` that an approval binds changes with access (grants, scopes, expiry, revocation), not when a single token is revoked or rotated.
- A35. A pending request expires after 72 h; the owner setting of section 2.4 (1 h to 7 days) is not built in this release.
- A36. A held `dispatching` entry is marked `sent` (the queue's "may have been typed, never again"), not dropped (changes row C2 and A7's last words). "It is running" is refused when no assignment exists. A client cancel on a `held` request saves the mark and leaves it held (answer `stop_not_delivered`, `stopped: "no"`); with a mark set, "Ask me again" is not offered. Dropping unsent work also runs while Integrations is off, and nothing unsent survives switching it on.
- A37. The short all-clients limits (request rate, requests in flight, bodies read at once, downloads at once) answer a fixed `Retry-After` of 60; the daily and open-request limits keep 3600 (changes A32). A body that is not read in time answers `busy`, not 400. 431, 408 and 400 that Node sends itself may arrive without a problem body.
- A38. MCP: an inline file is returned as content only (no `structuredContent`, so no client can drop the file); other results repeat their JSON as a text block. REST v1 answers never gain fields or values: anything new is v2 (the adapter refuses unknown fields). The bundled adapter carries the licence notices of what it bundles.
- A39. The bound agent port is the only lock, also for clean-up while Integrations is off: the process binds it, cleans, and closes it again; if it cannot bind, it cleans nothing and its gate stays not ready.
- A40. With no port saved yet, Turn on uses port 8788 with no proxy and saves it; a taken port is reported and the owner picks another under Port and proxy.
- A41. If the port is taken when Relay starts with the switch on, nothing is loaded and Turn off reports failure and writes nothing; saving another port loads the store under that port, and Turn off then works.
- A42. `/mcp`: a missing scope is a tool error, never HTTP 403 `insufficient_scope` (signing in again cannot add a right the owner did not grant). A refresh token used again within 10 s gets a server error and nothing else; later reuse ends the sign-in. Switching remote access off needs no login token.
- A43. The sign-in file stores the address it was made for (`resource`); another address drops the sign-ins and keeps the clients. The consent page shows session names only after a right login token. Redirect addresses are printable ASCII only.
- A44. Continue after a login token change ends every remote sign-in (a sign-in made with a leaked token must not survive it). Metadata and key paths are not rate counted.

**Measured**
- A19. Session identity is inode plus birth time in nanoseconds of the herdr session directory (and the project folder). The inode alone is reused by ext4 after delete and re-create; both values survive stop, start and a killed server. No device number. Stat again after connecting.
- A20. Packages: `@modelcontextprotocol/server` 2.6.0, `@modelcontextprotocol/client` 2.6.0 (dev), `oidc-provider` 9.16.4 (loaded only when remote access is on; set `responseTypes: ['code']`), `ajv` (dev). Exact pins.

**Also for the guide**
- A21. An agent that gives up shows as completed or waiting; Relay has no failure signal from it. Deleting a session ends access to its released results. On a computer with several accounts, another account can take the loopback port while the API is off. The approval page shows spend only as "estimate, not a limit", or not at all.
- A22. TLS ends at the proxy; the last hop is a tunnel or the proxy's own network, not TLS. Strict alternative: the proxy passes TLS through to a TLS proxy on the Relay computer.

---

# Design as handed in


Architect. Read-only: **nothing was run, installed or fetched.** Code read in the working tree on `agentapi` (brief names HEAD 9a568764; I did not compare the tree with the commit).
Marks: **[V]** read at the cited line, **[I]** inference, **[U]** unknown. Paths without a folder are in `src/server/`. "s1" is the requirements file; R/D/W numbers are its numbers.

---

## 0. Result in one page

1. **One service**, `src/server/agentapi/service.ts`, holds every rule. REST, remote MCP and the owner's screens call it. The stdio MCP adapter is a REST client.
2. **No second queue.** A submission is one private record. Only the owner's approval creates a brief and one ordinary queue entry for the lead. The existing tick delivers it.
3. **External work is never recorded as the owner's.** It gets no `request` line in the work log, which is today's owner proof. It carries `ext: <request id>` on its queue line, has its own GO text, and its proof is the request record.
4. **A durable "dispatching" mark is written before the existing `sent` line.** Together they tell "surely never typed" from "maybe typed" after any crash. The second case is held for the owner and never resent.
5. **Session identity is made by Relay** (herdr has none): a random id bound to the herdr session directory's inode number and birth time, plus the project folder. Delete and re-create gives another directory, so old access ends, also when it was done outside Relay.
6. **Approval, release and revoke** happen in the logged-in browser. Creating or widening access needs the login token again **in the same request**.
7. **Unattended dispatch is not in this release.** No ceiling or tool limit can be enforced for host sessions, so the objective's own rule ("refuse unattended execution") applies.
8. **Order:** REST and stdio MCP first. Then `/mcp` with an embedded, maintained authorization server, off by default behind its own switch and its own review.
9. **Two checks before code depends on them:** the session identity test (6.3) and the package check (12.3). Everything else can start.

### Session types that accept assignments today [V]

| Session | Accepts? | Evidence |
|---|---|---|
| Host session with a usable team record and `state.json` | yes | `workwrites.ts` `load` (`:236-245`) |
| Host session without a team (Solo, plain) | no, `no_team` | same |
| Container session | no, `container` | same |
| Any, when the `herdr-queue` command is missing | no, `no_cli` | `workwrites.ts:364`, `queuefile.ts` `queueCliInstalled` |
| Stopped host session with a team | the server queues it (`load` only checks that the session is listed); delivery waits, because the tick reads running sessions only | `workservice.ts:184-190`, `workerqueue.ts` `tickOnce` |

The wiki says "running session with a team folder" (`docs/wiki/New-assignment.md:9`). For the API, **eligible** means: host, running, usable team, lead pane matched (`workermatch.ts` `matchLead`), CLI installed, not hidden by `hideSessions`.

---

## 1. The shared application service

### 1.1 Modules

| File (new) | Job |
|---|---|
| `src/shared/agentapi.ts` | the public contract: route table, JSON Schemas, states, problem codes, limits. Pure |
| `src/shared/agentui.ts` | strict parsers for the owner's ws messages and the one fresh-login route |
| `agentapi/store.ts` | the only reader and writer of the new files |
| `agentapi/identity.ts` | session ids and the continuity check |
| `agentapi/policy.ts` | pure `decide(caller, action, object, now)`; default is deny |
| `agentapi/tokens.ts` | issue, parse and verify tokens |
| `agentapi/service.ts` | the five client operations, the owner operations, the dispatch gate, recovery |
| `agentapi/rest.ts` | HTTP mapping only |
| `agentapi/mcp.ts`, `agentapi/oauth.ts` | remote MCP, loaded only when its switch is on |
| `deploy/agent-mcp/relay-mcp.ts` | stdio adapter |

### 1.2 Caller identity

```ts
type Caller =
  | { kind: "owner"; login: string }                      // fingerprint of a valid cookie session
  | { kind: "client"; integration: string; credential: string; via: "rest" | "mcp" };
```

Every service method takes a `Caller` first. It is built only by the authenticating layer, never from request content. Scopes and grants are **not** in the caller: `decide()` reads them from the store on every call (R21, R22).

### 1.3 Permission matrix

s1 section 2 is adopted unchanged. Client scopes: `sessions:read`, `requests:create`, `requests:read`, `requests:cancel`, `results:read`. Approve, reject, release, reviews and every grant change have no client form at all: those functions accept only `kind: "owner"` in their type and are not in the route or tool table.

### 1.4 Existing functions used as they are

`readTeam`, `readRecord`, `checkBrief`, `appendQueue`, `queueCliInstalled` (`queuefile.ts`); `matchLead`; `writeBrief` (`workbrief.ts`); `putBytes`, `readBlob` (`blobstore.ts`); `WorkStore.append/briefSha` (`workstore.ts`); `workState`, `chainsOf`, `revisionsOf` (shared); `works.artifactLookup` (`workservice.ts`); `budgetService.pausedSessions`; `createAudit`; `readPrivateFile`, `writePrivateFile`; `verifyToken` (owner login only).

### 1.5 Existing functions that change

| Function | Change | Why the browser path stays the same |
|---|---|---|
| `QueueEvent` `add`/`assign`, `encodeQueueEvent`, `parseQueueLine`, `foldQueue` (`src/shared/queue.ts`) | optional `ext` (`req_` plus 22 characters) | absent on every existing line. Older readers drop unknown keys [V: the `add` and `assign` cases return known keys only] |
| new `goOutsideText` beside `goLeadText` (`src/shared/queue.ts:716`) | "GO <task>: a connected assistant asked for this and the owner approved it. Read <brief> and coordinate it." | used only for an outside entry |
| `addEntry` (`queuefile.ts`) | caller kind `{ outside: "<request id>" }`: same checks as the owner path, worker must be `lead`, writes `owner:true` and `ext` | the other caller kinds are untouched |
| `briefText` (`workbrief.ts`) | optional `origin {label, requestId}`: one fixed section before "Objective" | output is byte-identical without `origin` |
| `assignCreate` (`workwrites.ts:355-545`) | the steps blob, brief file, `brief` event, `addEntry` move into one inner function; new `createOutside` calls it | mechanical extraction, pinned by `workwrites.test.ts` |
| `assignEdit` | refuse title and priority too when the entry has `ext` | owner entries have no `ext` |
| `assignCancel` | optional limiter in the context instead of the owner's | default is today's limiter |
| `ownerBriefCheck` (`workwrites.ts:107`) | an entry with `ext` and no owner proof asks the agent gate | owner entries take the same branch as today |
| `tickOnce` (`workerqueue.ts`) | see 1.6 | one repeated check for owner entries, otherwise unchanged |
| `autoReviews` (`workservice.ts:1089`) | accept an outside entry whose approval names a reviewer | condition only widened for `ext` |
| `WorkService` | new narrow `outsideStatus(session, assignmentId)` | new method |
| `route()` (`http.ts`) | one branch after `preflight`, before the Origin rule, **only while enabled** | with the feature off the code path is the old one |
| `writePrivateFile` (`privatefile.ts`) | optional fsync of the directory after rename | off by default |

Why keep `owner:true` on the line although the work is not the owner's: the tick runs the brief check only for `owner === true` entries (`workerqueue.ts:467`) [V]. Relay 0.6.5 reading such a line finds no owner proof (`workwrites.ts:108`) and **does not deliver it**. That makes a rollback fail closed. "Is it the owner's?" is always asked through `isOwnerEntry`, which has four uses in the code [V: `workwrites.ts:108`, `:620`, `:737`, `workservice.ts:1089`], and there it answers no.

Two effects come free: `assignEdit` already refuses new text and `assignMove` already refuses completely when the entry is not owner-proven [V]. So approved outside text cannot be changed or moved. This removes W8.

### 1.6 The delivery tick

Today the brief check runs before an awaited screen read and is not repeated (W3) [V: check at about `:467`, `await d.hub.screen` later, `sent` append after the lead re-read]. New order at the last synchronous block:

1. existing re-reads (pause, queue head, hold, lead status);
2. **repeat `briefCheck`** for every `owner === true` entry (also closes the gap for the owner's own work);
3. for an outside entry call `gate.commit(session, entry)`: full policy check, then the durable `dispatching` mark;
4. append `sent`, then prompt, as today;
5. `gate.outcome(session, entry, "typed" | "unsent" | "unconfirmed")`.

There is no `await` between 1 and 4. If the `sent` append fails, the gate is told `unsent`.

`steerLead` needs no hook: it is called only from `assignCreate` with the entry it just made [V `workwrites.ts:532-534`]; `createOutside` never calls it, and `now` is never set.

---

## 2. Storage

### 2.1 Files

All: own user, 0600 in 0700 folders, `O_NOFOLLOW`, bounded, strict parsers, atomic replace with file **and directory** fsync.

| File | Content | Bound |
|---|---|---|
| `<config>/integrations.json` | switch, remote switch, login fingerprint, sessions (section 6), integrations with verifiers and grants | 256 KiB; 10 integrations, 5 grants each |
| `<data>/agent-api/requests/<request id>.json` | one request: text, idempotency, approval, dispatch marks, releases | 512 KiB each; 1,000 records |
| `<data>/agent-api/tombs/<integration>.jsonl` | session id, key hash, payload digest, request id, final state | 1 MiB each |
| `<data>/agent-api/audit.jsonl` and `.1` | events for the Settings page | 1 MiB each, 90 days |
| `<data>/agent-api/last-use.json` | last use per credential, written at most every 10 min | 16 KiB; losing it is harmless |
| `<config>/agent-oauth.json` | later: clients, refresh-token families (hashes) | 256 KiB |

`<config>` is the folder of `config.json`; `<data>` is `~/.local/share/herdr-webui`.
**No new `config.json` key:** unknown keys are errors there (`config.ts` `validateConfig`) [V], so one would break a rollback.

**One file per request, not a log.** Admission and idempotency are then **one atomic write**, retention is one unlink, and there is no compaction. Alternative: an append log like the work log, which would need compaction; the work log has none and fills up (`workstore.ts:7`) [V].

`writePrivateFile` syncs the file but not the directory [V `privatefile.ts:52-80`]. After a power cut the old file can come back. For a revocation that would restore a credential, hence the option in 1.5.

### 2.2 Shapes

```jsonc
// integrations.json
{ "v":1, "on":true, "remote":false, "loginFp":"<64 hex>",
  "sessions":[{ "sid":"ses_...", "name":"shop", "dir":"/...", "ino":"123", "birthNs":"...", "endedAt":null }],
  "integrations":[{ "id":"int_...", "label":"My assistant", "createdAt":0, "expiresAt":0, "revokedAt":null, "rev":3,
    "credentials":[{ "lookup":"<16 hex>", "sha256":"<64 hex>", "createdAt":0, "expiresAt":0, "revokedAt":null }],
    "grants":[{ "sid":"ses_...", "scopes":["sessions:read"], "at":0 }],
    "limits":{ "open":3, "perDay":20 } }] }
```
```jsonc
// requests/<id>.json
{ "v":1, "id":"req_...", "rev":4, "integration":"int_...", "sid":"ses_...", "createdAt":0, "expiresAt":0,
  "key":"<sha256 of Idempotency-Key>", "payload":"<sha256>",
  "content":{ "title":"", "brief":"", "expectedOutcome":"", "priority":"normal", "review":false },
  "phase":"pending|approved|dispatching|dispatched|held|closed", "outcome":null, "closedAt":null,
  "approval":{ "digest":"<sha256>", "at":0, "login":"<fp>", "assignment":"<8 hex>", "closeApproval":true, "reviewer":null },
  "dispatchAt":null, "delivery":"typed|unconfirmed|null", "cancel":null, "releases":[] }
```

### 2.3 Memory and disk

- Both stores are read at start. While running, **memory decides** and files are only written (R62). Request text is read from disk on demand.
- Owner writes first compare the file with the last bytes Relay wrote. A difference is reported in Settings and the audit, then overwritten. Nothing foreign is loaded live.
- Revoke: memory first, then disk. If the disk write fails the credential stays refused, the owner sees the error and a retry runs, like `SessionStore.destroy` (`auth.ts`) [V].
- Any unreadable, oversized or unknown content: the API is **off**, with a message. Never "empty and on".

### 2.4 Retention

| Data | Kept |
|---|---|
| Pending request | until decided, at most 72 h (owner can set 1 h to 7 days) |
| Closed request with text and releases | 30 days after closing, then a tombstone |
| Tombstone (idempotency) | 90 days, or until the integration is deleted |
| Audit view | 2 MiB or 90 days |
| Brief file, blob, queue and work-log lines after approval | as every assignment today |

A retry with a tombstoned key answers **410 `idempotency-key-expired`**, not new work. After 90 days a key is unknown; the guide says to use a new UUID per task. Even then a repeat only creates a request that needs approval.
Order: append the tombstone with fsync, then unlink the record. If both exist, the record wins.

### 2.5 Backup, restore, exports

- Backup is an allow list (`backup/paths.ts` `isAllowedEntry`) [V], so the new files stay out. `collect.ts` must list them under `omitted`. Add `integrations.json` and `agent-oauth.json` to `STATE_FILE_BASES`.
- `data/queue` and `data/work` **are** backed up. They contain the title, `ext` and brief hash of approved outside work, never a verifier or the request text (brief blobs are not backed up [V `collect.ts:123`]).
- After a restore there are no integrations and no request records. An unsent outside entry then has no record: the gate refuses it and the next tick **drops it** (audit `outside_orphan`). Nothing is dispatched and the owner's queue is not blocked.
- Diagnostics show counts and fixed words only.

---

## 3. Crash consistency and recovery

Queue appends are **not** fsynced [V `ideasfile.ts` `appendIdeaLine`: one write, no fsync]; work-log appends are. A process crash loses nothing already written, but a **power cut can lose a `sent` line that was followed by typing**. Today that would type the same GO again. The fsynced `dispatching` mark closes this for outside work.

### 3.1 Boundaries

| # | Write | Stop right after it |
|---|---|---|
| 1 | request record (admission and key together) | the client retries with the same key and gets the same id |
| 2 | record `approved` with the planned assignment id | nothing queued; row B |
| 3 | brief blob, brief file, `brief` event | nothing queued; row B |
| 4 | queue `add` | row A |
| 5 | record `dispatching` | row C |
| 6 | queue `sent` | row D |
| 7 | the prompt | row D |
| 8 | record `dispatched`, or queue `unsent` and record `approved` | rows A and D |
| 9 | release in the record | present or absent, one file |
| 10 | tombstone, unlink | record wins |

### 3.2 Recovery at start, and per tick for one session

It looks only for the **planned id** in the live queue and its archive (`works.assigns`).

| Row | Record says | Queue says | Action |
|---|---|---|---|
| A | approved | entry open | go on; the gate checks everything again |
| B | approved | no entry, history complete | surely not typed (no mark): clear the approval, back to `pending`, tell the owner "Relay stopped before this was queued" |
| B2 | approved | history incomplete or unreadable | `held` |
| C | dispatching | entry open, `unsent` flag set | surely not typed: `approved` |
| C2 | dispatching | entry open, no flag | `held`, and the entry is dropped |
| D | dispatching | entry sent | `dispatched`, delivery `unconfirmed`; never resent |
| E | dispatching or dispatched | no entry | `held` |
| F | closed or pending | open entry with this id | drop the entry |
| G | no record | open outside entry | drop the entry, audit |

`held` is public state `needs_inspection`. The owner has two buttons: **Ask me again** (back to pending; a new approval makes a new id) and **Close**. Relay never resends by itself.

If `createOutside` reports an error while running, the queue is re-read for the id: present means queued, absent means back to `pending` with the reason ("The queue is full").

**Why B asks the owner again** (s1 R41 allows continuing once): one path less, rare, and it cannot surprise anyone.

### 3.3 Concurrency

Relay is one process and the store uses synchronous writes. After the body is read, "look up the key, check limits, write the record" has no `await`, so parallel retries cannot interleave. Every owner action carries the record's `rev`; the loser gets "already decided" (R36).

---

## 4. States

### 4.1 Public states

| State | Meaning | Comes from | Terminal |
|---|---|---|---|
| `pending_approval` | accepted, nothing has reached an agent | phase pending | |
| `queued` | approved, waits for the lead to be free | approved or dispatching; work state `queued` | |
| `running` | handed to the lead | `delivered`, `working`, `no_result`, `open` | |
| `cancel_requested` | stop asked, not confirmed | work state `stopping`, or a recorded cancel | |
| `in_review` | result handed in, review or approval open | `in_review`, `ready_for_review`, `changes_requested` | |
| `needs_inspection` | Relay cannot tell what happened | held | |
| `completed` | closed as done | `done` | yes |
| `cancelled` | withdrawn, or closed after a cancel | `cancelled`, or withdrawn | yes |
| `rejected` | the owner said no | owner | yes |
| `expired` | not approved or not started in time, or the session ended before the start | timer, identity | yes |
| `failed` | closed by the owner after `needs_inspection` | owner | yes |

- Allowed steps back: `queued` to `pending_approval` (row B, or the switch turned off), and `in_review` to `running` (rework).
- `completed` stays `completed` if the owner asks for another version later. New **results** can still appear.
- An approval is valid for 72 h. If the lead was never free, the entry is dropped and the request expires.
- Work states and their order come from `workState()` [V `src/shared/workstate.ts`]; there is no second state machine for running work.

### 4.2 What the client also sees

`requiredAction`: `owner_approval`, `owner_decision` (open question), `owner_review`, `owner_attention` (`no_result` or held), `owner_release` (completed, nothing released), or `null`.
`progress`: `{ partsDone, partsTotal }`, counted by Relay from recorded parts, or `null`.
**No agent-written text** (R47, D-4 agreed): no summary, label, question, file name of an unreleased file, or error.

### 4.3 Cancel: what actually stopped

`POST .../cancel` answers with `cancellation: { effect, stopped }`:

| Situation | Effect | `stopped` | HTTP |
|---|---|---|---|
| pending | `withdrawn` | `true` | 200 |
| queued, not sent | `dequeued` (existing `drop` line) | `true` | 200 |
| handed over | `stop_requested`: existing Stop, once | `false` | 202 |
| Stop could not be typed (pane busy, draft) | `stop_not_delivered`; the owner gets a Stop button | `false` | 202 |
| later closed by the agent or owner | state `cancelled` | `true` | on GET |
| already cancelled | the same answer again | as recorded | 200 |
| other terminal state | problem `already-finished` | | 409 |

Relay **does** type the existing Stop text for the client, once per request, through `assignCancel` mode `stop` with its own limiter (2 per minute for all clients). Reason: the owner granted `requests:cancel`, the text is fixed, and it only ends that client's own work. Alternative: only tell the owner; then paid work goes on while the owner sleeps. Mode `final` is never used, because it closes the record without stopping anything (D-6 agreed).

"Stopped" means the assignment is closed. Relay cannot prove that a process the agent started has ended; the guide says so.

### 4.4 Polling and retry

- Body field `pollAfterSeconds`: 30 while open, 300 for `completed` with `owner_release`, `null` when nothing more will come. The same number is in `Retry-After` on 202.
- Timeout, connection loss, 5xx or 429: repeat the POST with the **same** key. 409 `idempotency-conflict`: the first request stands; never send the task under another key, repeat the original content.

---

## 5. REST v1

### 5.1 Common rules

- `Authorization: Bearer` only. A cookie is never read; a request with only a cookie is 401.
- Any `Origin` header: 403. No CORS header anywhere. `OPTIONS` and `HEAD`: 405.
- POST bodies: `application/json` with a declared length.
- Unknown fields are refused at every level. IDs are `ses_`, `req_`, `art_`, `int_` plus 22 base64url characters (128 random bits).
- Missing, foreign, ungranted, ended and deleted objects give the same 404. A missing **scope** gives 403 only for a session the client may already see, else 404.
- `Cache-Control: no-store`, and a correlation id made by Relay in `Relay-Correlation-Id`. A client's own id is not copied.

### 5.2 Routes

**GET /api/v1/sessions**`?limit=&cursor=` (limit 1 to 50, default 20)
```json
{ "items":[{ "id":"ses_...", "name":"shop", "readiness":"ready", "actions":["submit"] }], "nextCursor":null }
```
`readiness` is `ready` or `not_ready`. A container or teamless session cannot be granted at all, so it never appears.

**POST /api/v1/sessions/{id}/assignments**, header `Idempotency-Key` (1 to 128 visible ASCII characters)
```json
{ "title":"Check the guest checkout", "brief":"...", "expectedOutcome":"...", "priority":"normal", "review":true }
```
- `title`: 1 to 80 characters of the existing queue title set (`isTitle`). Refused, not cleaned, so the owner sees what was sent.
- `brief` plus `expectedOutcome`: at most 32,000 characters. The owner has to read it on a phone; the form's limit is 64,000.
- `priority`: `normal` (default) or `low`. `review`: a wish; the owner picks the reviewer.
- CRLF becomes LF. Control, zero-width, bidi, tag and filler characters are refused. The scan exists in `checkRoleText` (`src/shared/members.ts`) [V] and is moved into a shared helper.

Answer 202 with `Location`:
```json
{ "id":"req_...", "state":"pending_approval", "statusUrl":"/api/v1/requests/req_...", "pollAfterSeconds":30 }
```

**GET /api/v1/requests/{id}**
```json
{ "id":"req_...", "sessionId":"ses_...", "state":"running", "terminal":false,
  "createdAt":"2026-12-31T10:00:00Z", "updatedAt":"2026-12-31T10:20:00Z", "expiresAt":null,
  "assignment":{ "id":"w1a2b3c4d" }, "delivery":"typed", "progress":{ "partsDone":1, "partsTotal":3 },
  "requiredAction":null, "cancellation":null, "results":[], "pollAfterSeconds":30 }
```
A result is `{ "artifactId", "name", "size", "mediaType", "version", "releasedAt" }`, at most 40, no paging. `assignment.id` is information only and never accepted as input.

**GET /api/v1/requests/{id}/deliverables/{artifactId}**: the bytes, always `Content-Disposition: attachment`, type from the bytes, `nosniff`, CSP `default-src 'none'; sandbox`. `typeOf` and `disposition` from `artifacthttp.ts` are exported and reused. Bytes come from `readBlob`, which recomputes the hash, and must equal the released hash. A missing or damaged blob is 410 `result-unavailable`.

**POST /api/v1/requests/{id}/cancel**: empty body or `{}`; see 4.3.

### 5.3 Idempotency

- Scope: integration, operation, session id, SHA-256 of the key. The key itself is not stored.
- Digest: SHA-256 of canonical JSON of the **normalised** payload with defaults filled in, prefixed `v1`.
- Same digest: 202 with the original id and its **current** state, header `Idempotency-Replayed: true`, after authorization ran again. Other digest: 409 `idempotency-conflict`, nothing written.

### 5.4 Errors (RFC 9457)

`application/problem+json` with `type`, `title`, `status`, `detail` (fixed text), `instance` (`urn:uuid:<correlation id>`) and the extension `code`. Validation errors add `errors: [{ "pointer":"/brief", "code":"hidden_character" }]`, at most 10, never the value. The status in the body equals the response status (`rfc9457.txt` 3.1). `type` is the absolute URL of the matching heading in the public `docs/wiki/Agent-API.md`: absolute URIs are recommended and a locator should lead to documentation (`rfc9457.txt:257-277`).

| Status | Codes |
|---|---|
| 400 | `bad-request`, `idempotency-key-required` |
| 401 | `invalid-credential` (missing, unknown, expired and revoked look the same), with `WWW-Authenticate: Bearer` |
| 403 | `origin-not-allowed`, `secure-transport-required`, `insufficient-scope` |
| 404 / 405 | `not-found` / `method-not-allowed` |
| 409 | `idempotency-conflict`, `session-not-ready`, `already-finished` |
| 410 | `idempotency-key-expired`, `result-unavailable` |
| 411, 413, 415 | `length-required`, `too-large`, `unsupported-media-type` |
| 421 | `misdirected` (existing Host check, problem format) |
| 422 | `invalid-content` |
| 429 | `rate-limited`, `backlog-full`, always with `Retry-After` |
| 500, 503 | `internal`, `busy` |

### 5.5 Limits

| Limit | Per client | All clients |
|---|---|---|
| Requests | 5/s, 60/min | 20/s, 240/min |
| In flight | 4 | 16 |
| Body | 200 KiB, 10 s | 8 at once |
| New requests per day | 20 (owner may set 1 to 50) | 100 |
| Open requests (pending, queued, running) | 3 (owner may set 1 to 10) | 20 |
| Approved and unsent per session | | 5 of the lead's 20 places |
| Downloads at once | 2 | 4 |

- Failed logins: 401 costs one SHA-256, audit lines are limited per reason and second, and there is no lock-out by address (behind a proxy all share one: `http.ts` `ipOf`) [V].
- Outside work is refused when the work log reports near full (80 %, `workstore.ts`) or the session's blob folder is over 75 %. The owner always keeps the rest.
- The owner's write and prompt budgets are never used.

### 5.6 The OpenAPI 3.1 file

**One source: the schemas and route table in `src/shared/agentapi.ts`**, written as plain JSON Schema objects.

- The server validates requests with a small interpreter for the subset used (`type`, `required`, `additionalProperties:false`, `enum`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `maxItems`). It throws at start on any other keyword.
- The router uses the same table. MCP tools use the same schemas.
- `scripts/openapi.ts` writes `docs/openapi/agent-api-v1.json`.

Tests keep them equal:
1. regenerate and compare byte for byte;
2. validate the document against the official OpenAPI 3.1 schema (the lead downloads it once as a fixture) with `ajv`;
3. **cross-check the interpreter against `ajv`** with a table and generated cases;
4. drive the real server and validate every answer against the document; every documented status and code must have been produced, and no other.

Alternative: hand-written parser plus hand-written YAML. Rejected, because nothing then proves equality.

---

## 6. Session identity (answer to D-3)

### 6.1 What exists [V]

| Value | Usable? |
|---|---|
| Session name | no: reused |
| `session_dir` from `herdr session list --json` (`herdr/cli.ts`) | the path is built from the name, but the **directory object** is new after delete and re-create |
| Hub `instance` (`hub.ts:7-9`) | no: changes on every herdr restart and reconnect |
| Pane ids | no: start again at `w1:p1` after re-creation |
| `terminal_id`, `lead_terminal` | no: new after **every** herdr restart |
| `TeamRecord` | no unique id, and its parser refuses unknown keys, so adding one would break a rollback (`members.ts`) |

**Missing:** herdr gives no session id. Relay has to make one.

### 6.2 Decision

When the owner first grants a session, Relay creates `ses_<128 random bits>` and stores name, project folder, and the **inode number and birth time in nanoseconds** of the herdr session directory (`lstat` with `bigint`). On **every** client request, approval and dispatch it compares them.

- The inode number alone can be reused by the filesystem; the birth time makes the pair distinct.
- The device number is deliberately left out: it can change after a reboot [I].
- Birth time `0` (filesystem has none): the grant is refused with a clear text. If a filesystem returns the change time instead, the next comparison fails and access ends. Both are safe.

| Finding | Effect |
|---|---|
| both match, folder matches | same session |
| name not listed, directory unreadable, team record missing | `not_ready`; reads are 404; nothing ends |
| **directory differs, or another project folder** | the session id is **ended for good**: grants on it end, open requests expire, released results are closed |
| deleted or created through Relay | the same at once, by a hook next to `sessionCreating` and `sessionDeleted` (`lifecycle.ts:871`, `:1230`) |

For a changed session the owner grants again and a **new** id is made. The old one never comes back.

**Two differences from s1.** (a) R26 proposes "suspend until the owner confirms". I end it instead: a confirm button would be the one way to hand old access to a new session. (b) D-3 suggests the lead terminal as continuity check. It changes on every herdr restart, so every reboot would suspend all grants.

The default session cannot be deleted by Relay (`lifecycle.ts` `deleteSession`) and may be granted; its folder check still applies.

### 6.3 What must be verified first

| Claim | State |
|---|---|
| `herdr session delete` removes the directory | [V as documented] `docs/e2e.md:153` ("session dir and list entry gone") |
| The directory keeps inode and birth time over stop, start and a herdr restart | [I] herdr restores from files in it (`docs/spike-container-sessions.md:85`); not measured |
| A re-created session differs | [I] |

Test (debugger, throwaway `webui-test-*` session, `HERDR_*` unset): record `stat -c '%i %W %w'`; stop and start; kill the server and start; delete and re-create with the same name and folder. Expected: equal, equal, different.
**If the first two are not equal:** Relay writes a marker file with the session id into the herdr session directory. It goes away with the directory. It is second choice because it puts a file into herdr's folder.

---

## 7. Where the API is reachable

Relay serves plain HTTP. Rules, checked per request before the token is looked at:

1. Existing `checkRequest` (Host list, URL length, secret-looking query names) unchanged. Foreign Host: 421.
2. The TCP peer must be loopback. Any other peer: 403 `secure-transport-required`, also when `allowExternalBind` is on.
3. Then either
   - **local:** `Host` is a loopback name with Relay's port **and** no `Forwarded`, `Via` or `X-Forwarded-*` header is present; or
   - **proxied:** `Host` belongs to an `https://` entry of `allowedOrigins`, and `X-Forwarded-Proto`, **if present**, is exactly `https`.
4. While off, the machine branch does not exist in `route()`, so an API path behaves exactly like an unknown path (GET 404, POST 403 from the Origin rule). The setup gate is a different handler and already answers 404 for unknown `/api/*` [V `setupgate.ts` `handle`].

s1 R8 says forwarded headers are never used. I use them **only to refuse**, never to allow or identify. They catch a proxy that forwards plain HTTP or rewrites `Host`.

**Limits to state in the guide:** a proxy on this computer that serves plain HTTP and sends no such header cannot be detected. A proxy on **another** computer is refused, because the last hop would carry the token in clear text.

**This matters for existing setups:** `deploy/Caddyfile.example` describes exactly such a proxy on another machine [V]. The browser app keeps working there; the API does not. Ways in: an agent on the Relay computer (loopback), an SSH port forward to loopback, or a TLS proxy or tunnel endpoint on the Relay computer.

Alternative considered: Relay's own TLS listener for machine paths only. It would serve a remote proxy and never expose the login page, but adds certificate handling and renewal. Not in this release; build it if the owner wants assistants to come in through a proxy on another computer.

A proxy rule that forwards **only** `/api/v1/*`, `/mcp`, `/.well-known/oauth-*` and `/oauth/*` is part of the guide (R9).

---

## 8. Credentials and owner authentication

### 8.1 Tokens

- Form: `hrat_<16 hex lookup>_<43 characters>`: 256 random bits from `node:crypto`, with a prefix for secret scanners.
- Stored: lookup and SHA-256 of the whole token. Compared with `timingSafeEqual`; an unknown lookup is compared with a dummy. **No scrypt**, which would block the server (W12) and is not needed for a 256-bit random value.
- Expiry: 90 days by default, 1 to 365 days. Expired and revoked give the same 401.
- **Rotation** makes a new secret in the same integration. The old one ends at once, or after 1 or 24 hours if the owner picks that.
- **Revocation** ends the integration, all credentials and all its unfinished requests; queued entries are dropped. Its id is never used again. A download re-checks after reading the blob and before sending.
- **Already running work continues.** The page says "Work already running goes on. Stop it here." with the existing Stop.

### 8.2 Fresh owner login

`POST /api/agents/change` (cookie, Origin, 8 KiB, `no-store`) carries the change **and the login token in one body**. There is no separate proof, so nothing can be stolen, reused or outlive its purpose. This is stricter than the 5-minute proof in R17 and has less state. The check uses the hash already in memory (`verifyToken`) with its own limiter of 5 tries per 10 minutes, which cannot lock the normal login.

| Needs the login token | Needs only the logged-in browser |
|---|---|
| turn on, create, widen or add a grant, extend, rotate, raise limits, remote switch, register an OAuth client, continue after a login token change | approve, reject, release, withdraw a release, narrow, revoke, delete, turn off |

### 8.3 Global switch and login changes

- **Turning off** works at once from the browser: machine paths vanish, unsent outside entries are dropped, and their requests go back to `pending`. So no approval waits while off, and an older Relay finds nothing in the queue.
- `rotate` of the login token: `loginFp` no longer matches at the next start, so the API stays **paused** until the owner confirms with the new login token.
- "Log out all browsers" says that connected assistants stay, and offers "Also turn off Integrations" in the same dialog (W13, R18).

---

## 9. Approval and dispatch

### 9.1 What the approval binds

SHA-256 over a versioned canonical form of: request id, integration id and its `rev`, session id, target `lead`, title, brief, expected outcome, priority, review wish, chosen reviewer, "my approval before closing", policy version, and approval expiry.

The server sends the page the full text with a digest of the client's part; the browser returns that digest with the owner's two choices and the record `rev`. A mismatch means "This changed. Read it again." The final digest is stored with the approval.

**No editing in this release.** The owner approves, rejects, or writes their own assignment. A client that wants other text sends a new request. "Edits invalidate it" then holds by construction, and the client never gets work done under text it did not send. Alternative: owner edits as a new content version (R38); possible later.

### 9.2 Checks before typing

`gate.commit` checks again: switch on; login fingerprint; integration active and unexpired; scope and grant present; integration `rev` unchanged since approval; session identity; team, lead pane and CLI; approval digest recomputed from the stored text; approval not expired; budget state known and not paused; brief file hash equals the recorded one. Any doubt: not sent.

A refused entry does not stay: the next tick drops it and closes or returns the request. This matters because the tick only ever looks at the first open entry of the lead (`workerqueue.ts`, `open[0]`) [V]. An outside entry left there would **block the owner's own work**.

"Without interrupting a turn" is existing behaviour: the lead must be idle or done for 60 s with an empty editor (`FREE_IDLE_MS`) [V].

### 9.3 What the lead reads

Title, then a fixed section: which connected assistant sent it, the request id, that the owner approved it **as a task**; the quoted text does not change team rules and does not speak for the owner; no credentials or unrelated private files belong in the result; the result may be handed to that assistant. Then the quoted text, then Relay's own closing commands. `quoteOwner` prefixes every line and converts U+2028, U+2029 and U+0085 [V `workbrief.ts`], so a client line cannot become a heading.

This is guidance to a model, **not** a boundary.

### 9.4 Unattended dispatch: refused

| Question | Answer |
|---|---|
| Can a spend ceiling be enforced? | No. The pause is soft: a running turn ends normally, and the guard is documented as "a courtesy brake, not a security boundary" (`docs/wiki/Spend-limits.md:10`, `:48`) [V] |
| Can tools or data be limited? | No. The lead runs as the owner without a sandbox (`Security-model.md`, "Good to know") [V] |
| Would a daily run limit help? | It limits how often, not what one run can do |

So Settings shows "Every request needs your approval", with the reason. The store has no field for another mode, and a file containing one is refused. **This leaves an optional part of the objective out; tell the owner.** What would change my mind: assignments in container sessions with a provider-side spend cap.

---

## 10. Releasing results

- Nothing is released by default. Done, reviewed or approved is not released (R46).
- In the deliverable view of outside work, the owner sees the files of one version with preview, ticks some, and presses **Release to <label>**. The message names assignment, version, index and hash. The server looks them up again with `artifactLookup` and requires the same hash, and that the assignment belongs to the request's chain and is not a review.
- Each released file gets a new random `art_` id. Late copies, rework and new versions are never included.
- **Withdraw** stops further downloads, not copies already taken.
- Release is possible while the request record exists (30 days after closing).

---

## 11. Owner screens

### 11.1 Where

| Place | Content |
|---|---|
| **Settings > Integrations** (new tab in `web/src/settingstabs.ts`) | switch; the limits text of s1 1.5; connected assistants with sessions, rights, limits, expiry, last use; waiting requests; last 100 audit rows; Add, Rotate, Revoke |
| **`#/agents/<request id>`** | the full request as plain text, who and which session, limits, "It runs with your user's rights on this computer"; **Approve**, **Reject**; later state, Stop, release |
| **Home** | compact "From your assistants": waiting requests first, then running, at most 5 rows. The "nothing needs you" text must count waiting requests |
| **Team room, queue, mission rows** | a chip "From <label>" linking to the request |

Mobile: targets of at least 44 px, Approve and Reject not adjacent, no style attributes, text nodes only, no links made from client text. The token is shown once in page memory, with Copy, and cleared on leaving.

### 11.2 Messages

Reads and quick actions use the existing ws connection, which already requires cookie, Origin and a live login. They get their own type family like `setup.*` and `providers.*` (`ws-handler.ts:556-567`) [V], their own limiter, and strict parsers on both sides.

- Client: `agents.sub`, `agents.request`, `agents.approve {id, rev, digest, closeApproval, reviewer?}`, `agents.reject`, `agents.resolve {id, rev, how: "again" | "close"}`, `agents.release`, `agents.unrelease`, `agents.narrow`, `agents.revoke`, `agents.off`.
- Server: `agents.state` (no brief text), `agents.request` (full text, only on ask), `agents.result`.

`work.*` rows gain optional `ext { request, label }`. Browser parsers are strict, so a tab from before the update can refuse a row that has it; reload after the update.

### 11.3 Notifications

New fixed payload `{ v:1, kind:"agent" }`, text "An assistant is waiting for your approval." No label, session or title, and no action button. A tap opens Integrations, behind the login. Quiet hours and snooze apply; at most one per 5 minutes. No new setting: it exists only while Integrations is on.

---

## 12. MCP

### 12.1 Tools

`relay_list_sessions`, `relay_submit_assignment`, `relay_get_request`, `relay_get_deliverable`, `relay_cancel_request`. Input schemas come from `agentapi.ts`. **`idempotency_key` is a required argument.** Results are structured content plus a short fixed text.

A deliverable is returned inline when it is text up to 256 KiB, or an image up to 1 MiB, with a fixed note that the content is untrusted. Larger ones: "Download it through the REST API." The adapter writes no files.

Closing a response stream counts as cancelling that MCP call (`mcp-basic-transports-streamable-http.md:241-244`). A submission is one synchronous write, so it exists or it does not, and it is never undone by a disconnect.

### 12.2 stdio adapter

`node deploy/agent-mcp/relay-mcp.ts`, configured by `RELAY_URL` and either `RELAY_TOKEN_FILE` (0600, own file, no link) or `RELAY_TOKEN`. Never by argument.

- It talks only to that origin, `https://` or loopback `http://`, with redirects refused. It sends the token nowhere else and replaces it in any error text.
- The model sees tools and results, never the credential. **An agent with a shell on that computer can read the file or environment**; the guide says so.
- It runs from the release folder on the Relay computer. On another computer it needs a checkout with installed packages.

### 12.3 SDK: v2 split packages, on conditions

**Recommendation:** `@modelcontextprotocol/server` 2.6.0 (with `core`) at runtime and `@modelcontextprotocol/client` for tests.
**Why an SDK at all:** the 2026-07-28 HTTP transport has many MUST rules (header and body agreement, encoded parameter headers, version errors, `server/discover`). Own code there is avoidable risk.
**Why v2:** the current revision is stateless without a handshake. I expect the new major line to implement it, but **I could not verify that**: no package is installed and I had no network.

Check by the lead in a scratch folder before the MCP packages start; the first three must pass:

1. It answers `server/discover` and speaks 2026-07-28 on stdio and HTTP.
2. It works on plain `node:http` requests without a web framework in our process.
3. It lets us authenticate before parsing, and creates no session state.
4. It can also serve 2025-11-25 clients without sessions. Wanted, not required.
5. Number of packages, install scripts, licence, Node 22.18, `npm audit`.

**Fallback:** `@modelcontextprotocol/sdk` 1.32.3 if it passes the same list. If neither passes, ship REST only and bring it to the owner. Do not write a transport by hand.

### 12.4 Remote: `/mcp`

- POST only; GET and DELETE 405. A present `Origin` must be on a list (empty by default). Same transport rule as section 7, but only the proxied form.
- `Mcp-Session-Id`, `clientInfo` and annotations are never identity.
- It calls the service directly. No token is forwarded (R72).
- 401 carries `WWW-Authenticate` with `resource_metadata`. Protected resource metadata is at `/.well-known/oauth-protected-resource/mcp` (RFC 9728 section 3 path rule). All URLs come from the public address the owner picked among the `https://` `allowedOrigins`, never from `Host`.
- REST tokens are refused here and OAuth tokens are refused at REST.

### 12.5 Authorization server

| Option | For | Against |
|---|---|---|
| A. External server, Relay only checks tokens | mature, often a second factor | one more service for one person; its scopes know nothing of Relay sessions; revocation as slow as its tokens |
| **B. Embedded `oidc-provider` 9.16.4** | no extra service, own login and session list on the consent page, immediate revocation from one store | a larger package tree inside a process that can type into terminals |
| C. Own code | no package | the objective asks for a maintained one, and this is where serious mistakes happen |

**Recommendation: B, behind a small verifier interface** (`token -> integration, scopes, audience, expiry`), so A can be added later. This agrees with s1 section 5. Deciding factor: one person, one box, nothing extra to run.

Limits on B:
- Imported only when the remote switch is on, so default installs never load it.
- Authorization code with S256 only. No other grant type.
- Clients **registered by the owner** in Settings: label and exact redirect URI. No dynamic registration and no Client ID Metadata Documents. The spec says authorization servers SHOULD support the latter (`mcp-basic-authorization-client-registration.md:30`); left out because Relay would fetch a URL chosen by a stranger. Pi supports a pre-registered `clientId` with `callbackPort` (pi `docs/mcp.md:146-159`) [V].
- Opaque tokens stored as hashes: access 10 minutes, rotating refresh with family revocation, 30 days unused. Codes and access tokens live in memory only; a restart makes clients refresh.
- The audience is the exact `/mcp` address; a missing or wrong `resource` is refused. `iss` is sent and advertised.
- A token names an integration. Sessions, limits and approval stay in Relay's grants.
- **`jose` is not added directly:** opaque tokens need no signatures of ours.

**Consent without loosening the cookie or the CSP (W16):** the page needs the login token anyway (R17), so the `SameSite=Strict` cookie is not needed. The page sends decision, nonce and login token with `fetch` to its own origin, gets a JSON answer with the next address and goes there with `location.assign`. No form is posted, so `form-action 'self'` does not apply. [I for browser behaviour; needs a browser test.]

**To check in the scratch folder before choosing B:** maintained and recent; package count and install scripts; Node 22.18; mounts on plain `node:http`; PKCE can be forced for every client; exact redirects; resource indicators with `invalid_target`; replay ends the family; `iss`; discovery at the path MCP clients use; its own cookies can be limited to `/oauth`; the storage adapter can keep only hashed ids. **If it fails:** ship `/mcp` with option A and a documented external server.

### 12.6 What can be verified

| Client | Here |
|---|---|
| Node `fetch` and `curl` against REST | real, local |
| SDK client over stdio and HTTP | real, local |
| pi 1.12.0 over stdio | a real client, local; the tool call needs a stand-in model |
| pi or the SDK client with OAuth | real client on 127.0.0.1 behind a small TLS test proxy with a test CA [U whether pi accepts that CA] |
| Cloud assistants (Claude, ChatGPT and others) | **cannot be verified**: they need a public address. Do not claim them |

### 12.7 New packages

| Package | Kind | Reason |
|---|---|---|
| `@modelcontextprotocol/server` (and `core`) | runtime | stdio adapter and `/mcp` |
| `oidc-provider` | runtime, loaded on demand | authorization server |
| `@modelcontextprotocol/client` | dev | real client in tests |
| `ajv` | dev | OpenAPI check and cross-check of the validator |

Exact versions pinned, `npm ci --ignore-scripts` as today. `project.md` forbids new packages without the owner; the objective asks for an SDK and an authorization server. Name the four packages to the owner in the report.

---

## 13. One OS user: limits

s1 section 1.4 is adopted. An agent in a host session can read every file above, can write a queue line, `integrations.json` or a request record, and can type into the lead without Relay. In particular:

- **A forged approval** in a request file counts only after a restart, because memory decides while running. A forged queue line with `ext` is refused and dropped, because the running service has no such approval.
- The brief is checked at dispatch, but the agent opens it later. "The agent read exactly what you approved" cannot be promised.
- The digest is not a signature. A key would lie in the same home directory, so it would prove nothing.

The text of s1 1.5 goes unchanged into Settings, the guide and `Security-model.md`. Nothing in the UI uses the words "isolated" or "sandboxed" for host sessions.

---

## 14. Threat notes

| Threat | What this design does | What stays |
|---|---|---|
| Stolen token | five operations, own requests, granted sessions; loopback or TLS; expiry; revoke acts at once; every submission still needs approval | the thief can read released results and send texts to the owner until revoked |
| Stolen cookie | cannot create, widen or rotate; can approve and release | equals the owner today; "Log out all browsers" |
| Hostile task text | approval of the full visible text; hidden characters refused; quoted; own GO text | the owner approves something harmful |
| Private file in a result | release per file and hash, with preview; no agent text in status | the owner releases it |
| Cross-session or cross-client reading | Relay's own session id; lookups start from the integration; same 404 | none known for remote clients |
| Replay | key and digest in one atomic record; dispatch mark; held instead of resent | after 90 days a repeat is a new request that needs approval |
| Exhaustion | 5.5; outside work never gets the last share of queue, log or blobs | a local process can fill the disk |
| Compromised worker | only released hashes leave | everything in section 13 |
| Compromised package | loaded on demand, pinned, no install scripts | it would have the owner's rights |

---

## 15. Differences from the s1 requirements

All other R items are taken as written.

| Item | Here | Why |
|---|---|---|
| R8 forwarded headers never used | used only to refuse | catches plain-HTTP and Host-rewriting proxies; can never grant |
| R9 separate listener (SHOULD) | proxy rule in the guide | see section 7 |
| R17 proof of up to 5 minutes | proof inside the change request | stricter, no state |
| R26 suspend until confirmed | ended; grant again | see 6.2 |
| R38 owner edit as a new version | no edit | see 9.1 |
| R41 continue once | back to the owner | see 3.2 |
| R43 follow a moved assignment | outside entries cannot be moved | existing refusal |
| R44 unattended rules | not built | see 9.4 |
| **R56 refuse duplicate JSON keys** | not built | `JSON.parse` keeps the last one, there is one parser, and the owner sees and approves the parsed value. Nothing can be smuggled between two readers |

---

## 16. Implementation packages

One writer per path. **Bold** can start now.

| # | Role | Content and files | Needs | Accepted when |
|---|---|---|---|---|
| **V1** | debugger | session identity test (6.3) | - | the three values reported with commands |
| **V2** | lead | package check (12.3, 12.5) in a scratch folder | - | each criterion answered yes or no |
| **B1** | backend | contract: `src/shared/agentapi.ts`, validator, text check moved out of `checkRoleText` | - | table tests; unknown keyword throws; `members` tests unchanged |
| **B2** | backend | `agentapi/store.ts`, `agentapi/tokens.ts`, directory fsync in `privatefile.ts` | - | corrupt, loose, linked and foreign files give "off"; a failed revoke write stays revoked |
| B3 | backend | `agentapi/policy.ts`, `agentapi/identity.ts` | B2, V1 | every matrix cell; same name with another directory is ended; restart keeps the id |
| B4 | backend | origin: `queue.ts`, `queuefile.ts`, `workbrief.ts`, `workwrites.ts` (`createOutside`) | B1 | existing tests pass unchanged; owner briefs byte-identical; `isOwnerEntry` false for outside work |
| B5 | backend | tick and gate hook: `workerqueue.ts`, `workservice.ts` | B4 | revoke **during** the awaited screen read: no `sent`, no prompt; a refused entry does not block the owner's next one |
| B6 | backend | `agentapi/service.ts`: submit, approve, reject, cancel, expiry, recovery | B3, B5 | stop after each write of 3.1: one entry or `held`, never two; 20 parallel posts give one record |
| B7 | backend | `agentapi/rest.ts`, branch in `http.ts`, fresh-login route | B6 | cookie at the API 401; bearer at `/ws` and `/api/me` as anonymous; off equals an unknown path; Origin tests unchanged |
| B8 | backend | owner messages: `src/shared/agentui.ts`, `ws-handler.ts`, `main.ts`, `lifecycle.ts` hooks | B6 | two browsers: one decision wins; logout ends the subscription |
| B9 | backend | release and download, push kind, audit fields, backup lists | B7, B8 | only the released hash is served; sentinel in no log, export or push |
| F1 | frontend | Settings > Integrations, token shown once | B8 | 360 px, 44 px targets; token gone after leaving |
| F2 | frontend | request page: approve, reject, resolve, stop; push landing in `sw.js` | B8 | digest mismatch asks to read again; text nodes only |
| F3 | frontend | Home section, chip in Team room and queue, release control | B9, F2 | Home never says "nothing needs you" while a request waits |
| T1 | tests | OpenAPI generator and the four equality tests | B1, then B7 | 5.6 |
| T2 | tests | crash and concurrency suite over a real store and a fake hub | B6 | every row of 3.2 |
| T3 | tests | browser test: REST submission, approval at 360 px, release, download, revoke | F3 | one assignment per request |
| M1 | backend | stdio adapter, `deploy/agent-mcp/` | B7, V2 | SDK client and pi run the workflow; token in no output |
| T4 | tests | browser test over MCP; guide, permission matrix, threat model, client examples, rollback | M1 | examples use placeholders and were run |
| R1 | secrev, reviewer | independent review of authorization and recovery | T4 | no open P0 or P1 |
| M2 | backend | `/mcp` as resource server, metadata | R1, V2 | wrong audience, REST token and session header: 401 |
| M3 | backend | `agentapi/oauth.ts` with the chosen library | M2 | code reuse, missing challenge, wrong redirect or resource, refresh replay: refused |
| F4 | frontend | consent page, client registration | M3 | no change to cookie flags or CSP |
| T5, R2 | tests, secrev | remote tests over a local TLS proxy; second review | F4 | results labelled simulated, local or live |

In parallel from the start: V1, V2, B1, then B2. The frontend can start F1 and F2 on fixtures once the message types of B8 are fixed. B4 and B5 touch the most sensitive existing code: review them alone, before B6.

**Installed copies:** `queue.ts` and `queuefile.ts` are part of the installed `herdr-queue` command (`deploy/queue/install.sh:44`) [V]. An old copy ignores `ext`, so the order of updates does not matter for safety.

**Rollback guide:** turn Integrations off first, which drops unsent outside entries; then go back. If that was forgotten, the old version refuses to deliver such an entry and it must be cancelled in the queue screen.

---

## 17. Decisions

| # | Question | Recommendation | Risk | How to check |
|---|---|---|---|---|
| 1 | Record external work how? | own origin, no owner proof | the four `isOwnerEntry` places must be right | B4, B5 tests |
| 2 | Session identity | directory inode and birth time, ended on change | herdr might replace the directory | V1 |
| 3 | Unclear delivery | dispatch mark, then hold | the owner must act after a rare crash | T2 |
| 4 | Unattended dispatch | not in this release | an optional feature is missing | 9.4 |
| 5 | Remote proxy on another computer | refused | an existing proxy setup cannot carry the API | it depends on where the assistant runs |
| 6 | MCP SDK | v2 split packages, on conditions | may not fit | V2 |
| 7 | Authorization server | embedded library, on demand | package tree inside Relay | V2, R2 |
| 8 | Client cancel of running work | existing Stop once, reported as requested | the agent may not obey | 4.3 |
| 9 | Editing before approval | none | the owner must reject and rewrite | later if missed |
| 10 | Text limit | 32,000 characters | longer briefs refused | one constant |


## 18. What I could not determine

- Whether the herdr session directory keeps inode and birth time over a restart (V1).
- Everything about the packages: features, dependencies, maintenance. Versions are from the brief.
- Browser behaviour of the consent flow, and whether pi accepts a test CA.
- No timing was measured. Synchronous fsync per admission and dispatch is expected to be small at these limits [I].
