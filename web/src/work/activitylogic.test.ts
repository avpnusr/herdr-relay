import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { ASK_CLOSED_TEXT } from "../../../src/shared/askanswer.ts";
import { parseWorkClientMsg, type WorkJournalEvent } from "../../../src/shared/workproto.ts";
import {
  actFilters, actQuery, briefingOf, openWork, buildEntries, eventText, freeze, idleEntries, journalAsk, mergeEvents, outstanding, pagedAsks, rangeOf, reworkRoots, thenText,
  type EntryCtx,
} from "./activitylogic.ts";

const NOW = new Date(2026, 11, 24, 15, 0).getTime();
const at = (d: number, h: number, m = 0): number => new Date(2026, 11, d, h, m).getTime();
const ev = (ts: number, kind: WorkJournalEvent["kind"], actor: string, more: Partial<WorkJournalEvent> = {}): WorkJournalEvent => ({ ts, kind, actor, ...more });
const ctx: EntryCtx = { session: "shop", lead: "Milo", members: new Set(["Ada", "Kit", "Pip", "Remy"]), rootOf: (id) => (id === "cccccccc" ? "aaaaaaaa" : id) };
const A = { assignment: "aaaaaaaa", title: "Checkout form" };

test("activity filters: the address carries them, junk is dropped, nothing set writes nothing", () => {
  assert.deepEqual(actFilters(undefined, "highlights"), { view: "highlights", cat: "all", q: "" });
  assert.deepEqual(actFilters("view=nope&cat=x&range=1y&kind=y&mission=1&agent=A%20B&session=../x&from=1", "timeline"), { view: "timeline", cat: "all", q: "" });
  const q = "view=mission&session=shop&agent=kit&cat=results&mission=m-00000001&kind=asked&q=pay+now&range=custom&from=2026-12-01&to=2026-12-03";
  assert.equal(actQuery(actFilters(q, "highlights"), "highlights"), q);
  assert.equal(actQuery({ view: "highlights", cat: "all", q: "" }, "highlights"), "");
  assert.equal(actFilters("session=all", "highlights").session, "all");
});

test("the Timeline view's own choices are in the address too [lc98-f8 R210]", () => {
  const q = "view=timeline&ev=handoff&tm=list&grp=p%3Atools";
  const f = actFilters(q, "highlights");
  assert.deepEqual([f.events, f.list, f.group], ["handoff", true, "p:tools"]);
  assert.equal(actQuery(f, "highlights"), q);
  assert.equal(actFilters("grp=all", "highlights").group, "all");
  assert.deepEqual(actFilters("ev=all&tm=timeline&grp=2", "highlights"), { view: "highlights", cat: "all", q: "" });
});

test("activity range: whole local days; Highlights defaults to 7 days, the Timeline to today", () => {
  assert.deepEqual(rangeOf(actFilters("", "highlights"), NOW), { from: at(18, 0), to: at(25, 0) - 1 });
  assert.deepEqual(rangeOf(actFilters("view=timeline", "highlights"), NOW), { from: at(24, 0), to: at(25, 0) - 1 });
  assert.deepEqual(rangeOf(actFilters("range=custom&from=2026-12-20&to=2026-12-21", "highlights"), NOW), { from: at(20, 0), to: at(22, 0) - 1 });
  assert.deepEqual(rangeOf(actFilters("range=custom&from=2026-12-22&to=2026-12-20", "highlights"), NOW), { from: at(20, 0), to: at(21, 0) - 1 }, "an inverted range is its end day");
});

test("activity journal ask: what the server filters, and it passes the strict parser", () => {
  const ask = journalAsk("shop", actFilters("agent=kit&cat=handoffs&mission=m-00000001&kind=assigned&q=api", "highlights"), NOW, at(20, 3));
  assert.deepEqual(ask, { t: "work.journal", session: "shop", from: at(18, 0), to: at(25, 0) - 1, before: at(20, 3), mission: "m-00000001", member: "kit", kind: "assigned", category: "handoffs", q: "api" });
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(ask)), ask);
});

