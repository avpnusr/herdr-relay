// lc85 F1: the decision inbox. Pure list (derived from what the server reports NOW) and the markup by its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { ASK_SETTLE_MS, tapGuard } from "./askhide.ts";
import type { WorkDecisionsMsg } from "../../../src/shared/workproto.ts";
import type { ReadState } from "../work/workclient.ts";
import { coverageOf, decisionsOf, groupsOf, guardKey, headerOf, othersBlocked, readSessions, whoOf, type Source } from "./decisions.ts";
import { personaFor } from "./personas.ts";
import { roomCssSource } from "../csssource.ts";

const pane = (paneId: string, status: AgentStatus, agentName?: string, since?: number): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(agentName !== undefined ? { agentName } : {}), ...(since !== undefined ? { since } : {}) });
const tree = (name: string, ...ps: PaneNode[]): SessionTree => ({ name, instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const sum = (name: string, state: SessionSummary["state"] = "running") => ({ name, state, counts: { working: 0, blocked: 0 } }) as unknown as SessionSummary;
const ask: AskView = { id: "aaaaaaaa", text: "Ship it?", since: 500, options: ["Yes"] };
const qa = (asks: AskView[], session = "shop", state: QueueAnswer["state"] = "ok") => ({ session, a: { state, holdAll: false, skipped: 0, workers: [], asks } as QueueAnswer });
const trees = new Map([
  ["shop", tree("shop", pane("w1:p1", "idle"), pane("w1:p2", "blocked", "backend", 900), pane("w1:p3", "working", "tests", 1))],
  ["docs", tree("docs", pane("w2:p1", "blocked", "writer", 100), pane("w2:p2", "done", "lead", 50))],
  ["old", tree("old", pane("w3:p1", "blocked", "x", 1))],
]);
const list = [sum("shop"), sum("docs"), sum("old", "stopped")];
type Read = ReadState<"work.decisions">;
const okMsg = (session: string, o: Record<string, unknown> = {}): Read => ({ phase: "ok", data: { t: "work.decisions", session, state: "ok", asks: [], results: [], ...o } as WorkDecisionsMsg as never });
const reads = (m: Record<string, Read> = {}) => (session: string): Read => m[session] ?? okMsg(session);
const src = (o: Partial<Source> = {}): Source => ({ open: "shop", all: false, qa: qa([]), asked: "idle", conn: "up", loaded: true, fed: true, leadPane: "w1:p1", trees, sessions: list, read: reads(), hidden: () => new Set(), ...o });
const brief = (d: ReturnType<typeof decisionsOf>) => d.map((x) => `${x.kind}:${x.session}:${x.pane ?? "?"}`);
const leadTree = (name: string, id: string, ...ps: PaneNode[]) => tree(name, pane(id, "idle", "lead"), ...ps);

test("this session: its questions, its blocked agents and its results, longest waiting first; nothing of another session", () => {
  const read = reads({ shop: okMsg("shop", { results: [{ id: "bbbbbbbb", title: "Cart", member: { name: "Kit", avatar: "milo" }, at: 700 }, { id: "cccccccc", title: "Old", member: { name: "Kit", avatar: "milo" } }] }) });
  const items = decisionsOf(src({ qa: qa([ask]), read }));
  assert.deepEqual(items.map((x) => x.key), ["ask:aaaaaaaa:500", "result:shop:bbbbbbbb", "blocked:shop:w1:p2", "result:shop:cccccccc"], "no recorded time sorts last");
  assert.equal(items[0]!.pane, "w1:p1");
  assert.equal(othersBlocked(src()), 1, "docs; the stopped session is not counted");
});

test("this session: an ask without a known lead pane is listed as unreachable once the feed is there; an answered one is hidden per session", () => {
  const no = decisionsOf(src({ qa: qa([ask]), leadPane: undefined }));
  assert.deepEqual([no[0]!.kind, no[0]!.pane, no[0]!.unreachable], ["ask", undefined, true]);
  assert.equal(decisionsOf(src({ qa: qa([ask]), leadPane: undefined, fed: false }))[0]!.unreachable, undefined, "still loading: nothing is claimed");
  assert.ok(!brief(decisionsOf(src({ qa: qa([ask]), hidden: (s) => new Set(s === "shop" ? ["aaaaaaaa:500"] : []) }))).some((k) => k.startsWith("ask")));
});

test("all sessions: grouped, the open one first, then by the longest wait; another lead's pane only when the live tree agrees", () => {
  const t = new Map([["shop", trees.get("shop")!], ["docs", leadTree("docs", "w2:p9", pane("w2:p1", "blocked", "writer", 100))], ["web", leadTree("web", "w4:p1")]]);
  const sessions = [sum("web"), sum("docs"), sum("shop")];
  const read = reads({ docs: okMsg("docs", { asks: [ask], leadPane: "w2:p9", lead: { name: "Nova", avatar: "milo" } }), web: okMsg("web", { asks: [{ ...ask, since: 10 }], leadPane: "w4:p2" }) });
  const items = decisionsOf(src({ all: true, trees: t, sessions, read }));
  assert.deepEqual(groupsOf(items).map((g) => g.session), ["shop", "web", "docs"]);
  assert.deepEqual(brief(items), ["blocked:shop:w1:p2", "ask:web:?", "blocked:docs:w2:p1", "ask:docs:w2:p9"]);
  assert.deepEqual([items[1]!.unreachable, items[3]!.unreachable], [true, undefined]);
  assert.equal(items[3]!.lead?.name, "Nova");
  assert.equal(decisionsOf(src({ all: true, trees: t, sessions, read, hidden: (s) => new Set(s === "docs" ? ["aaaaaaaa:500"] : []) })).filter((d) => d.kind === "ask").length, 1);
});

test("bounds: at most 16 sessions are read, the open one first, then running ones, then the rest", () => {
  const many = [sum("zz", "stopped"), ...Array.from({ length: 19 }, (_, i) => sum(`s${i}`)), sum("shop", "stopped")];
  const picked = readSessions("shop", many);
  assert.equal(picked.length, 16);
  assert.deepEqual(picked.slice(0, 3), ["shop", "s0", "s1"]);
  assert.ok(!picked.includes("zz"));
  assert.deepEqual(readSessions("shop", [sum("old", "stopped"), sum("docs"), sum("shop")]), ["shop", "docs", "old"]);
});

// ---- coverage [lc116 D2]: a gap is named and never becomes "nothing waits" ----
const whole = new Map([["shop", leadTree("shop", "w1:p1")], ["docs", leadTree("docs", "w2:p1")]]);
const cov = (o: Partial<Source> = {}) => coverageOf(src({ all: true, trees: whole, ...o }));
const lines = (c: ReturnType<typeof coverageOf>) => c.lines.map((l) => `${l.session === undefined ? "" : `${l.session}: `}${l.text}`);

test("coverage: complete only when every session was read completely", () => {
  assert.deepEqual([cov().state, cov().head, lines(cov())], ["complete", "All 3 sessions were read.", []]);
});

test("coverage table: loading, failed, stale, unreadable, notice, more, container, unpaired, no tree, disconnected, offline, over the cap", () => {
  const loading = cov({ read: reads({ docs: { phase: "loading" } }) });
  assert.deepEqual([loading.state, loading.head, lines(loading)], ["loading", "Reading sessions: 2 of 3.", []]);
  const table: [string, Partial<Source>, string][] = [
    ["failed", { read: reads({ docs: { phase: "error", error: "noanswer" } }) }, "docs: its records could not be read."],
    ["stale", { read: reads({ docs: { ...okMsg("docs"), error: "noanswer" } }) }, "docs: its records could not be read."],
    ["unreadable", { read: reads({ docs: { phase: "ok", data: { t: "work.decisions", session: "docs", state: "unreadable" } as never } }) }, "docs: its records could not be read."],
    ["notice", { read: reads({ docs: okMsg("docs", { notice: "Partial history" }) }) }, "docs: some records were skipped, so something may be missing."],
    ["more", { read: reads({ docs: okMsg("docs", { more: true }) }) }, "docs: not every item is shown. Open the session for the rest."],
    ["container", { read: reads({ docs: { phase: "ok", data: { t: "work.decisions", session: "docs", state: "container" } as never } }) }, "docs: container session. Only its blocked agents can be read."],
    ["unpaired", { read: reads({ docs: okMsg("docs", { unpaired: 2 }) }) }, "docs: 2 open questions cannot be shown, its lead is not there."],
    ["one unpaired", { read: reads({ docs: okMsg("docs", { unpaired: 1 }) }) }, "docs: 1 open question cannot be shown, its lead is not there."],
    ["no tree", { trees: new Map([["shop", whole.get("shop")!]]) }, "docs: its agents cannot be read right now."],
    ["disconnected", { sessions: [sum("shop"), sum("docs", "disconnected"), sum("old", "stopped")] }, "docs: its agents cannot be read right now."],
    ["open session: queue unreadable", { qa: qa([], "shop", "unreadable" as QueueAnswer["state"]) }, "shop: its records could not be read."],
    ["open session: no answer", { asked: "noanswer" }, "shop: its records could not be read."],
  ];
  for (const [why, part, line] of table) {
    const c = cov(part);
    assert.deepEqual([c.state, c.head, lines(c)], ["gaps", "2 of 3 sessions were read completely.", [line]], why);
  }
  assert.equal(cov({ read: reads({ docs: { phase: "error", error: "noanswer" } }) }).lines[0]!.retry, true);
  // the open session's questions come from its queue answer. That has none when its lead is not there, so the read's count stands [lc116 review]
  const gone = cov({ read: reads({ shop: okMsg("shop", { unpaired: 1 }) }) });
  assert.deepEqual([gone.state, lines(gone)], ["gaps", ["shop: 1 open question cannot be shown, its lead is not there."]]);
  assert.equal(cov({ qa: qa([ask]), read: reads({ shop: okMsg("shop", { unpaired: 1 }) }) }).state, "complete", "the queue answer lists them");
  assert.deepEqual(lines(cov({ qa: undefined, asked: "waiting", read: reads({ shop: okMsg("shop", { unpaired: 1 }) }) })), [], "not known yet: still loading");
  assert.equal(cov({ qa: undefined, asked: "waiting" }).state, "loading");
  for (const part of [{ conn: "down" as const }, { loaded: false }]) assert.equal(cov(part).state, "gaps");
  const many = Array.from({ length: 27 }, (_, i) => sum(`s${i}`, "stopped"));
  const over = cov({ sessions: [sum("shop"), ...many], trees: whole });
  assert.deepEqual([over.state, over.head, lines(over)], ["gaps", "16 of 28 sessions were read completely.", ["12 more sessions are not read: s15, s16, s17, s18, s19, s20, s21, s22 and 4 more."]]);
  assert.deepEqual(lines(cov({ sessions: [sum("shop"), ...many.slice(0, 16)], trees: whole })), ["1 more session is not read: s15."]);
});

test("header link: this session's questions and results plus every running session's blocked agents; + only after a failed or incomplete read", () => {
  const read = reads({ shop: okMsg("shop", { results: [{ id: "bbbbbbbb", title: "Cart", member: { name: "Kit", avatar: "milo" } }] }) });
  assert.deepEqual(headerOf(src({ qa: qa([ask]), read })), { label: "Decision inbox (4)", all: true });
  assert.deepEqual(headerOf(src({ qa: qa([ask]), read: reads({ shop: okMsg("shop", { more: true }) }) })), { label: "Decision inbox (3+)", all: true });
  assert.deepEqual(headerOf(src({ qa: qa([ask]), read: reads({ shop: { phase: "loading" } }) })), { label: "Decision inbox (3)", all: true }, "not while loading");
  const calm = new Map([["shop", leadTree("shop", "w1:p1")], ["docs", leadTree("docs", "w2:p1")]]);
  assert.deepEqual(headerOf(src({ trees: calm })), { label: "Decision inbox", all: false }, "more than one session is listed");
  assert.deepEqual(headerOf(src({ trees: calm, qa: qa([ask]) })), { label: "Decision inbox (1)", all: false });
  assert.equal(headerOf(src({ trees: calm, sessions: [sum("shop")] })), undefined, "nothing waits and there is no other session");
  // only a gap: what waits cannot be shown, so the way to the page that names it stays [lc116 whole P2-3]
  const gone = reads({ shop: okMsg("shop", { unpaired: 2 }) });
  for (const sessions of [[sum("shop")], [sum("shop"), sum("docs")]]) assert.deepEqual(headerOf(src({ trees: calm, sessions, read: gone })), { label: "Decision inbox (?)", all: false });
});

test("guardKey: a button that arrives in a listed question holds the tap, though the questions are the same [lc85 p4f]", () => {
  let now = 0;
  const guard = tapGuard(() => now);
  const items = () => decisionsOf(src({ qa: qa([ask]), trees: new Map(), leadPane: undefined }));
  const t = new Map([["shop", leadTree("shop", "w1:p1")]]);
  const paired = decisionsOf(src({ qa: qa([ask]), trees: t }));
  assert.equal(items()[0]!.key, paired[0]!.key);
  let tappable = guard(guardKey(items(), true));
  now = ASK_SETTLE_MS;
  assert.equal(tappable(), true);
  tappable = guard(guardKey(paired, true));
  assert.equal(tappable(), false, "the answer buttons just appeared");
  now += ASK_SETTLE_MS;
  assert.notEqual(guardKey(paired, false), guardKey(paired, true), "a note that appears moves the list too");
  assert.notEqual(guardKey(paired, true, true), guardKey(paired, true), "the scope is in the key");
  assert.notEqual(guardKey(paired, true, true, 1), guardKey(paired, true, true), "a gap line that appears moves the list");
  assert.equal(guardKey([], true), undefined);
});

test("whoOf: only a question falls back to the lead's face; a blocked agent without a persona is named by its pane [lc85 p4f]", () => {
  assert.equal(whoOf("ask", undefined, undefined).name, personaFor("lead").name);
  assert.equal(whoOf("blocked", undefined, pane("w1:p9", "blocked", "build-bot")).name, "build-bot");
  assert.notEqual(whoOf("blocked", undefined, pane("w1:p9", "blocked", "build-bot")).persona.file, personaFor("lead").file);
  assert.equal(whoOf("blocked", personaFor("backend"), pane("w1:p9", "blocked", "backend")).name, personaFor("backend").name);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("markup: answers on a tap, by the existing path, in the item's own session, held after the list moved; text nodes and the markdown renderer only; no timer", () => {
  const box = read("DecisionInbox.tsx");
  assert.match(box, /onClick=\{\(\) => \{ if \(tappable\(\)\) tapAsk\(d\.session, d\.pane!, d\.ask!, askAnswerText\(d\.ask!, t\)\); \}\}/);
  assert.equal(box.match(/tapAsk\(/g)!.length, 1);
  assert.match(box, /guard\(guardKey\(items, known, all, coverage\.lines\.length, others > 0\)\)/);
  assert.match(box, /Each answer closes only its own question\./);
  assert.match(box, />No recorded questions, results or blocked agents\.</);
  assert.match(box, />Not everything can be read right now\.</);
  assert.match(box, /mine\.status === "failed" && mine\.reason !== undefined && <p class="error" role="alert" data-testid=\{`decision-error-\$\{i\}`\}>\{mine\.reason\}<\/p>/, "a refused option tap says why [lc94 b29b]");
  for (const f of [box, read("decisions.ts")]) assert.doesNotMatch(f, /innerHTML|dangerouslySetInnerHTML|\sstyle=|setInterval|setTimeout|sendQuick|queue\.get/);
  const css = roomCssSource();
  assert.match(css, /\.r-dec-group > h2 \{[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.r-dec-gaps [^{]*\{[^}]*overflow-wrap: anywhere;/);
});

test("page: the reads are held by the page, all sessions only while the inbox shows them; the header link and its target come from the model", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /view === "decisions" && <DecisionInbox /);
  assert.match(page, /view === undefined \|\| view === "messages" \|\| view === "decisions"/);
  assert.match(page, /const inboxAll = view === "decisions" && scope === "all";/);
  assert.match(page, /useHeld\(\(inboxAll \? readSessions\(session, list\) : \[session\]\)\.map\(\(s\) => \(\{ t: "work\.decisions" as const, session: s \}\)\)\);/);
  assert.match(page, /view !== "decisions" && inboxLink !== undefined && <a [^\n]*data-testid="decision-inbox-link" href=\{roomDecisionsHref\(session, inboxLink\.all\)\}/);
  assert.match(read("../Shell.tsx"), /<RoomPage [^\n]*scope=\{resolved\.scope\}/);
  assert.match(read("DecisionInbox.tsx"), /goToAgent\(d\.session, d\.pane!, false\)/);
});

test("[lc115] a blocked entry's first action is a plain link to the live terminal, only with a known tab; it asks for no control and passes no marker", () => {
  const src = readFileSync(new URL("DecisionInbox.tsx", import.meta.url), "utf8");
  const link = /\{d\.kind === "blocked" && pane\?\.tabId && <a class="r-btn is-primary" data-testid=\{`decision-terminal-\$\{i\}`\} href=\{tabHref\(d\.session, pane\.tabId, pane\.paneId\)\}>Open live terminal<\/a>\}/;
  assert.match(src, link);
  assert.ok(src.search(link) > src.indexOf('<div class="r-dec-act">') && src.search(link) < src.indexOf("{options.map("), "first of the actions");
  assert.match(src, />Open conversation<\/button>/, "stays");
  assert.match(roomCssSource(), /\.r-dec-act \.r-btn\s*{\s*text-decoration:\s*none;/);
});

test("coverage: a read that is asked again after a reconnect is loading, though its old data is still shown [lc116 review P2-2]", () => {
  const old = { phase: "loading", data: okMsg("docs").data } as Read;
  const c = cov({ read: reads({ docs: old }) });
  assert.deepEqual([c.state, c.head], ["loading", "Reading sessions: 2 of 3."]);
});

test("stopped session: its items and the gap that says to open it say that it is not running [lc116 review P2-4]", () => {
  const read = reads({ old: okMsg("old", { asks: [ask], more: true, results: [{ id: "bbbbbbbb", title: "Cart", member: { name: "Kit", avatar: "milo" } }] }), docs: okMsg("docs", { more: true }) });
  const s = [sum("shop"), sum("docs", "disconnected"), sum("old", "stopped")];
  const items = decisionsOf(src({ all: true, sessions: s, read, trees: whole })).filter((d) => d.session === "old");
  assert.deepEqual(items.map((d) => [d.kind, d.stopped]), [["ask", true], ["result", true]]);
  assert.equal(decisionsOf(src({ all: true, sessions: s, trees: whole, read: reads({ docs: okMsg("docs", { asks: [ask] }) }) }))[0]!.stopped, undefined, "a disconnected session still has its pages");
  const l = lines(cov({ sessions: s, read }));
  assert.ok(l.includes("old: not every item is shown. Start the session and open it for the rest."), l.join("|"));
  assert.ok(l.includes("docs: not every item is shown. Open the session for the rest."), l.join("|"));
});

test("guardKey: the line about other sessions and the unreachable lead move the buttons [lc116 review P2-1, P2-3]", () => {
  const items = decisionsOf(src({ qa: qa([ask]) }));
  assert.notEqual(guardKey(items, true, false, 0, true), guardKey(items, true, false, 0, false));
  const unreachable = decisionsOf(src({ qa: qa([ask]), leadPane: undefined }));
  const loading = decisionsOf(src({ qa: qa([ask]), leadPane: undefined, fed: false }));
  assert.notEqual(guardKey(unreachable, true), guardKey(loading, true));
});

test("source: the lead is not called unreachable while the feed or the tree is still on its way [lc116 review P2-3]; the away panel's decisions are not its results [P2-5]", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /fed: feed !== undefined && feed\.status !== "loading" && tree !== undefined && tree\.instance !== "",/);
  assert.match(page, /<AwayPanel [^\n]*decisions=\{decisionList\.filter\(\(d\) => d\.kind !== "result"\)\.length\}/);
});
