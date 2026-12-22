// lc67 E4b: handoffArgs, the pure input of the handoff model: which session, which timeline range, which role -> pane lookup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handoffArgs } from "./handoffinput.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import { cardsFor } from "./roomcards.ts";
import type { Card } from "./roomview.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedState } from "../feedstore.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
const card = (paneId: string, role: string): Card => ({ paneId, role }) as unknown as Card;
const qa = (session: string, over: Partial<QueueAnswer> = {}): { a: QueueAnswer; session: string } =>
  ({ session, a: { state: "ok", holdAll: false, skipped: 0, workers: [], ...over } });
const tl = (): TimelineAnswer => ({ from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes: [], links: [] });
const base = { session: "team", now: NOW, cards: [] as Card[] };

test("handoffArgs: the queue only when it is this session's", () => {
  const mine = qa("team");
  assert.equal(handoffArgs({ ...base, qa: mine }).queue, mine.a);
  assert.equal(handoffArgs({ ...base, qa: qa("other") }).queue, undefined);
  assert.equal(handoffArgs({ ...base }).queue, undefined);
});

test("handoffArgs: waits come from this session's queue answer only; none otherwise", () => {
  const w = [{ worker: "backend", on: "lead", text: "x", by: "worker" as const, since: NOW - MIN }];
  assert.deepEqual(handoffArgs({ ...base, qa: qa("team", { waits: w }) }).waits, w);
  assert.deepEqual(handoffArgs({ ...base, qa: qa("other", { waits: w }) }).waits, []);
  assert.deepEqual(handoffArgs({ ...base, qa: qa("team") }).waits, []);
});

test("handoffArgs: roles pass through from this session's queue answer only", () => {
  const roles = [{ role: "backend", started: 5 }];
  assert.deepEqual(handoffArgs({ ...base, qa: qa("team", { roles }) }).roles, roles);
  assert.equal(handoffArgs({ ...base, qa: qa("other", { roles }) }).roles, undefined);
  assert.equal(handoffArgs({ ...base }).roles, undefined);
});

test("handoffArgs: the timeline snapshot counts only for the range `today`", () => {
  const answer = tl();
  assert.equal(handoffArgs({ ...base, snap: { range: "today", answer } }).links, answer);
  for (const range of ["week", "24h", "", "Today"]) assert.equal(handoffArgs({ ...base, snap: { range, answer } }).links, undefined, range);
  assert.equal(handoffArgs({ ...base }).links, undefined);
});

test("handoffArgs: the feed counts for this session only; leadPane from the argument, else the feed's", () => {
  const feed = { session: "team", status: "ok", entries: [], leadPane: "w1:p1" } as FeedState;
  assert.equal(handoffArgs({ ...base, feed }).feed, feed.entries);
  assert.equal(handoffArgs({ ...base, feed }).leadPane, "w1:p1");
  assert.equal(handoffArgs({ ...base, feed, leadPane: "w1:p9" }).leadPane, "w1:p9");
  const other = { ...feed, session: "other" } as FeedState;
  assert.equal(handoffArgs({ ...base, feed: other }).feed, undefined);
  assert.equal(handoffArgs({ ...base, feed: other }).leadPane, undefined);
  assert.equal(handoffArgs({ ...base, feed: other, leadPane: "w1:p9" }).leadPane, "w1:p9");
});

test("handoffArgs: paneOf maps the role (lower-case, trimmed) to the pane id; two cards with a role = an array (ambiguous)", () => {
  const p = handoffArgs({ ...base, cards: [card("p1", "lead"), card("p2", " Herdr-Relay.Backend "), card("p3", "frontend"), card("p4", "Frontend")] }).paneOf as Map<string, unknown>;
  assert.equal(p.get("lead"), "p1");
  assert.equal(p.get("herdr-relay.backend"), "p2");
  assert.deepEqual(p.get("frontend"), ["p3", "p4"]);
  assert.equal(p.get("backend"), undefined, "the queue role 'backend' is not the agent name 'herdr-relay.backend'");
});

test("handoffArgs: the same card twice (same pane) is not ambiguous", () => {
  const p = handoffArgs({ ...base, cards: [card("p2", "backend"), card("p2", "Backend")] }).paneOf as Map<string, unknown>;
  assert.equal(p.get("backend"), "p2");
});

test("handoffArgs: an ambiguous worker role gives no `reported` row (the model reads an array as 'no single pane')", () => {
  const assignments: AssignmentView[] = [{ task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dependsOn: [], at: NOW - 30 * MIN, state: "open", recordedFor: false }];
  const entries = [{ id: "m1", at: NOW - MIN, from: "backend", to: "lead", fromPane: "p2", toPane: "p1", text: "DONE t1", state: "confirmed" }];
  const feed = { session: "team", status: "ok", entries, leadPane: "p1" } as unknown as FeedState;
  const one = handoffArgs({ ...base, session: "team", qa: qa("team", { assignments }), feed, cards: [card("p1", "lead"), card("p2", "backend")] });
  const two = handoffArgs({ ...base, session: "team", qa: qa("team", { assignments }), feed, cards: [card("p1", "lead"), card("p2", "backend"), card("p5", "backend")] });
  assert.equal(buildHandoffs2(one).find((h) => h.ref.t === "assign")?.state, "reported");
  assert.equal(buildHandoffs2(two).find((h) => h.ref.t === "assign")?.state, "assigned");
});

test("handoffArgs: the role match is cardsFor's (a 'herdr-relay.backend' agent and the queue role of that name), checked against cardsFor itself", () => {
  const pane = (paneId: string, agentName: string): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "working", agentName });
  const tree: SessionTree = { name: "team", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", "Herdr-Relay.Backend"), "w1:p2": pane("w1:p2", "frontend") } };
  const q = qa("team", { workers: [{ worker: "herdr-relay.backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], running: { task: "t1" } } as never] });
  const cards = cardsFor(tree, q, "team", NOW);
  const owner = cards.find((c) => c.task === "t1");
  assert.ok(owner, "cardsFor matched the queue worker to the card");
  const p = handoffArgs({ ...base, qa: q, cards }).paneOf as Map<string, unknown>;
  assert.equal(p.get("herdr-relay.backend"), owner.paneId, "the same role resolves to the same pane");
  assert.equal(p.get("frontend"), "w1:p2");
});

test("handoffArgs: missing and junk pieces never throw", () => {
  assert.doesNotThrow(() => handoffArgs(undefined as never));
  assert.doesNotThrow(() => handoffArgs({ session: "t", now: NOW, cards: undefined as never }));
  assert.doesNotThrow(() => handoffArgs({ ...base, cards: [null, { role: 3 }, card("", "x"), card("p", "")] as never, qa: {} as never, snap: 5 as never, feed: null as never }));
  const a = handoffArgs({ ...base, cards: [null, { role: 3 }, card("", "x"), card("p", "")] as never });
  assert.equal((a.paneOf as Map<string, unknown>).size, 0);
});

test("handoffArgs: the input is not changed", () => {
  const q = Object.freeze(qa("team"));
  const cards = Object.freeze([Object.freeze(card("p1", "lead"))]);
  assert.doesNotThrow(() => handoffArgs({ ...base, qa: q, cards }));
});
