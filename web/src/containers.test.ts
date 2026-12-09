import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { CONTAINER_WHY, type ContainersStatus } from "../../src/shared/containers.ts";
import { containerChoice, containerFlag, containerRefusalText, containersStatus, isContainerSession, requestContainersStatus, validContainersStatus, WHY_TEXT } from "./containers.ts";
import { GIT_TAMPER_TEXT } from "../../src/server/gitguard.ts";
import { applyServerMsg, containersHooks, lastError, progress, resetOnLogout, sendNewSession, setTransport } from "./store.ts";

const st = (over: Partial<ContainersStatus> = {}): ContainersStatus => ({ enabled: true, ok: true, containerSessions: [], ...over });

beforeEach(() => resetOnLogout());
afterEach(() => resetOnLogout());

test("containerChoice: undefined -> hidden; enabled:false -> hidden and no text; enabled + ok -> shown, enabled; Team mode -> shown, disabled, the fixed team text", () => {
  assert.deepEqual(containerChoice(undefined, false), { show: false, disabled: false });
  assert.deepEqual(containerChoice(st({ enabled: false, ok: false, why: "off" }), false), { show: false, disabled: false });
  assert.deepEqual(containerChoice(st(), false), { show: true, disabled: false });
  assert.deepEqual(containerChoice(st(), true), { show: true, disabled: true, text: WHY_TEXT.team_container });
  assert.equal(WHY_TEXT.team_container, "Teams do not run in containers yet.");
});

test("containerChoice: enabled but NOT ok -> no checkbox, a one-line hint with the fixed text of the reason; `net` (no proxy) hides the option", () => {
  for (const why of CONTAINER_WHY) {
    const c = containerChoice(st({ ok: false, why }), false);
    assert.equal(c.show, false, why);
    assert.equal(c.text, WHY_TEXT[why], why);
  }
  assert.equal(containerChoice(st({ ok: false, why: "net" }), true).show, false, "the option is unreachable without the proxy, in Team mode too");
  assert.equal(containerChoice(st({ ok: false }), false).text, WHY_TEXT.off, "no why: the generic reason");
});

test("WHY_TEXT: a non-empty fixed text for EVERY token of CONTAINER_WHY and no other key (guard against drift); no paths or separators in the texts", () => {
  assert.deepEqual(Object.keys(WHY_TEXT).sort(), [...CONTAINER_WHY].sort());
  for (const why of CONTAINER_WHY) {
    assert.ok(WHY_TEXT[why].length > 10, why);
    assert.doesNotMatch(WHY_TEXT[why], /\/home|\/etc|\/proc|\/run|\.sock|\\|[\r\n]/, why);
  }
  assert.equal(WHY_TEXT.git, "The project's .git/config changed since the last container run: review it, then remove and recreate the container session.");
  assert.equal(WHY_TEXT.cap, "The container session limit is reached. Delete one first.", "a stopped container session still counts against the cap");
  assert.equal(WHY_TEXT.git.replace(/^T/, "t").replace(/\.$/, ""), GIT_TAMPER_TEXT, "the dialog and the server say the same");
  assert.match(WHY_TEXT.mode, /Check the server log\.$/, "an unreadable mode file names the next step");
  assert.equal(WHY_TEXT.root, "This folder is not allowed for container sessions.");
});

test("containerRefusalText: a known token -> its text; anything else (a team token, undefined, a prototype name) -> undefined so the generic code text applies", () => {
  assert.equal(containerRefusalText("root"), WHY_TEXT.root);
  for (const bad of [undefined, "", "coord", "constructor", "toString", "__proto__"]) assert.equal(containerRefusalText(bad), undefined, String(bad));
});

test("isContainerSession: an array membership (a session called `constructor` is not a prototype member); undefined status -> false", () => {
  const s = st({ containerSessions: ["a", "b"] });
  assert.equal(isContainerSession(s, "a"), true);
  assert.equal(isContainerSession(s, "c"), false);
  for (const n of ["constructor", "toString", "__proto__", "length"]) assert.equal(isContainerSession(s, n), false, n);
  assert.equal(isContainerSession(st({ containerSessions: ["constructor"] }), "constructor"), true, "an actual entry is found");
  assert.equal(isContainerSession(undefined, "a"), false);
});

test("validContainersStatus: a good status is copied; every malformed shape is undefined and never throws", () => {
  assert.deepEqual(validContainersStatus({ enabled: true, ok: false, why: "net", containerSessions: ["a"] }), { enabled: true, ok: false, why: "net", containerSessions: ["a"] });
  assert.deepEqual(validContainersStatus({ enabled: false, ok: false, containerSessions: [], extra: "x" }), { enabled: false, ok: false, containerSessions: [] }, "unknown keys are dropped");
  const many = Array.from({ length: 201 }, (_, i) => `s${i}`);
  for (const bad of [
    null, undefined, 5, "x", [], { enabled: "yes", ok: true, containerSessions: [] }, { enabled: true, ok: 1, containerSessions: [] },
    { enabled: true, ok: true, why: "nope", containerSessions: [] }, { enabled: true, ok: true, why: "constructor", containerSessions: [] }, { enabled: true, ok: true, why: 5, containerSessions: [] },
    { enabled: true, ok: true, containerSessions: "a" }, { enabled: true, ok: true, containerSessions: { length: 0 } }, { enabled: true, ok: true },
    { enabled: true, ok: true, containerSessions: ["a/b"] }, { enabled: true, ok: true, containerSessions: [".."] }, { enabled: true, ok: true, containerSessions: [5] },
    { enabled: true, ok: true, containerSessions: many },
  ]) assert.equal(validContainersStatus(bad), undefined, JSON.stringify(bad)?.slice(0, 60));
  assert.equal(validContainersStatus({ enabled: true, ok: true, containerSessions: many.slice(0, 200) })?.containerSessions.length, 200, "200 is the cap, inclusive");
});

