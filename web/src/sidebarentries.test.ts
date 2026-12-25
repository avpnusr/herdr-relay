// lc67 C1-T4a: the pure parts of the 2.0 sidebar that live in sidebarview.ts (nothing is mounted yet: Sidebar.tsx still renders the old one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ICON_PATHS } from "./room/icons.ts";
import { logoutAllLabel, navEntries, onRoomHome, terminalsEntry, workspaceEntries } from "./sidebarview.ts";
import { deliverablesHref, missionsHref, parseRoute, roomHref, roomMessagesHref, roomQueueHref, ideasHref, terminalsHref, timelineHref } from "./route.ts";

const ALL = { session: "alpha", state: "running" as const, sel: {} };

test("workspaceEntries: Team room, Missions, Conversations, Worker queue, Deliverables, Ideas, Activity in that order, with the ids the old sidebar uses", () => {
  const e = workspaceEntries(ALL);
  assert.deepEqual(e.map((x) => x.testid), ["open-room", "nav-missions", "nav-messages", "nav-queue", "nav-deliverables", "nav-ideas", "timeline-open"]);
  assert.deepEqual(e.map((x) => x.label), ["Team room", "Missions", "Conversations", "Worker queue", "Deliverables", "Ideas", "Activity"]);
  assert.deepEqual(e.map((x) => x.href), [roomHref("alpha"), missionsHref("alpha"), roomMessagesHref("alpha"), roomQueueHref("alpha"), deliverablesHref("alpha"), ideasHref("alpha"), timelineHref]);
  assert.deepEqual(e.map((x) => x.icon), ["team", "flag", "chat", "queue", "copy", "ideas", "activity"]);
  for (const x of e) assert.ok(Object.hasOwn(ICON_PATHS, x.icon), x.icon);
});

test("workspaceEntries: every href goes through parseRoute to the expected route (the queue and conversations are views of the room, the terminals are not here)", () => {
  const names = workspaceEntries(ALL).map((x) => JSON.stringify(parseRoute(x.href)));
  assert.deepEqual(names, [
    JSON.stringify({ name: "room", session: "alpha" }),
    JSON.stringify({ name: "missions", session: "alpha" }),
    JSON.stringify({ name: "room", session: "alpha", view: "messages" }),
    JSON.stringify({ name: "room", session: "alpha", view: "queue" }),
    JSON.stringify({ name: "deliverables", session: "alpha" }),
    JSON.stringify({ name: "ideas", session: "alpha" }),
    JSON.stringify({ name: "timeline", activity: true }),
  ]);
  assert.ok(!workspaceEntries(ALL).some((x) => x.testid === "nav-terminals"));
});

test("workspaceEntries: counts and the current page are the old navEntries' (nothing invented); Activity is the only entry without a session", () => {
  const e = workspaceEntries({ ...ALL, ideasCount: "20", queueCount: 3, sel: { roomQueue: true } });
  assert.equal(e.find((x) => x.testid === "nav-queue")?.count, "3");
  assert.equal(e.find((x) => x.testid === "nav-ideas")?.count, "20");
  assert.equal(e.find((x) => x.testid === "open-room")?.count, undefined);
  assert.equal(e.find((x) => x.testid === "nav-messages")?.count, undefined);
  assert.equal(e.find((x) => x.testid === "timeline-open")?.count, undefined);
  assert.deepEqual(e.filter((x) => x.current).map((x) => x.testid), ["nav-queue"]);
  assert.deepEqual(workspaceEntries({ ...ALL, queueCount: 0 }).find((x) => x.testid === "nav-queue")?.count, undefined, "no zero count");
  assert.deepEqual(workspaceEntries({ ...ALL, sel: { timeline: true } }).filter((x) => x.current).map((x) => x.testid), ["timeline-open"]);
  for (const state of ["stopped", "incompatible", undefined] as const) assert.deepEqual(workspaceEntries({ session: "a", state, sel: {} }).map((x) => x.testid), ["timeline-open"], String(state));
  assert.deepEqual(workspaceEntries({ session: undefined, state: undefined, sel: { timeline: true } }).map((x) => x.testid), ["timeline-open"]);
});

test("terminalsEntry: the old Terminals entry (same href and current flag), or nothing without a showable session", () => {
  const t = terminalsEntry({ ...ALL, sel: { tab: "w1:t1" } });
  assert.equal(t?.testid, "nav-terminals");
  assert.equal(t?.href, terminalsHref("alpha"));
  assert.equal(t?.current, true);
  assert.equal(terminalsEntry(ALL)?.current, false);
  assert.equal(terminalsEntry({ session: "a", state: "stopped", sel: {} }), undefined);
  assert.equal(terminalsEntry({ session: undefined, state: undefined, sel: {} }), undefined);
  assert.equal(navEntries(ALL).length, 7);
});

test("onRoomHome: the plain room page only, not its queue or conversations views", () => {
  assert.equal(onRoomHome({ room: true }), true);
  assert.equal(onRoomHome({ room: true, roomQueue: true }), false);
  assert.equal(onRoomHome({ room: true, roomMessages: true }), false);
  assert.equal(onRoomHome({ ideas: true }), false);
  assert.equal(onRoomHome({}), false);
});

test("logoutAllLabel: the old text, with the browser count only when there is one", () => {
  assert.equal(logoutAllLabel(0), "Log out all browsers");
  assert.equal(logoutAllLabel(3), "Log out all browsers (3)");
  assert.equal(logoutAllLabel(-1), "Log out all browsers");
});
