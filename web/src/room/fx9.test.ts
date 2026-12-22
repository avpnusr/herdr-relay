// lc67 fx9: a lead that is not working and whose last message asks something stays in the hero until it works again (no done window): ONE rule (heroItems/askingLeads), and every consumer agrees:
// the hero, the briefing, the card (state "input": chip, status line, caption), the sidebar row. Honest limit: a request WITHOUT a question mark is invisible to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import { teamRows } from "../sidebarteam.ts";
import { lastMessageKey, type LastMessage } from "../lastmessage.ts";
import { briefingOf } from "./briefing.ts";
import { cardLine } from "./cardview.ts";
import { chipText } from "./roomchip.ts";
import { cardsFor } from "./roomcards.ts";
import { askingLeads, heroItems, statusLabel } from "./roomview.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
const H = 60 * MIN;
let seq = 0;
const pane = (agentName: string | undefined, status: AgentStatus, over: Partial<PaneNode> = {}): PaneNode => ({ paneId: `w1:p${++seq}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(agentName !== undefined ? { agentName } : {}), ...over });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const msg = (p: PaneNode, text: string, over: Partial<LastMessage> = {}): [string, LastMessage] => [lastMessageKey("team", p.paneId), { key: lastMessageKey("team", p.paneId), status: "ok", text, truncated: false, at: NOW - 2 * H, ...over }];
const mapOf = (...e: Array<[string, LastMessage]>): ReadonlyMap<string, LastMessage> => new Map(e);
const ids = (t: SessionTree, last?: ReadonlyMap<string, LastMessage>): string[] => heroItems(t, NOW, undefined, last).map((i) => `${i.kind}:${i.paneId}`);
const Q = "Shall I deploy it now?";

test("a lead idle (or done) for 2 h whose last message asks is a hero item; the same without a question is not", () => {
  for (const status of ["idle", "done"] as const) {
    const l = pane("lead", status, { since: NOW - 2 * H });
    const t = tree(l, pane("backend", "idle"));
    assert.deepEqual(ids(t, mapOf(msg(l, `Done.\n\n${Q}`))), [`done:${l.paneId}`], status);
    assert.deepEqual(ids(t, mapOf(msg(l, "All finished, thanks."))), [], `${status}: no question`);
  }
});
test("no claim without the real text: no map, loading, none, empty text, another pane's message", () => {
  const l = pane("lead", "idle", { since: NOW - 2 * H });
  const t = tree(l, pane("backend", "idle"));
  assert.deepEqual(ids(t), []);
  assert.deepEqual(ids(t, mapOf(msg(l, Q, { status: "loading" }))), []);
  assert.deepEqual(ids(t, mapOf(msg(l, Q, { status: "none" }))), []);
  assert.deepEqual(ids(t, mapOf(msg(l, ""))), []);
  assert.deepEqual(ids(t, mapOf(msg(pane("lead", "idle"), Q))), []);
});
test("a working or blocked lead, a worker's question and a non-team tree are no ask", () => {
  const w = pane("lead", "working");
  const b = pane("backend", "idle", { since: NOW - 2 * H });
  assert.deepEqual(ids(tree(w, b), mapOf(msg(w, Q), msg(b, Q))), [], "a worker never; the lead works again: the old question is gone");
  const bl = pane("lead", "blocked");
  assert.deepEqual(ids(tree(bl, b), mapOf(msg(bl, Q))), [`blocked:${bl.paneId}`], "blocked is listed once, as blocked");
  const solo = pane("scribe", "idle", { since: NOW - 2 * H });
  assert.deepEqual(ids(tree(solo), mapOf(msg(solo, Q))), [], "a tree that is not a team keeps the old rule");
  assert.deepEqual([...askingLeads(tree(w, b), mapOf(msg(w, Q), msg(b, Q)))], []);
});
test("the 10 min window stays for a finish WITHOUT a question; a question has none; order: blocked, then newest first, no since last", () => {
  const fresh = pane("lead", "done", { paneId: "w1:p90", since: NOW - MIN });
  assert.deepEqual(ids(tree(fresh, pane("backend", "idle"))), [`done:w1:p90`], "recent finish, no text needed");
  const old = pane("lead", "done", { paneId: "w1:p91", since: NOW - 3 * H });
  assert.deepEqual(ids(tree(old, pane("backend", "idle")), mapOf(msg(old, "fine"))), [], "an old finish without a question is gone");
  const askOld = pane(undefined, "idle", { paneId: "w1:p92", since: NOW - 5 * H });
  const askNoSince = pane("lead", "idle", { paneId: "w1:p93" });
  const bl = pane("backend", "blocked", { paneId: "w1:p94" });
  const t = tree(askNoSince, askOld, fresh, bl);
  assert.deepEqual(ids(t, mapOf(msg(askOld, Q), msg(askNoSince, Q))), ["blocked:w1:p94", "done:w1:p90", "done:w1:p92", "done:w1:p93"]);
});
test("a hostile since (NaN, string) on an asking lead does not break the order or throw", () => {
  const a = pane("lead", "idle", { paneId: "w1:p95", since: Number.NaN });
  const b = pane(undefined, "idle", { paneId: "w1:p96", since: "x" as unknown as number });
  assert.deepEqual(ids(tree(b, a, pane("backend", "idle")), mapOf(msg(a, Q), msg(b, Q))), ["done:w1:p95", "done:w1:p96"]);
});

test("the card of an asking lead: state input (chip, status line, sidebar status and badge); never 'Available for assignments'", () => {
  const l = pane("lead", "idle", { since: NOW - 2 * H });
  const t = tree(l, pane("backend", "idle"));
  const cards = cardsFor(t, undefined, "team", NOW, { last: mapOf(msg(l, Q)) });
  const lead = cards.find((c) => c.paneId === l.paneId)!;
  assert.equal(lead.state, "input");
  assert.equal(chipText(lead), "Needs input");
  assert.equal(statusLabel(lead, NOW), "Needs input");
  const row = teamRows(cards, NOW).find((r) => r.paneId === l.paneId)!;
  assert.deepEqual([row.status, row.badge], ["Needs input", "attn"]);
  assert.equal(cards.find((c) => c.role === "backend")!.state, "idle", "the worker is untouched");
  const calm = cardsFor(t, undefined, "team", NOW, { last: mapOf(msg(l, "ok")) }).find((c) => c.paneId === l.paneId)!;
  assert.equal(calm.state, "idle");
  assert.equal(cardsFor(t, undefined, "team", NOW).find((c) => c.paneId === l.paneId)!.state, "idle", "no messages: no claim");
});
test("the card caption says 'Waiting for your answer' for an asking lead and nothing about availability", () => {
  const l = pane("lead", "idle", { since: NOW - 2 * H });
  const cards = cardsFor(tree(l, pane("backend", "idle")), undefined, "team", NOW, { last: mapOf(msg(l, Q)) });
  const lead = cards.find((c) => c.paneId === l.paneId)!;
  const v = cardLine(lead, NOW, { asks: true });
  assert.deepEqual([v.label, v.tone], ["Waiting for your answer", "attn"]);
  assert.doesNotMatch(JSON.stringify(v), /Available/);
  assert.equal(cardLine(lead, NOW, {}).label, "Available for assignments", "without the flag the idle caption is unchanged");
});

const lead = { role: "lead", label: "Milo", cs: { variant: "idle", line: "available", bucket: "idle" } as never };
test("briefing: one asking lead -> 'Milo is waiting for your answer' with the age, the question as a quoted line; never the calm text", () => {
  const b = briefingOf({ cards: [lead], heroCount: 1, assignments: [], now: NOW, leadName: "Milo", ask: { headline: Q, at: NOW - 2 * H }, quote: { text: Q, at: NOW - 2 * H } });
  assert.equal(b.title, "Milo is waiting for your answer · 2 h ago");
  assert.equal(b.titleLead, "Milo is waiting for your answer");
  assert.equal(b.titleAge, "2 h ago");
  assert.equal(b.lines[0], `“${Q}”`);
  assert.equal(b.tone, "attn");
  assert.equal(b.quote, undefined, "the question is the line: no second quote");
  assert.doesNotMatch(JSON.stringify(b), /available|Nothing is assigned/i);
});
test("briefing: without an age the title has none; several decisions keep the count; no ask keeps the old sentence", () => {
  assert.equal(briefingOf({ cards: [lead], heroCount: 1, assignments: [], now: NOW, leadName: "Milo", ask: { headline: Q } }).title, "Milo is waiting for your answer");
  assert.equal(briefingOf({ cards: [lead], heroCount: 2, assignments: [], now: NOW, leadName: "Milo", ask: { headline: Q, at: NOW - H } }).title, "2 decisions waiting for you");
  assert.equal(briefingOf({ cards: [lead], heroCount: 1, assignments: [], now: NOW, leadName: "Milo" }).title, "1 decision waiting for you");
  assert.equal(briefingOf({ cards: [lead], heroCount: 0, assignments: [], now: NOW, leadName: "Milo" }).title, "The team is available");
});
test("briefing: a long or hostile question is one clamped line of text", () => {
  const b = briefingOf({ cards: [lead], heroCount: 1, assignments: [], now: NOW, leadName: "Milo", ask: { headline: `**${"x".repeat(400)}**?`, at: NOW } });
  assert.ok(Array.from(b.lines[0]!).length <= 142, "clamped (140 + the two quotes)");
  assert.doesNotMatch(b.lines[0]!, /\*\*/);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
test("wiring: every consumer gets the same last-message map", () => {
  assert.match(read("AttentionCard.tsx"), /items: readonly HeroItem\[\]; now: number/, "the hero list is the room page's, which reads the same `last`");
  assert.match(read("RoomPage.tsx"), /heroItemsFor\(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden\)/);
  const page = read("RoomPage.tsx");
  assert.match(page, /const last = useSignal\(lastMessages\);/);
  assert.match(page, /cardsFor\(tree, qa, session, now, \{ timeline, usage: u, guard, last,/);
  assert.match(page, /heroItemsFor\(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden\)\), \[tree, now, qa, leadPane, last, hidden\]/);
  assert.match(page, /heroItemsFor\(tree, nowMs\(\), queueAnswer\.get\(\), leadPane, lastMessages\.get\(\), DONE_WINDOW_MS, hidden\)/);
  assert.match(read("../Sidebar.tsx"), /cardsFor\(p\.tree, queue, session, p\.now, \{ timeline, usage: u, guard, last \}\)/);
  assert.match(read("Briefing.tsx"), /lead\?\.state === "input"/);
  assert.match(read("Briefing.tsx"), /ask: \{ headline: questionOf\(entry\.text\)\.headline/);
  assert.match(read("RosterCard.tsx"), /asks: card\.state === "input"/);
});
test("only a message that ENDS with a question asks: an earlier question followed by a closing note does not", () => {
  const l = pane("lead", "idle", { since: NOW - 2 * H });
  const t = tree(l, pane("backend", "idle"));
  assert.deepEqual(ids(t, mapOf(msg(l, "Should I deploy?\n\nNo, I did it already. Thanks."))), []);
  assert.deepEqual(ids(t, mapOf(msg(l, "Deployed.\n\nShould I also tag it?"))), [`done:${l.paneId}`]);
  assert.deepEqual(ids(t, mapOf(msg(l, "Is **bold**?"))), [`done:${l.paneId}`], "markdown is read as text first");
});
test("an old question never outlives the lead's next run: the room drops the entry when the lead turns calm again, and asks afresh", () => {
  const hook = read("useLeadFresh.ts");
  assert.match(hook, /shouldReask\(prev\.current, status, since\.current, Date\.now\(\)\)\) \{ clearLastMessage\(session, pane\); askLastMessage\(session, pane\); \}\n    prev\.current = status;/);
  assert.match(read("Briefing.tsx"), /useLeadFresh\(session, leadPane, lead\?\.status\);[^\n]*\n  if \(cards\.length === 0\) return null;/);
  assert.doesNotMatch(hook, /setTimeout|setInterval/);
});
