import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, login, req, start, until, wsOpen, type Client, type Frame } from "./http-fixture.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";
import { classify } from "./ws-handler.ts";
import type { WorkService } from "./workservice.ts";

test("an authenticated connection receives the list first", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const fr = await c.waitFor((x) => x.t === "list", "initial list");
  assert.equal(fr.sessions[0].name, "webui-test-1");
  assert.equal(fr.sessions[0].state, "running");
});

test("list.sub receives the list on every hub change", async () => {
  const f = await start();
  const c = await wsOpen(f);
  await c.waitFor((x) => x.t === "list", "initial list");
  c.send({ t: "list.sub" });
  f.hubF.summaries = [...f.hubF.summaries, { name: "webui-test-2", state: "stopped", directory: "/d2", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }];
  f.hubF.fireList();
  const fr = await c.waitFor((x) => x.t === "list" && x.sessions.length === 2, "pushed list");
  assert.equal(fr.sessions[1].name, "webui-test-2");
});

test("hideSessions leaves matching names out of the first list and the pushed ones; others stay", async () => {
  const f = await start({ hideSessions: ["webui-test-"] });
  const c = await wsOpen(f);
  const first = await c.waitFor((x) => x.t === "list", "initial list");
  assert.deepEqual(first.sessions, [], "the only fixture session is a webui-test-* one");
  c.send({ t: "list.sub" });
  f.hubF.summaries = [...f.hubF.summaries, { name: "shop", state: "running", directory: "/d3", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }];
  f.hubF.fireList();
  const fr = await c.waitFor((x) => x.t === "list" && x.sessions.length > 0, "pushed list");
  assert.deepEqual(fr.sessions.map((s: { name: string }) => s.name), ["shop"]);
});

test("tree.sub answers with the tree, never with silence (stopped session gets an explicit empty tree)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "tree.sub", session: "webui-test-1" });
  const fr = await c.waitFor((x) => x.t === "tree" && x.tree?.name === "webui-test-1", "tree frame");
  assert.equal(fr.tree.instance, "inst-1");
  assert.ok(fr.tree.panes["w1:p1"]);
  c.send({ t: "tree.sub", session: "webui-test-2" }); // stopped, no tree yet
  const empty = await c.waitFor((x) => x.t === "tree" && x.tree?.name === "webui-test-2", "explicit empty tree");
  assert.deepEqual(empty.tree, { name: "webui-test-2", instance: "", workspaces: [], panes: {} });
  const treeCount = () => c.frames.filter((y) => y.t === "tree" && y.tree?.name === "webui-test-1").length;
  f.hubF.fireTree("webui-test-1"); // hub trees are pushed to subscribers
  await until(() => treeCount() === 2, "hub tree pushed");
  c.send({ t: "tree.unsub", session: "webui-test-1" });
  await new Promise((r) => setTimeout(r, 100));
  f.hubF.fireTree("webui-test-1");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(treeCount(), 2, "unsubscribed session stays silent");
});

test("term.* messages are routed to the stream manager with every field", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 7, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.control", sid: 7 });
  c.send({ t: "term.input", sid: 7, lease: 3, data: "ls\r" });
  c.send({ t: "term.resize", sid: 7, lease: 3, cols: 120, rows: 40 });
  c.send({ t: "term.release", sid: 7 });
  c.send({ t: "term.close", sid: 7 });
  await until(() => f.streamsF.conns[0]?.calls.length >= 6, "routed calls");
  const calls = f.streamsF.conns[0].calls;
  assert.deepEqual(calls[0], ["open", 7, "webui-test-1", "w1:p1", "inst-1"]);
  assert.deepEqual(calls[1], ["control", 7, false]);
  assert.deepEqual(calls[2], ["input", 7, 3, "ls\r"]);
  assert.deepEqual(calls[3], ["resize", 7, 3, 120, 40]);
  assert.deepEqual(calls[4], ["release", 7]);
  assert.deepEqual(calls[5], ["close", 7]);
  c.send({ t: "term.takeover", sid: 7 });
  await until(() => calls.some(([op, s]) => op === "control" && s === 7 && calls.filter((x) => x[0] === "control").length === 2), "takeover");
  assert.deepEqual(calls.at(-1), ["control", 7, true]);
  c.send({ t: "term.control", sid: 8, fill: "use" });
  await until(() => calls.some(([op, s]) => op === "control" && s === 8), "fill control");
  assert.deepEqual(calls.at(-1), ["control", 8, false, "use"]);
  c.send({ t: "term.control", sid: 9 }); // plain control still passes no fill argument
  await until(() => calls.some(([op, s]) => op === "control" && s === 9), "plain control");
  assert.deepEqual(calls.at(-1), ["control", 9, false]);
});

test("malformed json gets error bad_request and the socket stays open", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send("this is not json");
  const fr = await c.waitFor((x) => x.t === "error", "error frame");
  assert.equal(fr.code, "bad_request");
  c.send({ t: "unknown-thing" });
  await c.waitFor((x) => x.t === "error" && c.frames.filter((y) => y.t === "error").length >= 2, "second error");
  c.send({ t: "list.sub" }); // the connection survived
  await c.waitFor((x) => x.t === "list" && x.sessions, "still alive");
  c.send(Buffer.from("binary"));
  await c.waitFor((x) => x.t === "error" && c.frames.filter((y) => y.t === "error").length >= 3, "binary refused");
});

test("over-limit term.input is dropped and the connection stays open", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" }); // input is budgeted only for open sids
  for (let i = 0; i < 6; i++) c.send({ t: "term.input", sid: 1, lease: 0, data: "x".repeat(i + 1) });
  await new Promise((r) => setTimeout(r, 150));
  const inputs = f.streamsF.conns[0].calls.filter((x) => x[0] === "input");
  assert.equal(inputs.length, 2, `only the first inputs pass, got ${inputs.length}`);
  c.send({ t: "list.sub" }); // the connection is NOT killed
  await c.waitFor((x) => x.t === "list" && x.sessions, "connection alive after input flood");
});

test("session.stop with a wrong typedName is forbidden; the right one is audited", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "nope" });
  const fr = await c.waitFor((x) => x.t === "error" && x.code === "forbidden", "forbidden");
  assert.equal(fr.ref, "stop:webui-test-1", "stop errors name their session");
  assert.ok(!f.lifecycleF.calls.some((x) => x[0] === "stop"), "a forbidden stop never reaches the lifecycle");
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "stop"), "stop reached the lifecycle");
  await until(() => f.auditLines.some((l) => l.includes('"session_stop"')), "session_stop audited");
  assert.ok(!f.auditLines.some((l) => l.includes("nope")), "the typed name text is never logged");
});

test("audit lines never contain terminal bytes or input", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.input", sid: 1, lease: 0, data: "\u001b]52;c;SECRET-PASTE\u0007rm -rf /" });
  c.send({ t: "list.sub" });
  await c.waitFor((x) => x.t === "list" && x.sessions, "processed");
  const all = f.auditLines.join("\n");
  assert.ok(!all.includes("SECRET-PASTE"), "input text leaked into the audit log");
  assert.ok(!all.includes("rm -rf"), "input text leaked into the audit log");
});

test("a connection whose session expires has its stream children killed within stillValidMs", async () => {
  const f = await start({ limits: { stillValidMs: 20 } });
  const cookie = cookieOf(await login(f));
  const c = await wsOpen(f, { cookie });
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await until(() => f.streamsF.conns[0]?.calls.some((x) => x[0] === "open"), "stream opened");
  f.clock.t += 31 * 24 * 3600_000; // past the 30 day session TTL (injected now)
  await until(() => f.streamsF.conns[0].disposed, "stream children disposed");
  assert.equal(await c.closed, 1008);
  assert.equal((await req(f, "GET", "/api/me", { cookie })).status, 401);
});

