import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { nowMs, setServerNow } from "./clock.ts";
import {
  applyServerMsg, ideasHooks, settingsHooks, tabHooks, promptHooks, pushHooks, replayHooks, dismissProgress, finished, progress, sendDeleteSession, sendNewSession, sendStartSession, markStreamClosed, liveStreams, viewState, diffFollow, followable, setTransport, connection, lastError, nextSid, registerTerminal, resetOnLogout, sessions, sessionsLoaded, setConnection,
  teamResult, teamCatalog, teamMeta, requestTeamCatalog, trees, unregisterTerminal, usage, UNKNOWN_USAGE, unwantTree, wantedSubs, wantTree, type TerminalHandle,
} from "./store.ts";
import type { SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { TEAM_WHY } from "../../src/shared/team.ts";

const counts = { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 };
const summary = (name: string): SessionSummary => ({ name, state: "running", directory: "/x", counts });
const tree = (name: string): SessionTree => ({ name, instance: "i1", workspaces: [], panes: {} });

beforeEach(() => resetOnLogout());

test("store clears trees and terminals on logout", () => {
  applyServerMsg({ t: "list", sessions: [summary("a")] });
  assert.equal(sessionsLoaded.get(), true);
  wantTree("a");
  applyServerMsg({ t: "tree", tree: tree("a") });
  setConnection("up");
  let disposed = 0;
  registerTerminal(nextSid(), { onMsg() {}, dispose() { disposed++; } });
  assert.equal(trees.get().size, 1);
  assert.equal(liveStreams.get(), 1);
  resetOnLogout();
  assert.equal(trees.get().size, 0);
  assert.equal(sessions.get().length, 0);
  assert.equal(sessionsLoaded.get(), false);
  assert.equal(liveStreams.get(), 0);
  assert.equal(disposed, 1);
  assert.equal(connection.get(), "down");
  assert.deepEqual(wantedSubs(), [{ t: "list.sub" }, { t: "settings.sub" }, { t: "usage.sub" }, { t: "activity.sub" }]);
});

test("a tree is kept only while wanted; a late tree after unsub is ignored", () => {
  assert.equal(wantTree("a"), true);
  assert.equal(wantTree("a"), false);
  applyServerMsg({ t: "tree", tree: tree("a") });
  assert.equal(unwantTree("a"), false);
  assert.equal(trees.get().has("a"), true);
  assert.equal(unwantTree("a"), true);
  assert.equal(trees.get().has("a"), false);
  applyServerMsg({ t: "tree", tree: tree("a") });
  assert.equal(trees.get().has("a"), false);
});

test("a session missing from the list drops its tree", () => {
  applyServerMsg({ t: "list", sessions: [summary("a"), summary("b")] });
  wantTree("a"); wantTree("b");
  applyServerMsg({ t: "tree", tree: tree("a") });
  applyServerMsg({ t: "tree", tree: tree("b") });
  applyServerMsg({ t: "list", sessions: [summary("b")] });
  assert.deepEqual([...trees.get().keys()], ["b"]);
});

test("wantedSubs lists the list, the settings and every wanted tree (the reconnect replay)", () => {
  wantTree("a"); wantTree("b");
  assert.deepEqual(wantedSubs(), [{ t: "list.sub" }, { t: "settings.sub" }, { t: "usage.sub" }, { t: "activity.sub" }, { t: "tree.sub", session: "a" }, { t: "tree.sub", session: "b" }]);
});

test("term messages reach only the registered sid; connection changes reach every terminal", () => {
  const got: string[] = [];
  const h = (name: string): TerminalHandle => ({ onMsg: (m) => got.push(`${name}:${m.t}`), onConnection: (up) => got.push(`${name}:${up}`), dispose() {} });
  registerTerminal(1, h("one"));
  registerTerminal(2, h("two"));
  applyServerMsg({ t: "term.closed", sid: 2, reason: "detached" });
  applyServerMsg({ t: "term.closed", sid: 9 });
  setConnection("up");
  setConnection("up");
  setConnection("down");
  assert.deepEqual(got, ["two:term.closed", "one:true", "two:true", "one:false", "two:false"]);
});

test("a session named like an Object.prototype key is a normal key", () => {
  wantTree("constructor");
  applyServerMsg({ t: "tree", tree: tree("constructor") });
  assert.equal(trees.get().get("toString"), undefined);
  assert.equal(trees.get().get("constructor")?.name, "constructor");
});

test("server errors are kept as a code", () => {
  applyServerMsg({ t: "error", code: "busy", ref: "x" });
  assert.deepEqual(lastError.get(), { code: "busy", ref: "x" });
});

test("an error whose ref is a registered sid goes to that stream, not to the page", () => {
  const got: string[] = [];
  registerTerminal(7, { onMsg() {}, onError: (c) => got.push(c), dispose() {} });
  applyServerMsg({ t: "error", code: "busy", ref: "7" });
  assert.deepEqual(got, ["busy"]);
  assert.equal(lastError.get(), undefined);
  applyServerMsg({ t: "error", code: "limit", ref: "8" }); // unknown sid: page-level
  assert.deepEqual(lastError.get(), { code: "limit", ref: "8" });
  assert.deepEqual(got, ["busy"]);
});

test("diffFollow follows only new sessions and releases only gone ones (a new session must not drop the others' trees)", () => {
  assert.deepEqual(diffFollow([], ["a", "b"]), { follow: ["a", "b"], release: [] });
  assert.deepEqual(diffFollow(["a", "b"], ["a", "b"]), { follow: [], release: [] });
  assert.deepEqual(diffFollow(["a", "b"], ["b", "c"]), { follow: ["c"], release: ["a"] });
  assert.deepEqual(diffFollow(["a"], []), { follow: [], release: ["a"] });
});

test("followable lists running and disconnected sessions, sorted; stopped and incompatible ones are released", () => {
  const mk = (name: string, state: SessionSummary["state"]): SessionSummary => ({ ...summary(name), state });
  assert.deepEqual(followable([mk("b", "running"), mk("a", "disconnected"), mk("c", "stopped"), mk("d", "incompatible")]), ["a", "b"]);
});


test("liveStreams counts registered terminals; viewState is cleared on logout", () => {
  registerTerminal(1, { onMsg() {}, dispose() {} });
  registerTerminal(2, { onMsg() {}, dispose() {} });
  assert.equal(liveStreams.get(), 2);
  unregisterTerminal(1);
  assert.equal(liveStreams.get(), 1);
  viewState.set({ focused: "w1:p1", controlled: "w1:p1" });
  resetOnLogout();
  assert.equal(liveStreams.get(), 0);
  assert.deepEqual(viewState.get(), {});
});

test("liveStreams counts only streams that are not closed (a refused or ended stream leaves n/4)", () => {
  for (const sid of [1, 2, 3]) registerTerminal(sid, { onMsg() {}, dispose() {} });
  assert.equal(liveStreams.get(), 3);
  applyServerMsg({ t: "term.closed", sid: 2, reason: "detached" });
  assert.equal(liveStreams.get(), 2);
  markStreamClosed(3); // a failed open (limit, not_found) reported by the pane
  assert.equal(liveStreams.get(), 1);
  markStreamClosed(3); // idempotent
  assert.equal(liveStreams.get(), 1);
  unregisterTerminal(2); // the closed pane unmounts: still consistent
  assert.equal(liveStreams.get(), 1);
  unregisterTerminal(1);
  unregisterTerminal(3);
  assert.equal(liveStreams.get(), 0);
});

test("progress done clears the entry and failed stays", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  assert.equal(sendNewSession("w", "/tmp"), true);
  assert.deepEqual(sent, [{ t: "session.new", name: "w", cwd: "/tmp" }]);
  assert.equal(progress.get().get("w")?.step, "server");
  applyServerMsg({ t: "session.progress", name: "w", step: "workspace", path: "/tmp" });
  assert.deepEqual(progress.get().get("w"), { step: "workspace", path: "/tmp" });
  applyServerMsg({ t: "session.progress", name: "w", step: "done" });
  assert.equal(progress.get().has("w"), false);
  assert.equal(finished.get(), "w");
  applyServerMsg({ t: "session.progress", name: "x", step: "failed", code: "exists" });
  assert.deepEqual(progress.get().get("x"), { step: "failed", code: "exists" });
  dismissProgress("x");
  assert.equal(progress.get().has("x"), false);
});

