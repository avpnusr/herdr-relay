// [lc90 t9] Change a running agent's model: what is sent, which answers count, and the words of every state. Pure and store only, no DOM.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODEL_SWITCH_CODES } from "../../src/shared/protocol.ts";
import { feeds } from "./feedstore.ts";
import { askModel, cancelSwitch, CODE_TEXT, dismissOutcome, dropAsk, modelApplied, setModel, switches, appliedToast, switchLine, switchOf, wantsModelOnOpen, type Target } from "./modelswitch.ts";
import * as store from "./store.ts";
import { threadKey, threads } from "./threadstore.ts";

const T: Target = { session: "s", pane: "p1", instance: "i1", gen: "0123abcd" };
const FROM = { provider: "radius", model: "claude-opus-4-6" };
const TO = { provider: "openai-codex", model: "gpt-6" };
const LISTED = { providers: [{ p: "openai-codex", name: "OpenAI", n: 1 }], models: [{ p: "openai-codex", id: "gpt-6", name: "GPT 6", ctx: 128000 }] };

let sent: any[] = [];
const get = (): any => sent.at(-1);
const answer = (over: object = {}): void => store.applyServerMsg({ t: "model.state", session: "s", pane: "p1", current: FROM, thinking: "low", busy: false, tokens: 180000, ...LISTED, ...over } as never);
const msg = (m: object): void => store.applyServerMsg({ session: "s", pane: "p1", ...m } as never);
const now = () => switchOf(switches.get(), "s", "p1", T.gen);
const fed = () => feeds.get().get("s")?.models?.find((m) => m.pane === "p1");
/** As the drawer calls it: the feed's pending unless a test names one. */
const line = (used: typeof FROM | undefined = FROM, pending?: typeof TO) => switchLine(now(), pending === undefined ? fed()?.pending : { ...pending, at: 1 }, used, "Ada");
/** The room holds the session's feed; `models` is what the last poll said. */
const feed = (models?: object[]): void => { feeds.set(new Map([["s", { session: "s", status: "ok", entries: [], version: "v1", ...(models !== undefined ? { models: models as never } : {}) }]])); };
/** Opens the picker and sends a change; returns its id. */
const change = (when: "now" | "settled" = "now"): string => {
  askModel(T);
  answer();
  setModel(T, TO, when);
  return get().id;
};

beforeEach(() => {
  store.resetOnLogout();
  feed();
  sent = [];
  store.setTransport({ send: (m) => { sent.push(m); return true; } });
});

test("ask: only model.get with the bound pane; nothing is sent until the owner asks", () => {
  assert.equal(sent.length, 0);
  askModel(T);
  assert.deepEqual(sent, [{ t: "model.get", ...T }]);
  assert.equal(now()!.asking, true);
  askModel(T);
  assert.equal(sent.length, 1, "one ask at a time");
});

test("model.state: parsed strictly; a bad row is dropped, a bad shape is a failure, never a guess", () => {
  askModel(T);
  answer({ models: [...LISTED.models, { p: "x", id: "a‮b", name: "bad" }] });
  const info = now()!.info!;
  assert.deepEqual([info.current, info.tokens, info.busy, info.list.models.length], [FROM, 180000, false, 1]);
  for (const bad of [{ current: { provider: "a/b", model: "x" } }, { current: "gpt" }, { tokens: -1 }, { busy: "yes" }, { thinking: "huge" }, { models: 1 }]) {
    store.resetOnLogout();
    store.setTransport({ send: () => true });
    askModel(T);
    answer(bad);
    assert.equal(now()!.info, undefined, JSON.stringify(bad));
    assert.equal(now()!.code, "failed", JSON.stringify(bad));
  }
});

test("an answer for another pane, an answer after the drawer left, and a stale pane generation are ignored", () => {
  askModel(T);
  store.applyServerMsg({ t: "model.state", session: "s", pane: "p2", current: FROM, thinking: "low", busy: false, tokens: null, ...LISTED } as never);
  assert.equal(now()!.info, undefined);
  assert.equal(switches.get().size, 1, "no entry is made up for a pane nobody asked about");
  dropAsk("s", "p1");
  answer();
  assert.equal(now()?.info, undefined, "late");
  askModel(T);
  answer();
  assert.equal(switchOf(switches.get(), "s", "p1", "ffffffff"), undefined, "another agent in the same pane");
  dropAsk("s", "p1");
  assert.equal(now()?.info, undefined, "the list is not kept after the drawer closed");
});

