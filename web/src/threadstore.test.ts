import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { threadFrame, threadPageFrame, type ThreadEntry } from "../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { containersStatus } from "./containers.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection } from "./store.ts";
import { holdThread, loadOlder, THREAD_POLL_MS, threadKey, threadOf, threads } from "./threadstore.ts";
import { THREAD_HELD_MAX } from "./threadmerge.ts";
import { asks, putTree, rig, setup, setVisible, teardown } from "./teampolltest.ts";

const S = "s1";
const P = "w1:p1";
const E = (n: number): ThreadEntry => ({ k: "assistant", at: n, text: `t${n}` });
const frame = (entries: ThreadEntry[], version = "v1", pane = P, session = S, more = false): void =>
  applyServerMsg(threadFrame(session, pane, { entries, more, version }) as ServerMsg);
const same = (version = "v1"): void => applyServerMsg(threadFrame(S, P, { same: true, version }) as ServerMsg);
const fail = (code: string, ref?: string): void => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) } as ServerMsg);
const cur = () => threadOf(threads.get(), S, P);
const tick = (n = 1): void => mock.timers.tick(THREAD_POLL_MS * n);

beforeEach(() => { setup(); putTree(S, P, "pi"); });
afterEach(teardown);

test("hold asks once with the tree's instance; the state is loading until the answer", () => {
  holdThread(S, P);
  assert.deepEqual(rig.sent, [{ t: "pane.thread", session: S, pane: P, instance: "inst-1" }]);
  assert.equal(cur()?.status, "loading");
  frame([E(1)]);
  assert.deepEqual([cur()?.status, cur()?.entries, cur()?.version], ["ok", [E(1)], "v1"]);
});

test("no ask for a non-pi pane, a container session or an unknown tree: state none, nothing sent", () => {
  putTree(S, "w1:p2", "claude");
  holdThread(S, "w1:p2");
  assert.equal(threadOf(threads.get(), S, "w1:p2")?.status, "none");
  holdThread("nope", P);
  assert.equal(threadOf(threads.get(), "nope", P)?.status, "none");
  putTree("c1", P, "pi");
  containersStatus.set({ enabled: true, ok: true, containerSessions: ["c1"] });
  holdThread("c1", P);
  assert.equal(threadOf(threads.get(), "c1", P)?.status, "none");
  putTree("e1", P, "pi", "");
  holdThread("e1", P);
  assert.equal(threadOf(threads.get(), "e1", P)?.status, "none");
  assert.equal(asks("pane.thread"), 0);
});

test("single start site: three users cause ONE ask and ONE timer; two releases keep polling, the last clears and stops", () => {
  const started = mock.method(globalThis, "setInterval");
  const stopped = mock.method(globalThis, "clearInterval");
  const a = holdThread(S, P); const b = holdThread(S, P); const c = holdThread(S, P);
  assert.equal(started.mock.callCount(), 1, "ONE timer for three users");
  assert.equal(asks("pane.thread"), 1);
  frame([E(1)]);
  tick();
  assert.equal(asks("pane.thread"), 2, "three users, one timer: one ask per period");
  frame([E(1)]);
  a(); a(); // the disposer counts once
  b();
  tick();
  assert.equal(asks("pane.thread"), 3, "one user is left");
  frame([E(1)]);
  c();
  assert.equal(stopped.mock.callCount(), 1, "the last release stops the timer");
  assert.equal(cur(), undefined, "the last release clears the key");
  tick(3);
  assert.equal(asks("pane.thread"), 3, "no tick after the last release");
});

test("a user of an answered key reuses it; a user of an unanswered key asks again", () => {
  holdThread(S, P);
  frame([E(1)]);
  holdThread(S, P);
  assert.equal(asks("pane.thread"), 1);
  const q = "w1:p3";
  putTree(S, q, "pi");
  holdThread(S, q);
  holdThread(S, q); // still loading but in flight: nothing more is sent
  assert.equal(asks("pane.thread"), 2);
});

