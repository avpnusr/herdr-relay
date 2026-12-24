// [lc90-t5b] the server's client for a running agent's model-switch socket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { linkPath, createModelLink, type ModelSetEvent } from "./modellink.ts";
import { linkPath as extensionLinkPath } from "../../deploy/model-switch/model-switch.ts";
import type { LinkRequest } from "../shared/modellink.ts";
import type { ModelGate } from "./hub.ts";
import type { ModelSwitchCode } from "../shared/protocol.ts";

const S = "webui-test-1", P = "w1:p1", I = "inst-1", GEN = "0123abcd";
const SESSION_PATH = "/home/u/.pi/agent/sessions/s1.jsonl";
const LINK = "0123456789abcdef0123456789abcdef";
const REF = { provider: "LocalAI", model: "llama-3" };
const TO = { provider: "claude-bridge", model: "claude-opus-5-5" };

const stateLine = (over: Record<string, unknown> = {}): string => JSON.stringify({
  t: "state", link: LINK, session: SESSION_PATH, current: REF, thinking: "off", busy: false, tokens: 42,
  providers: [{ p: "LocalAI", name: "LocalAI", n: 1 }],
  models: [{ p: "LocalAI", id: "llama-3", name: "Llama 3" }], ...over,
});

interface AgentOpts {
  onLine?: (req: LinkRequest, socket: Socket, raw: string, ctx: { requests: LinkRequest[]; sockets: Set<Socket> }) => void;
  rawLine?: (raw: string, socket: Socket) => boolean; // return true = custom answer handled
  silent?: boolean;
}
async function fakeAgent(o: AgentOpts = {}) {
  const base = realpathSync(tmpDir("modellink-"));
  const dir = join(base, "agent-links");
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = linkPath(dir, S, P);
  const requests: LinkRequest[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((sock) => {
    sockets.add(sock);
    let buf = "";
    sock.on("close", () => sockets.delete(sock));
    sock.on("data", (c) => {
      buf += c.toString("utf8");
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl < 0) break;
        const raw = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (o.rawLine?.(raw, sock)) continue;
        if (o.silent) continue;
        let req: LinkRequest;
        try { req = JSON.parse(raw); } catch { continue; }
        requests.push(req);
        if (o.onLine !== undefined) { o.onLine(req, sock, raw, { requests, sockets }); continue; }
        if (req.t === "get") sock.write(stateLine() + "\n");
        else if (req.t === "set") {
          if (req.when === "settled") sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n");
          else sock.write(JSON.stringify({ t: "applied", id: req.id, current: req.to, thinking: "medium" }) + "\n");
        }
      }
    });
  });
  await new Promise<void>((res, rej) => { server.on("error", rej); server.listen(path, res); });
  try { chmodSync(path, 0o600); } catch { /* best effort */ }
  const cleanup = async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((res) => server.close(() => res()));
    rmSync(base, { recursive: true, force: true });
  };
  return { base, dir, path, requests, sockets, server, cleanup };
}

const hubFor = (over: { gate?: (gen: string) => ModelGate; sessionPath?: string | undefined } = {}) => ({
  modelGate: (_s: string, _p: string, _i: string, gen: string): ModelGate => over.gate ? over.gate(gen) : (gen === GEN ? { ok: true } : { ok: false, code: "gone" }),
  agentSessionPath: (): string | undefined => "sessionPath" in over ? over.sessionPath : SESSION_PATH,
});

test("[lc90-t5b] linkPath matches the extension formula", () => {
  for (const [dir, s, p] of [["/tmp/x/agent-links", "s1", "w1:p1"], ["/a b", "herdr-relay", "w9:p2"], ["/z", "", ""]] as const) {
    assert.equal(linkPath(dir, s, p), extensionLinkPath(dir, s, p), "the server and the extension derive the same socket path");
  }
  assert.equal(linkPath("/tmp/x/agent-links", "s1", "w1:p1"), "/tmp/x/agent-links/67bec67cb9a20856.sock");
});

