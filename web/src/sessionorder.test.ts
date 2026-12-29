import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg, ErrorCode, SessionSummary } from "../../src/shared/protocol.ts";
import { settingsStatus } from "./settingsstore.ts";
import {
  beginEdit, doneEdit, moveSession, ORDER_DEBOUNCE_MS, ORDER_SAFETY_MS, orderDraft, orderOnError, orderOnPush, orderOnReset, orderPayload, orderStatus, resetOrder, sessionOrder,
  settingsLoaded, syncDraft,
} from "./sessionorder.ts";
import { pushSettings } from "./settingstest.ts";
import { applyServerMsg, resetOnLogout, setConnection, setTransport } from "./store.ts";

const sum = (name: string, blocked = 0): SessionSummary => ({ name, state: "running", directory: "/x", counts: { idle: 0, working: 0, blocked, done: 0, unknown: 0 } });
const list = (...names: string[]): void => applyServerMsg({ t: "list", sessions: names.map((n) => sum(n)) });
const push = (order: string[] | undefined) => pushSettings({ sessionOrder: order ?? [] });

let sent: ClientMsg[];
let online: boolean;
beforeEach(() => {
  resetOnLogout();
  sent = [];
  online = true;
  setTransport({ send: (m) => { sent.push(m); return online; } });
  mock.timers.enable({ apis: ["setTimeout"] });
  orderOnPush(undefined); // the first `settings` message has arrived (the tests of the not-loaded window start with resetOnLogout)
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });
const orders = () => sent.filter((m) => m.t === "settings.order").map((m) => (m as { order: string[] }).order);

test("beginEdit: the draft is the sorted names (automatic order, or the owner's order when set)", () => {
  applyServerMsg({ t: "list", sessions: [sum("b"), sum("a", 2), sum("c")] });
  beginEdit();
  assert.deepEqual(orderDraft.get(), ["a", "b", "c"], "blocked first, then by name");
  doneEdit();
  push(["c", "b"]);
  beginEdit();
  assert.deepEqual(orderDraft.get(), ["c", "b", "a"]);
});

test("moveSession swaps and returns the new 1-based index; the edges and unknown names return undefined and change nothing", () => {
  list("a", "b", "c");
  beginEdit();
  assert.equal(moveSession("c", -1), 2);
  assert.deepEqual(orderDraft.get(), ["a", "c", "b"]);
  assert.equal(moveSession("a", -1), undefined);
  assert.equal(moveSession("b", 1), undefined);
  assert.equal(moveSession("zzz", 1), undefined);
  assert.deepEqual(orderDraft.get(), ["a", "c", "b"]);
  assert.equal(moveSession("a", 1), 2);
});

test("a move outside edit mode does nothing", () => {
  list("a", "b");
  assert.equal(moveSession("a", 1), undefined);
});

test("two moves inside 400 ms send ONE order 400 ms after the last move (not at 399) carrying the full order", () => {
  list("a", "b", "c");
  beginEdit();
  moveSession("c", -1);
  mock.timers.tick(300);
  moveSession("c", -1);
  mock.timers.tick(ORDER_DEBOUNCE_MS - 1);
  assert.deepEqual(orders(), []);
  mock.timers.tick(1);
  assert.deepEqual(orders(), [["c", "a", "b"]]);
  assert.equal(orderStatus.get().kind, "saving");
});

test("doneEdit sends a pending change at once; nothing changed sends nothing; the shown order becomes the pending one", () => {
  list("a", "b");
  beginEdit();
  doneEdit();
  assert.deepEqual(orders(), [], "nothing moved");
  assert.deepEqual(sessionOrder.get(), []);
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  assert.deepEqual(orders(), [["b", "a"]]);
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  assert.equal(orderDraft.get(), undefined);
  mock.timers.tick(ORDER_DEBOUNCE_MS * 3);
  assert.equal(orders().length, 1, "the debounce was cleared");
});

test("moving back to the stored order sends nothing", () => {
  list("a", "b");
  push(["a", "b"]);
  beginEdit();
  moveSession("b", -1);
  moveSession("a", -1);
  mock.timers.tick(ORDER_DEBOUNCE_MS);
  assert.deepEqual(orders(), []);
});