test("ticks every 2 s; paused while hidden; hidden -> visible asks at once; an unanswered ask blocks the next tick", () => {
  holdThread(S, P);
  tick();
  assert.equal(asks("pane.thread"), 1, "the first ask is unanswered: the tick sends nothing");
  frame([E(1)]);
  tick();
  assert.equal(asks("pane.thread"), 2);
  frame([E(1)]);
  rig.visible = false;
  tick(3);
  assert.equal(asks("pane.thread"), 2, "paused while hidden");
  setVisible(true);
  assert.equal(asks("pane.thread"), 3, "visible again: at once");
});

test("version is sent after the first answer; same keeps the entries (same array) and status ok", () => {
  holdThread(S, P);
  frame([E(1), E(2)], "v7");
  const before = cur()!.entries;
  tick();
  assert.deepEqual(rig.sent[1], { t: "pane.thread", session: S, pane: P, instance: "inst-1", version: "v7" });
  same("v7");
  assert.equal(cur()!.entries, before);
  assert.equal(cur()!.status, "ok");
});

test("late frames (another pane, another session, an unheld key) are ignored", () => {
  holdThread(S, P);
  frame([E(1)], "v1", "w1:p9");
  frame([E(1)], "v1", P, "other");
  assert.equal(cur()?.status, "loading");
  assert.equal(threadOf(threads.get(), S, "w1:p9"), undefined);
  assert.equal(threads.get().size, 1);
});

test("defensive validation: entries not an array, garbage items, 80 entries keep the last 60", () => {
  holdThread(S, P);
  applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: "x", more: false, version: "v1" } as never);
  applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: [E(1)], more: "no", version: "v1" } as never);
  applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: [E(1)], more: false, version: "" } as never);
  applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: [E(1)], more: false, version: "v".repeat(65) } as never);
  assert.equal(cur()?.status, "loading", "all four are ignored");
  frame([{ k: "x" }, null, { ...E(2), extra: 1 }, E(3), "str"] as never);
  assert.deepEqual(cur()?.entries, [E(3)]);
  frame(Array.from({ length: 80 }, (_, i) => E(i)));
  assert.equal(cur()!.entries.length, 60);
  assert.equal(cur()!.entries[0]!.at, 20);
  assert.equal(cur()!.entries[59]!.at, 79);
});

test("errors never reach lastError: bare ends every loading key, thread:<s>/<p> only that key", () => {
  putTree(S, "w1:p2", "pi");
  holdThread(S, P); holdThread(S, "w1:p2");
  fail("limit", `thread:${S}/w1:p2`);
  assert.deepEqual([cur()?.status, threadOf(threads.get(), S, "w1:p2")?.status], ["loading", "none"]);
  fail("failed", "thread:other/w1:p1");
  assert.equal(cur()?.status, "loading", "another key is untouched");
  fail("bad_request", "thread");
  assert.equal(cur()?.status, "none");
  assert.equal(lastError.get(), undefined);
});

test("no_conversation clears the entries; limit and failed keep the data", () => {
  holdThread(S, P);
  frame([E(1)]);
  fail("limit", `thread:${S}/${P}`);
  fail("failed", `thread:${S}/${P}`);
  assert.deepEqual([cur()?.status, cur()?.entries], ["ok", [E(1)]]);
  fail("no_conversation", `thread:${S}/${P}`);
  assert.deepEqual([cur()?.status, cur()?.entries, cur()?.version], ["none", [], undefined]);
  assert.equal(lastError.get(), undefined);
});

test("down ends the asks and keeps the data; a reconnect asks a held key again at once; reset clears everything", () => {
  holdThread(S, P);
  frame([E(1)]);
  tick();
  setConnection("down");
  assert.deepEqual([cur()?.status, cur()?.entries], ["ok", [E(1)]]);
  setConnection("up");
  assert.equal(asks("pane.thread"), 3, "the unanswered ask died with the socket: a new one goes out at once");
  resetOnLogout();
  assert.equal(threads.get().size, 0);
  setConnection("up");
  tick(3);
  assert.equal(asks("pane.thread"), 3, "reset stopped every timer and user");
});

test("LRU: five distinct keys keep four", () => {
  for (let i = 1; i <= 5; i++) { putTree(S, `w1:p${i}`, "pi"); holdThread(S, `w1:p${i}`); }
  assert.equal(threads.get().size, 4);
  assert.equal(threads.get().has(threadKey(S, "w1:p1")), false);
  assert.equal(threads.get().has(threadKey(S, "w1:p5")), true);
});

