// Fixes of the architect review [lc62 X2]: one wait rule for the cards and the strip, waits reaching the cards, the Back chip only for the room's owner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WAIT_MAX_AGE_MS } from "../../../src/shared/queueview.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import { buildCards } from "./roomview.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import { drawerSections } from "./drawer.ts";
import { isWaitLive, WAIT_FUTURE_SLACK_MS } from "./waitlive.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = 10_000_000_000;
const pane = (over: Partial<PaneNode> = {}): PaneNode => ({ paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", agentName: "tests", ...over });
const tree = (p: PaneNode): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: { [p.paneId]: p } });
const wait = (since: number) => ({ worker: "tests", on: "backend", text: "the order api", by: "worker" as const, since });
const qa = (waits: ReturnType<typeof wait>[]): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], waits });

test("isWaitLive: one rule, 6 h back (inclusive) and 60 s of future slack (inclusive), malformed is dead", () => {
  assert.equal(isWaitLive(wait(NOW - WAIT_MAX_AGE_MS), NOW), true);
  assert.equal(isWaitLive(wait(NOW - WAIT_MAX_AGE_MS - 1), NOW), false);
  assert.equal(WAIT_FUTURE_SLACK_MS, 60_000);
  assert.equal(isWaitLive(wait(NOW + 20_000), NOW), true);
  assert.equal(isWaitLive(wait(NOW + WAIT_FUTURE_SLACK_MS), NOW), true);
  assert.equal(isWaitLive(wait(NOW + WAIT_FUTURE_SLACK_MS + 1), NOW), false);
  assert.equal(isWaitLive(wait(Number.NaN), NOW), false);
  assert.equal(isWaitLive({ worker: "a", on: 1, text: "x", since: NOW }, NOW), false);
  assert.equal(isWaitLive({ worker: "a", on: "b", text: undefined, since: NOW }, NOW), false);
});

test("a fresh wait 20 s in the future shows on the card AND in the handoffs; a 7 h old wait on neither", () => {
  const fresh = wait(NOW + 20_000);
  const old = wait(NOW - 7 * 3_600_000);
  const t = tree(pane());
  assert.equal(buildCards({ tree: t, waits: [fresh], now: NOW })[0].state, "waiting");
  const freshRows = buildHandoffs2({ session: "team", waits: [fresh], now: NOW });
  assert.deepEqual(freshRows, [{ id: `w|tests|backend|${NOW + 20_000}`, from: "backend", to: "tests", subject: "the order api", state: "waiting", at: NOW + 20_000, ref: { t: "wait", worker: "tests", on: "backend" } }]);
    assert.equal(buildCards({ tree: t, waits: [old], now: NOW })[0].state, "idle");
  assert.deepEqual(buildHandoffs2({ session: "team", waits: [old], now: NOW }), []);
});

test("the drawer shows the live wait instead of 'None declared'", () => {
  const card = buildCards({ tree: tree(pane()), queue: qa([wait(NOW - 120_000)]), waits: [wait(NOW - 120_000)], now: NOW })[0];
  assert.match(drawerSections(card, qa([]), NOW).waiting ?? "", /^Waiting for Kit: the order api, declared 2 min ago/);
});