test("incoming orders never change the draft; the confirmed copy moves on", () => {
  list("a", "b", "c");
  beginEdit();
  moveSession("c", -1);
  push(["b", "a", "c"]); // another device
  assert.deepEqual(orderDraft.get(), ["a", "c", "b"]);
  assert.deepEqual(sessionOrder.get(), [], "the shown order is untouched while editing");
  doneEdit();
  assert.deepEqual(orders(), [["a", "c", "b"]]);
});

test("an empty or not-loaded session list sends nothing and keeps the draft", () => {
  // not loaded: the first list has not arrived
  beginEdit();
  assert.deepEqual(orderDraft.get(), []);
  orderDraft.set(["a", "b"]);
  moveSession("b", -1);
  mock.timers.tick(ORDER_DEBOUNCE_MS);
  assert.deepEqual(orders(), []);
  // loaded but empty (a transient glitch)
  applyServerMsg({ t: "list", sessions: [] });
  moveSession("a", 1);
  mock.timers.tick(ORDER_DEBOUNCE_MS);
  doneEdit();
  assert.deepEqual(orders(), []);
  assert.equal(orderPayload(["a"], []), undefined);
  // the draft survived an empty list
  beginEdit();
  orderDraft.set(["a", "b"]);
  syncDraft();
  assert.deepEqual(orderDraft.get(), ["a", "b"]);
});

test("250 listed sessions give a payload of 200 names", () => {
  const names = Array.from({ length: 250 }, (_, i) => `s${String(i).padStart(3, "0")}`);
  const p = orderPayload([...names].reverse(), names.map((n) => sum(n)));
  assert.equal(p?.length, 200);
  assert.deepEqual(p?.slice(0, 2), ["s249", "s248"]);
});

test("orderPayload: draft names that are listed, then listed names missing from the draft by name; no duplicates", () => {
  assert.deepEqual(orderPayload(["c", "gone", "a", "a"], [sum("a"), sum("b"), sum("c"), sum("d")]), ["c", "a", "b", "d"]);
});

test("syncDraft: a vanished session is dropped, a new one appended by name, nothing is sent", () => {
  list("a", "b", "c");
  beginEdit();
  moveSession("c", -1);
  list("a", "c", "z", "d");
  syncDraft();
  assert.deepEqual(orderDraft.get(), ["a", "c", "d", "z"]);
  mock.timers.tick(ORDER_DEBOUNCE_MS);
  assert.equal(orders().length, 1, "only the move's own send");
  assert.deepEqual(orders()[0], ["a", "c", "d", "z"], "the payload follows the list at send time");
});

test("resetOrder sends [] at once (not debounced) and the draft becomes the automatic order", () => {
  applyServerMsg({ t: "list", sessions: [sum("a"), sum("b", 3), sum("c")] });
  push(["c", "a", "b"]);
  beginEdit();
  resetOrder();
  assert.deepEqual(orders(), [[]]);
  assert.deepEqual(orderDraft.get(), ["b", "a", "c"]);
  assert.equal(orderStatus.get().kind, "saving");
  mock.timers.tick(ORDER_DEBOUNCE_MS * 2);
  assert.equal(orders().length, 1);
});

test("resetOrder with no stored order sends nothing (the server would answer nothing) and says saved", () => {
  list("a", "b");
  beginEdit();
  resetOrder();
  assert.deepEqual(orders(), []);
  assert.deepEqual(orderStatus.get(), { kind: "saved", text: "Saved" });
});

test("status: saving -> the matching push says saved and the shown order follows", () => {
  list("a", "b");
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  assert.equal(orderStatus.get().kind, "saving");
  push(["b", "a"]);
  assert.deepEqual(orderStatus.get(), { kind: "saved", text: "Saved" });
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  mock.timers.tick(ORDER_SAFETY_MS * 2);
  assert.equal(orderStatus.get().kind, "saved", "the safety timer was stopped");
});

test("a push that is not the answer to ours (another device) leaves our pending order shown and awaited", () => {
  list("a", "b", "c");
  beginEdit();
  moveSession("c", -1);
  doneEdit();
  push(["b", "a", "c"]);
  assert.deepEqual(sessionOrder.get(), ["a", "c", "b"]);
  assert.equal(orderStatus.get().kind, "saving");
  push(["a", "c", "b"]);
  assert.equal(orderStatus.get().kind, "saved");
});

