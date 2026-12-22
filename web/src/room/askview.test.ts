// lc67 p5 T5: the owner's asks as hero data (pure): asksOf / asksFor / heroItemsFor, heroItems with asks (kind "ask"), heroView and chatMode for an ask, roomTarget for an ask item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { DONE_WINDOW_MS } from "../attention.ts";
import { lastMessageKey, type LastMessage } from "../lastmessage.ts";
import { asksFor, asksOf, asksPending, heroItemsFor } from "./askview.ts";
import { chatMode, heroItems, heroView } from "./roomview.ts";
import { roomTarget, ROOM_FOCUS_EXPIRY_MS } from "./roomfocus.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
let seq = 0;
const pane = (agentName: string | undefined, status: AgentStatus, over: Partial<PaneNode> = {}): PaneNode => {
  const n = ++seq;
  return { paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(agentName !== undefined ? { agentName } : {}), ...over };
};
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const ask = (id: string, since: number, over: Partial<AskView> = {}): AskView => ({ id, text: `Question ${id}?`, since, ...over });
const answer = (asks?: AskView[], state: QueueAnswer["state"] = "ok"): { a: QueueAnswer; session: string; at: number } =>
  ({ a: { state, holdAll: false, skipped: 0, workers: [], ...(asks !== undefined ? { asks } : {}) }, session: "team", at: NOW });
const ids = (items: ReturnType<typeof heroItems>): string[] => items.map((i) => `${i.kind}:${i.paneId}`);
const lead = () => pane(undefined, "idle");

test("asksOf: only the live asks of THIS session's ok answer; another session, none, not ok, no asks -> []", () => {
  const a = [ask("aaaaaaaa", NOW - MIN)];
  assert.deepEqual(asksOf(answer(a), "team"), a);
  assert.deepEqual(asksOf(answer(a), "other"), [], "the answer of another session never shows");
  assert.deepEqual(asksOf(undefined, "team"), []);
  assert.deepEqual(asksOf(answer(a, "none"), "team"), []);
  assert.deepEqual(asksOf(answer(undefined), "team"), []);
});

test("asksFor: THE place that pairs an ask with the lead pane (feed.leadPane); no known lead pane -> no ask", () => {
  const qa = answer([ask("aaaaaaaa", 1), ask("bbbbbbbb", 2)]);
  const l = lead();
  const t = tree(l, pane("backend", "idle"));
  assert.deepEqual(asksFor(qa, "team", t, l.paneId).map((x) => [x.ask.id, x.paneId]), [["aaaaaaaa", l.paneId], ["bbbbbbbb", l.paneId]]);
  assert.deepEqual(asksFor(qa, "team", t, undefined), []);
  assert.deepEqual(asksFor(qa, "team", t, ""), []);
  assert.deepEqual(asksFor(qa, "other", t, l.paneId), []);
});

test("asksFor [fx12 N2]: the pane must also BE the lead of the current tree; a stale feed.leadPane (still an agent pane, no longer the lead) or no tree -> no ask", () => {
  const qa = answer([ask("aaaaaaaa", 1)]);
  const l = lead();
  const w = pane("backend", "idle");
  const t = tree(l, w);
  assert.equal(asksFor(qa, "team", t, l.paneId).length, 1);
  assert.deepEqual(asksFor(qa, "team", t, w.paneId), [], "a worker pane (a stale pane id after a relaunch)");
  assert.deepEqual(asksFor(qa, "team", t, "w1:p999"), [], "a pane that is gone");
  assert.deepEqual(asksFor(qa, "team", undefined, l.paneId), [], "no tree yet");
  assert.deepEqual(asksFor(qa, "team", tree(pane(undefined, "idle"), pane(undefined, "idle")), l.paneId), [], "two lead panes: ambiguous, never guessed");
  const stale = heroItemsFor(t, NOW, qa, w.paneId);
  assert.equal(stale.some((i) => i.kind === "ask"), false, "heroItemsFor drops it too");
});

test("heroItems stays backwards compatible: without asks the result is what it was (and an item has no ask field)", () => {
  const l = pane(undefined, "done", { since: NOW - MIN });
  const b = pane("backend", "blocked");
  const t = tree(l, b, pane("frontend", "idle"));
  assert.deepEqual(heroItems(t, NOW), heroItems(t, NOW, DONE_WINDOW_MS, undefined, []));
  assert.deepEqual(heroItems(t, NOW).map((i) => i.kind), ["blocked", "done"]);
  assert.equal(Object.hasOwn(heroItems(t, NOW)[0], "ask"), false);
});

