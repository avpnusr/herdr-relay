// lc67 C2-T2: the command menu's items: plain data built from what the sidebar, the top bar and the room already know. Pure, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import type { Idea } from "../../src/shared/ideas.ts";
import { ICON_PATHS } from "./room/icons.ts";
import { buildCards } from "./room/roomview.ts";
import { feedMembers, resetMembers } from "./members.ts";
import { CARD_CAP, GROUPS, LABEL_MAX, buildItems, cleanLabel, type CommandInput, type CommandItem } from "./commanditems.ts";
import { rank } from "./commandmatch.ts";
import { ideasHref, roomQueueHref, roomHref, timelineHref, usageHref } from "./route.ts";
import { navEntries, homeEntry, terminalsEntry, workspaceEntries } from "./sidebarview.ts";

const NOW = 1_000_000;
const ses = (name: string, state: SessionState = "running"): SessionSummary => ({ name, state, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
const pane = (id: string, name: string | undefined, status: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(name !== undefined ? { agentName: name } : {}) });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "alpha", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const idea = (id: string, text: string, status: Idea["status"] = "open"): Idea => ({ id, kind: "idea", text, status, by: "web", createdAt: 1, updatedAt: 1 });
const input = (over: Partial<CommandInput> = {}): CommandInput => ({
  sessions: [ses("alpha"), ses("beta"), ses("old", "stopped")], order: [], nav: { session: "alpha", state: "running", sel: {} },
  cards: buildCards({ tree: tree(pane("w1:p1", undefined, "idle"), pane("w1:p2", "backend", "working")), now: NOW }), ideas: [idea("i1", "Ship the palette", "doing")], assignments: [{ task: "lc0", worker: "backend", from: "lead", by: "lead", kind: "task", title: "First task", dependsOn: [], at: 1, state: "open", recordedFor: true }], now: NOW, ...over,
});
const by = (items: CommandItem[], g: string) => items.filter((i) => i.group === g);

test("groups come in the plan's order and each item has a stable id, a group, a label and a drawable icon", () => {
  const items = buildItems(input());
  assert.deepEqual(GROUPS, ["Actions", "Pages", "Sessions", "Agents", "Assignments", "Reports", "Bookmarks", "Settings", "Ideas"]);
  const seen = [...new Set(items.map((i) => i.group))];
  assert.deepEqual(seen, GROUPS.filter((g) => g !== "Reports" && g !== "Bookmarks"));
  assert.equal(new Set(items.map((i) => i.id)).size, items.length, "ids are unique");
  for (const i of items) { assert.ok(i.label.length > 0 && i.label.length <= LABEL_MAX, i.id); assert.ok(i.icon in ICON_PATHS, `${i.id}: ${i.icon}`); }
});

test("Actions: New session, Settings, Usage & budget, Diagnostics, Sign out, with the ids and runs the UI maps", () => {
  const a = by(buildItems(input()), "Actions");
  assert.deepEqual(a.map((i) => [i.id, i.label]), [["act:new", "New session"], ["act:assign", "New assignment"], ["act:settings", "Settings"], ["act:usage", "Usage & budget"], ["act:diagnostics", "Diagnostics"], ["act:models", "Show model assignments"], ["act:signout", "Sign out"]]);
  assert.deepEqual(a.map((i) => i.run), [{ call: "newSession" }, { call: "assign", session: "alpha" }, { call: "settings" }, { href: usageHref() }, { call: "panel", arg: "diagnostics" }, { call: "models", session: "alpha" }, { call: "signout" }]);
  assert.deepEqual(rank(buildItems(input()), "log out").map((i) => i.id), ["act:signout"], "Sign out is found by the words people try");
});

test("Pages: the sidebar's exact labels and hrefs (Home, workspace entries, then Terminals), id page:<testid>", () => {
  const nav = input().nav;
  const want = [homeEntry(nav.sel), ...workspaceEntries(nav), terminalsEntry(nav)!];
  const p = by(buildItems(input()), "Pages");
  assert.deepEqual(p.map((i) => i.id), want.map((e) => `page:${e.testid}`));
  assert.deepEqual(p.map((i) => i.label), want.map((e) => e.label));
  assert.deepEqual(p.map((i) => i.run), want.map((e) => ({ href: e.href })));
  assert.deepEqual(p.map((i) => i.label).slice(0, 8), ["Home", "Team room", "Missions", "Conversations", "Worker queue", "Deliverables", "Ideas", "Activity"]);
  assert.equal(p.find((i) => i.id === "page:timeline-open")!.run.hasOwnProperty("href"), true);
  assert.deepEqual((p.find((i) => i.id === "page:timeline-open")!.run as { href: string }).href, timelineHref);
  assert.deepEqual(navEntries(nav).length, 7, "guard: the sidebar has its seven session entries");
});

test("without a showable session: only Activity as a page, no agents, no ideas (the empty state says why)", () => {
  const items = buildItems(input({ nav: { session: undefined, state: undefined, sel: {} } })); // cards and ideas are still in the input: they belong to no session
  assert.deepEqual(by(items, "Pages").map((i) => i.id), ["page:nav-home", "page:timeline-open"]);
  assert.equal(by(items, "Agents").length + by(items, "Ideas").length, 0);
  const stopped = buildItems(input({ nav: { session: "old", state: "stopped", sel: {} } }));
  assert.deepEqual(by(stopped, "Pages").map((i) => i.id), ["page:nav-home", "page:timeline-open"], "a stopped session has no room, ideas or terminals pages");
});

test("Sessions: the top bar's switcher (running and disconnected, the sidebar's order), href = the session, the current one says so", () => {
  const s = by(buildItems(input({ sessions: [ses("beta"), ses("alpha"), ses("d", "disconnected"), ses("old", "stopped")], order: ["beta"] })), "Sessions");
  assert.deepEqual(s.map((i) => i.id), ["ses:beta", "ses:alpha", "ses:d"]);
  assert.deepEqual(s.map((i) => i.run), [{ href: "#/s/beta" }, { href: "#/s/alpha" }, { href: "#/s/d" }]);
  assert.deepEqual(s.map((i) => i.hint), [undefined, "current", "disconnected"]);
});

test("Agents: one per agent of the SELECTED session; running one calls goToAgent's data and is NEVER an href (so never a terminal)", () => {
  const a = by(buildItems(input()), "Agents");
  assert.deepEqual(a.map((i) => i.id).sort(), ["agent:w1:p1", "agent:w1:p2"]);
  for (const i of a) {
    assert.equal(Object.hasOwn(i.run, "href"), false, i.id);
    assert.deepEqual(i.run, { call: "agent", session: "alpha", pane: i.id.slice("agent:".length) });
    assert.doesNotMatch(JSON.stringify(i), /terminals/i, "no terminal anywhere in an agent item");
  }
  const w = a.find((i) => i.id === "agent:w1:p2")!;
  assert.match(w.label, /\S/);
  assert.match(w.hint ?? "", /^Backend developer · /);
});

test("Settings sections: one per settings tab, opening the panel on that tab's first section", () => {
  const s = by(buildItems(input()), "Settings");
  assert.deepEqual(s.map((i) => i.id), ["set:you", "set:notifications", "set:usage", "set:quickreplies", "set:providers", "set:integrations", "set:diagnostics"]);
  assert.deepEqual(s.map((i) => i.label), ["Appearance settings", "Alerts settings", "Quota settings", "Replies settings", "Providers & models settings", "Integrations settings", "System health settings"]);
  assert.deepEqual(s.map((i) => i.run), s.map((i) => ({ call: "panel", arg: i.id.slice(4) })));
});

test("Ideas: the selected session's, label = the text (first 80 chars), hint = status, href = its ideas page", () => {
  const long = "x".repeat(200);
  const i = by(buildItems(input({ ideas: [idea("i1", "Ship the palette", "doing"), idea("i2", long)] })), "Ideas");
  assert.deepEqual(i.map((x) => [x.id, x.hint]), [["idea:i1", "doing"], ["idea:i2", "open"]]);
  assert.equal(i[0]!.label, "Ship the palette");
  assert.equal(i[1]!.label.length, LABEL_MAX);
  assert.deepEqual(i[0]!.run, { href: ideasHref("alpha") });
});

test("hostile names: markup stays text, controls and bidi overrides go, whitespace collapses, 10 000 chars are cut, an empty name falls back to its kind", () => {
  const hostile = "<img src=x onerror=alert(1)>‮ evil\n\t name⁦⁩\u0000​";
  assert.equal(cleanLabel(hostile, "X"), "<img src=x onerror=alert(1)> evil name");
  assert.equal(cleanLabel("a\n\n\t b   c", "X"), "a b c");
  assert.equal(cleanLabel("a\nb", "X"), "a b", "a line break between words is a space, not a join");
  assert.equal(cleanLabel("a ‮ b", "X"), "a b", "a mark between spaces leaves one space");
  assert.equal(cleanLabel("x".repeat(10_000), "X").length, LABEL_MAX);
  for (const empty of ["", "   ", "‮‬\n", "​​"]) assert.equal(cleanLabel(empty, "Idea"), "Idea", JSON.stringify(empty));
  const items = buildItems(input({
    sessions: [ses(hostile), ses("x".repeat(10_000)), ses("‮")],
    cards: buildCards({ tree: tree(pane("w1:p1", hostile, "working"), pane("w1:p2", "‮\n", "idle")), now: NOW }),
    ideas: [idea("h", hostile), idea("e", "\n‮")],
  }));
  for (const i of items) for (const s of [i.label, i.hint ?? ""]) {
    assert.doesNotMatch(s, /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/, `${i.id}: ${JSON.stringify(s)}`);
    assert.ok(s.length <= LABEL_MAX, i.id);
  }
  assert.ok(items.every((i) => i.label.trim().length > 0), "no empty label");
  assert.deepEqual(by(items, "Sessions").map((i) => i.label).slice(2), ["Session"]);
  assert.equal(by(items, "Ideas")[1]!.label, "Idea");
});

test("each group reads at most 200 inputs before ranking", () => {
  const sessions = Array.from({ length: 500 }, (_, i) => ses(`s${String(i).padStart(3, "0")}`));
  const ideas = Array.from({ length: 500 }, (_, i) => idea(`i${i}`, `idea ${i}`));
  const panes = Array.from({ length: 300 }, (_, i) => pane(`w1:p${i}`, `a${i}`, "idle"));
  const items = buildItems(input({ sessions, ideas, cards: buildCards({ tree: tree(...panes), now: NOW }) }));
  assert.equal(CARD_CAP, 200);
  assert.equal(by(items, "Sessions").length, 200);
  assert.equal(by(items, "Ideas").length, 200);
  assert.equal(by(items, "Agents").length, 200);
  assert.equal(by(items, "Ideas")[0]!.id, "idea:i0", "the first 200 in the list's order");
});

test("the pure modules touch no DOM: no document, window, location or localStorage", () => {
  for (const f of ["commanditems.ts", "commandmatch.ts", "commandkeys.ts"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\bdocument\b|\bwindow\b|\blocation\b|localStorage|sessionStorage|innerHTML|\sstyle=/, f);
    assert.ok(src.split("\n").length < 200, f);
  }
  assert.ok(readFileSync(new URL("commandstate.ts", import.meta.url), "utf8").split("\n").length < 200);
});

test("the first page is Home, then the Team room of the selected session [lc130]", () => {
  assert.deepEqual(by(buildItems(input()), "Pages").slice(0, 2).map((i) => (i.run as { href: string }).href), ["#/", roomHref("alpha")]);
});

test("the Activity page is found by its old name: 'tim' and 'timeline' put it first [lc67 C2-T3]", () => {
  const items = buildItems(input());
  for (const q of ["tim", "timeline"]) assert.equal(rank(items, q)[0]?.id, "page:timeline-open", q);
  assert.equal(items.find((i) => i.id === "page:timeline-open")!.label, "Activity", "the label is still Activity");
});

test("Assignments of the selected session [lc85 D7]: type, who, state and destination in the hint; newest first; they open the Worker queue", () => {
  const asg = (task: string, state: string, at: number, more: object = {}) => ({ task, worker: "frontend", from: "lead", by: "lead", kind: "task", title: `Title ${task}`, dependsOn: [], at, state, recordedFor: true, ...more }) as never;
  const list = by(buildItems(input({ assignments: [asg("lc1", "done", 10, { doneAt: 50, verdict: "changes" }), asg("lc2", "open", 30), asg("lc3", "queued", 20, { kind: "review", title: " " })] })), "Assignments");
  assert.deepEqual(list.map((i) => [i.label, i.hint]), [
    ["Title lc1", "Task · Frontend developer · done, changes requested · Worker queue"],
    ["Title lc2", "Task · Frontend developer · open · Worker queue"],
    ["lc3", "Review · Frontend developer · queued · Worker queue"],
  ]);
  for (const i of list) assert.deepEqual(i.run, { href: roomQueueHref("alpha") });
  assert.equal(new Set(list.map((i) => i.id)).size, 3);
  assert.match(list[0]!.keywords!, /lc1/);
  assert.equal(by(buildItems(input({ assignments: undefined })), "Assignments").length, 0);
});

test("[lc85 e2f] Ideas: archived ones are not offered, and they do not use up the cap", () => {
  const archived = Array.from({ length: CARD_CAP }, (_, n): Idea => ({ ...idea(`a${n}`, `old ${n}`), archived: true }));
  assert.deepEqual(by(buildItems(input({ ideas: [...archived, idea("i1", "Ship the palette")] })), "Ideas").map((i) => i.id), ["idea:i1"]);
});

test("[lc89] reports, the latest review, model assignments and bookmarked messages", () => {
  const done = (task: string, kind: "task" | "review", doneAt: number, report?: string) => ({ task, worker: "backend", from: "lead", by: "lead" as const, kind, title: `T ${task}`, dependsOn: [], at: 1, state: "done" as const, doneAt, recordedFor: true, ...(report !== undefined ? { report } : {}) });
  const base = input();
  const i = input({ assignments: [done("r1", "review", 10, "r1.md"), done("r2", "review", 20), done("t1", "task", 30, "t1.md")], marks: [{ pane: "w1:p2", key: "bubble:5", at: 5 }, { pane: "w1:p2", key: "bubble:9", at: 9 }, { pane: "gone", key: "bubble:1", at: 1 }] });
  const items = buildItems(i);
  assert.deepEqual(by(items, "Reports").map((x) => [x.label, x.run]), [["No verdict · T t1", { call: "reports", session: "alpha" }], ["No verdict · T r1", { call: "reports", session: "alpha" }]]);
  assert.match(by(items, "Reports")[0]!.keywords!, /t1\.md/);
  const latest = items.find((x) => x.id === "act:latest-review")!;
  assert.equal(latest.hint, "No verdict · T r2");
  const long = "x".repeat(72) + " Approved"; // 80 characters and more: the verdict leads, so it is never the part cut off
  for (const [verdict, word] of [["approved", "Approved"], ["changes", "Changes requested"]] as const) {
    const got = buildItems(input({ assignments: [{ ...done("r9", "review", 10, "r9.md"), title: long, verdict }] }));
    assert.ok(got.find((x) => x.id === "act:latest-review")!.hint!.startsWith(`${word} · xxx`));
    assert.ok(by(got, "Reports")[0]!.label.startsWith(`${word} · xxx`));
    assert.ok(by(got, "Reports")[0]!.label.length <= LABEL_MAX, "the verdict counts towards the label limit");
  }
  assert.deepEqual(latest.run, { href: roomQueueHref("alpha") }, "the newest review has no report: the queue page");
  assert.deepEqual(buildItems(input({ assignments: [done("r1", "review", 10, "r1.md")] })).find((x) => x.id === "act:latest-review")!.run, { call: "reports", session: "alpha" });
  assert.deepEqual(items.find((x) => x.id === "act:models")!.run, { call: "models", session: "alpha" });
  const marks = by(items, "Bookmarks");
  assert.equal(marks.length, 2, "a mark of an agent that is gone is not offered");
  assert.deepEqual(marks[0]!.run, { call: "bookmark", session: "alpha", pane: "w1:p2", key: "bubble:9" }, "newest first");
  assert.match(marks[0]!.label, /^Bookmarked message: /);
  const none = buildItems({ ...base, cards: [], assignments: [] });
  assert.equal(none.some((x) => x.id === "act:latest-review" || x.id === "act:models" || x.group === "Bookmarks" || x.group === "Reports"), false);
});

test("an agent stays findable by its key once the team gives it a role label [lc94 R5]", () => {
  const t = tree(pane("w1:p1", undefined, "idle"), pane("w1:p2", "secrev", "idle"));
  const member = { key: "secrev", name: "Sable", avatar: "slate", role: "Security reviewer", access: "read", model: "anthropic/m", thinking: "off", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1 };
  feedMembers({ t: "members.state", session: "alpha", rev: 1, manageable: true, order: [], sort: "manual", history: [], former: [], members: [member] });
  try {
    const items = buildItems(input({ cards: buildCards({ tree: t, now: NOW }) }));
    const sable = by(items, "Agents").find((i) => i.label === "Sable")!;
    assert.equal(sable.keywords, "secrev Security reviewer");
    assert.equal(rank(items, "secrev").find((i) => i.group === "Agents")?.id, "agent:w1:p2");
  } finally { resetMembers(); }
});