test("dead sockets are pinged and terminated, live ones are kept", async () => {
  const f = await start({ limits: { pingMs: 30 } });
  const dead = await wsOpen(f, { autoPong: false });
  const alive = await wsOpen(f);
  assert.equal(await dead.closed, 1006); // terminate() after the ping timeout: abnormal closure client-side
  alive.send({ t: "list.sub" });
  await alive.waitFor((x) => x.t === "list" && x.sessions, "alive socket still answers");
});

test("an oversize message is rejected by the transport and never parsed", async () => {
  const f = await start({ limits: { wsMaxPayloadBytes: 1024 } });
  const c = await wsOpen(f);
  c.send("x".repeat(4096));
  await c.closed; // closed by the transport (1009), never routed anywhere
  assert.equal(f.streamsF.conns[0].calls.length, 0);
});

test("a per-connection message budget drops the excess with at most one limit error per second", async () => {
  const f = await start({ limits: { msgPerSec: 5 } });
  const c = await wsOpen(f);
  for (let i = 0; i < 50; i++) c.send({ t: "tree.sub", session: "flood-" + i });
  await new Promise((r) => setTimeout(r, 300));
  const limitErrors = c.frames.filter((x) => x.t === "error" && x.code === "limit");
  assert.equal(limitErrors.length, 1, `exactly one limit error, got ${limitErrors.length}`);
  assert.equal(c.frames.filter((x) => x.t === "tree").length, 5, "only the messages inside the budget were processed");
  assert.equal(await Promise.race([c.closed, new Promise((r) => setTimeout(() => r("open"), 200))]), "open", "the connection is not killed");
});

test("tree subscriptions are capped per connection", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (let i = 0; i < 80; i++) c.send({ t: "tree.sub", session: "sess-" + i });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(c.frames.some((x) => x.t === "error" && x.code === "limit" && typeof x.ref === "string" && x.ref.startsWith("tree:")), "cap error sent with ref tree:<name>");
  const subs = new Set(c.frames.filter((x) => x.t === "tree").map((x) => x.tree.name));
  assert.ok(subs.size <= 64, `at most 64 tree subscriptions, got ${subs.size}`);
});

test("stop keeps its codes and pinned behavior", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release!: () => void;
  f.lifecycleF.hold = new Promise<void>((r) => (release = r));
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "stop"), "stop in flight");
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" }); // still in flight
  await c.waitFor((x) => x.t === "error" && x.code === "busy", "busy while in flight");
  release();
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "stop-done"), "the first stop completed");
  await until(() => f.auditLines.some((l) => l.includes('"session_stop"')), "audited");
  // the 2 s global cooldown answers limit for stop (pinned behavior)
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit", "cooldown limit");
  f.clock.t += 2001;
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" });
  await until(() => f.lifecycleF.calls.filter((x) => x[0] === "stop-done").length === 2, "past the cooldown");
  f.clock.t += 2001; // the successful stop armed the cooldown again
  f.lifecycleF.err = new Error("not_found"); // herdr refused the name
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "webui-test-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "not_found", "classified error, codes only");
  await until(() => f.auditLines.some((l) => l.includes('"session_stop_failed"') && l.includes('"code":"not_found"')), "failure audited with a code");
  assert.ok(!f.auditLines.join("\n").includes("not_found here is herdr text"), "no foreign text");
  f.lifecycleF.err = undefined;
});

test("session.new streams progress to the requesting socket only", async () => {
  const f = await start();
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  await a.waitFor((x) => x.t === "list", "initial list");
  f.lifecycleF.newScript = [
    { step: "server" }, { step: "workspace", path: "/home/u/dev" }, { step: "agent" }, { step: "done" },
  ];
  a.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev" });
  await a.waitFor((x) => x.t === "session.progress" && x.step === "done", "progress done");
  assert.deepEqual(a.frames.filter((x) => x.t === "session.progress"), [
    { t: "session.progress", name: "webui-test-9", step: "server" },
    { t: "session.progress", name: "webui-test-9", step: "workspace", path: "/home/u/dev" },
    { t: "session.progress", name: "webui-test-9", step: "agent" },
    { t: "session.progress", name: "webui-test-9", step: "done" },
  ]);
  assert.ok(!b.frames.some((x) => x.t === "session.progress"), "progress goes to the requesting socket only");
  // delete: done/failed progress synthesized from the promise, on the same socket
  a.send({ t: "session.delete", name: "webui-test-2", typedName: "webui-test-2" });
  await a.waitFor((x) => x.t === "session.progress" && x.step === "done" && x.name === "webui-test-2", "delete done");
  f.lifecycleF.err = new Error("forbidden");
  a.send({ t: "session.delete", name: "webui-test-2", typedName: "webui-test-2" });
  const failed = await a.waitFor((x) => x.t === "session.progress" && x.step === "failed", "delete failed");
  assert.equal(failed.code, "forbidden");
  assert.ok(!b.frames.some((x) => x.t === "session.progress" && x.name === "webui-test-2"), "delete progress is private too");
  f.lifecycleF.err = undefined;
});

test("a second socket creating the same name gets busy and the first still completes", async () => {
  const f = await start();
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  f.lifecycleF.hold = new Promise<void>((r) => (f.lifecycleF.release = r));
  f.lifecycleF.newScript = [{ step: "server" }, { step: "done" }];
  a.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new"), "the first create is in flight");
  b.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev" });
  // a pre-op refusal still reaches the dialog as progress failed WITH the name
  const refused = await b.waitFor((x) => x.t === "session.progress" && x.step === "failed" && x.code === "busy", "busy as failed progress");
  assert.equal(refused.name, "webui-test-9");
  assert.ok(!b.frames.some((x) => x.t === "error"), "no bare error for a named op");
  f.lifecycleF.release!();
  await a.waitFor((x) => x.t === "session.progress" && x.step === "done", "the first still completes");
});

test("parse failures and the msgPerSec limit still answer bad_request/limit without hanging the lifecycle", async () => {
  const f = await start({ limits: { msgPerSec: 3 } });
  const c = await wsOpen(f);
  await c.waitFor((x) => x.t === "list", "initial list");
  c.send({ t: "session.new", name: "webui-test-9", cwd: "relative/path" }); // parse failure
  const bad = await c.waitFor((x) => x.t === "error" && x.code === "bad_request", "parse refusal");
  assert.equal(bad.ref, undefined);
  // sent one by one (the lifecycle fake refuses concurrent creates like the real one);
  // the clock is frozen so they all land in ONE per-second window
  for (let i = 0; i < 6; i++) {
    c.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev" });
    await new Promise((r) => setTimeout(r, 30));
  }
  await c.waitFor((x) => x.t === "error" && x.code === "limit", "the per-second budget answers limit");
  assert.equal(f.lifecycleF.calls.filter((x) => x[0] === "new").length, 2, "only the messages inside the budget were routed");
  assert.ok(f.lifecycleF.calls.every((x) => x[0] !== "new" || x[2] === "/home/u/dev"), "the malformed one never started anything");
});

