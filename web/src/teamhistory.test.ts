// [lc94-p12] Who has left, what changed in the team, and the former member's conversation (read only).
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { formerThreadFrame } from "../../src/shared/teamfeed.ts";
import { membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import { parseClientMsg, type ServerMsg } from "../../src/shared/protocol.ts";
import { changeRows, formerList } from "./teamhistory.ts";
import { applyServerMsg, lastError } from "./store.ts";
import { formerPane, holdThread, loadOlder, THREAD_POLL_MS, threadOf, threads } from "./threadstore.ts";
import { asks, rig, setup, teardown } from "./teampolltest.ts";

const person = (key: string, name: string, over: Record<string, unknown> = {}) => ({ key, name, avatar: "kit", role: "Developer", joinedAt: 10, ...over });
const member = (key: string, name: string) => person(key, name, { access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", pane: "w1:p2" });
function state() {
  const r = parseRecord({
    v: 1, session: "shop", dir: "/x", prefix: "shop", rev: 3, order: ["backend"], sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false }, members: [member("backend", "Kit")],
    former: [person("docs", "Lime", { leftAt: 100 }), person("tests", "Pip", { leftAt: 300 })],
    history: [{ at: 20, kind: "joined", key: "backend" }, { at: 30, kind: "edited", key: "backend", fields: ["name", "text", "model"] }, { at: 90, kind: "leaving", key: "docs" }, { at: 100, kind: "left", key: "docs" }, { at: 300, kind: "left", key: "tests" }],
  })!;
  assert.ok(r, "a valid record");
  return membersStateOf(r, true);
}

test("former members: who left last comes first", () => {
  assert.deepEqual(formerList(state()).map((f) => f.key), ["tests", "docs"]);
  assert.deepEqual(formerList(undefined), []);
});

test("team changes: joined, edited, leaving, left within the range, newest first, with names that still resolve", () => {
  const all = changeRows(state(), 0, 1000);
  assert.deepEqual(all.map((c) => [c.name, c.text]), [
    ["Pip", "left the team"],
    ["Lime", "left the team"],
    ["Lime", "leaves when the current work is done"],
    ["Kit", "was edited: name, instructions, model"],
    ["Kit", "joined the team"],
  ]);
  assert.equal(all[0]!.avatar, "kit");
  assert.deepEqual(changeRows(state(), 25, 95).map((c) => c.at), [90, 30]);
  assert.deepEqual(changeRows(undefined, 0, 1), []);
});

beforeEach(() => { setup(); });
afterEach(teardown);
const P = formerPane("docs");
const cur = () => threadOf(threads.get(), "shop", P);

test("a former conversation: asked once by key, never polled, no older pages", () => {
  const release = holdThread("shop", P);
  assert.deepEqual(rig.sent, [{ t: "pane.thread", session: "shop", former: "docs" }]);
  assert.ok(parseClientMsg(JSON.stringify(rig.sent[0])));
  applyServerMsg(formerThreadFrame("shop", "docs", { entries: [{ k: "assistant", at: 5, text: "Done." }], more: true, version: "v1" }) as ServerMsg);
  assert.equal(cur()?.status, "ok");
  assert.equal(cur()?.entries.length, 1);
  mock.timers.tick(THREAD_POLL_MS * 5);
  loadOlder("shop", P);
  assert.equal(rig.sent.length, 1);
  release();
  assert.equal(cur(), undefined);
});

test("no conversation or a failed read: none, not asked again, no banner", () => {
  for (const code of ["no_conversation", "failed", "limit"] as const) {
    lastError.set(undefined);
    const release = holdThread("shop", P);
    applyServerMsg({ t: "error", code, ref: "thread:shop/former/docs" });
    assert.equal(cur()?.status, "none", code);
    const n = asks("pane.thread");
    mock.timers.tick(THREAD_POLL_MS * 5);
    assert.equal(asks("pane.thread"), n, code);
    assert.equal(lastError.get(), undefined);
    release();
  }
});
