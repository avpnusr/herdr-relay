import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { Idea } from "../../src/shared/ideas.ts";
import { applyServerMsg, replayHooks, resetOnLogout, setConnection, setTransport, wantedSubs } from "./store.ts";
import {
  addIdea, chipCounts, dropIdea, followIdeas, ideaLists, ideaStateText, ideaStatus, setIdeaMeta, setIdeaNote, setIdeaStatus, setIdeaText, type FollowEnv,
} from "./ideas.ts";

const sent: ClientMsg[] = [];
let online = true;
const idea = (id: string, status: Idea["status"] = "open", over: Partial<Idea> = {}): Idea => ({ id, kind: "idea", text: `text ${id}`, status, by: "web", createdAt: 1, updatedAt: 1, ...over });
const push = (session: string, items: Idea[] = [], state: "ok" | "too_large" = "ok") => applyServerMsg({ t: "ideas", session, items, doneTotal: 0, skipped: 0, state });
const status = (s: string) => ideaStatus.get().get(s);
const A = "aaaaaaaa";

let visible = true;
const listeners = new Set<() => void>();
const env: FollowEnv = { visible: () => visible, listen: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
const setVisible = (v: boolean) => { visible = v; for (const l of [...listeners]) l(); };

beforeEach(() => {
  resetOnLogout();
  sent.length = 0;
  online = true;
  visible = true;
  listeners.clear();
  setTransport({ send: (m) => { if (online) sent.push(m); return online; } });
});

const types = () => sent.map((m) => m.t);

test("followIdeas: ideas.sub once when visible; nothing while hidden; unsub on hide and on cleanup; resub on show", () => {
  visible = false;
  const stop = followIdeas("s", env);
  assert.deepEqual(sent, [], "hidden: nothing");
  setVisible(true);
  assert.deepEqual(sent, [{ t: "ideas.sub", session: "s" }]);
  setVisible(true);
  assert.equal(sent.length, 1, "no duplicate sub");
  setVisible(false);
  assert.deepEqual(sent.at(-1), { t: "ideas.unsub", session: "s" });
  setVisible(true);
  assert.deepEqual(sent.at(-1), { t: "ideas.sub", session: "s" });
  stop();
  assert.deepEqual(sent.at(-1), { t: "ideas.unsub", session: "s" });
  assert.equal(listeners.size, 0, "the listener is gone");
  const n = sent.length;
  setVisible(false); setVisible(true);
  assert.equal(sent.length, n, "after cleanup nothing is sent");
});

test("followIdeas(undefined) sends nothing; a session change unsubscribes the old one", () => {
  const a = followIdeas(undefined, env);
  assert.deepEqual(sent, []);
  a();
  const s1 = followIdeas("one", env);
  s1();
  const s2 = followIdeas("two", env);
  assert.deepEqual(sent, [{ t: "ideas.sub", session: "one" }, { t: "ideas.unsub", session: "one" }, { t: "ideas.sub", session: "two" }]);
  s2();
});

test("the replay hook returns the sub only while subscribed and visible (a reconnect resubscribes, nothing else)", () => {
  assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), []);
  const stop = followIdeas("s", env);
  assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), [{ t: "ideas.sub", session: "s" }]);
  visible = false;
  assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), [], "hidden");
  visible = true;
  stop();
  assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), [], "unsubscribed");
  assert.ok(replayHooks.length > 0);
});

test("followIdeas while offline: no throw, and the replay hook still asks for the sub when the socket comes back", () => {
  online = false;
  const stop = followIdeas("s", env);
  assert.deepEqual(sent, []);
  assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), [{ t: "ideas.sub", session: "s" }]);
  stop();
});

test("chipCounts: open = open + planned + doing, doing = doing, done is not counted", () => {
  assert.deepEqual(chipCounts([]), { open: 0, doing: 0 });
  assert.deepEqual(chipCounts([idea("a"), idea("b", "planned"), idea("c", "doing"), idea("d", "doing"), idea("e", "done")]), { open: 4, doing: 2 });
});

test("[lc85 E3] archived items are not counted", () => {
  assert.deepEqual(chipCounts([idea("a", "open", { archived: true }), idea("b", "doing", { archived: true }), idea("c")]), { open: 1, doing: 0 });
});