// --- lc74: load earlier messages (pane.thread.page) -------------------------------------------

const ats = (e: readonly ThreadEntry[]) => e.map((x) => x.at);
const range = (from: number, to: number): ThreadEntry[] => Array.from({ length: to - from + 1 }, (_, i) => E(from + i));
const pageF = (before: number, entries: ThreadEntry[], more = false, pane = P, session = S): void =>
  applyServerMsg(threadPageFrame(session, pane, before, { entries, more }) as ServerMsg);

test("[lc74] merge keeps older entries while the window slides; more follows the rule", () => {
  holdThread(S, P);
  frame(range(1, 60), "v1", P, S, false);
  frame(range(4, 63), "v2", P, S, true);
  const c = cur()!;
  assert.deepEqual(ats(c.entries).slice(0, 4), [1, 2, 3, 4]);
  assert.deepEqual(ats(c.entries).slice(-4), [60, 61, 62, 63]);
  assert.equal(c.entries.length, 63, "overlap merged, no duplicate, none lost");
  assert.equal(c.version, "v2");
  assert.equal(c.more, false, "older entries kept -> cur.more (false), not m.more");
});

test("[lc74] no overlap replaces the held window and more is the server's raw.more", () => {
  holdThread(S, P);
  frame(range(1, 60), "v1", P, S, false);
  frame(range(100, 159), "v2", P, S, false);
  let c = cur()!;
  assert.deepEqual([c.entries.length, c.entries[0]!.at, c.entries[59]!.at], [60, 100, 159]);
  assert.equal(c.more, false, "replaced -> raw.more (false)");
  frame(range(200, 259), "v3", P, S, true);
  c = cur()!;
  assert.deepEqual([c.entries[0]!.at, c.entries[59]!.at, c.more], [200, 259, true], "replaced -> raw.more (true)");
});

test("[lc74] cap 600: sliding windows stay at 600 (the last 600) and more is true; loadOlder sends nothing", () => {
  holdThread(S, P);
  frame(range(1, 60), "v0", P, S, true);
  for (let i = 1; i <= 181; i++) frame(range(1 + 3 * i, 60 + 3 * i), `v${i}`, P, S, false);
  const c = cur()!;
  assert.equal(c.entries.length, THREAD_HELD_MAX);
  assert.deepEqual([c.entries[0]!.at, c.entries[599]!.at], [4, 603]);
  assert.equal(c.more, true, "600 entries -> more true");
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "600 entries: nothing older to load");
});

test("[lc74] loadOlder sends before/skip (two held entries share the oldest at) and sets older loading", () => {
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "not held: nothing sent");
  holdThread(S, P);
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "still loading: nothing sent");
  frame([{ k: "you", at: 50, text: "a" }, { k: "assistant", at: 50, text: "b" }, E(100)], "v1", P, S, true);
  loadOlder(S, P);
  assert.deepEqual(rig.sent.at(-1), { t: "pane.thread.page", session: S, pane: P, instance: "inst-1", before: 50, skip: 2 });
  assert.equal(cur()?.older, "loading");
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 1, "already loading: no second ask");
});

test("[lc74] loadOlder guards: more false, empty entries, missing tree instance, send false -> failed", () => {
  holdThread(S, P);
  frame([E(1)], "v1", P, S, false);
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "more false");
  frame([], "v2", P, S, true);
  assert.deepEqual([cur()?.entries.length, cur()?.more], [0, true]);
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "empty entries");
  putTree(S, P, "pi", "");
  frame([E(10)], "v3", P, S, true);
  loadOlder(S, P);
  assert.equal(asks("pane.thread.page"), 0, "no tree instance");
  putTree(S, P, "pi");
  rig.up = false;
  loadOlder(S, P);
  assert.equal(cur()?.older, "failed", "send false -> failed");
  rig.up = true;
});

