import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { Diag } from "../../src/shared/diag.ts";
import { DIAG_ANSWER_MS, DIAG_POLL_MS, ageText, diagEnv, diagSnapshot, diagState, refreshDiag, startDiag } from "./diag.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport } from "./store.ts";
import { isReplayable } from "./ws.ts";

const GOOD: Diag = { uptimeS: 5, versions: { running: "abcdef0" }, disks: [{ id: "home", usedB: 1, freeB: 2, totalB: 3 }], load5: 0.5, cores: 4, memFreeB: 1, memTotalB: 2 };
const raw = (diag: unknown) => applyServerMsg({ t: "diag", diag } as never);
const reply = () => raw(GOOD);

let sent: ClientMsg[];
let visible: boolean;
let visListeners: Set<() => void>;
const origEnv = { ...diagEnv };
const asks = () => sent.filter((m) => m.t === "diag.get").length;
const setVisible = (v: boolean) => { visible = v; for (const f of [...visListeners]) f(); };

beforeEach(() => {
  resetOnLogout();
  sent = [];
  visible = true;
  visListeners = new Set();
  diagEnv.visible = () => visible;
  diagEnv.onChange = (fn) => { visListeners.add(fn); return () => { visListeners.delete(fn); }; };
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { if (connectionUp) sent.push(m); return connectionUp; } });
  connectionUp = true;
  setConnection("up");
});
let connectionUp = true;
afterEach(() => { mock.timers.reset(); resetOnLogout(); Object.assign(diagEnv, origEnv); });

test("a good diag body sets the snapshot (at = the corrected clock) and the state back to idle", () => {
  const dispose = startDiag();
  assert.equal(diagState.get(), "waiting");
  const before = Date.now();
  reply();
  assert.deepEqual(diagSnapshot.get()?.diag, GOOD);
  assert.ok(diagSnapshot.get()!.at >= before - 1);
  assert.equal(diagState.get(), "idle");
  dispose();
});

test("a malformed body keeps the last snapshot (and an unknown key is not copied)", () => {
  const dispose = startDiag();
  raw({ ...GOOD, secret: "/home/x" });
  assert.equal("secret" in diagSnapshot.get()!.diag, false);
  const kept = diagSnapshot.get();
  for (const bad of [undefined, null, "x", { ...GOOD, uptimeS: -1 }, { ...GOOD, disks: [{ id: "etc", usedB: 1, freeB: 1, totalB: 1 }] }, { ...GOOD, cores: "4" }]) { raw(bad); assert.equal(diagSnapshot.get(), kept, JSON.stringify(bad)); }
  dispose();
});

