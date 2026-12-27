import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { AgentStatus, ClientMsg, ErrorCode, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { PROMPT_MAX_CHARS } from "../../src/shared/prompt.ts";
import {
  closeComposer, closeComposerFor, composerSlot, composerState, draftOf, openComposer, promptBlock, PROMPT_TIMEOUT_MS, resetComposer, sendLabel, sendPrompt,
  setDraft, terminalMayFocus, UNCONFIRMED_TEXT, sendQuick, chipUnconfirmed, clearDraftIf, draftAssignBlock, noteDraft,
} from "./composer.ts";
import { openRename, cancelRename } from "./tabrename.ts";
import "./settingsstore.ts"; // registers the settings hooks (logout clears settingsLoaded through them; the app imports it in Shell.tsx)
import { orderOnPush, settingsLoaded } from "./sessionorder.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport, wantTree } from "./store.ts";

const S = "webui-test-1";
const P = "w1:p1";
const node = (paneId: string, status: AgentStatus | undefined, gen: string | undefined): PaneNode => ({
  paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", ...(status !== undefined ? { agent: "pi", status } : {}), ...(gen !== undefined ? { gen } : {}),
});
const treeOf = (instance: string, panes: PaneNode[], name = S): SessionTree => ({ name, instance, workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) });
const setTree = (t: SessionTree): void => applyServerMsg({ t: "tree", tree: t });
const agentTree = (status: AgentStatus = "idle", instance = "i1", gen = "aaaaaaaa"): SessionTree => treeOf(instance, [node(P, status, gen)]);

let sent: ClientMsg[];
let online: boolean;
let seenStates: string[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  online = true;
  seenStates = [];
  setTransport({ send: (m) => { seenStates.push(composerState.get().status); sent.push(m); return online; } }); // the state at the moment send() is called
  wantTree(S);
  wantTree("other");
  setTree(agentTree());
  orderOnPush(undefined); // the first `settings` message has arrived (chips are refused before it: see the m4 tests)
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

const prompts = () => sent.filter((m) => m.t === "pane.prompt");
const type = (text: string, pane = P) => { openComposer(S, pane); setDraft(S, pane, text); };
const error = (ref: string | undefined, code: ErrorCode) => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) });
const result = (pane = P, session = S) => applyServerMsg({ t: "prompt.result", session, pane });
const REF = `prompt:${S}/${P}`;

test("the state is `sending` BEFORE send() is called; a second tap while sending sends nothing", () => {
  type("hello");
  sendPrompt(S, P);
  assert.deepEqual(seenStates, ["sending"]);
  sendPrompt(S, P);
  sendPrompt(S, P);
  assert.equal(prompts().length, 1);
  assert.deepEqual(prompts()[0], { t: "pane.prompt", session: S, pane: P, instance: "i1", gen: "aaaaaaaa", text: "hello" });
});

test("the raw draft goes out, not a normalised copy (the server normalises with the same module)", () => {
  type("  a\n\nb\t");
  sendPrompt(S, P);
  assert.equal((prompts()[0] as { text: string }).text, "  a\n\nb\t");
});

test("send() false -> failed at once, no timer left", () => {
  online = false;
  type("hello");
  sendPrompt(S, P);
  assert.deepEqual(composerState.get(), { status: "failed", reason: "Not connected", key: `${S}/${P}` });
  mock.timers.tick(PROMPT_TIMEOUT_MS * 2);
  assert.equal(composerState.get().status, "failed");
  assert.equal(draftOf(S, P).text, "hello", "the text stays");
});

test("a result for the in-flight pane -> sent and the draft is cleared", () => {
  type("hello");
  sendPrompt(S, P);
  result();
  assert.equal(composerState.get().status, "sent");
  assert.equal(draftOf(S, P).text, "");
  mock.timers.tick(PROMPT_TIMEOUT_MS * 2);
  assert.equal(composerState.get().status, "sent", "the timer was stopped");
});

test("a result after an edit keeps the newer text and says so; a result for another pane is ignored", () => {
  type("hello");
  sendPrompt(S, P);
  result("w9:p9");
  result(P, "other");
  assert.equal(composerState.get().status, "sending");
  setDraft(S, P, "hello, and more");
  result();
  assert.deepEqual(composerState.get(), { status: "idle", reason: "Sent; your newer edit is kept", key: `${S}/${P}` });
  assert.equal(draftOf(S, P).text, "hello, and more");
});

test("a result with nothing in flight is ignored", () => {
  type("hello");
  result();
  assert.equal(composerState.get().status, "idle");
  assert.equal(draftOf(S, P).text, "hello");
});

