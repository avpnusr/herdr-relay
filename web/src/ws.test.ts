// Node tests for the WebSocket client: fake sockets and timers, no network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { connect, isReplayable } from "./ws.ts";
import type { ClientMsg, ServerMsg } from "../../src/shared/protocol.ts";

class FakeWS {
  static instances: FakeWS[] = [];
  url: string;
  sent: string[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  constructor(url: string) { this.url = url; FakeWS.instances.push(this); }
  send(data: string): void { this.sent.push(data); }
  close(): void { this.onclose?.(); }
  open(): void { this.onopen?.(); }
  msg(m: unknown): void { this.onmessage?.({ data: typeof m === "string" ? m : JSON.stringify(m) }); }
  drop(): void { this.onclose?.(); }
}
beforeEach(() => { FakeWS.instances = []; });

interface TimerEntry { fn: () => void; ms: number }
function env(extra: Partial<Parameters<typeof connect>[0]> = {}) {
  const timers: TimerEntry[] = [];
  const msgs: ServerMsg[] = [];
  const states: string[] = [];
  const opts: Parameters<typeof connect>[0] = {
    url: "ws://test/ws",
    onMsg: (m) => msgs.push(m),
    onState: (s) => states.push(s),
    WebSocketCtor: FakeWS as unknown as typeof WebSocket,
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t as TimerEntry); if (i >= 0) timers.splice(i, 1); },
    random: () => 0,
    ...extra,
  };
  return { timers, msgs, states, opts };
}

test("ws replays list, settings and tree subscriptions after reconnect but not term.open/term.control", () => {
  const replay: ClientMsg[] = [
    { t: "list.sub" },
    { t: "settings.sub" },
    { t: "usage.sub" },
    { t: "activity.sub" },
    { t: "settings.set", key: "palette", value: "graphite" },
    { t: "tree.sub", session: "default" },
    { t: "term.open", sid: 1, session: "default", pane: "w1:p1", instance: "i1" },
    { t: "term.control", sid: 1 },
    { t: "term.input", sid: 1, lease: 1, data: "rm -rf /\r" },
    { t: "session.stop", name: "default", typedName: "default" },
  ];
  const e = env({ replay: () => replay });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((s) => JSON.parse(s)), [{ t: "list.sub" }, { t: "settings.sub" }, { t: "usage.sub" }, { t: "activity.sub" }, { t: "tree.sub", session: "default" }]); // a settings.set is never replayed
  FakeWS.instances[0].drop();
  assert.equal(e.timers.length, 1);
  e.timers[0].fn();
  FakeWS.instances[1].open();
  assert.deepEqual(FakeWS.instances[1].sent.map((s) => JSON.parse(s).t), ["list.sub", "settings.sub", "usage.sub", "activity.sub", "tree.sub"]);
});

test("ws replays push.sub and view after a reconnect, in the order given", () => {
  const replay: ClientMsg[] = [
    { t: "list.sub" },
    { t: "push.sub", endpoint: "https://fcm.googleapis.com/fcm/send/x" },
    { t: "view", session: "s", tab: "w1:t1" },
    { t: "push.add", endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "p", auth: "a" }, // a state change is never replayed
    { t: "push.test", endpoint: "https://fcm.googleapis.com/fcm/send/x" },
  ];
  const e = env({ replay: () => replay });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((s) => JSON.parse(s).t), ["list.sub", "push.sub", "view"]);
  FakeWS.instances[0].drop();
  e.timers[0].fn();
  FakeWS.instances[1].open();
  assert.deepEqual(FakeWS.instances[1].sent.map((s) => JSON.parse(s).t), ["list.sub", "push.sub", "view"]);
});

test("a pane.prompt is never replayed after a reconnect", () => {
  const prompt: ClientMsg = { t: "pane.prompt", session: "s", pane: "w1:p1", instance: "i1", gen: "aaaaaaaa", text: "hello" };
  assert.equal(isReplayable(prompt), false);
  const e = env({ replay: () => [{ t: "list.sub" }, prompt] });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((s) => JSON.parse(s).t), ["list.sub"]);
  FakeWS.instances[0].drop();
  e.timers[0].fn();
  FakeWS.instances[1].open();
  assert.deepEqual(FakeWS.instances[1].sent.map((s) => JSON.parse(s).t), ["list.sub"]);
});