test("set: from = the confirmed current model, the chosen `when`; the target is never current before model.applied", () => {
  const id = change("settled");
  assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(get(), { t: "model.set", ...T, id, from: FROM, to: TO, when: "settled" });
  assert.equal(line()!.state, "requested");
  assert.deepEqual(now()!.info!.current, FROM);
  msg({ t: "model.pending", id, to: TO, when: "settled", at: 5 });
  assert.equal(line()!.state, "pending");
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to gpt-6 after this task.");
  assert.equal(line()!.cancel, true);
  assert.deepEqual(now()!.info!.current, FROM);
  msg({ t: "model.applied", id: "someone-else", current: TO, thinking: "low" });
  assert.equal(line()!.state, "pending");
  msg({ t: "model.applied", id, current: TO, thinking: "medium" });
  assert.equal(line()!.state, "confirmed");
  assert.equal(line()!.text, "Ada now uses gpt-6. Thinking level is now medium.");
  assert.deepEqual(now()!.info!.current, TO);
  assert.deepEqual(modelApplied.get(), { session: "s", pane: "p1", to: TO });
});

test("applied: the feed and the open thread show the new model at once (no home left, no pending left)", () => {
  feeds.set(new Map([["s", { session: "s", status: "ok", entries: [], models: [{ pane: "p1", used: FROM, home: { ...TO, at: 1 } }] }]]));
  threads.set(new Map([[threadKey("s", "p1"), { key: threadKey("s", "p1"), status: "ok", entries: [], more: false, used: FROM, home: { ...TO, at: 1 } }]]));
  const id = change("settled");
  msg({ t: "model.pending", id, to: TO, when: "settled", at: 5 });
  assert.deepEqual(feeds.get().get("s")!.models![0]!.pending, { ...TO, at: 5 }, "the cards know it too");
  msg({ t: "model.applied", id, current: TO, thinking: "low" });
  assert.deepEqual(feeds.get().get("s")!.models, [{ pane: "p1", used: { ...TO, set: true } }]);
  const t = threads.get().get(threadKey("s", "p1"))!;
  assert.deepEqual([t.used, t.home], [{ ...TO, set: true }, undefined], "[w8869] Set until a reply");
});

test("[w8869] the agent's answer about the model a reply already proved leaves it confirmed", () => {
  feed([{ pane: "p1", used: FROM }]);
  const id = change("now");
  msg({ t: "model.failed", op: "set", id, code: "unconfirmed" });
  answer(); // it is still on FROM
  assert.deepEqual(fed()?.used, FROM);
});

test("cancel: sends the pending id (any login's switch), and model.cancelled ends it", () => {
  askModel(T);
  answer({ pending: { id: "other-login", to: TO, when: "settled", at: 1 } });
  assert.equal(line()!.state, "pending", "also after reopening the drawer");
  cancelSwitch(T);
  assert.deepEqual(get(), { t: "model.cancel", ...T, id: "other-login" });
  assert.equal(line()!.cancel, undefined, "not twice");
  msg({ t: "model.cancelled", id: "other-login" });
  assert.equal(line()!.text, "The change was cancelled. Ada stays on Opus 4.6.");
  dismissOutcome("s", "p1");
  assert.equal(line(), undefined);
});

test("cancel refused: the switch stays pending and the reason is said", () => {
  const id = change("settled");
  msg({ t: "model.pending", id, to: TO, when: "settled", at: 5 });
  cancelSwitch(T);
  msg({ t: "model.failed", op: "cancel", id, code: "limit" });
  assert.equal(line()!.state, "pending");
  assert.ok(line()!.text.endsWith("Could not cancel: Asked too often. Try again in a moment."));
  assert.equal(line()!.cancel, true);
});