test("every error code ends in the exact status and reason; none touches lastError or an open lifecycle dialog", () => {
  const table: [ErrorCode, string, string][] = [
    ["blocked", "failed", "The agent is blocked. Answer in the terminal."],
    ["not_found", "failed", "The pane changed, not sent."],
    ["limit", "failed", "Too many prompts. Wait a moment."],
    ["bad_request", "failed", "Refused: empty, too long or the agent is not waiting."],
    ["failed", "failed", "Herdr could not take it. Not sent."],
    ["draft", "failed", "The terminal has unsent text or an open dialog. Not sent. Finish it in the terminal first."],
    ["unconfirmed", "unconfirmed", UNCONFIRMED_TEXT],
    ["forbidden", "failed", "Herdr could not take it. Not sent."],
  ];
  for (const [code, status, reason] of table) {
    resetComposer();
    progress.set(new Map([["x", { step: "server" as const }]]));
    type("hello");
    sendPrompt(S, P);
    error(REF, code);
    assert.equal(composerState.get().status, status, code);
    assert.equal(composerState.get().reason, reason, code);
    assert.equal(draftOf(S, P).text, "hello", `${code}: the text stays`);
    assert.equal(lastError.get(), undefined, code);
    assert.equal(progress.get().get("x")?.step, "server", `${code}: failInFlight was not called`);
  }
});

test("a bare ref 'prompt' while sending -> failed (our message was refused as malformed); a bare ref when idle changes nothing", () => {
  type("hello");
  error("prompt", "bad_request");
  assert.equal(composerState.get().status, "idle");
  sendPrompt(S, P);
  error("prompt", "bad_request");
  assert.equal(composerState.get().status, "failed");
  assert.equal(lastError.get(), undefined);
});

test("a ref of another pane is ignored; so is an error with no prompt in flight", () => {
  error(REF, "failed");
  assert.equal(composerState.get().status, "idle");
  type("hello");
  sendPrompt(S, P);
  error(`prompt:${S}/w9:p9`, "failed");
  error(`prompt:other/${P}`, "failed");
  assert.equal(composerState.get().status, "sending");
  assert.equal(lastError.get(), undefined);
});

test("a socket drop while sending -> unconfirmed; with nothing in flight it changes nothing", () => {
  type("hello");
  setConnection("up");
  setConnection("down");
  assert.equal(composerState.get().status, "idle");
  setConnection("up");
  sendPrompt(S, P);
  setConnection("down");
  assert.deepEqual(composerState.get(), { status: "unconfirmed", reason: UNCONFIRMED_TEXT, key: `${S}/${P}` });
  assert.equal(draftOf(S, P).text, "hello");
});

test("the 15 s timer -> unconfirmed, not at 14 999 ms", () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS - 1);
  assert.equal(composerState.get().status, "sending");
  mock.timers.tick(1);
  assert.equal(composerState.get().status, "unconfirmed");
  assert.equal(composerState.get().reason, UNCONFIRMED_TEXT);
});

test("a late result after unconfirmed -> sent (clears only if unedited); a late error is ignored", () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  error(REF, "failed");
  assert.equal(composerState.get().status, "unconfirmed", "a late error says nothing new");
  result();
  assert.equal(composerState.get().status, "sent");
  assert.equal(draftOf(S, P).text, "");

  resetComposer();
  type("hello");
  sendPrompt(S, P);
  setConnection("up"); setConnection("down");
  setDraft(S, P, "hello again");
  result();
  assert.equal(composerState.get().status, "idle");
  assert.equal(draftOf(S, P).text, "hello again");
});

test("unconfirmed never resends by itself: the label is 'Send again', a reconnect sends nothing, only the next tap sends", () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(sendLabel("unconfirmed"), "Send again");
  assert.equal(sendLabel("sending"), "Sending…");
  assert.equal(sendLabel("idle"), "Send");
  setConnection("up"); setConnection("down"); setConnection("up");
  mock.timers.tick(PROMPT_TIMEOUT_MS * 4);
  assert.equal(prompts().length, 1);
  sendPrompt(S, P);
  assert.equal(prompts().length, 2, "the owner tapped Send again");
  assert.equal(composerState.get().status, "sending");
});

test("binding: an instance change, a gen change, a removed pane and a status of undefined each unbind and keep the text", () => {
  const cases: [string, SessionTree][] = [
    ["instance", agentTree("idle", "i2")],
    ["gen", agentTree("idle", "i1", "bbbbbbbb")],
    ["pane removed", treeOf("i1", [])],
    ["no longer an agent", treeOf("i1", [node(P, undefined, undefined)])],
  ];
  for (const [name, t] of cases) {
    resetComposer();
    setTree(agentTree());
    type("my text");
    assert.equal(draftOf(S, P).unbound, false, name);
    setTree(t);
    assert.deepEqual(draftOf(S, P), { text: "my text", unbound: true }, name);
    setTree(agentTree()); // sticky: the old tree coming back does not rebind
    assert.equal(draftOf(S, P).unbound, true, `${name}: sticky`);
  }
});

