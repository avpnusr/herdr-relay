import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { closeScroll, closeScrollFor, openScroll, parseHistoryRef, refreshScroll, scrollState } from "./scrollstate.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

beforeEach(() => resetOnLogout());
const answer = (pane: string, text = "hi", session = "a") => applyServerMsg({ t: "pane.history", session, pane, text, truncated: false });

test("parseHistoryRef reads history:<session>/<pane> and nothing else", () => {
  assert.deepEqual(parseHistoryRef("history:default/w1:p2"), { session: "default", pane: "w1:p2" });
  assert.deepEqual(parseHistoryRef("history:webui-test-1/wA:pB"), { session: "webui-test-1", pane: "wA:pB" });
  for (const r of [
    "history", "history:", "history:w1:p2", "history:default/", "history:/w1:p2", "history:-x/w1:p2", "history:../w1:p2", "history:a/b/w1:p2",
    "history:default/-x", "history:default/../x", "history:default/w1:p2;rm", "term:default/w1:p2", "7", undefined,
  ]) assert.equal(parseHistoryRef(r), undefined, String(r));
});

test("openScroll asks for the coloured history once (a second open of the same pane asks nothing)", () => {
  const sent: ClientMsg[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  openScroll("a", "w1:p1", "i1");
  openScroll("a", "w1:p1", "i1");
  assert.deepEqual(sent, [{ t: "pane.history", session: "a", pane: "w1:p1", instance: "i1", ansi: true }]);
  assert.equal(scrollState.get()?.loading, true);
});

test("only the answer for the pending (session, pane) is taken; others are dropped", () => {
  setTransport({ send: () => true });
  openScroll("a", "w1:p1", "i1");
  answer("w1:p2");
  answer("w1:p1", "other session", "b");
  assert.equal(scrollState.get()?.text, undefined);
  assert.equal(scrollState.get()?.loading, true);
  answer("w1:p1", "hello");
  const s = scrollState.get();
  assert.deepEqual([s?.text, s?.loading, s?.rev], ["hello", false, 1]);
  answer("w1:p1", "late duplicate");
  assert.equal(scrollState.get()?.text, "hello", "no request pending: a late answer is dropped");
});

test("refreshScroll asks again and keeps the old text until the answer; a request in flight is not doubled", () => {
  const sent: ClientMsg[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  openScroll("a", "w1:p1", "i1");
  answer("w1:p1", "one");
  refreshScroll("i1");
  refreshScroll("i1");
  assert.equal(sent.length, 2);
  assert.equal(scrollState.get()?.text, "one");
  answer("w1:p1", "two");
  assert.deepEqual([scrollState.get()?.text, scrollState.get()?.rev], ["two", 2]);
});

test("a history:<s>/<p> error for the pending pane shows, for another pane it is ignored, and it never becomes a page error", () => {
  setTransport({ send: () => true });
  openScroll("a", "w1:p1", "i1");
  applyServerMsg({ t: "error", code: "busy", ref: "history:a/w1:p2" });
  assert.equal(scrollState.get()?.error, undefined);
  applyServerMsg({ t: "error", code: "limit", ref: "history:a/w1:p1" });
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], ["limit", false]);
  assert.equal(lastError.get(), undefined);
  applyServerMsg({ t: "error", code: "busy", ref: "history:w1:p1" }); // the old ref format
  assert.equal(lastError.get(), undefined);
});

test("offline: an error at once, not an endless spinner; losing the connection ends a pending request", () => {
  setTransport(undefined);
  openScroll("a", "w1:p1", "i1");
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], ["failed", false]);
  closeScroll();
  setTransport({ send: () => true });
  setConnection("up");
  openScroll("a", "w1:p1", "i1");
  setConnection("down");
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], ["failed", false]);
});

test("closeScrollFor closes only the pane that opened it; logout drops the text", () => {
  setTransport({ send: () => true });
  openScroll("a", "w1:p1", "i1");
  answer("w1:p1", "secret pane text");
  closeScrollFor("a", "w1:p2");
  closeScrollFor("b", "w1:p1");
  assert.equal(scrollState.get()?.text, "secret pane text");
  closeScrollFor("a", "w1:p1");
  assert.equal(scrollState.get(), undefined);
  openScroll("a", "w1:p1", "i1");
  answer("w1:p1", "secret pane text");
  resetOnLogout();
  assert.equal(scrollState.get(), undefined);
});