test("every closed code has its own plain text; a refused change says what the agent stays on", () => {
  assert.deepEqual(Object.keys(CODE_TEXT).sort(), [...MODEL_SWITCH_CODES].sort());
  assert.equal(new Set(Object.values(CODE_TEXT)).size, MODEL_SWITCH_CODES.length);
  for (const code of MODEL_SWITCH_CODES) {
    store.resetOnLogout();
    feed();
    store.setTransport({ send: (m) => { sent.push(m); return true; } });
    const id = change();
    msg({ t: "model.failed", op: "set", id, code });
    const l = line()!;
    assert.ok(l.text.startsWith(CODE_TEXT[code]) || code === "cancelled", `${code}: ${l.text}`);
    assert.equal(l.state === "unknown", code === "unconfirmed" || code === "lost", code);
    const moved = ["unconfirmed", "lost", "gone", "changed", "replaced"].includes(code); // the change was not made, but what the agent is on is not known
    assert.equal(l.text.includes("Ada stays on Opus 4.6."), !moved, `${code}: ${l.text}`);
  }
});

test("unconfirmed: shown as unknown, asked again once, and only the agent's answer decides", () => {
  const id = change();
  const before = sent.length;
  msg({ t: "model.failed", op: "set", id, code: "unconfirmed" });
  assert.deepEqual(sent.slice(before), [{ t: "model.get", ...T }]);
  assert.equal(line()!.state, "unknown");
  answer({ current: TO });
  assert.equal(line()!.state, "confirmed");
  assert.equal(line()!.text, "Checked: Ada uses gpt-6.");
  assert.equal(sent.length, before + 1, "no polling");
});

test("the feed's pending (server memory) shows without an ask, and stops showing once the target is in use", () => {
  assert.equal(line(FROM, TO)!.state, "pending");
  assert.equal(line(FROM, TO)!.text, "Ada uses Opus 4.6. Changes to gpt-6 after this task.");
  assert.equal(line(TO, TO), undefined);
  assert.equal(sent.length, 0);
});

test("offline, a dropped socket and a bad_request end the wait; nothing is claimed", () => {
  store.setTransport({ send: () => false });
  askModel(T);
  assert.equal(now()!.code, "failed");
  store.setTransport({ send: (m) => { sent.push(m); return true; } });
  askModel(T);
  msg({ t: "error", code: "bad_request", ref: "model:s/p1" });
  assert.equal(now()!.code, "failed");
  assert.equal(store.lastError.get(), undefined, "never the page banner");
  change();
  store.setConnection("up");
  store.setConnection("down");
  assert.equal(line()!.state, "unknown");
  store.resetOnLogout();
  assert.equal(switches.get().size, 0);
});

test("a new change replaces a pending one: the old switch's `replaced` does not end the new request", () => {
  const first = change("settled");
  msg({ t: "model.pending", id: first, to: TO, when: "settled", at: 5 });
  askModel(T);
  answer({ pending: { id: first, to: TO, when: "settled", at: 5 } });
  setModel(T, { provider: "radius", model: "claude-sonnet-4-6" }, "settled");
  const second = get().id;
  msg({ t: "model.failed", op: "set", id: first, code: "replaced" });
  assert.equal(line()!.state, "requested");
  msg({ t: "model.pending", id: second, to: { provider: "radius", model: "claude-sonnet-4-6" }, when: "settled", at: 6 });
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to Sonnet 4.6 after this task.");
});

test("leaving the drawer drops a seen confirmation (it would go stale); a failure stays until dismissed", () => {
  const id = change("now");
  msg({ t: "model.applied", id, current: TO, thinking: "low" });
  assert.equal(line()!.state, "confirmed");
  dropAsk("s", "p1");
  assert.equal(line(), undefined);
  const second = change("now");
  msg({ t: "model.failed", op: "set", id: second, code: "no_auth" });
  dropAsk("s", "p1");
  assert.equal(line()!.state, "failed");
});

// ---- [lc90 r2f] the feed is the server's truth for a waiting change -------------------------------------------------------------
const C = { provider: "radius", model: "claude-sonnet-4-6" };
const reconnect = (): void => { store.setConnection("up"); store.setConnection("down"); store.setConnection("up"); };
const waitFor = (to: typeof TO = TO): string => {
  const id = change("settled");
  msg({ t: "model.pending", id, to, when: "settled", at: 5 });
  return id;
};

test("r2f A: pending, socket drop, the feed no longer has it: no line", () => {
  waitFor();
  reconnect();
  assert.equal(line()!.state, "pending", "still recorded by the server");
  assert.equal(line()!.cancel, true);
  feed([{ pane: "p1", used: FROM }]); // the next poll: it failed or was cancelled elsewhere
  assert.equal(line(), undefined);
});

