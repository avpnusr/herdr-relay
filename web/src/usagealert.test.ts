import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { pendings } from "./pendingsetting.ts";
import { pushSettings } from "./settingstest.ts";
import { settingsStatus } from "./settingsstore.ts";
import { setUsageAlert, usageAlert, usageAlertStatus } from "./usagealert.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: ClientMsg[];
let observed: string[];
let online: boolean;
beforeEach(() => {
  resetOnLogout();
  sent = [];
  observed = [];
  online = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { observed.push(`${usageAlertStatus.get().kind}/${usageAlert.get().on}`); sent.push(m); return online; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("registered as the pending `usageAlert`; the default is on until the first push", () => {
  assert.ok(pendings.has("usageAlert"));
  assert.deepEqual(usageAlert.get(), { on: true });
  assert.deepEqual(usageAlertStatus.get(), { kind: "idle" });
});

test("setUsageAlert(false) sends the exact message once and shows it at once with `saving`", () => {
  setUsageAlert(false);
  assert.deepEqual(sent, [{ t: "settings.put", key: "usageAlert", value: { on: false } }]);
  assert.deepEqual(observed, ["saving/false"], "saving and the new value are in place before the send");
  assert.deepEqual(usageAlert.get(), { on: false });
});

test("the matching push -> Saved; a later push from another device updates the switch", () => {
  setUsageAlert(false);
  pushSettings({ usageAlert: { on: false } });
  assert.deepEqual(usageAlertStatus.get(), { kind: "saved", text: "Saved" });
  assert.deepEqual(usageAlert.get(), { on: false });
  pushSettings({ usageAlert: { on: true } });
  assert.deepEqual(usageAlert.get(), { on: true });
});

test("an invalid push is ignored (the switch keeps its value)", () => {
  pushSettings({ usageAlert: { on: false } });
  for (const bad of [{ on: "no" }, {}, { on: true, x: 1 }, null, 5, []]) {
    pushSettings({ usageAlert: bad });
    assert.deepEqual(usageAlert.get(), { on: false }, JSON.stringify(bad));
  }
});

test("an error with ref settings:usageAlert reverts and shows its own error text, never the palette's line or lastError", () => {
  const before = settingsStatus.get();
  pushSettings({ usageAlert: { on: true } });
  setUsageAlert(false);
  applyServerMsg({ t: "error", code: "failed", ref: "settings:usageAlert" });
  assert.deepEqual(usageAlertStatus.get(), { kind: "error", text: "Could not save the usage alert (failed)." });
  assert.deepEqual(usageAlert.get(), { on: true });
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), before);
});

test("offline: Not connected., the confirmed value stays", () => {
  online = false;
  setUsageAlert(false);
  assert.deepEqual(usageAlertStatus.get(), { kind: "error", text: "Not connected." });
  assert.deepEqual(usageAlert.get(), { on: true });
});

test("the 5 s safety net and a dropped socket give Not confirmed and revert", () => {
  setUsageAlert(false);
  mock.timers.tick(5000);
  assert.deepEqual(usageAlertStatus.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(usageAlert.get(), { on: true });
  setUsageAlert(false);
  setConnection("up");
  setConnection("down");
  assert.deepEqual(usageAlertStatus.get(), { kind: "error", text: "Not confirmed" });
});

test("logout restores the default (on, idle)", () => {
  pushSettings({ usageAlert: { on: false } });
  setUsageAlert(true);
  resetOnLogout();
  assert.deepEqual(usageAlert.get(), { on: true });
  assert.deepEqual(usageAlertStatus.get(), { kind: "idle" });
});