test("activity entries: one chain and one day, newest first, events oldest first", () => {
  const list = buildEntries([
    ev(at(24, 11), "completed", "Pip", { assignment: "bbbbbbbb", title: "Tests" }),
    ev(at(24, 10), "completed", "Ada", { ...A, text: "All three fields validate." }),
    ev(at(24, 9), "assigned", "Milo", { ...A, assignment: "cccccccc", to: "Ada" }),
    ev(at(23, 9), "assigned", "Milo", { ...A, to: "Ada" }),
  ], ctx);
  assert.deepEqual(list.map((e) => e.id), ["shop|bbbbbbbb|2026-12-24", "shop|aaaaaaaa|2026-12-24", "shop|aaaaaaaa|2026-12-23"]);
  assert.deepEqual(list[1]!.events.map((e) => e.kind), ["assigned", "completed"]);
  assert.equal(list[1]!.head, "Ada completed Checkout form");
  assert.equal(list[1]!.second, "All three fields validate.");
  assert.equal(list[1]!.label, "results");
  assert.equal(list[2]!.head, "Milo gave Checkout form to Ada");
});

test("activity headlines: first match of the day (design 5.2), and a handoff only with proof", () => {
  const head = (...e: WorkJournalEvent[]): string => buildEntries(e, ctx)[0]!.head;
  const t = at(24, 9);
  assert.equal(head(ev(t, "completed", "Ada", A), ev(t - 1, "verdict", "Remy", { ...A, text: "Changes requested: fix focus" })), "Remy requested changes to Checkout form");
  assert.equal(head(ev(t, "verdict", "Remy", { ...A, text: "Approved" })), "Remy approved Checkout form");
  assert.equal(head(ev(t, "owner_review", "You", { ...A, to: "Ada", text: "Approved" })), "You approved Checkout form");
  assert.equal(head(ev(t, "owner_review", "owner", { ...A, to: "Ada", text: "Changes requested: x" })), "You asked Ada for changes to Checkout form");
  assert.equal(head(ev(t, "cancelled", "Ada", A)), "Checkout form was cancelled");
  assert.equal(head(ev(t, "assigned", "Kit", { ...A, to: "Ada" })), "Kit handed Checkout form to Ada");
  assert.equal(head(ev(t, "assigned", "Zed", { ...A, to: "Ada" })), "Zed gave Checkout form to Ada", "an unknown sender is no proof");
  assert.equal(head(ev(t, "assigned", "You", { ...A, to: "Ada" })), "You gave Checkout form to Ada");
  assert.equal(head(ev(t, "started", "Ada", A), ev(t - 1, "assigned", "Milo", { ...A, to: "Ada" })), "Ada started Checkout form", "a past event, not a claim about now [lc98-f7]");
  assert.equal(head(ev(t, "asked", "Milo", { to: "You", text: "Which colour?" })), "Milo asked you a question");
  assert.equal(head(ev(t, "decided", "You", { to: "Milo", title: "Checkout", text: "Green" })), "You answered Milo about Checkout");
  assert.equal(head(ev(t, "completed", "Ada", { assignment: "aaaaaaaa" })), "Ada completed an assignment", "no title, nothing made up");
  assert.doesNotMatch(head(ev(t, "completed", "Ada", A)), /^Finished|Activity for/);
});

test("activity event lines say what was recorded", () => {
  assert.equal(eventText(ev(1, "completed", "Pip", { ...A, text: "One receipt per order." }), ctx), "Pip completed Checkout form: One receipt per order.");
  assert.equal(eventText(ev(1, "handed_in", "Pip", { ...A, text: "report.md" }), ctx), "Pip handed in files for Checkout form: report.md");
  assert.equal(eventText(ev(1, "assigned", "Milo", { ...A, to: "Ada", text: "Checkout form" }), ctx), "Milo gave Checkout form to Ada");
  assert.equal(eventText(ev(1, "asked", "Milo", { text: "Which colour?" }), ctx), "Milo asked you: Which colour?");
});

test("activity: the order stays while an entry is open; new ones wait", () => {
  const e = (id: string, head = id) => ({ id, head, ts: 1 });
  assert.deepEqual(freeze(undefined, [e("a"), e("b")]), { list: [e("a"), e("b")], held: 0 });
  assert.deepEqual(freeze(["b", "a", "gone"], [e("c"), e("a", "A"), e("b")]), { list: [e("b"), e("a", "A")], held: 1 });
});

test("activity: unassigned work is merged per agent and day (G21)", () => {
  const lanes = [
    { group: "shop", role: "frontend", bars: [{ s: at(24, 9), e: at(24, 9, 30), n: 1, usd: 0 }, { s: at(24, 10), e: at(24, 10, 12), n: 1, usd: 0 }, { s: at(24, 11), e: at(24, 11, 5), n: 1, usd: 0 }], marks: [] },
    { group: "docs", role: "frontend", bars: [{ s: at(24, 9), e: at(24, 10), n: 1, usd: 0 }], marks: [] },
  ];
  const spans = [{ id: "a", worker: "Ada", from: at(24, 11), to: at(24, 12) }];
  const out = idleEntries(lanes, { session: "shop", nameOf: (k) => (k === "frontend" ? "Ada" : undefined), spans, from: at(24, 0), to: at(25, 0), now: NOW });
  assert.deepEqual(out.map((e) => [e.head, e.ts, e.label]), [["Ada worked 42m without a recorded assignment", at(24, 10, 12), "work"]]);
});