test("an operation continues after the socket closes", async () => {
  const f = await start();
  const c = await wsOpen(f);
  await c.waitFor((x) => x.t === "list", "initial list");
  let release!: () => void;
  f.lifecycleF.hold = new Promise<void>((r) => (release = r));
  f.lifecycleF.newScript = [{ step: "done" }];
  c.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new"), "the op started");
  c.ws.close(); // the browser goes away mid-operation
  await c.closed;
  release();
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new-done"), "the op finished after the disconnect");
  // a FAILED op after the close must not throw into the void either
  f.lifecycleF.err = new Error("failed");
  f.lifecycleF.hold = new Promise<void>((r) => (f.lifecycleF.release = r));
  const c2 = await wsOpen(f);
  c2.send({ t: "session.new", name: "webui-test-a", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new" && x[1] === "webui-test-a"), "second op started");
  c2.ws.close();
  await c2.closed;
  f.lifecycleF.release!();
  await new Promise((r) => setTimeout(r, 200)); // a rejection into a dead socket must not crash the server
  const alive = await wsOpen(f); // the server is still serving
  await alive.waitFor((x) => x.t === "list", "still alive");
  alive.ws.close();
});

test("stop refusal audits are rate-limited to one line per code per second", async () => {
  const f = await start();
  const c = await wsOpen(f);
  await c.waitFor((x) => x.t === "list", "initial list");
  for (let i = 0; i < 3; i++) c.send({ t: "session.stop", name: "webui-test-1", typedName: "nope" });
  await c.waitFor((x) => x.t === "error" && x.code === "forbidden", "the first refusal answers");
  await new Promise((r) => setTimeout(r, 200));
  const forbiddenLines = () => f.auditLines.filter((l) => l.includes('"session_stop_failed"') && l.includes('"code":"forbidden"'));
  assert.equal(forbiddenLines().length, 1, "one line per second per code");
  f.clock.t += 1001;
  c.send({ t: "session.stop", name: "webui-test-1", typedName: "nope" });
  await c.waitFor((x) => x.t === "error" && x.code === "forbidden" && c.frames.filter((y) => y.code === "forbidden").length >= 4, "the next refusal answers");
  await until(() => forbiddenLines().length === 2, "the next second logs again");
});

test("new error codes survive classify", () => {
  assert.equal(classify(new Error("exists")), "exists");
  assert.equal(classify(new Error("agent_unavailable")), "agent_unavailable");
  assert.equal(classify(new Error("timeout")), "timeout");
  assert.equal(classify(new Error("herdr stderr text")), "failed", "foreign text still maps to failed");
  assert.equal(classify(new Error("busy")), "busy");
});

test("term.* messages that fail validation get bad_request with the stream ref", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "term.input", sid: 5, lease: -1, data: "x" }); // negative lease: invalid
  await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "5", "ref on a bad term.input");
  c.send(JSON.stringify({ t: "term.input", sid: 6, lease: 1, data: "y".repeat(1_048_577) })); // over the 1 MB char cap
  await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "6", "ref on oversized input");
  c.send({ t: "term.control", sid: 1.5 }); // non-integer sid: no ref
  await c.waitFor(
    (x) => x.t === "error" && x.code === "bad_request" && x.ref === undefined && c.frames.filter((y) => y.t === "error" && y.code === "bad_request").length >= 3,
    "no ref for a non-integer sid",
  );
});

test("a connection whose send buffer passes the cap is closed with 1013", async () => {
  const f = await start({ limits: { sendBufferMaxBytes: 8192 } });
  const c = await wsOpen(f);
  c.send({ t: "list.sub" });
  await c.waitFor((x) => x.t === "list" && c.frames.filter((y) => y.t === "list").length >= 2, "subscribed to list pushes");
  f.hubF.summaries = f.hubF.summaries.map((s) => ({ ...s, directory: "/d/" + "x".repeat(60_000) }));
  (c.ws as any)._socket.pause(); // stop reading: the server's sends queue up in ws.bufferedAmount
  for (let i = 0; i < 1000; i++) f.hubF.fireList(); // ~60 MB of pushes: loopback buffers cannot absorb this
  (c.ws as any)._socket.resume(); // let the client read the queued data and the close frame
  const winner = await Promise.race([c.closed.then((code) => `closed:${code}`), new Promise((r) => setTimeout(() => r("timeout"), 5000))]);
  assert.equal(winner, "closed:1013");
});

test("pane.history: sanitized text, capped at 256 KiB keeping the tail, rate-limited, errors carry ref history", async () => {
  const f = await start();
  f.hubF.paneReadText = "line\u001b[31m1\u001b[0m\n\ttab\rcr\u0007bell\u009d52;c;?";
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  const fr = await c.waitFor((x) => x.t === "pane.history", "history reply");
  assert.equal(fr.text, "line[31m1[0m\n\ttabcrbell52;c;?", "ESC, C0 and C1 controls stripped except \\n\\t");
  assert.equal(fr.truncated, false);
  assert.equal(fr.session, "webui-test-1");
  // a stale instance is not_found with ref "history" (past the 2 s cooldown: the clock is injected)
  f.clock.t += 3000;
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "stale" });
  await c.waitFor((x) => x.t === "error" && x.code === "not_found" && x.ref === "history:webui-test-1/w1:p1", "not_found ref history:w1:p1");
  // right after: the 2 s per-connection cooldown applies to the next request
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "history:webui-test-1/w1:p1", "rate limit ref history:w1:p1");
});

test("pane.history keeps the TAIL when the text passes 256 KiB", async () => {
  const f = await start();
  f.hubF.paneReadText = "x".repeat(300_000) + "THE-TAIL-MARKER";
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  const fr = await c.waitFor((x) => x.t === "pane.history", "history reply");
  assert.equal(fr.truncated, true);
  assert.ok(Buffer.byteLength(fr.text, "utf8") <= 256 * 1024, `capped, got ${Buffer.byteLength(fr.text, "utf8")}`);
  assert.ok(fr.text.endsWith("THE-TAIL-MARKER"), "the tail is kept, not the head");
});

// --- Task 2 (workspace redesign): per-sid input budget, per-pane history cooldown ---------------
const inputCallsOf = (f: Awaited<ReturnType<typeof start>>, sid: number) =>
  (f.streamsF.conns[0]?.calls ?? []).filter((cc) => cc[0] === "input" && cc[1] === sid).length;

test("two live sids each get inputPerSec", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.open", sid: 2, session: "webui-test-1", pane: "w1:p2", instance: "inst-1" });
  for (let i = 0; i < 5; i++) c.send({ t: "term.input", sid: 1, lease: 0, data: "a" + i });
  for (let i = 0; i < 5; i++) c.send({ t: "term.input", sid: 2, lease: 0, data: "b" + i });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(inputCallsOf(f, 1), 2, "sid 1 gets its own budget");
  assert.equal(inputCallsOf(f, 2), 2, "sid 2 gets its own budget, not sid 1's leftovers");
});

test("the sid budget entry is removed on term.close", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  for (let i = 0; i < 3; i++) c.send({ t: "term.input", sid: 1, lease: 0, data: "x" + i }); // budget exhausted
  c.send({ t: "term.close", sid: 1 });
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" }); // same sid, fresh stream
  c.send({ t: "term.input", sid: 1, lease: 0, data: "fresh" });
  await new Promise((r) => setTimeout(r, 250));
  const fresh = (f.streamsF.conns[0].calls ?? []).filter((c2) => c2[0] === "input" && c2[3] === "fresh").length;
  assert.equal(fresh, 1, "a reopened sid starts with a fresh budget");
});