test("an error while an order is pending: the order status shows it, the shown order reverts, the draft is kept while editing; without a pending send it is not consumed", () => {
  list("a", "b");
  push(["a", "b"]);
  assert.equal(orderOnError("limit"), false);
  beginEdit();
  moveSession("b", -1);
  mock.timers.tick(ORDER_DEBOUNCE_MS);
  assert.equal(orderOnError("failed" as ErrorCode), true);
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Could not save the order (failed)." });
  assert.deepEqual(orderDraft.get(), ["b", "a"], "the draft is kept");
  doneEdit();
  assert.deepEqual(sessionOrder.get(), ["a", "b"], "the shown order is the confirmed one");
});

test("the 5 s safety timer and a socket drop give 'Not confirmed' and revert the shown order", () => {
  list("a", "b");
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  mock.timers.tick(ORDER_SAFETY_MS - 1);
  assert.equal(orderStatus.get().kind, "saving");
  mock.timers.tick(1);
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(sessionOrder.get(), []);

  beginEdit();
  moveSession("b", -1);
  doneEdit();
  setConnection("up");
  setConnection("down");
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Not confirmed" });
  assert.deepEqual(sessionOrder.get(), []);
});

test("send() false: 'Not connected.' with nothing pending (a later error is not ours)", () => {
  list("a", "b");
  online = false;
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Not connected." });
  assert.equal(orderOnError("failed"), false);
  assert.deepEqual(sessionOrder.get(), []);
});

test("the palette status line is never touched by any order flow", () => {
  const before = settingsStatus.get();
  list("a", "b");
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  applyServerMsg({ t: "error", code: "failed", ref: "settings:order" }); // an error while the order is pending is the order's (the server sends the keyed ref)
  assert.equal(orderStatus.get().kind, "error");
  beginEdit();
  moveSession("a", -1);
  doneEdit();
  push(["a", "b"]);
  orderOnReset(true);
  resetOrder();
  assert.deepEqual(settingsStatus.get(), before, "still idle: no Saved, no error from any order flow");
});

test("before the first settings push beginEdit and resetOrder do nothing and send nothing; after it they work", () => {
  resetOnLogout();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  list("a", "b");
  beginEdit();
  assert.equal(orderDraft.get(), undefined, "no edit mode while the saved order is unknown");
  assert.equal(moveSession("b", -1), undefined);
  resetOrder();
  mock.timers.tick(ORDER_DEBOUNCE_MS * 2);
  assert.deepEqual(sent, []);
  assert.deepEqual(orderStatus.get(), { kind: "idle" });
  orderOnPush(["b", "a"]);
  beginEdit();
  assert.deepEqual(orderDraft.get(), ["b", "a"]);
  resetOrder();
  assert.deepEqual(orders(), [[]]);
});

test("outside edit mode a push sets the shown order and settingsLoaded; an undefined order only marks loaded", () => {
  resetOnLogout();
  assert.equal(settingsLoaded.get(), false);
  orderOnPush(undefined);
  assert.equal(settingsLoaded.get(), true);
  assert.deepEqual(sessionOrder.get(), []);
  orderOnPush(["x", "y"]);
  assert.deepEqual(sessionOrder.get(), ["x", "y"]);
});

test("logout clears the draft, the order, the loaded flag, the timers and the status", () => {
  list("a", "b");
  push(["b", "a"]);
  beginEdit();
  moveSession("a", -1);
  resetOnLogout();
  assert.equal(orderDraft.get(), undefined);
  assert.deepEqual(sessionOrder.get(), []);
  assert.equal(settingsLoaded.get(), false);
  assert.deepEqual(orderStatus.get(), { kind: "idle" });
  setTransport({ send: (m) => { sent.push(m); return true; } });
  mock.timers.tick(ORDER_SAFETY_MS * 2);
  assert.deepEqual(orders(), [], "the debounce is gone");
});

test("no localStorage and no cookie access", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { get cookie() { touched++; return ""; }, set cookie(_v: string) { touched++; } } });
  try {
    list("a", "b");
    beginEdit();
    moveSession("b", -1);
    doneEdit();
    orderOnPush(["b", "a"]);
    resetOrder();
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "document");
  }
  assert.equal(touched, 0);
});
