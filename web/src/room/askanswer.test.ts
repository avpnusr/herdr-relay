// lc67 p5 fx12 (secrev S1): several asks share the lead pane, so a tapped option is sent as "Answer to <task> (<id>): <option>" from ONE helper used by both tap sites.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizePrompt } from "../../../src/shared/prompt.ts";
import type { ClientMsg, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { composerState, resetComposer } from "../composer.ts";
import "../settingsstore.ts";
import { orderOnPush } from "../sessionorder.ts";
import { applyServerMsg, resetOnLogout, setTransport, wantTree } from "../store.ts";
import { hiddenAsks, hiddenFor, tapAsk } from "./askhide.ts";
import { askAnswerText } from "./askview.ts";

const S = "webui-test-1";
const NOW = 10_000_000_000;
const lead: PaneNode = { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", gen: "aaaaaaaa" };
const ask = (id: string, over: Partial<AskView> = {}): AskView => ({ id, text: "Which?", options: ["Take A", "Take B"], since: NOW - 60_000, ...over });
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
const prompts = () => sent.filter((m) => m.t === "pane.prompt") as Array<{ text: string; pane: string }>;

test("askAnswerText: the task names the ask; without a task the id does", () => {
  assert.equal(askAnswerText(ask("aaaaaaaa", { task: "t23" }), "Ship it"), "Answer to t23 (aaaaaaaa): Ship it");
  assert.equal(askAnswerText(ask("aaaaaaaa"), "Ship it"), "Answer to aaaaaaaa: Ship it");
});

test("askAnswerText: the worst case (a 60-char task, a 40-char option) passes the real normalizePrompt unchanged; an option with a leading ! is no longer a shell line", () => {
  const worst = askAnswerText(ask("aaaaaaaa", { task: "T".repeat(60) }), "o".repeat(40));
  assert.deepEqual(normalizePrompt(worst), { ok: true, text: worst });
  const bang = askAnswerText(ask("aaaaaaaa", { task: "t1" }), "!rm");
  assert.equal(normalizePrompt(bang).ok, true);
});

test("two asks share the lead pane: a tap on the FIRST sends ITS task, and only that ask is hidden after the confirmed send", () => {
  const a = ask("aaaaaaaa", { task: "t1" });
  const b = ask("bbbbbbbb", { task: "t2" });
  tapAsk(S, "w1:p1", a, askAnswerText(a, "Take A"));
  assert.equal(prompts().length, 1);
  assert.equal(prompts()[0]!.text, "Answer to t1 (aaaaaaaa): Take A");
  assert.equal(prompts()[0]!.pane, "w1:p1");
  assert.equal(composerState.get().chip, "Answer to t1 (aaaaaaaa): Take A", "the chip is the prefixed text, so the confirmed-send compare matches");
  assert.equal(hiddenFor(hiddenAsks.get(), S).size, 0, "not hidden while the send is unconfirmed");
  applyServerMsg({ t: "prompt.result", session: S, pane: "w1:p1" });
  assert.equal(composerState.get().status, "sent");
  assert.deepEqual([...hiddenFor(hiddenAsks.get(), S)], ["aaaaaaaa:" + a.since]);
  assert.equal(hiddenFor(hiddenAsks.get(), S).has(`${b.id}:${b.since}`), false);
});

test("source: BOTH tap sites send askAnswerText(ask, option) and keep the plain option as the label", () => {
  const card = read("AttentionCard.tsx");
  const chat = read("DrawerFoot.tsx");
  assert.match(card, /if \(tappable\(\)\) tapAsk\(session, item\.paneId, ask, askAnswerText\(ask, t\)\); \}\}>\{t\}<\/button>/);
  assert.match(chat, /if \(tappable\(\)\) tapAsk\(session, pane, ask, askAnswerText\(ask, o\)\); \}\}>\{o\}<\/button>/);
  assert.doesNotMatch(card + chat, /tapAsk\([^()]*, [to]\)/, "no bare option reaches tapAsk");
  assert.equal(read("askview.ts").match(/Answer to/g)?.length, 1, "ONE place builds the text");
  assert.doesNotMatch(card + chat + read("askhide.ts"), /Answer to/);
});
