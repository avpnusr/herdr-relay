// lc90 t18: the small gaps of the spec audit. Pure and store only; the pictures were looked at by hand.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { feedFrame } from "../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { roomCssSource } from "./csssource.ts";
import { feeds, holdFeed, FEED_POLL_MS } from "./feedstore.ts";
import { droppedNote, statusOf } from "./modelpicker.ts";
import { answeredModel, askForPicker, askModel, dropAsk, switches, switchLine, switchOf, wantsModelOnOpen, type Target } from "./modelswitch.ts";
import * as store from "./store.ts";
import { putTree, rig, setup, teardown } from "./teampolltest.ts";
import { confirmView } from "./team.ts";

const S = "s1", P = "w1:p1", GEN = "0123abcd";
const T: Target = { session: S, pane: P, instance: "inst-1", gen: GEN };
const M = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
const N = { provider: "ollama-cloud", model: "glm-5.3" };
const LISTED = { providers: [{ p: "claude-bridge", name: "Claude Bridge", n: 1 }], models: [{ p: "claude-bridge", id: "claude-sonnet-5-5", name: "Sonnet" }] };
const LIST = store.wireModelList(LISTED)!;
const AT = new Date(2026, 11, 23, 14, 5).getTime();

const tree = (gen: string): void => {
  putTree(S, P, "pi");
  const t = store.trees.get().get(S)!;
  store.trees.set(new Map(store.trees.get()).set(S, { ...t, panes: { ...t.panes, [P]: { ...t.panes[P]!, gen } } }));
};
const apply = (m: object): void => store.applyServerMsg(m as ServerMsg);
const state = (over: object = {}): void => apply({ t: "model.state", session: S, pane: P, current: M, thinking: "low", busy: false, tokens: null, ...LISTED, ...over });
const poll = (models: object[], version: string): void => { mock.timers.tick(FEED_POLL_MS); apply(feedFrame(S, { entries: [], version, models: models as never })); };
const same = (version: string): void => { mock.timers.tick(FEED_POLL_MS); apply(feedFrame(S, { same: true, version })); };
const used = () => feeds.get().get(S)?.models?.find((m) => m.pane === P)?.used;
const gets = () => rig.sent.filter((m) => m.t === "model.get").length;

beforeEach(() => { setup(); tree(GEN); });
afterEach(teardown);

test("1: a fresh list says when it was read and offers Refresh; a list without a time (the running agent's own) does not", () => {
  const say = statusOf({ phase: "ok", list: LIST, at: AT }, AT);
  assert.deepEqual(say, { text: "List from 14:05.", action: "Refresh", refresh: true });
  assert.equal(statusOf({ phase: "ok", list: LIST }, AT), undefined);
  assert.deepEqual(statusOf({ phase: "ok", list: LIST, at: AT, refused: true }, AT), { text: "List from 14:05. Refresh works once every 30 seconds.", action: "Refresh", refresh: true });
});

test("1: a Refresh answered with the same list time was refused; a newer time or a plain ask was not", () => {
  const answer = (at: number, over: object = {}) => apply({ t: "models.list", state: "ok", at, ...LISTED, ...over });
  const refused = () => store.modelsState.get()!.refused;
  store.requestModels(); answer(AT);
  store.requestModels(true); answer(AT);
  assert.equal(refused(), true);
  store.requestModels(true); answer(AT + 40_000);
  assert.equal(refused(), undefined);
  store.requestModels(); answer(AT + 40_000);
  assert.equal(refused(), undefined, "a plain ask gets the cached list");
  store.requestModels(true); answer(AT + 40_000, { stale: true });
  assert.equal(refused(), undefined, "a failed refresh is not a refusal");
});

test("2: cut rows are counted, the server's and the client's, and said", () => {
  assert.equal(droppedNote(undefined), undefined);
  assert.equal(droppedNote(1), "1 entry could not be shown.");
  assert.equal(droppedNote(3), "3 entries could not be shown.");
  const wire = { ...LISTED, models: [...LISTED.models, { p: "x", id: "a‮b", name: "bad" }], dropped: 2 };
  assert.equal(store.wireModelList(wire)!.dropped, 3);
  for (const dropped of [-1, 1.5, "2", null]) assert.equal(store.wireModelList({ ...LISTED, dropped })!.dropped, undefined, String(dropped));
  apply({ t: "models.list", state: "ok", at: AT, ...LISTED, dropped: 2 });
  assert.equal(store.modelsState.get()!.list!.dropped, 2);
  askModel(T); state({ dropped: 4 });
  assert.equal(switchOf(switches.get(), S, P, GEN)!.info!.list.dropped, 4);
  assert.match(readFileSync(new URL("ModelPicker.tsx", import.meta.url), "utf8"), /droppedNote\(list\?\.dropped\)/);
});

