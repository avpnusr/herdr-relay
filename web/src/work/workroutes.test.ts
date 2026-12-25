// lc98-f0: the routes and navigation of Missions and Deliverables.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SessionSummary } from "../../../src/shared/protocol.ts";
import { deliverablesHref, missionsHref, parseRoute, queueItemHref } from "../route.ts";
import { resolveRoute } from "../nav.ts";
import { emptyMessage, selectionOf } from "../shellstate.ts";
import { navEntries, workspaceEntries } from "../sidebarview.ts";
import { phoneCurrentOf } from "../room/phonenav.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const sum = (name: string, state: SessionSummary["state"] = "running") => ({ name, state }) as SessionSummary;

test("route: missions and deliverables, with and without an id", () => {
  assert.deepEqual(parseRoute("#/s/a/missions"), { name: "missions", session: "a" });
  assert.deepEqual(parseRoute("#/s/a/missions/m-1a2b3c4d"), { name: "missions", session: "a", id: "m-1a2b3c4d" });
  assert.deepEqual(parseRoute("#/s/a/deliverables"), { name: "deliverables", session: "a" });
  assert.deepEqual(parseRoute("#/s/a/deliverables/0f9a8b7c"), { name: "deliverables", session: "a", id: "0f9a8b7c" });
  assert.deepEqual(parseRoute(missionsHref("a")), { name: "missions", session: "a" });
  assert.deepEqual(parseRoute(missionsHref("a", "m-00000000")), { name: "missions", session: "a", id: "m-00000000" });
  assert.deepEqual(parseRoute(deliverablesHref("a", "00000000")), { name: "deliverables", session: "a", id: "00000000" });
});

test("route: hostile or malformed missions and deliverables hashes go home", () => {
  for (const h of [
    "#/s/a/missions/", "#/s/a/missions/1a2b3c4d", "#/s/a/missions/m-1a2b3c4", "#/s/a/missions/m-1a2b3c4d5", "#/s/a/missions/m-1A2B3C4D", "#/s/a/missions/m-1a2b3c4d/x", "#/s/a/missions/..%2Fx", "#/s/a/missions?x=1",
    "#/s/a/deliverables/", "#/s/a/deliverables/0f9a8b7", "#/s/a/deliverables/0f9a8b7c0", "#/s/a/deliverables/m-1a2b3c4d", "#/s/a/deliverables/../x", "#/s/../missions", "#/s/-x/deliverables", "#/s/%E0%A4%A/missions", "#/missions", "#/deliverables",
  ]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
});

test("nav: a session the server can show resolves to the page (no tree needed), any other is empty", () => {
  for (const state of ["running", "disconnected"] as const) {
    assert.deepEqual(resolveRoute(parseRoute("#/s/a/missions"), new Map(), [sum("a", state)], []), { kind: "missions", session: "a" });
    assert.deepEqual(resolveRoute(parseRoute("#/s/a/deliverables/0f9a8b7c"), new Map(), [sum("a", state)], undefined), { kind: "deliverables", session: "a", id: "0f9a8b7c" });
  }
  for (const h of ["#/s/a/missions", "#/s/a/deliverables"]) {
    assert.deepEqual(resolveRoute(parseRoute(h), new Map(), [sum("a", "stopped")], []), { kind: "empty" }, h);
    assert.deepEqual(resolveRoute(parseRoute(h), new Map(), [], []), { kind: "empty" }, h);
    assert.match(emptyMessage(parseRoute(h), [sum("a", "stopped")]), /Session a is stopped/);
  }
});

test("selection, sidebar and phone bar: the page is current, Team room is not, the phone bar has no item for it", () => {
  for (const [hash, testid, key] of [["#/s/a/missions/m-1a2b3c4d", "nav-missions", "missions"], ["#/s/a/deliverables", "nav-deliverables", "deliverables"]] as const) {
    const route = parseRoute(hash);
    const sel = selectionOf(route, resolveRoute(route, new Map(), [sum("a")], []), new Map());
    assert.deepEqual(sel, { session: "a", [key]: true });
    assert.deepEqual(workspaceEntries({ session: "a", state: "running", sel }).filter((e) => e.current).map((e) => e.testid), [testid]);
    assert.equal(phoneCurrentOf(sel), undefined);
  }
});

test("sidebar: the Workspace order of the sidebar, the two new hrefs, nothing without a showable session", () => {
  const e = workspaceEntries({ session: "a", state: "running", sel: {} });
  assert.deepEqual(e.map((x) => x.label), ["Team room", "Missions", "Conversations", "Worker queue", "Deliverables", "Ideas", "Activity"]);
  assert.equal(e[1]!.href, missionsHref("a"));
  assert.equal(e[4]!.href, deliverablesHref("a"));
  assert.ok(!e.some((x) => x.testid.startsWith("side-team-")));
  assert.equal(navEntries({ session: "a", state: "stopped", sel: {} }).length, 0);
});

test("Shell renders both pages and the More sheet has both tiles", () => {
  const shell = read("../Shell.tsx");
  assert.match(shell, /resolved\.kind === "missions" \? <MissionsPage session=\{resolved\.session\}/);
  assert.match(shell, /resolved\.kind === "deliverables" \? <DeliverablesPage session=\{resolved\.session\}/);
  const more = read("../MoreSheet.tsx");
  for (const id of ["more-missions", "more-deliverables"]) assert.match(more, new RegExp(`id="${id}"`));
});

test("queue entry: #/s/x/queue/<8 hex> shows the room's queue and keeps the id in the address", () => {
  assert.deepEqual(parseRoute("#/s/a/queue/0f9a8b7c"), { name: "queue", session: "a", id: "0f9a8b7c" });
  assert.deepEqual(parseRoute(queueItemHref("a", "0f9a8b7c")), { name: "queue", session: "a", id: "0f9a8b7c" });
  for (const h of ["#/s/a/queue/", "#/s/a/queue/0f9a8b7", "#/s/a/queue/0F9A8B7C", "#/s/a/queue/0f9a8b7c/x", "#/s/../queue/0f9a8b7c"]) assert.deepEqual(parseRoute(h), { name: "home" }, h);
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/queue/0f9a8b7c"), new Map(), [sum("a")], []), { kind: "room", session: "a", view: "queue", item: "0f9a8b7c" }); // [lc98-f6, G2] the page opens that assignment
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/queue/0f9a8b7c"), new Map(), [sum("a", "stopped")], []), { kind: "empty" });
  assert.equal(resolveRoute(parseRoute("#/s/a/queue"), new Map(), [sum("a")], []).kind, "redirect", "the old bookmark still redirects");
});

test("route: the library keeps its filters in the address, also while one deliverable is open [lc98-f3]", () => {
  assert.deepEqual(parseRoute("#/s/a/deliverables?state=ready&q=x%26y"), { name: "deliverables", session: "a", query: "state=ready&q=x%26y" });
  assert.deepEqual(parseRoute(deliverablesHref("a", "00000000", "type=pdf")), { name: "deliverables", session: "a", id: "00000000", query: "type=pdf" });
  assert.equal(deliverablesHref("a", undefined, ""), "#/s/a/deliverables");
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/deliverables?state=ready"), new Map(), [sum("a")], []), { kind: "deliverables", session: "a", query: "state=ready" });
  assert.match(read("../Shell.tsx"), /<DeliverablesPage session=\{resolved\.session\} id=\{resolved\.id\} query=\{resolved\.query\}/);
});
