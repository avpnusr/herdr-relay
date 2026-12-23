// lc85 D4: the global Conversations page. The pure list (new on this device, needs attention, search, previews, day labels) and the markup by its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { FeedState } from "../feedstore.ts";
import type { MsgRow } from "./messagesview.ts";
import { agentEntries, convRows, dayLabel, filterRows, isNewRow, previewLine, type ConvRow } from "./convlist.ts";
import { formOf } from "./reporteddone.ts";
import { roomCssSource } from "../csssource.ts";

const msg = (id: string, at: number, head: string, text: string): MsgRow => ({ id, at, time: `t${at}`, head, text, truncated: false });
const feed = { status: "ok", entries: [
  { id: "1", at: 10, from: "milo", fromPane: "m", toPane: "a", text: "x", state: "confirmed" },
  { id: "2", at: 20, from: "ada", fromPane: "a", toPane: "m", text: "x", state: "confirmed" },
  { id: "3", at: 30, from: "milo", fromPane: "v", text: "x", state: "unconfirmed" },
] } as unknown as FeedState;
const rows = convRows([msg("1", 10, "Milo → Ada", "Run the **verification**."), msg("2", 20, "Ada → Milo", "`Done`, all green"), msg("3", 30, "milo", "trust me")], feed);
const none = (): number | undefined => undefined;
const ids = (r: ConvRow[]): string[] => r.map((x) => x.id);

test("convRows: the parties are the confirmed panes; an unconfirmed claim has none, even with a pane in the entry", () => {
  assert.deepEqual(rows.map((r) => r.panes), [["m", "a"], ["a", "m"], []]);
});

test("an unconfirmed message belongs to the agent it was DELIVERED to, never to the claimed sender; its preview says so", () => {
  const f = { status: "ok", entries: [{ id: "9", at: 40, from: "milo", fromPane: "m", toPane: "a", text: "x", state: "unconfirmed" }] } as unknown as FeedState;
  const r = convRows([{ ...msg("9", 40, "milo → Ada", "trust me"), tag: "unconfirmed" }], f);
  assert.deepEqual(r.map((x) => x.panes), [["a"]]);
  const list = agentEntries([{ pane: "m", name: "Milo" }, { pane: "a", name: "Ada" }], r, { seen: none, attention: new Set(), query: "" });
  assert.deepEqual(list.map((e) => [e.pane, e.preview, e.isNew]), [["m", "", false], ["a", "unconfirmed · milo → Ada: trust me", true]]);
});

