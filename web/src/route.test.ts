import { test } from "node:test";
import assert from "node:assert/strict";
import { ideasHref, parseRoute, replyHref, roomDecisionsHref, roomHref, sessionHref, tabHref, terminalsHref, timelineHref, usageHref } from "./route.ts";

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

test("the timeline route: #/timeline parses, and an OLD #/activity bookmark opens it too; a trailing slash, extra segments, another case go home (only #/activity takes a query); a session called `timeline` or `activity` is a session route; every other route is unchanged", () => {
  assert.deepEqual(parseRoute("#/timeline"), { name: "timeline" });
  assert.deepEqual(parseRoute("#/activity"), { name: "timeline", activity: true }, "Highlights [lc98]");
  assert.deepEqual(parseRoute("#/activity?view=mission&q=a+b"), { name: "timeline", activity: true, query: "view=mission&q=a+b" });
  for (const base of ["timeline", "activity"]) {
    for (const h of [`#/${base}/`, `#/${base}/x`, ...(base === "timeline" ? [`#/${base}?a=1`] : []), `#/${base[0]!.toUpperCase()}${base.slice(1)}`, `#/${base}#x`, `#/${base}x`, `#/ ${base}`]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
    assert.deepEqual(parseRoute(`#/s/${base}`), { name: "session", session: base });
    assert.deepEqual(parseRoute(`#/s/${base}/ideas`), { name: "ideas", session: base });
  }
  assert.deepEqual(parseRoute("#/"), { name: "home" });
});

test("timelineHref round-trips through parseRoute", () => {
  assert.equal(timelineHref, "#/activity");
  assert.deepEqual(parseRoute(timelineHref), { name: "timeline", activity: true });
});

// ---- the push tap marker: #/s/S/t/T?reply=P (lc47) ----
const PLAIN = { name: "tab", session: "S", tab: "w1:t1" };

test("reply marker: a valid pane id is carried, encoded or not", () => {
  assert.deepEqual(parseRoute("#/s/S/t/w1%3At1?reply=w1%3Ap2"), { ...PLAIN, reply: "w1:p2" });
  assert.deepEqual(parseRoute("#/s/S/t/w1:t1?reply=w1:p2"), { ...PLAIN, reply: "w1:p2" });
});

test("reply marker: a bad pane id gives the plain tab route (no reply key at all)", () => {
  for (const q of ["a%2Fb", "%00", "w".repeat(200), "", "%E0%A4%A", "w1%3At1", "-x"]) {
    const r = parseRoute(`#/s/S/t/w1%3At1?reply=${q}`);
    assert.deepEqual(r, PLAIN, q);
    assert.ok(!("reply" in r), q);
  }
});

test("reply marker: any other or extra query gives the plain tab route", () => {
  for (const q of ["?reply=w1%3Ap2&x=1", "?x=1", "?x=1&reply=w1%3Ap2", "?reply=w1%3Ap2&reply=w1%3Ap3", "?reply", "?"]) {
    const r = parseRoute(`#/s/S/t/w1%3At1${q}`);
    assert.deepEqual(r, PLAIN, q);
    assert.ok(!("reply" in r), q);
  }
});

test("reply marker: after /p/Q it is dropped (the plain zoomed route); other routes do not accept it", () => {
  const z = parseRoute("#/s/S/t/w1%3At1/p/w1%3Ap1?reply=w1%3Ap2");
  assert.deepEqual(z, { ...PLAIN, pane: "w1:p1" });
  assert.ok(!("reply" in z));
  assert.deepEqual(parseRoute("#/s/S?reply=w1%3Ap2"), { name: "home" }); // as before: an unknown query on a session route is home
  assert.deepEqual(parseRoute("#/s/S/ideas?reply=w1%3Ap2"), { name: "home" });
  assert.deepEqual(parseRoute("#/s/S/p/w1%3Ap1?reply=w1%3Ap2"), { name: "home" });
  assert.deepEqual(parseRoute("#/timeline?reply=w1%3Ap2"), { name: "home" });
  assert.deepEqual(parseRoute("#/s/S/t/w1%3At1?reply=w1%3Ap2#x"), { name: "home" });
});

test("reply marker: a bad session or tab still goes home", () => {
  assert.deepEqual(parseRoute("#/s/../t/w1%3At1?reply=w1%3Ap2"), { name: "home" });
  assert.deepEqual(parseRoute("#/s/S/t/w1%3Ap1?reply=w1%3Ap2"), { name: "home" });
});

test("replyHref round-trips through parseRoute", () => {
  assert.equal(replyHref("S", "w1:t1", "w1:p2"), "#/s/S/t/w1%3At1?reply=w1%3Ap2");
  assert.deepEqual(parseRoute(replyHref("S", "w1:t1", "w1:p2")), { ...PLAIN, reply: "w1:p2" });
  assert.deepEqual(parseRoute(replyHref("webui-test-1", "wA:tB", "wA:pC")), { name: "tab", session: "webui-test-1", tab: "wA:tB", reply: "wA:pC" });
});

test("the queue route: #/s/x/queue parses; a bad session, a trailing slash or extra letters go home", () => {
  assert.deepEqual(parseRoute("#/s/alpha/queue"), { name: "queue", session: "alpha" });
  assert.deepEqual(parseRoute("#/s/webui-test-1/queue"), { name: "queue", session: "webui-test-1" });
  for (const h of ["#/s/../queue", "#/s/%E0/queue", `#/s/${"a".repeat(65)}/queue`, "#/s/-x/queue", "#/s/a%2Fb/queue", "#/s/alpha/queue/", "#/s/alpha/queues", "#/s/alpha/queue?x=1", "#/s/alpha/queue/more", "#/s//queue"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(parseRoute("#/s/x/ideas"), { name: "ideas", session: "x" });
  assert.deepEqual(parseRoute("#/s/x/t/w1:t1"), { name: "tab", session: "x", tab: "w1:t1" });
});

test("the room route: #/s/x/room parses; hostile shapes go home; roomHref round-trips", () => {
  assert.deepEqual(parseRoute("#/s/a/room"), { name: "room", session: "a" });
  assert.deepEqual(parseRoute("#/s/webui-test-1/room"), { name: "room", session: "webui-test-1" });
  for (const h of ["#/s/a/room/", "#/s/a/Room", "#/s/../room", "#/s/a%2Fb/room", "#/s/a/room?x=1", "#/s//room", "#/s/a/rooms", "#/s/a/room/more", "#/s/%E0/room", "#/s/-x/room"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.equal(roomHref("alpha"), "#/s/alpha/room");
  assert.deepEqual(parseRoute(roomHref("webui-test-1")), { name: "room", session: "webui-test-1" });
  assert.equal(roomHref("a b"), "#/s/a%20b/room", "an encoded name (it is not a valid session name, so it parses home)");
  assert.deepEqual(parseRoute(roomHref("a b")), { name: "home" });
  assert.deepEqual(parseRoute("#/s/room"), { name: "session", session: "room" }, "a session called room is still a session");
});

test("the terminals route [lc63 T0c]: #/s/x/terminals parses and round-trips; a trailing slash, extra segments, a query, a bad session go home; the neighbouring routes are unchanged", () => {
  assert.deepEqual(parseRoute("#/s/x/terminals"), { name: "terminals", session: "x" });
  assert.deepEqual(parseRoute("#/s/webui-test-1/terminals"), { name: "terminals", session: "webui-test-1" });
  assert.equal(terminalsHref("a"), "#/s/a/terminals");
  assert.deepEqual(parseRoute(terminalsHref("default")), { name: "terminals", session: "default" });
  for (const h of ["#/s/x/terminals/", "#/s/x/terminals/t", "#/s/x/terminals?x=1", "#/s/../terminals", "#/s/-x/terminals", "#/s/a%2Fb/terminals", "#/s/%E0%A4%A/terminals", "#/s/x/Terminals", "#/s/x/terminal"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(parseRoute("#/s/x"), { name: "session", session: "x" });
  assert.deepEqual(parseRoute("#/s/x/room"), { name: "room", session: "x" });
});

test("queueHref is gone (no production caller; the queue route only parses as an old bookmark) [lc63 T8]", async () => {
  assert.equal("queueHref" in (await import("./route.ts")), false);
});

test("the usage route [lc67 C2-T1a]: exactly #/usage parses; a trailing slash, a segment, a query, another case, a fragment go home; a session called `usage` is a session route", () => {
  assert.deepEqual(parseRoute("#/usage"), { name: "usage" });
  for (const h of ["#/usage/", "#/usage/x", "#/usage?a=1", "#/Usage", "#/USAGE", "#/usage#x", "#/usagex", "#/ usage", "#/usage?reply=w1%3Ap2"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(parseRoute("#/s/usage"), { name: "session", session: "usage" });
  assert.deepEqual(parseRoute("#/s/usage/ideas"), { name: "ideas", session: "usage" });
  assert.equal(usageHref(), "#/usage");
  assert.deepEqual(parseRoute(usageHref()), { name: "usage" });
  assert.deepEqual(parseRoute("#/timeline"), { name: "timeline" }, "the timeline is unchanged");
});

test("lc85 F1: the decision inbox is a room view", () => {
  assert.deepEqual(parseRoute("#/s/a/room/decisions"), { name: "room", session: "a", view: "decisions" });
  assert.equal(roomDecisionsHref("a"), "#/s/a/room/decisions");
  for (const h of ["#/s/a/room/decisions/", "#/s/a/room/Decisions"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
});

test("usage landing [lc113-a9]: exactly ?limit=<session> or ?meter=<claude|ollama>; any other query stays home", () => {
  assert.deepEqual(parseRoute("#/usage?limit=shop"), { name: "usage", limit: "shop" });
  assert.deepEqual(parseRoute("#/usage?limit=webui%2Dtest"), { name: "usage", limit: "webui-test" });
  assert.deepEqual(parseRoute("#/usage?meter=claude"), { name: "usage", meter: "claude" });
  assert.deepEqual(parseRoute("#/usage?meter=ollama"), { name: "usage", meter: "ollama" });
  for (const q of ["", "x", "limit=", "meter=", "limit=a%2Fb", "limit=..", "limit=-x", "limit=%E0%A4%A", "limit=shop&meter=claude", "limit=shop&x=1", "meter=radius", "meter=Claude", "meter=cl%61ude", "Limit=shop", "limit=shop?", "limit=shop#x"]) {
    assert.deepEqual(parseRoute(`#/usage?${q}`), { name: "home" }, q);
  }
});

test("[lc116] the inbox scope is in the address: ?scope=all round trip, any other query goes home", () => {
  assert.deepEqual(parseRoute("#/s/a/room/decisions?scope=all"), { name: "room", session: "a", view: "decisions", scope: "all" });
  assert.equal(roomDecisionsHref("a", true), "#/s/a/room/decisions?scope=all");
  assert.equal(roomDecisionsHref("a", false), "#/s/a/room/decisions");
  for (const h of ["#/s/a/room/decisions?scope=x", "#/s/a/room/decisions?scope=all&x=1", "#/s/a/room/decisions?", "#/s/a/room/queue?scope=all", "#/s/a/room?scope=all"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
});

test("[w99197bf0-f1] #/setup is the wizard's one address; anything after it is home", async () => {
  const { setupHref } = await import("./route.ts");
  assert.equal(setupHref, "#/setup");
  assert.deepEqual(parseRoute(setupHref), { name: "setup" });
  for (const no of ["#/setup/", "#/setup?code=x", "#/setup/3", "#/Setup"]) assert.deepEqual(parseRoute(no), { name: "home" }, no);
});
