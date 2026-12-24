// lc94 p9: one set of status words for the sidebar, roster, filters and drawer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCards, statusLabel, type Card } from "./roomview.ts";
import { chipText, chipWord } from "./roomchip.ts";
import { cardLine, completedLine } from "./cardview.ts";
import { countsOf, filterCards } from "./roomlayout.ts";
import { FILTER_LABEL } from "./layoutview.ts";
import { teamRows } from "../sidebarteam.ts";
import { workGroups } from "./workview.ts";
import { DONE_WINDOW_MS } from "../attention.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const assign = (over: Partial<AssignmentView> = {}): AssignmentView => ({ task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Responsive layout", dependsOn: [], at: NOW - 600 * MIN, state: "open", recordedFor: false, ...over });
const recorded = assign({ state: "done", doneAt: NOW - 120 * MIN });
const card = (status: AgentStatus, over: Partial<PaneNode> = {}, assigns: AssignmentView[] = [], facts: { waits?: { worker: string; on: string; text: string; since: number }[]; pausedUntil?: number; asks?: boolean } = {}): Card => {
  const p: PaneNode = { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", agentName: "backend", status, ...over };
  const tree: SessionTree = { name: "team", instance: "i", workspaces: [], panes: { [p.paneId]: p } };
  return buildCards({ tree, now: NOW, ...(facts.waits !== undefined ? { waits: facts.waits } : {}), facts: { assigns, ...(facts.pausedUntil !== undefined ? { pausedUntil: () => facts.pausedUntil } : {}), ...(facts.asks ? { asks: () => true } : {}) } })[0]!;
};
const words = (c: Card): string[] => [chipWord(c), chipText(c), statusLabel(c, NOW)];

test("Finished for the done window, then Available", () => {
  assert.deepEqual(words(card("done", { since: NOW - 4 * MIN })), ["Finished", "Finished", "Finished 4 min ago"]);
  assert.deepEqual(words(card("done", { since: NOW + 20_000 })), ["Finished", "Finished", "Finished"], "newer than the 30 s tick is still fresh");
  for (const c of [card("done", { since: NOW - DONE_WINDOW_MS - 1 }), card("done"), card("idle")]) assert.deepEqual(words(c), ["Available", "Available", "Available"]);
});

test("Assigned, not started; Unknown; Waiting for input", () => {
  const t = "Assigned, not started";
  assert.deepEqual(words(card("idle", {}, [assign()])), [t, t, t]);
  assert.deepEqual(words(card("done", {}, [assign()])), [t, t, t]);
  assert.deepEqual(words(card("unknown")), ["Unknown", "Unknown", "Unknown"]);
  assert.equal(cardLine(card("unknown"), NOW).label, "", "an unknown agent is not said to be available");
  const input = "Waiting for input";
  assert.deepEqual(words(card("blocked")), [input, input, input]);
  assert.deepEqual(words(card("idle", {}, [], { asks: true })), [input, input, input]);
});

test("the queue's work row of an idle agent with an open record says the same words", () => {
  const rows = workGroups({ state: "ok", holdAll: false, skipped: 0, workers: [], assignments: [assign()] }, [card("idle", {}, [assign()])], NOW);
  assert.deepEqual(rows.find((g) => g.key === "idle")!.rows.map((r) => r.note), ["Assigned, not started"]);
});

test("Blocked: a provider pause and a long declared wait; a short one keeps the name", () => {
  const until = new Date(NOW + 60 * MIN);
  const hhmm = `${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}`;
  const paused = card("idle", {}, [], { pausedUntil: until.getTime() });
  assert.deepEqual(words(paused), ["Blocked", `Blocked until ${hhmm}`, `Blocked until ${hhmm}`]);
  assert.equal(cardLine(paused, NOW).label, "Blocked");
  const waiting = (ago: number) => card("idle", {}, [], { waits: [{ worker: "backend", on: "frontend", text: "x", since: NOW - ago }] });
  assert.deepEqual(words(waiting(14 * MIN)), ["Waiting", "Waiting for Frontend developer", "Waiting for Frontend developer"]);
  assert.deepEqual(words(waiting(15 * MIN)), ["Blocked", "Blocked", "Blocked, waiting for Frontend developer"]);
});

test("the Completed line: only an available worker with a record", () => {
  assert.deepEqual(completedLine(card("idle", {}, [recorded]), NOW), { title: "Responsive layout", age: "2 h ago" });
  for (const c of [card("idle"), card("done", { since: NOW }, [recorded]), card("unknown", {}, [recorded]), card("idle", {}, [recorded], { asks: true }), card("blocked", {}, [recorded])]) assert.equal(completedLine(c, NOW), undefined);
  const row = teamRows([card("idle", {}, [recorded])], NOW)[0]!;
  assert.deepEqual(row.done, { title: "Responsive layout", age: "2 h ago" });
  assert.match(row.name, /, Available, Completed Responsive layout, 2 h ago\. Open details\.$/);
});

test("the filter Available holds only agents whose word is Available", () => {
  assert.equal(FILTER_LABEL.idle, "Available");
  const cards = [card("idle"), card("done"), card("unknown"), card("idle", {}, [assign()])];
  assert.equal(countsOf(cards).idle, 2);
  assert.deepEqual(filterCards(cards, "idle").map((c) => chipWord(c)), ["Available", "Available"]);
  assert.equal(filterCards(cards, "all").length, 4);
});

test("the Completed line is text in the sidebar, the grid tiles and the drawer; the chip wraps instead of being cut", () => {
  const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  for (const f of ["../SidebarTeam.tsx", "RosterTile.tsx", "DrawerHeader.tsx"]) assert.match(read(f), /Completed(Line)? /, f);
  assert.match(read("RosterTile.tsx"), /<span class="r-done-t" dir="auto">Completed \{done\.title\}<\/span>/);
  assert.match(read("room-roster.css"), /\.r-tile-status \.r-chip \{[^}]*white-space: normal/);
});