test("start and delete send the right messages; offline sends leave no pending entry", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  sendStartSession("s");
  sendDeleteSession("s", "s");
  assert.deepEqual(sent, [{ t: "session.start", name: "s" }, { t: "session.delete", name: "s", typedName: "s" }]);
  assert.equal(progress.get().has("s"), true); // start is pending, delete shows nothing
  resetOnLogout();
  setTransport({ send: () => false });
  assert.equal(sendNewSession("o", "/tmp"), false);
  assert.equal(progress.get().size, 0);
});

test("the pending map clears on disconnect (failed results stay)", () => {
  setTransport({ send: () => true });
  setConnection("up");
  sendNewSession("p", "/tmp");
  applyServerMsg({ t: "session.progress", name: "q", step: "failed", code: "busy" });
  setConnection("down");
  assert.equal(progress.get().has("p"), false);
  assert.equal(progress.get().get("q")?.code, "busy");
});

test("a bare limit ends an open dialog; other bare errors stay page errors", () => {
  setTransport({ send: () => true });
  sendNewSession("p", "/tmp");
  applyServerMsg({ t: "error", code: "limit" });
  assert.deepEqual(progress.get().get("p"), { step: "failed", code: "limit" });
  assert.equal(lastError.get(), undefined);
  resetOnLogout();
  setTransport({ send: () => true });
  sendNewSession("p", "/tmp");
  applyServerMsg({ t: "session.progress", name: "p", step: "agent" });
  applyServerMsg({ t: "error", code: "limit" }); // past the first step: a bare limit (e.g. the tree-sub cap) is not this operation's
  assert.equal(progress.get().get("p")?.step, "agent");
  assert.equal(lastError.get()?.code, "limit");
  resetOnLogout();
  setTransport({ send: () => true });
  sendNewSession("p", "/tmp");
  applyServerMsg({ t: "error", code: "failed" });
  assert.equal(progress.get().get("p")?.step, "server");
  assert.equal(lastError.get()?.code, "failed");
  resetOnLogout();
  applyServerMsg({ t: "error", code: "bad_request" }); // nothing in flight: a page error as before
  assert.equal(lastError.get()?.code, "bad_request");
});