test("activity briefing: the newest result since the mark is the headline; nothing recorded says so", () => {
  const b = briefingOf({ events: [ev(20, "completed", "Pip", { title: "Desktop checkout", text: "Retries keep the cart." }), ev(10, "completed", "Ada", { title: "Form" }), ev(5, "completed", "Kit", { title: "old" })], since: 8, ready: 1, questions: 2, blockers: 0, running: 1, missionsDone: [] });
  assert.equal(b.head, "Pip completed Desktop checkout");
  assert.equal(b.body, "Retries keep the cart. 1 result is ready for your review and 2 questions wait for your answer. 1 assignment is in progress.");
  const none = briefingOf({ events: [], since: 0, ready: 0, questions: 0, blockers: 0, running: 0, missionsDone: [] });
  assert.equal(none.head, "Nothing has been recorded yet");
  assert.equal(none.body, undefined);
});

test("activity: your own review is a decision and wears the lead's face (04)", () => {
  const e = buildEntries([ev(at(24, 9), "owner_review", "You", { ...A, to: "Ada", text: "Approved" })], ctx)[0]!;
  assert.deepEqual([e.label, e.who], ["decisions", "Milo"]);
});

test("activity: an open entry freezes what is there; older entries loaded later follow, only newer ones are held (G22)", () => {
  const at = (id: string, ts: number) => ({ id, ts });
  const r = freeze(["b", "a"], [at("n", 40), at("a", 30), at("b", 20), at("o", 10)]);
  assert.deepEqual([r.list.map((e) => e.id), r.held], [["b", "a", "o"], 1]);
});

test("activity: older pages hang on the end of the page before them, so new events leave no hole [lc98-f7]", () => {
  const first = journalAsk("shop", actFilters("", "highlights"), NOW);
  const pages = new Map<string, { events: WorkJournalEvent[]; more?: true }>();
  const key = (a: { before?: number }): string => String(a.before ?? "");
  pages.set("", { events: [ev(90, "completed", "Ada"), ev(80, "completed", "Ada")], more: true });
  pages.set("80", { events: [ev(70, "completed", "Ada")], more: true });
  const asked = (n: number) => pagedAsks(first, n, (a) => pages.get(key(a))).map((a) => a.before);
  assert.deepEqual(asked(0), [undefined]);
  assert.deepEqual(asked(2), [undefined, 80, 70]);
  pages.set("", { events: [ev(100, "completed", "Kit"), ev(90, "completed", "Ada")], more: true }); // a new event arrived
  assert.deepEqual(asked(2), [undefined, 90], "page 2 now starts where page 1 ends");
  pages.set("", { events: [ev(100, "completed", "Kit")] });
  assert.deepEqual(asked(2), [undefined], "nothing older to ask for");
  const a = ev(80, "completed", "Ada", A), b = ev(70, "completed", "Kit");
  assert.deepEqual(mergeEvents([[ev(90, "completed", "Ada"), a], [a, b]]), [ev(90, "completed", "Ada"), a, b], "an event on two pages is shown once");
});

test("activity: every owner rework joins its assignment's chain, not only the newest [lc98-f7]", () => {
  const roots = reworkRoots([
    ev(20, "owner_review", "You", { assignment: "aaaaaaaa", to: "Kit", text: "Changes requested: one" }),
    ev(20, "assigned", "You", { assignment: "bbbbbbbb", to: "Kit" }),
    ev(40, "owner_review", "You", { assignment: "aaaaaaaa", to: "Kit", text: "Changes requested: two" }),
    ev(40, "assigned", "You", { assignment: "cccccccc", to: "Ada" }),
    ev(50, "owner_review", "You", { assignment: "aaaaaaaa", text: "Approved" }),
    ev(50, "assigned", "You", { assignment: "dddddddd", to: "Kit" }),
  ]);
  assert.deepEqual([...roots], [["bbbbbbbb", "aaaaaaaa"], ["cccccccc", "aaaaaaaa"]]);
});