test("[lc90-t5b] binding: wrong gen, symlink, foreign file, unsafe dir and wrong session path refuse before sending", async () => {
  const a = await fakeAgent();
  try {
    const svc = (o: Partial<Parameters<typeof createModelLink>[0]> = {}) => createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100, ...o });
    const target = { session: S, pane: P, instance: I, gen: GEN };
    // positive control
    const good = await svc({}).get("fp", target);
    assert.equal(good.ok, true);
    a.requests.length = 0;

    assert.deepEqual(await svc({}).get("fp", { ...target, gen: "deadbeef" }), { ok: false, code: "gone" }, "wrong gen refuses before touching the socket");
    assert.equal(a.requests.length, 0);

    // directory group/world bits
    chmodSync(a.dir, 0o750);
    assert.deepEqual(await svc({}).get("fp", target), { ok: false, code: "not_loaded" }, "group-readable dir refused");
    chmodSync(a.dir, 0o700);

    // a symlink at the socket path
    const realPath = a.path;
    // swap socket path for a symlink to a regular file
    writeFileSync(join(a.base, "file"), "x");
    await new Promise<void>((res) => a.server.close(() => res()));
    symlinkSync(join(a.base, "file"), realPath);
    assert.deepEqual(await svc({}).get("fp", target), { ok: false, code: "not_loaded" }, "symlink refused");
    rmSync(realPath, { force: true });

    // a foreign regular file
    writeFileSync(realPath, "not a socket");
    assert.deepEqual(await svc({}).get("fp", target), { ok: false, code: "not_loaded" }, "regular file refused");
  } finally { await a.cleanup(); }
});

test("[lc90-t5b] get parses a state strictly, adds the top-level dropped to list.dropped, and refuses a wrong session", async () => {
  const a = await fakeAgent({
    onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine({ models: [{ p: "LocalAI", id: "llama-3", name: "Llama 3" }, { p: "LocalAI", id: "x", name: "" }], dropped: 2 }) + "\n");
    },
  });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    const r = await svc.get("fp", { session: S, pane: P, instance: I, gen: GEN });
    assert.ok(r.ok);
    assert.equal(r.state.list.dropped, 3, "1 invalid row from the parser + 2 cut by the extension");
    assert.deepEqual(r.state.current, REF);
    const wrong = createModelLink({ hub: hubFor({ sessionPath: "/other.jsonl" }), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    assert.deepEqual(await wrong.get("fp", { session: S, pane: P, instance: I, gen: GEN }), { ok: false, code: "not_loaded" }, "a different session path is not loaded");
    const missing = createModelLink({ hub: hubFor({ sessionPath: undefined }), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    assert.deepEqual(await missing.get("fp", { session: S, pane: P, instance: I, gen: GEN }), { ok: false, code: "not_loaded" }, "a missing session path is not loaded");
    // a set against a wrong session path sends get but never set
    const setEvents: ModelSetEvent[] = [];
    await wrong.set({ session: S, pane: P, instance: I, gen: GEN, id: "r1", from: REF, to: TO, when: "now" }, { fp: "fp", onEvent: (e) => setEvents.push(e) });
    assert.deepEqual(setEvents, [{ kind: "failed", id: "r1", code: "not_loaded" }]);
    assert.equal(a.requests.filter((r) => r.t === "set").length, 0, "nothing sent after a wrong session path");
  } finally { await a.cleanup(); }
});

test("[lc90-t5b] hostile, oversized and silent answers fail safely; timeout get = failed", async () => {
  const a = await fakeAgent({ onLine: (req, sock) => {
    if (req.t === "get") sock.write('{"t":"state","evil":1}\n');
  } });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 1000, getTimeoutMs: 60, setTimeoutMs: 60 });
    const target = { session: S, pane: P, instance: I, gen: GEN };
    assert.deepEqual(await svc.get("fp", target), { ok: false, code: "failed" }, "a hostile line fails");
  } finally { await a.cleanup(); }
  const over = await fakeAgent({ rawLine: (_raw, sock) => { sock.write("x".repeat(600 * 1024)); return true; } });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: over.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    assert.deepEqual(await svc.get("fp", { session: S, pane: P, instance: I, gen: GEN }), { ok: false, code: "failed" }, "an oversized line fails");
  } finally { await over.cleanup(); }
  const silent = await fakeAgent({ silent: true });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: silent.dir, now: () => 1000, getTimeoutMs: 40, setTimeoutMs: 40 });
    assert.deepEqual(await svc.get("fp", { session: S, pane: P, instance: I, gen: GEN }), { ok: false, code: "failed" }, "get timeout");
    const events: ModelSetEvent[] = [];
    await svc.set({ session: S, pane: P, instance: I, gen: GEN, id: "r1", from: REF, to: TO, when: "now" }, { fp: "fp", onEvent: (e) => events.push(e) });
    assert.deepEqual(events, [{ kind: "failed", id: "r1", code: "failed" }], "a set with no state answer stays in the get stage = failed");
  } finally { await silent.cleanup(); }
  const silentSet = await fakeAgent({ onLine: (req, sock) => { if (req.t === "get") sock.write(stateLine() + "\n"); } });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: silentSet.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 40 });
    const events: ModelSetEvent[] = [];
    await svc.set({ session: S, pane: P, instance: I, gen: GEN, id: "r1", from: REF, to: TO, when: "now" }, { fp: "fp", onEvent: (e) => events.push(e) });
    assert.deepEqual(events, [{ kind: "failed", id: "r1", code: "unconfirmed" }], "a set with no answer after the state is unconfirmed");
    assert.equal(silentSet.requests.some((r) => r.t === "set"), true, "the set was sent");
  } finally { await silentSet.cleanup(); }
});

