import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { createPending, pendings, type Pending } from "./pendingsetting.ts";
import { resetOnLogout, setTransport } from "./store.ts";

type V = { n: number };
const mk = (over: { safetyMs?: number } = {}): Pending<V> => createPending<V>({
  key: "t", noun: "the thing", initial: { n: 0 }, ...over,
  encode: (v) => ({ t: "settings.put", key: "usageAlert", value: { on: v.n > 0 } } as ClientMsg),
  equal: (a, b) => a.n === b.n,
});

let sent: ClientMsg[];
let online: boolean;
let atSend: string[];
let p: Pending<V>;
beforeEach(() => {
  resetOnLogout();
  sent = [];
  atSend = [];
  online = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  p = mk();
  setTransport({ send: (m) => { atSend.push(`${p.status.get().kind}/${p.value.get().n}`); sent.push(m); return online; } });
});
afterEach(() => { mock.timers.reset(); pendings.delete("t"); });

test("registration: createPending registers itself by key", () => {
  assert.equal(pendings.get("t") as unknown, p);
});

test("save sends encode(value) once, and the status is `saving` (and the value shown) BEFORE the send is observed", () => {
  assert.equal(p.save({ n: 3 }), true);
  assert.equal(sent.length, 1);
  assert.deepEqual(atSend, ["saving/3"]);
  assert.deepEqual(p.pendingValue(), { n: 3 });
  assert.deepEqual(p.confirmed(), { n: 0 });
});

test("a matching push -> saved and confirmed; the shown value stays", () => {
  p.save({ n: 3 });
  p.onPush({ n: 3 });
  assert.deepEqual(p.status.get(), { kind: "saved", text: "Saved" });
  assert.deepEqual([p.confirmed(), p.value.get(), p.pendingValue()], [{ n: 3 }, { n: 3 }, undefined]);
  mock.timers.tick(10_000);
  assert.equal(p.status.get().kind, "saved", "the safety timer was stopped");
});

test("a different push updates confirmed() only; the pending value stays shown and awaited", () => {
  p.save({ n: 3 });
  p.onPush({ n: 9 });
  assert.deepEqual([p.confirmed(), p.value.get(), p.pendingValue()], [{ n: 9 }, { n: 3 }, { n: 3 }]);
  assert.equal(p.status.get().kind, "saving");
  p.onPush({ n: 3 });
  assert.equal(p.status.get().kind, "saved");
});

test("a push on an empty queue (another device) is applied silently; an undefined push changes nothing", () => {
  p.onPush({ n: 5 });
  assert.deepEqual([p.value.get(), p.confirmed(), p.status.get()], [{ n: 5 }, { n: 5 }, { kind: "idle" }]);
  p.onPush(undefined);
  assert.deepEqual(p.value.get(), { n: 5 });
});

test("an error reverts and says so with the noun; true only while something is pending", () => {
  assert.equal(p.onError("limit" as ErrorCode), false);
  p.save({ n: 3 });
  assert.equal(p.onError("failed" as ErrorCode), true);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Could not save the thing (failed)." });
  assert.deepEqual([p.value.get(), p.pendingValue()], [{ n: 0 }, undefined]);
  assert.equal(p.onError("limit" as ErrorCode), false, "nothing pending any more");
});

test("the 5 s safety net: Not confirmed + revert, not at 4999 ms", () => {
  p.save({ n: 3 });
  mock.timers.tick(4999);
  assert.equal(p.status.get().kind, "saving");
  mock.timers.tick(1);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(p.value.get(), { n: 0 });
});

test("safetyMs is configurable", () => {
  pendings.delete("t");
  p = mk({ safetyMs: 100 });
  p.save({ n: 1 });
  mock.timers.tick(100);
  assert.equal(p.status.get().kind, "error");
});

test("onReset(true) while pending -> Not confirmed + revert; with nothing pending it changes nothing; onReset(false) clears everything", () => {
  p.onPush({ n: 2 });
  p.onReset(true);
  assert.deepEqual([p.value.get(), p.status.get().kind], [{ n: 2 }, "idle"]);
  p.save({ n: 3 });
  p.onReset(true);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(p.value.get(), { n: 2 });
  p.save({ n: 4 });
  p.schedule(() => ({ n: 5 }), 100);
  p.onReset(false);
  assert.deepEqual([p.value.get(), p.confirmed(), p.pendingValue(), p.status.get()], [{ n: 0 }, { n: 0 }, undefined, { kind: "idle" }]);
  mock.timers.tick(10_000);
  assert.equal(sent.length, 2, "the scheduled producer and the safety timer are gone");
});

test("offline: Not connected., nothing pending, the confirmed value shown again", () => {
  p.onPush({ n: 2 });
  online = false;
  assert.equal(p.save({ n: 3 }), false);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Not connected." });
  assert.deepEqual([p.value.get(), p.pendingValue()], [{ n: 2 }, undefined]);
  assert.equal(p.onError("failed"), false);
});

