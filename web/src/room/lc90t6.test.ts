// [lc90 t6] One actionable message, no repeated attention signals: the banner, the team summary and the roster for 0, 1 and 3 waiting.
// Rendered as vnode trees (.tsx through rolldown, no DOM); `preact/hooks` is a tiny stateful stand-in, so a second render keeps state and refs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView } from "../../../src/shared/queueview.ts";
import { lastMessageKey, lastMessages } from "../lastmessage.ts";
import { notInBanner } from "./away.ts";
import { briefingOf } from "./briefing.ts";
import { computeLayout } from "./layoutview.ts";
import type { Card, HeroItem } from "./roomview.ts";

interface Runtime { cells: unknown[]; at: number }
const g = globalThis as unknown as { hk: Runtime };
g.hk = { cells: [], at: 0 };
const HOOKS = "data:text/javascript," + [
  "export const useState=(v)=>{const h=globalThis.hk;const i=h.at++;if(!(i in h.cells))h.cells[i]=typeof v==='function'?v():v;return [h.cells[i],(n)=>{h.cells[i]=typeof n==='function'?n(h.cells[i]):n}]};",
  "export const useRef=(v)=>{const h=globalThis.hk;const i=h.at++;return h.cells[i]??={current:v}};",
  "export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';",
].join("");
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { setDraft } = await import("../composer.ts");
const { AttentionCard } = await import("./AttentionCard.tsx");
const { Briefing } = await import("./Briefing.tsx");
const { RosterTile } = await import("./RosterTile.tsx");

type El = { name: string; props: Record<string, any>; ref?: { current: unknown } };
type View = { els: El[]; strings: string[]; text: string[] };
/** Every element; function components (Avatar, Ago, RoomComposer, ...) are recorded by name, not run. `text`: the text nodes; `strings`: those and the attribute words. */
function walk(node: unknown, out: View = { els: [], strings: [], text: [] }): View {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (typeof node === "string" || typeof node === "number") { out.strings.push(`${node}`); out.text.push(`${node}`); }
  else if (node !== null && typeof node === "object") {
    const { type, props, ref } = node as { type: any; props: Record<string, any>; ref?: { current: unknown } };
    if (type === Fragment) return walk(props.children, out);
    const name = typeof type === "function" ? type.name : String(type);
    out.els.push({ name, props, ...(ref ? { ref } : {}) });
    for (const [k, v] of Object.entries(props)) if (k !== "children" && typeof v === "string") out.strings.push(v);
    if (name === "Ago") walk(props.text, out);
    if (typeof type !== "function") walk(props.children, out);
  }
  return out;
}
const byId = (v: View, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id);
const allById = (v: View, id: string): El[] => v.els.filter((e) => e.props["data-testid"] === id);
const textOf = (e: El): string => walk(e.props.children).text.join("");
const text = (v: View): string => v.strings.join("\n");
const times = (v: View, s: string): number => text(v).split(s).length - 1;

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const QUESTION = "Which database should the release use?";
const card = (paneId: string, role: string, label: string, state: Card["state"], bucket: string, cs: object = {}): Card =>
  ({ paneId, session: "s", role, label, state, persona: { file: "ada", name: label } as Card["persona"], status: state === "input" ? "done" : state, agent: "pi", cs: { variant: bucket === "needs" ? "needs" : bucket, line: "available", bucket, ...cs } }) as unknown as Card;
const lead = card("p1", "lead", "Milo", "input", "needs", { variant: "idle" });
const blocked = card("p2", "backend", "Kit", "blocked", "needs", { line: "needs", task: { task: "t1", title: "Wire the form", since: NOW - 9 * MIN } });
const done = card("p3", "tests", "Pip", "done", "finished");
const idle = card("p3", "tests", "Pip", "idle", "idle");
const tree: SessionTree = { name: "s", instance: "i", panes: Object.fromEntries(["p1", "p2", "p3"].map((id, i) => [id, { paneId: id, tabId: `t${i}`, agent: "pi", status: id === "p2" ? "blocked" : "done", since: NOW - 5 * MIN }])) } as unknown as SessionTree;
const ask = (id: string, t: string, ago: number): AskView => ({ id, since: NOW - ago, text: t }) as AskView;
const askItem = (a: AskView): HeroItem => ({ session: "s", paneId: "p1", kind: "ask", ask: a });
const one: HeroItem[] = [askItem(ask("a1", QUESTION, 3 * MIN))];
const three: HeroItem[] = [...one, { session: "s", paneId: "p2", kind: "blocked" }, { session: "s", paneId: "p3", kind: "done" }];

