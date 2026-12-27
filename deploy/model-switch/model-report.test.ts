// [w8869] The model report: pane tokens over the herdr socket, against a fake pi and a fake herdr in a temp dir.
import { tmpDir } from "../../src/server/testtmp.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, relative } from "node:path";
import { register, REPORT_MODEL_RE, REPORT_PROVIDER_RE } from "./model-switch.ts";
import { TEAM_MODEL_RE } from "../../src/shared/team.ts";
import { THREAD_PROVIDER_RE } from "../../src/shared/teamfeed.ts";

const FILE = "/home/someone/.pi/agent/sessions/--shop--/2026-01-01_abc.jsonl";
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const open: Array<() => void> = [];
afterEach(() => { for (const stop of open.splice(0)) stop(); }); // a failed test must not leave the run hanging

/** A herdr that records every request line; `answer(n)` false leaves connection n without an answer. */
async function herdr(path: string, answer: (n: number) => boolean = () => true) {
  const lines: string[] = [];
  const conns = new Set<Socket>();
  let n = 0;
  const server = createServer((c) => {
    const nr = ++n;
    conns.add(c);
    c.on("error", () => {});
    let buf = "";
    c.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        lines.push(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (answer(nr)) c.write('{"result":{"type":"ok"}}\n');
      }
    });
  });
  await new Promise<void>((done) => server.listen(path, done));
  const stop = (): void => { for (const c of conns) c.destroy(); server.close(); };
  open.push(stop);
  return { lines, reports: () => lines.map((l) => JSON.parse(l)), stop };
}