test("binding: status flips never unbind", () => {
  type("my text");
  for (const st of ["working", "blocked", "done", "idle", "unknown"] as AgentStatus[]) {
    setTree(agentTree(st));
    assert.deepEqual(draftOf(S, P), { text: "my text", unbound: false }, st);
  }
});

test("binding: a missing tree (session not followed) or an unverified instance says nothing", () => {
  type("my text");
  setTree(treeOf("", [node(P, "idle", "aaaaaaaa")]));
  assert.equal(draftOf(S, P).unbound, false);
});

test("sendPrompt on an unbound draft sends nothing", () => {
  type("my text");
  setTree(agentTree("idle", "i2"));
  sendPrompt(S, P);
  assert.equal(prompts().length, 0);
});

test("openComposer rebinds an unbound draft of a present agent pane, keeps a shell pane unbound", () => {
  type("my text");
  setTree(agentTree("idle", "i2", "cccccccc"));
  assert.equal(draftOf(S, P).unbound, true);
  openComposer(S, P);
  assert.deepEqual(draftOf(S, P), { text: "my text", unbound: false, rebound: true }, "rebound, with the re-read flag");
  sendPrompt(S, P);
  assert.deepEqual(prompts()[0], { t: "pane.prompt", session: S, pane: P, instance: "i2", gen: "cccccccc", text: "my text" });

  setTree(treeOf("i1", [node("w1:p2", undefined, undefined)]));
  openComposer(S, "w1:p2");
  setDraft(S, "w1:p2", "typed into a shell pane");
  assert.equal(draftOf(S, "w1:p2").unbound, true);
  openComposer(S, "w1:p2");
  assert.equal(draftOf(S, "w1:p2").unbound, true, "a shell pane stays unbound");
});

test("sendPrompt takes instance and gen from the tree at tap time", () => {
  type("hello");
  setTree(agentTree("done", "i1")); // same binding, new status
  sendPrompt(S, P);
  assert.equal((prompts()[0] as { instance: string }).instance, "i1");
  resetComposer();
  setTree(agentTree());
  type("hello");
  setTree(treeOf("i1", [node(P, "done", "aaaaaaaa")]));
  sendPrompt(S, P);
  assert.equal(prompts().length, 2);
});

test("closeComposerFor / closeComposer keep the draft and an in-flight state; one slot, another pane replaces it and keeps the first draft", () => {
  type("draft A");
  sendPrompt(S, P);
  closeComposerFor(S, "w9:p9");
  assert.deepEqual(composerSlot.get(), { session: S, pane: P }, "another pane's close does not close this one");
  closeComposerFor(S, P);
  assert.equal(composerSlot.get(), undefined);
  assert.equal(composerState.get().status, "sending");
  assert.equal(draftOf(S, P).text, "draft A");
  closeComposer();
  setTree(treeOf("i1", [node(P, "idle", "aaaaaaaa"), node("w1:p2", "idle", "dddddddd")]));
  openComposer(S, P);
  openComposer(S, "w1:p2");
  assert.deepEqual(composerSlot.get(), { session: S, pane: "w1:p2" });
  assert.equal(draftOf(S, P).text, "draft A");
});

test("promptBlock table", () => {
  assert.equal(promptBlock("idle"), undefined);
  assert.equal(promptBlock("done"), undefined);
  assert.equal(promptBlock("blocked"), "Blocked: answer in the terminal (Take control).");
  assert.match(promptBlock("working") ?? "", /working/);
  assert.match(promptBlock("unknown") ?? "", /unknown/);
  assert.match(promptBlock(undefined) ?? "", /no agent/);
  const all = (["blocked", "working", "unknown", undefined] as (AgentStatus | undefined)[]).map((s) => promptBlock(s));
  assert.equal(new Set(all).size, 4, "each reason is its own sentence");
});

