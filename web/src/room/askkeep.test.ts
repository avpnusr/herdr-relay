// lc113-a3: a question stays on screen until it is answered: the text that names it, the own-words draft, "Already answered", and what a plain message says.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { answersIn } from "../../../src/shared/askanswer.ts";
import type { ClientMsg, PaneNode, ServerMsg, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView } from "../../../src/shared/queueview.ts";
import { composerState, draftOf, openComposer, resetComposer, sendPrompt, sendQuick, setDraft } from "../composer.ts";
import { startQueue } from "../queueview.ts";
import "../settingsstore.ts";
import { orderOnPush } from "../sessionorder.ts";
import { applyServerMsg, resetOnLogout, setConnection, setTransport, wantTree } from "../store.ts";
import { workWrites } from "../work/workclient.ts";
import { answerDraft } from "../work/workmap.ts";
import { closeAsk, closeIntent, draftAnswers, hiddenAsks, hiddenFor } from "./askhide.ts";
import { askAnswerText, sentLine } from "./askview.ts";

const S = "webui-test-1";
const NOW = 10_000_000_000;
const lead: PaneNode = { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", gen: "aaaaaaaa" };
const ask = (id: string, over: Partial<AskView> = {}): AskView => ({ id, text: "Which?", since: NOW - 60_000, ...over });
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

let sent: ClientMsg[];
beforeEach(() => {
  resetOnLogout(); resetComposer();
  sent = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  wantTree(S);
  const tree: SessionTree = { name: S, instance: "i1", workspaces: [], panes: { [lead.paneId]: lead } };
  applyServerMsg({ t: "tree", tree });
  orderOnPush(undefined);
  hiddenAsks.set(new Map());
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => { mock.timers.reset(); resetComposer(); resetOnLogout(); });

const closes = () => sent.filter((m) => m.t === "ask.close") as Array<{ t: "ask.close"; session: string; op: string; ask: string }>;

test("the server reads back exactly the question a tapped option or a drafted line names, with and without a task", () => {
  const a = ask("aaaaaaaa", { task: "t1" }), b = ask("bbbbbbbb");
  assert.equal(askAnswerText(a, "Take A"), "Answer to t1 (aaaaaaaa): Take A");
  assert.equal(askAnswerText(b, "Take B"), "Answer to bbbbbbbb: Take B");
  assert.deepEqual(answersIn(askAnswerText(a, "Take A")), [{ id: "aaaaaaaa", text: "Take A" }]);
});

test("own words puts the prefix under what is already in the lead's draft and sends nothing", () => {
  setDraft(S, lead.paneId, "a note");
  draftAnswers(S, lead.paneId, [ask("aaaaaaaa", { task: "t1" })]);
  assert.equal(draftOf(S, lead.paneId).text, "a note\nAnswer to t1 (aaaaaaaa): ");
  draftAnswers(S, lead.paneId, [ask("aaaaaaaa", { task: "t1" })]);
  assert.equal(draftOf(S, lead.paneId).text, "a note\nAnswer to t1 (aaaaaaaa): ", "a second tap adds no second line");
  assert.equal(sent.filter((m) => m.t === "pane.prompt").length, 0);
});

test("answer all together: one line per question; a line left empty names no answer", () => {
  draftAnswers(S, lead.paneId, [ask("aaaaaaaa", { task: "t1" }), ask("bbbbbbbb")]);
  const d = draftOf(S, lead.paneId).text;
  assert.equal(d, "Answer to t1 (aaaaaaaa): \nAnswer to bbbbbbbb: ");
  assert.deepEqual(answersIn(`${d}yes`), [{ id: "bbbbbbbb", text: "yes" }]);
});

test("one line per question id whichever form is already there: a second, blank first line would swallow the answer", () => {
  assert.equal(answerDraft("Answer to 0123abcd: ", "t1 (0123abcd)"), "Answer to 0123abcd: ");
  assert.equal(answerDraft("Answer to t1 (0123abcd): yes", "0123abcd"), "Answer to t1 (0123abcd): yes");
  assert.equal(answerDraft("see (0123abcd): below", "0123abcd"), "see (0123abcd): below\nAnswer to 0123abcd: ");
});

test("Already answered sends ask.close and no prompt; the question goes only when the server says ok", () => {
  const a = ask("aaaaaaaa", { task: "t1" });
  closeAsk(S, a);
  assert.deepEqual(closes().map((m) => [m.session, m.ask]), [[S, "aaaaaaaa"]]);
  assert.match(closes()[0]!.op, /^[0-9a-f]{16}$/);
  assert.equal(sent.filter((m) => m.t === "pane.prompt").length, 0);
  assert.equal(hiddenFor(hiddenAsks.get(), S).size, 0);
  applyServerMsg({ t: "work.result", op: closes()[0]!.op, ok: true, ids: ["aaaaaaaa"] } as unknown as ServerMsg);
  assert.deepEqual([...hiddenFor(hiddenAsks.get(), S)], [`aaaaaaaa:${a.since}`]);
  assert.equal(workWrites.get().has(closeIntent(S, "aaaaaaaa")), false);
});

test("a refused close keeps the question and the refusal is there to show", () => {
  closeAsk(S, ask("aaaaaaaa"));
  applyServerMsg({ t: "work.result", op: closes()[0]!.op, ok: false, code: "not_found" } as unknown as ServerMsg);
  assert.equal(hiddenFor(hiddenAsks.get(), S).size, 0);
  assert.equal(workWrites.get().get(closeIntent(S, "aaaaaaaa"))?.phase, "refused");
});

test("after a plain message the sent line says how many questions are still open", () => {
  assert.equal(sentLine(0), "Message sent");
  assert.equal(sentLine(1), "Message sent. 1 question is still open.");
  assert.equal(sentLine(3), "Message sent. 3 questions are still open.");
});

test("source: hero, drawer and inbox have own words and Already answered; drawer and inbox answer all together", () => {
  const hero = read("AttentionCard.tsx"), foot = read("DrawerFoot.tsx"), inbox = read("DecisionInbox.tsx"), acts = read("AskActions.tsx");
  assert.match(acts, />Answer in your own words<\/button>/);
  assert.match(acts, /if \(tappable\(\)\) closeAsk\(session, ask\);/, "held like an option tap: it must not hit a question that just moved there");
  assert.match(acts, />Already answered<\/button>/);
  assert.match(acts, /role="alert"/);
  assert.doesNotMatch(acts, /innerHTML|\sstyle=/);
  for (const [src, own, done] of [[hero, "room-hero-ask-own", "room-hero-ask-done"], [foot, "room-drawer-ask-own", "room-drawer-ask-done"]] as const) {
    assert.match(src, new RegExp(`ownId="${own}" doneId="${done}"`));
  }
  assert.match(inbox, /ownId=\{`decision-own-\$\{i\}`\} doneId=\{`decision-done-\$\{i\}`\}/);
  assert.match(foot, /asks\.length > 1 && <button .*data-testid="room-drawer-ask-all".*>Answer all together<\/button>/);
  assert.match(inbox, /data-testid="decision-answer-all".*>Answer all together<\/button>/);
  assert.match(inbox, />Each answer closes only its own question\.<\/p>/);
  assert.doesNotMatch(hero, /Answer all together/);
});

// ---- lc113-a3fix -------------------------------------------------------------------------------------------------------------

const send = (text: string): void => { openComposer(S, lead.paneId); setDraft(S, lead.paneId, text); sendPrompt(S, lead.paneId); };
const delivered = (): void => applyServerMsg({ t: "prompt.result", session: S, pane: lead.paneId });

test("a sent message is marked `named` only when it names a question: draft and chip alike", () => {
  for (const [how, text, named] of [["draft", "carry on", undefined], ["draft", "Answer to aaaaaaaa: yes", true], ["chip", "go on", undefined], ["chip", "Answer to t1 (aaaaaaaa): Take A", true]] as const) {
    resetComposer();
    if (how === "draft") send(text); else sendQuick(S, lead.paneId, text);
    delivered();
    assert.deepEqual([composerState.get().status, composerState.get().named], ["sent", named], `${how} ${text}`);
  }
});

test("the line after a send, for the drawer and the toast alike", () => {
  assert.equal(sentLine(1, false, "Sent to Milo"), "Sent to Milo. 1 question is still open.");
  assert.equal(sentLine(2, undefined, "Sent to Milo"), "Sent to Milo. 2 questions are still open.");
  assert.equal(sentLine(0, false, "Sent to Milo"), "Sent to Milo");
  assert.equal(sentLine(2, true), "Message sent", "a message that names a question says nothing about the others");
  assert.match(read("DrawerFoot.tsx"), /sentLine\(asks\.length, mine\.named\)/);
  assert.match(read("RoomToast.tsx"), /sentLine\(asksRef\.current\.filter\(\(a\) => a\.paneId === pane\)\.length, state\.named, toastText\(/);
  assert.match(read("RoomPage.tsx"), /<RoomToast [^\n]*asks=\{asksFor\(qa, session, tree, leadPane, hidden\)\}/);
});

test("own words for A, B, then A again: the line asked for is at the end, and every text stays with its own question", () => {
  const a = ask("aaaaaaaa", { task: "t1" }), b = ask("bbbbbbbb");
  for (const q of [a, b, a]) draftAnswers(S, lead.paneId, [q]);
  assert.equal(draftOf(S, lead.paneId).text, "Answer to bbbbbbbb: \nAnswer to t1 (aaaaaaaa): ");
  assert.deepEqual(answersIn(`${draftOf(S, lead.paneId).text}yes`), [{ id: "aaaaaaaa", text: "yes" }]);

  setDraft(S, lead.paneId, "a note\nAnswer to aaaaaaaa: foo\nmore\nAnswer to bbbbbbbb: ");
  draftAnswers(S, lead.paneId, [a]);
  assert.equal(draftOf(S, lead.paneId).text, "a note\nAnswer to bbbbbbbb: \nAnswer to aaaaaaaa: foo\nmore", "a filled answer moves whole, so further typing is its own");
});

test("answer all together adds the missing lines and moves none", () => {
  setDraft(S, lead.paneId, "Answer to bbbbbbbb: x");
  draftAnswers(S, lead.paneId, [ask("aaaaaaaa"), ask("bbbbbbbb")]);
  assert.equal(draftOf(S, lead.paneId).text, "Answer to bbbbbbbb: x\nAnswer to aaaaaaaa: ");
});

test("a delivered message asks the queue at once, so an answered question loses its buttons; a refused one does not", () => {
  setConnection("up");
  const stop = startQueue(S);
  const asked = () => sent.filter((m) => m.t === "queue.get").length;
  const answer = () => applyServerMsg({ t: "queue", session: S, state: "ok", holdAll: false, skipped: 0, workers: [] } as unknown as ServerMsg);
  answer();
  send("Answer to aaaaaaaa: in my words");
  applyServerMsg({ t: "error", code: "failed", ref: `prompt:${S}/${lead.paneId}` } as unknown as ServerMsg);
  assert.equal(asked(), 1);
  send("Answer to aaaaaaaa: in my words");
  delivered();
  assert.equal(asked(), 2);
  stop();
});
