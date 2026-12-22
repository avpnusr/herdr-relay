// store.ts routing of the lc64 team-conversation frames and errors [F4a]: both ref forms are taken before lastError / failInFlight.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { feedFrame, threadFrame } from "../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { applyServerMsg, feedHooks, lastError, threadHooks } from "./store.ts";
import "./threadstore.ts";
import "./feedstore.ts";
import { putTree, setup, teardown } from "./teampolltest.ts";
import { holdFeed } from "./feedstore.ts";
import { holdThread, threadOf, threads } from "./threadstore.ts";

beforeEach(() => { setup(); putTree("s1", "w1:p1", "pi"); });
afterEach(teardown);
const err = (code: string, ref?: string): void => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) } as ServerMsg);

test("pane.thread and team.messages frames reach their hooks (frames from the server's own builders)", () => {
  const seen: unknown[] = [];
  const o = { a: threadHooks.answer, b: feedHooks.answer };
  threadHooks.answer = (m) => { seen.push(m); };
  feedHooks.answer = (m) => { seen.push(m); };
  const t = threadFrame("s1", "w1:p1", { same: true, version: "v" });
  const f = feedFrame("s1", { same: true, version: "v" });
  applyServerMsg(t as ServerMsg);
  applyServerMsg(f as ServerMsg);
  threadHooks.answer = o.a; feedHooks.answer = o.b;
  assert.deepEqual(seen, [t, f]);
});

test("both ref forms of both families go to the hooks and never to lastError", () => {
  const seen: string[] = [];
  const o = { a: threadHooks.error, b: feedHooks.error };
  threadHooks.error = (ref, code) => { seen.push(`${ref}|${code}`); };
  feedHooks.error = (ref, code) => { seen.push(`${ref}|${code}`); };
  for (const ref of ["thread", "thread:s1/w1:p1", "feed", "feed:s1"]) err("limit", ref);
  threadHooks.error = o.a; feedHooks.error = o.b;
  assert.deepEqual(seen, ["thread|limit", "thread:s1/w1:p1|limit", "feed|limit", "feed:s1|limit"]);
  assert.equal(lastError.get(), undefined);
});

test("a lookalike ref (threadx, feeds) is not taken; it reaches lastError", () => {
  err("failed", "threadx");
  assert.equal(lastError.get()?.ref, "threadx");
  err("failed", "feeds");
  assert.equal(lastError.get()?.ref, "feeds");
});

test("with the stores loaded, a thread error with a ref ends the wait without touching lastError", () => {
  holdThread("s1", "w1:p1");
  holdFeed("s1");
  err("bad_request", "thread:s1/w1:p1");
  assert.equal(threadOf(threads.get(), "s1", "w1:p1")?.status, "none");
  assert.equal(lastError.get(), undefined);
});