test("a pending operation the server never answers ends as failed timeout (no row stuck forever)", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    setTransport({ send: () => true });
    sendNewSession("stuck", "/tmp");
    sendStartSession("stuck2");
    mock.timers.tick(159_000);
    assert.equal(progress.get().get("stuck")?.step, "server");
    mock.timers.tick(2_000);
    assert.deepEqual(progress.get().get("stuck"), { step: "failed", code: "timeout" });
    assert.deepEqual(progress.get().get("stuck2"), { step: "failed", code: "timeout" });
    // an answered operation is not touched by its old timer
    resetOnLogout();
    setTransport({ send: () => true });
    sendNewSession("ok", "/tmp");
    applyServerMsg({ t: "session.progress", name: "ok", step: "done" });
    mock.timers.tick(200_000);
    assert.equal(progress.get().has("ok"), false);
  } finally {
    mock.timers.reset();
  }
});

test("a stop or tree refusal (ref stop:<name> / tree:<name>) never fails a pending new/start; it stays a page error with its ref", () => {
  for (const ref of ["stop:other", "tree:other"]) {
    resetOnLogout();
    setTransport({ send: () => true });
    sendNewSession("p", "/tmp");
    sendStartSession("q");
    applyServerMsg({ t: "error", code: "limit", ref });
    assert.equal(progress.get().get("p")?.step, "server", ref);
    assert.equal(progress.get().get("q")?.step, "server", ref);
    assert.deepEqual(lastError.get(), { code: "limit", ref });
  }
  resetOnLogout();
  setTransport({ send: () => true });
  sendNewSession("p", "/tmp");
  applyServerMsg({ t: "error", code: "bad_request", ref: "stop:other" });
  assert.equal(progress.get().get("p")?.step, "server"); // a ref'd bad_request is not the budget either
});

test("SPIKE usage: a usage message feeds the signal, a malformed one is ignored, logout forgets it", () => {
  const u = { ollama: { state: "ok", plan: "credits", checkedAt: 1, balanceUsd: 72, allowanceUsd: 300, purchasedUsd: 0, from: "a", until: "b" }, claude: { state: "unconfigured" } } as const;
  applyServerMsg({ t: "usage", usage: u as never });
  assert.deepEqual(usage.get(), u);
  applyServerMsg({ t: "usage", usage: undefined as never });
  applyServerMsg({ t: "usage", usage: { ollama: 5, claude: null } as never });
  assert.deepEqual(usage.get(), u);
  resetOnLogout();
  assert.deepEqual(usage.get(), UNKNOWN_USAGE);
  assert.equal(UNKNOWN_USAGE.ollama.state, "unconfigured");
});

