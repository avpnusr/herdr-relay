// [lc94-p8] One source for member names, faces and role labels: members.state per session, today's rule as the fallback.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { feedMembers, nameIn, personaIn, resetMembers, roleIn } from "./members.ts";
import { AVATAR_IDS } from "../../src/shared/members.ts";
import { personaFor } from "./room/personas.ts";
import { artOf } from "./room/avatarart.ts";
import { buildCards, personasOf, statusLabel } from "./room/roomview.ts";
import { chipText } from "./room/roomchip.ts";
import { cardLine } from "./room/cardview.ts";
import { nameOf, rowView } from "./room/collabrow.ts";
import { drawerSections } from "./room/drawer.ts";
import { whoOf } from "./room/decisions.ts";
import { briefingOf } from "./room/briefing.ts";
import { reportRows, workGroups } from "./room/workview.ts";
import { pageView } from "./queuepage.ts";
import { messageRows } from "./room/messagesview.ts";
import { teamRows } from "./sidebarteam.ts";
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../src/shared/queueview.ts";

afterEach(resetMembers);

const NOW = 10_000_000_000;
let seq = 0;
const pane = (agentName: string | undefined, over: Partial<PaneNode> = {}): PaneNode => { const n = ++seq; return { paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", ...(agentName !== undefined ? { agentName } : {}), ...over }; };
const tree = (name: string, ...ps: PaneNode[]): SessionTree => ({ name, instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const member = (key: string, name: string, avatar: string, role: string) => ({ key, name, avatar, role, access: "write", model: "anthropic/m", thinking: "off", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1 });
const state = (over: Record<string, unknown> = {}) => ({
  t: "members.state", session: "shop", rev: 1, manageable: true, order: [], sort: "manual", history: [],
  lead: { name: "Mara", avatar: "slate" },
  members: [member("backend", "Bo", "rose", "API developer"), member("frontend2", "Lou", "rose", "UI designer")],
  former: [{ key: "tests", name: "Pia", avatar: "ruby", role: "Quality lead", leftAt: 3 }],
  ...over,
});
const shop = () => tree("shop", pane(undefined), pane("backend"), pane("frontend2"), pane("reviewer"));

test("without members.state everybody is exactly who they are today", () => {
  const t = shop();
  const before = [...personasOf(t).values()];
  assert.deepEqual(before.map((p) => p.name), ["Milo", "Kit", "Remy", "frontend2"]);
  for (const role of ["lead", "backend", "tests", "somebody", ""]) assert.deepEqual(personaIn("shop", role), personaFor(role), role);
  assert.equal(nameIn("shop", "backend"), undefined);
  assert.equal(roleIn("shop", "frontend2"), "frontend2");
  assert.ok(buildCards({ tree: t, now: NOW }).every((c) => c.roleName === undefined));
});

test("name and face come from the member by key, the lead's from the record; others keep today's rule", () => {
  feedMembers(state());
  const p = [...personasOf(shop()).values()];
  assert.deepEqual(p.map((x) => [x.role, x.name, x.file]), [["lead", "Mara", "slate"], ["backend", "Bo", "rose"], ["reviewer", "Remy", "sky"], ["frontend2", "Lou", "rose"]].sort((a, b) => p.findIndex((x) => x.role === a[0]) - p.findIndex((x) => x.role === b[0])));
  assert.equal(p.find((x) => x.role === "backend")!.tint, personaFor("x", new Set(["coral", "sunny", "lime"])).tint, "the tint goes with the face");
  assert.equal(personasOf(tree("docs", pane("backend"))).values().next().value!.name, "Kit", "another session is untouched");
});

test("a face somebody chose is not handed out again by the automatic rule; two members may share one", () => {
  feedMembers(state({ members: [member("frontend2", "Lou", "sky", "UI designer"), member("backend", "Bo", "sky", "API developer")] }));
  const p = [...personasOf(shop()).values()];
  assert.equal(p.filter((x) => x.file === "sky").length, 2);
  assert.notEqual(p.find((x) => x.role === "reviewer")!.file, "sky");
});

test("former members keep name, face and role label; every avatar id has a face, a tint and art", () => {
  feedMembers(state());
  assert.deepEqual([personaIn("shop", "tests").name, personaIn("shop", "tests").file, roleIn("shop", "tests"), nameIn("shop", "tests")], ["Pia", "ruby", "Quality lead", "Pia"]);
  assert.equal(personaIn(undefined, "tests").name, "Pip");
  for (const avatar of AVATAR_IDS) {
    feedMembers(state({ members: [member("backend", "Bo", avatar, "API developer")] }));
    const p = personaIn("shop", "backend");
    assert.equal(p.file, avatar);
    assert.match(p.tint, /^#[0-9A-F]{6}$/);
    assert.ok(artOf(avatar), avatar);
  }
});

test("a message the parser refuses keeps the last good one; logout forgets all", () => {
  feedMembers(state());
  feedMembers(state({ members: [{ ...member("backend", "Zed", "teal", "x"), text: "secret" }] }));
  assert.equal(nameIn("shop", "backend"), "Bo");
  resetMembers();
  assert.equal(nameIn("shop", "backend"), undefined);
});

test("cards, the sidebar and the status lines say the member's name and role label", () => {
  feedMembers(state());
  const waits = [{ worker: "backend", on: "frontend2", text: "the form", since: NOW - 60_000 }];
  const cards = buildCards({ tree: shop(), now: NOW, waits });
  const bo = cards.find((c) => c.role === "backend")!;
  assert.deepEqual([bo.label, bo.roleName, bo.role], ["Bo", "API developer", "backend"]);
  assert.equal(statusLabel(bo, NOW), "Waiting for UI designer");
  assert.equal(chipText(bo), "Waiting for UI designer");
  assert.equal(cardLine(bo, NOW).label, "Waiting for UI designer");
  assert.match(teamRows(cards, NOW).find((r) => r.label === "Bo")!.name, /^Bo, API developer, /);
});

test("a message shows the sender's face even when another agent carries the same name", () => {
  feedMembers(state({ members: [member("backend", "Remy", "rose", "API developer")] }));
  const t = shop();
  const reviewer = Object.values(t.panes).find((p) => p.agentName === "reviewer")!.paneId;
  const feed = { status: "ok" as const, entries: [{ id: "m1", at: NOW, from: "x", to: "lead", fromPane: reviewer, state: "confirmed" as const, text: "hi" }] };
  assert.equal(messageRows(feed as never, t, undefined, NOW)[0]!.avatar!.file, "sky");
});

test("rows without a card (former members) keep name and role label", () => {
  feedMembers(state());
  assert.equal(nameOf(undefined, "tests", "shop"), "Pia");
  assert.equal(nameOf(undefined, "tests"), "tests");
  const row = rowView({ id: "h", from: "tests", to: "backend", state: "assigned", at: NOW, ref: { t: "queue", worker: "backend", task: "t" } } as never, buildCards({ tree: shop(), now: NOW }), NOW, false);
  assert.deepEqual([row.a.name, row.b.name], ["Pia", "Bo"]);
  assert.match(row.sentence, /Pia/);
  const cards = buildCards({ tree: shop(), now: NOW });
  const answer: QueueAnswer = { state: "ok", holdAll: false, skipped: 0, workers: [], assignments: [{ task: "t1", worker: "tests", from: "lead", by: "lead", kind: "task", title: "Check", dependsOn: [], at: NOW - 1000, state: "done", doneAt: NOW - 500, report: "t1.md", recordedFor: false }] };
  assert.equal(reportRows(answer, cards).rows[0]!.name, "Pia");
  assert.equal(workGroups(answer, cards, NOW).flatMap((g) => g.rows)[0]!.name, "Pia");
  assert.match(JSON.stringify(briefingOf({ cards, heroCount: 0, assignments: answer.assignments!, now: NOW })), /Pia finished/);
  assert.equal(whoOf("ask", undefined, undefined, "shop").name, "Mara");
  const lou = cards.find((c) => c.role === "frontend2")!;
  assert.match(drawerSections({ ...lou, waiting: { on: "tests", text: "review", since: NOW } }, undefined, NOW).waiting!, /^Waiting for Pia: /);
});

test("the queue page names a waited-for member by the member's role label", () => {
  feedMembers(state());
  const answer: QueueAnswer = { state: "ok", holdAll: false, skipped: 0, workers: [{ worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [] }], waits: [{ worker: "backend", on: "frontend2", text: "the form", by: "lead", since: NOW }] };
  assert.match(JSON.stringify(pageView(answer, "idle", NOW, "shop")), /waiting for UI designer: the form/);
});

test("no surface picks a person around this file: personaFor is called only where no team exists yet", () => {
  const root = new URL("./", import.meta.url);
  const files = [...readdirSync(root), ...readdirSync(new URL("room/", root)).map((f) => `room/${f}`)].filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."));
  const direct = files.filter((f) => /\bpersonaFor\(/.test(readFileSync(new URL(f, root), "utf8"))).sort();
  assert.deepEqual(direct, ["SavedPresets.tsx", "members.ts", "room/personas.ts"]); // SavedPresets: the New session dialog, a team that does not exist
});