test("[lc90-t5b] set now applies; settled holds the connection, pending is visible to any login, close = lost", async () => {
  const a = await fakeAgent({
    onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine() + "\n");
      else if (req.t === "set") {
        assert.equal(req.link, LINK, "set carries the link from get");
        if (req.when === "now") sock.write(JSON.stringify({ t: "applied", id: req.id, current: req.to, thinking: "medium" }) + "\n");
        else sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n");
      }
    },
  });
  try {
    let now = 5000;
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => now, getTimeoutMs: 100, setTimeoutMs: 100 });
    const target = { session: S, pane: P, instance: I, gen: GEN };
    const nowEvents: ModelSetEvent[] = [];
    await svc.set({ ...target, id: "r1", from: REF, to: TO, when: "now" }, { fp: "fp", onEvent: (e) => nowEvents.push(e) });
    assert.equal(nowEvents.length, 1);
    assert.equal(nowEvents[0]!.kind, "applied");
    assert.equal(svc.pendingOf(S, P), undefined);

    const events: ModelSetEvent[] = [];
    const done = svc.set({ ...target, id: "r2", from: REF, to: TO, when: "settled" }, { fp: "login-a", onEvent: (e) => events.push(e) });
    // wait for pending
    const end = Date.now() + 1000;
    while (events.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.equal(events[0]!.kind, "pending");
    assert.deepEqual(svc.pendingOf(S, P), { provider: TO.provider, model: TO.model, at: 5000 });
    const got = await svc.get("login-a", target);
    assert.ok(got.ok);
    assert.deepEqual(got.pending, { id: "r2", to: TO, when: "settled", at: 5000 }, "same login sees its pending");
    const other = await svc.get("login-b", target);
    assert.ok(other.ok);
    assert.deepEqual(other.pending, { id: "r2", to: TO, when: "settled", at: 5000 }, "another login sees the pending switch");
    // close the agent side -> lost and pending cleared
    for (const s of a.sockets) s.destroy();
    await done;
    assert.equal(events.at(-1)!.kind, "failed");
    assert.equal((events.at(-1) as Extract<ModelSetEvent, { kind: "failed" }>).code, "lost");
    assert.equal(svc.pendingOf(S, P), undefined, "cleared on lost");
    now = 6000;
  } finally { await a.cleanup(); }
});