test("[lc74] loadOlder skip counts the held entries sharing the oldest at, capped at 256", () => {
  holdThread(S, P);
  frame(range(1000, 1059), "v1", P, S, true);
  loadOlder(S, P);
  assert.deepEqual(rig.sent.at(-1), { t: "pane.thread.page", session: S, pane: P, instance: "inst-1", before: 1000, skip: 1 });
  const sameAt = Array.from({ length: 60 }, () => ({ k: "assistant" as const, at: 999, text: "x" }));
  pageF(1000, sameAt, true);
  assert.equal(cur()?.entries[0]?.at, 999);
  for (let n = 2; n <= 5; n++) {
    loadOlder(S, P);
    assert.equal((rig.sent.at(-1) as { skip: number }).skip, 60 * (n - 1));
    pageF(999, sameAt, true);
  }
  loadOlder(S, P);
  assert.deepEqual(rig.sent.at(-1), { t: "pane.thread.page", session: S, pane: P, instance: "inst-1", before: 999, skip: 256 });
});

test("[lc74] page prepends the returned entries, drops older and keeps status/version", () => {
  holdThread(S, P);
  frame([E(100), E(101)], "v1", P, S, true);
  loadOlder(S, P);
  pageF(100, [E(90), E(95)], false);
  const c = cur()!;
  assert.deepEqual(ats(c.entries), [90, 95, 100, 101]);
  assert.equal(c.more, false);
  assert.equal("older" in c, false);
  assert.deepEqual([c.status, c.version], ["ok", "v1"]);
});

test("[lc74] page: room limits to the 600 cap and more becomes true when entries were cut", () => {
  holdThread(S, P);
  frame(range(1, 60), "v0", P, S, true);
  for (let i = 1; i <= 179; i++) frame(range(1 + 3 * i, 60 + 3 * i), `v${i}`, P, S, true);
  assert.equal(cur()?.entries.length, 597);
  frame([E(597), E(598)], "v180", P, S, true); // overlap of 1 -> 598 held
  assert.equal(cur()?.entries.length, 598);
  loadOlder(S, P);
  assert.deepEqual(rig.sent.at(-1), { t: "pane.thread.page", session: S, pane: P, instance: "inst-1", before: 1, skip: 1 });
  const five = Array.from({ length: 5 }, () => E(0)); // five entries, room is 2
  pageF(1, five, false);
  const c = cur()!;
  assert.equal(c.entries.length, THREAD_HELD_MAX);
  assert.deepEqual([c.entries[0]!.at, c.entries[2]!.at, c.entries[599]!.at], [0, 1, 598]);
  assert.equal(c.more, true, "page cut by the room -> more true");
  assert.equal("older" in c, false);
});

test("[lc74] page with room 0 prepends nothing and still clears older", () => {
  const key = threadKey(S, P);
  const entries = range(1, THREAD_HELD_MAX);
  threads.set(new Map([[key, { key, status: "ok", entries, more: true, version: "v1", older: "loading" }]]));
  holdThread(S, P);
  pageF(1, [E(0)], false);
  const c = cur()!;
  assert.equal(c.entries.length, THREAD_HELD_MAX);
  assert.deepEqual([c.entries[0]!.at, c.entries[599]!.at], [1, 600]);
  assert.equal("older" in c, false);
  assert.equal(c.more, true, "0 kept < 1 returned -> more true");
});

test("[lc74] stale page (head changed in the meantime) is ignored: entries kept, older dropped", () => {
  holdThread(S, P);
  frame([E(100), E(101)], "v1", P, S, true);
  loadOlder(S, P);
  assert.equal(cur()?.older, "loading");
  frame([E(95), E(100), E(101)], "v2", P, S, false); // replaced: head is now 95; older kept by the poll answer
  assert.equal(cur()?.older, "loading");
  pageF(100, [E(90)], false); // stale: before 100 != current head 95
  const c = cur()!;
  assert.deepEqual(ats(c.entries), [95, 100, 101]);
  assert.equal("older" in c, false);
  assert.equal(c.more, false, "the poll answer's raw.more stays");
});

test("[lc74] invalid page frames are ignored; a page with no load in flight is ignored", () => {
  holdThread(S, P);
  frame([E(100), E(101)], "v1", P, S, true);
  pageF(100, [E(90)], false); // older is not loading
  assert.deepEqual(ats(cur()!.entries), [100, 101]);
  loadOlder(S, P);
  applyServerMsg({ t: "pane.thread.page", session: S, pane: P, before: 100, entries: "x", more: false } as never);
  applyServerMsg({ t: "pane.thread.page", session: S, pane: P, before: 100, entries: [E(90)], more: "no" } as never);
  assert.deepEqual(ats(cur()!.entries), [100, 101]);
  assert.equal(cur()?.older, "loading", "invalid frames are ignored");
});