test("source: ONE buildCards (roomcards.ts: the page and the sidebar call cardsFor); the children get the cards; no `waits: []` anywhere; one 6 h constant", () => {
  const page = read("RoomPage.tsx");
  assert.equal(page.match(/buildCards\(/g)?.length ?? 0, 0, "the page asks cardsFor");
  assert.equal(page.match(/cardsFor\(/g)?.length, 1);
  const shared = read("roomcards.ts");
  assert.equal(shared.match(/buildCards\(/g)?.length, 1);
  assert.match(shared, /waits: q\?\.waits \?\? \[\]/);
  for (const f of ["RoomPage.tsx", "Roster.tsx", "AttentionCard.tsx", "RoomToast.tsx"]) assert.doesNotMatch(read(f), /waits: \[\]/, f);
  for (const f of ["Roster.tsx", "AttentionCard.tsx", "RoomToast.tsx"]) assert.doesNotMatch(read(f), /buildCards\(/, f);
  assert.match(page, /<Roster [^>]*cards=\{cards\}/);
  assert.match(page, /<AttentionCard [^>]*cards=\{cards\}/);
  assert.match(page, /<RoomToast [^>]*cards=\{cards\}/);
  for (const f of ["roomview.ts", "handoffmodel.ts"]) assert.doesNotMatch(read(f), /6 \* 60 \* 60 \* 1000|6 \* 3_600_000|FUTURE_SLACK_MS = /, `${f}: the rule lives in waitlive.ts`);
  assert.match(read("roomview.ts"), /isWaitLive/);
  assert.match(read("handoffmodel.ts"), /isWaitLive/);
});

test("the Back-to-team chip and roomBack are gone (the sidebar's Team room entry is the way back) [lc63 T1a-5]", () => {
  assert.throws(() => read("roomback.ts"));
  assert.doesNotMatch(read("../Shell.tsx"), /roomBack|room=\{/);
});

// ---- batch 2 ----
import { roomState } from "./roomstate.ts";

test("nav.ts: no `ui` parameter at all [lc63 T6]", () => {
  assert.doesNotMatch(read("../nav.ts"), /UiMode/);
  assert.match(read("../nav.ts"), /order: readonly string\[\] \| undefined\): Resolved/);
});

test("a card does not show the task of a worker that was relaunched since the brief was sent", () => {
  const run = { id: "e1", task: "t-42", by: "lead" as const, addedAt: 1, sentAt: 2 };
  const w = (relaunched: boolean) => ({ worker: "tests", held: false, pane: "ok" as const, relaunched, queued: [], queuedCount: 0, doneCount: 0, done: [], running: run });
  const q = (relaunched: boolean): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [w(relaunched)] });
  const t = tree(pane({ status: "working" }));
  assert.equal(buildCards({ tree: t, queue: q(false), now: NOW })[0].task, "t-42");
  assert.equal(buildCards({ tree: t, queue: q(true), now: NOW })[0].task, undefined);
});

test("a disconnected session is not 'not running'", () => {
  const base = { connection: "up", treeLoaded: true, sessionRunning: false, agentCount: 3 };
  assert.equal(roomState(base), "stopped");
  assert.equal(roomState({ ...base, sessionDisconnected: true }), "disconnected");
  assert.equal(roomState({ ...base, sessionRunning: true, sessionDisconnected: false }), "ready");
  const page = read("RoomPage.tsx");
  assert.match(page, /sessionDisconnected:/);
  assert.match(page, /This session is disconnected/);
});

test("source: a push tap shows one modal at a time; the page reads the clock through nowMs()", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /else if \(target\.kind === "hero"\) \{ setOpen\(undefined\); setFocusPane\(/);
  assert.match(page, /else if \(target\.kind === "drawer"\) setOpen\(target\.paneId, false, undefined, "conversation", true\);/);
  assert.doesNotMatch(page, /Date\.now\(\)/);
});

test("source: the last message is held by counted users (hero, drawer), nobody clears it by hand", () => {
  for (const f of ["AttentionCard.tsx", "AgentDrawer.tsx"]) {
    const src = read(f);
    assert.match(src, /holdLastMessage\(/, f);
    assert.doesNotMatch(src, /clearLastMessage|askLastMessage\(/, f);
  }
});

test("source: ONE useMedia (web/src/usemedia.ts) and one set of loose-input helpers", () => {
  assert.match(read("../usemedia.ts"), /^export function useMedia|\nexport function useMedia/);
  assert.throws(() => read("usemedia.ts"), /ENOENT/, "the room's copy is gone");
  for (const f of ["../MainArea.tsx", "../TimelineView.tsx", "RoomPage.tsx"]) {
    const src = read(f);
    assert.match(src, /from "(\.\.|\.)\/usemedia\.ts"/, f);
    assert.doesNotMatch(src, /matchMedia\(|function useMedia|function usePhone/, f);
  }
  for (const f of ["handoffmodel.ts", "usageview.ts"]) {
    const src = read(f);
    assert.match(src, /from "\.\/loose\.ts"/, f);
    assert.doesNotMatch(src, /const (rec|list|isNum|isStr|isTime) = /, f);
  }
  assert.match(read("loose.ts"), /export const rec = /);
});
