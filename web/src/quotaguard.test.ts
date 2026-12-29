import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { DEFAULT_QUOTA_GUARD, formatUntil } from "../../src/shared/quotaguard.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { pendings } from "./pendingsetting.ts";
import { pushSettings } from "./settingstest.ts";
import { settingsStatus } from "./settingsstore.ts";
import { FAILOVERS } from "../../src/shared/quotaguard.ts";
import { FAILOVER_LABEL, quotaFailover, quotaFailoverStatus, quotaGuard, quotaGuardStatus, quotaSummary, setQuotaFailover, setQuotaGuardOn, setQuotaGuardPercent } from "./quotaguard.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: ClientMsg[];
let observed: string[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  observed = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { observed.push(`${quotaGuardStatus.get().kind}/${quotaGuard.get().on}/${quotaGuard.get().percent}`); sent.push(m); return true; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("registered as the pending `quotaGuard`; the default is on, 97 until the first push", () => {
  assert.ok(pendings.has("quotaGuard"));
  assert.deepEqual(quotaGuard.get(), { on: true, percent: 97 });
  assert.deepEqual(quotaGuardStatus.get(), { kind: "idle" });
});

test("setQuotaGuardOn keeps the percent, setQuotaGuardPercent keeps `on`; exact messages, shown at once", () => {
  pushSettings({ quotaGuard: { on: true, percent: 95 } });
  setQuotaGuardOn(false);
  assert.deepEqual(sent.at(-1), { t: "settings.put", key: "quotaGuard", value: { on: false, percent: 95 } });
  assert.deepEqual(observed, ["saving/false/95"]);
  pushSettings({ quotaGuard: { on: false, percent: 95 } });
  setQuotaGuardPercent(99);
  assert.deepEqual(sent.at(-1), { t: "settings.put", key: "quotaGuard", value: { on: false, percent: 99 } });
  assert.deepEqual(quotaGuard.get(), { on: false, percent: 99 });
});

test("the matching push -> Saved; a push from another device updates the signal; an invalid push is ignored", () => {
  setQuotaGuardPercent(90);
  pushSettings({ quotaGuard: { on: true, percent: 90 } });
  assert.deepEqual(quotaGuardStatus.get(), { kind: "saved", text: "Saved" });
  pushSettings({ quotaGuard: { on: false, percent: 99 } });
  assert.deepEqual(quotaGuard.get(), { on: false, percent: 99 });
  for (const bad of [{ on: true, percent: 96 }, { on: "x", percent: 97 }, { on: true }, null, 5, []]) {
    pushSettings({ quotaGuard: bad });
    assert.deepEqual(quotaGuard.get(), { on: false, percent: 99 }, JSON.stringify(bad));
  }
});

test("an error with ref settings:quotaGuard reverts with its own text, never the palette's line or lastError", () => {
  const before = settingsStatus.get();
  setQuotaGuardOn(false);
  applyServerMsg({ t: "error", code: "failed", ref: "settings:quotaGuard" });
  assert.deepEqual(quotaGuardStatus.get(), { kind: "error", text: "Could not save the quota guard (failed)." });
  assert.deepEqual(quotaGuard.get(), { on: true, percent: 97 });
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), before);
});

