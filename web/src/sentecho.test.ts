import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ThreadEntry } from "../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { applyServerMsg, resetOnLogout, setTransport, wantTree } from "./store.ts";
import { orderOnPush } from "./sessionorder.ts";
import { openComposer, sendPrompt, setDraft } from "./composer.ts";
import { threadKey, threads } from "./threadstore.ts";
import { echoVersion, echoesFor, ECHO_TTL_MS, noteSent, resetEchoes } from "./sentecho.ts";

const S = "webui-test-1";
const S2 = "webui-test-2";
const P = "w1:p1";
const P2 = "w1:p2";
const you = (at: number, text: string, truncated?: true): ThreadEntry => ({ k: "you", at, text, ...(truncated ? { truncated: true as const } : {}) });
const setThread = (entries: ThreadEntry[], pane = P, session = S): void => {
  const key = threadKey(session, pane);
  const next = new Map(threads.get());
  next.set(key, { key, status: "ok", entries, more: false, version: "v1" });
  threads.set(next);
};

beforeEach(() => { resetOnLogout(); threads.set(new Map()); resetEchoes(); });

test("shown: an echo is kept with its text, sentAt, afterAt (now - 30_000 without a thread) and queued; echoVersion bumps", () => {
  const v = echoVersion.get();
  noteSent(S, P, "hello", false, 1000);
  assert.deepEqual(echoesFor(S, P, [], 1000), [{ text: "hello", sentAt: 1000, afterAt: -29_000, queued: false }]);
  assert.equal(echoVersion.get(), v + 1);
});

test("afterAt is the at of the last held thread entry of that pane", () => {
  setThread([you(100, "a"), you(200, "b")]);
  noteSent(S, P, "hello", true, 1000);
  assert.equal(echoesFor(S, P, [], 1000)[0]?.afterAt, 200);
  assert.equal(echoesFor(S, P, [], 1000)[0]?.queued, true);
});

test("removed by a later equal entry (same normalised text, at > afterAt)", () => {
  setThread([you(500, "old")]);
  noteSent(S, P, "  hello  ", false, 1000);
  assert.deepEqual(echoesFor(S, P, [you(600, "hello")], 1000), []);
});

test("NOT removed by an older or equal-at entry", () => {
  setThread([you(500, "old")]);
  noteSent(S, P, "hello", false, 1000);
  assert.equal(echoesFor(S, P, [you(400, "hello")], 1000).length, 1);
  assert.equal(echoesFor(S, P, [you(500, "hello")], 1000).length, 1);
});

test("two equal sends and one entry leave one echo (the newer one), pure: nothing mutated", () => {
  noteSent(S, P, "hi", false, 1000);
  noteSent(S, P, "hi", false, 1100);
  const entries = [you(1200, "hi")];
  assert.deepEqual(echoesFor(S, P, entries, 1200), [{ text: "hi", sentAt: 1100, afterAt: -28_900, queued: false }]);
  assert.equal(echoesFor(S, P, entries, 1200).length, 1, "a second call gives the same answer");
  assert.equal(echoesFor(S, P, [], 1200).length, 2, "the stored echoes were not mutated");
});

test("TTL: older than the TTL is dropped, at the TTL it is still shown", () => {
  noteSent(S, P, "hello", false, 1000);
  assert.equal(echoesFor(S, P, [], 1000 + ECHO_TTL_MS).length, 1);
  assert.deepEqual(echoesFor(S, P, [], 1000 + ECHO_TTL_MS + 1), []);
});

test("truncated entry removes an echo that starts with its text; a different prefix does not", () => {
  noteSent(S, P, "hello world", false, 1000);
  assert.equal(echoesFor(S, P, [you(1500, "world", true)], 1500).length, 1);
  assert.equal(echoesFor(S, P, [you(1500, "hello", true)], 1500).length, 0);
});

test("other pane untouched", () => {
  noteSent(S, P, "hello", false, 1000);
  noteSent(S, P2, "hello", false, 1000);
  assert.deepEqual(echoesFor(S, P, [you(1500, "hello")], 1500), []);
  assert.equal(echoesFor(S, P2, [], 1500).length, 1);
  assert.equal(echoesFor(S2, P, [], 1500).length, 0);
  resetEchoes();
});

test("resetEchoes clears every echo and bumps echoVersion", () => {
  noteSent(S, P, "hello", false, 1000);
  const v = echoVersion.get();
  resetEchoes();
  assert.deepEqual(echoesFor(S, P, [], 1000), []);
  assert.equal(echoVersion.get(), v + 1);
});

test("a delivered prompt produces an echo (queued when the pane is working)", () => {
  resetOnLogout();
  threads.set(new Map());
  setTransport({ send: () => true });
  wantTree(S);
  applyServerMsg({
    t: "tree",
    tree: {
      name: S, instance: "i1", workspaces: [],
      panes: { [P]: { paneId: P, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "working", gen: "aaaaaaaa" } },
    },
  } as ServerMsg);
  orderOnPush(undefined);
  openComposer(S, P);
  setDraft(S, P, "  hello there  ");
  sendPrompt(S, P);
  applyServerMsg({ t: "prompt.result", session: S, pane: P } as ServerMsg);
  const es = echoesFor(S, P, []);
  assert.equal(es.length, 1);
  assert.equal(es[0]?.text, "  hello there  ");
  assert.equal(es[0]?.queued, true);
  resetOnLogout();
});

test("[lc74-fx1] no echo for a pi command (text starts with /); echoVersion does not bump", () => {
  const v = echoVersion.get();
  noteSent(S, P, "/model", false, 1000);
  noteSent(S, P, "/compact now", true, 1000);
  assert.deepEqual(echoesFor(S, P, [], 1000), []);
  assert.equal(echoVersion.get(), v, "no bump without an echo");
  noteSent(S, P, "normal", false, 1000);
  assert.equal(echoesFor(S, P, [], 1000).length, 1, "a normal prompt still echoes");
});

test("[lc74-fx1] without a held thread afterAt is now - 30_000: an old identical message cannot remove a new echo at once", () => {
  const now = 1_000_000;
  noteSent(S, P, "continue", false, now);
  assert.equal(echoesFor(S, P, [], now)[0]?.afterAt, now - 30_000);
  assert.equal(echoesFor(S, P, [you(now - 31_000, "continue")], now).length, 1, "an old message does not remove it");
  assert.deepEqual(echoesFor(S, P, [you(now - 29_000, "continue")], now), [], "a newer message removes it");
});