const fresh = (): void => { g.hk = { cells: [], at: 0 }; };
const banner = (items: HeroItem[], cards: Card[]): View => {
  g.hk.at = 0;
  return walk(AttentionCard({ tree, cards, session: "s", items, now: NOW }));
};
const summary = (items: HeroItem[], cards: Card[], assignments: AssignmentView[] = [], child?: unknown): View => {
  fresh();
  return walk(Briefing({ session: "s", cards, leadCard: cards.find((c) => c.role === "lead"), heroCount: items.filter((i) => i.kind !== "done").length, heroPanes: new Set(items.map((i) => i.paneId)), assignments, asksKnown: true, now: NOW, narrow: false, running: true, children: child as never }));
};
const tile = (c: Card): View => walk(RosterTile({ card: c, now: NOW, running: true, showModels: false, facts: {} as never }));
const work = (state: "open" | "queued", worker: string, title: string, at: number, task = "t5"): AssignmentView => ({ task, worker, from: "lead", by: "lead", kind: "task", title, dependsOn: [], at, state, recordedFor: false });

test("0 waiting: no banner; the summary is as before, plus what is next and the counts in the eyebrow", () => {
  fresh();
  assert.equal(banner([], [idle]).els.length, 0);
  const queued = [work("queued", "tests", "Later one", NOW - MIN, "t7"), work("queued", "tests", "First one", NOW - 9 * MIN, "t6"), work("open", "backend", "Running", NOW - MIN), work("open", "lead", "Own job", NOW - MIN, "t8")];
  const v = summary([], [card("p1", "lead", "Milo", "idle", "idle"), idle], queued);
  assert.ok(textOf(v.els.find((e) => e.props.class === "r-brief-eyebrow")!) === "Team summary · 1 in progress, 2 queued", "the lead's own task is not counted");
  assert.ok(allById(v, "briefing-line").map(textOf).includes("Next for Pip: “⁨First one⁩”"), "the oldest queued one");
  assert.equal(byId(v, "room-hero-message-lead")!.props.class, "r-btn is-primary");
  assert.doesNotMatch(String(byId(v, "room-briefing")!.props.class), /is-min/);
});

test("1 waiting: the banner carries the request; the question is on the page exactly once; the summary says nothing about it", () => {
  lastMessages.set(new Map([[lastMessageKey("s", "p1"), { key: lastMessageKey("s", "p1"), status: "ok", truncated: false, text: QUESTION, at: NOW - 3 * MIN }]]));
  for (const items of [one, [{ session: "s", paneId: "p1", kind: "done" } as HeroItem]]) {
    fresh();
    const ada = card("p4", "frontend", "Ada", "working", "working");
    const cards = [lead, idle, ada];
    const hero = banner(items, cards);
    const brief = summary(items, cards);
    const views = [hero, brief, tile(lead), tile(idle)];
    const page: View = { els: views.flatMap((v) => v.els), strings: views.flatMap((v) => v.strings), text: views.flatMap((v) => v.text) };
    assert.equal(times(page, QUESTION), 1, `${items[0]!.kind}: the question is told once`);
    assert.doesNotMatch(text(brief), /decision|needs your approval|waiting for your answer/i);
    assert.equal(byId(brief, "briefing-quote"), undefined, "the lead's message is the banner's");
    assert.equal(byId(brief, "room-hero-message-lead")!.props.class, "r-btn", "Message stays, without the primary style");
    assert.equal(byId(hero, "room-hero-pager"), undefined);
    assert.equal(byId(hero, "room-hero-all"), undefined);
    assert.equal(textOf(byId(tile(lead), "tile-status")!), "Waiting for input");
  }
  lastMessages.set(new Map());
});

test("banner: time waiting and context for every kind; missing data is no text", () => {
  fresh();
  const b = banner([three[1]!], [blocked]);
  assert.match(text(b), /Waiting 5 min/);
  assert.equal(textOf(byId(b, "room-hero-task")!), "Working on: Wire the form");
  fresh();
  const bare = walk(AttentionCard({ tree: { ...tree, panes: { p2: { ...tree.panes.p2!, since: undefined } } } as unknown as SessionTree, cards: [{ ...blocked, cs: { variant: "needs", line: "needs", bucket: "needs" } } as Card], session: "s", items: [three[1]!], now: NOW }));
  assert.equal(byId(bare, "room-hero-when"), undefined);
  assert.equal(byId(bare, "room-hero-task"), undefined);
  fresh();
  assert.match(text(banner([three[2]!], [done])), /Finished 5 min ago/);
  lastMessages.set(new Map([[lastMessageKey("s", "p1"), { key: lastMessageKey("s", "p1"), status: "ok", truncated: false, text: QUESTION, at: NOW - 2 * MIN }]]));
  fresh();
  assert.match(text(banner([{ session: "s", paneId: "p1", kind: "done" }], [lead])), /Asked 2 min ago/);
  lastMessages.set(new Map());
});

