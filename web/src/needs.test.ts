// [lc130] Home's one needs subscription: asked when Home shows, replayed only while it shows, and every failure reads as "cannot be checked".
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { NEEDS_ANSWER_MS, needs, parseNeeds, wantNeeds } from "./needs.ts";
import { DIAG_ANSWER_MS, diagState, startDiag } from "./diag.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport, wantedSubs } from "./store.ts";
import { isReplayable } from "./ws.ts";

const row = { session: "shop", state: "ok", asks: 2, results: 1, askSince: 10, resultSince: 20, resultId: "m-0123abcd", lead: { name: "Milo", avatar: "milo" }, running: { title: "Cart", member: "backend" } };
const answer = (sessions: unknown) => applyServerMsg({ t: "needs", sessions } as never);
const error = (code: string, ref?: string) => applyServerMsg({ t: "error", code, ...(ref === undefined ? {} : { ref }) } as never);

let sent: ClientMsg[];
let up = true;
const asks = () => sent.filter((m) => m.t === "needs.sub").length;
const replayed = () => wantedSubs().filter((m) => m.t === "needs.sub").length;

beforeEach(() => {
  resetOnLogout();
  sent = [];
  up = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { if (up) sent.push(m); return up; } });
  setConnection("up");
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("want asks once and sets the rows; a second visit asks again (a fresh answer, also for stopped sessions)", () => {
  const off = wantNeeds();
  assert.equal(asks(), 1);
  assert.deepEqual(needs.get(), {});
  answer([row]);
  assert.deepEqual(needs.get(), { rows: [row] });
  off();
  wantNeeds()();
  assert.equal(asks(), 2);
  assert.deepEqual(needs.get(), { rows: [row] }, "the last answer stays while the new one is on its way");
});

test("replay: needs.sub is replayable and is replayed only while Home shows; offline nothing is sent", () => {
  assert.equal(isReplayable({ t: "needs.sub" }), true);
  setConnection("down");
  up = false;
  const off = wantNeeds();
  assert.equal(asks(), 0);
  assert.equal(replayed(), 1);
  off();
  off();
  assert.equal(replayed(), 0);
});

test("an old server's bare bad_request: cannot be checked, no banner, no dialog ended, and diag keeps its ask", () => {
  const stop = startDiag(); // in flight too: the refusal is for the newest message
  const off = wantNeeds();
  progress.set(new Map([["x", { step: "server" as const }]]));
  error("bad_request");
  assert.deepEqual(needs.get(), { failed: true });
  assert.equal(diagState.get(), "waiting");
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server");
  off();
  stop();
});

test("a refusal with the ref: failed drops the rows; limit keeps them (the old subscription still stands)", () => {
  const off = wantNeeds();
  answer([row]);
  off();
  const again = wantNeeds();
  error("limit", "needs.sub");
  mock.timers.tick(NEEDS_ANSWER_MS + 1);
  assert.deepEqual(needs.get(), { rows: [row] });
  error("failed", "needs.sub");
  assert.deepEqual(needs.get(), { failed: true });
  assert.equal(lastError.get(), undefined);
  again();
});

test("silence ends as cannot be checked; a late answer recovers", () => {
  const off = wantNeeds();
  mock.timers.tick(NEEDS_ANSWER_MS - 1);
  assert.deepEqual(needs.get(), {});
  mock.timers.tick(1);
  assert.deepEqual(needs.get(), { failed: true });
  answer([row]);
  assert.deepEqual(needs.get(), { rows: [row] });
  off();
  assert.ok(DIAG_ANSWER_MS > 0);
});

test("a lost connection keeps the rows and forgets the failure; logout forgets all", () => {
  const off = wantNeeds();
  answer([row]);
  setConnection("down");
  assert.deepEqual(needs.get(), { rows: [row] });
  setConnection("up");
  error("failed", "needs.sub");
  setConnection("down");
  assert.deepEqual(needs.get(), {});
  off();
  setConnection("up");
  answer([row]);
  resetOnLogout();
  assert.deepEqual(needs.get(), {});
  assert.equal(replayed(), 0);
});

test("hostile answers: a bad row is left out (so its session counts as not checked), bad optional fields are dropped", () => {
  assert.equal(parseNeeds("x"), undefined);
  assert.equal(parseNeeds(undefined), undefined);
  const good = { session: "a", state: "ok", asks: 0, results: 0 };
  const bad = [null, "x", { ...good, session: "../x" }, { ...good, state: "fine" }, { ...good, asks: -1 }, { ...good, results: 1.5 }, { ...good, asks: "1" }, { ...good, asks: 1e9 }];
  assert.deepEqual(parseNeeds([...bad, good]), [good]);
  const [r] = parseNeeds([{ ...good, askSince: "now", resultSince: -5, resultId: "../../x", lead: { name: "L", avatar: "../x" }, running: { title: 1, member: "m" }, more: "yes", text: "SECRET" }])!;
  assert.deepEqual(r, good);
  assert.deepEqual(parseNeeds([{ ...good, more: true }]), [{ ...good, more: true }]);
  answer("x");
  assert.deepEqual(needs.get(), {}, "an unreadable answer changes nothing");
});