type Opts = { mode?: string; env?: Record<string, string | undefined>; links?: (root: string) => string; answer?: (n: number) => boolean; noServer?: boolean };
async function harness(o: Opts = {}) {
  const root = tmpDir("hw-mr-");
  const sock = join(root, "herdr.sock");
  const server = o.noServer ? undefined : await herdr(sock, o.answer);
  const st = { model: { provider: "anthropic", id: "claude-x" } as any, file: FILE as string | undefined, id: "01a2-session" };
  const ctx = {
    mode: o.mode ?? "tui",
    get model() { return st.model; },
    isIdle: () => true,
    sessionManager: { getSessionFile: () => st.file, getSessionId: () => st.id },
  };
  const handlers = new Map<string, (e: any, c: any) => any>();
  const env = { HERDR_ENV: "1", HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p2", HERDR_SOCKET_PATH: sock, ...o.env };
  register({ on: (ev: string, fn: any) => { handlers.set(ev, fn); } }, { paths: { links: o.links?.(root) ?? join(root, "links") }, env });
  const emit = async (ev: string, e: unknown = {}) => { await handlers.get(ev)?.(e, ctx); };
  return {
    root, sock, st, ctx, emit,
    server: server!,
    end: async () => { await emit("session_shutdown", { reason: "reload" }); server?.stop(); rmSync(root, { recursive: true, force: true }); },
  };
}
const tokens = (p: string | null, m: string | null, s: string | null) => ({ relay_provider: p, relay_model: m, relay_session: s });

test("session_start reports the three tokens before any prompt, also when the links dir is refused", async () => {
  const h = await harness({ links: (root) => { const f = join(root, "not-a-dir"); writeFileSync(f, ""); return f; } });
  await h.emit("session_start", { reason: "startup" });
  await tick();
  const [r, ...rest] = h.server.reports();
  assert.deepEqual(rest, []);
  assert.equal(r.method, "pane.report_metadata");
  assert.equal(r.params.pane_id, "w1:p2");
  assert.equal(r.params.source, "herdr-relay:model");
  assert.ok(Number.isSafeInteger(r.params.seq) && r.params.seq > 1e15);
  assert.deepEqual(r.params.tokens, tokens("anthropic", "claude-x", hash(FILE)));
  assert.equal(h.server.lines.join("").includes("sessions"), false, "the session path is never sent");
  await h.end();
});

test("without a session file (or with a relative one) the hash is of the session id, as herdr is told", async () => {
  const h = await harness();
  h.st.file = undefined;
  await h.emit("session_start");
  await tick();
  h.st.file = "relative.jsonl";
  await h.emit("agent_start");
  await tick();
  assert.deepEqual(h.server.reports().map((r) => r.params.tokens.relay_session), [hash("01a2-session"), hash("01a2-session")]);
  await h.end();
});

test("model_select reports the new pair with a higher seq; agent_start repeats the current one", async () => {
  const h = await harness();
  await h.emit("session_start");
  h.st.model = { provider: "ollama-cloud", id: "glm:5/air@x+y" };
  await h.emit("model_select", { model: h.st.model });
  await h.emit("agent_start");
  await tick();
  const got = h.server.reports().map((r) => r.params).sort((a, b) => a.seq - b.seq);
  assert.deepEqual(got.map((p) => p.tokens), [
    tokens("anthropic", "claude-x", hash(FILE)),
    tokens("ollama-cloud", "glm:5/air@x+y", hash(FILE)),
    tokens("ollama-cloud", "glm:5/air@x+y", hash(FILE)),
  ]);
  assert.equal(new Set(got.map((p) => p.seq)).size, 3);
  assert.equal(got[1].seq, got[0].seq + 1);
  await h.end();
});

test("quit clears the tokens; reload, new, resume and fork do not", async () => {
  const h = await harness();
  await h.emit("session_start");
  for (const reason of ["reload", "new", "resume", "fork"]) await h.emit("session_shutdown", { reason });
  await tick();
  assert.equal(h.server.lines.length, 1, "no clear");
  await h.emit("session_shutdown", { reason: "quit" });
  const last = h.server.reports().at(-1).params;
  assert.deepEqual(last.tokens, tokens(null, null, null), "sent before the handler returns");
  assert.ok(last.seq > h.server.reports()[0].params.seq);
  await h.end();
});

test("quit on a herdr that never answers returns within 500 ms; the other events do not wait", async () => {
  const h = await harness({ answer: () => false });
  for (const ev of ["session_start", "model_select", "agent_start"]) {
    const t0 = Date.now();
    await h.emit(ev);
    assert.ok(Date.now() - t0 < 100, ev);
  }
  const t0 = Date.now();
  await h.emit("session_shutdown", { reason: "quit" });
  const took = Date.now() - t0;
  assert.ok(took >= 300 && took < 500, `waited ${took} ms`);
  await h.end();
});

test("a report that got no answer is sent once more, unchanged", async () => {
  const h = await harness({ answer: (n) => n > 1 });
  await h.emit("session_start");
  await tick(900);
  assert.equal(h.server.lines.length, 2);
  assert.equal(h.server.lines[0], h.server.lines[1]);
  await h.end();
});

test("print, rpc and json mode, no HERDR_ENV=1, a relative socket path or a bad pane id report nothing", async () => {
  const cases: Array<Opts | ((root: string) => Opts)> = [
    { mode: "print" }, { mode: "rpc" }, { mode: "json" },
    { env: { HERDR_ENV: undefined } }, { env: { HERDR_ENV: "0" } },
    { env: { HERDR_PANE_ID: undefined } }, { env: { HERDR_PANE_ID: "nonsense" } },
  ];
  for (const o of cases) {
    const h = await harness(o as Opts);
    await h.emit("session_start");
    await h.emit("agent_start");
    await h.emit("session_shutdown", { reason: "quit" });
    await tick();
    assert.deepEqual(h.server.lines, [], JSON.stringify(o));
    await h.end();
  }
  // the control: with nothing missing it does report
  const h = await harness();
  await h.emit("session_start");
  await tick();
  assert.equal(h.server.lines.length, 1);
  h.server.lines.length = 0;
  // a relative path that would reach the fake herdr
  const rel = await harness({ noServer: true, env: { HERDR_SOCKET_PATH: relative(process.cwd(), h.sock) } });
  await rel.emit("session_start");
  await tick();
  assert.deepEqual(h.server.lines, []);
  await rel.end();
  await h.end();
});

test("an 80 character id, a bad provider, a virtual model or no model report nulls; 79 characters are reported", async () => {
  const h = await harness();
  const models = [
    { provider: "p", id: "m".repeat(80) }, { provider: "bad provider", id: "m" }, { provider: "p", id: "a b" }, undefined,
    { provider: "router", id: "auto", api: "pi-virtual" }, // replies name the model it routed to, never this id
    { provider: "p", id: "m".repeat(79), api: "anthropic-messages" },
  ];
  for (const m of models) { h.st.model = m; await h.emit("agent_start"); }
  await tick();
  const got = h.server.reports().map((r) => r.params).sort((a, b) => a.seq - b.seq).map((p) => p.tokens);
  const none = tokens(null, null, null);
  assert.deepEqual(got, [none, none, none, none, none, tokens("p", "m".repeat(79), hash(FILE))]);
  await h.end();
});

test("the report never throws into pi: a throwing ctx, no herdr behind the path, an unusable path", async () => {
  for (const path of ["/nonexistent/herdr.sock", `/${"x".repeat(5000)}`, "/bad\0path"]) {
    const h = await harness({ noServer: true, env: { HERDR_SOCKET_PATH: path } });
    Object.defineProperty(h.ctx.sessionManager, "getSessionFile", { value: () => FILE });
    await h.emit("session_start");
    await h.emit("session_shutdown", { reason: "quit" });
    await h.end();
  }
  const h = await harness();
  h.ctx.sessionManager.getSessionFile = () => { throw new Error("stale"); };
  await h.emit("session_start");
  await h.emit("model_select");
  await tick();
  assert.deepEqual(h.server.lines, []);
  h.ctx.sessionManager.getSessionFile = () => FILE; // a later event with a working ctx reports again
  await h.emit("agent_start");
  await tick();
  assert.equal(h.server.lines.length, 1);
  h.ctx.sessionManager.getSessionFile = () => { throw new Error("stale"); };
  await h.emit("session_shutdown", { reason: "quit" }); // the clear needs no session
  assert.deepEqual(h.server.reports().at(-1).params.tokens, tokens(null, null, null));
  await h.end();
});

test("the report's id rules are the app's rules (the installed copy cannot import them)", () => {
  assert.equal(REPORT_PROVIDER_RE.source, THREAD_PROVIDER_RE.source);
  assert.equal(REPORT_MODEL_RE.source, TEAM_MODEL_RE.source);
});