test("a blocked, unknown, working non-pi, empty or over-cap draft sends nothing", () => {
  type("hello");
  for (const st of ["blocked", "unknown"] as AgentStatus[]) { setTree(agentTree(st)); sendPrompt(S, P); }
  setTree(treeOf("i1", [{ ...node(P, "working", "aaaaaaaa"), agent: "claude" }])); // [M1] only a pi agent takes a message while it works
  sendPrompt(S, P);
  setTree(agentTree("idle"));
  setDraft(S, P, "   \n\t ");
  sendPrompt(S, P);
  setDraft(S, P, "x".repeat(PROMPT_MAX_CHARS + 1));
  sendPrompt(S, P);
  setDraft(S, P, "a\ud800b");
  sendPrompt(S, P);
  setDraft(S, P, "!ls -la"); // would run as a shell command in pi and claude
  sendPrompt(S, P);
  assert.equal(prompts().length, 0);
  setDraft(S, P, "x".repeat(PROMPT_MAX_CHARS));
  sendPrompt(S, P);
  assert.equal(prompts().length, 1);
});

test("terminalMayFocus is false exactly while the slot is set", () => {
  assert.equal(terminalMayFocus(), true);
  openComposer(S, P);
  assert.equal(terminalMayFocus(), false);
  closeComposer();
  assert.equal(terminalMayFocus(), true);
});

test("opening the dialog drops a finished attempt's status (sent, failed), keeps sending and unconfirmed", () => {
  type("hello");
  sendPrompt(S, P);
  result();
  assert.equal(composerState.get().status, "sent");
  openComposer(S, P);
  assert.equal(composerState.get().status, "idle");
  type("again");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  openComposer(S, P);
  assert.equal(composerState.get().status, "unconfirmed");
});

test("resetOnLogout clears drafts, slot, state and the timer", () => {
  type("hello");
  sendPrompt(S, P);
  resetOnLogout();
  assert.equal(composerSlot.get(), undefined);
  assert.deepEqual(composerState.get(), { status: "idle" });
  assert.deepEqual(draftOf(S, P), { text: "", unbound: false });
  mock.timers.tick(PROMPT_TIMEOUT_MS * 2);
  assert.equal(composerState.get().status, "idle", "the timer is gone");
  result(); // a late result of the old login changes nothing
  assert.equal(composerState.get().status, "idle");
});

test("no localStorage and no cookie access", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { get cookie() { touched++; return ""; }, set cookie(_v: string) { touched++; } } });
  try {
    type("hello");
    sendPrompt(S, P);
    result();
    openComposer(S, P);
    resetComposer();
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "document");
  }
  assert.equal(touched, 0);
});

test("a rebound draft carries the re-read flag until the next edit; a draft that was never unbound has none; unbinding again drops it", () => {
  type("my text");
  openComposer(S, P);
  assert.deepEqual(draftOf(S, P), { text: "my text", unbound: false }, "never unbound: no flag");
  setTree(agentTree("idle", "i2", "cccccccc"));
  openComposer(S, P);
  assert.equal(draftOf(S, P).rebound, true);
  openComposer(S, P);
  assert.equal(draftOf(S, P).rebound, true, "reopening again keeps it");
  setDraft(S, P, "my text, fixed");
  assert.deepEqual(draftOf(S, P), { text: "my text, fixed", unbound: false }, "an edit clears it");
  setTree(agentTree("idle", "i3", "dddddddd"));
  openComposer(S, P);
  assert.equal(draftOf(S, P).rebound, true);
  setTree(agentTree("idle", "i4", "eeeeeeee"));
  assert.deepEqual(draftOf(S, P), { text: "my text, fixed", unbound: true }, "unbound again: the unbound note applies, not the flag");
});

test("a successful send clears the draft and with it the flag", () => {
  type("my text");
  setTree(agentTree("idle", "i2", "cccccccc"));
  openComposer(S, P);
  sendPrompt(S, P);
  result();
  assert.deepEqual(draftOf(S, P), { text: "", unbound: false });
});

test("terminalMayFocus is also false while the tab rename field is open, and true again after cancel; the reply dialog still counts", () => {
  setTree({ name: S, instance: "i1", workspaces: [{ workspaceId: "w1", label: "ws", tabs: [{ tabId: "w1:t1", label: "build", paneIds: [] }] }], panes: {} } as unknown as SessionTree);
  assert.equal(terminalMayFocus(), true);
  openRename(S, "w1:t1");
  assert.equal(terminalMayFocus(), false);
  cancelRename();
  assert.equal(terminalMayFocus(), true);
  openComposer(S, P);
  assert.equal(terminalMayFocus(), false);
  closeComposer();
  assert.equal(terminalMayFocus(), true);
});

// ---- the quick-reply chip flight (separate from the draft's) ----
const CHIP = "run the tests";
const chipMsg = (text = CHIP) => ({ t: "pane.prompt", session: S, pane: P, instance: "i1", gen: "aaaaaaaa", text });