test("activity event lines inside their own entry leave out the title and what the entry already shows [lc98-f7]", () => {
  const short = (e: WorkJournalEvent, second?: string): string => eventText(e, ctx, { second });
  assert.equal(short(ev(1, "handed_in", "Pip", { ...A, text: "report.md" })), "Pip handed in report.md");
  assert.equal(short(ev(1, "completed", "Pip", { ...A, text: "One receipt." }), "One receipt."), "Pip completed it");
  assert.equal(short(ev(1, "completed", "Pip", { ...A, text: "One receipt." })), "Pip completed it: One receipt.");
  assert.equal(short(ev(1, "assigned", "Milo", { ...A, to: "Ada" })), "Milo gave it to Ada");
  assert.equal(short(ev(1, "assigned", "Kit", { ...A, to: "Ada" })), "Kit handed it to Ada");
  assert.equal(short(ev(1, "started", "Ada", A)), "Ada started");
  assert.equal(short(ev(1, "owner_review", "You", { ...A, to: "Ada", text: "Changes requested: x" }), "x"), "You asked Ada for changes");
  assert.equal(short(ev(1, "owner_review", "You", { ...A, text: "Approved" })), "You approved");
  assert.equal(short(ev(1, "verdict", "Remy", { ...A, text: "Changes requested: focus" })), "Remy requested changes: focus");
  assert.equal(short(ev(1, "cancelled", "Ada", A)), "Cancelled");
});

test("activity: what followed is the chain's next recorded event, else the assignment that builds on it (R178) [lc98-f7]", () => {
  const done = ev(at(23, 9), "completed", "Ada", { ...A, text: "ok" });
  const review = ev(at(24, 9), "owner_review", "You", { ...A, text: "Approved" });
  const entry = buildEntries([done], ctx)[0]!;
  assert.equal(thenText(entry, [review, done], ctx, [], NOW), "Then (Today): You approved");
  assert.equal(thenText(entry, [done], ctx, [{ title: "Order API", who: "Kit" }], NOW), "Builds on this: Order API (Kit)");
  assert.equal(thenText(entry, [done], ctx, [], NOW), undefined);
  const asked = buildEntries([review, ev(at(24, 10), "assigned", "You", { ...A, to: "Ada" })], ctx)[0]!;
  assert.equal(thenText(asked, asked.events, ctx, [], NOW), "Then: You gave it to Ada");
});

test("activity briefing: questions and blockers of work outside missions count too [lc98-f7]", () => {
  const row = (id: string, more: Record<string, unknown>) => ({ id, state: "working", parts: [{}], decisions: [], ...more });
  const o = outstanding([{ blockers: [{ id: "aaaaaaaa" }] }], [
    row("aaaaaaaa", { state: "no_result", mission: "m-00000001" }),
    row("bbbbbbbb", { state: "no_result" }),
    row("cccccccc", { state: "queued", parts: [{ reason: "hold" }] }),
    row("dddddddd", { state: "queued", parts: [{ reason: "busy" }] }),
    row("eeeeeeee", { decisions: [{ id: "q1" }, { id: "q2", answered: "yes" }] }),
    row("ffffffff", { decisions: [{ id: "q1" }] }),
  ] as never);
  assert.deepEqual(o, { questions: 1, blockers: 3 });
});

test("activity: an old mission label stays with its entry [lc98-f7]", () => {
  assert.equal(buildEntries([ev(1, "completed", "Ada", { ...A, missionLabel: "Guest checkout" })], ctx)[0]!.oldMission, "Guest checkout");
});

test("shared work names every receiver, and an assignment shows the face of who got it [lc98-f11 r14-2]", () => {
  const given = [
    ev(at(24, 10), "assigned", "You", { assignment: "aaaaaaaa", title: "Mobile checkout", to: "Pip" }),
    ev(at(24, 10) + 5, "assigned", "You", { assignment: "cccccccc", title: "Mobile checkout", to: "Ada" }),
  ];
  const e = buildEntries(given, ctx)[0]!;
  assert.equal(e.head, "You gave Mobile checkout to Pip and Ada");
  assert.equal(e.who, "Pip");
  assert.equal(buildEntries([ev(at(24, 10), "assigned", "Milo", { ...A, to: "Kit" })], ctx)[0]!.who, "Kit");
  assert.equal(buildEntries([ev(at(24, 10), "assigned", "Kit", { ...A, to: "Ada" })], ctx)[0]!.who, "Kit", "a handoff is about who handed it on");
  const again = buildEntries([...given, ev(at(24, 11), "assigned", "You", { assignment: "aaaaaaaa", title: "Mobile checkout", to: "Kit", replaces: "aaaaaaaa" })], ctx)[0]!;
  assert.equal(again.head, "You gave Mobile checkout to Kit", "a reassignment is not a second receiver");
});

