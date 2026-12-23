// [lc74 T3] OverviewTab and ActivityTab, rendered as vnode trees: the .tsx files are compiled here by rolldown (vite's own compiler), so no render library is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { Card } from "./roomview.ts";

registerHooks({
  resolve(spec, context, next) { // ActivityTab keeps the reader's place with hooks: inert here (readingkeep.test.ts runs them)
    if (spec === "preact/hooks" && context.parentURL?.endsWith("/Ago.tsx") === true) return { url: "data:text/javascript,export const useState=(v)=>[v,()=>{}];", shortCircuit: true };
    return spec === "preact/hooks" && context.parentURL?.endsWith("/ActivityTab.tsx") === true ? { url: "data:text/javascript,export const useRef=(v)=>({current:v});export const useLayoutEffect=()=>{};", shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { OverviewTab } = await import("./OverviewTab.tsx");
const { ActivityTab } = await import("./ActivityTab.tsx");
const { TaskStrip } = await import("./TaskStrip.tsx");

interface Seen { els: { type: string; props: Record<string, unknown> }[]; text: string }
/** Every element and text of a tree; components with hooks (AssignRow) are recorded, not run. */
function render(node: unknown, out: Seen = { els: [], text: "" }): Seen {
  if (Array.isArray(node)) for (const n of node) render(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text += `${node} `;
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: unknown; props: Record<string, unknown> };
    if (typeof type === "function" && type.name !== "AssignRow" && type.name !== "ActivityStats" && type.name !== "OwnerAvatar") render(type(props), out);
    else { out.els.push({ type: typeof type === "function" ? type.name : String(type), props }); render(props.children, out); }
  }
  return out;
}
const ids = (s: Seen): unknown[] => s.els.map((e) => e.props["data-testid"] ?? e.props.testId).filter((x) => x !== undefined);
const heads = (s: Seen): string[] => s.els.filter((e) => e.type === "h3").map((e) => render(e.props.children).text.trim());

const card: Card = { paneId: "p1", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "frontend", state: "idle", label: "Ada", cs: { variant: "idle", line: "available", bucket: "idle" } };
const props = { card, session: "s", now: 100_000, leadName: "Milo", queue: undefined, handoffs: [], cards: [card], terminalHref: "#/t" };

test("OverviewTab: a section without data renders no heading; the technical details and the terminal link are always there", () => {
  const s = render(OverviewTab(props));
  assert.deepEqual(heads(s), []);
  assert.ok(ids(s).includes("room-drawer-terminal"));
  assert.ok(!ids(s).includes("drawer-assignment"));
  assert.equal(s.els.find((e) => e.type === "details")!.props.open, false);
});

test("OverviewTab: each section with data has its heading and ids", () => {
  const assign = { task: "t0", worker: "frontend", from: "lead", by: "lead" as const, kind: "task" as const, title: "Old work", dependsOn: [], at: 10, state: "done" as const, doneAt: 40_000, doneSummary: "shipped", report: "r.md", recordedFor: false };
  const open = { ...assign, task: "t2", title: "Next step", dependsOn: ["t3"], state: "open" as const, doneAt: undefined, doneSummary: undefined, report: undefined };
  const dep = { ...open, task: "t3", worker: "backend", title: "The API", dependsOn: [] };
  const queue = { state: "ok" as const, holdAll: false, skipped: 0, assignments: [assign, open, dep], workers: [{ worker: "frontend", held: false, pane: "ok" as const, relaunched: false, queued: [{ id: "e", task: "t4", by: "lead" as const, addedAt: 1 }], queuedCount: 1, doneCount: 0, done: [] }] };
  const s = render(OverviewTab({
    ...props, queue, asks: ["Ship it?"], detailsOpen: true,
    task: { title: "Fix the drawer", src: "from Milo · 1 min" },
    msgs: { from: { label: "Latest message from Milo", line: "a", full: "a", truncated: false }, to: { label: "Last message to Milo", line: "b", full: "b", truncated: false } },
    handoffs: [{ id: "h", from: "lead", to: "frontend", subject: "Next step", state: "assigned", at: 1, ref: { t: "assign", worker: "frontend", task: "t2", review: false } }],
  }));
  assert.deepEqual(heads(s), ["Needs your answer", "Current task", "Latest messages", "Collaborating with", "Dependencies", "Queued work", "Recent accomplishments"]);
  for (const id of ["drawer-task-src", "drawer-assignment", "drawer-from-lead", "drawer-to-lead", "room-drawer-terminal"]) assert.ok(ids(s).includes(id), id);
  for (const t of ["Fix the drawer", "Ship it?", "Depends on The API", "t4", "Old work", "shipped", "Report: r.md"]) assert.ok(s.text.includes(t), t);
  assert.equal(s.els.find((e) => e.type === "details")!.props.open, true);
});

test("OverviewTab: a recorded assignment wins over the lead's message title", () => {
  const cs: Card["cs"] = { variant: "working", line: "current", bucket: "working", task: { task: "t1", title: "Recorded title", assignedBy: "lead", recordedFor: false, since: 1, kind: "task", more: 0, workerMade: false } };
  const s = render(OverviewTab({ ...props, card: { ...card, state: "working", cs }, task: { title: "From a message", src: "from Milo" } }));
  assert.ok(s.text.includes("Recorded title") && !s.text.includes("From a message"));
});

test("ActivityTab: nothing yet says so; events are numbered, tool runs expand in place, the end line is honest", () => {
  const p = { card, session: "s", cards: [card], entries: [], now: 100_000 };
  const none = render(ActivityTab(p));
  assert.ok(none.text.includes("No activity yet") && none.text.includes("Older activity is not shown"));
  const s = render(ActivityTab({ ...p, entries: [{ k: "tool", at: 5, name: "read", gist: "/a" }, { k: "you", at: 1e20, text: "go" }] }));
  assert.deepEqual(ids(s), ["activity-event-0", "activity-event-1"]);
  assert.ok(s.els.some((e) => e.type === "details"));
  assert.ok(!s.text.includes("NaN"), "a hostile time never throws or shows NaN");
});

test("source: props only (no store, timer, send or style attribute), text nodes only; the CSS adds no scroller", () => {
  for (const f of ["OverviewTab.tsx", "ActivityTab.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /useSignal|useEffect|setInterval|setTimeout|hold[A-Z]|sendQuick|innerHTML|\sstyle=/, f);
  }
  const css = readFileSync(new URL("room-drawer-info.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /overflow(-y)?:\s*(auto|scroll)|#[0-9a-fA-F]{3,8}\b|rgba?\(|font-size:\s*[\d.]+px/);
  assert.doesNotMatch(css, /%\s*complete|progress/i);
  assert.doesNotMatch(css, /\.r-dh-pop-model|\.r-dh-prov|\.r-dh-mid/, "the old model popover rules are gone [lc76 2c]");
});

test("OverviewTab: a lead self done task shows no 'Result for <lead>'; a worker's done task still does", () => {
  const leadCard: Card = { ...card, role: "lead", label: "Milo" };
  const own = { task: "lc76-lead", worker: "lead", from: "lead", by: "lead" as const, kind: "task" as const, title: "Running the team", dependsOn: [], at: 10, state: "done" as const, doneAt: 40_000, doneSummary: "Wrapped up", recordedFor: false };
  const queue = { state: "ok" as const, holdAll: false, skipped: 0, assignments: [own], workers: [] };
  const s = render(OverviewTab({ ...props, card: leadCard, cards: [leadCard, card], queue }));
  assert.ok(s.text.includes("Running the team") && s.text.includes("Wrapped up"));
  assert.equal(s.text.includes("Result for"), false);
  const workerDone = { ...own, task: "t1", worker: "frontend", title: "Worker task" };
  const w = render(OverviewTab({ ...props, cards: [leadCard, card], queue: { ...queue, assignments: [workerDone] } }));
  assert.ok(w.text.includes("Result for Milo"), "a worker's done task still names the lead as the assigner");
});

test("OverviewTab: Collaborating with has one row per peer, with the newest handoff; `more` counts peers", () => {
  const h = (id: string, from: string, at: number) => ({ id, from, to: "frontend", subject: `subject ${id}`, state: "assigned" as const, at, ref: { t: "assign" as const, worker: "frontend", task: id, review: false } });
  const who = (s: Seen) => s.els.filter((e) => e.props.class === "r-ov-who").map((e) => render(e.props.children).text);
  const one = who(render(OverviewTab({ ...props, handoffs: [h("h1", "lead", 1), h("h3", "Lead", 3), h("h2", "lead", 2)] })));
  assert.equal(one.length, 1);
  assert.ok(one[0]!.includes("subject h3"), one[0]);
  const many = render(OverviewTab({ ...props, handoffs: ["a", "b", "c", "d", "e", "f", "a"].map((from, i) => h(`m${i}`, from, i)) }));
  assert.equal(who(many).length, 5);
  assert.ok(many.text.includes("and 1 more"));
});

test("OverviewTab: Latest messages opens the conversation; a report stays text because the app has no report viewer [lc76 24]", () => {
  let opened = 0;
  const done = { task: "t0", worker: "frontend", from: "lead", by: "lead" as const, kind: "task" as const, title: "Done work", dependsOn: [], at: 10, state: "done" as const, doneAt: 40_000, doneSummary: "shipped", report: "r.md", recordedFor: false };
  const queue = { state: "ok" as const, holdAll: false, skipped: 0, assignments: [done], workers: [] };
  const msgs = { from: { label: "Latest message from Milo", line: "a", full: "a", truncated: false } };
  const s = render(OverviewTab({ ...props, queue, msgs, onConversation: () => { opened++; } }));
  const btn = s.els.find((e) => e.props["data-testid"] === "drawer-open-conversation");
  assert.ok(btn !== undefined, "the conversation link is rendered");
  assert.equal(btn.type, "button");
  assert.equal(render(btn.props.children).text.trim(), "Open conversation");
  (btn.props.onClick as () => void)();
  assert.equal(opened, 1);
  assert.equal(s.els.some((e) => e.type === "a" && render(e.props.children).text.includes("r.md")), false, "reports are not openable in the app: never a dead link");
  const none = render(OverviewTab({ ...props, queue, msgs }));
  assert.equal(none.els.some((e) => e.props["data-testid"] === "drawer-open-conversation"), false, "no link without the callback");
});

test("ActivityTab: a recorded message event links to the conversation; a tool group does not [lc76 24]", () => {
  let opened = 0;
  const entries = [{ k: "msg-in" as const, at: 5, id: "m1", from: "lead", text: "go" }, { k: "tool" as const, at: 2, name: "read" }];
  const s = render(ActivityTab({ card, session: "s", cards: [card], entries, now: 100_000, onConversation: () => { opened++; } }));
  const btn = s.els.find((e) => e.props["data-testid"] === "activity-open-conversation-0");
  assert.ok(btn !== undefined, "the message event has the link");
  assert.equal(render(ActivityTab({ card, session: "s", cards: [card], entries, now: 100_000 })).els.some((e) => e.props["data-testid"] === "activity-open-conversation-0"), false, "no link without the callback");
  (btn.props.onClick as () => void)();
  assert.equal(opened, 1);
  assert.equal(s.els.some((e) => e.props["data-testid"] === "activity-open-conversation-1"), false, "the tool event has none");
});

test("TaskStrip: collapsible for a task; a question or a blocked agent is never hidden and has no toggle [lc76 19.2, fx5]", () => {
  let toggled = 0; let opened = 0;
  const working: Card = { ...card, state: "working", cs: { variant: "working", line: "current", bucket: "working", task: { task: "t1", title: "Recorded title", assignedBy: "lead", recordedFor: false, since: 1, kind: "task", more: 0, workerMade: false } } };
  const base = { card: working, session: "s", tabId: "t1", leadName: "Milo", now: 100_000, onOpen: () => { opened++; }, onToggle: () => { toggled++; } };
  const open = render(TaskStrip(base));
  const toggle = open.els.find((e) => e.props["data-testid"] === "room-drawer-strip-toggle");
  assert.ok(toggle !== undefined);
  assert.equal(toggle.props["aria-expanded"], true);
  assert.ok(open.els.some((e) => e.props.class === "r-ds-open"));
  (toggle.props.onClick as () => void)();
  assert.equal(toggled, 1);
  assert.ok(open.text.includes("Hide task"));
  const shut = render(TaskStrip({ ...base, collapsed: true }));
  assert.equal(shut.els.find((e) => e.props["data-testid"] === "room-drawer-strip-toggle")!.props["aria-expanded"], false);
  assert.equal(shut.els.some((e) => e.props.class === "r-ds-open"), false, "the task line is gone when collapsed");
  assert.ok(shut.text.includes("Show task"));

  const askBase = { ...base, ask: "Ship it?" };
  for (const collapsed of [false, true]) {
    const s = render(TaskStrip({ ...askBase, collapsed }));
    assert.equal(s.els.some((e) => e.props["data-testid"] === "room-drawer-strip-toggle"), false, "a question has no toggle");
    assert.ok(s.els.some((e) => e.props.class === "r-ds-open"), "a later question is never hidden");
    assert.ok(s.text.includes("Ship it?"));
  }
  const blocked: Card = { ...card, state: "blocked" };
  for (const collapsed of [false, true]) {
    const s = render(TaskStrip({ card: blocked, session: "s", tabId: "t1", leadName: "Milo", now: 100_000, collapsed, onOpen: () => { opened++; }, onToggle: () => { toggled++; } }));
    assert.equal(s.els.some((e) => e.props["data-testid"] === "room-drawer-strip-toggle"), false, "blocked has no toggle");
    assert.ok(s.els.some((e) => e.props.class === "r-ds-open"), "the blocked strip is not hidden");
    assert.ok(s.els.some((e) => e.type === "a"), "Terminal stays");
  }
  const src = readFileSync(new URL("TaskStrip.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /useState|useRef/, "the state lives in the drawer, so it survives tab switches");
  assert.match(src, /const hide = collapsed && ask === undefined && !blocked;/);
  assert.match(src, /onToggle !== undefined && ask === undefined && !blocked &&/);
});