test("heroItems with asks: asks first (newest first, ties by id), then blocked, then done; every ask item carries its ask", () => {
  const l = lead(); const b = pane("backend", "blocked");
  const t = tree(l, b);
  const old = ask("aaaaaaaa", NOW - 30 * MIN); const fresh = ask("cccccccc", NOW - MIN); const tie = ask("bbbbbbbb", NOW - MIN);
  const items = heroItems(t, NOW, DONE_WINDOW_MS, undefined, [old, fresh, tie].map((x) => ({ ask: x, paneId: l.paneId })));
  assert.deepEqual(ids(items), [`ask:${l.paneId}`, `ask:${l.paneId}`, `ask:${l.paneId}`, `blocked:${b.paneId}`]);
  assert.deepEqual(items.slice(0, 3).map((i) => i.ask?.id), ["bbbbbbbb", "cccccccc", "aaaaaaaa"]);
  assert.deepEqual(items[0], { session: "team", paneId: l.paneId, kind: "ask", ask: tie });
});

test("an ask on the lead drops the lead's own done item: the finish inside the window AND the fx9 question-fallback item; the ask item is the one left", () => {
  const l = pane(undefined, "done", { since: NOW - MIN });
  const t = tree(l, pane("backend", "idle"));
  const a = { ask: ask("aaaaaaaa", NOW - 30_000), paneId: l.paneId };
  assert.deepEqual(ids(heroItems(t, NOW, DONE_WINDOW_MS, undefined, [a])), [`ask:${l.paneId}`], "done within the window");
  const li = lead();
  const t2 = tree(li, pane("backend", "idle"));
  const last = new Map<string, LastMessage>([[lastMessageKey("team", li.paneId), { status: "ok", text: "Should I deploy?", at: NOW } as LastMessage]]);
  assert.deepEqual(ids(heroItems(t2, NOW, DONE_WINDOW_MS, last)), [`done:${li.paneId}`], "without the ask the fx9 rule holds the lead");
  assert.deepEqual(ids(heroItems(t2, NOW, DONE_WINDOW_MS, last, [{ ask: a.ask, paneId: li.paneId }])), [`ask:${li.paneId}`], "with the ask: one item, no duplicate");
});

test("a blocked lead keeps both its blocked item and its ask; another pane's done item is untouched", () => {
  const l = pane(undefined, "blocked");
  const t = tree(l, pane("backend", "done", { since: NOW - MIN }));
  const items = heroItems(t, NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("aaaaaaaa", NOW - MIN), paneId: l.paneId }]);
  assert.deepEqual(ids(items), [`ask:${l.paneId}`, `blocked:${l.paneId}`]);
});

test("an ask whose pane is not an agent pane of the tree is dropped here (gone, a shell, a prototype key); the rest is untouched", () => {
  const l = pane(undefined, "done", { since: NOW - MIN });
  const shell = pane(undefined, "idle", { agent: undefined, status: undefined as unknown as AgentStatus });
  const t = tree(l, shell, pane("backend", "idle"));
  const a = ask("aaaaaaaa", NOW);
  const items = heroItems(t, NOW, DONE_WINDOW_MS, undefined, [{ ask: a, paneId: "w1:gone" }, { ask: a, paneId: shell.paneId }, { ask: a, paneId: "__proto__" }, { ask: a, paneId: "constructor" }]);
  assert.deepEqual(ids(items), [`done:${l.paneId}`], "the lead's own finish still shows");
});

test("a tree that is not a team keeps the old rule and still shows the ask", () => {
  const solo = pane(undefined, "done", { since: NOW - MIN });
  const t = tree(solo);
  assert.deepEqual(ids(heroItems(t, NOW)), [`done:${solo.paneId}`]);
  assert.deepEqual(ids(heroItems(t, NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("aaaaaaaa", NOW), paneId: solo.paneId }])), [`ask:${solo.paneId}`]);
});

test("heroItemsFor: the pairing in ONE call (answer of this session + feed.leadPane); no lead pane / other session / no asks = the plain items", () => {
  const l = lead(); const b = pane("backend", "blocked");
  const t = tree(l, b);
  const qa = answer([ask("aaaaaaaa", NOW - MIN)]);
  assert.deepEqual(ids(heroItemsFor(t, NOW, qa, l.paneId)), [`ask:${l.paneId}`, `blocked:${b.paneId}`]);
  assert.deepEqual(ids(heroItemsFor(t, NOW, qa, undefined)), [`blocked:${b.paneId}`], "feed.leadPane unknown: no option buttons");
  assert.deepEqual(ids(heroItemsFor({ ...t, name: "other" }, NOW, qa, l.paneId)), [`blocked:${b.paneId}`], "the answer of another session");
  assert.deepEqual(heroItemsFor(t, NOW, undefined, l.paneId), heroItems(t, NOW));
  const last = new Map<string, LastMessage>([[lastMessageKey("team", l.paneId), { status: "ok", text: "Ship it?", at: NOW } as LastMessage]]);
  assert.deepEqual(ids(heroItemsFor(t, NOW, undefined, l.paneId, last)), [`blocked:${b.paneId}`, `done:${l.paneId}`], "last/doneWindow pass through to the fx9 rule");
  assert.deepEqual(ids(heroItemsFor(t, NOW, qa, l.paneId, last)), [`ask:${l.paneId}`, `blocked:${b.paneId}`], "the ask replaces the lead's fx9 item");
});