test("r2f C: applied elsewhere, the agent later moves on: the old target never comes back", () => {
  askModel(T);
  answer({ pending: { id: "other-login", to: TO, when: "settled", at: 1 } });
  assert.deepEqual(fed()?.pending, { ...TO, at: 1 }, "model.state reaches the feed too");
  feed([{ pane: "p1", used: TO }]);
  assert.equal(line(TO), undefined);
  feed([{ pane: "p1", used: C }]);
  assert.equal(line(C), undefined);
});

test("r2f: the feed waits for another target: that one shows, without the old id's Cancel", () => {
  waitFor();
  feed([{ pane: "p1", pending: { ...C, at: 9 } }]);
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to Sonnet 4.6 after this task.");
  assert.equal(line()!.cancel, undefined);
});

test("r2f: a name the feed cannot carry shows from the store, and ends with the connection", () => {
  const odd = { provider: "openai-codex", model: "gpt 6 (preview)" };
  askModel(T);
  answer();
  setModel(T, odd, "settled");
  msg({ t: "model.pending", id: get().id, to: odd, when: "settled", at: 5 });
  assert.equal(fed()?.pending, undefined, "the feed would drop it");
  assert.equal(line()!.state, "pending");
  assert.equal(line()!.cancel, true);
  reconnect();
  assert.equal(line(), undefined, "nothing says it still waits");
});

test("r2f 2: a refused second change is said on the waiting line, and the waiting one keeps its mark", () => {
  waitFor();
  askModel(T);
  answer({ pending: { id: "other-login", to: TO, when: "settled", at: 5 } });
  setModel(T, C, "settled");
  msg({ t: "model.failed", op: "set", id: get().id, code: "limit" });
  assert.equal(line()!.state, "pending");
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to gpt-6 after this task. The change to Sonnet 4.6 was not made: Asked too often. Try again in a moment.");
  assert.equal(line()!.cancel, true);
  assert.deepEqual(fed()?.pending, { ...TO, at: 5 });
  assert.equal(line()!.dismiss, true);
  dismissOutcome("s", "p1");
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to gpt-6 after this task.");
});

test("r2f 2: an unclear second change does not claim it was not made", () => {
  waitFor();
  askModel(T);
  answer({ pending: { id: "other-login", to: TO, when: "settled", at: 5 } });
  setModel(T, C, "settled");
  msg({ t: "model.failed", op: "set", id: get().id, code: "unconfirmed" });
  assert.equal(line()!.text, "Ada uses Opus 4.6. Changes to gpt-6 after this task. About the change to Sonnet 4.6: No answer from the agent. Which model it uses is not known.");
});

test("r2f 2: once the waiting change is gone from the feed, the refusal does not claim what the agent stays on", () => {
  waitFor();
  askModel(T);
  answer({ pending: { id: "other-login", to: TO, when: "settled", at: 5 } });
  setModel(T, C, "settled");
  msg({ t: "model.failed", op: "set", id: get().id, code: "limit" });
  feed([{ pane: "p1", used: TO }]); // applied elsewhere
  assert.equal(line(TO)!.text, "Asked too often. Try again in a moment.");
});

test("t14: no toast for the sentence the open drawer of that agent already says", () => {
  const id = change();
  msg({ t: "model.applied", id, current: TO });
  const a = modelApplied.get()!;
  assert.equal(appliedToast(a, "Ada", "p1"), undefined);
  assert.equal(appliedToast(a, "Ada", undefined), "Ada now uses gpt-6.", "drawer closed");
  assert.equal(appliedToast(a, "Ada", "p2"), "Ada now uses gpt-6.", "another agent's drawer");
  dismissOutcome("s", "p1");
  assert.equal(appliedToast(a, "Ada", "p1"), "Ada now uses gpt-6.", "the line says nothing");
});

test("[w8869] an agent that reports its model is not asked when the drawer opens", () => {
  assert.equal(wantsModelOnOpen(undefined, TO, undefined), false);
  const drawer = readFileSync(new URL("./room/AgentDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /wantsModelOnOpen\(modelState, node\?\.reported \?\? thread\.used \?\? fed\?\.used, fed\?\.pending\)/);
});
