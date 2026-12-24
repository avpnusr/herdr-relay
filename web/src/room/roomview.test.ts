import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCards, chatMode, heroItems, heroView, hasQuestion, questionOf, statusLabel, toastText, type Card } from "./roomview.ts";
import { WAIT_MAX_AGE_MS } from "../../../src/shared/queueview.ts";
import { attentionItems, DONE_WINDOW_MS } from "../attention.ts";
import { personaFor } from "./personas.ts";
import { lastMessageKey, type LastMessage } from "../lastmessage.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer, QueueWorkerView } from "../../../src/shared/queueview.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
let seq = 0;
const pane = (over: Partial<PaneNode> = {}): PaneNode => { const n = ++seq; return { paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", ...over }; };
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const named = (agentName: string | undefined, status?: AgentStatus, over: Partial<PaneNode> = {}) => pane({ ...(agentName !== undefined ? { agentName } : {}), ...(status !== undefined ? { status } : {}), ...over });
const worker = (w: string, over: Partial<QueueWorkerView> = {}): QueueWorkerView => ({ worker: w, held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...over });
const queue = (workers: QueueWorkerView[], state: QueueAnswer["state"] = "ok"): QueueAnswer => ({ state, holdAll: false, skipped: 0, workers });
const wait = (worker: string, over: Partial<{ on: string; text: string; since: number }> = {}) => ({ worker, on: "backend", text: "the order api", since: NOW - MIN, ...over });
const one = (p: PaneNode, extra: Partial<Parameters<typeof buildCards>[0]> = {}): Card => { const c = buildCards({ tree: tree(p), now: NOW, ...extra }); assert.equal(c.length, 1); return c[0]; };
const lane = (role: string, bars: Array<{ e: number; model?: string }>, group = "team"): TimelineAnswer["lanes"][number] => ({ group, role, bars: bars.map((b) => ({ s: b.e - 10, e: b.e, n: 1, usd: 0, ...(b.model !== undefined ? { model: b.model } : {}) })), marks: [] });
const assign = (worker: string, task: string, over: Partial<AssignmentView> = {}): AssignmentView => ({ task, worker, from: "lead", by: "lead", kind: "task", title: `Do ${task}`, dependsOn: [], at: NOW - 30 * MIN, state: "open", recordedFor: false, ...over });
const tl = (...lanes: TimelineAnswer["lanes"]): TimelineAnswer => ({ from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes, links: [] });

test("an empty tree gives no card; a shell pane (no agent) gives none", () => {
  assert.deepEqual(buildCards({ tree: tree(), now: NOW }), []);
  assert.deepEqual(buildCards({ tree: tree(pane({ agent: undefined, status: undefined })), now: NOW }), []);
  assert.equal(buildCards({ tree: tree(pane({ agent: undefined, status: undefined }), named("backend", "idle")), now: NOW }).length, 1);
});

test("identity: role from agentName (unnamed = lead), label = persona name, session = tree name", () => {
  const c = one(named("backend", "idle"));
  assert.deepEqual([c.role, c.label, c.session, c.persona.file], ["backend", "Kit", "team", "kit"]);
  const l = one(named(undefined, "idle"));
  assert.deepEqual([l.role, l.label], ["lead", "Milo"]);
  assert.equal(one(named("", "idle")).role, "lead");
  assert.equal(c.paneId.startsWith("w1:p"), true);
});

test("state from the pane status; absent or odd status is unknown", () => {
  for (const [s, want] of [["blocked", "blocked"], ["done", "done"], ["working", "working"], ["idle", "idle"], ["unknown", "unknown"]] as const) assert.equal(one(named("backend", s, { since: NOW })).state, want, s);
  assert.equal(one(named("backend", undefined, { status: undefined })).state, "unknown");
  assert.equal(one(named("backend", "weird" as AgentStatus)).state, "unknown");
});

test("provider paused (the truth table): idle and done are paused, a working pane stays working, blocked stays blocked", () => {
  const f = { facts: { pausedUntil: () => NOW + 10 * MIN } };
  for (const [st, want] of [["working", "working"], ["idle", "paused"], ["blocked", "blocked"], ["done", "paused"]] as const) assert.equal(one(named("backend", st), f).state, want, st);
  assert.equal(one(named("backend", "working"), f).cs.paused?.kind, "neutral");
  assert.equal(one(named("backend", "idle"), f).cs.paused?.kind, "waiting");
  assert.equal(one(named("backend", "idle"), { facts: { pausedUntil: () => NOW - 1 } }).state, "idle", "a pause that is over is no pause");
  assert.equal(one(named("backend", "idle")).state, "idle");
});

test("pausedUntil is asked with the card's model (from the timeline); no model = asked with undefined", () => {
  const asked: Array<string | undefined> = [];
  const f = { pausedUntil: (m: string | undefined) => { asked.push(m); return undefined; }, timeline: tl(lane("backend", [{ e: 100, model: "claude-opus-5-5" }])) };
  one(named("backend", "idle"), { facts: f });
  one(named("tests", "idle"), { facts: f });
  assert.deepEqual(asked, ["claude-opus-5-5", undefined]);
});

test("a live wait makes waiting over idle, done and unknown; the text is copied unchanged", () => {
  for (const s of ["idle", "done", "unknown"] as const) {
    const c = one(named("tests", s), { waits: [wait("tests", { text: "<b>api</b> & co" })] });
    assert.equal(c.state, "waiting", s);
    assert.deepEqual(c.waiting, { on: "backend", text: "<b>api</b> & co", since: NOW - MIN });
  }
  assert.equal(one(named("tests", undefined, { status: undefined }), { waits: [wait("tests")] }).state, "waiting");
});

test("a wait: exactly 6 h is kept, 6 h and 1 ms, 7 h, a future stamp and another role are ignored", () => {
  const w = (since: number, role = "tests") => ({ waits: [wait(role, { since })] });
  assert.equal(WAIT_MAX_AGE_MS, 6 * 60 * 60 * 1000);
  assert.equal(one(named("tests", "idle"), w(NOW - WAIT_MAX_AGE_MS)).state, "waiting");
  assert.equal(one(named("tests", "idle"), w(NOW - WAIT_MAX_AGE_MS - 1)).state, "idle");
  assert.equal(one(named("tests", "idle"), w(NOW - 7 * 60 * MIN)).state, "idle");
  assert.equal(one(named("tests", "idle"), w(NOW + 1)).state, "waiting", "[x2fix] the strip's 60 s of future slack is the cards' too");
  assert.equal(one(named("tests", "idle"), w(NOW + 61_000)).state, "idle");
  assert.equal(one(named("tests", "idle"), w(NOW)).state, "waiting");
  assert.equal(one(named("tests", "idle"), w(Number.NaN)).state, "idle");
  const idle = one(named("tests", "idle"), w(NOW - 7 * 60 * MIN)); assert.equal(idle.waiting, undefined);
  assert.equal(one(named("tests", "working"), w(NOW - MIN)).state, "waiting", "[lc67 D3b] the truth table: a live declared wait beats working (rule order of cardState)");
  assert.equal(one(named("tests", "working"), w(NOW - 7 * 60 * MIN)).state, "working", "an expired wait is nothing");
  assert.equal(one(named("tests", "idle"), w(NOW - MIN, "backend")).state, "idle");
});

test("a wait never overrides blocked; paused beats waiting; an idle role with open work is idle, never `queued`", () => {
  assert.equal(one(named("tests", "blocked"), { waits: [wait("tests")] }).state, "blocked");
  const paused = { pausedUntil: () => NOW + MIN };
  assert.equal(one(named("tests", "idle"), { waits: [wait("tests")], facts: paused }).state, "paused");
  const q = queue([worker("tests", { queuedCount: 2 })]);
  assert.equal(one(named("tests", "idle"), { queue: q, waits: [wait("tests")] }).state, "waiting");
  assert.equal(one(named("tests", "idle"), { queue: q, facts: paused }).state, "paused");
  assert.equal(one(named("tests", "idle"), { queue: q }).state, "idle", "queued is retired");
  assert.equal(one(named("tests", "idle"), { queue: q, facts: { assigns: [assign("tests", "t1", { state: "queued" })] } }).cs.line, "next");
});

test("task: the running entry of the role, only when queue.state is ok; never invented", () => {
  const run = { id: "e1", task: "t-42", by: "lead" as const, addedAt: 1, sentAt: 2 };
  const q = queue([worker("tests", { running: run })]);
  assert.equal(one(named("tests", "working"), { queue: q }).task, "t-42");
  assert.equal(one(named("backend", "working"), { queue: q }).task, undefined);
  assert.equal(one(named("tests", "working")).task, undefined);
  for (const st of ["none", "unknown", "too_large", "container"] as const) assert.equal(one(named("tests", "working"), { queue: queue([worker("tests", { running: run })], st) }).task, undefined, st);
  assert.equal(one(named("tests", "working"), { queue: queue([worker("tests")]) }).task, undefined);
  assert.equal("task" in one(named("tests", "working")), false, "no undefined key");
});

test("sinceMs: a finite since not after now", () => {
  assert.equal(one(named("tests", "working", { since: NOW - 5 * MIN })).sinceMs, NOW - 5 * MIN);
  assert.equal(one(named("tests", "working", { since: NOW })).sinceMs, NOW);
  for (const since of [NOW + 1, Number.NaN, Infinity, undefined]) assert.equal(one(named("tests", "working", { since })).sinceMs, undefined, String(since));
  assert.equal("sinceMs" in one(named("tests", "working")), false);
});

test("model: the model of the latest bar of the card's role in the lane group of the session", () => {
  const t = tl(lane("tests", [{ e: 100, model: "old" }, { e: 300, model: "new" }, { e: 200, model: "mid" }]), lane("backend", [{ e: 999, model: "other" }]), lane("tests", [{ e: 5000, model: "elsewhere" }], "other-team"));
  assert.equal(one(named("tests", "idle"), { timeline: t }).model, "new");
  assert.equal(one(named("backend", "idle"), { timeline: t }).model, "other");
  assert.equal(one(named("planner", "idle"), { timeline: t }).model, undefined);
  assert.equal(one(named("tests", "idle")).model, undefined);
  assert.equal(one(named("tests", "idle"), { timeline: tl(lane("tests", [{ e: 100, model: "m" }], "other")) }).model, undefined);
  assert.equal(one(named("tests", "idle"), { timeline: tl(lane("tests", [{ e: 100 }])) }).model, undefined);
  assert.equal(one(named("tests", "idle"), { timeline: tl(lane("tests", [])) }).model, undefined);
});

test("order: lead first (even last in the tree), then the team table, then others by pane id numeric-aware", () => {
  const ps = [named("zed", "idle", { paneId: "w1:p10" }), named("tests", "idle", { paneId: "w1:p5" }), named("frontend", "idle", { paneId: "w1:p6" }), named("amy", "idle", { paneId: "w1:p9" }), named("backend", "idle", { paneId: "w1:p7" }), named(undefined, "idle", { paneId: "w1:p8" })];
  const cards = buildCards({ tree: tree(...ps), now: NOW });
  assert.deepEqual(cards.map((c) => c.role), ["lead", "frontend", "backend", "tests", "amy", "zed"]);
  const two = buildCards({ tree: tree(named("zed", "idle", { paneId: "w1:p10" }), named("zed", "idle", { paneId: "w1:p2" })), now: NOW });
  assert.deepEqual(two.map((c) => c.paneId), ["w1:p2", "w1:p10"]);
});

test("avatars: builder and backend do not share one; two unknown names get two spares; never throws", () => {
  const cards = buildCards({ tree: tree(named("builder", "idle"), named("backend", "idle")), now: NOW });
  assert.equal(cards.length, 2);
  assert.notEqual(cards[0].persona.file, cards[1].persona.file);
  const many = buildCards({ tree: tree(...["u1", "u2", "u3", "u4", "u5", "u6"].map((n) => named(n, "idle"))), now: NOW });
  assert.equal(many.length, 6);
  assert.equal(new Set(many.slice(0, 4).map((c) => c.persona.file)).size, 4);
  const lead = buildCards({ tree: tree(named("lead", "idle"), named(undefined, "idle")), now: NOW });
  assert.notEqual(lead[0].persona.file, lead[1].persona.file);
  assert.equal(lead[0].persona.file, personaFor("lead").file, "the first lead keeps the lead's person");
});

test("hostile agentName: plain, clamped, no markup, no escape bytes; __proto__ and constructor are harmless", () => {
  for (const bad of ["<img src=x onerror=alert(1)>", "x".repeat(500), "\u001b[31mred\u001b[0m", "\u0007bell‮RTL", "__proto__", "constructor", "toString", "<>"]) {
    const [c] = buildCards({ tree: tree(named(bad, "idle")), now: NOW });
    assert.ok(c, bad);
    for (const s of [c.role, c.label]) { assert.doesNotMatch(s, /[<>\u0000-\u001f\u007f-\u009f‪-‮]/, bad); assert.ok(s.length >= 1 && s.length <= 32, `${bad} ${s.length}`); }
  }
  const [h] = buildCards({ tree: tree(named("x".repeat(500), "idle")), now: NOW });
  assert.equal(h.role.length, 32);
  assert.equal(one(named("__proto__", "idle")).role, "__proto__");
  assert.equal(Object.getPrototypeOf(one(named("constructor", "idle"))), Object.prototype);
  assert.equal(one(named("<>", "idle")).role, "agent", "a name that is only markup is not the lead");
});


test("statusLabel: every state, minutes from sinceMs, one phrase when it is under a minute", () => {
  const base = one(named("backend", "idle"));
  const c = (state: Card["state"], over: Partial<Card> = {}): Card => ({ ...base, state, ...over });
  assert.equal(statusLabel(c("working", { sinceMs: NOW - 12 * MIN }), NOW), "Working for 12 min");
  assert.equal(statusLabel(c("working", { sinceMs: NOW - 10 }), NOW), "Working for 1 min");
  assert.equal(statusLabel(c("working", { sinceMs: NOW - 125 * MIN }), NOW), "Working for 2 h 5 min");
  assert.equal(statusLabel(c("working"), NOW), "Working");
  assert.equal(statusLabel(c("done", { sinceMs: NOW - 4 * MIN }), NOW), "Finished 4 min ago");
  assert.equal(statusLabel(c("done", { sinceMs: NOW }), NOW), "Finished 1 min ago");
  assert.equal(statusLabel(c("done"), NOW), "Finished");
  assert.equal(statusLabel(c("waiting", { waiting: { on: "kit", text: "x", since: NOW } }), NOW), "Waiting for Kit");
  assert.equal(statusLabel(c("waiting"), NOW), "Waiting");
  assert.equal(statusLabel(c("blocked"), NOW), "Waiting for input");
  assert.equal(statusLabel(c("paused"), NOW), "Blocked");
    assert.equal(statusLabel(c("idle"), NOW), "Available");
  assert.equal(statusLabel(c("unknown"), NOW), "Unknown");
  assert.equal(statusLabel(c("input"), NOW), "Waiting for input");
});

test("source: pure (no JSX, signals, DOM, storage) and no error state", () => {
  const src = readFileSync(new URL("./roomview.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /document\.|window\.|localStorage|innerHTML|from "preact|\.signal|signal\(/);
  assert.doesNotMatch(src, /"error"/);
});

// ---- the hero rule [lc62 C2] ----
const ids = (items: ReturnType<typeof heroItems>): string[] => items.map((i) => `${i.kind}:${i.paneId}`);
const doneAgo = (min: number, name?: string, over: Partial<PaneNode> = {}) => named(name, "done", { since: NOW - min * MIN, ...over });
test("hero: a worker that is done is never an item; the lead that is done is", () => {
  const w = doneAgo(1, "backend");
  const l = doneAgo(2, "lead");
  const t = tree(w, l, named("frontend", "working"));
  assert.deepEqual(ids(heroItems(t, NOW)), [`done:${l.paneId}`]);
  assert.deepEqual(heroItems(t, NOW)[0], { session: "team", paneId: l.paneId, kind: "done" });
});
test("hero: an UNNAMED done agent in a team takes the hero (accepted limit: isLeadPane counts it as the lead)", () => {
  const u = doneAgo(1, undefined);
  assert.deepEqual(ids(heroItems(tree(u, named("backend", "idle")), NOW)), [`done:${u.paneId}`]);
});
test("hero: a blocked agent of ANY role is an item and sorts before done; blocked by pane id, numeric-aware", () => {
  const l = doneAgo(1, "lead", { paneId: "w1:p1" });
  const b10 = named("tests", "blocked", { paneId: "w1:p10" });
  const b2 = named("backend", "blocked", { paneId: "w1:p2" });
  assert.deepEqual(ids(heroItems(tree(l, b10, b2), NOW)), ["blocked:w1:p2", "blocked:w1:p10", "done:w1:p1"]);
});
test("hero: done window is inclusive (10 min yes, over 10 min no); newest first; ties by pane id; no since is not listed", () => {
  const a = doneAgo(10, "lead", { paneId: "w1:p1" });
  assert.deepEqual(ids(heroItems(tree(a, named("backend", "idle")), NOW)), ["done:w1:p1"]);
  const late = doneAgo(10, "lead", { since: NOW - DONE_WINDOW_MS - 1 });
  assert.deepEqual(heroItems(tree(late, named("backend", "idle")), NOW), []);
  const old = doneAgo(5, undefined, { paneId: "w1:p5" });
  const fresh = doneAgo(1, "lead", { paneId: "w1:p9" });
  const tie1 = doneAgo(1, "lead", { paneId: "w1:p3", since: NOW - MIN });
  const tie2 = doneAgo(1, undefined, { paneId: "w1:p20", since: NOW - MIN });
  assert.deepEqual(ids(heroItems(tree(old, fresh, tie2, tie1, named("backend", "idle")), NOW)), ["done:w1:p3", "done:w1:p9", "done:w1:p20", "done:w1:p5"]);
  const noSince = named("lead", "done");
  assert.deepEqual(heroItems(tree(noSince, named("backend", "idle")), NOW), []);
  assert.deepEqual(heroItems(tree(doneAgo(0, "lead"), named("backend", "idle")), NOW, 0).length, 1, "custom window");
});
test("hero: a tree that is not a team returns exactly attentionItems (kind from the status)", () => {
  const t = tree(named("scribe", "done", { since: NOW - MIN }), named("other", "blocked"), named(undefined, "done", { since: NOW - 2 * MIN }), named("worker", "working"), pane({ agent: undefined, status: undefined }));
  const want = attentionItems([t], { doneWindowMs: DONE_WINDOW_MS, now: NOW }).map((i) => ({ session: t.name, paneId: i.pane.paneId, kind: i.pane.status }));
  assert.equal(want.length, 3);
  assert.deepEqual(heroItems(t, NOW), want);
  assert.deepEqual(heroItems(t, NOW, 0), attentionItems([t], { doneWindowMs: 0, now: NOW }).map((i) => ({ session: t.name, paneId: i.pane.paneId, kind: i.pane.status })));
});
test("hero: `builder` makes a team too; a shell pane is ignored; hostile agent names are harmless; an empty tree is []", () => {
  const b = named("builder", "blocked");
  assert.deepEqual(ids(heroItems(tree(b, pane({ agent: undefined, status: undefined })), NOW)), [`blocked:${b.paneId}`]);
  const w = doneAgo(1, "builder");
  assert.deepEqual(heroItems(tree(w, named("builder", "idle")), NOW), [], "a done builder is a worker in a team");
  for (const n of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const x = doneAgo(1, n);
    assert.deepEqual(ids(heroItems(tree(x), NOW)), [`done:${x.paneId}`], `${n} is not a team: the old rule`);
    assert.deepEqual(heroItems(tree(named(n, "blocked")), NOW).length, 1);
  }
  assert.deepEqual(heroItems(tree(), NOW), []);
  assert.deepEqual(heroItems(tree(named("", "done", { since: NOW - MIN }), named("", "idle")), NOW).length, 1, "an empty name is no role: not a team, the old rule");
});

// ---- questionOf ----
test("questionOf: a question at the end is the headline, the rest is the other paragraphs", () => {
  assert.deepEqual(questionOf("I changed the api.\n\nShall I deploy it?"), { headline: "Shall I deploy it?", rest: "I changed the api." });
});
test("questionOf: the LAST question wins, even before a non-question last paragraph; two questions", () => {
  assert.deepEqual(questionOf("First?\n\nSecond?\n\nThanks."), { headline: "Second?", rest: "First?\n\nThanks." });
  assert.deepEqual(questionOf("Which one?\n\nok\n\nAnd then?"), { headline: "And then?", rest: "Which one?\n\nok" });
  assert.deepEqual(questionOf("full width？\n\nlast line"), { headline: "full width？", rest: "last line" });
});
test("questionOf: no question takes the last paragraph; internal newlines collapse in the headline", () => {
  assert.deepEqual(questionOf("one\n\ntwo\nlines"), { headline: "two lines", rest: "one" });
  assert.deepEqual(questionOf("only"), { headline: "only", rest: "" });
});
test("questionOf: \\r\\n text, whitespace-only blank lines, trimming", () => {
  assert.deepEqual(questionOf("  a  \r\n\r\n \t \r\n  b?  \r\n\r\n\r\nc"), { headline: "b?", rest: "a\n\nc" });
});
test("questionOf: empty, whitespace only, no paragraphs", () => {
  for (const t of ["", "   ", "\n\n\n", " \r\n \r\n "]) assert.deepEqual(questionOf(t), { headline: "", rest: "" }, JSON.stringify(t));
});
test("questionOf: 160 units fit exactly; a 500-char line is cut to 160 + ellipsis and rest holds the full text", () => {
  const exact = "a".repeat(159) + "?";
  assert.deepEqual(questionOf(exact), { headline: exact, rest: "" });
  const long = "b".repeat(499) + "?";
  const r = questionOf(`intro\n\n${long}`);
  assert.equal(r.headline, `${"b".repeat(160)}…`);
  assert.equal(r.rest, `${long}\n\nintro`);
});
test("questionOf: 161 units is cut (and the candidate leads the rest); the cut makes the headline 161 long, not shorter than the line", () => {
  const t = "c".repeat(160) + "?";
  assert.deepEqual(questionOf(t), { headline: `${"c".repeat(160)}…`, rest: t });
});
test("questionOf: a surrogate pair at the cut never leaves a lone high surrogate", () => {
  const t = "a".repeat(159) + "😀" + "b".repeat(50) + "?";
  const h = questionOf(t).headline;
  assert.equal(h, `${"a".repeat(159)}…`);
  assert.doesNotMatch(h, /[\ud800-\udbff](?![\udc00-\udfff])/);
  const t2 = "a".repeat(158) + "😀" + "b".repeat(50) + "?"; // the pair ends exactly at unit 160
  assert.equal(questionOf(t2).headline, `${"a".repeat(158)}😀…`);
});
test("questionOf: a lone surrogate in the input never throws and a cut never produces one", () => {
  assert.doesNotThrow(() => questionOf("x\ud800y\n\n\udc00?"));
  assert.doesNotThrow(() => questionOf("a".repeat(159) + "\ud800" + "b".repeat(300)));
  const h = questionOf("a".repeat(159) + "\ud83d" + "b".repeat(300)).headline;
  assert.doesNotMatch(h, /[\ud800-\udbff]…$/);
  assert.equal(h.endsWith("…"), true);
});
test("questionOf: markup stays literal text", () => {
  assert.deepEqual(questionOf("<script>alert(1)</script>"), { headline: "<script>alert(1)</script>", rest: "" });
  assert.equal(questionOf("<b>x</b>\n\n<i>why?</i>").rest, "<b>x</b>");
});
test("questionOf: a 5000-char rest is clamped to 4000 units with an ellipsis", () => {
  const r = questionOf(`${"r".repeat(5000)}\n\nQ?`);
  assert.equal(r.headline, "Q?");
  assert.equal(r.rest, `${"r".repeat(4000)}…`);
  const pair = questionOf(`${"r".repeat(3999)}😀tail\n\nQ?`).rest;
  assert.equal(pair, `${"r".repeat(3999)}…`, "no lone high surrogate at the cut");
});

// ---- heroView [lc62 C3a] ----
const msg = (session: string, pane: string, text: string, status: LastMessage["status"] = "ok"): [string, LastMessage] => { const key = lastMessageKey(session, pane); return [key, { key, status, text, truncated: false }]; };
const item = (kind: "blocked" | "done", paneId = "w1:p1") => ({ session: "team", paneId, kind });
const QUICK = ["Yes, go ahead", "No, stop", "Explain more"];
test("heroView: a blocked agent is the terminal case: never a reply, never quick replies, whatever message is stored", () => {
  const last = new Map([msg("team", "w1:p1", "Shall I delete it?")]);
  assert.deepEqual(heroView(item("blocked"), last, QUICK, "Kit"), { kind: "terminal", name: "Kit", headline: "Waiting for your approval in the terminal" });
});
test("heroView: done without a usable message says `Reply to <name>`", () => {
  const want = { kind: "reply", name: "Milo", headline: "Reply to Milo", rest: "", hasQuestion: false, quick: QUICK };
  assert.deepEqual(heroView(item("done"), new Map(), QUICK, "Milo"), want);
  assert.deepEqual(heroView(item("done"), new Map([msg("team", "w1:p1", "", "ok")]), QUICK, "Milo"), want, "empty text");
  for (const st of ["loading", "none"] as const) assert.deepEqual(heroView(item("done"), new Map([msg("team", "w1:p1", "hello?", st)]), QUICK, "Milo"), want, st);
});
test("heroView: done with a message: the question is the headline, the rest follows, hasQuestion says so", () => {
  const last = new Map([msg("team", "w1:p1", "I changed the api.\n\nShall I deploy it?")]);
  assert.deepEqual(heroView(item("done"), last, QUICK, "Milo"), { kind: "reply", name: "Milo", headline: "Shall I deploy it?", rest: "I changed the api.", hasQuestion: true, quick: QUICK });
  const plain = heroView(item("done"), new Map([msg("team", "w1:p1", "All done.\n\nTests pass.")]), QUICK, "Milo");
  assert.equal(plain.kind === "reply" && plain.headline, "Tests pass.");
  assert.equal(plain.kind === "reply" && plain.hasQuestion, false);
  const cut = heroView(item("done"), new Map([msg("team", "w1:p1", `${"x".repeat(300)}?`)]), QUICK, "Milo");
  assert.equal(cut.kind === "reply" && cut.hasQuestion, true, "a cut headline is still a question");
});
test("hasQuestion: the chosen paragraph ends with ? or full-width ?; nothing else", () => {
  assert.equal(hasQuestion("a\n\nb?"), true);
  assert.equal(hasQuestion("a？\n\nthanks"), true);
  assert.equal(hasQuestion("a\n\nb"), false);
  assert.equal(hasQuestion(""), false);
});
test("heroView: quick replies pass through unchanged, in order, as a copy", () => {
  const q = ["b", "a", "c", "a"];
  const v = heroView(item("done"), new Map(), q, "Milo");
  assert.ok(v.kind === "reply");
  assert.deepEqual(v.quick, ["b", "a", "c", "a"]);
  assert.notEqual(v.quick, q);
});
test("heroView: hostile text stays a string; two panes' messages do not mix", () => {
  const h = "<img src=x onerror=alert(1)>?";
  const last = new Map([msg("team", "w1:p1", h), msg("team", "w1:p2", "Other pane?"), msg("other", "w1:p1", "Other session?")]);
  const a = heroView(item("done", "w1:p1"), last, [h], "<b>Milo</b>");
  assert.ok(a.kind === "reply");
  assert.deepEqual([a.headline, a.name, a.quick], [h, "<b>Milo</b>", [h]]);
  const b = heroView(item("done", "w1:p2"), last, [], "Ada");
  assert.ok(b.kind === "reply");
  assert.equal(b.headline, "Other pane?");
});

// ---- toastText [lc62 C3b] ----
test("toastText: `Sent to <label>`, the label sanitised", () => {
  assert.equal(toastText("Milo"), "Sent to Milo");
  assert.equal(toastText("Mi\u0007lo\u202e"), "Sent to Milo");
});

test("chatMode: blocked is always the terminal; done is the chat on a phone, inline above", () => {
  assert.equal(chatMode(true, item("blocked")), "terminal");
  assert.equal(chatMode(false, item("blocked")), "terminal");
  assert.equal(chatMode(true, item("done")), "chat");
  assert.equal(chatMode(false, item("done")), "inline");
});

test("[lc84] an unknown agent whose spare is the gate's robot does not take Vera's place", () => {
  // "c" hashes to the lime spare; it comes first by pane id
  const cards = buildCards({ tree: tree(named("c"), named("gate")), now: NOW });
  assert.deepEqual(cards.map((c) => c.role), ["gate", "c"]);
  assert.equal(cards[0]!.persona.name, "Vera");
  assert.notEqual(cards[1]!.persona.file, "lime");
});

test("[lc84] an agent merely named like a fixed person takes no fixed rank and no fixed face from the gate", () => {
  const cards = buildCards({ tree: tree(named("Milo"), named("gate")), now: NOW });
  assert.deepEqual(cards.map((c) => c.role), ["gate", "Milo"]);
  assert.equal(cards[0]!.persona.name, "Vera");
});
