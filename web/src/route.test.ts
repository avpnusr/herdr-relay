import { test } from "node:test";
import assert from "node:assert/strict";
import { activityHref, ideasHref, parseRoute, sessionHref, tabHref } from "./route.ts";

test("route parses #/, #/s/x, #/s/x/t/w1:t1, #/s/x/t/w1:t1/p/w1:p1, legacy #/s/x/p/w1:p1", () => {
  assert.deepEqual(parseRoute("#/"), { name: "home" });
  assert.deepEqual(parseRoute(""), { name: "home" });
  assert.deepEqual(parseRoute("#/s/x"), { name: "session", session: "x" });
  assert.deepEqual(parseRoute("#/s/x/t/w1:t1"), { name: "tab", session: "x", tab: "w1:t1" });
  assert.deepEqual(parseRoute("#/s/x/t/w1%3At1/p/w1%3Ap1"), { name: "tab", session: "x", tab: "w1:t1", pane: "w1:p1" });
  assert.deepEqual(parseRoute("#/s/webui-test-1/t/wA:tB/p/w1:p1"), { name: "tab", session: "webui-test-1", tab: "wA:tB", pane: "w1:p1" });
  assert.deepEqual(parseRoute("#/s/x/p/w1:p1"), { name: "legacy", session: "x", pane: "w1:p1" });
});

test("#/attention goes home (the page is gone, the sidebar replaces it)", () => {
  assert.deepEqual(parseRoute("#/attention"), { name: "home" });
});

test("hostile and malformed hashes go home", () => {
  for (const h of [
    "#/wat", "#/s/", "#/s/a%2Fb", "#/s/..", "#/s/a..b", "#/s/%2e%2e%2fx", "#/s/-x",
    "#/s/x/t/", "#/s/x/t/-x", "#/s/x/t/../x", "#/s/x/t/w1:p1", "#/s/x/t/w1:t1;rm", "#/s/x/t/w1:t1/p/", "#/s/x/t/w1:t1/p/-x", "#/s/x/t/w1:t1/p/w1:t1",
    "#/s/x/t/w1:t1/p/w1:p1/extra", "#/s/x/t/w1:t1/x/w1:p1", "#/s/x/p/..%2Fx", "#/s/x/p/w1:p1;rm", "#/s/x/p/w1:t1", "#/s/x/q",
    "#/s/%E0%A4%A", "#/s/x/t/%E0%A4%A", "#/s/x/p/%E0%A4%A", "javascript:alert(1)", "#/s/x?y=1",
  ]) {
    assert.deepEqual(parseRoute(h), { name: "home" }, h);
  }
});

test("hrefs round-trip through parseRoute", () => {
  assert.deepEqual(parseRoute(sessionHref("default")), { name: "session", session: "default" });
  assert.deepEqual(parseRoute(tabHref("default", "w1:t2")), { name: "tab", session: "default", tab: "w1:t2" });
  assert.deepEqual(parseRoute(tabHref("default", "w1:t2", "w1:p3")), { name: "tab", session: "default", tab: "w1:t2", pane: "w1:p3" });
  assert.equal(tabHref("a", "w1:t1", "w1:p1"), "#/s/a/t/w1%3At1/p/w1%3Ap1");
});

test("the ideas route: #/s/x/ideas parses; a trailing slash, a bad session or extra segments go home; the other routes are unchanged", () => {
  assert.deepEqual(parseRoute("#/s/x/ideas"), { name: "ideas", session: "x" });
  assert.deepEqual(parseRoute("#/s/webui-test-1/ideas"), { name: "ideas", session: "webui-test-1" });
  for (const h of ["#/s/x/ideas/", "#/s/../ideas", "#/s/-x/ideas", "#/s/a%2Fb/ideas", "#/s/%E0%A4%A/ideas", "#/s/x/ideas/more", "#/s/x/idea", "#/s/x/ideas?y=1", "#/s//ideas"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(parseRoute("#/s/x"), { name: "session", session: "x" });
  assert.deepEqual(parseRoute("#/s/x/t/w1:t1"), { name: "tab", session: "x", tab: "w1:t1" });
});

test("ideasHref round-trips through parseRoute", () => {
  assert.equal(ideasHref("a"), "#/s/a/ideas");
  assert.deepEqual(parseRoute(ideasHref("default")), { name: "ideas", session: "default" });
  assert.deepEqual(parseRoute(ideasHref("webui-test-1")), { name: "ideas", session: "webui-test-1" });
});

test("the activity route: #/activity parses; a trailing slash, extra segments, a query, another case go home; a session called `activity` is a session route; every other route is unchanged", () => {
  assert.deepEqual(parseRoute("#/activity"), { name: "activity" });
  for (const h of ["#/activity/", "#/activity/x", "#/activity?a=1", "#/Activity", "#/activity#x", "#/activityx", "#/ activity"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(parseRoute("#/s/activity"), { name: "session", session: "activity" });
  assert.deepEqual(parseRoute("#/s/activity/ideas"), { name: "ideas", session: "activity" });
  assert.deepEqual(parseRoute("#/"), { name: "home" });
});

test("activityHref round-trips through parseRoute", () => {
  assert.deepEqual(parseRoute(activityHref), { name: "activity" });
});
