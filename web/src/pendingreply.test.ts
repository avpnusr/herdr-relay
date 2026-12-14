import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { decideReply, phoneTarget, REPLY_EXPIRY_MS, replyReady, replyTimeLeft, type PendingReply } from "./pendingreply.ts";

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

test("replyReady: only a navigated, open, ALIVE marker of this session whose pane is live and shown", () => {
  const p: PendingReply = { session: "S", pane: "w1:p1", at: 1000, navigated: true, open: true };
  const N = 1000;
  assert.equal(replyReady(p, "S", ["w1:p1"], N), true);
  assert.equal(replyReady(undefined, "S", ["w1:p1"], N), false);
  assert.equal(replyReady({ ...p, navigated: undefined }, "S", ["w1:p1"], N), false, "not zoomed yet");
  assert.equal(replyReady({ ...p, open: false }, "S", ["w1:p1"], N), false, "blocked: zoom only");
  assert.equal(replyReady(p, "other", ["w1:p1"], N), false);
  assert.equal(replyReady(p, "S", ["w1:p2"], N), false, "not live (a placeholder): wait");
  assert.equal(replyReady(p, "S", [], N), false);
});

test("replyReady: expiry 20 000 ok, 20 001 not (a frozen tab must not open the box late)", () => {
  const p: PendingReply = { session: "S", pane: "w1:p1", at: 1000, navigated: true, open: true };
  assert.equal(replyReady(p, "S", ["w1:p1"], 1000 + 20_000), true);
  assert.equal(replyReady(p, "S", ["w1:p1"], 1000 + 20_001), false);
});

test("phoneTarget: the marker's pane when navigated, open, this session and in the tab; else nothing", () => {
  const p: PendingReply = { session: "S", pane: "w1:p1", at: 1, navigated: true, open: true };
  assert.equal(phoneTarget(p, "S", ["w1:p2", "w1:p1"]), "w1:p1");
  assert.equal(phoneTarget(undefined, "S", ["w1:p1"]), undefined);
  assert.equal(phoneTarget({ ...p, navigated: undefined }, "S", ["w1:p1"]), undefined);
  assert.equal(phoneTarget({ ...p, open: false }, "S", ["w1:p1"]), undefined, "blocked: zoom only, the user's chip choice stays");
  assert.equal(phoneTarget(p, "other", ["w1:p1"]), undefined);
  assert.equal(phoneTarget(p, "S", ["w1:p2"]), undefined, "pane in another tab");
});

test("replyTimeLeft: counts down to the expiry and never goes negative", () => {
  assert.equal(replyTimeLeft({ at: 1000 }, 1000), 20_000);
  assert.equal(replyTimeLeft({ at: 1000 }, 6000), 15_000);
  assert.equal(replyTimeLeft({ at: 1000 }, 99_000), 0);
});

// The wiring is not rendered by a unit test: pin the pieces that carry the safety (the marker leaves the hash first; one consumer; expiry timer).
const shell = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
const main = readFileSync(new URL("./MainArea.tsx", import.meta.url), "utf8");
test("wiring: the Shell strips the marker BEFORE the redirect effect, decides, and expires it; the main area opens the box once", () => {
  const strip = shell.indexOf("route.reply !== undefined");
  const redirect = shell.indexOf("gate.current.next(");
  assert.ok(strip > 0 && redirect > strip, "strip effect declared before the redirect effect");
  assert.match(shell, /location\.replace\(tabHref\(route\.session, route\.tab, route\.pane\)\)/);
  assert.match(shell, /decideReply\(/);
  assert.match(shell, /replyTimeLeft\(/);
  assert.match(main, /replyReady\(pending, session, liveShown, Date\.now\(\)\)/);
  assert.match(main, /phoneTarget\(pending/);
  assert.match(main, /setPhonePane\(target\)/);
  assert.match(main, /panelOpen\.get\(\) \|\| document\.querySelector\("\.backdrop, \.scroll-overlay"\) !== null/, "the marker waits for the same overlays the r key respects");
  assert.match(main, /useSignal\(panelOpen\)/, "re-runs when the settings panel closes");
  const eff = main.slice(main.indexOf("phoneTarget(pending"), main.indexOf("const focus = "));
  assert.ok(eff.indexOf("setPhonePane(target)") < eff.indexOf("replyReady("), "the phone pane is set before the readiness check");
  assert.ok(eff.indexOf("replyReady(") < eff.indexOf("panelOpen.get()"), "the overlay check comes after readiness and before opening");
  assert.ok(eff.indexOf("panelOpen.get()") < eff.indexOf("openComposer("));
  assert.equal((main.match(/openComposer\(/g) ?? []).length, 2, "the r key and the marker, nothing else");
});