test("heroView for an ask: a reply view, the question text as the headline, ONLY the ask's options as quick replies (saved replies are not mixed in)", () => {
  const l = lead();
  const a = ask("aaaaaaaa", NOW, { text: "Take A or B?", options: ["Take A", "Take B"], task: "t1" });
  const [item] = heroItems(tree(l), NOW, DONE_WINDOW_MS, undefined, [{ ask: a, paneId: l.paneId }]);
  assert.deepEqual(heroView(item, new Map(), ["Saved 1", "Saved 2"], "Milo"), { kind: "reply", name: "Milo", headline: "Take A or B?", rest: "", hasQuestion: true, quick: ["Take A", "Take B"] });
  const [plain] = heroItems(tree(l), NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("bbbbbbbb", NOW), paneId: l.paneId }]);
  assert.deepEqual((heroView(plain, new Map(), ["Saved 1"], "Milo") as { quick: string[] }).quick, [], "no options: no chips");
  const long = "x".repeat(200);
  const [big] = heroItems(tree(l), NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("dddddddd", NOW, { text: long }), paneId: l.paneId }]);
  assert.equal((heroView(big, new Map(), [], "Milo") as { headline: string }).headline, long);
});

test("heroView does not alias the ask's options (a later edit of the view cannot change the data)", () => {
  const l = lead(); const a = ask("aaaaaaaa", NOW, { options: ["Yes"] });
  const [item] = heroItems(tree(l), NOW, DONE_WINDOW_MS, undefined, [{ ask: a, paneId: l.paneId }]);
  const v = heroView(item, new Map(), [], "Milo");
  if (v.kind === "reply") v.quick.push("hack");
  assert.deepEqual(a.options, ["Yes"]);
});

test("chatMode for an ask: the chat sheet on a phone, the inline composer else; never the terminal", () => {
  const l = lead();
  const [item] = heroItems(tree(l), NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("aaaaaaaa", NOW), paneId: l.paneId }]);
  assert.deepEqual([chatMode(true, item), chatMode(false, item)], ["chat", "inline"]);
});

test("roomTarget [R7]: a push tap on the lead finds its ASK item (the lead's done item was dropped); a blocked item is still only a drawer", () => {
  const l = lead(); const b = pane("backend", "blocked");
  const t = tree(l, b);
  const items = heroItems(t, NOW, DONE_WINDOW_MS, undefined, [{ ask: ask("aaaaaaaa", NOW), paneId: l.paneId }]);
  const f = (pane_: string, compose: boolean) => ({ session: "team", pane: pane_, at: NOW - 1000, compose });
  assert.deepEqual(roomTarget(f(l.paneId, true), items, t, NOW), { kind: "hero", index: 0, compose: true });
  assert.deepEqual(roomTarget(f(b.paneId, false), items, t, NOW), { kind: "drawer", paneId: b.paneId });
  assert.deepEqual(roomTarget(f(l.paneId, true), items, t, NOW + ROOM_FOCUS_EXPIRY_MS), { kind: "drop" });
});

test("sources: askview.ts is pure and small; roomfocus and AttentionCard no longer hard-code `done` for the push-tap target", () => {
  const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  const a = src("askview.ts");
  assert.ok(a.split("\n").length <= 200);
  assert.doesNotMatch(a, /preact|<[A-Za-z]+ [\w-]+=|innerHTML|\sstyle=|setTimeout|setInterval/);
  assert.doesNotMatch(src("roomfocus.ts"), /kind === "done"/);
  assert.match(src("roomfocus.ts"), /i\.kind !== "blocked"/);
  assert.doesNotMatch(src("AttentionCard.tsx"), /x\.kind === "done"/);
  assert.match(src("AttentionCard.tsx"), /x\.kind !== "blocked"/);
});

test("[lc76] a finished lead may still bring answers until the feed is here and an answer asked for after the item appeared", () => {
  const qa = (askedAt?: number, session = "team") => ({ ...answer(), session, ...(askedAt !== undefined ? { askedAt } : {}) });
  const ok = { status: "ok" as const, leadPane: "w1:p1" };
  const pend = (q: ReturnType<typeof qa> | undefined, feed: Parameters<typeof asksPending>[2] = ok) => asksPending(q, "team", feed, "w1:p1", NOW);
  assert.equal(pend(undefined), true, "no answer yet");
  assert.equal(pend(qa()), true, "an answer of unknown age");
  assert.equal(pend(qa(NOW - 1)), true, "asked before the lead finished");
  assert.equal(pend(qa(NOW, "other")), true, "another session's");
  assert.equal(pend(qa(NOW)), false);
  assert.equal(asksPending(qa(NOW), "team", undefined, "w1:p1", NOW), true, "the feed, which names the lead, is missing");
  assert.equal(pend(qa(NOW), { status: "loading" }), true);
  assert.equal(pend(undefined, { status: "ok", leadPane: "w1:p9" }), false, "another pane is the lead: no answers of its own");
  assert.equal(pend(undefined, { status: "ok" }), false, "no lead at all");
  assert.equal(pend(qa(NOW), { status: "none" }), false, "no feed to be had: the queue answer decides");
});