test("[lc85 E3] addIdea sends the optional fields normalised and only when set; setIdeaMeta sends exactly one change", () => {
  addIdea("s", "idea", "text", { title: "  A   title ", priority: "high", task: "lc85-e3" });
  assert.deepEqual(sent.at(-1), { t: "ideas.add", session: "s", kind: "idea", text: "text", title: "A title", priority: "high", task: "lc85-e3" });
  push("s");
  addIdea("s", "idea", "text", { title: "  ", task: "" });
  assert.deepEqual(sent.at(-1), { t: "ideas.add", session: "s", kind: "idea", text: "text" });
  push("s");
  for (const [change, wire] of [[{ title: " New " }, { title: "New" }], [{ title: "" }, { title: "" }], [{ priority: "low" }, { priority: "low" }], [{ task: "a.b-1" }, { task: "a.b-1" }], [{ archived: false }, { archived: false }]] as const) {
    assert.equal(setIdeaMeta("s", "0a1b2c3d", change), true);
    assert.deepEqual(sent.at(-1), { t: "ideas.set", session: "s", id: "0a1b2c3d", ...wire });
    push("s");
  }
  const n = sent.length;
  assert.equal(setIdeaMeta("s", "0a1b2c3d", { task: "not a task" }), false);
  assert.equal(addIdea("s", "idea", "text", { title: "x".repeat(101) }), false);
  assert.equal(sent.length, n, "a refused value is never sent");
});

test("ideaStateText: too_large has its text, ok has none", () => {
  assert.equal(ideaStateText("too_large"), "The list is too large: run herdr-ideas compact in a terminal.");
  assert.equal(ideaStateText("ok"), undefined);
});

test("a push stores the list per session (without the t key)", () => {
  push("s", [idea(A)]);
  assert.deepEqual(ideaLists.get().get("s"), { session: "s", items: [idea(A)], doneTotal: 0, skipped: 0, state: "ok" });
  assert.equal(ideaLists.get().get("other"), undefined);
});

test("each write sends the exact message and is saving; the next push of THAT session resolves it", () => {
  const cases: [string, () => boolean, ClientMsg][] = [
    ["add", () => addIdea("s", "task", "  buy   milk "), { t: "ideas.add", session: "s", kind: "task", text: "buy milk" }],
    ["status", () => setIdeaStatus("s", A, "doing"), { t: "ideas.set", session: "s", id: A, status: "doing" }],
    ["status+note", () => setIdeaStatus("s", A, "done", "shipped"), { t: "ideas.set", session: "s", id: A, status: "done", note: "shipped" }],
    ["note", () => setIdeaNote("s", A, "later"), { t: "ideas.set", session: "s", id: A, note: "later" }],
    ["clear note", () => setIdeaNote("s", A, ""), { t: "ideas.set", session: "s", id: A, note: "" }],
    ["text", () => setIdeaText("s", A, "new text"), { t: "ideas.set", session: "s", id: A, text: "new text" }],
    ["drop", () => dropIdea("s", A), { t: "ideas.drop", session: "s", id: A }],
  ];
  for (const [name, run, msg] of cases) {
    sent.length = 0;
    assert.equal(run(), true, name);
    assert.deepEqual(sent, [msg], name);
    assert.deepEqual(status("s"), { kind: "saving" }, name);
    push("other"); // another session's push does not resolve it
    assert.deepEqual(status("s"), { kind: "saving" }, `${name}: other session`);
    push("s");
    assert.equal(status("s"), undefined, `${name}: resolved by the next push of s`);
  }
});

test("a second write while one is in flight returns false and sends nothing; another session is independent", () => {
  assert.equal(addIdea("s", "idea", "one"), true);
  assert.equal(addIdea("s", "idea", "two"), false);
  assert.equal(dropIdea("s", A), false);
  assert.equal(setIdeaStatus("s", A, "done"), false);
  assert.equal(sent.length, 1);
  assert.deepEqual(status("s"), { kind: "saving" });
  assert.equal(addIdea("t", "idea", "other"), true, "one write in flight PER session");
  assert.equal(sent.length, 2);
  push("s");
  assert.equal(addIdea("s", "idea", "three"), true);
});

test("a text that does not normalise (empty, over 500, a lone surrogate) is not sent: `That text was refused.`", () => {
  for (const t of ["", "   ", "x".repeat(501), "a\ud800b"]) {
    sent.length = 0;
    assert.equal(addIdea("s", "idea", t), false);
    assert.deepEqual(sent, []);
    assert.deepEqual(status("s"), { kind: "error", text: "That text was refused." });
    resetOnLogout();
  }
  assert.equal(setIdeaText("s", A, ""), false);
  assert.equal(setIdeaNote("s", A, "n".repeat(201)), false);
  assert.equal(sent.length, 0);
});

test("5 s without a push: `Not confirmed` (not at 4999 ms); the timer is cancelled by a push", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    addIdea("s", "idea", "x");
    mock.timers.tick(4_999);
    assert.deepEqual(status("s"), { kind: "saving" });
    mock.timers.tick(1);
    assert.deepEqual(status("s"), { kind: "error", text: "Not confirmed" });
    assert.equal(addIdea("s", "idea", "y"), true, "the session is free again");
    push("s");
    mock.timers.tick(10_000);
    assert.equal(status("s"), undefined, "the old timer did not fire after the push");
  } finally { mock.timers.reset(); }
});

