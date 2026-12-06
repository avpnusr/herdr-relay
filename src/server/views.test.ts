import { test } from "node:test";
import assert from "node:assert/strict";
import { createViewRegistry } from "./views.ts";

test("a view is fresh at 44 999 ms and stale at 45 001 ms", () => {
  let t = 0;
  const r = createViewRegistry({ now: () => t });
  r.set({}, { session: "webui-test-1", tab: "w1:t1" });
  t = 44_999;
  assert.equal(r.fresh("webui-test-1", "w1:t1"), true);
  t = 45_001;
  assert.equal(r.fresh("webui-test-1", "w1:t1"), false);
});

test("last value per id wins", () => {
  let t = 0;
  const r = createViewRegistry({ now: () => t });
  const id = {};
  r.set(id, { session: "webui-test-1", tab: "w1:t1" });
  r.set(id, { session: "webui-test-2", tab: "w2:t2" });
  assert.equal(r.fresh("webui-test-1", "w1:t1"), false);
  assert.equal(r.fresh("webui-test-2", "w2:t2"), true);
});

test("set(id, undefined) and clear(id) end a view", () => {
  const r = createViewRegistry({ now: () => 0 });
  const a = {};
  const b = {};
  r.set(a, { session: "webui-test-1", tab: "w1:t1" });
  r.set(b, { session: "webui-test-1", tab: "w1:t1" });
  r.set(a, undefined);
  assert.equal(r.fresh("webui-test-1", "w1:t1"), true); // b still holds it
  r.clear(b);
  assert.equal(r.fresh("webui-test-1", "w1:t1"), false);
});

test("another id's entry on the same tab keeps it fresh; another tab does not", () => {
  const r = createViewRegistry({ now: () => 0 });
  const a = {};
  const b = {};
  r.set(a, { session: "webui-test-1", tab: "w1:t1" });
  r.set(b, { session: "webui-test-1", tab: "w1:t1" });
  r.set(a, undefined);
  assert.equal(r.fresh("webui-test-1", "w1:t1"), true);
  assert.equal(r.fresh("webui-test-1", "w2:t2"), false);
});