test("an input flood on one sid does not drop another sid's input", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.open", sid: 2, session: "webui-test-1", pane: "w1:p2", instance: "inst-1" });
  for (let i = 0; i < 12; i++) c.send({ t: "term.input", sid: 1, lease: 0, data: "flood" + i });
  c.send({ t: "term.input", sid: 2, lease: 0, data: "still-here" });
  await new Promise((r) => setTimeout(r, 250));
  const ok = (f.streamsF.conns[0].calls ?? []).filter((c2) => c2[0] === "input" && c2[3] === "still-here").length;
  assert.equal(ok, 1, "the flood on sid 1 must not eat sid 2's budget");
});

test("history of another pane within 2 s is allowed", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await c.waitFor((x) => x.t === "pane.history" && x.pane === "w1:p1", "first history");
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p2", instance: "inst-1" });
  const fr = await c.waitFor((x) => x.t === "pane.history" && x.pane === "w1:p2", "another pane is not rate limited by p1");
  assert.equal(fr.truncated, false);
});

test("history of the same pane within 2 s gets limit with ref history:<pane>", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await c.waitFor((x) => x.t === "pane.history" && x.pane === "w1:p1", "first history");
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "history:webui-test-1/w1:p1", "limit with the pane ref");
  f.clock.t += 3000; // the cooldown is per pane and elapses
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await c.waitFor((x) => x.t === "pane.history" && (x.text ?? "") !== "" && c.frames.filter((y) => y.t === "pane.history").length >= 2, "allowed again after the cooldown");
});

test("a failed history carries ref history:<pane>", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "stale" });
  await c.waitFor((x) => x.t === "error" && x.code === "not_found" && x.ref === "history:webui-test-1/w1:p1", "failure carries the pane ref");
});

test("a third concurrent history read is limited while two are in flight", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release!: () => void;
  f.hubF.historyHold = new Promise<void>((r) => (release = r)); // both reads hang until released
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p2", instance: "inst-1" });
  await new Promise((r) => setTimeout(r, 150)); // both are in flight
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p3", instance: "inst-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "history:webui-test-1/w1:p3", "in-flight cap");
  release();
  await c.waitFor((x) => x.t === "pane.history" && x.pane === "w1:p1", "first completes");
  await c.waitFor((x) => x.t === "pane.history" && x.pane === "w1:p2", "second completes");
  assert.ok(!c.frames.some((x) => x.t === "pane.history" && x.pane === "w1:p3"), "the third never reached herdr");
});

test("input for unopened sids never fills the budget cap", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  for (let sid = 1; sid <= 100; sid++) c.send({ t: "term.input", sid, lease: 0, data: "ghost" }); // never opened
  c.send({ t: "term.open", sid: 500, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.input", sid: 500, lease: 0, data: "real" });
  await new Promise((r) => setTimeout(r, 250));
  const real = (f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input" && cc[3] === "real").length;
  assert.equal(real, 1, "unopened-sid floods do not occupy the budget map");
  const ghost = (f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input" && cc[3] === "ghost").length;
  assert.equal(ghost, 0, "input for unopened sids is dropped");
});

test("the budget entry is removed when the server closes the stream", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.input", sid: 1, lease: 0, data: "x0" });
  c.send({ t: "term.input", sid: 1, lease: 0, data: "x1" });
  // the fixture's send is a synchronous server-side call: it must not jump the
  // queue of the client's WebSocket messages, so wait for the inputs to be processed
  await until(() => (f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input").length === 2, "inputs processed", 3000);
  f.streamsF.conns[0].send({ t: "term.closed", sid: 1, reason: "instance" }); // the server ends the stream
  c.send({ t: "term.input", sid: 1, lease: 0, data: "must-be-dropped" }); // sid is no longer open
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" }); // reopened
  c.send({ t: "term.input", sid: 1, lease: 0, data: "fresh" });
  await until(() => (f.streamsF.conns[0].calls ?? []).some((cc) => cc[0] === "input" && cc[3] === "fresh"), "fresh input after the reopen", 3000);
  assert.equal((f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input" && cc[3] === "must-be-dropped").length, 0, "input to a server-closed sid is dropped");
  assert.equal((f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input" && cc[3] === "fresh").length, 1, "a reopened sid gets a fresh budget");
});

test("64 refused opens do not block a later real open's input", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  for (let sid = 1; sid <= 70; sid++) {
    c.send({ t: "term.open", sid, session: "webui-test-1", pane: "w1:pZ", instance: "inst-1" }); // refused: not in the tree
  }
  await c.waitFor((x) => c.frames.filter((y) => y.t === "error" && y.code === "not_found").length >= 70, "all opens refused");
  c.send({ t: "term.open", sid: 500, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "term.input", sid: 500, lease: 0, data: "real" });
  await until(() => (f.streamsF.conns[0].calls ?? []).some((cc) => cc[0] === "input" && cc[3] === "real"), "real input after 70 refused opens", 3000);
});

test("a re-open that is refused clears the sid's budget entry", async () => {
  const f = await start({ limits: { inputPerSec: 2 } });
  const c = await wsOpen(f);
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  await until(() => (f.streamsF.conns[0].calls ?? []).some((cc) => cc[0] === "open"), "first open", 3000);
  // a re-open for a pane that does not exist replaces the stream, then is refused:
  // the sid must not stay open afterwards
  c.send({ t: "term.open", sid: 1, session: "webui-test-1", pane: "w1:pZ", instance: "inst-1" });
  await c.waitFor((x) => x.t === "error" && x.code === "not_found" && x.ref === "1", "refused re-open");
  c.send({ t: "term.input", sid: 1, lease: 0, data: "stale" });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal((f.streamsF.conns[0].calls ?? []).filter((cc) => cc[0] === "input" && cc[3] === "stale").length, 0, "input to a sid whose re-open was refused is dropped");
});

// --- settings messages (settings panel spec) --------------------------------------------------

test("settings.sub answers with the current settings; a set pushes to subscribed connections only", async () => {
  const f = await start();
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  const before = a.frames.length;
  a.send({ t: "settings.sub" });
  const fr = await a.waitFor((x) => x.t === "settings", "settings after sub");
  assert.deepEqual(fr.settings, { ...DEFAULT_SETTINGS, palette: "auto" });
  b.send({ t: "settings.set", key: "palette", value: "light" }); // b never subscribed
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(b.frames.filter((x) => x.t === "settings").length, 0, "an unsubscribed connection gets nothing");
  const push = await a.waitFor((x) => x.t === "settings" && x.settings?.palette === "light", "push to a");
  assert.deepEqual(push.settings, { ...DEFAULT_SETTINGS, palette: "light" });
  assert.equal(a.frames.length - before >= 2, true, "the sub answer and the push are separate frames");
  assert.deepEqual(f.settings.get(), { ...DEFAULT_SETTINGS, palette: "light" }, "the store holds the new value");
});

test("settings.set with a bad key or value answers bad_request with ref settings and never echoes the value", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "settings.set", key: "palette", value: "pink-evil<script>" });
  c.send({ t: "settings.set", key: "theme", value: "dark" });
  await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "settings", "first bad_request");
  await until(() => c.frames.filter((x) => x.t === "error" && x.code === "bad_request" && x.ref === "settings").length === 2, "second bad_request");
  assert.ok(!JSON.stringify(c.frames).includes("pink-evil"), "the value is never echoed");
  assert.deepEqual(f.settings.get(), DEFAULT_SETTINGS, "the store is unchanged");
  assert.equal(f.auditLines.filter((l) => l.includes("settings_change")).length, 0, "a refused set is not audited");
});

test("an unchanged set is a no-op: no push, no error, no audit line", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await c.waitFor((x) => x.t === "settings", "sub answer");
  const n = c.frames.filter((x) => x.t === "settings").length;
  c.send({ t: "settings.set", key: "palette", value: "auto" }); // unchanged
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.filter((x) => x.t === "settings").length, n, "no push for an unchanged value");
  assert.equal(c.frames.filter((x) => x.t === "error").length, 0);
  assert.equal(f.auditLines.filter((l) => l.includes("settings_change")).length, 0);
});

test("settings.sub twice registers one subscription (one push per change)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  c.send({ t: "settings.sub" });
  await until(() => c.frames.filter((x) => x.t === "settings").length === 2, "both sub answers");
  const other = await wsOpen(f);
  other.send({ t: "settings.set", key: "palette", value: "contrast" });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(c.frames.filter((x) => x.t === "settings").length, 3, "exactly one push, not one per sub");
});