test("page: an active search is said in the thread, can be cleared there, and marks nothing as seen", () => {
  const mv = readFileSync(new URL("./MessagesView.tsx", import.meta.url), "utf8");
  assert.match(mv, /Only messages matching “/);
  assert.match(mv, /data-testid="msg-search-clear" onClick=\{\(\) => setQuery\(""\)\}/);
  assert.match(mv, /const searching = query\.trim\(\) !== "";/);
  assert.match(mv, /if \(!searching && [^\n]*markSeen\(/);
  assert.match(mv, /p === shown && !searching \? Infinity/);
});

test("new on this device: newer than the last open of every agent in it; a row without an agent is never new", () => {
  assert.deepEqual(rows.map((r) => isNewRow(r, none)), [true, true, false]);
  const seen = (p: string): number | undefined => (p === "a" ? 10 : undefined);
  assert.deepEqual(rows.map((r) => isNewRow(r, seen)), [false, true, false]);
});

test("filterRows: everything, one agent, new, needs attention, and the search over sender, recipient and text", () => {
  const o = { seen: (p: string) => (p === "m" ? 10 : undefined), attention: new Set(["a"]), query: "" };
  assert.deepEqual(ids(filterRows(rows, "all", o)), ["1", "2", "3"]);
  assert.deepEqual(ids(filterRows(rows, "a", o)), ["1", "2"]);
  assert.deepEqual(ids(filterRows(rows, "new", o)), ["2"]);
  assert.deepEqual(ids(filterRows(rows, "attention", o)), ["1", "2"]);
  assert.deepEqual(ids(filterRows(rows, "all", { ...o, query: " VERIF " })), ["1"]);
  assert.deepEqual(ids(filterRows(rows, "all", { ...o, query: "ada →" })), ["2"]);
  assert.deepEqual(ids(filterRows(rows, "m", { ...o, query: "nothing" })), []);
});

test("agentEntries: the newest message is the preview, markers from the same rules; a search drops agents without a match", () => {
  const chips = [{ pane: "m", name: "Milo" }, { pane: "a", name: "Ada" }, { pane: "z", name: "Kit" }];
  const o = { seen: (p: string) => (p === "a" ? 20 : undefined), attention: new Set(["m"]), query: "" };
  const list = agentEntries(chips, rows, o);
  assert.deepEqual(list.map((e) => [e.pane, e.preview, e.time, e.isNew, e.attention]), [
    ["m", "Ada → Milo: Done, all green", "t20", false, true],
    ["a", "Ada → Milo: Done, all green", "t20", false, false],
    ["z", "", "", false, false],
  ]);
  assert.equal(agentEntries(chips, rows, { ...o, seen: none })[0]!.isNew, true);
  assert.deepEqual(agentEntries(chips, rows, { ...o, query: "verification" }).map((e) => [e.pane, e.preview]), [["m", "Milo → Ada: Run the verification."], ["a", "Milo → Ada: Run the verification."]]);
});

test("previewLine: one line without the loudest markdown marks, bounded", () => {
  assert.equal(previewLine("# Title\n\n- **bold** and `code`"), "Title - bold and code");
  assert.equal(previewLine("a_b stays"), "a_b stays");
  assert.equal(previewLine("x".repeat(500)).length, 120);
});

test("dayLabel: today, yesterday, then the date", () => {
  const now = new Date(2026, 4, 10, 12, 0).getTime();
  assert.equal(dayLabel(new Date(2026, 4, 10, 0, 1).getTime(), now), "Today");
  assert.equal(dayLabel(new Date(2026, 4, 9, 23, 59).getTime(), now), "Yesterday");
  assert.match(dayLabel(new Date(2026, 4, 1, 8, 0).getTime(), now), /1/);
  assert.notEqual(dayLabel(new Date(2026, 4, 1, 8, 0).getTime(), now), "Yesterday");
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("page: search, the three views, day separators, the scope, no composer, a button that opens the drawer; text nodes only", () => {
  const mv = read("MessagesView.tsx");
  for (const id of ["msg-search", "msg-filter-new", "msg-filter-attention", "msg-scope", "msg-back", "msg-open-drawer", "msg-nomatch"]) assert.ok(mv.includes(id), id);
  assert.match(mv, /new on this device/i);
  assert.match(mv, /last 24 hours/);
  assert.match(mv, /role="separator"/);
  assert.doesNotMatch(mv, /<textarea|innerHTML|\sstyle=|usePromptSend/);
  const page = read("RoomPage.tsx");
  assert.match(page, /\(view === undefined \|\| view === "messages" \|\| view === "decisions"\) && state === "ready" && !dialogOpen/);
  assert.match(page, /"msg-open-drawer"/);
  const css = roomCssSource();
  assert.match(css, /\.r-cv\s*\{[^}]*grid-template-columns/);
  assert.match(css, /\.r-cv-agent\s*\{[^}]*min-height:\s*(?:44|48|56)px/);
});

test("[lc89] formOf: DONE <task> to the lead is a result, BRIEF <task>: from the lead an assignment; confirmed only, read strictly", () => {
  const e = (over: Record<string, unknown>) => ({ id: "1", at: 1, from: "x", fromPane: "a", toPane: "lead", text: "DONE lc89-w2 | not committed", state: "confirmed", ...over }) as never;
  const brief = { fromPane: "lead", toPane: "a", text: "BRIEF lc89-w2: missing items" };
  assert.equal(formOf(e({}), "lead"), "result");
  assert.equal(formOf(e(brief), "lead"), "assignment");
  for (const no of [{ state: "unconfirmed" }, { state: "sent" }, { toPane: "b" }, { text: "Done lc89-w2" }, { text: "I am DONE lc89-w2" }, { text: "DONE" }, { text: "DONE ../x" }, { ...brief, fromPane: "a" }, { ...brief, text: "BRIEF lc89-w2 missing" }, { ...brief, text: "BRIEF : x" }])
    assert.equal(formOf(e(no), "lead"), undefined, JSON.stringify(no));
  assert.equal(formOf(e({}), undefined), undefined);
});

test("[lc89] the Results and Assignments filters", () => {
  const f = { status: "ok", leadPane: "m", entries: [
    { id: "1", at: 10, from: "Ada", fromPane: "a", toPane: "m", text: "DONE t1", state: "confirmed" },
    { id: "2", at: 20, from: "Milo", fromPane: "m", toPane: "a", text: "BRIEF t2: go", state: "confirmed" },
    { id: "3", at: 30, from: "Ada", toPane: "m", text: "DONE t3", state: "unconfirmed" },
  ] } as unknown as FeedState;
  const r = convRows([msg("1", 10, "Ada → Milo", "DONE t1"), msg("2", 20, "Milo → Ada", "BRIEF t2: go"), msg("3", 30, "Ada → Milo", "DONE t3")], f);
  const o = { seen: none, attention: new Set<string>(), query: "" };
  assert.deepEqual(ids(filterRows(r, "results", o)), ["1"]);
  assert.deepEqual(ids(filterRows(r, "assignments", o)), ["2"]);
  const view = readFileSync(new URL("./MessagesView.tsx", import.meta.url), "utf8");
  for (const id of ["msg-filter-results", "msg-filter-assignments"]) assert.ok(view.includes(id), id);
});
