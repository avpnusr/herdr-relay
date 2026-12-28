// lc98-f1w: the client store of work.*: subscriptions, reads (one per kind, 8/s), writes by op.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport, wantedSubs } from "../store.ts";
import { isReplayable } from "../ws.ts";
import { retryReads, ANSWER_MS, assigning, forgetWrite, openAssign, holdRead, readOf, submitWork, workReads, workWrites } from "./workclient.ts";
import type { ClientMsg, ServerMsg } from "../../../src/shared/protocol.ts";

let sent: ClientMsg[] = [];
let up = true;
const types = (): string[] => sent.map((m) => m.t);
const msg = (m: unknown): void => applyServerMsg(m as ServerMsg);
const head = (rev: number, session = "shop"): void => msg({ t: "work.head", session, rev });
const missions = (session = "shop"): void => msg({ t: "work.missions", session, missions: [], assignments: [] });
const MISSIONS = { t: "work.missions", session: "shop" } as const;
const mission = (id: string) => ({ t: "work.mission", session: "shop", id }) as const;
const read = (ask: Parameters<typeof readOf>[1]) => readOf(workReads.get(), ask);
const write = (intent: string) => workWrites.get().get(intent);
const CANCEL = { t: "assign.cancel", session: "shop", id: "aaaaaaaa", mode: "queued" } as const;
const opOf = (i: number): string => (sent[i] as { op: string }).op;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  resetOnLogout();
  sent = [];
  up = true;
  setTransport({ send: (m) => { if (!up) return false; sent.push(m); return true; } });
  setConnection("up");
});
afterEach(() => { resetOnLogout(); mock.timers.reset(); });

test("the first read of a session subscribes, the last release unsubscribes and drops the data", () => {
  const a = holdRead(MISSIONS), b = holdRead(mission("m-00000001"));
  assert.deepEqual(types(), ["work.sub", "work.missions", "work.mission"]);
  missions();
  assert.equal(read(MISSIONS).phase, "ok");
  a();
  assert.equal(types().includes("work.unsub"), false);
  b();
  assert.equal(types().at(-1), "work.unsub");
  assert.equal(workReads.get().size, 0);
});

test("a new head asks again for what is on screen; the same head and another session ask for nothing", () => {
  holdRead(MISSIONS);
  head(1);
  missions();
  assert.deepEqual(types(), ["work.sub", "work.missions"], "the first head does not double the first ask");
  head(1);
  head(9, "other");
  assert.equal(sent.length, 2);
  head(2);
  assert.deepEqual(types().slice(2), ["work.missions"]);
  assert.equal(read(MISSIONS).phase, "ok", "the old data stays while it is asked again");
});

test("one read of a kind in flight: the second waits, a change during the flight is asked afterwards", () => {
  holdRead(mission("m-00000001"));
  holdRead(mission("m-00000002"));
  assert.equal(types().filter((t) => t === "work.mission").length, 1);
  msg({ t: "work.mission", session: "shop", mission: { id: "m-00000001", title: "A", objective: "B", criteria: [], state: "active", rev: 1, ideas: [], labels: [], createdAt: 1, updatedAt: 1, status: "active", progress: { completed: 0, total: 0 }, assignments: [], asks: [], deliverables: [], events: [] } });
  assert.deepEqual(sent.slice(1).map((m) => (m as { id: string }).id), ["m-00000001", "m-00000002"]);
  assert.equal(read(mission("m-00000001")).phase, "ok");
});

test("not more than 8 reads in a second", () => {
  holdRead(MISSIONS);
  missions();
  head(1);
  for (let i = 2; i < 30; i++) { head(i); missions(); }
  assert.equal(types().filter((t) => t === "work.missions").length, 8);
  mock.timers.tick(1000);
  assert.equal(types().filter((t) => t === "work.missions").length, 9);
});

test("a server that says nothing: not available, never a spinner for ever; an answer later heals it", () => {
  holdRead(MISSIONS);
  mock.timers.tick(ANSWER_MS);
  assert.deepEqual([read(MISSIONS).phase, read(MISSIONS).error], ["error", "unavailable"]);
  head(1);
  assert.equal(types().filter((t) => t === "work.missions").length, 2);
  missions();
  assert.equal(read(MISSIONS).phase, "ok");
  head(2);
  mock.timers.tick(ANSWER_MS);
  assert.deepEqual([read(MISSIONS).phase, read(MISSIONS).error], ["ok", "noanswer"], "after an answer it is a missing answer, and the data stays");
});

