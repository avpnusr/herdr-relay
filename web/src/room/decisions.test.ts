// lc85 F1: the decision inbox. Pure list (derived from what the server reports NOW) and the markup by its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { ASK_SETTLE_MS, tapGuard } from "./askhide.ts";
import { decisionsOf, guardKey, inboxKnown, whoOf } from "./decisions.ts";
import { personaFor } from "./personas.ts";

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
const brief = (d: ReturnType<typeof decisionsOf>) => d.map((x) => `${x.kind}:${x.session}:${x.pane ?? "?"}`);

test("decisionsOf: asks of the open session and blocked agents of every running session, longest waiting first", () => {
  assert.deepEqual(brief(decisionsOf({ session: "shop", qa: qa([ask]), leadPane: "w1:p1", trees, sessions: list })), ["blocked:docs:w2:p1", "ask:shop:w1:p1", "blocked:shop:w1:p2"]);
});

test("decisionsOf: another session's answer gives no asks; an ask without a known lead pane is still listed, without a pane; an answered one is hidden", () => {
  assert.deepEqual(brief(decisionsOf({ session: "docs", qa: qa([ask]), trees, sessions: list })), ["blocked:docs:w2:p1", "blocked:shop:w1:p2"]);
  assert.ok(brief(decisionsOf({ session: "shop", qa: qa([ask]), trees, sessions: list })).includes("ask:shop:?"));
  assert.ok(!brief(decisionsOf({ session: "shop", qa: qa([ask]), trees, sessions: list, hidden: new Set(["aaaaaaaa:500"]) })).some((k) => k.startsWith("ask")));
});

test("decisionsOf: an item goes when the server no longer reports it; no time sorts last", () => {
  const t = new Map([["shop", tree("shop", pane("w1:p2", "blocked", "a"), pane("w1:p3", "blocked", "b", 5))]]);
  assert.deepEqual(brief(decisionsOf({ session: "shop", qa: qa([]), trees: t, sessions: list })), ["blocked:shop:w1:p3", "blocked:shop:w1:p2"]);
  assert.deepEqual(decisionsOf({ session: "shop", qa: qa([]), trees: new Map([["shop", tree("shop", pane("w1:p2", "idle", "a"))]]), sessions: list }), []);
});

test("inboxKnown: only when everything can be read: this session's answer, a live connection, the sessions loaded, the open one running, a tree of every running session", () => {
  const ok = { qa: qa([]), session: "shop", asked: "idle" as const, conn: "up" as const, loaded: true, sessions: list, trees };
  assert.equal(inboxKnown(ok), true); // the stopped session's tree is not needed
  assert.equal(inboxKnown({ ...ok, qa: qa([], "shop", "none"), asked: "waiting" }), true);
  for (const [why, part] of [
    ["no answer yet", { qa: undefined, asked: "waiting" as const }],
    ["another session's answer", { qa: qa([], "docs") }],
    ["unreadable", { qa: qa([], "shop", "unreadable" as QueueAnswer["state"]) }],
    ["no answer to the request", { asked: "noanswer" as const }],
    ["connection down", { conn: "down" as const }],
    ["sessions not loaded", { loaded: false }],
    ["a running session without a tree", { trees: new Map([["shop", trees.get("shop")!]]) }],
    ["a placeholder tree", { trees: new Map([...trees, ["docs", { ...trees.get("docs")!, instance: "" }]]) }],
    ["the open session disconnected", { sessions: [sum("shop", "disconnected"), sum("docs")] }],
    ["the open session not listed", { sessions: [sum("docs")] }],
  ] as const) assert.equal(inboxKnown({ ...ok, ...part }), false, why);
});

test("guardKey: a button that arrives in a listed question holds the tap, though the questions are the same [lc85 p4f]", () => {
  let now = 0;
  const guard = tapGuard(() => now);
  const items = (leadPane?: string) => decisionsOf({ session: "shop", qa: qa([ask]), trees: new Map(), sessions: list, ...(leadPane !== undefined ? { leadPane } : {}) });
  const t = new Map([["shop", tree("shop", pane("w1:p1", "idle"))]]);
  const paired = decisionsOf({ session: "shop", qa: qa([ask]), leadPane: "w1:p1", trees: t, sessions: list });
  assert.equal(items()[0]!.key, paired[0]!.key);
  let tappable = guard(guardKey(items(), true));
  now = ASK_SETTLE_MS;
  assert.equal(tappable(), true);
  tappable = guard(guardKey(paired, true));
  assert.equal(tappable(), false, "the answer buttons just appeared");
  now += ASK_SETTLE_MS;
  assert.notEqual(guardKey(paired, false), guardKey(paired, true), "a note that appears moves the list too");
  assert.equal(guardKey([], true), undefined);
});

test("whoOf: only a question falls back to the lead's face; a blocked agent without a persona is named by its pane [lc85 p4f]", () => {
  assert.equal(whoOf("ask", undefined, undefined).name, personaFor("lead").name);
  assert.equal(whoOf("blocked", undefined, pane("w1:p9", "blocked", "build-bot")).name, "build-bot");
  assert.notEqual(whoOf("blocked", undefined, pane("w1:p9", "blocked", "build-bot")).persona.file, personaFor("lead").file);
  assert.equal(whoOf("blocked", personaFor("backend"), pane("w1:p9", "blocked", "backend")).name, personaFor("backend").name);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("markup: says where other sessions' questions are; answers only for the open session, on a tap, by the existing path, held after the list moved; text nodes and the markdown renderer only", () => {
  const src = read("DecisionInbox.tsx");
  assert.match(src, /Questions from other sessions appear when you open them\./);
  assert.match(src, /d\.kind === "ask" && d\.pane !== undefined/);
  assert.match(src, /onClick=\{\(\) => \{ if \(tappable\(\)\) tapAsk\(session, d\.pane!, d\.ask!, askAnswerText\(d\.ask!, t\)\); \}\}/);
  assert.equal(src.match(/tapAsk\(/g)!.length, 1);
  assert.match(src, /guard\(guardKey\(items, known\)\)/);
  assert.match(src, /whoOf\(d\.kind, /);
  assert.match(src, /items\.filter\(\(d\) => d\.kind === "ask"\)\.length >= 2/);
  assert.match(src, /Any answer or message to the lead closes all its open questions\. Answer them together in the conversation\./);
  assert.match(src, />No recorded questions or blocked agents\.</);
  assert.match(src, />Not everything can be read right now\.</);
  assert.match(src, /disabled=\{rv\.chipsDisabled\}/);
  assert.match(src, /mine\.status === "failed" && mine\.reason !== undefined && <p class="error" role="alert" data-testid=\{`decision-error-\$\{i\}`\}>\{mine\.reason\}<\/p>/, "a refused option tap says why [lc94 b29b]");
  assert.doesNotMatch(src, /innerHTML|dangerouslySetInnerHTML|\sstyle=|setInterval|setTimeout|sendQuick|queue\.get/);
});

test("page: the inbox is a room view with the drawer; the header links to it only when something waits; another session is opened by the ordinary jump", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /view === "decisions" && <DecisionInbox /);
  assert.match(page, /view === undefined \|\| view === "messages" \|\| view === "decisions"/);
  assert.match(page, /view !== "decisions" && decisionList\.length > 0 && <a [^\n]*data-testid="decision-inbox-link" href=\{roomDecisionsHref\(session\)\}/);
  assert.match(read("DecisionInbox.tsx"), /goToAgent\(d\.session, d\.pane!, false\)/);
});