test("holdIncoming: a push never changes the shown value; releasing and reverting show confirmed()", () => {
  p.holdIncoming(true);
  p.onPush({ n: 7 });
  assert.deepEqual([p.value.get(), p.confirmed()], [{ n: 0 }, { n: 7 }]);
  p.save({ n: 3 });
  assert.deepEqual(p.value.get(), { n: 0 }, "saving while held does not show it either");
  p.onPush({ n: 3 });
  assert.deepEqual([p.value.get(), p.status.get().kind], [{ n: 0 }, "saved"]);
  p.holdIncoming(false);
  p.value.set(p.pendingValue() ?? p.confirmed());
  assert.deepEqual(p.value.get(), { n: 3 });
  p.onPush({ n: 8 });
  assert.deepEqual(p.value.get(), { n: 8 }, "not held: a push shows");
});

test("schedule: two calls inside the window -> ONE producer call at the last call + ms; undefined sends nothing; flush fires at once", () => {
  let calls = 0;
  p.schedule(() => { calls++; return { n: 1 }; }, 400);
  mock.timers.tick(300);
  p.schedule(() => { calls++; return { n: 2 }; }, 400);
  mock.timers.tick(399);
  assert.equal(calls, 0);
  mock.timers.tick(1);
  assert.equal(calls, 1);
  assert.deepEqual(sent.length, 1);
  assert.deepEqual(p.pendingValue(), { n: 2 });

  p.schedule(() => undefined, 100);
  mock.timers.tick(100);
  assert.equal(sent.length, 1, "undefined sends nothing");

  p.schedule(() => { calls++; return { n: 9 }; }, 5000);
  p.flush();
  assert.equal(calls, 2);
  assert.deepEqual(p.pendingValue(), { n: 9 });
  mock.timers.tick(10_000);
  assert.equal(calls, 2, "the waiting timer was cancelled by flush");
  p.cancelScheduled();
});

test("flush runs the last producer again (it keeps it); cancelScheduled stops a waiting one", () => {
  let calls = 0;
  p.schedule(() => { calls++; return undefined; }, 100);
  mock.timers.tick(100);
  p.flush();
  assert.equal(calls, 2);
  p.schedule(() => { calls++; return { n: 1 }; }, 100);
  p.cancelScheduled();
  mock.timers.tick(1000);
  assert.equal(calls, 2);
});

test("no browser storage is touched", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  try { p.save({ n: 1 }); p.onPush({ n: 1 }); p.onReset(false); } finally { Reflect.deleteProperty(globalThis, "localStorage"); }
  assert.equal(touched, 0);
});

test("[lc130-u3f] a 'limit' refusal is waited out once: sent again after 1.1 s, `saving` meanwhile, and only the resend's refusal gives up", () => {
  p.save({ n: 3 });
  assert.equal(p.onError("limit" as ErrorCode), true);
  assert.equal(p.onError("limit" as ErrorCode), true, "a refusal of an earlier send of this key: the waiting resend covers it");
  assert.deepEqual([p.status.get().kind, p.value.get().n, sent.length], ["saving", 3, 1]);
  mock.timers.tick(1099);
  assert.equal(sent.length, 1);
  mock.timers.tick(1);
  assert.deepEqual(sent.map((m) => m.t), ["settings.put", "settings.put"]);
  assert.equal(p.status.get().kind, "saving");
  p.onError("limit" as ErrorCode);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Could not save the thing (limit)." });
  mock.timers.tick(10_000);
  assert.equal(sent.length, 2, "once");
});

test("[lc130-u3f] the waiting resend goes away: a newer value, a confirmation, a lost socket, a logout; a later save may wait again", () => {
  const refused = () => { p.save({ n: 3 }); p.onError("limit" as ErrorCode); sent.length = 0; };
  refused(); p.save({ n: 4 }); mock.timers.tick(1100);
  assert.equal(sent.length, 1, "only the newer value");
  p.onError("limit" as ErrorCode); mock.timers.tick(1100);
  assert.equal(sent.length, 2, "its own one resend");
  refused(); p.onPush({ n: 3 }); mock.timers.tick(1100);
  assert.deepEqual([sent.length, p.status.get().kind], [0, "saved"]);
  refused(); p.onReset(true); mock.timers.tick(1100);
  assert.deepEqual([sent.length, p.status.get()], [0, { kind: "error", text: "Not confirmed" }]);
  refused(); p.onReset(false); mock.timers.tick(1100);
  assert.equal(sent.length, 0);
  refused(); online = false; mock.timers.tick(1100);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Not connected." });
});

test("[lc130-u3f] only 'limit' is waited out", () => {
  p.save({ n: 3 });
  p.onError("failed" as ErrorCode);
  assert.deepEqual(p.status.get(), { kind: "error", text: "Could not save the thing (failed)." });
});