test("an old server's bare bad_request ends the wait and never reaches the banner", () => {
  holdRead(MISSIONS);
  msg({ t: "error", code: "bad_request" });
  assert.equal(read(MISSIONS).error, "unavailable");
  assert.equal(lastError.get(), undefined);
  msg({ t: "error", code: "limit", ref: "work.missions" });
  assert.equal(lastError.get(), undefined);
});

test("an old server refuses every work.* message: subscribe, reads, unsubscribe and the replay all stay off the banner", async () => {
  const bare = () => msg({ t: "error", code: "bad_request" });
  const a = holdRead(MISSIONS), b = holdRead({ t: "work.members", session: "shop" });
  for (let i = 0; i < 3; i++) bare();
  a();
  b();
  bare();
  assert.equal(lastError.get(), undefined);
  holdRead(MISSIONS);
  setConnection("down");
  setConnection("up");
  wantedSubs();
  await Promise.resolve(); // the reads are asked again in a microtask
  bare();
  bare();
  assert.equal(lastError.get(), undefined);
  bare();
  assert.equal(lastError.get()?.code, "bad_request", "one more than was sent is somebody else's");
});

test("[lc116] work.decisions: one read per session, one in flight; the answer arrives and a new head asks for that session again", () => {
  const shop = { t: "work.decisions", session: "shop" } as const, docs = { t: "work.decisions", session: "docs" } as const;
  holdRead(shop); holdRead(docs);
  assert.deepEqual(types(), ["work.sub", "work.decisions", "work.sub"]);
  msg({ t: "work.decisions", session: "shop", state: "ok", asks: [], results: [] });
  assert.equal(read(shop).phase, "ok");
  assert.deepEqual(sent.at(-1), docs);
  msg({ t: "work.decisions", session: "docs", state: "container" });
  assert.equal((read(docs).data as { state?: string }).state, "container");
  for (const session of ["shop", "docs"]) { // a session's first head reads once more; answered, so nothing is in flight
    head(1, session);
    msg({ t: "work.decisions", session, state: "ok", asks: [], results: [] });
  }
  sent = [];
  head(2, "docs");
  assert.deepEqual(sent, [docs]);
});

test("an answer the strict parser refuses is an error, not data", () => {
  holdRead(MISSIONS);
  msg({ t: "work.missions", session: "shop", missions: [{ id: "x" }], assignments: [] });
  assert.deepEqual([read(MISSIONS).phase, read(MISSIONS).error], ["error", "unreadable"]);
});

test("reconnect: the sessions subscribe again and what is on screen is asked again", () => {
  holdRead(MISSIONS);
  head(5);
  missions();
  setConnection("down");
  sent = [];
  setConnection("up");
  const replay = wantedSubs().filter((m) => m.t === "work.sub");
  assert.deepEqual(replay, [{ t: "work.sub", session: "shop" }]);
  assert.ok(isReplayable(replay[0]!));
  assert.equal(isReplayable({ ...CANCEL, op: "0123456789abcdef" }), false, "a write is never replayed");
  head(5);
  mock.timers.tick(0);
  assert.equal(types().filter((t) => t === "work.missions").length, 1);
});

test("a write: routed by op, one in flight per intent, the same op after no answer", () => {
  submitWork("i", CANCEL);
  submitWork("i", CANCEL);
  assert.equal(sent.length, 1);
  assert.match(opOf(0), /^[0-9a-f]{16}$/);
  assert.equal(write("i")?.phase, "sending");
  msg({ t: "work.result", op: "0000000000000000", ok: true });
  assert.equal(write("i")?.phase, "sending", "another op is not ours");
  mock.timers.tick(ANSWER_MS);
  assert.equal(write("i")?.phase, "noanswer");
  submitWork("i", CANCEL);
  assert.equal(opOf(1), opOf(0));
  msg({ t: "work.result", op: opOf(0), ok: true });
  assert.equal(write("i")?.phase, "ok");
  forgetWrite("i");
  submitWork("i", CANCEL);
  assert.notEqual(opOf(2), opOf(0));
});

