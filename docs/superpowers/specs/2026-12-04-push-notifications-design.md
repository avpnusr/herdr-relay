# Push notifications for the lead pane (PWA, Android + iOS)

Status: **approved by the owner on 2026-12-04** (rev 3: builder check + design review + platform fact-check folded in; rule A widened to also accept the herdr agent name `lead`). Date: 2026-12-04. Size: a project (server push service, device subscriptions, service worker, Settings controls, icons, security).

## Intent and why
The owner works mostly from an iPhone and wants the phone to tell them when the **lead agent** of a herdr session needs them (**blocked**) or has **finished** (usually: asked a question or delivered a result and is waiting), so they do not have to watch the UI. Only the lead alerts: a team has ten agents, workers finish many times an hour, and alerts for all of them would be spam.

## Goals
- Web Push to Android (Chrome) and iOS (installed PWA, iOS 16.4+), sent by the server **without any browser open** (the server already watches every herdr session around the clock through the hub).
- Two alert kinds: **blocked** ("Needs your input") and **finished** ("Finished, waiting for you"), once per transition, per lead pane.
- Tapping an alert opens the app at that session and tab.
- A per-device switch and a test button in the Settings panel; the app is installable as a proper PWA (PNG icons).
- No alert while the owner is actively using the app on that session/tab.

## Non-goals
Per-pane or per-session choices (no tick list), alerts for worker panes, alerts for plain `idle`, other channels (email, ntfy, Telegram), quiet hours, notification history or badge counts, action buttons, sound customisation, an offline queue, a device list with remote revoke (logout-all is the revoke), Declarative Web Push (iOS 18.4+, optional later), automatic re-subscribing (see Client).

