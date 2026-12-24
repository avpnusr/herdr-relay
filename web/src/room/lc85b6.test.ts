// lc85 code review findings (b6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { CardState as Truth } from "../../../src/shared/cardstate.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { agentEvents } from "./agentevents.ts";
import { briefingOf, type BriefCard } from "./briefing.ts";
import type { Card } from "./roomview.ts";
import { workGroups } from "./workview.ts";

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const H = 60 * MIN;
const iso = (s: string): string => `⁨${s}⁩`;
const a = (o: Partial<AssignmentView>): AssignmentView => ({ task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title", dependsOn: [], at: NOW - MIN, state: "open", recordedFor: false, ...o });
const bc = (role: string, label: string, bucket: string, variant: string = bucket): BriefCard => ({ role, label, status: bucket === "working" ? "working" : "idle", cs: { variant, line: "available", bucket } as Truth });
const own = a({ worker: "lead", task: "o", title: "Plan" });
const titleOf = (cards: BriefCard[], assignments: AssignmentView[] = [own]) => briefingOf({ cards, heroCount: 0, assignments, now: NOW, leadName: "Milo" }).title;
const kit = bc("backend", "Kit", "working");

test("P1: the lead's own task is a headline only while the team works, and claims activity only when the lead works", () => {
  assert.equal(titleOf([bc("lead", "Milo", "working"), kit]), `Milo is working on “${iso("Plan")}”`);
  assert.equal(titleOf([bc("lead", "Milo", "working")]), `Milo is working on “${iso("Plan")}”`);
  assert.equal(titleOf([bc("lead", "Milo", "idle"), kit]), `Milo’s open task: “${iso("Plan")}”`);
  assert.equal(titleOf([bc("lead", "Milo", "idle"), bc("backend", "Kit", "idle")]), "The team is available");
  assert.equal(titleOf([bc("lead", "Milo", "needs"), kit]), "Milo needs your approval", "a blocked lead: the blocker line");
  assert.equal(titleOf([bc("lead", "Milo", "waiting", "paused"), kit]), "Kit is working");
  assert.equal(titleOf([bc("lead", "Milo", "working"), kit], [{ ...own, at: NOW - 25 * H }]), "Milo and Kit are working", "25 h old: never");
});

test("P1: a recorded open task of an idle team is never 'nothing is assigned'", () => {
  const b = briefingOf({ cards: [bc("lead", "Milo", "idle")], heroCount: 0, assignments: [own], now: NOW, leadName: "Milo" });
  assert.deepEqual(b.lines, []);
});

test("P1: under an open-task headline the working teammate is still told", () => {
  const b = briefingOf({ cards: [bc("lead", "Milo", "idle"), kit], heroCount: 0, assignments: [own], now: NOW, leadName: "Milo" });
  assert.deepEqual(b.lines, ["Kit is working"]);
});

test("P2: a report the lead made is not the worker's own words: the briefing and the Activity detail say who reported", () => {
  const progress = { label: "halfway", at: NOW - MIN, by: "lead" as const };
  const card: BriefCard = { role: "backend", label: "Kit", status: "working", cs: { variant: "working", line: "current", bucket: "working", task: { task: "t1", title: "Title", assignedBy: "lead", recordedFor: false, since: NOW, kind: "task", more: 0, workerMade: false } } as Truth };
  const b = briefingOf({ cards: [bc("lead", "Milo", "idle"), card], heroCount: 0, assignments: [a({ progress })], now: NOW, leadName: "Milo" });
  assert.match(b.lines.join("\n"), /reported 1 min ago \(reported by Milo\)/);
  const cards = [{ paneId: "p1", role: "lead", label: "Milo" }, { paneId: "p2", role: "backend", label: "Kit" }] as unknown as Card[];
  const events = agentEvents({ role: "backend", session: "s", cards, assignments: [a({ progress })] });
  assert.match(events.find((e) => e.kind === "progress")!.detail!, / · Reported by Milo$/);
});

const wc = (role: string, label: string, status: string, state: string = status): Card => ({ paneId: `p-${role}`, role, label, status, state, cs: {} } as unknown as Card);
const groups = (o: Partial<QueueAnswer>, cards: Card[]) => Object.fromEntries(workGroups({ state: "ok", holdAll: false, skipped: 0, workers: [], ...o }, cards, NOW).map((g) => [g.key, g.rows]));
const wait = { worker: "backend", on: "tests", text: "fixtures", by: "worker" as const, since: NOW - MIN };
const team = [wc("backend", "Kit", "working"), wc("tests", "Pip", "idle")];

test("P2: blocked or asking beats a declared wait, as on the cards", () => {
  for (const [state, note] of [["blocked", "Needs your approval"], ["input", "Needs your answer"]] as const) {
    assert.equal(groups({ waits: [wait], assignments: [a({})] }, [wc("backend", "Kit", "idle", state), team[1]!]).waiting![0]!.note, note);
  }
});

test("P2: a live wait without an open record is its own Waiting row, and that worker is not 'unrecorded'", () => {
  const g = groups({ waits: [wait] }, team);
  assert.deepEqual(g.waiting!.map((r) => [r.id, r.title, r.note, r.pane]), [["work-row-backend-wait", "Backend developer", `Waiting for Pip: “${iso("fixtures")}”`, "p-backend"]]);
  assert.equal(g.unrecorded, undefined);
  assert.equal(groups({ waits: [{ ...wait, since: NOW - 7 * H }] }, team).waiting, undefined, "a dead wait is none");
  assert.equal(groups({ waits: [wait], assignments: [a({})] }, team).waiting!.length, 1, "the open record carries it");
});

test("P2: a queued row shows its own dependency, never the worker's wait", () => {
  const rows = groups({ waits: [wait], assignments: [a({ state: "queued", task: "q" }), a({ state: "queued", task: "dep", dependsOn: ["free"] }), a({ worker: "tests", task: "free", title: "Free" })] }, team).waiting!;
  assert.equal(rows.find((r) => r.id === "work-row-backend-q")!.note, undefined);
  assert.equal(rows.find((r) => r.id === "work-row-backend-dep")!.note, `Waiting for Pip: “${iso("Free")}”`);
});

test("P2: rows of two records never share a key; a repeated test id gets the done time", () => {
  const done = (ago: number) => a({ state: "done", at: NOW - ago - MIN, doneAt: NOW - ago });
  assert.deepEqual(groups({ assignments: [done(MIN), done(2 * MIN)] }, team).done!.map((r) => r.id), [`work-row-backend-t1-${NOW - MIN}`, `work-row-backend-t1-${NOW - 2 * MIN}`]);
  assert.deepEqual(groups({ assignments: [done(MIN)] }, team).done!.map((r) => r.id), ["work-row-backend-t1"]);
  assert.match(readFileSync(new URL("RoomQueue.tsx", import.meta.url), "utf8"), /key=\{`\$\{r\.id\}:\$\{r\.at \?\? r\.pane\}`\}/);
});

test("the lead is found by pane, not by name: a worker may carry the same name [lc94 R4]", () => {
  const twin = { ...bc("backend", "Milo", "working"), paneId: "p2" };
  const boss = { ...bc("lead", "Milo", "idle"), paneId: "p1" };
  const b = briefingOf({ cards: [twin, boss], heroCount: 0, assignments: [own], now: NOW, leadName: "Milo", leadPane: "p1" });
  assert.equal(b.title, `Milo’s open task: “${iso("Plan")}”`, "the idle lead is not said to work on it");
  assert.ok(b.lines.includes("Milo is working"), `the worker is still listed: ${b.lines.join(" / ")}`);
  // a trusted lead pane whose role is not "lead"
  assert.equal(briefingOf({ cards: [twin, { ...boss, role: "planner", status: "working", cs: twin.cs }], heroCount: 0, assignments: [own], now: NOW, leadName: "Milo", leadPane: "p1" }).title, `Milo is working on “${iso("Plan")}”`);
  assert.match(readFileSync(new URL("Briefing.tsx", import.meta.url), "utf8"), /leadName: lead\.label, leadPane: lead\.paneId/);
});