test("3: ask on open only when nothing is confirmed, or a waiting change has no id here", () => {
  const waiting = { ...N, at: 1 };
  assert.equal(wantsModelOnOpen(undefined, undefined, undefined), true);
  assert.equal(wantsModelOnOpen(undefined, M, undefined), false);
  assert.equal(wantsModelOnOpen(undefined, M, waiting), true);
  assert.equal(wantsModelOnOpen(undefined, N, waiting), false, "already on it");
  assert.equal(wantsModelOnOpen({ target: T, pending: { id: "a", to: N } }, M, waiting), false, "Cancel is there");
});

test("3: an answer alone writes nothing into the feed: only the open drawer remembers it", () => {
  holdFeed(S);
  poll([], "v1");
  askModel(T); state();
  assert.equal(used(), undefined);
  const drawer = readFileSync(new URL("room/AgentDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /if \(said\.current\.key !== agentKey\) said\.current = \{ key: agentKey \};/);
  assert.match(drawer, /recorded\?\.used \?\? \(said\.current\.used !== undefined/);
  assert.match(drawer, /answeredModel\(modelState\)/);
});

test("3: what the agent last said it uses: its list, an applied change, or the model a refused change names", () => {
  assert.equal(answeredModel(undefined), undefined);
  assert.equal(answeredModel({ target: T }), undefined);
  assert.deepEqual(answeredModel({ target: T, outcome: { kind: "applied", to: N } }), N);
  assert.deepEqual(answeredModel({ target: T, outcome: { kind: "failed", code: "changed", stays: M, now: N } }), N);
  assert.equal(answeredModel({ target: T, outcome: { kind: "failed", code: "changed", stays: M } }), undefined);
  askModel(T); state();
  assert.deepEqual(answeredModel(switchOf(switches.get(), S, P, GEN)), M);
});

test("3: Cancel is back after a reload: the answer brings the id of the waiting change", () => {
  holdFeed(S);
  poll([{ pane: P, used: M, pending: { ...N, at: 1 } }], "v1");
  askModel(T); state({ pending: { id: "held", to: N, when: "settled", at: 1 } });
  assert.equal(switchLine(switchOf(switches.get(), S, P, GEN), { ...N, at: 1 }, M, "Ada")!.cancel, true);
});

test("3: a failed ask confirms nothing; the picker does not ask again within a second of an answer or a failure", () => {
  holdFeed(S);
  poll([], "v1");
  let now = Date.now();
  mock.method(Date, "now", () => now);
  askModel(T); apply({ t: "model.failed", session: S, pane: P, op: "get", code: "not_loaded" });
  assert.equal(used(), undefined);
  assert.equal(switchLine(switchOf(switches.get(), S, P, GEN), undefined, undefined, "Ada"), undefined);
  askForPicker(T);
  assert.equal(gets(), 1, "a second get would only be refused and hide why the first one failed");
  now += 5000;
  askForPicker(T); state();
  assert.equal(gets(), 2);
  askForPicker(T);
  assert.equal(gets(), 2, "the server takes one model.get a second");
  dropAsk(S, P); askForPicker(T);
  assert.equal(gets(), 3, "nothing left to show: ask");
  mock.restoreAll();
});

test("3: a refused ask (too often) is never reused: Change asks again at once", () => {
  askModel(T); apply({ t: "model.failed", session: S, pane: P, op: "get", code: "limit" });
  askForPicker(T);
  assert.equal(gets(), 2, "'asked too often' says nothing about the agent");
});

test("3: the drawer asks once per agent, when the thread and the feed have answered", () => {
  const drawer = readFileSync(new URL("room/AgentDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /thread\.status !== "loading" && feed !== undefined && feed\.status !== "loading"/);
  assert.match(drawer, /if \(!ready \|\| asked\.current === key\) return;\n\s*asked\.current = key;\n\s*if \(wantsModelOnOpen\(/);
  assert.match(drawer, /askForPicker\(target\)/);
});

test("5: the confirm step names the role as the form and the cards do", () => {
  const view = confirmView(["backend"], { backend: "a/b" }, []);
  assert.ok(view.lines.some((l) => l.startsWith("Backend developer: ")), JSON.stringify(view.lines));
});

test("6: on a phone the drawer's avatar keeps off the Back button", () => {
  assert.match(roomCssSource(), /@media \(max-width: 719px\) \{ \.r-drawer \.r-dh \.r-av \{ margin-left: 0; \} \}/);
});