test("the settings subscription ends when the connection closes", async () => {
  const subs: Set<(s: { palette: string }) => void> = new Set();
  const fakeSettings = {
    get: () => ({ ...DEFAULT_SETTINGS, palette: "auto" }),
    set: () => "bad" as const,
    setOrder: () => "unchanged" as const, // session order spec: inert (these tests never order)
    put: () => "unchanged" as const, // settings put groundwork: inert (these tests never put)
    onChange: (cb: (s: { palette: string }) => void) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    flush: async () => {},
  };
  const f = await start({ settings: fakeSettings as unknown as import("./settingsstore.ts").SettingsStore });
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await until(() => subs.size === 1, "subscribed");
  c.ws.close();
  await until(() => subs.size === 0, "subscription removed on close");
});

test("the msgPerSec cap applies to settings messages too", async () => {
  const f = await start({ limits: { msgPerSec: 3 } });
  const c = await wsOpen(f);
  for (let i = 0; i < 5; i++) c.send({ t: "settings.sub" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit", "limit error");
});

test("a successful set audits settings_change with only key, value and browser", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "settings.set", key: "palette", value: "light" });
  await until(() => f.auditLines.some((l) => l.includes("settings_change")), "audit line");
  const line = JSON.parse(f.auditLines.find((l) => l.includes("settings_change"))!);
  assert.equal(line.event, "settings_change");
  assert.deepEqual(Object.keys(line).sort(), ["browser", "event", "key", "value"]);
  assert.equal(line.key, "palette");
  assert.equal(line.value, "light"); // a fixed enum, never free-form input
  assert.match(line.browser, /^[0-9a-f]{8}$/);
});

test("[lc63] settings.set legacy palette teal/graphite maps to dark: store, push echo and audit say dark", async () => {
  const f = await start();
  const a = await wsOpen(f);
  a.send({ t: "settings.sub" });
  await a.waitFor((x) => x.t === "settings", "sub answer");
  a.send({ t: "settings.set", key: "palette", value: "light" });
  await a.waitFor((x) => x.t === "settings" && x.settings?.palette === "light", "light push");
  const before = a.frames.filter((x) => x.t === "settings").length;
  a.send({ t: "settings.set", key: "palette", value: "teal" });
  await until(() => a.frames.filter((x) => x.t === "settings").length === before + 1, "dark push echo");
  const echo = a.frames.filter((x) => x.t === "settings").at(-1)!;
  assert.deepEqual(echo.settings, { ...DEFAULT_SETTINGS, palette: "dark" }, "the echo says dark, never teal");
  assert.equal(JSON.stringify(echo).includes("teal"), false);
  assert.deepEqual(f.settings.get(), { ...DEFAULT_SETTINGS, palette: "dark" }, "the store holds dark");
  // graphite maps the same way (from light again so it is a real change)
  a.send({ t: "settings.set", key: "palette", value: "light" });
  await a.waitFor((x) => x.t === "settings" && x.settings?.palette === "light" && a.frames.filter((y) => y.t === "settings").length >= before + 2, "light again");
  a.send({ t: "settings.set", key: "palette", value: "graphite" });
  await until(() => f.settings.get().palette === "dark", "graphite stored as dark");
  assert.deepEqual(f.settings.get(), { ...DEFAULT_SETTINGS, palette: "dark" });
});

test("a settings.* message that fails the parse gets bad_request with ref settings (values never echoed)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send('{"t":"settings.set","key":"palette"}'); // missing value: parse fails, t starts with settings.
  const fr = await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "settings", "ref settings");
  assert.ok(!("value" in fr) && !("key" in fr), "no echo of key or value");
  c.send('{"t":"settings.sub","x":1}'); // extra field: refused, still routable
  await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "settings" && c.frames.indexOf(x) > c.frames.indexOf(fr), "second ref settings");
  assert.equal(c.frames.some((x) => x.t === "settings"), false, "no settings were sent for refused messages");
});

test("settings.set has a per-connection budget of 5 per second: the excess is dropped, not audited, one limit error", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const other = await wsOpen(f);
  for (const cl of [c, other]) {
    cl.send({ t: "settings.sub" });
    await cl.waitFor((x) => x.t === "settings", "sub answer");
  }
  const pushes0 = other.frames.filter((x) => x.t === "settings").length;
  // six real changes inside one (frozen) second
  for (const id of ["light", "dark", "contrast", "auto", "light", "dark"]) {
    c.send({ t: "settings.set", key: "palette", value: id });
  }
  await until(() => other.frames.filter((x) => x.t === "settings").length === pushes0 + 5, "five pushes");
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "settings", "the limit error");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(other.frames.filter((x) => x.t === "error").length, 0, "only the setter is told");
  assert.deepEqual(f.settings.get(), { ...DEFAULT_SETTINGS, palette: "light" }, "the 5th value stands, the 6th set was dropped");
  assert.equal(f.auditLines.filter((l) => l.includes("settings_change")).length, 5, "the dropped set is not audited");
  assert.equal(c.frames.filter((x) => x.t === "error" && x.code === "limit").length, 1, "one limit error, not six");
  // the budget refills after a second (the fixture clock)
  f.clock.t += 1000;
  c.send({ t: "settings.set", key: "palette", value: "contrast" });
  await until(() => other.frames.filter((x) => x.t === "settings").length === pushes0 + 6, "refilled");
  // a second connection has its own budget
  const c2 = await wsOpen(f);
  c2.send({ t: "settings.set", key: "palette", value: "auto" });
  await until(() => (f.settings.get() as { palette: string }).palette === "auto", "c2 applied at once");
  assert.equal(c2.frames.filter((x) => x.t === "error").length, 0, "c2 has its own budget");
  // settings.sub is not budgeted
  c.send({ t: "settings.sub" });
  await until(() => c.frames.filter((x) => x.t === "settings").length >= 7, "sub still answers after the flood");
});

// --- usage meters (SPIKE) ----------------------------------------------------------------------