test("[lc39] a usage frame's serverNow sets the clock offset; a malformed usage frame or a missing serverNow leaves it", () => {
  const u = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } } as never;
  const skew = () => nowMs() - Date.now();
  applyServerMsg({ t: "usage", usage: u, serverNow: Date.now() + 600_000 });
  assert.ok(Math.abs(skew() - 600_000) < 50);
  applyServerMsg({ t: "usage", usage: undefined as never, serverNow: Date.now() + 5_000 }); // rejected frame: its clock is not trusted either
  applyServerMsg({ t: "usage", usage: u }); // an older server without serverNow
  assert.ok(Math.abs(skew() - 600_000) < 50);
  setServerNow(5_000, 5_000);
});

test("push.state and ref:push errors go to pushHooks, never to the page banner; logout resets the push client", () => {
  const seen: unknown[] = [];
  Object.assign(pushHooks, { state: (s: unknown) => seen.push(["state", s]), error: (c: unknown) => seen.push(["error", c]), reset: () => seen.push("reset") });
  try {
    applyServerMsg({ t: "push.state", available: true, publicKey: "K", subscribed: false });
    applyServerMsg({ t: "push.state", available: false, subscribed: false });
    applyServerMsg({ t: "error", code: "limit", ref: "push" });
    assert.equal(lastError.get(), undefined);
    resetOnLogout();
    assert.deepEqual(seen, [["state", { available: true, publicKey: "K", subscribed: false }], ["state", { available: false, subscribed: false }], ["error", "limit"], "reset"]);
  } finally {
    for (const k of Object.keys(pushHooks)) delete (pushHooks as Record<string, unknown>)[k];
  }
});

test("wantedSubs appends what the replay hooks return, after the subscriptions", () => {
  const hook = () => [{ t: "view" } as const];
  replayHooks.push(hook);
  try {
    wantTree("a");
    assert.deepEqual(wantedSubs(), [{ t: "list.sub" }, { t: "settings.sub" }, { t: "usage.sub" }, { t: "activity.sub" }, { t: "tree.sub", session: "a" }, { t: "view" }]);
  } finally {
    replayHooks.splice(replayHooks.indexOf(hook), 1);
  }
});

test("prompt.result and every error whose ref starts with prompt go to promptHooks, never to the banner or an open lifecycle dialog; down and logout are forwarded", () => {
  const seen: unknown[] = [];
  Object.assign(promptHooks, { result: (m: unknown) => seen.push(["result", m]), error: (r: unknown, c: unknown) => seen.push(["error", r, c]), down: () => seen.push("down"), reset: () => seen.push("reset") });
  try {
    setTransport({ send: () => true });
    sendNewSession("x", "/tmp"); // a dialog waiting at the first step: a bare bad_request would fail it
    applyServerMsg({ t: "prompt.result", session: "s", pane: "w1:p1" });
    applyServerMsg({ t: "error", code: "unconfirmed", ref: "prompt:s/w1:p1" });
    applyServerMsg({ t: "error", code: "bad_request", ref: "prompt" });
    assert.equal(lastError.get(), undefined);
    assert.equal(progress.get().get("x")?.step, "server", "the open dialog was not failed");
    setConnection("up");
    setConnection("down");
    resetOnLogout();
    assert.deepEqual(seen, [["result", { session: "s", pane: "w1:p1" }], ["error", "prompt:s/w1:p1", "unconfirmed"], ["error", "prompt", "bad_request"], "down", "reset"]);
  } finally {
    for (const k of Object.keys(promptHooks)) delete (promptHooks as Record<string, unknown>)[k];
  }
});

test("tab.rename.result and tab: / bare tab errors go to tabHooks, never to the banner or an open lifecycle dialog; tree: refs do not; down and logout are forwarded", () => {
  const seen: unknown[] = [];
  Object.assign(tabHooks, { result: (m: unknown) => seen.push(["result", m]), error: (r: unknown, c: unknown) => seen.push(["error", r, c]), down: () => seen.push("down"), reset: () => seen.push("reset") });
  try {
    setTransport({ send: () => true });
    sendNewSession("x", "/tmp");
    applyServerMsg({ t: "tab.rename.result", session: "s", tab: "w1:t1" });
    applyServerMsg({ t: "error", code: "exists", ref: "tab:s/w1:t1" });
    applyServerMsg({ t: "error", code: "bad_request", ref: "tab" });
    assert.equal(lastError.get(), undefined);
    assert.equal(progress.get().get("x")?.step, "server", "the open dialog was not failed");
    applyServerMsg({ t: "error", code: "failed", ref: "tree:s" });
    assert.equal(lastError.get()?.ref, "tree:s", "a tree: ref is not a tab ref");
    setConnection("up");
    setConnection("down");
    resetOnLogout();
    assert.deepEqual(seen, [["result", { session: "s", tab: "w1:t1" }], ["error", "tab:s/w1:t1", "exists"], ["error", "tab", "bad_request"], "down", "reset"]);
  } finally {
    for (const k of Object.keys(tabHooks)) delete (tabHooks as Record<string, unknown>)[k];
  }
});

