import { test } from "node:test";
import assert from "node:assert/strict";
import { canConfirm, canDelete, canStart, failedProgress, pendingRows, sortSessions } from "./sessions.ts";
import type { SessionState, SessionSummary } from "../../src/shared/protocol.ts";

const s = (name: string, state: SessionState = "running", blocked = 0): SessionSummary => ({
  name, state, directory: "/x", counts: { idle: 0, working: 0, blocked, done: 0, unknown: 0 },
});
const names = (l: SessionSummary[]) => l.map((x) => x.name);

test("sortSessions puts sessions with blocked agents first", () => {
  assert.deepEqual(names(sortSessions([s("a"), s("b", "running", 1), s("c", "running", 3)], [])), ["c", "b", "a"]);
});

test("sortSessions: running before stopped, then by name", () => {
  assert.deepEqual(names(sortSessions([s("z", "stopped"), s("b"), s("a", "stopped"), s("c")], [])), ["b", "c", "a", "z"]);
});

test("sortSessions does not mutate its input", () => {
  const input = [s("b"), s("a")];
  sortSessions(input, []);
  sortSessions(input, ["a"]);
  assert.deepEqual(names(input), ["b", "a"]);
});

test("sortSessions with an order: listed by position, unlisted after them by name, unknown names ignored", () => {
  const l = [s("a"), s("b"), s("c"), s("d")];
  assert.deepEqual(names(sortSessions(l, ["c", "a"])), ["c", "a", "b", "d"]);
  assert.deepEqual(names(sortSessions([s("a"), s("z"), s("b")], ["gone", "a"])), ["a", "b", "z"]);
  assert.deepEqual(names(sortSessions([s("q"), s("c"), s("b")], ["b"])), ["b", "c", "q"], "unlisted by name, not by blocked count");
});

test("sortSessions with an order: blocked sessions do not float and a stopped session keeps its place", () => {
  const l = [s("a"), s("b", "running", 3), s("c", "stopped")];
  assert.deepEqual(names(sortSessions(l, ["a", "c", "b"])), ["a", "c", "b"]);
  assert.deepEqual(names(sortSessions(l, ["c", "a"])), ["c", "a", "b"]);
});

test("sortSessions: a duplicate in the order (defensive) is first wins", () => {
  assert.deepEqual(names(sortSessions([s("a"), s("b"), s("c")], ["b", "a", "b"])), ["b", "a", "c"]);
});

// canConfirm lives here (not in StopDialog.tsx) because node --test cannot load .tsx
test("StopDialog confirm is disabled until typed name matches", () => {
  assert.equal(canConfirm("myproject", ""), false);
  assert.equal(canConfirm("myproject", "myproject "), false);
  assert.equal(canConfirm("myproject", "Myproject"), false);
  assert.equal(canConfirm("myproject", "myproject"), true);
  assert.equal(canConfirm("", ""), false); // no name, nothing to stop
});

test("delete is offered only for stopped non-default sessions", () => {
  assert.equal(canDelete({ ...s("a", "stopped") }), true);
  assert.equal(canDelete({ ...s("a", "stopped"), default: true }), false);
  for (const st of ["running", "disconnected", "incompatible"] as const) assert.equal(canDelete(s("a", st)), false, st);
});

test("start is offered only for stopped sessions", () => {
  assert.equal(canStart(s("a", "stopped")), true);
  assert.equal(canStart({ ...s("a", "stopped"), default: true }), true); // the default session can be started
  for (const st of ["running", "disconnected", "incompatible"] as const) assert.equal(canStart(s("a", st)), false, st);
});

test("pending rows: in-flight names missing from the list; failed ones are banners, not rows", () => {
  const m = new Map<string, { step: "server" | "workspace" | "agent" | "failed"; code?: "busy" }>([
    ["new1", { step: "agent" }], ["listed", { step: "server" }], ["bad", { step: "failed", code: "busy" }],
  ]);
  assert.deepEqual(pendingRows(m, [s("listed", "stopped")]), [{ name: "new1", step: "agent" }]);
  assert.deepEqual(failedProgress(m), [["bad", { step: "failed", code: "busy" }]]);
});