test("chip: the state is `sending` BEFORE send() is called, the message carries the chip text byte for byte plus the CURRENT instance and gen; a second tap while sending sends nothing", () => {
  sendQuick(S, P, CHIP);
  assert.deepEqual(seenStates, ["sending"]);
  assert.deepEqual(prompts(), [chipMsg()]);
  assert.deepEqual(composerState.get(), { status: "sending", key: `${S}/${P}`, source: "chip", chip: CHIP });
  sendQuick(S, P, "yes");
  assert.equal(prompts().length, 1);
  setTree(agentTree("done", "i2", "cccccccc"));
  result();
  sendQuick(S, P, "yes");
  assert.deepEqual(prompts()[1], { t: "pane.prompt", session: S, pane: P, instance: "i2", gen: "cccccccc", text: "yes" }, "instance and gen of the tree at tap time");
});

test("chip: the text is sent exactly as stored (no trim, no collapse, no re-normalisation by the client)", () => {
  const odd = "a  b\u00a0c";
  sendQuick(S, P, odd);
  assert.equal((prompts()[0] as { text: string }).text, odd);
});

test("chip: a draft typed before stays byte-identical, still bound, never compared or cleared after delivery; with no draft none is created", () => {
  type("my half-written reply");
  const before = draftOf(S, P);
  sendQuick(S, P, CHIP);
  result();
  assert.deepEqual(composerState.get(), { status: "sent", key: `${S}/${P}`, source: "chip", chip: CHIP });
  assert.deepEqual(draftOf(S, P), before);
  assert.equal(draftOf(S, P).text, "my half-written reply");
  // the draft is the very text of the chip: still not cleared (a chip never compares)
  setDraft(S, P, CHIP);
  sendQuick(S, P, CHIP);
  result();
  assert.equal(draftOf(S, P).text, CHIP);
  // no draft at all: none is created
  resetComposer();
  setTree(agentTree());
  sendQuick(S, P, CHIP);
  result();
  assert.deepEqual(draftOf(S, P), { text: "", unbound: false });
});

test("chip: nothing is sent for blocked, unknown, working non-pi, a pane without an agent, or a text the normaliser refuses", () => {
  for (const st of ["blocked", "unknown"] as AgentStatus[]) { setTree(agentTree(st)); sendQuick(S, P, CHIP); }
  setTree(treeOf("i1", [{ ...node(P, "working", "aaaaaaaa"), agent: "claude" }]));
  sendQuick(S, P, CHIP);
  setTree(treeOf("i1", [node(P, undefined, undefined)]));
  sendQuick(S, P, CHIP);
  setTree(treeOf("i1", []));
  sendQuick(S, P, CHIP);
  setTree(agentTree());
  for (const bad of ["", "   ", "!ls", "a\ud800b", "x".repeat(4001)]) sendQuick(S, P, bad);
  assert.deepEqual(prompts(), []);
  assert.equal(composerState.get().status, "idle");
});

test("chip: works while the draft is UNBOUND", () => {
  type("my text");
  setTree(agentTree("idle", "i2", "cccccccc"));
  assert.equal(draftOf(S, P).unbound, true);
  sendQuick(S, P, CHIP);
  assert.deepEqual(prompts()[0], { t: "pane.prompt", session: S, pane: P, instance: "i2", gen: "cccccccc", text: CHIP });
  assert.equal(draftOf(S, P).unbound, true, "the draft stays unbound, untouched");
});

test("chip: offline -> failed 'Not connected' at once, no timer", () => {
  online = false;
  sendQuick(S, P, CHIP);
  assert.deepEqual(composerState.get(), { status: "failed", reason: "Not connected", key: `${S}/${P}` });
  mock.timers.tick(PROMPT_TIMEOUT_MS * 2);
  assert.equal(composerState.get().status, "failed");
});

test("chip: unconfirmed by error, by a dropped socket and by the 15 s timer (not at 14 999 ms) names the chip", () => {
  const WARN = chipUnconfirmed(CHIP);
  assert.equal(WARN, `Not confirmed: "${CHIP}" may have been delivered. Check the pane before you tap it again.`);
  sendQuick(S, P, CHIP);
  error(REF, "unconfirmed");
  assert.deepEqual(composerState.get(), { status: "unconfirmed", reason: WARN, key: `${S}/${P}`, source: "chip", chip: CHIP });
  resetComposer();
  setTree(agentTree());
  sendQuick(S, P, CHIP);
  setConnection("up"); setConnection("down");
  assert.equal(composerState.get().reason, WARN);
  resetComposer();
  setTree(agentTree());
  sendQuick(S, P, CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS - 1);
  assert.equal(composerState.get().status, "sending");
  mock.timers.tick(1);
  assert.deepEqual([composerState.get().status, composerState.get().source, composerState.get().chip], ["unconfirmed", "chip", CHIP]);
});