test("an error ref `settings` calls the settings hook without a key, `settings:<key>` with the key; neither reaches the banner; other prefixes are not settings refs", () => {
  const seen: unknown[] = [];
  const old = { ...settingsHooks };
  settingsHooks.error = (code, key) => { seen.push([code, key]); };
  try {
    applyServerMsg({ t: "error", code: "limit", ref: "settings" });
    applyServerMsg({ t: "error", code: "bad_request", ref: "settings:usageAlert" });
    applyServerMsg({ t: "error", code: "failed", ref: "settings:order" });
    assert.deepEqual(seen, [["limit", undefined], ["bad_request", "usageAlert"], ["failed", "order"]]);
    assert.equal(lastError.get(), undefined);
    applyServerMsg({ t: "error", code: "failed", ref: "settingsx" });
    assert.equal(seen.length, 3, "settingsx is not a settings ref");
    assert.equal(lastError.get()?.ref, "settingsx");
  } finally { Object.assign(settingsHooks, old); }
});

// ---- start a team (F1) ----
const TEAM_ROLE = { key: "backend", model: "ollama-cloud/glm-5.3", lane: "builds the server side", available: true };

test("team: a Solo sendNewSession is EXACTLY {t,name,cwd} (no team key, byte-identical to before); with roles the exact team message; empty roles are Solo", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  sendNewSession("solo", "/x");
  sendNewSession("solo2", "/x", []);
  sendNewSession("crew", "/x", ["explorer", "tests"]);
  assert.deepEqual(sent[0], { t: "session.new", name: "solo", cwd: "/x" });
  assert.equal(JSON.stringify(sent[0]), '{"t":"session.new","name":"solo","cwd":"/x"}');
  assert.equal("team" in (sent[1] as object), false);
  assert.deepEqual(sent[2], { t: "session.new", name: "crew", cwd: "/x", team: { roles: ["explorer", "tests"] } });
});

test("team: the pending limit is 160 s for Solo and 340 s for a team start (not at 339 999 ms)", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    setTransport({ send: () => true });
    sendNewSession("solo", "/x");
    sendNewSession("crew", "/x", ["backend"]);
    mock.timers.tick(160_000);
    assert.equal(progress.get().get("solo")?.step, "failed");
    assert.equal(progress.get().get("crew")?.step, "server", "a team start waits longer");
    mock.timers.tick(179_999);
    assert.equal(progress.get().get("crew")?.step, "server");
    mock.timers.tick(1);
    assert.deepEqual(progress.get().get("crew"), { step: "failed", code: "timeout" });
  } finally { mock.timers.reset(); }
});

test("team: the `team` step is an entry; failed keeps code and why (an unknown why is dropped)", () => {
  setTransport({ send: () => true });
  sendNewSession("crew", "/x", ["backend"]);
  applyServerMsg({ t: "session.progress", name: "crew", step: "agent" });
  applyServerMsg({ t: "session.progress", name: "crew", step: "team" });
  assert.deepEqual(progress.get().get("crew"), { step: "team" });
  applyServerMsg({ t: "session.progress", name: "crew", step: "failed", code: "forbidden", why: "state_exists" });
  assert.deepEqual(progress.get().get("crew"), { step: "failed", code: "forbidden", why: "state_exists" });
  applyServerMsg({ t: "session.progress", name: "crew", step: "failed", code: "forbidden", why: "rm -rf" as never });
  assert.deepEqual(progress.get().get("crew"), { step: "failed", code: "forbidden" });
});

test("team: `done` with a valid team sets teamResult BEFORE `finished` (a subscriber of finished sees it); an invalid team is dropped", () => {
  setTransport({ send: () => true });
  sendNewSession("crew", "/x", ["backend"]);
  let seen: unknown;
  const off = finished.subscribe(() => { seen = teamResult.get(); });
  applyServerMsg({ t: "session.progress", name: "crew", step: "done", team: { started: 1, failed: [] } });
  off();
  assert.deepEqual(seen, { name: "crew", result: { started: 1, failed: [] } });
  assert.equal(finished.get(), "crew");
  assert.equal(progress.get().get("crew"), undefined);
  resetOnLogout();
  for (const bad of [{ started: 99, failed: [] }, { started: 1, failed: ["Evil"] }, { started: 1, failed: [], extra: 1 }, "x", null, [], { started: 1 }]) {
    applyServerMsg({ t: "session.progress", name: "crew", step: "done", team: bad as never });
    assert.equal(teamResult.get(), undefined, JSON.stringify(bad));
    assert.equal(finished.get(), "crew", "the done itself still counts");
    resetOnLogout();
  }
});