test("usage.sub answers with the current state and pushes on a change; unsubscribed connections get nothing", async () => {
  const f = await start();
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  a.send({ t: "usage.sub" });
  const fr = await a.waitFor((x) => x.t === "usage", "usage after sub");
  assert.deepEqual(fr.usage.ollama, { state: "unconfigured" });
  assert.deepEqual(fr.usage.claude, { state: "unconfigured" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(b.frames.filter((x) => x.t === "usage").length, 0, "an unsubscribed connection gets nothing");
  // a change (the Claude file appears) reaches the subscribed connection
  writeFileSync(join(f.dir, "claude-usage.json"), JSON.stringify({ updatedAt: Math.floor(Date.now() / 1000), status: "ok", windows: { "5h": { utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } }), { mode: 0o600 });
  f.usage.poke();
  const push = await a.waitFor((x) => x.t === "usage" && x.usage.claude?.state === "ok", "the push after the change");
  assert.equal(push.usage.claude.windows["5h"]?.utilization, 0.42);
  // subscribing twice keeps one subscription (one push per change, counted on a fresh value)
  a.send({ t: "usage.sub" });
  await new Promise((r) => setTimeout(r, 150));
  await new Promise((r) => setTimeout(r, 5)); // mtimeMs has ms resolution
  writeFileSync(join(f.dir, "claude-usage.json"), JSON.stringify({ updatedAt: Math.floor(Date.now() / 1000), windows: { "5h": { utilization: 0.7 } } }), { mode: 0o600 });
  f.usage.poke();
  await a.waitFor((x) => x.t === "usage" && x.usage.claude?.windows?.["5h"]?.utilization === 0.7, "the fresh push");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter((x) => x.t === "usage" && x.usage.claude?.windows?.["5h"]?.utilization === 0.7).length, 1, "one push for the fresh value, not one per sub");
});

test("[lc39] every usage frame carries serverNow: the injected clock at ITS send time, per subscriber", async () => {
  const subs: Set<(u: unknown) => void> = new Set();
  const usage = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } };
  const fakeUsage = {
    get: () => usage,
    poke: () => {},
    onChange: (cb: (u: unknown) => void) => { subs.add(cb); return () => void subs.delete(cb); },
    start: () => {}, stop: () => {},
  };
  const f = await start({ usage: fakeUsage as unknown as import("./usage.ts").UsageService });
  f.clock.t = 1_800_000_000_123;
  const a = await wsOpen(f);
  a.send({ t: "usage.sub" });
  const first = await a.waitFor((x) => x.t === "usage", "the initial usage frame");
  assert.equal(first.serverNow, 1_800_000_000_123, "the initial answer carries the clock");
  assert.ok(Number.isInteger(first.serverNow));
  // a later push: the clock moved between the two frames
  await until(() => subs.size === 1, "subscribed");
  f.clock.t = 1_800_000_090_456;
  for (const cb of subs) cb({ ...usage, claude: { state: "stale" } });
  const push = await a.waitFor((x) => x.t === "usage" && x.usage.claude?.state === "stale", "the push");
  assert.equal(push.serverNow, 1_800_000_090_456, "the push carries the clock of ITS send time");
  assert.equal(first.serverNow, 1_800_000_000_123, "the earlier frame is unchanged");
  // a second subscriber gets its own frame with the (frozen) clock
  const b = await wsOpen(f);
  b.send({ t: "usage.sub" });
  const bFirst = await b.waitFor((x) => x.t === "usage", "the second subscriber's initial frame");
  assert.equal(bFirst.serverNow, 1_800_000_090_456);
  await until(() => subs.size === 2, "both subscribed");
  for (const cb of subs) cb({ ...usage, claude: { state: "ok" } });
  const aPush = await a.waitFor((x) => x.t === "usage" && x.usage.claude?.state === "ok", "a's push");
  const bPush = await b.waitFor((x) => x.t === "usage" && x.usage.claude?.state === "ok", "b's push");
  assert.equal(aPush.serverNow, 1_800_000_090_456);
  assert.equal(bPush.serverNow, 1_800_000_090_456);
  assert.ok(a.frames.filter((x) => x.t === "usage").every((x) => Number.isFinite(x.serverNow)), "every usage frame has a finite serverNow");
});

test("the usage subscription ends when the connection closes (and poke happened on the first sub)", async () => {
  const subs: Set<(u: unknown) => void> = new Set();
  let pokes = 0;
  const fakeUsage = {
    get: () => ({ ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } }),
    poke: () => { pokes++; },
    onChange: (cb: (u: unknown) => void) => { subs.add(cb); return () => void subs.delete(cb); },
    start: () => {}, stop: () => {},
  };
  const f = await start({ usage: fakeUsage as unknown as import("./usage.ts").UsageService });
  const a = await wsOpen(f);
  a.send({ t: "usage.sub" });
  await until(() => subs.size === 1, "subscribed");
  a.send({ t: "usage.sub" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(pokes, 1, "poke happened on the FIRST subscription only");
  a.ws.close();
  await until(() => subs.size === 0, "subscription removed on close");
});

test("pane.history with ansi returns SGR-sanitized coloured text (scroll spike)", async () => {
  const f = await start();
  f.hubF.paneReadAnsiText = "plain \u001b[31mred\u001b[0m \u001b]52;c;secret=\u0007 \u001b[2J \u001b[38;2;1;2;3m truecolour\n\u009b44m c1\n";
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ansi: true });
  const fr = await c.waitFor((x) => x.t === "pane.history");
  assert.equal(fr.text, "plain \u001b[31mred\u001b[0m   \u001b[38;2;1;2;3m truecolour\n44m c1\n", "SGR kept; OSC 52, erase and C1 dropped (their digits stay plain text, no escape survives)");
  assert.equal(fr.truncated, false);
  assert.deepEqual(f.hubF.historyCalls, [{ name: "webui-test-1", pane: "w1:p1", instance: "inst-1", opts: { ansi: true } }]);
  // without ansi the request and the answer are exactly as before
  f.clock.t += 2000;
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  const fr2 = await c.waitFor((x) => x.t === "pane.history" && x.text === "canned history\n");
  assert.ok(fr2);
  assert.equal(f.hubF.historyCalls.at(-1)!.opts, undefined);
});

test("at most 4 concurrent ansi history reads server-wide; the cap frees on settle (scroll spike)", async () => {
  const f = await start();
  f.hubF.paneReadAnsiText = "colours\n";
  let release: () => void = () => {};
  f.hubF.historyHold = new Promise<void>((r) => { release = r; });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  const c = await wsOpen(f);
  const read = (cl: Client, pane: string) => cl.send({ t: "pane.history", session: "webui-test-1", pane, instance: "inst-1", ansi: true });
  read(a, "w1:p1");
  read(a, "w1:p2");
  read(b, "w1:p1");
  read(b, "w1:p2");
  await until(() => f.hubF.historyCalls.length === 4, "four ansi reads in flight");
  read(c, "w1:p1"); // the 5th, server-wide over the cap
  await c.waitFor((x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "history:webui-test-1/w1:p1");
  assert.equal(f.hubF.historyCalls.length, 4, "the 5th never reached the hub");
  release();
  await until(() => [...a.frames, ...b.frames].filter((x) => x.t === "pane.history").length === 4, "all four answered");
  f.clock.t += 2000; // past the pane cooldown for c
  read(c, "w1:p1");
  await c.waitFor((x: Frame) => x.t === "pane.history");
  assert.equal(f.hubF.historyCalls.length, 5, "the cap freed after the four settled");
});

test("pane.history with ansi and NO scrollback falls back to the text read and says so with note:text", async () => {
  const f = await start();
  f.hubF.hasScrollback = false;
  f.hubF.paneReadText = "line\u001b[31m1\u001b[0m\n\u0007bell\u009d52;c;?";
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ansi: true });
  const fr = await c.waitFor((x) => x.t === "pane.history");
  assert.equal(fr.text, "line[31m1[0m\nbell52;c;?", "the fallback text is stripHistory-sanitized, not SGR-sanitized");
  assert.equal(fr.note, "text");
  assert.equal(f.hubF.historyCalls.at(-1)!.opts, undefined, "the fallback read is the plain text read");
});

