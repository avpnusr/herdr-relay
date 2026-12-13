import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { closeScroll, closeScrollFor, openScroll, parseConversationRef, parseHistoryRef, refreshScroll, scrollState, setScrollView } from "./scrollstate.ts";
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

// --- deep history [lc44]: the Conversation view ---
const conv = (pane: string, text = "talk", version = "v1", session = "a") => applyServerMsg({ t: "pane.conversation", session, pane, text, truncated: false, version });
const same = (pane: string, version = "v2", session = "a") => applyServerMsg({ t: "pane.conversation", session, pane, same: true, version });
const capture = () => { const sent: ClientMsg[] = []; setTransport({ send: (m) => { sent.push(m); return true; } }); return sent; };

test("parseConversationRef reads conversation:<session>/<pane> and shares the rules of the history one", () => {
  assert.deepEqual(parseConversationRef("conversation:default/w1:p2"), { session: "default", pane: "w1:p2" });
  for (const r of ["conversation", "conversation:", "conversation:w1:p2", "conversation:-x/w1:p2", "conversation:a/b/w1:p2", "conversation:a/../x", "history:a/w1:p2", undefined]) assert.equal(parseConversationRef(r), undefined, String(r));
  assert.equal(parseHistoryRef("conversation:a/w1:p2"), undefined);
});

test("openScroll defaults to the screen view; the conversation view sends exactly pane.conversation without a version", () => {
  const sent = capture();
  openScroll("a", "w1:p1", "i1");
  assert.equal(scrollState.get()?.view, "screen");
  closeScroll();
  openScroll("a", "w1:p1", "i1", "conversation");
  assert.deepEqual(sent[1], { t: "pane.conversation", session: "a", pane: "w1:p1", instance: "i1" });
  assert.equal(scrollState.get()?.view, "conversation");
});

test("a conversation text reply stores text, truncated and version and bumps rev; a refresh sends the version", () => {
  const sent = capture();
  openScroll("a", "w1:p1", "i1", "conversation");
  applyServerMsg({ t: "pane.conversation", session: "a", pane: "w1:p1", text: "talk", truncated: true, version: "v1" });
  const s = scrollState.get();
  assert.deepEqual([s?.text, s?.truncated, s?.version, s?.rev, s?.loading], ["talk", true, "v1", 1, false]);
  refreshScroll("i1");
  assert.deepEqual(sent[1], { t: "pane.conversation", session: "a", pane: "w1:p1", instance: "i1", version: "v1" });
});

test("a `same` reply keeps text, truncated and rev, takes the new version and ends loading", () => {
  capture();
  openScroll("a", "w1:p1", "i1", "conversation");
  conv("w1:p1", "talk", "v1");
  refreshScroll("i1");
  same("w1:p1", "v2");
  const s = scrollState.get();
  assert.deepEqual([s?.text, s?.rev, s?.version, s?.loading], ["talk", 1, "v2", false]);
  same("w1:p1", "v3"); // nothing pending: dropped
  assert.equal(scrollState.get()?.version, "v2");
});

test("a reply of the other view is dropped, in both directions", () => {
  capture();
  openScroll("a", "w1:p1", "i1", "conversation");
  answer("w1:p1", "screen text");
  assert.deepEqual([scrollState.get()?.text, scrollState.get()?.loading], [undefined, true]);
  closeScroll();
  openScroll("a", "w1:p1", "i1");
  conv("w1:p1");
  same("w1:p1");
  assert.deepEqual([scrollState.get()?.text, scrollState.get()?.version, scrollState.get()?.loading], [undefined, undefined, true]);
});

test("setScrollView clears text, note and version, asks, and the late reply of the old view is dropped", () => {
  const sent = capture();
  setScrollView("conversation", "i1"); // nothing open: nothing happens
  assert.equal(sent.length, 0);
  openScroll("a", "w1:p1", "i1");
  setScrollView("screen", "i1"); // unchanged
  assert.equal(sent.length, 1);
  const openedAt = scrollState.get()?.openedAt;
  setScrollView("conversation", "i1"); // the screen request is still in flight
  assert.deepEqual(sent[1], { t: "pane.conversation", session: "a", pane: "w1:p1", instance: "i1" });
  answer("w1:p1", "late screen reply");
  let s = scrollState.get();
  assert.deepEqual([s?.view, s?.text, s?.loading, s?.openedAt], ["conversation", undefined, true, openedAt]);
  conv("w1:p1", "talk", "v1");
  setScrollView("screen", "i1");
  s = scrollState.get();
  assert.deepEqual([s?.view, s?.text, s?.version, s?.truncated, s?.rev, s?.error, s?.note, s?.loading], ["screen", undefined, undefined, false, 1, undefined, undefined, true]);
  assert.deepEqual(sent[2], { t: "pane.history", session: "a", pane: "w1:p1", instance: "i1", ansi: true });
  conv("w1:p1", "late conversation reply");
  assert.equal(scrollState.get()?.text, undefined);
});

test("the note of a history reply is stored and cleared by a reply without it", () => {
  capture();
  openScroll("a", "w1:p1", "i1");
  applyServerMsg({ t: "pane.history", session: "a", pane: "w1:p1", text: "plain", truncated: false, note: "text" });
  assert.equal(scrollState.get()?.note, "text");
  refreshScroll("i1");
  answer("w1:p1", "coloured");
  assert.equal(scrollState.get()?.note, undefined);
});

test("a conversation:<s>/<p> error (also no_conversation) shows for the pending pane and view; others are ignored and never a page error", () => {
  capture();
  openScroll("a", "w1:p1", "i1", "conversation");
  applyServerMsg({ t: "error", code: "no_conversation", ref: "conversation:a/w1:p2" });
  applyServerMsg({ t: "error", code: "no_conversation", ref: "history:a/w1:p1" }); // the wrong view
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], [undefined, true]);
  applyServerMsg({ t: "error", code: "no_conversation", ref: "conversation:a/w1:p1" });
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], ["no_conversation", false]);
  closeScroll();
  openScroll("a", "w1:p1", "i1");
  applyServerMsg({ t: "error", code: "failed", ref: "conversation:a/w1:p1" }); // the screen view ignores it
  assert.deepEqual([scrollState.get()?.error, scrollState.get()?.loading], [undefined, true]);
  assert.equal(lastError.get(), undefined);
});
