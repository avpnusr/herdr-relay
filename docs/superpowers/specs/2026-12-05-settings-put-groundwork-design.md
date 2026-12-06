# Groundwork for the next settings: one `settings.put`, one limiter, one pending helper

Status: design rev 2 (after Opus design + security reviews), awaiting the owner's approval. Date: 2026-12-05. Size: a small refactor with no change in behaviour (S0). It comes FIRST: quick replies, snooze and usage alerts build on it.

## Why
`settings.order` (session order) needed its own message, store setter, handler case, limiter wiring and a client "pending save" module (`sessionorder.ts`). Three more settings with the same needs would copy all of that three times, and every `settings.*` error arrives with the same `ref:"settings"`, so the client can only guess which editor an error belongs to.

## Design
- **One message.** `{t:"settings.put", key, value}` with `key` in `quickReplies | snooze | quietHours | usageAlert` and a **validator table** in `src/shared/settings.ts` (one function per key, returning the validated, frozen value or `undefined`), used by the file parser, the wire parser and the client's incoming-push check. Strict parse (`hasOnlyKeys`, the key must be in the table, array lengths checked before elements inside each validator). `settings.set` (palette, delay) and `settings.order` stay exactly as they are.
- **One store method.** `SettingsStore.put(key, value): "ok" | "unchanged" | "bad" | "failed"` with a per-key equality (joined strings for lists, field-wise for objects); the same coalesced atomic write, rollback on failure, `onChange` only when something changed. `setOrder` keeps its public shape (it may call the shared private `commit`).
- **One limiter.** The session order's per-login limiter (2/s, 30/min, keyed by the browser fingerprint, pruned map) is shared by `settings.order` and `settings.put` (rename `orderlimits.ts` to `settingslimits.ts`; one instance per server). Audit: `settings_change {key, ...fixed fields}`; no values that are texts.
- **Error refs per setting.** Errors for these messages carry `ref: "settings:<key>"` (`settings:order`, `settings:quickReplies`, `settings:snooze`, `settings:quietHours`, `settings:usageAlert`); the bare `ref:"settings"` stays for `settings.set`. The unparsable-message branch routes `settings.put` by its `key` when the key is valid (else `settings`); the client store routes by the `settings:` prefix to the right pending helper.
- **One client helper.** `web/src/pendingsetting.ts` is extracted from `sessionorder.ts`: per setting a signal status, `send` through one function, a pending value, the 5 s safety timer, "Saved" on a matching push, revert on error or socket loss, `Not connected.` when offline, and "ignore incoming broadcasts while a draft is open". `sessionorder.ts` becomes a thin user of it with all its tests unchanged.
- **Test literals.** About 60 `Settings` literals in tests would grow with four new keys: first replace them mechanically by `{ ...DEFAULT_SETTINGS, <overrides> }` (and a client `pushRaw` helper), so adding a key later touches one place. The "no known key" check in `parseSettingsFile` lists every key (a file holding only a new key is valid).

## Non-goals
Changing `settings.set` or `settings.order` on the wire, a generic settings UI, moving palette/delay into the table.

## Testing
All existing tests stay green after the refactor (that is the acceptance test of S0); new unit tests for the validator table, `put` (ok/unchanged/bad/failed, per-key equality, coalescing), the shared limiter (an order and a put share the budget), the `settings:<key>` ref routing on both sides, and the pending helper (send, safety timer, revert, offline, draft ignores broadcasts) through `sessionorder`'s existing tests.