## Anti-goals (a failure even if it "works")
Spam. Any terminal text, prompt, pane title, cwd or other agent-controlled text in a notification or push payload. Network traffic to push services while no device is subscribed. A push error or a hostile subscription crashing, stalling or SSRF-ing the server. A silent push (iOS deletes all of an origin's subscriptions on the third push that shows no notification, and never forgives).

## Constraints
- Web Push needs HTTPS (already the case behind Caddy) and a service worker (exists: `web/public/sw.js`, registered in production only).
- iOS: only for the app **added to the Home Screen** (the manifest already says `display: standalone`); in a Safari tab `PushManager`/`Notification` are undefined; permission and `subscribe()` must run inside a **user tap with no network await before them**; `userVisibleOnly: true`; **every push must show a notification** within 30 s => "owner is using the app" suppression is decided **server-side**, never in the service worker.
- Apple and Mozilla require a VAPID `sub` claim. `https:` is allowed by the RFC; Apple's acceptance of an `https:` sub is only confirmed by third-party reports, so `pushSubject` can be set to a `mailto:` if Apple answers `BadJwtToken`.
- Existing security posture stays: CSP `script-src 'self'`, strict ws messages, per-connection budgets, secrets 0600 in the config dir, nothing credential-like in logs.
- The project has two runtime dependencies (`ws`, `@xterm/xterm`); a new one needs a reason.
- herdr pane ids are reused after delete+recreate: state is keyed by session + herdr instance + pane id.

## What exists today (facts from the code)
- `src/server/hub.ts`: one watcher per session; `hub.onList(fn)`, `hub.onTree(name, fn)` (a tree is emitted per snapshot read; status events only trigger a re-read, several events during one read = one tree, identical trees are not re-emitted, a 5 s safety net re-reads; so **intermediate statuses can be skipped** and `onTree` does **not** emit the current tree on subscribe); `hub.tree(name)`, `hub.instanceOf(name)`. The instance changes on every (re)connect and when a pane's terminal id changes. `PaneNode.status` is `idle|working|blocked|done|unknown` (undefined = plain shell); `PaneNode.agentName` is the **herdr agent name** (workers have one; the lead has none).
- In the real teams (`myproject`, `docs-site`) the lead is the only agent pane without a herdr agent name, **or** carries the herdr agent name `lead`: the same `myproject` lead showed no name before a relaunch and the name `lead` after it (the team relaunch script runs `herdr agent start lead`, and herdr now keeps that name). The pi session name (`myproject.lead`, in the title) is a different thing and is NOT used.
- `web/public/manifest.webmanifest` (standalone, SVG icons only), `web/public/sw.js` (shell cache), `index.html` has the manifest link, no apple-touch-icon. Hash routes `#/s/<session>/t/<tab>[/p/<pane>]` (the route parser already sends garbage home). Settings panel = data-driven sections. Logins live in server memory; `rotate` is a separate CLI process and takes effect when the service restarts.

## Approaches considered
**Which pane is "the lead" (decided by the owner: A).**
- **A (chosen, widened after the owner saw a relaunch name the lead): an agent pane (`status !== undefined`) whose `agentName` is empty or exactly `lead`.** No setup, matches both real teams, a lone pi pane in a plain session also alerts. Weakness: a worker started without a name alerts; a lead started with a name is silent. One pure function `isLeadPane(pane)` so the rule can be widened later.
- B: the owner ticks panes in Settings. Exact, but needs UI + a stored per-pane list that survives pane-id reuse; every new team needs a manual step.
- C: title ends in `.lead`. Ties the rule to the pi naming convention, which at least one other team does not follow.

**How Web Push is sent (my call, not discussed with the owner).**
- **1 (chosen): the `web-push` npm package for encryption + VAPID only** (`generateRequestDetails()`), and our **own** `node:https` request for delivery (10 s timeout, no redirects, response body discarded, headers read only for the status) behind a tiny `PushSender` interface injectable in tests. Reason: RFC 8291 encryption + RFC 8292 VAPID are easy to get subtly wrong; the library's own sender buffers response bodies without a cap and follows its own rules, ours does not. The builder checks the current version and `npm audit` before adding it.
- 2: all hand-rolled with `node:crypto` (~150 lines, tested against the RFC 8291 test vector). No dependency, but security-critical crypto written by us. The fallback if the dependency audit is bad.
- 3: a relay service (ntfy, Pushover). Extra service, alerts cross a third party. Rejected.

## Design
**Alert rule (server, `src/server/notify.ts`).**
- The notifier subscribes from `hub.onList` to `hub.onTree` **once per session name** and baselines from `hub.tree(name)` at subscribe time (onTree does not replay). Per tree it handles only lead panes (`isLeadPane`); state is `lastStatus` per `session|instance|paneId`. **Each tree it deletes the keys** of panes that are absent, not lead, or without a status (an agent that exits and a new one in the same pane must not count as a transition). `unknown` is ignored entirely (never stored, so `working -> unknown -> done` still alerts).
- A pane seen for the first time (startup, new session, reconnect after `disconnected`, new instance) only sets the baseline: **no alert**.
- Classes: **blocked** = status `blocked`; **finished** = status `done` or `idle`. Alert **blocked** on any change `-> blocked`; alert **finished** on `working -> done|idle` (herdr reports an agent's `idle` as `done` while the pane is unseen and as `idle` once someone looks at it in the herdr TUI; a finishing lead is either). Nothing for `blocked -> *` (the owner answered) or `done -> idle`.
- **Debounce 3 s on the class**, not on equality: when the timer fires, the alert is sent if the pane's *latest* status is still in the same class (`done` then `idle` within 3 s = still finished). Pending timers of a session are cancelled on `{disconnected:true}` or an instance change, and at fire time `hub.instanceOf(session)` must still equal the key's instance. Because the hub coalesces, a very fast `blocked -> working -> done` can arrive as `blocked -> done`: that is a finished alert, and a `working -> done -> working` inside one read is invisible by nature (accepted).
- Per (pane, class) cooldown **30 s**; state, cooldown and notification `tag` are **per pane** (two lead-like panes alert separately). A global budget of **30 alerts per minute** (an alert = one event, however many devices it goes to); excess dropped with one audit line.
- **Suppression:** no push for an alert when any connection reports a **fresh** `view` on the lead pane's session+tab (below). Fresh = received within **45 s**.
- A fired alert goes to **every** stored subscription, concurrency 4.

**`view` (client -> server).** The page sends `view {session, tab}` only when the app is `visible && focused` **and the owner interacted (pointer, key or touch) within the last 60 s**; otherwise `view` with no target. It is sent on every change (tab, visibility, focus, activity state) and re-sent every **20 s** as a heartbeat, and replayed after a reconnect. So a suspended iOS app, a half-open socket, or a desktop window left open on the lead tab all stop suppressing within 45-60 s. Server: one value per connection, last value wins, registry cleared in the connection's `kill()` (covers logout, session invalidation, ping timeout, close).

**Payload and notification (fixed vocabulary only).** Push payload `{v:1, kind:"blocked"|"finished", session, tab, pane}` (the ids already validated by `ids.ts`; nothing else; < 512 bytes). The service worker shows: title = session name, body = "Needs your input" / "Finished, waiting for you", `tag = hw-<session>-<pane>`, `renotify: true`. The worker needs only: `kind` in a fixed map, session/tab/pane strings of at most 80 characters, otherwise a generic "herdr: attention needed" notification. **Every** push path (null data, JSON error, unknown kind, decrypt error) ends in `waitUntil(showNotification(...))`. `notificationclick`: `client.focus()` on an open window and `postMessage({hash})` (the app validates the hash with its own route parser, then sets `location.hash`); `clients.openWindow("./#/s/<enc session>/t/<enc tab>")` if no window is open. TTL 1 h; urgency high for blocked, normal for finished.

**Subscriptions (`src/server/pushstore.ts`).** `push.json` next to `config.json`: atomic 0600 write like `settingsstore.ts`, fd-based capped read, corrupt file => empty, **max 20** subscriptions (the 21st is refused with a `limit` error, not evicted), one per endpoint. Record: `endpoint`, `p256dh`, `auth`, `createdAt`; **no** `lastOkAt`/failure counters (the file is written only on add, remove and prune). The file also stores the **token fingerprint** (the one `main.ts` logs at start); a mismatch at load = empty store. Endpoint validation (SSRF guard; the server POSTs to this URL): parse with `new URL`, `https:` only, no credentials, default port only, `hostname` normalised (punycode), no trailing dot, no IP literal, and equal to or a subdomain of an **allowlist**: `fcm.googleapis.com`, `push.apple.com`, `updates.push.services.mozilla.com`, `notify.windows.com` (test table includes `fcm.googleapis.com.`, `web.push.apple.com.evil`, `evilpush.apple.com`). A subscription is deleted only on HTTP **404/410** (gone) or 400/403/413 (bad subscription). **Tripwire:** 400/403/413 delete a device only when another device of the same send answered ok or gone; if every device is rejected (a server-side VAPID fault, e.g. Apple's 403 `BadJwtToken`), nothing is deleted and `push_dropped {why:"all_rejected"}` is audited. Network errors, timeouts, 429 and 5xx never delete anything. The endpoint and keys are never logged.

**VAPID keys.** Generated on first start, stored `vapid.json` (0600, atomic) next to `config.json`; the public key goes to clients. `sub` claim: config key `pushSubject` (optional, `https:` or `mailto:`), default = the first `https:` entry of `allowedOrigins`. **Never the owner's personal email by default** (the `sub` goes to Apple/Google). If there is no `pushSubject` and no `https:` origin, push is **unavailable**: `push.state.available = false` (the Settings row says so), one journal line `push_unavailable`, normal startup.

**Protocol (extends `src/shared/protocol.ts`; strict like `settings.*`, authenticated ws only):**
- client -> server: `push.sub {endpoint?}` (ask for state), `push.add {endpoint, p256dh, auth}`, `push.remove {endpoint}`, `push.test {endpoint}` (a test alert, sent only if that endpoint is stored; counts against the global budget; 1 per 10 s per connection), `view {session, tab}` or `view {}` for none (strict key sets, last value wins).
- server -> client: `push.state {available, publicKey?, subscribed}` (`subscribed` = the asked endpoint is stored).
- `push.add/remove/test/sub` share the existing per-connection budget (5/s); `view` is **exempt** (a dropped focus change would leave a stale suppression). `view` and `push.sub` are part of the client's reconnect replay, computed at replay time.

**Revocation.** "Log out all browsers" deletes **all** stored subscriptions. The CLI `rotate` does **not** touch `push.json`: at the next service restart the new token fingerprint makes the old store empty (the running service keeps the old token until restart anyway). A normal logout first sends `push.remove` **and** calls `subscription.unsubscribe()` locally (the ws can lose the race with `/api/logout`; an unsubscribed endpoint answers 410 and is pruned on the next send). Audit events: `push_add`, `push_remove`, `push_sent {kind, devices, ok, gone, failed}`, `push_pruned`, `push_dropped {why}`, `push_unavailable`; no endpoints, no keys.

**Client (web/).**
- Service worker as above (`push`, `notificationclick`); keep the cache logic and the build-id update scheme.
- `web/src/pushstore.ts` + a **Notifications** section in `SettingsPanel.tsx`. State order: `needs-install` (iOS and not standalone, checked **before** `unsupported`; "Add herdr to your Home Screen first, then open it from there"), `unsupported`, `unavailable` (server says so), `denied` (system-settings hint), `off`, `on`, `error`. **On = a local browser subscription exists AND `push.state.subscribed` for its endpoint**; otherwise off. The app **never re-subscribes by itself** (that would undo a logout-all or a prune): if alerts stop (iOS may delete subscriptions), the row shows Off and one tap fixes it.
- The tap: the **VAPID public key and the service-worker registration are loaded before the tap** (when the panel opens, `push.sub` + `serviceWorker.ready`); the handler does only `Notification.requestPermission()` -> `pushManager.subscribe({userVisibleOnly:true, applicationServerKey})` -> `push.add`. A "Send test notification" button (`push.test`) next to the switch.
- Installability: PNG icons 192, 512, maskable 512 and an apple-touch-icon 180, rendered once from the existing SVGs by a committed script (Playwright is a dev dependency) and committed; manifest gets the PNG entries and `id: "./"` (the current start URL, so existing Android installs are not orphaned); `index.html` gets `<link rel="apple-touch-icon">`. CSP needs no change.

**Config:** optional `pushSubject` only. No on/off switch: with no subscriptions nothing leaves the host.

## Testing
Unit: `isLeadPane` (no name, `lead`, other names, shell without status); notifier (baseline, class debounce incl. `done -> idle`, cancel on disconnect/instance change, fire-time instance check, cooldown, budget, suppression + freshness, key GC, `unknown`, `blocked -> working -> done` coalescing, `done` first seen, per-pane tags); endpoint allowlist table; store (atomic write, caps, corrupt file, symlink, 0600, token-fingerprint mismatch, only 404/410/400/403/413 delete); vapid persistence; protocol strictness + `view` budget exemption + connection cleanup; payload builder (fixed vocabulary, no agent text); service worker against a fake `self` (every path shows a notification); client states incl. order of `needs-install`. Fake `PushSender`/https for server tests; e2e (Playwright with a stubbed `PushManager`/`Notification`) for the Settings states and the test button. **Not testable here:** real APNs/FCM delivery, the iOS permission prompt and user-activation rule, iOS suspend timing vs the 45 s freshness, subscription survival across service-worker updates on a real iPhone, Focus modes. The plan must say so; the first real check is the owner pressing the test button on a phone.

## Left to the builder
`web-push` version and advisory check (fallback: approach 2); exact debounce/cooldown/TTL numbers (above are starting values); file names beyond those listed; UI wording; how the PNGs are rendered; layout of the Notifications rows (reuse the existing row style).

## Risks and open limits (stated up front)
- **Plan task 1 is a live trace** in a throwaway session of a real pi agent: which statuses it reports when it finishes (`done` or `idle`), and **whether a waiting-for-input lead ever reports `blocked`**. If pi reports `blocked` only for approval-style prompts and not for a plain question to the owner, then for the lead "Finished, waiting for you" **is** the input signal and "Needs your input" is rare; that is why the finished text says "waiting for you".
- iOS delivery depends on Apple's service and on the PWA being installed; Focus modes and battery settings can delay or mute alerts on both platforms.
- Rule A is a convention (empty name or `lead`); see Approaches. A lead started under any other herdr name stays silent.
- The app does not re-subscribe on its own; a subscription that iOS silently deleted shows as Off in Settings until tapped.
- A device whose Apple/Google endpoint died is only pruned on the next send that answers 404/410.
- Apple's acceptance of an `https:` VAPID `sub` is unconfirmed; the fallback is `pushSubject: "mailto:..."`.