test("3 waiting: the first in full, the pager, and 'Show all 3' with the OTHER items; a row makes that item the large one", () => {
  fresh();
  const cards = [lead, blocked, done];
  let v = banner(three, cards);
  assert.match(text(v), /1\n of \n3|1 of 3/);
  let all = byId(v, "room-hero-all")!;
  assert.equal(textOf(all), "Show all 3");
  assert.equal(all.props["aria-expanded"], false);
  assert.equal(allById(v, "room-hero-item").length, 0);
  all.props.onClick();
  v = banner(three, cards);
  all = byId(v, "room-hero-all")!;
  assert.equal(textOf(all), "Show less");
  assert.equal(all.props["aria-expanded"], true);
  const rows = allById(v, "room-hero-item");
  assert.equal(rows.length, 2);
  assert.match(textOf(rows[0]!), /Kit.*Needs your approval.*Waiting for your approval in the terminal.*Waiting 5 min/s);
  assert.match(textOf(rows[1]!), /Pip.*Finished.*Finished 5 min ago/s);
  assert.doesNotMatch(textOf(rows[1]!), /Reply to/, "no message loaded: no headline is made up");
  rows[0]!.props.onClick();
  v = banner(three, cards);
  assert.equal(byId(v, "room-hero")!.props["aria-label"], "Needs your approval");
  assert.equal(allById(v, "room-hero-item").length, 0, "the list closes");
});

test("a newly arrived ask does not swap the open banner item; an answered one gives way to the item in its place", () => {
  fresh();
  const cards = [lead, blocked, done];
  banner(three, cards);
  const newer = askItem(ask("a2", "Ship it today?", 0));
  let v = banner([newer, ...three], cards);
  assert.match(text(v), new RegExp(QUESTION.replace("?", "\\?")));
  assert.doesNotMatch(text(v), /Ship it today/);
  v = banner([newer, three[1]!, three[2]!], cards);
  assert.equal(byId(v, "room-hero")!.props["aria-label"], "Needs your approval", "the answered one was second: the item now second is shown");
});

test("summary with a banner and nothing else to say: one small line, no portrait, no actions, the child stays in the same place", () => {
  const child = { type: "away", props: {} };
  const v = summary([three[1]!], [card("p1", "lead", "Milo", "idle", "idle"), blocked], [], child);
  assert.match(String(byId(v, "room-briefing")!.props.class), /\bis-min\b/);
  assert.equal(textOf(byId(v, "briefing-title")!), "Nobody is working right now.");
  assert.equal(v.els.some((e) => e.props.class === "r-brief-av" || e.props.class === "r-brief-act" || e.props.class === "r-brief-eyebrow"), false);
  assert.equal(allById(v, "briefing-line").length, 0);
  assert.ok(v.els.some((e) => e.name === "away"), "AwayPanel stays mounted");
});

test("summary with a banner: no question, approval or decision count; up to three lines: progress, dependency, result, next", () => {
  const cs = (variant: string, more: object = {}) => ({ variant, line: "available", bucket: variant, ...more });
  const b = briefingOf({
    cards: [{ role: "lead", label: "Milo", cs: cs("idle") }, { role: "frontend", label: "Ada", cs: cs("working", { line: "current", task: { task: "t5", title: "X" } }) }, { role: "reviewer", label: "Remy", cs: cs("waiting", { waitingFor: { role: "frontend", since: NOW - MIN } }) }, { role: "backend", label: "Kit", cs: cs("needs") }] as never,
    heroCount: 1, banner: true, now: NOW, leadName: "Milo",
    assignments: [{ ...work("open", "frontend", "X", NOW - MIN), progress: { label: "e2e", at: NOW } }, { ...work("queued", "backend", "Y", NOW, "t9") }, { ...work("open", "tests", "Z", NOW - 9 * MIN, "t3"), state: "done", doneAt: NOW - 2 * MIN }],
  });
  assert.equal(b.title, "Ada is working on “\u2068X\u2069”");
  assert.deepEqual(b.lines, ["Ada: “⁨e2e⁩” · reported just now", "Remy is waiting for Ada", "Tester finished “⁨Z⁩” · 2 min ago"]);
  assert.doesNotMatch(JSON.stringify(b), /decision|approval/i);
});

