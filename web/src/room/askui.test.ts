// lc67 p5 T6: the owner's asks in the Team Room: hiding a tapped ask only on a CONFIRMED send (behaviour against the real composer), the hidden set in the data layer, the lead's card, and a few source pins of the UI.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, ClientMsg, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { composerState, openComposer, PROMPT_TIMEOUT_MS, resetComposer, sendPrompt, sendQuick, setDraft } from "../composer.ts";
import { replyView } from "../replyview.ts";
import "../settingsstore.ts";
import { orderOnPush } from "../sessionorder.ts";
import { applyServerMsg, resetOnLogout, setTransport, wantTree } from "../store.ts";
import { hiddenAsks, hiddenFor, hideAsk, settleAsk, tapAsk } from "./askhide.ts";
import { askKeyOf, asksFor, asksOf, heroItemsFor } from "./askview.ts";
import { cardsFor } from "./roomcards.ts";
import { DONE_WINDOW_MS } from "../attention.ts";

const S = "webui-test-1";
const NOW = 10_000_000_000;
const lead = (status: AgentStatus = "idle", agent = "pi"): PaneNode => ({ paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent, status, gen: "aaaaaaaa" });
const worker = (): PaneNode => ({ paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", agentName: "backend", gen: "bbbbbbbb" });
const treeOf = (...ps: PaneNode[]): SessionTree => ({ name: S, instance: "i1", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const ask = (id = "aaaaaaaa", since = NOW - 60_000, over: Partial<AskView> = {}): AskView => ({ id, text: "Take A or B?", options: ["Take A", "Take B"], since, ...over });
const qa = (asks: AskView[]): { a: QueueAnswer; session: string; at: number } => ({ a: { state: "ok", holdAll: false, skipped: 0, workers: [], asks }, session: S, at: NOW });

let sent: ClientMsg[];
beforeEach(() => {
  resetOnLogout(); resetComposer();
  sent = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  wantTree(S);
  applyServerMsg({ t: "tree", tree: treeOf(lead(), worker()) });
  orderOnPush(undefined);
  hiddenAsks.set(new Map());
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => { mock.timers.reset(); resetComposer(); resetOnLogout(); });
const prompts = () => sent.filter((m) => m.t === "pane.prompt") as Array<{ text: string; pane: string }>;
const hidden = (): ReadonlySet<string> => hiddenFor(hiddenAsks.get(), S);

test("a CONFIRMED send of the option hides the ask (memory, keyed id:since) and sends exactly the option text to the lead pane", () => {
  const a = ask();
  tapAsk(S, "w1:p1", a, "Take A");
  assert.deepEqual(prompts().map((p) => [p.pane, p.text]), [["w1:p1", "Take A"]]);
  assert.equal(hidden().size, 0, "not before the server says delivered");
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.deepEqual([...hidden()], [askKeyOf(a)]);
  assert.equal(askKeyOf(a), `${a.id}:${a.since}`);
});

test("a failed send does NOT hide the ask", () => {
  tapAsk(S, "w1:p1", ask(), "Take A");
  applyServerMsg({ t: "error", code: "failed", ref: `prompt:${S}/w1:p1` });
  assert.equal(composerState.get().status, "failed");
  assert.equal(hidden().size, 0);
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.equal(hidden().size, 0, "a late result of a failed flight is not ours");
});

test("an unconfirmed send does not hide; a late delivery that confirms it does", () => {
  tapAsk(S, "w1:p1", ask(), "Take A");
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  assert.equal(composerState.get().status, "unconfirmed");
  assert.equal(hidden().size, 0);
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.equal(hidden().size, 1);
});

test("a send that did not start (a working Claude lead, no connection) leaves nothing pending: a later unrelated `sent` hides nothing", () => {
  applyServerMsg({ t: "tree", tree: treeOf(lead("working", "claude"), worker()) });
  tapAsk(S, "w1:p1", ask(), "Take A");
  assert.deepEqual(prompts(), [], "the shared prompt gate refuses a working Claude lead");
  assert.equal(composerState.get().status, "idle");
  applyServerMsg({ t: "tree", tree: treeOf(lead(), worker()) });
  tapAsk(S, "w1:p1", ask("bbbbbbbb"), "Take B");
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.deepEqual([...hidden()], ["bbbbbbbb:" + (NOW - 60_000)], "only the ask that was really sent");
});

test("a draft in flight on the lead's pane: a refused option tap hides nothing, even when the draft's own delivery arrives", () => {
  openComposer(S, "w1:p1"); setDraft(S, "w1:p1", "typed words"); sendPrompt(S, "w1:p1");
  assert.equal(composerState.get().status, "sending");
  tapAsk(S, "w1:p1", ask(), "Take A");
  assert.deepEqual(prompts().map((p) => p.text), ["typed words"], "the option was not sent");
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.equal(hidden().size, 0);
});

test("a working Claude lead (the shared gate) disables the options and the reason is the existing text; a working pi lead and an idle Claude lead may send", () => {
  const view = (status: AgentStatus, agent: string) => replyView({ status: "idle", text: "", unbound: false, paneStatus: status, paneAgent: agent });
  const w = view("working", "claude");
  assert.equal(w.chipsDisabled, true);
  assert.equal(w.note, "The agent is working. Wait until it is waiting for you.");
  assert.equal(view("working", "pi").chipsDisabled, false);
  assert.equal(view("idle", "claude").chipsDisabled, false);
  assert.equal(view("blocked", "pi").chipsDisabled, true);
});

test("a refused option tap leaves no memory: the SAME text sent later as an ordinary quick reply does not hide the ask", () => {
  applyServerMsg({ t: "tree", tree: treeOf(lead("working", "claude"), worker()) });
  tapAsk(S, "w1:p1", ask(), "Take A");
  applyServerMsg({ t: "tree", tree: treeOf(lead(), worker()) });
  sendQuick(S, "w1:p1", "Take A");
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.equal(prompts().length, 1);
  assert.equal(hidden().size, 0);
});

test("[lc116] the hidden set is kept per session: an answered question stays hidden after an answer in another session", () => {
  hideAsk("a", ask("aaaaaaaa")); hideAsk("a", ask("bbbbbbbb"));
  assert.equal(hiddenFor(hiddenAsks.get(), "a").size, 2);
  assert.equal(hiddenFor(hiddenAsks.get(), "b").size, 0);
  hideAsk("b", ask("cccccccc"));
  assert.equal(hiddenFor(hiddenAsks.get(), "a").size, 2);
  assert.deepEqual([...hiddenFor(hiddenAsks.get(), "b")], [askKeyOf(ask("cccccccc"))]);
});

test("[lc116] F2: a tap while an answer is on the way sends nothing and is not remembered: the first one is still hidden", () => {
  for (const other of ["Take B", "Take A"]) { // the same option text of another question is no different
    resetComposer(); hiddenAsks.set(new Map()); sent = [];
    const a = ask("aaaaaaaa"), b = ask("bbbbbbbb");
    tapAsk(S, "w1:p1", a, "Take A");
    tapAsk(S, "w1:p1", b, other);
    tapAsk("other", "w1:p1", b, other);
    assert.equal(prompts().length, 1);
    applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
    assert.deepEqual([...hidden()], [askKeyOf(a)]);
    assert.equal(hiddenFor(hiddenAsks.get(), "other").size, 0);
  }
});

test("[lc116] F2: a refused tap on a pane whose answer is unconfirmed keeps that answer remembered", () => {
  const a = ask("aaaaaaaa");
  tapAsk(S, "w1:p1", a, "Take A");
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  tapAsk(S, "w1:p1", ask("bbbbbbbb"), "Take B");
  assert.equal(prompts().length, 1);
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.deepEqual([...hidden()], [askKeyOf(a)]);
});

test("settleAsk: hide only on the sent state of THIS chip text on this pane; keep while sending / unconfirmed; drop for anything else", () => {
  const p = { session: S, pane: "w1:p1", ask: ask(), text: "Take A" };
  const st = (status: "idle" | "sending" | "sent" | "failed" | "unconfirmed", over: object = {}) => ({ status, key: `${S}/w1:p1`, source: "chip" as const, chip: "Take A", ...over });
  assert.equal(settleAsk(st("sent"), p), "hide");
  assert.equal(settleAsk(st("sent", { chip: "Take B" }), p), "drop");
  assert.equal(settleAsk(st("sent", { key: `${S}/w1:p2` }), p), "drop");
  assert.equal(settleAsk({ status: "sent", key: `${S}/w1:p1` }, p), "drop", "a typed draft is not the option");
  assert.equal(settleAsk(st("sending"), p), "keep");
  assert.equal(settleAsk(st("unconfirmed"), p), "keep");
  assert.equal(settleAsk(st("sending", { chip: "Other" }), p), "drop");
  assert.equal(settleAsk(st("failed"), p), "drop");
  assert.equal(settleAsk({ status: "idle" }, p), "drop");
});

test("asksOf / asksFor / heroItemsFor leave out a hidden ask until the server drops it (a new ask has a new key)", () => {
  const a = ask("aaaaaaaa", 1); const b = ask("bbbbbbbb", 2);
  const h = new Set([askKeyOf(a)]);
  assert.deepEqual(asksOf(qa([a, b]), S, h).map((x) => x.id), ["bbbbbbbb"]);
  assert.deepEqual(asksFor(qa([a, b]), S, treeOf(lead(), worker()), "w1:p1", h).map((x) => x.ask.id), ["bbbbbbbb"]);
  const t = treeOf(lead(), worker());
  assert.deepEqual(heroItemsFor(t, NOW, qa([a]), "w1:p1", undefined, DONE_WINDOW_MS, h), []);
  assert.equal(heroItemsFor(t, NOW, qa([a]), "w1:p1", undefined, DONE_WINDOW_MS, new Set()).length, 1);
  assert.equal(heroItemsFor(t, NOW, qa([{ ...a, since: 3 }]), "w1:p1", undefined, DONE_WINDOW_MS, h).length, 1, "same id, new since: a new ask");
});

test("the lead CARD: a live ask makes the trusted lead `input` (the same state as fx9's question); a worker, an unknown lead pane, a hidden ask or another session do not", () => {
  const t = treeOf(lead(), worker());
  const feed = { entries: [], leadPane: "w1:p1" };
  const state = (extra: Parameters<typeof cardsFor>[4], q = qa([ask()])) => Object.fromEntries(cardsFor(t, q, S, NOW, extra).map((c) => [c.paneId, c.state]));
  assert.deepEqual(state({ feed }), { "w1:p1": "input", "w1:p2": "idle" });
  assert.equal(state({})["w1:p1"], "idle", "no feed.leadPane: no claim");
  assert.equal(state({ feed: { entries: [], leadPane: "w1:p2" } })["w1:p1"], "idle", "the ask belongs to the server's lead pane only");
  assert.equal(state({ feed: { entries: [], leadPane: "w1:p2" } })["w1:p2"], "idle", "[fx12 N2] a stale lead pane that is a worker in the current tree: no ask, no state");
  assert.equal(state({ feed, hidden: new Set([askKeyOf(ask())]) })["w1:p1"], "idle");
  assert.equal(state({ feed }, { ...qa([ask()]), session: "other" })["w1:p1"], "idle");
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
test("AttentionCard: the ask item has its label, chip, option buttons (text nodes, dir=auto, the same disabled rule, the first one primary, NOT autofocus), the Re: and Asked lines, the reason when it cannot be sent", () => {
  const s = read("AttentionCard.tsx");
  assert.match(s, /Needs your answer/);
  assert.match(s, /r-s-ask/);
  assert.match(s, /data-testid="room-hero-ask-option"[^>]*dir="auto"/);
  assert.match(s, /onClick=\{\(\) => \{ if \(tappable\(\)\) tapAsk\(session, item\.paneId, ask, askAnswerText\(ask, t\)\); \}\}/);
  assert.match(s, /data-testid="room-hero-ask-task"/);
  assert.match(s, /data-testid=\{ask !== undefined \? "room-hero-ask-when" : "room-hero-when"\}/);
  assert.match(s, /data-testid="room-hero-ask-note"/);
  assert.doesNotMatch(s, /innerHTML|\sstyle=/);
  for (const line of s.split("\n")) if (line.includes("room-hero-ask-option")) assert.doesNotMatch(line, /autoFocus/);
  assert.match(s, /disabled=\{chipsDisabled \|\| !ready\} onClick=\{\(\) => \{ if \(tappable\(\)\) tapAsk/, "the same disabled rule as the quick replies");
  assert.match(s, /\{ask === undefined && !pending && v\.quick\.length > 0 && \(/, "the owner's quick replies are not shown for an ask, whose options are v.quick, nor while the lead's answers are looked up");
  assert.match(s, /data-testid="room-hero-quick-wait"/);
  assert.match(s, /const waitKey = kind === "done" \?/, "only a finished lead is waited for");
  assert.match(s, /setTimeout\(\(\) => setGaveUp\(\(s\) => new Set\(s\)\.add\(waitKey!\)\), ASKS_WAIT_MS\)/, "never held back for good");
  assert.match(s, /!appeared\.current\.has\(waitKey\)\) appeared\.current\.set\(waitKey, nowMs\(\)\)/, "paging back never asks or waits a second time");
  for (const line of s.split("\n")) if (line.includes("room-hero-ask-")) assert.doesNotMatch(line, /<Markdown|mdPlain/, "options are plain text nodes");
  assert.doesNotMatch(read("askhide.ts"), /setTimeout|setInterval|innerHTML/);
});

test("CSS: the ask blocks use tokens that exist, a 44 px tap target, one full-width column on a phone; AttentionCard keys an item by ask id+since, quotes the headline", () => {
  const css = read("room-team.css");
  const block = css.slice(css.indexOf("the owner's asks [lc67 p5 T6]"));
  const base = readFileSync(new URL("../base.css", import.meta.url), "utf8");
  for (const [, t] of block.matchAll(/var\((--[\w-]+)/g)) assert.ok(base.includes(`${t}:`) || read("room.css").includes(`${t}:`), `token ${t} is defined`);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(|!important|animation|transition/);
  assert.match(block, /\.r-hero-ask \.r-btn \{ min-height: max\(var\(--tap\), 3rem\)/);
  assert.match(block, /@media \(max-width: 719px\) \{\s*\.r-hero-ask \{ flex-direction: column; \}\s*\.r-hero-ask \.r-btn \{ width: 100%/);
  assert.match(block, /overflow-wrap: anywhere/);
  assert.match(block, /@media \(min-width: 720px\) \{ \.r-hero-who:has\(\.r-pager\) \{ min-height: 2\.75rem; \} \}/, "the floating pager clears an RTL headline");
  const s = read("AttentionCard.tsx");
  assert.match(s, /i\.kind === "ask" \? `ask:\$\{i\.ask\?\.id\}:\$\{i\.ask\?\.since\}`/);
  assert.match(s, /setOpenText\(false\), \[itemKey\]/);
  assert.match(s, /ask !== undefined \? `“\$\{v\.headline\}”` : v\.headline/);
  assert.doesNotMatch(s, /kind !== "done" \? undefined : holdLastMessage[^;]*ask/);
  assert.match(s, /kind !== "done" \? undefined : holdLastMessage/, "an ask holds no message");
});
