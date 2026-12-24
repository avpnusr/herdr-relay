// [lc94-p17] Audit findings: a seeded model is not offered as "configured", the TASK §3 words, the roster names who has no running agent, the team list at 1, 10 and 25.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { feedMembers, members, resetMembers } from "./members.ts";
import { buildCards } from "./room/roomview.ts";
import { awayLines, teamEntries, teamRows } from "./sidebarteam.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = 1_000_000;

/** A team of `n` people: the lead and n-1 members; `running` says which members have an agent. */
function team(n: number, over: (i: number) => Record<string, unknown> = () => ({}), running: (i: number) => boolean = () => true) {
  const ms = Array.from({ length: n - 1 }, (_, i) => ({ key: `w${i}`, name: `Worker ${i}`, avatar: "kit", role: "Developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1, pane: `w1:p${i + 2}`, ...over(i) }));
  const rec = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev: 1, order: ms.map((m) => m.key), sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false }, members: ms, former: [], history: [] });
  assert.ok(rec, "a valid record");
  resetMembers();
  feedMembers(membersStateOf(rec, true));
  const pane = (id: string, name: string): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", agentName: name });
  const panes = [pane("w1:p1", "lead"), ...ms.flatMap((m, i) => (running(i) ? [pane(m.pane, m.key)] : []))];
  const tree: SessionTree = { name: "shop", instance: "i", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) };
  const state = members.get().get("shop")!;
  return { state, entries: teamEntries(teamRows(buildCards({ tree, now: NOW }), NOW), state, tree, "w1:p1") };
}

test("§12: the team list holds 1, 10 and 25 people once each, the lead first, the members in the chosen order", () => {
  for (const n of [1, 10, 25]) {
    for (const running of [() => true, (i: number) => i % 3 !== 0]) {
      const { entries } = team(n, undefined, running);
      assert.equal(entries.length, n, `${n} rows`);
      assert.equal(new Set(entries.map((e) => e.id)).size, n, "no row twice");
      assert.equal(entries[0]!.key, "lead");
      assert.deepEqual(entries.slice(1).map((e) => e.key), Array.from({ length: n - 1 }, (_, i) => `w${i}`));
    }
  }
});

test("roster: who has no running agent is named, one line per state; nobody away, no line", () => {
  assert.deepEqual(awayLines(team(3).entries), []);
  const { entries } = team(6, (i) => (i === 2 ? { state: "joining" } : i === 3 ? { state: "leaving" } : {}), (i) => i === 4);
  assert.deepEqual(awayLines(entries), [
    { head: "2 members offline", names: ["Worker 0", "Worker 1"] },
    { head: "1 member joining", names: ["Worker 2"] },
    { head: "1 member leaving", names: ["Worker 3"] },
  ]);
});

test("roster: the lines are drawn from the same entries as the sidebar, names as text", () => {
  const src = read("room/Roster.tsx");
  assert.match(src, /awayLines\(teamEntries\(teamRows\(cards, now\), team, tree, leadPaneFor\(tree, session, team\)\)\)/);
  assert.match(src, /data-testid="room-away"/);
  assert.match(src, /<bdi>\{name\}<\/bdi>/);
});

test("B12/B30: a seeded model is kept by the parser; no Switch to configured, and the row says it is not saved", () => {
  assert.equal(team(2, () => ({ modelRecorded: true })).state.members[0]!.modelRecorded, true);
  const drawer = read("room/AgentDrawer.tsx");
  assert.match(drawer, /member\?\.modelRecorded !== true && splitRef\(mismatch\.ref\) !== undefined \? \{ onSwitch:/);
  assert.match(drawer, /unsaved=\{member\?\.modelRecorded === true\}/);
  assert.match(read("room/ModelMismatch.tsx"), /row\("Configured", m\.configured\.provider, m\.configured\.model, unsaved === true \? " \(not saved yet\)" : ""\)/);
  assert.doesNotMatch(drawer + read("room/ModelMismatch.tsx"), /recorded at start/i);
});

test("TASK §3 words; the remove dialog says Available and Finished", () => {
  const add = read("MemberDialog.tsx");
  assert.match(add, /<bdi>\{who\}<\/bdi> joined your team as <bdi>\{f\.role\.trim\(\)\}<\/bdi>\./);
  assert.match(add, /a\.step === "start" \? <><bdi>\{sentName\}<\/bdi> is joining your team…<\/>/);
  assert.doesNotMatch(add, /Starting the new agent/);
  assert.match(read("RemoveDialog.tsx"), /idle: "Available", done: "Finished"/);
});