test("team: dismissProgress clears the result of that session only; a new new-session clears an old one; logout clears it", () => {
  setTransport({ send: () => true });
  applyServerMsg({ t: "session.progress", name: "crew", step: "done", team: { started: 1, failed: [] } });
  dismissProgress("other");
  assert.ok(teamResult.get() !== undefined);
  dismissProgress("crew");
  assert.equal(teamResult.get(), undefined);
  applyServerMsg({ t: "session.progress", name: "crew", step: "done", team: { started: 1, failed: [] } });
  sendNewSession("next", "/x");
  assert.equal(teamResult.get(), undefined);
  applyServerMsg({ t: "session.progress", name: "crew", step: "done", team: { started: 1, failed: [] } });
  resetOnLogout();
  assert.equal(teamResult.get(), undefined);
});

test("team: team.catalog valid -> the roles, invalid or roles null -> null (never a half catalogue); undefined until asked", () => {
  assert.equal(teamCatalog.get(), undefined);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
  assert.deepEqual(teamCatalog.get(), [TEAM_ROLE]);
  applyServerMsg({ t: "team.catalog", roles: [{ ...TEAM_ROLE, lane: "bad\u202elane" }] });
  assert.equal(teamCatalog.get(), null);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE, { ...TEAM_ROLE, extra: 1 } as never] });
  assert.equal(teamCatalog.get(), null);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
  applyServerMsg({ t: "team.catalog", roles: null });
  assert.equal(teamCatalog.get(), null);
});

test("team: requestTeamCatalog sends once while pending, nothing offline, again after an answer; logout clears slot and catalogue", () => {
  const sent: unknown[] = [];
  setTransport(undefined);
  requestTeamCatalog();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  requestTeamCatalog();
  requestTeamCatalog();
  assert.deepEqual(sent, [{ t: "team.catalog" }]);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
  requestTeamCatalog();
  assert.equal(sent.length, 2);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
  resetOnLogout();
  assert.equal(teamCatalog.get(), undefined);
});

test("team: a dropped socket forgets a pending catalogue request (the next ask goes out)", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  setConnection("up");
  requestTeamCatalog();
  setConnection("down");
  setConnection("up");
  requestTeamCatalog();
  assert.equal(sent.length, 2);
});

test("team: a catalogue request whose answer never arrives is forgotten after 5 s (the next ask goes out); an answer cancels the timer", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const sent: unknown[] = [];
    setTransport({ send: (m) => { sent.push(m); return true; } });
    requestTeamCatalog();
    mock.timers.tick(4_999);
    requestTeamCatalog();
    assert.equal(sent.length, 1, "still pending at 4 999 ms");
    mock.timers.tick(1);
    requestTeamCatalog();
    assert.equal(sent.length, 2, "forgotten at 5 000 ms");
    applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
    mock.timers.tick(10_000);
    requestTeamCatalog();
    assert.equal(sent.length, 3, "answered: asking again sends, the old timer did not interfere");
    requestTeamCatalog();
    assert.equal(sent.length, 3);
  } finally { mock.timers.reset(); }
});

test("team: every shared TEAM_WHY token is kept on a failed progress (the allowlist is the shared list)", () => {
  setTransport({ send: () => true });
  for (const why of TEAM_WHY) {
    applyServerMsg({ t: "session.progress", name: "crew", step: "failed", code: "forbidden", why });
    assert.equal(progress.get().get("crew")?.why, why);
  }
});