test("at the same moment the files are handed in before the work is completed [lc98-f11 r14-14]", () => {
  const e = buildEntries([ev(at(24, 10), "completed", "Pip", A), ev(at(24, 10), "handed_in", "Pip", A)], ctx)[0]!;
  assert.deepEqual(e.events.map((x) => x.kind), ["handed_in", "completed"]);
});

test("the briefing does not run a summary into the next sentence [lc98-f11 r14-5]", () => {
  const b = briefingOf({ events: [ev(20, "completed", "Pip", { title: "Desktop checkout", text: "Desktop checkout tested" })], since: 8, ready: 1, questions: 0, blockers: 0, running: 0, missionsDone: [] });
  assert.match(b.body!, /^Desktop checkout tested\. 1 result/);
});

test("activity: queued and open work are said, and \"in progress\" means what it means on the mission page [lc98-f12]", () => {
  const rows = ["working", "delivered", "stopping", "in_review", "queued", "queued", "open", "ready_for_review", "done", "no_result"] as const;
  assert.deepEqual(openWork(rows.map((state) => ({ state }))), { running: 4, queued: 2, open: 1 });
  const said = (more: { running?: number; queued?: number; open?: number }) => briefingOf({ events: [ev(1, "assigned", "You", { to: "Ada" })], since: 8, ready: 0, questions: 0, blockers: 0, running: 0, queued: 0, open: 0, missionsDone: [], ...more }).body;
  assert.equal(said({ queued: 1 }), "1 assignment is queued.");
  assert.equal(said({ open: 1 }), "1 assignment is open.");
});

test("a row the owner marked as done reads as You, with the role's face, never the lead's [lc109]", () => {
  const closed = ev(at(24, 9), "closed", "You", { ...A, to: "Pip" });
  assert.equal(eventText(closed, ctx), "You marked Checkout form as done");
  const e = buildEntries([ev(at(24, 8), "started", "Pip", A), closed], ctx)[0]!;
  assert.equal(e.head, "You marked Checkout form as done");
  assert.equal(e.label, "results");
  assert.equal(e.who, "Pip");
  assert.equal(eventText(closed, ctx, {}), "You marked it as done");
  assert.equal(buildEntries([ev(at(24, 9), "closed", "You", A)], ctx)[0]!.who, undefined, "no role named: no face, not the lead's");
});

test("the event filters know the owner's close: it is a result, and has a name of its own [lc109]", () => {
  const page = readFileSync(new URL("./ActivityPage.tsx", import.meta.url), "utf8");
  assert.match(page, /closed: "Marked as done",/);
  assert.match(page, /results: \["completed", "closed",/);
});

test("a question closed with \"Already answered\" is not told as an answer, and the fixed text is left out [lc113-a3fix]", () => {
  const e = ev(at(24, 9), "decided", "You", { ...A, to: "Milo", text: ASK_CLOSED_TEXT });
  const entry = buildEntries([e], ctx)[0]!;
  assert.deepEqual([entry.head, entry.second, eventText(e, ctx), eventText(e, ctx, {})], ["You closed a question about Checkout form", undefined, "You closed a question about Checkout form", "You closed a question"]);
});

test("[lc116] the briefing's Answer and Review open the inbox for all sessions when more than one session has some; Blocked keeps the queue", async () => {
  registerHooks({ load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
  } });
  const { briefLinks } = await import("./ActivityPage.tsx");
  const w = (session: string, questions = 0, blockers = 0, ready = 0) => ({ session, questions, blockers, ready });
  const of = (l: ReturnType<typeof briefLinks>) => l.map((x) => `${x.k}|${x.text}|${x.href}`);
  assert.deepEqual(of(briefLinks([w("shop", 1, 1, 2), w("docs")], "shop")), [
    "ready|Review (2)|#/s/shop/deliverables?state=ready", "questions|Answer (1)|#/s/shop/room/decisions", "blockers|Blocked (1)|#/s/shop/room/queue",
  ], "one session has some: its own places");
  assert.deepEqual(of(briefLinks([w("shop"), w("docs", 2, 1, 1), w("web", 1, 2, 3)], "shop")), [
    "ready|Review (4)|#/s/shop/room/decisions?scope=all", "questions|Answer (3)|#/s/shop/room/decisions?scope=all", "blockers|Blocked (3)|#/s/docs/room/queue",
  ], "several: the inbox of all sessions, opened in a live one; queue blockers are not blocked agents");
  assert.deepEqual(briefLinks([w("shop")], "shop"), []);
});