test("a late result after 'no answer' still counts", () => {
  submitWork("i", CANCEL);
  mock.timers.tick(ANSWER_MS);
  msg({ t: "work.result", op: opOf(0), ok: false, code: "started" });
  assert.deepEqual([write("i")?.phase, write("i")?.code], ["refused", "started"]);
});

test("refused: a new op next time, except after 'failed' (the server completes what is missing)", () => {
  submitWork("i", CANCEL);
  msg({ t: "work.result", op: opOf(0), ok: false, code: "changed" });
  submitWork("i", CANCEL);
  assert.notEqual(opOf(1), opOf(0));
  msg({ t: "work.result", op: opOf(1), ok: false, code: "failed" });
  submitWork("i", CANCEL);
  assert.equal(opOf(2), opOf(1));
});

test("ok with a member that failed is not a success, and trying again keeps the op: what exists is not made twice", () => {
  submitWork("i", CANCEL);
  msg({ t: "work.result", op: opOf(0), ok: true, perMember: [{ key: "lead", ok: true }, { key: "backend", ok: false, code: "member" }] });
  assert.equal(write("i")?.phase, "refused");
  submitWork("i", CANCEL);
  assert.equal(opOf(1), opOf(0));
});

test("offline nothing is sent; a dropped connection leaves the outcome unknown; the op is kept", () => {
  up = false;
  submitWork("i", CANCEL);
  assert.equal(write("i")?.phase, "offline");
  up = true;
  submitWork("i", CANCEL);
  setConnection("down");
  assert.equal(write("i")?.phase, "noanswer");
  setConnection("up");
  submitWork("i", CANCEL);
  assert.equal(opOf(1), opOf(0));
});

test("logout drops everything, the open dialog too", () => {
  openAssign("shop", { mission: "m-00000001" });
  assert.equal(assigning.get()?.session, "shop");
  holdRead(MISSIONS);
  submitWork("i", CANCEL);
  resetOnLogout();
  assert.equal(workReads.get().size, 0);
  assert.equal(workWrites.get().size, 0);
  assert.equal(assigning.get(), undefined);
});

// lc98-f3: the library's read carries its filters; the answer names no filter, so it belongs to the read in flight.
test("deliverables: each set of filters is its own read, and an answer to a released one is not shown for the next", () => {
  const all = { t: "work.deliverables", session: "shop" } as const;
  const ready = { t: "work.deliverables", session: "shop", state: "ready" } as const;
  const releaseAll = holdRead(all);
  holdRead(ready);
  releaseAll();
  assert.deepEqual(sent.filter((m) => m.t === "work.deliverables").length, 1, "one in flight");
  msg({ t: "work.deliverables", session: "shop", items: [] }); // the answer to `all`
  assert.equal(read(ready).phase, "loading", "not taken for the filtered list");
  assert.deepEqual(sent.at(-1), ready);
  msg({ t: "work.deliverables", session: "shop", items: [], more: true });
  assert.deepEqual([read(ready).phase, readOf<"work.deliverables">(workReads.get(), ready).data?.more], ["ok", true]);
});

// lc98-f4: the journal reads the same way as the library.
test("journal: filtered reads are their own, and the answer belongs to the one in flight", () => {
  const all = { t: "work.journal", session: "shop", from: 1, to: 2 } as const;
  const asks = { t: "work.journal", session: "shop", from: 1, to: 2, category: "decisions" } as const;
  const releaseAll = holdRead(all);
  holdRead(asks);
  releaseAll();
  msg({ t: "work.journal", session: "shop", events: [] });
  assert.equal(readOf<"work.journal">(workReads.get(), asks).phase, "loading");
  msg({ t: "work.journal", session: "shop", events: [{ ts: 3, kind: "asked", actor: "Milo" }] });
  assert.equal(readOf<"work.journal">(workReads.get(), asks).data?.events.length, 1);
});

test("a write refused as changed gets a new op next time: the old one can never succeed [lc98-f6]", () => {
  submitWork("x", CANCEL);
  const first = opOf(sent.length - 1);
  msg({ t: "work.result", op: first, ok: false, code: "changed" });
  submitWork("x", CANCEL);
  assert.notEqual(opOf(sent.length - 1), first);
});

