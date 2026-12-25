// [lc94-p10b] My team as a team: who is in which order, who is away, and what each row may do. Pure (sidebarteam.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { membersStateOf, type MembersState } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { buildCards } from "./room/roomview.ts";
import { activatedText, filterEntries, keepOrder, memberActions, movedTo, savedText, teamActions, teamEntries, teamRows } from "./sidebarteam.ts";

const NOW = 1_000_000;
const pane = (id: string, name: string | undefined, over: Partial<PaneNode> = {}): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle" as AgentStatus, ...(name !== undefined ? { agentName: name } : {}), ...over });
const shell = (id: string): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "" });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "shop", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const member = (key: string, name: string, paneId: string, over: Record<string, unknown> = {}) => ({ key, name, avatar: "kit", role: "Developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1, pane: paneId, ...over });
function team(members: Record<string, unknown>[], over: Record<string, unknown> = {}, manageable: true | string = true): MembersState {
  const r = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev: 3, order: members.map((m) => m.key), sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false }, members, former: [], history: [], ...over })!;
  assert.ok(r);
  return membersStateOf(r, manageable as true);
}
const entries = (t: SessionTree, s: MembersState | undefined) => teamEntries(teamRows(buildCards({ tree: t, now: NOW }), NOW), s, t, "w1:p1");

const three = [member("tests", "Pip", "w1:p4", { role: "Tester" }), member("backend", "Kit", "w1:p2", { role: "Backend developer" }), member("docs", "Lime", "w1:p3", { role: "Writer" })];
const full = () => tree(pane("w1:p1", undefined), pane("w1:p2", "backend", { since: 5 }), pane("w1:p3", "docs", { since: 9 }), pane("w1:p4", "tests", { since: 1 }), pane("w1:p5", "stranger"));

test("the lead first, the members in the team's own order, then who is not in the record", () => {
  const list = entries(full(), team(three));
  assert.deepEqual(list.map((e) => e.key ?? e.row!.card.role), ["lead", "tests", "backend", "docs", "stranger"]);
  assert.deepEqual(list.map((e) => e.id), ["w1:p1", "w1:p4", "w1:p2", "w1:p3", "w1:p5"]);
});

test("sort by name, role and activity (the latest status change first)", () => {
  const by = (sort: string) => entries(full(), team(three, { sort })).map((e) => e.key);
  assert.deepEqual(by("name"), ["lead", "backend", "docs", "tests", undefined]);
  assert.deepEqual(by("role"), ["lead", "backend", "tests", "docs", undefined]);
  assert.deepEqual(by("activity"), ["lead", "docs", "backend", "tests", undefined]);
});

test("a member without a running agent is listed too: offline, joining or leaving; a pane with no agent can be restarted", () => {
  const t = tree(pane("w1:p1", undefined), shell("w1:p2"));
  const list = entries(t, team([member("backend", "Kit", "w1:p2"), member("docs", "Lime", "w1:p9"), member("new", "Nia", "w1:p8", { state: "joining" })]));
  assert.deepEqual(list.map((e) => [e.key, e.away, e.dead === true]), [["lead", undefined, false], ["backend", "Offline", true], ["docs", "Offline", false], ["new", "Joining", false]]);
  assert.equal(list[1]!.id, "off:backend");
});

test("no record: the rows as they are, no keys", () => {
  const list = entries(full(), undefined);
  assert.equal(list.length, 5);
  assert.ok(list.every((e) => e.key === undefined && e.row !== undefined));
});

test("the filter matches away members too", () => {
  const t = tree(pane("w1:p1", undefined));
  const list = entries(t, team([member("backend", "Kit", "w1:p2", { role: "API developer" })]));
  assert.deepEqual(filterEntries(list, "api").map((e) => e.key), ["backend"]);
  assert.deepEqual(filterEntries(list, "kit").map((e) => e.key), ["backend"]);
  assert.equal(filterEntries(list, "zzz").length, 0);
});

