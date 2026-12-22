import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROOM_FOCUS_EXPIRY_MS, roomTarget, type RoomFocus } from "./roomfocus.ts";
import type { HeroItem } from "./roomview.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";

const AT = 5_000_000;
const pane = (id: string, status?: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", ...(status !== undefined ? { agent: "pi", status } : {}) });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const focus = (pane: string, over: Partial<RoomFocus> = {}): RoomFocus => ({ session: "team", pane, at: AT, compose: true, ...over });
const done = (paneId: string): HeroItem => ({ session: "team", paneId, kind: "done" });
const blocked = (paneId: string): HeroItem => ({ session: "team", paneId, kind: "blocked" });
const T = tree(pane("w1:p1", "done"), pane("w1:p2", "blocked"), pane("w1:p3", "done"), pane("w1:p4"));

test("roomTarget: a done hero item with compose -> the hero at its index, composing", () => {
  assert.deepEqual(roomTarget(focus("w1:p1"), [blocked("w1:p2"), done("w1:p1")], T, AT + 1), { kind: "hero", index: 1, compose: true });
});
test("roomTarget: a blocked pane -> its drawer, never the hero, even when it is a hero item", () => {
  assert.deepEqual(roomTarget(focus("w1:p2", { compose: false }), [blocked("w1:p2"), done("w1:p1")], T, AT), { kind: "drawer", paneId: "w1:p2" });
  assert.deepEqual(roomTarget(focus("w1:p2", { compose: true }), [blocked("w1:p2")], T, AT), { kind: "drawer", paneId: "w1:p2" });
});
test("roomTarget: a done worker that is no hero item -> its drawer; a done hero item without compose too", () => {
  assert.deepEqual(roomTarget(focus("w1:p3"), [done("w1:p1")], T, AT), { kind: "drawer", paneId: "w1:p3" });
  assert.deepEqual(roomTarget(focus("w1:p1", { compose: false }), [done("w1:p1")], T, AT), { kind: "drawer", paneId: "w1:p1" });
});
test("roomTarget: a pane that is gone, a plain shell and prototype names are dropped", () => {
  assert.deepEqual(roomTarget(focus("w9:p9"), [], T, AT), { kind: "drop" });
  assert.deepEqual(roomTarget(focus("w1:p4"), [], T, AT), { kind: "drop" }, "a shell has no agent");
  for (const p of ["__proto__", "constructor", "toString"]) assert.deepEqual(roomTarget(focus(p), [], T, AT), { kind: "drop" }, p);
});
test("roomTarget: exactly 20 000 ms is alive, 20 001 is dropped (also when the tree is missing)", () => {
  assert.equal(ROOM_FOCUS_EXPIRY_MS, 20_000);
  assert.equal(roomTarget(focus("w1:p1"), [done("w1:p1")], T, AT + 20_000).kind, "hero");
  assert.deepEqual(roomTarget(focus("w1:p1"), [done("w1:p1")], T, AT + 20_001), { kind: "drop" });
  assert.deepEqual(roomTarget(focus("w1:p1"), [], undefined, AT + 20_001), { kind: "drop" });
});
test("roomTarget: another session is dropped; a missing or not yet live tree waits", () => {
  assert.deepEqual(roomTarget(focus("w1:p1", { session: "other" }), [done("w1:p1")], T, AT), { kind: "drop" });
  assert.deepEqual(roomTarget(focus("w1:p1"), [], undefined, AT), { kind: "wait" });
  assert.deepEqual(roomTarget(focus("w1:p1"), [], { ...T, instance: "" }, AT), { kind: "wait" });
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
test("source: the Shell's push effect is the room branch only [lc63 T6]: it sets roomFocus and clears the marker (the strip effect replaced the address by the room); no uiMode, no Classic zoom, no navigated marker", () => {
  const shell = read("../Shell.tsx");
  const effect = shell.slice(shell.indexOf("const d = decideReply("), shell.indexOf("}, [pending, all, list]);"));
  assert.match(effect, /roomFocus\.set\(\{ session: pending\.session, pane: pending\.pane, at: pending\.at, compose: d\.open \}\)/);
  assert.match(effect, /pendingReply\.set\(undefined\)/);
  assert.doesNotMatch(effect, /location\.|roomHref|uiMode|navigated|open: true|tabHref/, "the marker effect only sets roomFocus: the address already went straight to the room (no terminal tab flash, no history entry) [T8 P2-1]");
  assert.doesNotMatch(shell, /location\.hash\s*=/, "no history-adding hash assignment in the Shell");
  assert.doesNotMatch(shell, /uiMode|navigated: true/);
});
test("source: RoomPage consumes the focus once for its own session; AttentionCard focuses the composer once", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /focus\.session !== session/);
  assert.match(page, /roomTarget\(/);
  assert.match(page, /\n\s+roomFocus\.set\(undefined\); \/\/ one-shot\n\s+if \(target\.kind === "hero" && narrow\)/, "used once: cleared before the target is applied");
  assert.match(page, /focusPane=\{/);
  assert.match(page, /ROOM_FOCUS_EXPIRY_MS/);
  const card = read("AttentionCard.tsx");
  assert.match(card, /focusPane\?: string/);
  assert.match(card, /autoFocus=\{composeFor === item\.paneId\}/);
  assert.match(card, /setComposeFor\(undefined\)/);
});