test("store hook: a status sets the signal; a malformed one is dropped without throwing and keeps the last good one; resetOnLogout clears it", () => {
  containersHooks.status!({ enabled: true, ok: true, containerSessions: ["a"] });
  assert.deepEqual(containersStatus.get(), { enabled: true, ok: true, containerSessions: ["a"] });
  for (const bad of [{ enabled: true, ok: true, why: "nope", containerSessions: [] }, { enabled: true, ok: true, containerSessions: "x" }, { enabled: true, ok: true, containerSessions: ["a/b"] }, null]) {
    assert.doesNotThrow(() => containersHooks.status!(bad));
  }
  assert.deepEqual(containersStatus.get(), { enabled: true, ok: true, containerSessions: ["a"] });
  resetOnLogout();
  assert.equal(containersStatus.get(), undefined);
  assert.equal(isContainerSession(containersStatus.get(), "a"), false);
});

test("requestContainersStatus sends {t:'containers.status'} and is false while the socket is down or absent", () => {
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  assert.equal(requestContainersStatus(), true);
  assert.deepEqual(sent, [{ t: "containers.status" }]);
  setTransport({ send: () => false });
  assert.equal(requestContainersStatus(), false);
  setTransport(undefined);
  assert.equal(requestContainersStatus(), false, "no transport (logged out / before the connection exists): nothing is sent");
});

test("a `containers` message sets the status signal; a malformed push keeps the last good status (never throws)", () => {
  applyServerMsg({ t: "containers", status: { enabled: true, ok: true, containerSessions: ["a"] } });
  assert.deepEqual(containersStatus.get(), { enabled: true, ok: true, containerSessions: ["a"] });
  for (const bad of [{ enabled: true, ok: true, why: "nope", containerSessions: [] }, { enabled: true, ok: true, containerSessions: "x" }, { enabled: true, ok: true, containerSessions: ["a/b"] }, null, 5]) {
    assert.doesNotThrow(() => applyServerMsg({ t: "containers", status: bad } as never));
  }
  assert.deepEqual(containersStatus.get(), { enabled: true, ok: true, containerSessions: ["a"] });
  applyServerMsg({ t: "containers", status: { enabled: true, ok: false, why: "net", containerSessions: [] } });
  assert.deepEqual(containersStatus.get(), { enabled: true, ok: false, why: "net", containerSessions: [] }, "a valid push replaces it");
});

test("a `containers` message never touches the stream map (it carries no sid) and resetOnLogout clears the status", () => {
  applyServerMsg({ t: "containers", status: { enabled: true, ok: true, containerSessions: [] } });
  assert.ok(containersStatus.get() !== undefined);
  resetOnLogout();
  assert.equal(containersStatus.get(), undefined);
});

test("an error with ref `containers` goes to the containers hook: it never ends an in-flight HOST session.new, never raises the banner; a BARE limit still does (the contrast that made this routing necessary)", () => {
  setTransport({ send: () => true });
  sendNewSession("hostone", "/x");
  assert.equal(progress.get().get("hostone")?.step, "server");
  applyServerMsg({ t: "error", code: "limit", ref: "containers" });
  applyServerMsg({ t: "error", code: "bad_request", ref: "containers" });
  assert.equal(progress.get().get("hostone")?.step, "server", "still at the first step");
  assert.equal(lastError.get(), undefined, "no page banner");
  applyServerMsg({ t: "error", code: "limit" });
  assert.equal(progress.get().get("hostone")?.step, "failed", "the bare error path is unchanged (GUARD)");
});

test("containerFlag: ONE rule for the literal true (the dialog and Shell use it): ticked AND offered AND enabled; picked roles (Team) disable it; no status / not ok / no proxy / not ticked -> undefined", () => {
  const ok = st();
  const table: [string, boolean, ContainersStatus | undefined, string[] | undefined, true | undefined][] = [
    ["ticked, ok, solo (roles undefined)", true, ok, undefined, true],
    ["ticked, ok, zero roles (a Solo start)", true, ok, [], true],
    ["unticked, ok", false, ok, undefined, undefined],
    ["ticked, picked roles = Team", true, ok, ["r1"], undefined],
    ["ticked, status undefined", true, undefined, undefined, undefined],
    ["ticked, not enabled", true, st({ enabled: false, ok: false, why: "off" }), undefined, undefined],
    ["ticked, enabled but not ok (net: no proxy)", true, st({ ok: false, why: "net" }), undefined, undefined],
    ["ticked, enabled but not ok (root)", true, st({ ok: false, why: "root" }), [], undefined],
    ["unticked, not ok", false, st({ ok: false, why: "net" }), undefined, undefined],
  ];
  for (const [name, ticked, s, roles, want] of table) assert.equal(containerFlag(ticked, s, roles), want, name);
});