test("pane.history with ansi and scrollback (true or unknown) keeps the ansi read and has no note", async () => {
  const f = await start();
  f.hubF.paneReadAnsiText = "plain \u001b[31mred\u001b[0m\n";
  const c = await wsOpen(f);
  f.hubF.hasScrollback = true;
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ansi: true });
  const fr = await c.waitFor((x) => x.t === "pane.history");
  assert.deepEqual(f.hubF.historyCalls.at(-1)!.opts, { ansi: true });
  assert.equal(fr.text, "plain \u001b[31mred\u001b[0m\n");
  assert.equal("note" in fr, false);
  f.clock.t += 2000;
  f.hubF.hasScrollback = undefined;
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ansi: true });
  const fr2 = await c.waitFor((x) => x.t === "pane.history" && c.frames.filter((y) => y.t === "pane.history").length >= 2);
  assert.deepEqual(f.hubF.historyCalls.at(-1)!.opts, { ansi: true });
  assert.equal("note" in fr2, false);
});

test("a history request without ansi ignores hasScrollback entirely", async () => {
  const f = await start();
  f.hubF.hasScrollback = false;
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  const fr = await c.waitFor((x) => x.t === "pane.history");
  assert.deepEqual(f.hubF.historyCalls.at(-1)!.opts, undefined);
  assert.equal("note" in fr, false);
});

test("a fallback read does not use an ansi concurrency slot", async () => {
  const f = await start();
  let release: () => void = () => {};
  f.hubF.historyHold = new Promise<void>((r) => { release = r; });
  f.hubF.hasScrollback = true;
  const b = await wsOpen(f);
  const cc = await wsOpen(f);
  const ansi = (cl: typeof b, pane: string) => cl.send({ t: "pane.history", session: "webui-test-1", pane, instance: "inst-1", ansi: true });
  ansi(b, "w1:p1");
  ansi(b, "w1:p2");
  ansi(cc, "w1:p1");
  ansi(cc, "w1:p2");
  await until(() => f.hubF.historyCalls.length === 4, "four ansi reads held");
  ansi(b, "w1:p3"); // the 5th: over the ansi cap
  await b.waitFor((x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "history:webui-test-1/w1:p3");
  assert.equal(f.hubF.historyCalls.length, 4);
  // the fallback: a fresh connection (p3's cooldown is per connection), hasScrollback now false
  f.hubF.hasScrollback = false;
  const d = await wsOpen(f);
  d.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p3", instance: "inst-1", ansi: true });
  await until(() => f.hubF.historyCalls.length === 5, "the fallback read reached the hub despite the full ansi cap");
  release();
  const fr = await d.waitFor((x: Frame) => x.t === "pane.history");
  assert.equal(fr.note, "text");
});

// --- pane.conversation (deep history [lc44] P2d): wiring -------------------------------------

import type { ConversationReader, ConversationResult } from "./conversation.ts";
import { createConversationReader } from "./conversation.ts";

/** A reader fake that records calls and answers with a programmed result. */
const fakeReader = (): ConversationReader & {
  calls: Array<{ path: string; root: string }>;
  hold?: Promise<void>;
  result: ConversationResult;
} => {
  const r = {
    calls: [] as Array<{ path: string; root: string }>,
    hold: undefined as Promise<void> | undefined,
    result: { ok: true, text: "conv text", truncated: false, version: "a".repeat(32), cached: false } as ConversationResult,
    read(path: string, root: string): Promise<ConversationResult> {
      r.calls.push({ path, root });
      const hold = r.hold;
      const result = r.result;
      return (hold ? hold.then(() => result) : Promise.resolve(result)) as Promise<ConversationResult>;
    },
  };
  return r as never;
};

const convReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });

const conversationCount = (c: Client): number => c.frames.filter((x) => x.t === "pane.conversation").length;

test("pane.conversation: ok reply with text/truncated/version; the reader gets the hub path and the server root", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/tmp/fixture-root/sessions/abc.jsonl";
  const c = await wsOpen(f);
  convReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.conversation", "ok reply");
  assert.equal(fr.text, "conv text");
  assert.equal(fr.truncated, false);
  assert.equal(fr.version, "a".repeat(32));
  assert.deepEqual(reader.calls, [{ path: "/tmp/fixture-root/sessions/abc.jsonl", root: "/tmp/fixture-root" }]);
  assert.deepEqual(f.hubF.agentSessionPathCalls, [["webui-test-1", "w1:p1", "inst-1"]], "the handler asks with exactly (session, pane, instance)");
});

test("pane.conversation: the same version gets same:true and no text; a STALE version gets text and no same", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  convReq(c, { version: "a".repeat(32) });
  const fr = await c.waitFor((x) => x.t === "pane.conversation", "same reply");
  assert.equal(fr.same, true);
  assert.equal(fr.version, "a".repeat(32));
  assert.equal("text" in fr, false);
  assert.equal(reader.calls.length, 1, "the version compare needs the fresh read");
  f.clock.t += 2000; // past the cooldown for a second round
  convReq(c, { version: "b".repeat(32) }); // STALE: not the version the reader returns
  await c.waitFor((x) => x.t === "pane.conversation" && c.frames.filter((y) => y.t === "pane.conversation").length >= 2, "stale version reply");
  const fr2 = c.frames.filter((x) => x.t === "pane.conversation").at(-1)!;
  assert.equal(fr2.text, "conv text");
  assert.equal("same" in fr2, false, "a stale version never answers same:true");
});

test("pane.conversation: {ok:false} -> no_conversation; a rejected read -> failed", async () => {
  const reader = fakeReader();
  reader.result = { ok: false };
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  convReq(c);
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "conversation:webui-test-1/w1:p1", "reader refusal -> no_conversation");
  // a REJECTED read (should not happen) answers failed, still with no detail
  const boom = fakeReader();
  (boom as unknown as { read: () => Promise<ConversationResult> }).read = () => Promise.reject(new Error("boom"));
  const f2 = await start({ conversation: { reader: boom, root: "/tmp/fixture-root" } });
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c2 = await wsOpen(f2);
  convReq(c2);
  await c2.waitFor((x) => x.t === "error" && x.code === "failed" && x.ref === "conversation:webui-test-1/w1:p1", "a rejected read -> failed");
});

test("pane.conversation: the server-wide slot is released on {ok:false} and on a rejected read", async () => {
  // after a reader refusal, two further reads on other panes are accepted and a third is
  // refused: the failed read must not have kept its slot
  const reader = fakeReader();
  reader.result = { ok: false };
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  convReq(c, { pane: "w1:p1" });
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation", "the refused read");
  reader.result = { ok: true, text: "t", truncated: false, version: "a".repeat(32), cached: false };
  let release!: () => void;
  reader.hold = new Promise<void>((r) => (release = r));
  convReq(c, { pane: "w1:p2" });
  convReq(c, { pane: "w1:p3" });
  await until(() => reader.calls.length === 3, "two reads accepted after the refusal (the slot was released)");
  convReq(c, { pane: "w1:p4" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "conversation:webui-test-1/w1:p4", "the cap is full again");
  release();

  // same pinning for the rejected-read path: a reader that rejects exactly once, then holds
  const boom = fakeReader();
  let rejected = false;
  const boomRead = boom.read.bind(boom);
  boom.read = (path: string, root: string): Promise<ConversationResult> => {
    if (!rejected) {
      rejected = true;
      return Promise.reject(new Error("boom"));
    }
    return boomRead(path, root);
  };
  const f2 = await start({ conversation: { reader: boom, root: "/tmp/fixture-root" } });
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c2 = await wsOpen(f2);
  convReq(c2, { pane: "w1:p1" });
  await c2.waitFor((x) => x.t === "error" && x.code === "failed", "the rejected read");
  boom.result = { ok: true, text: "t", truncated: false, version: "a".repeat(32), cached: false };
  let release2!: () => void;
  boom.hold = new Promise<void>((r) => (release2 = r));
  convReq(c2, { pane: "w1:p2" });
  convReq(c2, { pane: "w1:p3" });
  // the rejected read never reached the reader, so two ACCEPTED reads = calls.length 2
  await until(() => boom.calls.length === 2, "two reads accepted after the rejection (the slot was released)");
  convReq(c2, { pane: "w1:p4" });
  await c2.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "conversation:webui-test-1/w1:p4", "the cap is full again");
  release2();
});

