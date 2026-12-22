import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawerSections, DRAWER_QUEUED_MAX, overviewScrollTop, trapIndex } from "./drawer.ts";
import { personaFor } from "./personas.ts";
import { statusLabel, type Card } from "./roomview.ts";
import type { QueueAnswer, QueueWorkerView } from "../../../src/shared/queueview.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
const card = (over: Partial<Card> = {}): Card => ({ paneId: "w1:p3", session: "team", persona: personaFor("backend"), role: "backend", state: "working", cs: { variant: "working", line: "unavailable", bucket: "working" }, label: "Kit", sinceMs: NOW - 12 * MIN, ...over });
const entry = (n: number) => ({ id: n.toString(16).padStart(8, "0"), task: `t${n}`, by: "lead" as const, addedAt: NOW - MIN });
const worker = (w: string, n: number, over: Partial<QueueWorkerView> = {}): QueueWorkerView => ({ worker: w, held: false, pane: "ok", relaunched: false, queued: Array.from({ length: n }, (_, i) => entry(i + 1)), queuedCount: n, doneCount: 0, done: [], ...over });
const queue = (workers: QueueWorkerView[], state: QueueAnswer["state"] = "ok"): QueueAnswer => ({ state, holdAll: false, skipped: 0, workers });

test("identity, status line and technical details come from the card", () => {
  const v = drawerSections(card({ model: "opus-5" }), undefined, NOW);
  assert.equal(v.title, "Kit");
  assert.equal(v.role, "backend");
  assert.equal(v.statusLine, statusLabel(card({ model: "opus-5" }), NOW));
  assert.deepEqual(v.technical, { paneId: "w1:p3", model: "opus-5" });
  assert.deepEqual(drawerSections(card(), undefined, NOW).technical, { paneId: "w1:p3" });
});
test("assignment: the card's short title when working with one; else the queue task id; else exactly `No current task`", () => {
  assert.equal(drawerSections(card({ task: "t12" }), undefined, NOW).assignment, "t12");
  assert.equal(drawerSections(card(), undefined, NOW).assignment, "No current task");
  assert.deepEqual([drawerSections(card(), undefined, NOW).none, drawerSections(card({ task: "t12" }), undefined, NOW).none], [true, false]);
  const t = drawerSections(card({ task: "t12" }), undefined, NOW, { title: "Ship it", src: "Task t12 · from Milo · 12 min ago" });
  assert.deepEqual([t.assignment, t.assignmentSrc, t.none, t.hasTitle], ["Ship it", "Task t12 · from Milo · 12 min ago", false, true]);
  const q = drawerSections(card({ task: "t12" }), undefined, NOW);
  assert.deepEqual([q.assignmentSrc, q.hasTitle], [undefined, false]);
});
test("no queue data: no queued items, no waiting", () => {
  const v = drawerSections(card(), undefined, NOW);
  assert.deepEqual([v.queued, v.queuedMore, v.waiting], [[], 0, undefined]);
  assert.deepEqual(drawerSections(card(), queue([worker("backend", 3)], "none"), NOW).queued, [], "a queue that is not ok is no data");
});
test("queued: this role's open items, at most 5, the rest counted", () => {
  assert.equal(DRAWER_QUEUED_MAX, 5);
  const v = drawerSections(card(), queue([worker("tests", 4), worker("backend", 7)]), NOW);
  assert.deepEqual(v.queued, [1, 2, 3, 4, 5].map((n) => ({ task: `t${n}`, state: "Queued" })));
  assert.equal(v.queuedMore, 2);
  const few = drawerSections(card(), queue([worker("backend", 2)]), NOW);
  assert.deepEqual([few.queued.length, few.queuedMore], [2, 0]);
  assert.deepEqual(drawerSections(card(), queue([worker("tests", 4)]), NOW).queued, [], "another role's items are not shown");
  assert.equal(drawerSections(card(), queue([worker("backend", 3, { held: true })]), NOW).queued[0].state, "Held");
  const capped = drawerSections(card(), queue([worker("backend", 20, { queuedCount: 30 })]), NOW);
  assert.deepEqual([capped.queued.length, capped.queuedMore], [5, 25], "the count of the server wins over the shown list");
});
test("waiting: the persona name of a known role, the declared name otherwise, the age floors at 1 min", () => {
  const w = (on: string, since = NOW - 5 * MIN) => card({ state: "waiting", waiting: { on, text: "the order api", since } });
  assert.equal(drawerSections(w("backend"), undefined, NOW).waiting, "Waiting for Kit: the order api, declared 5 min ago");
  assert.equal(drawerSections(w("builder"), undefined, NOW).waiting, "Waiting for Kit: the order api, declared 5 min ago", "the builder alias");
  assert.equal(drawerSections(w("zed-bot"), undefined, NOW).waiting, "Waiting for zed-bot: the order api, declared 5 min ago", "an unknown role is shown as declared, never as a spare's name");
  assert.equal(drawerSections(w("backend", NOW - 10_000), undefined, NOW).waiting, "Waiting for Kit: the order api, declared 1 min ago");
});
test("hostile text stays a plain string", () => {
  const h = "<img src=x onerror=alert(1)>";
  const v = drawerSections(card({ task: h, waiting: { on: h, text: h, since: NOW - MIN }, state: "waiting" }), queue([worker("backend", 1, { queued: [{ ...entry(1), task: h }] })]), NOW);
  assert.equal(v.assignment, h);
  assert.equal(v.queued[0].task, h);
  assert.equal(v.waiting, `Waiting for ${h}: ${h}, declared 1 min ago`);
});
test("trapIndex: Tab wraps at the end, Shift+Tab at the start, focus outside goes in, an empty drawer lets the browser decide", () => {
  assert.equal(trapIndex(2, 3, false), 0);
  assert.equal(trapIndex(0, 3, true), 2);
  assert.equal(trapIndex(1, 3, false), undefined);
  assert.equal(trapIndex(1, 3, true), undefined);
  assert.equal(trapIndex(-1, 3, false), 0);
  assert.equal(trapIndex(-1, 3, true), 2);
  assert.equal(trapIndex(-1, 0, false), undefined);
  assert.equal(trapIndex(0, 1, false), 0);
});

