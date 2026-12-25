// lc98-f8 R100 (design 4.5): what of the timeline's estimated cost can honestly be named for an assignment.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkJournalEvent, WorkAssignmentView } from "../../../src/shared/workproto.ts";
import type { TimelineLane } from "../../../src/shared/timeline.ts";
import { usageOf } from "./usage.ts";

const part = (id: string, name: string, state = "done") => ({ id, task: "t", member: { name, avatar: "kit" }, state });
const row = (id: string, name = "Kit", o: Record<string, unknown> = {}) => ({ id, root: id, state: "done", parts: [part(id, name)], ...o }) as unknown as WorkAssignmentView;
const ev = (ts: number, kind: string, assignment: string, to: string, o: Record<string, unknown> = {}) => ({ ts, kind, actor: kind === "assigned" ? "Milo" : to, ...(kind === "assigned" ? { to } : {}), assignment, ...o }) as unknown as WorkJournalEvent;
const lane = (role: string, bars: [number, number, number][], o: Record<string, unknown> = {}): TimelineLane => ({ group: "shop", role, marks: [], bars: bars.map(([s, e, usd]) => ({ s, e, n: 1, usd })), ...o });
const keys = new Map([["Kit", "backend"], ["Ada", "frontend"]]);
const of = (o: { rows: WorkAssignmentView[]; all?: WorkAssignmentView[]; events: WorkJournalEvent[]; lanes: TimelineLane[]; more?: boolean }) =>
  usageOf({ session: "shop", rows: o.rows, all: o.all ?? o.rows, events: o.events, lanes: o.lanes, more: o.more === true, keys, now: 1000 });

test("a bar inside one assignment counts; another team, another role, a plain group and time after the hand-in do not", () => {
  const u = of({
    rows: [row("a")], events: [ev(10, "assigned", "a", "Kit"), ev(50, "handed_in", "a", "Kit"), ev(90, "completed", "a", "Kit")],
    lanes: [lane("backend", [[20, 30, 1.25], [40, 45, 0.5], [60, 70, 9]]), lane("backend", [[20, 30, 7]], { group: "docs" }), lane("backend", [[20, 30, 7]], { plain: true }), lane("frontend", [[20, 30, 7]])],
  });
  assert.deepEqual(u.rows.get("a"), { atLeast: 1.75 });
  assert.deepEqual(u.total, { atLeast: 1.75, from: 1, of: 1 });
});

test("two assignments of one agent open at once: not attributable", () => {
  const u = of({ rows: [row("a"), row("b")], events: [ev(10, "assigned", "a", "Kit"), ev(15, "assigned", "b", "Kit"), ev(50, "completed", "a", "Kit"), ev(60, "completed", "b", "Kit")], lanes: [lane("backend", [[20, 30, 1]])] });
  assert.equal(u.rows.get("a"), null);
  assert.equal(u.total, null);
});

test("a moved assignment keeps what the first agent spent; the lead's own cost is never counted", () => {
  const moved = row("b", "Ada");
  const lead = row("c", "Milo");
  const u = of({
    rows: [moved, lead],
    events: [ev(10, "assigned", "a", "Kit"), ev(12, "started", "a", "Kit"), ev(30, "assigned", "b", "Ada", { replaces: "a" }), ev(50, "completed", "b", "Ada"), ev(10, "assigned", "c", "Milo"), ev(60, "completed", "c", "Milo")],
    lanes: [lane("backend", [[20, 25, 1]]), lane("frontend", [[35, 40, 2]]), lane("lead", [[20, 25, 5]])],
  });
  assert.deepEqual(u.rows.get("b"), { atLeast: 3 });
  assert.equal(u.rows.get("c"), null);
  assert.deepEqual(u.total, { atLeast: 3, from: 1, of: 2 });
});

test("a cut journal: nothing before what is loaded, and an open assignment it does not show blocks its agent", () => {
  const events = [ev(100, "assigned", "a", "Kit"), ev(150, "completed", "a", "Kit")];
  assert.deepEqual(of({ rows: [row("a")], events, more: true, lanes: [lane("backend", [[20, 30, 4], [110, 120, 1]])] }).rows.get("a"), { atLeast: 1 });
  const open = row("z", "Kit", { state: "working", parts: [part("z", "Kit", "working")] });
  assert.equal(of({ rows: [row("a")], all: [row("a"), open], events, more: true, lanes: [lane("backend", [[110, 120, 1]])] }).rows.get("a"), null);
});