test("ideas: the push, ideas / ideas:<s> errors, down and logout reach ideasHooks; an error never reaches lastError, the banner or an open New-session pending row (the branch sits BEFORE failInFlight)", () => {
  const seen: unknown[] = [];
  Object.assign(ideasHooks, { push: (m: unknown) => seen.push(["push", m]), error: (r: unknown, c: unknown) => seen.push(["error", r, c]), down: () => seen.push("down"), reset: () => seen.push("reset") });
  try {
    setTransport({ send: () => true });
    sendNewSession("x", "/tmp");
    const push = { t: "ideas" as const, session: "s", items: [], doneTotal: 0, skipped: 0, state: "ok" as const };
    applyServerMsg(push);
    applyServerMsg({ t: "error", code: "bad_request", ref: "ideas:s" });
    applyServerMsg({ t: "error", code: "bad_request", ref: "ideas" }); // a parse failure carries no session; still not a New-session failure
    applyServerMsg({ t: "error", code: "full", ref: "ideas:s" });
    assert.equal(lastError.get(), undefined);
    assert.equal(progress.get().get("x")?.step, "server", "the open New-session row survives");
    applyServerMsg({ t: "error", code: "bad_request" }); // a bare error still fails the in-flight New-session as before
    assert.equal(progress.get().get("x")?.step, "failed");
    applyServerMsg({ t: "error", code: "failed", ref: "ideasx" });
    assert.equal(lastError.get()?.ref, "ideasx", "only `ideas` and `ideas:` are ideas refs");
    setConnection("up");
    setConnection("down");
    resetOnLogout();
    const { t: _t, ...rest } = push;
    assert.deepEqual(seen, [["push", rest], ["error", "ideas:s", "bad_request"], ["error", "ideas", "bad_request"], ["error", "ideas:s", "full"], "down", "reset"]);
  } finally {
    for (const k of Object.keys(ideasHooks)) delete (ideasHooks as Record<string, unknown>)[k];
  }
});

// ---- team models [lc51 T6] ----
const M_OPUS = "claude-bridge/claude-opus-5-5";
test("teamMeta: a catalogue answer WITHOUT models leaves models [] (feature detection: no menus, never send); with a clean list and lead it keeps both", () => {
  assert.equal(teamMeta.get(), undefined);
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE] });
  assert.deepEqual(teamMeta.get(), { models: [] });
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE], models: [M_OPUS, "ollama-cloud/glm-5.3"], lead: "claude-bridge/claude-sonnet-5-5" });
  assert.deepEqual(teamMeta.get(), { models: [M_OPUS, "ollama-cloud/glm-5.3"], lead: "claude-bridge/claude-sonnet-5-5" });
});

test("teamMeta: hostile models (not an array, a bad id, 33 entries, non-strings) are dropped as a whole; a bad lead is dropped alone", () => {
  const meta = (models: unknown, lead?: unknown) => { applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE], models, lead } as never); return teamMeta.get(); };
  assert.deepEqual(meta("x"), { models: [] });
  assert.deepEqual(meta({ 0: M_OPUS }), { models: [] });
  assert.deepEqual(meta([M_OPUS, "a=b"]), { models: [] }, "one bad id drops the list");
  assert.deepEqual(meta([M_OPUS, 3]), { models: [] });
  assert.deepEqual(meta(Array.from({ length: 33 }, (_, i) => `m/x${i}`)), { models: [] });
  assert.equal(meta(Array.from({ length: 32 }, (_, i) => `m/x${i}`))!.models.length, 32, "positive control: 32 is fine");
  assert.deepEqual(meta([M_OPUS], "a b"), { models: [M_OPUS] }, "a bad lead is dropped, the list stays");
  assert.deepEqual(meta([M_OPUS], 7), { models: [M_OPUS] });
});

test("teamMeta is cleared on logout like teamCatalog", () => {
  applyServerMsg({ t: "team.catalog", roles: [TEAM_ROLE], models: [M_OPUS] });
  assert.ok(teamMeta.get() !== undefined);
  resetOnLogout();
  assert.equal(teamMeta.get(), undefined);
});

test("team models on the wire: none -> team:{roles} exactly as before; with models -> team:{roles, models}, container after team; Solo never carries models", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  sendNewSession("a", "/x", ["backend"]);
  sendNewSession("b", "/x", ["backend"], undefined, {});
  sendNewSession("c", "/x", ["backend"], undefined, { backend: M_OPUS });
  sendNewSession("d", "/x", ["backend"], true, { backend: M_OPUS, lead: M_OPUS });
  sendNewSession("e", "/x", undefined, undefined, { backend: M_OPUS });
  sendNewSession("f", "/x", [], true, { lead: M_OPUS });
  assert.equal(JSON.stringify(sent[0]), '{"t":"session.new","name":"a","cwd":"/x","team":{"roles":["backend"]}}');
  assert.equal(JSON.stringify(sent[1]), JSON.stringify(sent[0]).replace('"a"', '"b"'), "an empty models object is no models");
  assert.equal(JSON.stringify(sent[2]), `{"t":"session.new","name":"c","cwd":"/x","team":{"roles":["backend"],"models":{"backend":"${M_OPUS}"}}}`);
  assert.equal(JSON.stringify(sent[3]), `{"t":"session.new","name":"d","cwd":"/x","team":{"roles":["backend"],"models":{"backend":"${M_OPUS}","lead":"${M_OPUS}"}},"container":true}`);
  assert.equal(JSON.stringify(sent[4]), '{"t":"session.new","name":"e","cwd":"/x"}');
  assert.equal(JSON.stringify(sent[5]), '{"t":"session.new","name":"f","cwd":"/x","container":true}');
});