test("pane.conversation: no hub path or no conversation dep is no_conversation and the reader is NOT called", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = undefined;
  const c = await wsOpen(f);
  convReq(c);
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation", "no path -> no_conversation");
  assert.equal(reader.calls.length, 0);
  const f2 = await start(); // no conversation dep
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c2 = await wsOpen(f2);
  convReq(c2);
  await c2.waitFor((x) => x.t === "error" && x.code === "no_conversation", "no dep -> no_conversation");
});

test("pane.conversation: cooldown per pane; another pane is not blocked", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  convReq(c);
  await c.waitFor((x) => x.t === "pane.conversation", "first read");
  convReq(c);
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "conversation:webui-test-1/w1:p1", "same pane within 2 s -> limit");
  convReq(c, { pane: "w1:p2" });
  const fr = await c.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p2", "another pane is not blocked");
  assert.equal(fr.text, "conv text");
});

test("pane.conversation: the server-wide cap is 2; the slot is free again after they settle", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  let release!: () => void;
  reader.hold = new Promise<void>((r) => (release = r));
  const b = await wsOpen(f);
  const cc = await wsOpen(f);
  convReq(b, { pane: "w1:p1" });
  convReq(b, { pane: "w1:p2" });
  await until(() => reader.calls.length === 2, "two reads held");
  convReq(cc, { pane: "w1:p3" }); // a different connection: not the per-connection cap
  await cc.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "conversation:webui-test-1/w1:p3", "server-wide cap");
  assert.equal(reader.calls.length, 2, "the third never reached the reader");
  release();
  await b.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p1", "first settles");
  await b.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p2", "second settles");
  // no clock bump: cc's first p3 request was refused by the CAP, so no cooldown was set;
  // the retry must succeed as-is (pinning that refusals do not arm the cooldown)
  convReq(cc, { pane: "w1:p3" });
  await cc.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p3", "the slot is free again");
});

test("pane.conversation shares the per-connection in-flight cap with pane.history", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  let release!: () => void;
  f.hubF.historyHold = new Promise<void>((r) => (release = r)); // two history reads hang
  const c = await wsOpen(f);
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "pane.history", session: "webui-test-1", pane: "w1:p2", instance: "inst-1" });
  await until(() => f.hubF.historyCalls.length === 2, "two history reads in flight");
  convReq(c, { pane: "w1:p3" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "conversation:webui-test-1/w1:p3", "the shared cap refuses the conversation read");
  assert.equal(reader.calls.length, 0);
  release();
});

test("pane.conversation end to end with the REAL reader over a temp sessions dir", async () => {
  const base = realpathSync(tmpDir("conv-ws-"));
  const root = join(base, ".pi", "agent", "sessions");
  mkdirSync(root, { recursive: true });
  chmodSync(root, 0o700);
  chmodSync(base, 0o700); // the host umask is 0002: the reader refuses group-writable
  const file = join(root, "s1.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "message", message: { role: "user", content: "hello conv" } })}\n${JSON.stringify({ type: "custom_message", display: true, content: "custom note" })}\n`);
  chmodSync(file, 0o600);
  try {
    const f = await start({ conversation: { reader: createConversationReader({ home: base }), root } });
    f.hubF.agentSessionPath = file;
    const c = await wsOpen(f);
    convReq(c);
    const fr = await c.waitFor((x) => x.t === "pane.conversation", "first read");
    assert.ok(fr.text.includes("hello conv"));
    assert.ok(fr.text.includes("custom note"), "a display:true custom_message renders");
    assert.equal(fr.truncated, false);
    f.clock.t += 2000; // the cooldown is per pane: the version compare needs a real second read
    convReq(c, { version: fr.version });
    await c.waitFor((x) => x.t === "pane.conversation" && x.same === true && conversationCount(c) >= 2, "same:true on the second read");
    appendFileSync(file, `${JSON.stringify({ type: "message", message: { role: "user", content: "appended line" } })}\n`);
    chmodSync(file, 0o600);
    f.clock.t += 2000;
    convReq(c);
    await c.waitFor((x) => x.t === "pane.conversation" && conversationCount(c) >= 3, "the third read after the append");
    const fr3 = c.frames.filter((x) => x.t === "pane.conversation").at(-1)!;
    assert.ok(fr3.text.includes("appended line"));
    assert.notEqual(fr3.version, fr.version, "a changed file gets a new version");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// --- team start wiring (start team spec, B5b) ----------------------------------------------------

test("session.new with a team reaches the lifecycle with it; Solo reaches it without the key", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "session.new", name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer", "backend"] } });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new" && (x[4] !== undefined || x.length > 4)), "the new call was recorded");
  const row = f.lifecycleF.calls.find((x) => x[0] === "new")!;
  assert.deepEqual(row[4], { roles: ["explorer", "backend"] }, "the team travels to the lifecycle");
  const c2 = await wsOpen(f);
  c2.send({ t: "session.new", name: "webui-test-2", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new" && x[1] === "webui-test-2"), "the solo call was recorded");
  const soloRow = f.lifecycleF.calls.find((x) => x[0] === "new" && x[1] === "webui-test-2")!;
  assert.equal(soloRow.length, 4, "Solo has no 5th element: no team key");
});

test("logout-all cancels running team starts", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const before = f.lifecycleF.cancelCalls();
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  assert.ok(f.lifecycleF.cancelCalls() > before, "cancelTeams ran on logout-all");
  void c;
});

test("[af2-edge A1-6] a throw inside a message handler answers failed and keeps the connection open", async () => {
  const throwing = { known() { throw new Error("boom"); } } as unknown as WorkService;
  const f = await start({ works: throwing });
  const c = await wsOpen(f);
  c.send({ t: "work.sub", session: "webui-test-1" });
  const err = await c.waitFor((x) => x.t === "error" && x.code === "failed", "failed error");
  assert.equal(err.code, "failed");
  const internal = () => f.auditLines.filter((l) => l.includes('"internal_error"'));
  await until(() => internal().length === 1, "internal_error audit line");
  const row = JSON.parse(internal()[0]!);
  assert.equal(row.name, "Error");
  assert.equal(row.code, "ws");
  assert.ok(!internal()[0]!.includes("boom"), "the error message is never logged");
  c.send({ t: "work.sub", session: "webui-test-1" }); // same second: rate-limited
  await until(() => c.frames.filter((x) => x.t === "error" && x.code === "failed").length === 2, "second failed error");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(internal().length, 1, "two throws in one second audit once");
  f.clock.t += 1001;
  c.send({ t: "work.sub", session: "webui-test-1" });
  await until(() => c.frames.filter((x) => x.t === "error" && x.code === "failed").length === 3, "third failed error");
  await until(() => internal().length === 2, "the next second audits again");
  c.send({ t: "list.sub" });
  await c.waitFor((x) => x.t === "list" && x.sessions, "connection alive after a throwing handler");
});