test("[lc90-t5b] a pending settled switch that later applies clears pending and reports applied", async () => {
  const held: Array<Socket> = [];
  const a = await fakeAgent({
    onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine() + "\n");
      else if (req.t === "set") { held.push(sock); sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n"); }
    },
  });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 7000, getTimeoutMs: 100, setTimeoutMs: 100 });
    const events: ModelSetEvent[] = [];
    const done = svc.set({ session: S, pane: P, instance: I, gen: GEN, id: "r1", from: REF, to: TO, when: "settled" }, { fp: "fp", onEvent: (e) => events.push(e) });
    const end = Date.now() + 1000;
    while (events.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.equal(events[0]!.kind, "pending");
    assert.deepEqual(svc.pendingOf(S, P), { provider: TO.provider, model: TO.model, at: 7000 });
    held[0]!.write(JSON.stringify({ t: "applied", id: "r1", current: TO, thinking: "high" }) + "\n");
    await done;
    assert.deepEqual(events[1], { kind: "applied", id: "r1", current: TO, thinking: "high" });
    assert.equal(svc.pendingOf(S, P), undefined, "cleared on applied");
  } finally { await a.cleanup(); }
});

test("[lc90-t5f] login B gets and cancels a pending switch; login A hears cancelled", async () => {
  const pendingSockets = new Set<Socket>();
  const a = await fakeAgent({
    onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine() + "\n");
      else if (req.t === "set") { pendingSockets.add(sock); sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n"); }
      else if (req.t === "cancel") {
        const failed = JSON.stringify({ t: "failed", id: req.id, code: "cancelled", current: REF }) + "\n";
        for (const s of pendingSockets) s.write(failed);
        sock.write(failed);
      }
    },
  });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 8000, getTimeoutMs: 100, setTimeoutMs: 100 });
    const target = { session: S, pane: P, instance: I, gen: GEN };
    const events: ModelSetEvent[] = [];
    const done = svc.set({ ...target, id: "r1", from: REF, to: TO, when: "settled" }, { fp: "login-a", onEvent: (e) => events.push(e) });
    const end = Date.now() + 1000;
    while (events.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.equal(events[0]!.kind, "pending");
    const seen = await svc.get("login-b", target);
    assert.ok(seen.ok);
    assert.deepEqual(seen.pending, { id: "r1", to: TO, when: "settled", at: 8000 });
    assert.equal(await svc.cancel({ ...target, id: "r1" }, "login-b"), "cancelled");
    await done;
    assert.deepEqual(events.at(-1), { kind: "failed", id: "r1", code: "cancelled", current: REF });
    assert.equal(svc.pendingOf(S, P), undefined);
  } finally { await a.cleanup(); }
});

test("[lc90-t5f] after set was written unclear ends are unconfirmed; pending close is lost; mismatched applied is unconfirmed with current", async () => {
  const target = { session: S, pane: P, instance: I, gen: GEN };
  const run = async (setup: (req: { t: string; id?: string }, sock: Socket) => void, when: "now" | "settled" = "now") => {
    const a = await fakeAgent({ onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine() + "\n");
      else setup(req, sock);
    } });
    try {
      const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 9000, getTimeoutMs: 60, setTimeoutMs: 60 });
      const events: ModelSetEvent[] = [];
      await svc.set({ ...target, id: "r1", from: REF, to: TO, when }, { fp: "fp", onEvent: (e) => events.push(e) });
      return events;
    } finally { await a.cleanup(); }
  };
  // close after set written but before answer
  assert.deepEqual(await run((_req, sock) => sock.destroy()), [{ kind: "failed", id: "r1", code: "unconfirmed" }]);
  // unreadable line after set
  assert.deepEqual(await run((_req, sock) => sock.write("not json\n")), [{ kind: "failed", id: "r1", code: "unconfirmed" }]);
  // wrong id in applied
  assert.deepEqual(await run((req, sock) => sock.write(JSON.stringify({ t: "applied", id: "other", current: TO, thinking: "off" }) + "\n")), [{ kind: "failed", id: "r1", code: "unconfirmed" }]);
  // wrong type after set
  assert.deepEqual(await run((_req, sock) => sock.write(stateLine() + "\n")), [{ kind: "failed", id: "r1", code: "unconfirmed" }]);
  // applied with a different current
  assert.deepEqual(await run((req, sock) => sock.write(JSON.stringify({ t: "applied", id: req.id, current: REF, thinking: "off" }) + "\n")), [{ kind: "failed", id: "r1", code: "unconfirmed", current: REF }]);
  // a valid failed answer keeps its own code and current
  assert.deepEqual(await run((req, sock) => sock.write(JSON.stringify({ t: "failed", id: req.id, code: "changed", current: REF }) + "\n")), [{ kind: "failed", id: "r1", code: "changed", current: REF }]);
  // pending connection close stays lost
  const closed: ModelSetEvent[] = await run((req, sock) => {
    sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n");
    setTimeout(() => sock.destroy(), 5);
  }, "settled");
  assert.deepEqual(closed.at(-1), { kind: "failed", id: "r1", code: "lost" });
});