test("the 5 s safety net and a dropped socket give Not confirmed and revert; logout restores the default", () => {
  setQuotaGuardOn(false);
  mock.timers.tick(5000);
  assert.deepEqual(quotaGuardStatus.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(quotaGuard.get(), { on: true, percent: 97 });
  pushSettings({ quotaGuard: { on: false, percent: 90 } });
  setConnection("up");
  resetOnLogout();
  assert.deepEqual(quotaGuard.get(), DEFAULT_QUOTA_GUARD);
  assert.deepEqual(quotaGuardStatus.get(), { kind: "idle" });
});

// --- quotaSummary: REACHABLE readings (taken now, resets inside the window length) ---
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const nowS = NOW / 1000;
const claude = (u5: number, resetIn = 2 * 3600): Usage["claude"] => ({ state: "ok", updatedAt: nowS, windows: { "5h": { utilization: u5, resetsAt: nowS + resetIn } } });
const ollama = (balanceUsd: number, checkedAt = NOW): Usage["ollama"] => ({ state: "ok", plan: "credits", checkedAt, balanceUsd, allowanceUsd: 20, purchasedUsd: 0, from: "2026-12-01T00:00:00Z", until: new Date(NOW + 3 * 86_400_000).toISOString() });
const usage = (c: Usage["claude"], o: Usage["ollama"]): Usage => ({ claude: c, ollama: o });
const g97 = { on: true, percent: 97 };

test("quotaSummary: Claude over -> paused until the reset; under -> Nothing paused.; stale is read too", () => {
  const until = formatUntil((nowS + 7200) * 1000);
  assert.equal(quotaSummary(usage(claude(0.99), { state: "unconfigured" }), g97, NOW).claude, `Claude agents pause at 97 % (7 day: 99 %). Now: paused until ${until}.`);
  assert.equal(quotaSummary(usage(claude(0.5), { state: "unconfigured" }), g97, NOW).claude, "Claude agents pause at 97 % (7 day: 99 %). Nothing paused.");
  const stale = { ...claude(0.99), state: "stale" } as Usage["claude"];
  assert.match(quotaSummary(usage(stale, { state: "unconfigured" }), g97, NOW).claude ?? "", /paused until/);
});

test("quotaSummary: unconfigured Claude and every non-ok Ollama state have NO key", () => {
  assert.deepEqual(quotaSummary(usage({ state: "unconfigured" }, { state: "unconfigured" }), g97, NOW), {});
  for (const state of ["unauthorized", "rate_limited", "unavailable"] as const) {
    assert.deepEqual(quotaSummary(usage({ state: "unconfigured" }, { state, checkedAt: NOW }), g97, NOW), {}, state);
  }
});

test("quotaSummary: Ollama over -> paused until; a 20 min old PAGE reading with balance 0 still pauses (fresh as of now)", () => {
  const until = formatUntil(NOW + 3 * 86_400_000);
  const s = quotaSummary(usage({ state: "unconfigured" }, ollama(0, NOW - 20 * 60_000)), g97, NOW);
  assert.equal(s.ollama, `Ollama agents pause at 97 %. Now: paused until ${until}.`);
  assert.equal(s.claude, undefined);
  assert.equal(quotaSummary(usage({ state: "unconfigured" }, ollama(15)), g97, NOW).ollama, "Ollama agents pause at 97 %. Nothing paused.");
});

test("quotaSummary: guard off -> Pausing is off. for each present source", () => {
  const s = quotaSummary(usage(claude(0.99), ollama(0)), { on: false, percent: 97 }, NOW);
  assert.deepEqual(s, { claude: "Pausing is off.", ollama: "Pausing is off." });
});

// --- failover (lc42): its own key, never inside quotaGuard ---
test("setQuotaFailover sends exactly { settings.put, quotaFailover, mode }; quotaGuard's two keys stay exact", () => {
  assert.ok(pendings.has("quotaFailover"));
  assert.equal(quotaFailover.get(), "return");
  setQuotaFailover("stay");
  assert.deepEqual(sent, [{ t: "settings.put", key: "quotaFailover", value: "stay" }]);
  assert.equal(quotaFailover.get(), "stay"); // shown at once
  setQuotaGuardOn(false);
  assert.deepEqual(sent.at(-1), { t: "settings.put", key: "quotaGuard", value: { on: false, percent: 97 } });
  setQuotaGuardPercent(99);
  assert.deepEqual(sent.at(-1), { t: "settings.put", key: "quotaGuard", value: { on: false, percent: 99 } });
  assert.equal(sent.length, 3);
});

test("failover: the matching push -> Saved; another device's push updates; an invalid push is ignored; an error reverts with its own text", () => {
  setQuotaFailover("off");
  pushSettings({ quotaFailover: "off" });
  assert.deepEqual(quotaFailoverStatus.get(), { kind: "saved", text: "Saved" });
  pushSettings({ quotaFailover: "stay" });
  assert.equal(quotaFailover.get(), "stay");
  for (const bad of ["maybe", 3, null, { mode: "off" }]) {
    pushSettings({ quotaFailover: bad });
    assert.equal(quotaFailover.get(), "stay", JSON.stringify(bad));
  }
  const guardBefore = quotaGuardStatus.get();
  setQuotaFailover("off");
  applyServerMsg({ t: "error", code: "failed", ref: "settings:quotaFailover" });
  assert.deepEqual(quotaFailoverStatus.get(), { kind: "error", text: "Could not save the failover setting (failed)." });
  assert.equal(quotaFailover.get(), "stay");
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(quotaGuardStatus.get(), guardBefore);
  resetOnLogout();
  assert.equal(quotaFailover.get(), "return");
});

// --- the Radius summary line: 2 decimals, a stale reading is marked, never printed as a number ---
const radius = (o: Partial<{ state: "ok" | "stale"; checkedAt: number; used: number; allowance: number }> = {}): Usage["radius"] => ({
  state: o.state ?? "ok", checkedAt: o.checkedAt ?? NOW - 60_000, periodEnd: NOW + 10 * 86_400_000, allowance: o.allowance ?? 100, used: o.used ?? 12.5, overflow: false, available: 0,
});
const withRadius = (r: Usage["radius"]): Usage => ({ claude: { state: "unconfigured" }, ollama: { state: "unconfigured" }, ...(r !== undefined ? { radius: r } : {}) });

test("quotaSummary: Radius line with two decimals, the reset and the failover mode", () => {
  const end = formatUntil(NOW + 10 * 86_400_000);
  assert.equal(quotaSummary(withRadius(radius({ used: 12.5 + 1e-9 })), g97, NOW, "stay").radius, `Radius: 12.50 of 100.00 USD, resets ${end}. Failover: Stay on the other provider.`);
  assert.match(quotaSummary(withRadius(radius()), g97, NOW).radius ?? "", /Failover: Switch back when the quota resets\.$/); // the default
  assert.equal(quotaSummary(withRadius(radius()), g97, NOW, "off").radius?.endsWith("Failover: Do not switch."), true);
  // the guard off: the mode does nothing, so the line does not name it
  assert.equal(quotaSummary(withRadius(radius()), { on: false, percent: 97 }, NOW, "stay").radius, `Radius: 12.50 of 100.00 USD, resets ${end}.`);
});

test("quotaSummary: unconfigured or absent Radius has no key; a stale reading (server state or 20 min old) is marked, no figures", () => {
  assert.deepEqual(quotaSummary(withRadius({ state: "unconfigured" }), g97, NOW), {});
  assert.deepEqual(quotaSummary(withRadius(undefined), g97, NOW), {});
  for (const r of [radius({ state: "stale" }), radius({ checkedAt: NOW - 20 * 60_000 }), radius({ checkedAt: NOW + 6 * 60_000 })]) {
    const t = quotaSummary(withRadius(r), g97, NOW, "off").radius ?? "";
    assert.match(t, /^Radius: no fresh reading \(as of .+ ago\), so agents do not switch to Radius\. Failover: Do not switch\.$/);
    assert.doesNotMatch(t, /USD/);
  }
});

test("the three failover modes have the plain-word labels, in settings-panel order", () => {
  assert.deepEqual(FAILOVERS.map((m) => FAILOVER_LABEL[m]), ["Do not switch", "Switch back when the quota resets", "Stay on the other provider"]);
});

test("quotaSummary: a stale Radius reading with the guard off has no Failover part either", () => {
  const t = quotaSummary(withRadius(radius({ state: "stale" })), { on: false, percent: 97 }, NOW, "stay").radius ?? "";
  assert.match(t, /^Radius: no fresh reading \(as of .+ ago\), so agents do not switch to Radius\.$/);
});