test("an error with ref diag never reaches lastError and an open lifecycle op stays; positive control: a bare bad_request with NO ask in flight still ends it", () => {
  const dispose = startDiag();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit", ref: "diag" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server", "failInFlight was not called");
  applyServerMsg({ t: "error", code: "bad_request", ref: "diag" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server");
  assert.equal(diagState.get(), "idle", "a refusal WITH the ref is not 'no answer'");
  applyServerMsg({ t: "error", code: "bad_request" } as never); // no ask is in flight any more
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: no ref and no ask in flight ends the dialog");
  dispose();
});

test("version skew: a bare bad_request while a diag ask is in flight never ends an open dialog, never reaches lastError, and the tab says 'noanswer' at once", () => {
  const dispose = startDiag();
  progress.set(new Map([["x", { step: "server" as const }]]));
  assert.equal(diagState.get(), "waiting");
  applyServerMsg({ t: "error", code: "bad_request" } as never); // an OLD server: it does not know diag.get
  assert.equal(progress.get().get("x")?.step, "server", "the open New/Start dialog stays");
  assert.equal(lastError.get(), undefined, "no page banner");
  assert.equal(diagState.get(), "noanswer");
  mock.timers.tick(DIAG_POLL_MS * 4);
  assert.equal(asks(), 1, "and the loop stopped");
  applyServerMsg({ t: "error", code: "bad_request" } as never); // the ask is over: this one is not ours
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: the same message later ends the dialog");
  dispose();
});

test("a bare LIMIT while an ask is in flight is not claimed by the diag tab (only bad_request is the skew signal)", () => {
  const dispose = startDiag();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit" } as never);
  assert.equal(progress.get().get("x")?.step, "failed");
  assert.equal(diagState.get(), "waiting");
  dispose();
});

test("a limit error with ref diag is not 'noanswer': the ask is settled, the next tick asks again", () => {
  const dispose = startDiag();
  applyServerMsg({ t: "error", code: "limit", ref: "diag" } as never);
  assert.equal(diagState.get(), "idle");
  mock.timers.tick(DIAG_ANSWER_MS + 1);
  assert.equal(diagState.get(), "idle", "the 5 s timer was cancelled by the refusal");
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("no diag answer within 5 s -> noanswer and the loop stops", () => {
  const dispose = startDiag();
  assert.equal(diagState.get(), "waiting");
  mock.timers.tick(DIAG_ANSWER_MS - 1);
  assert.equal(diagState.get(), "waiting", "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(diagState.get(), "noanswer");
  mock.timers.tick(DIAG_POLL_MS * 4);
  assert.equal(asks(), 1, "the loop stopped");
  dispose();
});

test("Refresh after 'No answer' asks once more and resumes the loop (the owner may have restarted the server); a second silence ends in noanswer again", () => {
  const dispose = startDiag();
  mock.timers.tick(DIAG_ANSWER_MS);
  assert.equal(diagState.get(), "noanswer");
  assert.equal(refreshDiag(), true);
  assert.equal(asks(), 2);
  assert.equal(diagState.get(), "waiting");
  reply();
  assert.equal(diagState.get(), "idle");
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 3, "the 15 s loop is back");
  refreshDiag(); // in flight again; nobody answers
  mock.timers.tick(DIAG_ANSWER_MS);
  assert.equal(diagState.get(), "noanswer");
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(refreshDiag(), true, "also after the skew ending");
  dispose();
});

test("ageText: just now under 5 s, whole seconds below 90 s, then minutes, then hours", () => {
  const at = (s: number) => ageText(1_000_000 + s * 1000, 1_000_000);
  assert.deepEqual([0, 4, 5, 59, 89, 90, 3599, 3600, 7300].map(at), ["just now", "just now", "5s ago", "59s ago", "89s ago", "1m ago", "59m ago", "1h ago", "2h ago"]);
  assert.equal(at(-3), "just now", "a snapshot slightly in the future (clock offset)");
  assert.equal(at(4.999), "just now");
  assert.ok(!/^0m/.test(at(50)), "never '0m ago' for 45 to 59 s");
});

test("after noanswer the loop restarts when the connection goes down and up again", () => {
  const dispose = startDiag();
  mock.timers.tick(DIAG_ANSWER_MS);
  assert.equal(diagState.get(), "noanswer");
  setConnection("down");
  assert.equal(diagState.get(), "idle");
  setConnection("up");
  assert.equal(asks(), 2);
  assert.equal(diagState.get(), "waiting");
  reply();
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 3, "the 15 s loop runs again");
  dispose();
});

test("a late answer after noanswer shows the snapshot and resumes the loop", () => {
  const dispose = startDiag();
  mock.timers.tick(DIAG_ANSWER_MS);
  reply();
  assert.equal(diagState.get(), "idle");
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("refreshDiag is false while an ask is in flight and true after the answer; false when the socket is down", () => {
  const dispose = startDiag();
  assert.equal(refreshDiag(), false);
  assert.equal(asks(), 1);
  reply();
  assert.equal(refreshDiag(), true);
  assert.equal(asks(), 2);
  reply();
  setConnection("down");
  connectionUp = false;
  assert.equal(refreshDiag(), false);
  dispose();
});

test("the loop asks every 15 s (not before) while visible", () => {
  const dispose = startDiag();
  reply();
  mock.timers.tick(DIAG_POLL_MS - 1);
  assert.equal(asks(), 1);
  mock.timers.tick(1);
  assert.equal(asks(), 2);
  reply();
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 3);
  dispose();
});

test("the loop pauses while hidden and asks at once when visible again", () => {
  const dispose = startDiag();
  reply();
  setVisible(false);
  mock.timers.tick(DIAG_POLL_MS * 5);
  assert.equal(asks(), 1, "no ask while hidden");
  setVisible(true);
  assert.equal(asks(), 2, "asks at once");
  reply();
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 3, "and the 15 s loop is back");
  dispose();
});

test("startDiag while hidden does not ask; it asks when the page shows", () => {
  visible = false;
  const dispose = startDiag();
  assert.equal(asks(), 0);
  setVisible(true);
  assert.equal(asks(), 1);
  dispose();
});

test("the disposer stops everything: no more asks, no timer, no listener; a second dispose is harmless", () => {
  const dispose = startDiag();
  reply();
  dispose();
  assert.equal(visListeners.size, 0);
  mock.timers.tick(DIAG_POLL_MS * 5);
  setConnection("down"); setConnection("up");
  assert.equal(asks(), 1);
  assert.doesNotThrow(dispose);
  const d2 = startDiag();
  assert.equal(asks(), 2, "a fresh start asks at once");
  d2();
});

test("[lc130] two users (Home and the tab) share one loop: the first one to leave does not stop it, the last one does", () => {
  const home = startDiag();
  const tab = startDiag();
  assert.equal(asks(), 1);
  assert.equal(visListeners.size, 1);
  reply();
  tab();
  tab(); // idempotent
  mock.timers.tick(DIAG_POLL_MS);
  assert.equal(asks(), 2, "Home still polls");
  reply();
  home();
  mock.timers.tick(DIAG_POLL_MS * 3);
  assert.equal(asks(), 2);
  assert.equal(visListeners.size, 0);
});

test("a logout makes the old users' disposers a no-op for the new ones", () => {
  const old = startDiag();
  resetOnLogout();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  setConnection("up");
  const dispose = startDiag();
  assert.equal(visListeners.size, 1);
  old();
  assert.equal(visListeners.size, 1, "the old disposer does not stop the new loop");
  dispose();
  assert.equal(visListeners.size, 0);
});

test("a connection drop with an ask in flight does not leave Refresh blocked or the 5 s timer to fire", () => {
  const dispose = startDiag();
  setConnection("down");
  mock.timers.tick(DIAG_ANSWER_MS * 2);
  assert.equal(diagState.get(), "idle", "no false noanswer from a dead socket");
  setConnection("up");
  assert.equal(asks(), 2);
  dispose();
});

test("logout clears the snapshot and the loop", () => {
  const dispose = startDiag();
  reply();
  resetOnLogout();
  assert.equal(diagSnapshot.get(), undefined);
  assert.equal(diagState.get(), "idle");
  mock.timers.tick(DIAG_POLL_MS * 3);
  assert.equal(asks(), 1);
  dispose();
});

test("diag.get is NOT replayable (ws.ts isReplayable stays as is); the source pins no style attribute", () => {
  assert.equal(isReplayable({ t: "diag.get" }), false);
  assert.equal(isReplayable({ t: "activity.sub" }), true, "positive control");
  assert.ok(!/style=/.test(readFileSync(new URL("./diag.ts", import.meta.url), "utf8")));
});