test("[lc90-t5b] 33rd pending settled set is refused with limit; cancel uses get's link and cancels", async () => {
  const pendingSockets = new Set<Socket>();
  const a = await fakeAgent({
    onLine: (req, sock) => {
      if (req.t === "get") sock.write(stateLine() + "\n");
      else if (req.t === "set") {
        pendingSockets.add(sock);
        sock.write(JSON.stringify({ t: "pending", id: req.id }) + "\n");
      } else if (req.t === "cancel") {
        const failed = JSON.stringify({ t: "failed", id: req.id, code: "cancelled", current: REF }) + "\n";
        for (const s of pendingSockets) s.write(failed);
        sock.write(failed);
      }
    },
  });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    const target = { session: S, pane: P, instance: I, gen: GEN };
    const finals: Promise<void>[] = [];
    for (let i = 0; i < 32; i++) {
      finals.push(svc.set({ ...target, id: `r${i}`, from: REF, to: TO, when: "settled" }, { fp: "fp", onEvent: () => {} }));
    }
    // wait until all 32 pending connections are open
    const end = Date.now() + 2000;
    while (pendingSockets.size < 32 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.equal(pendingSockets.size, 32);
    const ev33: ModelSetEvent[] = [];
    await svc.set({ ...target, id: "r33", from: REF, to: TO, when: "settled" }, { fp: "fp", onEvent: (e) => ev33.push(e) });
    assert.deepEqual(ev33, [{ kind: "failed", id: "r33", code: "limit" }], "33rd pending refused");
    // cancel the latest pending (r31) from another login
    const code: ModelSwitchCode = await svc.cancel({ ...target, id: "r31" }, "other");
    assert.equal(code, "cancelled");
    // it is no longer pending; a wrong id is changed without touching the socket
    assert.equal(await svc.cancel({ ...target, id: "r31" }, "fp"), "changed");
    assert.equal(await svc.cancel({ ...target, id: "nope" }, "fp"), "changed");
    await Promise.allSettled(finals);
  } finally { await a.cleanup(); }
});

test("[lc94-p5a] member from the agent state is passed through (never dropped, never guessed)", async () => {
  const member = { key: "frontend", promptRev: 2, rosterRev: 5, applied: true };
  const a = await fakeAgent({ onLine: (req, sock) => { if (req.t === "get") sock.write(stateLine({ member }) + "\n"); } });
  try {
    const svc = createModelLink({ hub: hubFor(), linkDir: a.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
    const r = await svc.get("fp", { session: S, pane: P, instance: I, gen: GEN });
    assert.ok(r.ok);
    assert.deepEqual(r.state.member, member, "the link member is visible to the server");
    const none = await fakeAgent({ onLine: (req, sock) => { if (req.t === "get") sock.write(stateLine() + "\n"); } });
    try {
      const svc2 = createModelLink({ hub: hubFor(), linkDir: none.dir, now: () => 1000, getTimeoutMs: 100, setTimeoutMs: 100 });
      const r2 = await svc2.get("fp", { session: S, pane: P, instance: I, gen: GEN });
      assert.ok(r2.ok);
      assert.equal(Object.hasOwn(r2.state, "member"), false, "absent stays absent");
    } finally { await none.cleanup(); }
  } finally { await a.cleanup(); }
});