test("each error code of the session's ref shows its fixed text and ends the pending write", () => {
  const texts: [string, string][] = [
    ["full", "The list is full. Remove some items or run herdr-ideas compact in a terminal."],
    ["not_found", "This session is not running any more."],
    ["limit", "Too many changes. Wait a moment."],
    ["bad_request", "That text was refused."],
    ["failed", "The list could not be saved."],
    ["busy", "The list could not be saved."],
  ];
  for (const [code, text] of texts) {
    assert.equal(addIdea("s", "idea", "x"), true);
    applyServerMsg({ t: "error", code: code as never, ref: "ideas:s" });
    assert.deepEqual(status("s"), { kind: "error", text }, code);
    assert.equal(addIdea("s", "idea", "again"), true, `${code}: not in flight any more`);
    push("s");
  }
});

test("an error of an unrelated session is ignored; a bare `ideas` error ends the writes in flight", () => {
  addIdea("s", "idea", "x");
  applyServerMsg({ t: "error", code: "failed", ref: "ideas:zzz" });
  assert.deepEqual(status("s"), { kind: "saving" });
  assert.equal(status("zzz"), undefined);
  applyServerMsg({ t: "error", code: "bad_request", ref: "ideas" });
  assert.deepEqual(status("s"), { kind: "error", text: "That text was refused." });
});

test("an error for the SUBSCRIBED session without a write (a refused sub) is shown too", () => {
  const stop = followIdeas("s", env);
  applyServerMsg({ t: "error", code: "not_found", ref: "ideas:s" });
  assert.deepEqual(status("s"), { kind: "error", text: "This session is not running any more." });
  stop();
});

test("offline: `Not connected.`, nothing pending", () => {
  online = false;
  assert.equal(addIdea("s", "idea", "x"), false);
  assert.deepEqual(status("s"), { kind: "error", text: "Not connected." });
  online = true;
  assert.equal(addIdea("s", "idea", "x"), true, "nothing was left pending");
});

test("down while a write is pending: `Not confirmed`; the lists stay", () => {
  push("s", [idea(A)]);
  addIdea("s", "idea", "x");
  setConnection("up");
  setConnection("down");
  assert.deepEqual(status("s"), { kind: "error", text: "Not confirmed" });
  assert.equal(ideaLists.get().get("s")?.items.length, 1);
  assert.equal(addIdea("s", "idea", "again"), true);
});

test("logout clears lists, status and timers", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    push("s", [idea(A)]);
    addIdea("s", "idea", "x");
    const stop = followIdeas("s", env);
    resetOnLogout();
    assert.equal(ideaLists.get().size, 0);
    assert.equal(ideaStatus.get().size, 0);
    mock.timers.tick(10_000);
    assert.equal(ideaStatus.get().size, 0, "the 5 s timer was cancelled");
    assert.deepEqual(wantedSubs().filter((m) => m.t === "ideas.sub"), [], "no subscription survives a logout");
    stop();
  } finally { mock.timers.reset(); }
});

test("no browser storage: ideas.ts never touches localStorage, sessionStorage or cookies", () => {
  const src = readFileSync(new URL("./ideas.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie|indexedDB/);
});

test("a push clears only `saving`: an ERROR stays through pushes (an agent's update must not hide `The list is full`) and goes after 10 s (not at 9 999 ms)", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    addIdea("s", "idea", "x");
    applyServerMsg({ t: "error", code: "full", ref: "ideas:s" });
    const full = { kind: "error", text: "The list is full. Remove some items or run herdr-ideas compact in a terminal." };
    push("s");
    push("s", [idea(A)]);
    assert.deepEqual(status("s"), full, "pushes of the 2 s poll do not clear it");
    mock.timers.tick(9_999);
    assert.deepEqual(status("s"), full);
    mock.timers.tick(1);
    assert.equal(status("s"), undefined, "10 s later it is gone");
  } finally { mock.timers.reset(); }
});

test("a new write replaces an error at once and the old error timer does not clear the new line", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    addIdea("s", "idea", "x");
    applyServerMsg({ t: "error", code: "limit", ref: "ideas:s" });
    mock.timers.tick(8_000);
    assert.equal(addIdea("s", "idea", "y"), true);
    assert.deepEqual(status("s"), { kind: "saving" });
    mock.timers.tick(2_001); // 10.001 s after the error, 2.001 s into the new write
    assert.deepEqual(status("s"), { kind: "saving" }, "the old error timer is cancelled");
    push("s");
    assert.equal(status("s"), undefined);
  } finally { mock.timers.reset(); }
});