test("a frozen order keeps what is on screen; new ones come last", () => {
  const list = entries(full(), team(three));
  assert.deepEqual(keepOrder(["w1:p1", "w1:p3", "w1:p4"], list).map((e) => e.id), ["w1:p1", "w1:p3", "w1:p4", "w1:p2", "w1:p5"]);
});

test("movedTo: one key to another place", () => {
  assert.deepEqual(movedTo(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
  assert.deepEqual(movedTo(["a", "b", "c"], "a", 1), ["b", "a", "c"]);
  assert.deepEqual(movedTo(["a", "b", "c"], "a", 9), ["b", "c", "a"]);
});

test("what a row may do: nothing that cannot work", () => {
  const s = team(three);
  const list = entries(full(), s);
  const ids = (i: number, state: MembersState | undefined = s, over: Record<string, unknown> = {}) => memberActions(list[i]!, { state, canMessage: true, templates: true, ...over }).map((a) => a.id);
  assert.deepEqual(ids(1), ["open", "message", "assign", "edit", "model", "duplicate", "template", "remove"]);
  assert.deepEqual(ids(0), ["open", "message", "edit", "model"], "the lead: no copy of it, no template, never removed; its assignments are the header button");
  assert.deepEqual(ids(4), ["open", "message"], "not in the record");
  assert.deepEqual(ids(1, team(three, {}, "off")), ["open", "message", "assign", "template"]);
  assert.deepEqual(ids(1, s, { drawer: true, canMessage: false }), ["assign", "edit", "model", "duplicate", "template", "remove"], "the drawer is the details already");
  const gone = entries(tree(shell("w1:p2")), team([member("backend", "Kit", "w1:p2"), member("docs", "Lime", "w1:p3", { foreign: true })]));
  assert.deepEqual(memberActions(gone[0]!, { state: s, canMessage: false, templates: false }).map((a) => a.id), ["assign", "edit", "model", "duplicate", "restart", "remove"]);
  assert.deepEqual(memberActions(gone[1]!, { state: s, canMessage: false, templates: true }).map((a) => a.id), ["edit"], "not managed by the team script");
  const leaving = entries(full(), team([member("backend", "Kit", "w1:p2", { state: "leaving" })]));
  assert.deepEqual(memberActions(leaving[1]!, { state: s, canMessage: false, templates: false, drawer: true }).map((a) => a.id), ["edit", "model", "duplicate", "keep"], "a leaving member: take it back instead");
});

test("the team menu: order only with two members, activation only where the team can be changed", () => {
  const all = teamActions(team(three));
  assert.deepEqual([all.order, all.activate, all.sort], [true, true, "manual"]);
  assert.deepEqual(teamActions(team([three[0]!])).order, false);
  assert.deepEqual(teamActions(team(three, {}, "off")).activate, false);
  assert.equal(all.history, true);
  assert.equal(teamActions(team(three, {}, "off")).history, true, "reading needs no team script");
  assert.deepEqual(teamActions(undefined), { order: false, activate: false, history: false, sort: "manual" });
});

test("the words after activating: who got it, who waits", () => {
  const s = team([member("backend", "Kit", "w1:p2"), member("docs", "Lime", "w1:p3", { foreign: true })]);
  assert.deepEqual(activatedText(s, ["lead"], ["backend", "docs"]), [
    "Activated for Milo.",
    "Waiting (busy, unsent text or not running): Kit.",
    "Not managed by the team script: Lime.",
  ]);
  assert.deepEqual(activatedText(s, undefined, undefined), ["Nobody needed it."]);
});

test("the words after saving say when a change takes effect", () => {
  assert.equal(savedText({ name: "x" }, "Kit", false), "Saved.");
  assert.match(savedText({ text: "t" }, "Kit", false), /Applies with Kit's next task/);
  assert.match(savedText({ model: "a/b" }, "Kit", false), /after its current task/);
  assert.match(savedText({ model: "a/b" }, "Milo", true), /this session only/i);
});