test("Overview and Activity keep their reading position across tab switches [lc76 18.4]", () => {
  assert.equal(overviewScrollTop(240, 0, 900), 240, "back on Overview: the saved place");
  assert.equal(overviewScrollTop(240, 1, 900), 900, "technical details: its end");
  assert.equal(overviewScrollTop(-5, 0, 900), 0, "never negative");
  const src = read("AgentDrawer.tsx");
  assert.match(src, /savePlace\(body\.current, place\)/);
  assert.match(src, /overviewScrollTop\(place\.overviewTop, details, el\.scrollHeight\)/);
  assert.match(src, /<ActivityTab position=\{place\.activity\}/);
});

test("AgentDrawer: tabs open the conversation; the task strip's collapsed state lives in the drawer, not in the strip", () => {
  const src = read("AgentDrawer.tsx");
  assert.match(src, /const \[stripCollapsed, setStripCollapsed\] = useState\(false\);/);
  assert.match(src, /\{tab !== "overview" && <TaskStrip [^\n]*collapsed=\{stripCollapsed\}[^\n]*onToggle=\{\(\) => setStripCollapsed\(!stripCollapsed\)\}[^\n]*onOpen=\{toOverview\} \/>\}/);
  assert.match(src, /<OverviewTab [^\n]*onConversation=\{\(\) => toConversation\(\)\}/);
  assert.match(src, /<ActivityTab [^\n]*onConversation=\{toConversation\}/);
});

// ---- source tests (house style: no render library) ----
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
test("source: AgentDrawer is a modal dialog with its test ids, text nodes only, no style attribute", () => {
  const src = read("AgentDrawer.tsx") + read("DrawerHeader.tsx") + read("DrawerFoot.tsx") + read("OverviewTab.tsx");
  assert.match(src, /role="dialog"/);
  assert.match(src, /aria-modal="true"/);
  assert.match(src, /aria-labelledby="r-drawer-title"/);
  assert.match(src, /id="r-drawer-title"/);
  for (const id of ["room-drawer", "room-drawer-close", "room-drawer-terminal"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML|\sstyle=/);
  assert.match(src, /<details/);
  assert.match(src, /tabHref\(/);
  assert.match(src, /holdLastMessage\(/);
  assert.match(src, /lastMessageOf\(useSignal\(lastMessages\)/);
  assert.match(src, /trapIndex\(/);
  assert.match(src, /"Escape"/);
  assert.doesNotMatch(src, /<textarea|<input|ReplyDialog/, "no second composer");
});
test("source: the room page opens one drawer by pane id and closes it when the pane vanishes", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /const \[drawer, setDrawer\] = useState</);
  assert.match(page, /const open = drawer\?\.pane;/);
  assert.match(page, /const openCard = useCallback\(\(c: Card, tab\?: DrawerTab, latest\?: boolean\) => setOpen\(c\.paneId, false, undefined, tab, latest\), \[\]\)/);
  assert.match(page, /onOpen=\{openCard\}/);
  assert.match(page, /openId=\{open\}/);
  assert.equal(page.match(/<AgentDrawer/g)?.length, 1, "rendered once");
  assert.doesNotMatch(read("Roster.tsx"), /AgentDrawer/);
});
test("source: the room keys the drawer by the pane, so a new request moves its tab itself (drawerrequest.test.ts)", () => {
  assert.match(read("RoomPage.tsx"), /<AgentDrawer key=\{drawerCard\.paneId\}/);
});
test("source: the drawer CSS block is there and keeps the room's naming", () => {
  const css = (read("room.css") + read("room-drawer.css")).replace(/\/\*[\s\S]*?\*\//g, "");
  for (const sel of [".r-scrim", ".r-drawer", ".r-dh", ".r-body", ".r-dfoot", ".r-dx"]) assert.ok(css.includes(`${sel} {`) || css.includes(`${sel},`), sel);
  assert.match(css, /\.r-drawer\s*{[^}]*position:\s*fixed/);
  assert.match(css, /\.r-drawer\s*{[^}]*width:\s*min\(540px,\s*100vw\)/);
});
