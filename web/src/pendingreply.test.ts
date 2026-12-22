import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { decideReply, REPLY_EXPIRY_MS, replyTimeLeft } from "./pendingreply.ts";

const pane = (paneId: string, tabId: string, status?: AgentStatus): PaneNode => ({ paneId, tabId, workspaceId: "w1", cwd: "/", title: "", ...(status !== undefined ? { status } : {}) });
const treeOf = (...panes: PaneNode[]): SessionTree => ({ name: "S", instance: "i", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) }) as unknown as SessionTree;
const P = { session: "S", pane: "w1:p1", at: 1000 };
const NOW = 1000;

test("decideReply: expiry is exactly 20 000 ms (alive) vs 20 001 (dropped), before anything else", () => {
  assert.equal(REPLY_EXPIRY_MS, 20_000);
  const t = treeOf(pane("w1:p1", "w1:t1", "blocked"));
  assert.equal(decideReply(P, t, true, NOW + 20_000).kind, "go");
  assert.deepEqual(decideReply(P, t, true, NOW + 20_001), { kind: "drop" });
  assert.deepEqual(decideReply(P, undefined, false, NOW + 20_001), { kind: "drop" }, "expired beats wait");
});

test("decideReply: waits for a tree that is missing or not real", () => {
  assert.deepEqual(decideReply(P, undefined, true, NOW), { kind: "wait" });
  assert.deepEqual(decideReply(P, treeOf(pane("w1:p1", "w1:t1", "blocked")), false, NOW), { kind: "wait" });
});

test("decideReply: a pane that is not there is dropped, `__proto__`, `constructor` and `toString` included", () => {
  const t = treeOf(pane("w1:p1", "w1:t1", "blocked"));
  for (const bad of ["w1:p9", "__proto__", "constructor", "toString", "hasOwnProperty"]) assert.deepEqual(decideReply({ ...P, pane: bad }, t, true, NOW), { kind: "drop" }, bad);
});

test("decideReply: an INHERITED pane id (a polluted prototype) is a miss, only own properties count", () => {
  const t = { name: "S", instance: "i", workspaces: [], panes: Object.create({ "w1:p9": pane("w1:p9", "w1:t1", "done") }) } as unknown as SessionTree;
  assert.deepEqual(decideReply({ ...P, pane: "w1:p9" }, t, true, NOW), { kind: "drop" });
});

test("decideReply: a shell (no status) is dropped", () => {
  assert.deepEqual(decideReply(P, treeOf(pane("w1:p1", "w1:t1")), true, NOW), { kind: "drop" });
});

test("decideReply: blocked is zoom only, every other status opens the box", () => {
  assert.deepEqual(decideReply(P, treeOf(pane("w1:p1", "w1:t1", "blocked")), true, NOW), { kind: "go", tab: "w1:t1", open: false });
  for (const s of ["done", "idle", "working", "unknown"] as AgentStatus[]) assert.deepEqual(decideReply(P, treeOf(pane("w1:p1", "w1:t1", s)), true, NOW), { kind: "go", tab: "w1:t1", open: true }, s);
});

test("decideReply: the tab is the pane's own tab", () => {
  assert.deepEqual(decideReply(P, treeOf(pane("w1:p1", "w2:t7", "done")), true, NOW), { kind: "go", tab: "w2:t7", open: true });
});

test("replyTimeLeft: counts down to the expiry and never goes negative", () => {
  assert.equal(replyTimeLeft({ at: 1000 }, 1000), 20_000);
  assert.equal(replyTimeLeft({ at: 1000 }, 6000), 15_000);
  assert.equal(replyTimeLeft({ at: 1000 }, 99_000), 0);
});

// The wiring is not rendered by a unit test: pin the pieces that carry the safety (the marker leaves the hash first; one consumer, the room; expiry timer).
const shell = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
test("wiring: the Shell strips the marker BEFORE the redirect effect, decides, and expires it; the room takes the tap, the terminals page never opens a Reply box from it [lc63 T6]", () => {
  const strip = shell.indexOf("route.reply !== undefined");
  const redirect = shell.indexOf("gate.current.next(");
  assert.ok(strip > 0 && redirect > strip, "strip effect declared before the redirect effect");
  assert.match(shell, /location\.replace\(route\.reply !== undefined \? roomHref\(route\.session\) : tabHref\(route\.session, route\.tab, route\.pane\)\)/, "a push tap goes STRAIGHT to the room (replace), a plain query is dropped from the tab address [T8 P2-1]");
  assert.match(shell, /decideReply\(/);
  assert.match(shell, /replyTimeLeft\(/);
  const main = readFileSync(new URL("./MainArea.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(main, /pendingReply|replyReady|phoneTarget/, "MainArea has no consumer of the marker any more");
  const src = readFileSync(new URL("./pendingreply.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /replyReady|phoneTarget|navigated/);
});