test("chip: a late result after unconfirmed -> sent, the draft untouched; nothing is ever resent (not after a reconnect, not by a timer)", () => {
  type("draft");
  sendQuick(S, P, CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  setConnection("up"); setConnection("down"); setConnection("up");
  mock.timers.tick(PROMPT_TIMEOUT_MS * 4);
  assert.equal(prompts().length, 1);
  result();
  assert.deepEqual(composerState.get(), { status: "sent", key: `${S}/${P}`, source: "chip", chip: CHIP });
  assert.equal(draftOf(S, P).text, "draft");
  error(REF, "failed");
  assert.equal(composerState.get().status, "sent", "a late error after the result changes nothing");
});

test("chip: refusals show the existing reasons (and keep the chip source)", () => {
  const table: [ErrorCode, string][] = [
    ["limit", "Too many prompts. Wait a moment."], ["bad_request", "Refused: empty, too long or the agent is not waiting."], ["blocked", "The agent is blocked. Answer in the terminal."],
    ["not_found", "The pane changed, not sent."], ["failed", "Herdr could not take it. Not sent."], ["draft", "The terminal has unsent text or an open dialog. Not sent. Finish it in the terminal first."],
  ];
  for (const [code, reason] of table) {
    resetComposer();
    setTree(agentTree());
    sendQuick(S, P, CHIP);
    error(REF, code);
    assert.deepEqual(composerState.get(), { status: "failed", reason, key: `${S}/${P}`, source: "chip", chip: CHIP }, code);
  }
  resetComposer();
  setTree(agentTree());
  sendQuick(S, P, CHIP);
  error("prompt", "bad_request");
  assert.equal(composerState.get().status, "failed");
});

test("chip: terminalMayFocus is unchanged (false exactly while the dialog is open)", () => {
  assert.equal(terminalMayFocus(), true);
  openComposer(S, P);
  assert.equal(terminalMayFocus(), false);
  sendQuick(S, P, CHIP);
  assert.equal(terminalMayFocus(), false);
  closeComposer();
  assert.equal(terminalMayFocus(), true);
});

test("a draft flight after a chip flight is unaffected (the draft path keeps Send again and its own clear rule)", () => {
  sendQuick(S, P, CHIP);
  result();
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.deepEqual(composerState.get(), { status: "unconfirmed", reason: UNCONFIRMED_TEXT, key: `${S}/${P}` });
  result();
  assert.equal(draftOf(S, P).text, "", "a draft flight clears an unedited draft as before");
});

// ---- review fixes m3 and m4 ----
test("m3: a chip tap is refused while the state of THIS pane is unconfirmed (a late draft result must never be shown as 'Sent: <chip>')", () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  sendQuick(S, P, CHIP);
  assert.equal(prompts().length, 1, "no chip message");
  assert.deepEqual(composerState.get(), { status: "unconfirmed", reason: UNCONFIRMED_TEXT, key: `${S}/${P}` });
  result(); // the late result of the DRAFT
  assert.equal(composerState.get().status, "sent", "the late result belongs to the DRAFT flight");
  assert.equal(composerState.get().source, undefined, "attributed to the draft, never to a chip");
  assert.equal(composerState.get().chip, undefined);
});

test("m3: after the draft is delivered (late result) or resent, chips work again", () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  result();
  assert.equal(composerState.get().status, "sent");
  sendQuick(S, P, CHIP);
  assert.equal(prompts().length, 2, "the chip goes out once the draft flight is resolved");
  assert.equal((prompts()[1] as { text: string }).text, CHIP);
});