test("Working now holds working agents only; needs and waiting are tiles; nobody working = no section; the tiles say it in one word", () => {
  const waits = card("p4", "reviewer", "Remy", "waiting", "waiting");
  const work1 = card("p5", "frontend", "Ada", "working", "working");
  assert.deepEqual(computeLayout([lead, blocked, waits, work1], "all").ids, ["n:p5", "r:p1", "r:p2", "r:p4"]);
  assert.deepEqual(computeLayout([lead, blocked, waits], "all").ids.filter((i) => i.startsWith("n:")), [], "no room-now");
  assert.match(readFileSync(new URL("Roster.tsx", import.meta.url), "utf8"), /\{working\.length > 0 && \(\s*<section class="r-now" data-testid="room-now"/);
  for (const [c, word] of [[blocked, "Waiting for input"], [waits, "Waiting"]] as const) {
    const v = tile(c);
    assert.equal(textOf(byId(v, "tile-status")!), word);
    assert.equal(byId(v, "card-task"), undefined, "no request text on a tile");
    assert.ok(byId(v, "tile-footer"), "the fixed rows are all there");
  }
});

test("'While you were away' does not repeat the banner's asks; the room passes it the others", () => {
  const a = ask("a1", "one", 0), b = ask("a2", "two", 0);
  assert.deepEqual(notInBanner([a, b], [{ ...a }]), [b]);
  const page = readFileSync(new URL("RoomPage.tsx", import.meta.url), "utf8");
  assert.match(page, /asks: notInBanner\(qa\.a\.asks \?\? \[\], asksFor\(qa, session, tree, leadPane\)\.map\(\(x\) => x\.ask\)\)/);
  assert.match(page, /heroPanes=\{heroPanes\}/);
});

test("CSS: the list rows are 44 px tap targets and the text rule never hits a layered avatar (its root is a span)", () => {
  const css = readFileSync(new URL("room.css", import.meta.url), "utf8");
  assert.match(css, /\.r-hero-all \{ min-height: 44px;/);
  assert.match(css, /\.r-hero-item \{[^}]*min-height: 44px;/);
  assert.match(css, /\.r-hero-item > span:not\(\.r-av\), \.r-hero-item > small \{/);
});

test("a finished item that asks nothing gives way to a new ask, blocked agent or question; the owner's own pick, focus or a draft holds it", () => {
  const finished = three[2]!; // p3, kind done, its card asks nothing
  const cards = [lead, blocked, done];
  const asking: HeroItem = { session: "s", paneId: "p1", kind: "done" }; // the lead's card is "input"
  const shows = (v: View): string => String(byId(v, "room-hero")!.props["aria-label"]);
  for (const [request, label] of [[one[0]!, "Needs your answer"], [three[1]!, "Needs your approval"], [asking, "Needs your answer"]] as const) {
    fresh();
    assert.equal(shows(banner([finished], cards)), "Finished");
    assert.equal(shows(banner([request, finished], cards)), label);
  }
  // the pager and a row of "Show all" are the owner's pick
  fresh();
  let v = banner([three[1]!, finished], cards);
  v.els.find((e) => e.props["aria-label"] === "Next request")!.props.onClick();
  assert.equal(shows(banner([three[1]!, finished], cards)), "Finished");
  assert.equal(shows(banner([one[0]!, three[1]!, finished], cards)), "Finished", "opened with the pager");
  fresh();
  byId(banner([three[1]!, finished], cards), "room-hero-all")!.props.onClick();
  byId(banner([three[1]!, finished], cards), "room-hero-item")!.props.onClick();
  assert.equal(shows(banner([one[0]!, three[1]!, finished], cards)), "Finished", "opened from the list");
  // focus inside the card
  fresh();
  const root = banner([finished], cards).els.find((e) => e.props["data-testid"] === "room-hero")!;
  const inside = {};
  (globalThis as { document?: unknown }).document = { activeElement: inside };
  root.ref!.current = { contains: (n: unknown) => n === inside };
  assert.equal(shows(banner([one[0]!, finished], cards)), "Finished", "the owner is in the card");
  root.ref!.current = { contains: () => false };
  assert.equal(shows(banner([one[0]!, finished], cards)), "Needs your answer", "the focus left");
  delete (globalThis as { document?: unknown }).document;
  // a typed draft
  fresh();
  banner([finished], cards);
  setDraft("s", "p3", "thanks, and");
  assert.equal(shows(banner([one[0]!, finished], cards)), "Finished", "a draft is not taken away");
  setDraft("s", "p3", "  ");
  assert.equal(shows(banner([one[0]!, finished], cards)), "Needs your answer");
  // everything else stays held
  for (const item of [three[1]!, asking]) {
    fresh();
    const was = shows(banner([item], cards));
    const later = banner([one[0]!, item], cards);
    assert.equal(shows(later), was);
    assert.doesNotMatch(text(later), new RegExp(QUESTION.slice(0, 20)));
  }
});