test("[lc116] after a reconnect a held work.decisions read is loading until it is answered again; its data stays", () => {
  const ask = { t: "work.decisions", session: "shop" } as const;
  const answer = () => msg({ t: "work.decisions", session: "shop", state: "ok", asks: [], results: [] });
  holdRead(ask);
  holdRead(MISSIONS);
  answer();
  missions();
  setConnection("down");
  setConnection("up");
  assert.equal(read(ask).phase, "loading");
  assert.equal(read(ask).data !== undefined, true);
  assert.equal(read(MISSIONS).phase, "ok", "other screens keep what they show");
});

const J = (category?: "decisions") => ({ t: "work.journal", session: "shop", from: 1, to: 2, ...(category !== undefined ? { category } : {}) }) as const;
const journal = (ts: number, session = "shop"): void => msg({ t: "work.journal", session, events: [{ ts, kind: "asked", actor: "Milo" }] });
const journalOf = (ask: ReturnType<typeof J>) => readOf<"work.journal">(workReads.get(), ask);
const tsOf = (ask: ReturnType<typeof J>) => journalOf(ask).data?.events[0]?.ts;
const journalAsks = () => sent.filter((m) => m.t === "work.journal").length;

test("[af2 A5-1] a journal answer later than ANSWER_MS is still its own read's; the next read is not given it", () => {
  holdRead(J());
  holdRead(J("decisions"));
  mock.timers.tick(ANSWER_MS);
  assert.equal(journalOf(J()).phase, "error", "the screen says so after ANSWER_MS, with Try again");
  journal(1); // the late answer of the first read
  assert.deepEqual([journalOf(J()).phase, tsOf(J()), journalOf(J()).error], ["ok", 1, undefined]);
  assert.equal(journalOf(J("decisions")).phase, "loading");
  journal(2);
  assert.equal(tsOf(J("decisions")), 2);
});

test("[af2 A5-1] a late answer of one session does not leave the next session's read loading for ever", () => {
  const docs = { t: "work.deliverables", session: "docs" } as const;
  holdRead({ t: "work.deliverables", session: "shop" });
  holdRead(docs);
  mock.timers.tick(ANSWER_MS);
  msg({ t: "work.deliverables", session: "shop", items: [] });
  msg({ t: "work.deliverables", session: "docs", items: [] });
  assert.equal(read(docs).phase, "ok");
});

test("[af2 A5-1] a released read's late answer is dropped, and a bare limit meanwhile does not ask it twice", () => {
  const release = holdRead(J());
  holdRead(J("decisions"));
  mock.timers.tick(ANSWER_MS);
  msg({ t: "error", code: "limit" });
  mock.timers.tick(1000);
  assert.equal(journalAsks(), 1, "the late one was not dropped by the budget just now");
  release();
  journal(1);
  assert.equal(journalOf(J("decisions")).phase, "loading");
  journal(2);
  assert.equal(tsOf(J("decisions")), 2);
});

test("[af2 A5-1] an answer that never comes does not block its kind for good", () => {
  holdRead(J());
  holdRead(J("decisions"));
  mock.timers.tick(ANSWER_MS);
  mock.timers.tick(4 * ANSWER_MS);
  assert.equal(journalAsks(), 2);
});

test("[af2 A5-2] a bare limit does not say a write in flight was refused: the next try keeps its op", () => {
  submitWork("i", CANCEL);
  msg({ t: "error", code: "limit" }); // the message budget names nothing: the dropped message need not be the write
  assert.equal(write("i")?.phase, "noanswer");
  submitWork("i", CANCEL);
  assert.equal(opOf(1), opOf(0));
});

test("[af2-web-r P2-3] Try again on a late read that keeps its slot shows loading again, and the old data stays", () => {
  holdRead(J());
  mock.timers.tick(ANSWER_MS);
  retryReads("shop");
  assert.deepEqual(journalOf(J()), { phase: "loading" });
  journal(1);
  assert.equal(journalAsks(), 2, "asked again once the slot is free");
  mock.timers.tick(ANSWER_MS);
  assert.equal(journalOf(J()).phase, "ok");
  retryReads("shop");
  assert.deepEqual([journalOf(J()).phase, tsOf(J()), journalOf(J()).error], ["loading", 1, undefined]);
});