test("a tab.rename is never replayed after a reconnect", () => {
  const rename: ClientMsg = { t: "tab.rename", session: "s", tab: "w1:t1", instance: "i1", label: "x" };
  assert.equal(isReplayable(rename), false);
  const e = env({ replay: () => [{ t: "list.sub" }, rename] });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((s) => JSON.parse(s).t), ["list.sub"]);
});

test("ws drops sends while offline and queues nothing for the next connection", () => {
  const e = env();
  const c = connect(e.opts);
  assert.equal(c.send({ t: "term.input", sid: 1, lease: 1, data: "x" }), false); // not open yet
  FakeWS.instances[0].open();
  assert.equal(c.send({ t: "term.input", sid: 1, lease: 1, data: "y" }), true);
  FakeWS.instances[0].drop();
  assert.equal(c.send({ t: "term.input", sid: 1, lease: 1, data: "z" }), false);
  e.timers[0].fn();
  FakeWS.instances[1].open();
  assert.deepEqual(FakeWS.instances[1].sent, []);
});

test("ws reports state, parses messages and ignores garbage", () => {
  const e = env();
  connect(e.opts);
  const s = FakeWS.instances[0];
  s.open();
  s.msg({ t: "list", sessions: [] });
  s.msg("not json");
  s.msg("[1]");
  assert.deepEqual(e.msgs, [{ t: "list", sessions: [] }]);
  assert.deepEqual(e.states, ["connecting", "open"]);
});

test("ws backs off exponentially with a cap and resets after open", () => {
  const e = env();
  connect(e.opts);
  FakeWS.instances[0].drop();
  assert.equal(e.timers[0].ms, 250); // 500 ms base, random()=0 halves it
  e.timers.pop()!.fn();
  FakeWS.instances[1].drop();
  assert.equal(e.timers[0].ms, 500);
  e.timers.pop()!.fn();
  FakeWS.instances[2].open();
  FakeWS.instances[2].drop();
  assert.equal(e.timers[0].ms, 250);
});

test("ws close stops reconnecting; reconnect() starts a fresh socket at once", () => {
  const e = env();
  const c = connect(e.opts);
  FakeWS.instances[0].open();
  c.reconnect();
  assert.equal(FakeWS.instances.length, 2);
  c.close();
  FakeWS.instances[1].drop();
  assert.equal(e.timers.length, 0);
  assert.equal(e.states.at(-1), "closed");
});

test("team.catalog is never replayed after a reconnect", () => {
  const msg: ClientMsg = { t: "team.catalog" };
  assert.equal(isReplayable(msg), false);
  const e = env({ replay: () => [{ t: "list.sub" }, msg] });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((x) => JSON.parse(x).t), ["list.sub"]);
});

test("only ideas.sub is replayed; ideas.unsub, add, set and drop never are", () => {
  const sub: ClientMsg = { t: "ideas.sub", session: "s" };
  const never: ClientMsg[] = [{ t: "ideas.unsub", session: "s" }, { t: "ideas.add", session: "s", kind: "idea", text: "x" }, { t: "ideas.set", session: "s", id: "aaaaaaaa", status: "done" }, { t: "ideas.drop", session: "s", id: "aaaaaaaa" }];
  assert.equal(isReplayable(sub), true);
  for (const m of never) assert.equal(isReplayable(m), false, m.t);
  const e = env({ replay: () => [{ t: "list.sub" }, sub, ...never] });
  connect(e.opts);
  FakeWS.instances[0].open();
  assert.deepEqual(FakeWS.instances[0].sent.map((s) => JSON.parse(s).t), ["list.sub", "ideas.sub"]);
});

test("activity.sub is replayed after a reconnect; activity.list never is", () => {
  assert.equal(isReplayable({ t: "activity.sub" }), true);
  assert.equal(isReplayable({ t: "activity.list" }), false);
});

test("containers.status is NOT replayed by the socket: the Shell asks again itself once the connection is up (nothing is sent before it is)", () => {
  assert.equal(isReplayable({ t: "containers.status" }), false);
});

test("queue.get is NOT replayed by the socket: the loop asks again itself once the connection is up", () => {
  assert.equal(isReplayable({ t: "queue.get", session: "a" }), false);
});