test("[lc74] page error keeps the conversation and never sets lastError; bare fails every loading older, specific one key; down fails loading older", () => {
  putTree(S, "w1:p2", "pi");
  holdThread(S, P); holdThread(S, "w1:p2");
  frame([E(100), E(101)], "v1", P, S, true);
  frame([E(100), E(101)], "v1", "w1:p2", S, true);
  loadOlder(S, P);
  loadOlder(S, "w1:p2");
  assert.deepEqual([cur()?.older, threadOf(threads.get(), S, "w1:p2")?.older], ["loading", "loading"]);
  fail("limit", `thread-page:${S}/${P}`);
  assert.deepEqual([cur()?.status, ats(cur()!.entries), cur()?.older], ["ok", [100, 101], "failed"]);
  assert.equal(threadOf(threads.get(), S, "w1:p2")?.older, "loading", "another key untouched");
  assert.equal(lastError.get(), undefined, "never the banner");
  fail("failed", "thread-page");
  assert.equal(threadOf(threads.get(), S, "w1:p2")?.older, "failed");
  assert.deepEqual([cur()?.status, ats(cur()!.entries), cur()?.older], ["ok", [100, 101], "failed"]);
  assert.equal(lastError.get(), undefined);
  fail("bad_request", `thread-page:${S}/w1:p9`);
  assert.equal(lastError.get(), undefined, "an unknown key is still not the banner");
  loadOlder(S, P);
  assert.equal(cur()?.older, "loading");
  setConnection("down");
  assert.deepEqual([cur()?.status, ats(cur()!.entries), cur()?.older], ["ok", [100, 101], "failed"]);
  assert.equal(lastError.get(), undefined);
});

test("[lc74] a poll answer, a same answer and a re-ask keep older", () => {
  holdThread(S, P);
  frame([E(100), E(101)], "v1", P, S, true);
  loadOlder(S, P);
  fail("limit", `thread-page:${S}/${P}`);
  assert.equal(cur()?.older, "failed");
  frame([E(100), E(101), E(102)], "v2", P, S, true);
  assert.equal(cur()?.older, "failed", "a poll answer keeps older");
  tick();
  same("v2");
  assert.equal(cur()?.older, "failed", "a same answer keeps older");
  const key = threadKey(S, P);
  threads.set(new Map([[key, { key, status: "none", entries: [E(100)], more: true, version: "v2", older: "failed" }]]));
  setConnection("down");
  setConnection("up");
  assert.deepEqual([cur()?.status, cur()?.older], ["loading", "failed"], "a re-ask keeps older");
});

// --- lc74-t7: used / home markers --------------------------------------------------------------

const USED = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
const HOME = { provider: "radius", model: "glm-5.3-flash", at: 5 };
const rawFull = (over: Record<string, unknown> = {}): void =>
  applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: [E(1)], more: false, version: "v1", ...over } as ServerMsg);

test("[lc74] full answer validates and stores used/home; absent removes them; same, page and re-ask keep them", () => {
  holdThread(S, P);
  rawFull({ used: USED, home: HOME });
  assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME]);
  same("v1");
  assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME], "same keeps them");
  rawFull({ entries: [E(100), E(101)], more: true, version: "v2", used: USED, home: HOME });
  assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME]);
  loadOlder(S, P);
  pageF(100, [E(90)], false);
  assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME], "page answer keeps them");
  rawFull({ entries: [E(200)], more: false, version: "v3" });
  assert.equal("used" in cur()!, false, "absent = removed");
  assert.equal("home" in cur()!, false, "absent = removed");
  const key = threadKey(S, P);
  threads.set(new Map([[key, { key, status: "none", entries: [E(1)], more: true, version: "v3", used: USED, home: HOME }]]));
  setConnection("down");
  setConnection("up");
  assert.deepEqual([cur()?.status, cur()?.used, cur()?.home], ["loading", USED, HOME], "re-ask keeps them");
});