test("m3: a chip-sourced unconfirmed state also blocks chips; reopening the dialog (acknowledging 'Check the pane') clears it", () => {
  sendQuick(S, P, CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  sendQuick(S, P, "yes");
  assert.equal(prompts().length, 1);
  openComposer(S, P);
  assert.equal(composerState.get().status, "idle");
  result(); // a late result of the old chip: nothing is awaited any more, nothing is claimed
  assert.equal(composerState.get().status, "idle");
  sendQuick(S, P, "yes");
  assert.equal(prompts().length, 2);
});

test("m3: an unconfirmed state of ANOTHER pane does not block a chip here", () => {
  setTree(treeOf("i1", [node(P, "idle", "aaaaaaaa"), node("w1:p2", "idle", "bbbbbbbb")]));
  sendQuick(S, "w1:p2", CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  sendQuick(S, P, "yes");
  assert.equal(prompts().length, 2);
});

test("m4: a chip is refused until the first settings push has arrived; a dropped socket keeps it available, logout takes it away", () => {
  resetOnLogout();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  wantTree(S);
  setTree(agentTree());
  assert.equal(settingsLoaded.get(), false);
  sendQuick(S, P, CHIP);
  assert.deepEqual(prompts(), []);
  orderOnPush(undefined);
  sendQuick(S, P, CHIP);
  assert.equal(prompts().length, 1);
  result();
  setConnection("up"); setConnection("down"); setConnection("up");
  assert.equal(settingsLoaded.get(), true, "a reconnect keeps the last pushed list available");
  sendQuick(S, P, CHIP);
  assert.equal(prompts().length, 2);
  result();
  resetOnLogout();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  wantTree(S);
  setTree(agentTree());
  sendQuick(S, P, CHIP);
  assert.equal(prompts().length, 2, "after a logout the list is unknown again");
});

// ---- code review item 4: the guard goes both ways ----
test("review 4: while a CHIP of this pane is unconfirmed the main Send does nothing (it would replace the flight and a late chip result would delete the draft)", () => {
  sendQuick(S, P, CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  setDraft(S, P, "my draft"); // (openComposer would clear the chip's doubt: reopening the dialog is the acknowledgement)
  sendPrompt(S, P);
  assert.equal(prompts().length, 1, "no draft message while the chip is in doubt");
  assert.equal(draftOf(S, P).text, "my draft");
  result(); // the late result of the CHIP
  assert.deepEqual(composerState.get(), { status: "sent", key: `${S}/${P}`, source: "chip", chip: CHIP });
  assert.equal(draftOf(S, P).text, "my draft", "the draft is never deleted by a chip's result");
  sendPrompt(S, P);
  assert.equal(prompts().length, 2, "after the chip is resolved the draft can be sent");
});

test("review 4: a chip's doubt on ANOTHER pane does not block this pane's Send; a draft's own unconfirmed keeps its Send again", () => {
  setTree(treeOf("i1", [node(P, "idle", "aaaaaaaa"), node("w1:p2", "idle", "bbbbbbbb")]));
  sendQuick(S, "w1:p2", CHIP);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  type("hello");
  sendPrompt(S, P);
  assert.equal(prompts().length, 2);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.equal(composerState.get().status, "unconfirmed");
  sendPrompt(S, P);
  assert.equal(prompts().length, 3, "Send again after a DRAFT's doubt still works (the owner's explicit choice)");
});

test("[M1] a working pi agent takes a draft and a chip (the message is queued by pi); the gate is the shared promptAllowed", () => {
  type("hello");
  setTree(agentTree("working"));
  sendPrompt(S, P);
  assert.equal(prompts().length, 1);
  assert.equal(composerState.get().status, "sending");
});

test("[lc94-p16] busy (a removal is running): the text stays and the reason says so", () => {
  type("hello");
  sendPrompt(S, P);
  error(REF, "busy");
  assert.deepEqual(composerState.get(), { status: "failed", reason: "Not sent: this agent is being removed from the team. Your text is kept.", key: `${S}/${P}` });
  assert.equal(draftOf(S, P).text, "hello");
});

test("'Answer to <ask id>: ...' carries the ask, so the server can record the decision: only once it speaks work.* [lc98-f1w]", () => {
  sendQuick(S, P, "Answer to 0123abcd: Yes");
  assert.equal("ask" in prompts()[0]!, false, "an older server would refuse the unknown field");
  result();
  applyServerMsg({ t: "work.head", session: S, rev: 1 } as never);
  sendQuick(S, P, "Answer to 0123abcd: Yes");
  assert.equal((prompts()[1] as { ask?: string }).ask, "0123abcd");
  result();
  type("first note\nAnswer to 0123abcd: in my own words");
  sendPrompt(S, P);
  assert.equal((prompts()[2] as { ask?: string }).ask, "0123abcd");
  result();
  type("Answer to 0123abcd: ");
  sendPrompt(S, P);
  assert.equal("ask" in prompts()[3]!, false, "nothing was answered");
});

// ---- [lc115] the draft becomes an assignment -------------------------------------------------------
const ANSWERS = "This draft answers a question. Send it first, or take the answer line out.";

test("[lc115] draftAssignBlock: a blank draft is off without a word, a written one is on; a chip in flight or in doubt does not count", () => {
  for (const text of ["", "  \n "]) assert.deepEqual(draftAssignBlock(text, undefined, { status: "idle" }), { off: true });
  assert.deepEqual(draftAssignBlock("do it", undefined, { status: "idle" }), { off: false });
  assert.deepEqual(draftAssignBlock("x".repeat(PROMPT_MAX_CHARS + 1), undefined, { status: "idle" }), { off: false }, "too long for a message is a reason to assign it");
  for (const status of ["sending", "unconfirmed"] as const) assert.deepEqual(draftAssignBlock("do it", undefined, { status, source: "chip", chip: "go" }), { off: false }, status);
});

test("[lc115] draftAssignBlock: an answer line in either form, indented or still empty, turns it off", () => {
  for (const text of ["Answer to aaaaaaaa: yes", "Answer to db-choice (aaaaaaaa): yes", "do it\n  Answer to aaaaaaaa: yes", "\tAnswer to db-choice (aaaaaaaa): ", "Answer to aaaaaaaa:"]) {
    assert.deepEqual(draftAssignBlock(text, undefined, { status: "idle" }), { off: true, why: ANSWERS }, JSON.stringify(text));
  }
  assert.deepEqual(draftAssignBlock("I will answer to nobody: really", undefined, { status: "idle" }), { off: false });
});

test("[lc115] draftAssignBlock: a picture on its way, a draft being sent or not confirmed", () => {
  for (const kind of ["preparing", "uploading", "waiting"] as const) assert.deepEqual(draftAssignBlock("do it", { kind, text: "" }, { status: "idle" }), { off: true, why: "Wait until the picture is added." }, kind);
  for (const kind of ["added", "error"] as const) assert.deepEqual(draftAssignBlock("do it", { kind, text: "" }, { status: "idle" }), { off: false }, kind);
  assert.deepEqual(draftAssignBlock("do it", undefined, { status: "sending" }), { off: true });
  assert.deepEqual(draftAssignBlock("do it", { kind: "waiting", text: "" }, { status: "unconfirmed" }), { off: true, why: "This text may already have been sent. Check the conversation first." });
});

test("[lc115] clearDraftIf removes only the very same text, and with it its note", () => {
  type("task one");
  noteDraft(S, P, "old note");
  assert.equal(clearDraftIf(S, P, "task"), false);
  assert.equal(draftOf(S, P).text, "task one");
  assert.equal(draftOf(S, P).note, "old note");
  assert.equal(clearDraftIf(S, P, "task one"), true);
  assert.deepEqual(draftOf(S, P), { text: "", unbound: false });
  assert.deepEqual(composerState.get(), { status: "idle" });
});

test("[lc115] the note belongs to the draft: set whatever else is in flight, kept over edits, gone with a blank text", () => {
  type("task one");
  sendPrompt(S, P);
  noteDraft(S, P, "mind this");
  assert.deepEqual([composerState.get().status, draftOf(S, P).note], ["sending", "mind this"]);
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  assert.deepEqual([composerState.get().reason, draftOf(S, P).note], [UNCONFIRMED_TEXT, "mind this"], "neither replaces the other");
  setDraft(S, P, "task one, please");
  assert.equal(draftOf(S, P).note, "mind this");
  setDraft(S, P, "  \n");
  assert.equal(draftOf(S, P).note, undefined);
  setDraft(S, P, "something new");
  assert.equal(draftOf(S, P).note, undefined);
  noteDraft(S, "w1:p9", "no draft there");
  assert.equal(draftOf(S, "w1:p9").note, undefined);
});

test("[lc116] a draft in doubt keeps its warning when a prompt to another pane replaces the flight", () => {
  const Q = "w1:p2";
  const warning = "This text may already have been sent. Check the conversation first.";
  setTree(treeOf("i1", [node(P, "idle", "aaaaaaaa"), node(Q, "idle", "bbbbbbbb")]));
  const toDoubt = (): void => { type("task one"); sendPrompt(S, P); mock.timers.tick(PROMPT_TIMEOUT_MS); };
  for (const [name, other] of [["chip", () => sendQuick(S, Q, "yes")], ["draft", () => { setDraft(S, Q, "two"); sendPrompt(S, Q); }]] as const) {
    resetComposer();
    toDoubt();
    sendPrompt(S, P); // Send again on the same pane replaces nothing that needs keeping
    assert.equal(draftOf(S, P).note, undefined, name);
    mock.timers.tick(PROMPT_TIMEOUT_MS);
    other();
    assert.deepEqual([draftOf(S, P).text, draftOf(S, P).note, draftOf(S, Q).note], ["task one", warning, undefined], name);
  }
  resetComposer();
  type("untouched");
  sendQuick(S, P, "yes");
  mock.timers.tick(PROMPT_TIMEOUT_MS);
  sendQuick(S, Q, "no"); // a chip in doubt is not the draft's
  assert.equal(draftOf(S, P).note, undefined);
});