// ---- [lc54] the `timeline` message ----
test("timeline: a valid body reaches timelineHooks.snapshot (model checked with TEAM_MODEL_RE), an invalid one is a bad_request error, a bad model too", async () => {
  const { timelineHooks } = await import("./store.ts");
  const snaps: unknown[] = [];
  const errs: unknown[][] = [];
  const old = { ...timelineHooks };
  timelineHooks.snapshot = (a) => { snaps.push(a); };
  timelineHooks.error = (...a) => { errs.push(a); };
  try {
    const ok = { t: "timeline", from: 1, to: 9, partial: false, reading: false, skipped: 0, lanes: [{ group: "g", role: "r", bars: [{ s: 1, e: 2, n: 1, usd: 0, model: "claude-opus-4" }], marks: [] }], links: [] };
    applyServerMsg(ok as never);
    assert.equal(snaps.length, 1);
    assert.deepEqual((snaps[0] as { lanes: { bars: { model: string }[] }[] }).lanes[0]!.bars[0]!.model, "claude-opus-4");
    for (const bad of [{ ...ok, to: 0 }, { ...ok, lanes: "x" }, { ...ok, lanes: [{ ...ok.lanes[0], bars: [{ s: 1, e: 2, n: 1, usd: 0, model: "bad model <b>" }] }] }, { t: "timeline" }]) applyServerMsg(bad as never);
    assert.equal(snaps.length, 1, "nothing invalid became a snapshot");
    assert.deepEqual(errs, [["bad_request"], ["bad_request"], ["bad_request"], ["bad_request"]]);
  } finally { Object.assign(timelineHooks, old); }
});

// ---- [lc59 F1] the `queue` message and its refusals ----
test("queue: a real frame reaches queueHooks.snapshot(answer, session); a stray key, a bad session or a bad body is bad_request and never a snapshot", async () => {
  const { queueHooks } = await import("./store.ts");
  const snaps: unknown[][] = [];
  const errs: unknown[][] = [];
  const old = { ...queueHooks };
  queueHooks.snapshot = (...a) => { snaps.push(a); };
  queueHooks.error = (...a) => { errs.push(a); };
  try {
    const body = { state: "ok", holdAll: false, skipped: 0, workers: [] };
    applyServerMsg({ t: "queue", session: "a", ...body } as never);
    assert.deepEqual(snaps, [[body, "a"]]);
    for (const bad of [{ t: "queue", session: "a", ...body, extra: 1 }, { t: "queue", session: "../x", ...body }, { t: "queue", ...body }, { t: "queue", session: "a", ...body, workers: "x" }, { t: "queue", session: "a" }]) applyServerMsg(bad as never);
    assert.equal(snaps.length, 1, "nothing invalid became a snapshot");
    assert.deepEqual(errs, [["bad_request"], ["bad_request"], ["bad_request"], ["bad_request"], ["bad_request"]]);
  } finally { Object.assign(queueHooks, old); }
});

test("queue.get refusal: error(code) before failInFlight, never lastError, an open dialog survives; a bare bad_request goes to error(code, true) only while inFlight()", async () => {
  const { queueHooks } = await import("./store.ts");
  const errs: unknown[][] = [];
  const old = { ...queueHooks };
  let flying = false;
  queueHooks.error = (...a) => { errs.push(a); };
  queueHooks.inFlight = () => flying;
  try {
    setTransport({ send: () => true });
    sendNewSession("p", "/tmp");
    applyServerMsg({ t: "error", code: "limit", ref: "queue.get" } as never);
    assert.deepEqual(errs, [["limit"]]);
    assert.equal(lastError.get(), undefined);
    assert.equal(progress.get().get("p")?.step, "server", "the open dialog survived");
    flying = true;
    applyServerMsg({ t: "error", code: "bad_request" } as never);
    assert.deepEqual(errs.at(-1), ["bad_request", true]);
    assert.equal(progress.get().get("p")?.step, "server");
    flying = false;
    applyServerMsg({ t: "error", code: "bad_request" } as never);
    assert.equal(errs.length, 2, "not in flight: not ours");
    assert.equal(progress.get().get("p")?.step, "failed");
  } finally { Object.assign(queueHooks, old); }
});