test("[lc74] client re-validates markers: hostile values are absent and remove the old ones", () => {
  holdThread(S, P);
  const invalid: Array<[string, Record<string, unknown>]> = [
    ["provider with space", { used: { provider: "Bad Provider", model: "glm-5.3" } }],
    ["provider too long", { used: { provider: "a".repeat(41), model: "glm-5.3" } }],
    ["model 500 chars", { used: { provider: "radius", model: "x".repeat(500) } }],
    ["model bad char", { used: { provider: "radius", model: "bad model" } }],
    ["used string", { used: "claude-bridge/claude-sonnet-5-5" }],
    ["used array", { used: [] }],
    ["used prototype only", { used: JSON.parse('{"__proto__":{"provider":"radius","model":"glm-5.3"}}') }],
    ["home missing at", { home: { provider: "radius", model: "glm-5.3" } }],
    ["home negative at", { home: { provider: "radius", model: "glm-5.3", at: -1 } }],
    ["home string at", { home: { provider: "radius", model: "glm-5.3", at: "5" } }],
    ["home bad provider", { home: { provider: "Bad Provider", model: "glm-5.3", at: 5 } }],
    ["home 500-char model", { home: { provider: "radius", model: "x".repeat(500), at: 5 } }],
    ["home null", { home: null }],
    ["home prototype only", { home: JSON.parse('{"__proto__":{"provider":"radius","model":"glm-5.3","at":5}}') }],
  ];
  for (const [name, over] of invalid) {
    rawFull({ used: USED, home: HOME, version: "v1" });
    assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME], `${name}: precondition`);
    rawFull({ version: "v2", ...over });
    assert.equal("used" in cur()!, false, `${name}: used absent`);
    assert.equal("home" in cur()!, false, `${name}: home absent`);
  }
  rawFull({ version: "v3", used: { ...USED, extra: "LEAK" }, home: { ...HOME, extra: "LEAK" } });
  assert.deepEqual([cur()?.used, cur()?.home], [USED, HOME]);
  assert.equal(JSON.stringify([cur()?.used, cur()?.home]).includes("LEAK"), false);
  assert.deepEqual([Object.keys(cur()!.used!).sort(), Object.keys(cur()!.home!).sort()], [["model", "provider"], ["at", "model", "provider"]]);
});

// --- lc74-fx1 ---------------------------------------------------------------------------------

test("[lc74-fx1] a re-ask from none with no entries keeps none (no loading flicker), still asks; an answer with entries shows them", () => {
  putTree(S, P, "claude"); // non-pi: ask sets none and sends nothing
  holdThread(S, P);
  assert.equal(cur()?.status, "none");
  assert.equal(asks("pane.thread"), 0);
  putTree(S, P, "pi");
  tick();
  assert.equal(asks("pane.thread"), 1, "the tick still sends the ask");
  assert.equal(cur()?.status, "none", "no loading flicker while none has no entries");
  frame([E(1)], "v1", P, S, false);
  assert.deepEqual([cur()?.status, cur()?.entries], ["ok", [E(1)]], "an answer with entries then shows them");
});

test("[lc130-f4] the failure words are put back on their failed replies; anything else in `failures` is ignored", () => {
  const bad: ThreadEntry = { k: "assistant", at: 2, text: "", error: true };
  holdThread(S, P);
  applyServerMsg(threadFrame(S, P, { entries: [E(1), { ...bad, why: "offline" }, { ...bad, at: 3 }], more: false, version: "v1" }) as ServerMsg);
  assert.deepEqual(cur()?.entries, [E(1), { ...bad, why: "offline" }, { ...bad, at: 3 }]);
  for (const failures of ["x", [null, 7, { at: 1, why: "offline" }, { at: 3, why: "a <b>provider</b> text" }, { at: "3", why: "offline" }]]) {
    applyServerMsg({ t: "pane.thread", session: S, pane: P, entries: [E(1), { ...bad, at: 3 }], more: false, version: String(Math.random()), failures } as unknown as ServerMsg);
    assert.deepEqual(cur()?.entries.slice(-2), [E(1), { ...bad, at: 3 }], JSON.stringify(failures)); // at 1 is a good reply: it gets no word
  }
});
