import { tmpDir } from "../testtmp.ts";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { connect, createServer, type Server, type Socket } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HerdrSocket, requestOnce } from "./socket.ts";

const fakeBin = fileURLToPath(new URL("../fakeherdr.mjs", import.meta.url));
let dir: string;
const servers: ChildProcess[] = [];
const rawServers: Server[] = [];
const rawPath = () => join(dir, "cfg", "herdr", "sessions", "webui-test-1", "raw.sock"); // also under the XDG root
// a tiny raw server for the loss shapes fakeherdr cannot produce (destroy, garbage, no-id)
async function startRaw(onData: (conn: Socket, line: string) => void): Promise<import("node:net").Server> {
  for (const s of rawServers) { try { s.close(); } catch { /* already gone */ } }
  rawServers.length = 0;
  try { rmSync(rawPath()); } catch { /* nothing there */ }
  const server = createServer((conn) => {
    conn.on("error", () => {}); // a client reset must never crash the server
    conn.setEncoding("utf8");
    conn.on("data", (d) => {
      for (const line of String(d).split("\n")) if (line.trim() !== "") onData(conn, line);
    });
  });
  await new Promise<void>((r) => server.listen(rawPath(), r));
  rawServers.push(server);
  return server;
}
const sockPath = () => join(dir, "cfg", "herdr", "sessions", "webui-test-1", "herdr.sock"); // under the XDG root

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(f: () => boolean, ms = 3000, what = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return;
    await sleep(20);
  }
  assert.ok(false, `timeout waiting for ${what}`);
}
// The only reliable readiness check: a stale socket file from a previous server
// still exists, so existsSync() lies. Connect and immediately close.
async function waitListening(path: string, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise<boolean>((res) => {
      const c = connect(path);
      c.once("connect", () => {
        c.destroy();
        res(true);
      });
      c.once("error", () => res(false));
    });
    if (ok) return;
    await sleep(20);
  }
  assert.ok(false, "socket server not listening");
}

async function startServer(state: Record<string, unknown>, path = sockPath()) {
  for (const s of servers) s.kill(); // one socket path, one live server at a time
  servers.length = 0;
  await sleep(50);
  writeFileSync(join(dir, "cfg", "herdr-webui", "fakeherdr-state.json"), JSON.stringify(state));
  const server = spawn(process.execPath, [fakeBin, "socket", path], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server); // killed in after(): leaked children would hang node --test
  await waitListening(path);
  return path;
}

before(() => {
  dir = tmpDir("herdr-sock-");
  // ONE config-root rule everywhere (fix round 3): XDG_CONFIG_HOME absolute+set wins,
  // so the sockets live under it; HOME stays different on purpose (like the e2e)
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  mkdirSync(join(dir, "cfg", "herdr", "sessions", "webui-test-1"), { recursive: true });
  mkdirSync(join(dir, "home", ".config", "herdr", "sessions", "webui-test-1"), { recursive: true });
  process.env.HOME = join(dir, "home"); // differs from XDG_CONFIG_HOME: the check must follow XDG
  process.env.XDG_CONFIG_HOME = join(dir, "cfg"); // the fake herdr reads its state from here
  chmodSync(fakeBin, 0o755);
});
after(async () => {
  for (const s of servers) {
    try {
      s.kill("SIGKILL"); // cleanup: nothing may survive the file
    } catch {
      /* already gone */
    }
  }
  for (const s of rawServers) { try { s.close(); } catch { /* already gone */ } }
  // a dying server can still write into `dir`: wait for real death before rm
  const end = Date.now() + 3000;
  while (Date.now() < end && servers.some((s) => s.pid !== undefined && alive(s.pid))) await sleep(20);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test("requestOnce resolves over fresh connections and rejects error codes", async () => {
  await startServer({ snapshot: { version: "0.9.5", protocol: 22 } });
  const pong = await requestOnce<{ type: string }>(sockPath(), "ping");
  assert.equal(pong.type, "pong");
  const snap = await requestOnce<{ type: string; snapshot: unknown }>(sockPath(), "session.snapshot");
  assert.equal(snap.type, "session_snapshot");
  assert.deepEqual(snap.snapshot, { version: "0.9.5", protocol: 22 });
  await assert.rejects(requestOnce(sockPath(), "fail"), /nope/);
});

test("herdr serves ONE request per connection: a second request on the same socket fails", async () => {
  await startServer({ snapshot: { version: "0.9.5", protocol: 22 } });
  const s = new HerdrSocket(sockPath());
  await s.request("ping"); // reply, then the server ends the connection (real 0.9.5 behavior)
  await assert.rejects(s.request("session.snapshot"), /failed/); // the pin: why requestOnce exists
  s.close();
});

test("socket subscribe reports onLost on events_lost", async () => {
  await startServer({
    events: [
      { event: "pane_created", data: { pane_id: "w1:p2" } },
      { event: "events_lost", data: {} },
    ],
  });
  const s = new HerdrSocket(sockPath());
  const events: unknown[] = [];
  const lost = new Promise<void>((r) => s.subscribe([{ type: "pane.created" }], (e) => events.push(e), () => r()));
  await lost;
  assert.equal((events[0] as any).event, "pane_created");
  s.close();
});

test("socket fires onLost when the connection drops", async () => {
  await startServer({ events: [] });
  const s = new HerdrSocket(sockPath());
  const lost = new Promise<void>((r) => s.subscribe([{ type: "pane.created" }], () => {}, () => r()));
  servers.at(-1)!.kill();
  await lost;
});

test("socket refuses a path that is not a socket or not under the config dir", async () => {
  const notSocket = join(dir, "cfg", "herdr", "notasock.txt"); // under the XDG root, but a plain file
  writeFileSync(notSocket, "hello");
  const outside = join(dir, "outside.sock");
  await startServer({ events: [] }, outside);
  await assert.rejects(new HerdrSocket(notSocket).request("ping"), /failed/);
  await assert.rejects(new HerdrSocket(outside).request("ping"), /failed/);
  await assert.rejects(requestOnce(notSocket, "ping"), /failed/);
  await assert.rejects(requestOnce(outside, "ping"), /failed/);
});

test("socket destroyed mid-request rejects immediately and fires onLost (no stale tree)", async () => {
  await startServer({ hangMethod: "ping" });
  const s = new HerdrSocket(sockPath());
  const lost = new Promise<void>((r) => s.subscribe([{ type: "pane.created" }], () => {}, () => r()));
  const t0 = Date.now();
  const p = requestOnce(sockPath(), "ping"); // fresh connection, like the hub's ping
  await sleep(150);
  servers.at(-1)!.kill();
  await assert.rejects(p, /failed/);
  await lost;
  assert.ok(Date.now() - t0 < 2000, `rejected after ${Date.now() - t0}ms, long before the 10s timeout`);
});

test("socket read buffer is capped at 8 MB", async () => {
  await startServer({ bigLineMethod: "ping" });
  await assert.rejects(requestOnce(sockPath(), "ping"), /failed/);
});

test("a late or stray reply is dropped, never an event", async () => {
  await startServer({ lateReply: true, strayReply: true });
  const s = new HerdrSocket(sockPath());
  const events: unknown[] = [];
  s.subscribe([{ type: "pane.created" }], (e) => events.push(e), () => {});
  await assert.rejects(s.request("fail"), /nope/); // error + late line, then the server ends the connection
  await sleep(150);
  assert.equal(events.filter((e: any) => e.id !== undefined).length, 0, "a reply line was routed to event handlers");
  s.close();
});

test("herdr error codes are pattern-checked before use", async () => {
  await startServer({ failCode: "NOT A CODE!" });
  await assert.rejects(requestOnce(sockPath(), "fail"), /failed/);
});

test("a failed or interrupted subscribe fires onLost exactly once", async () => {
  await startServer({ hangMethod: "events.subscribe" });
  const s = new HerdrSocket(sockPath());
  let lost = 0;
  s.subscribe([{ type: "pane.created" }], () => {}, () => {
    lost++;
  });
  await sleep(150);
  servers.at(-1)!.kill(); // the connection closes without a reply: close and rejection both want onLost
  await sleep(250);
  assert.equal(lost, 1, `onLost fired ${lost} times`);
  s.close();
});

test("unsubscribing disarms onLost: a swapped-out pending subscribe cannot tear down the new one", async () => {
  await startServer({ hangMethod: "events.subscribe" }); // the subscribe request never completes
  const s = new HerdrSocket(sockPath());
  let lost = 0;
  const unsub = s.subscribe([{ type: "pane.created" }], () => {}, () => {
    lost++;
  });
  unsub(); // the subscription is intentionally gone (the hub swaps sockets)
  await sleep(150);
  servers.at(-1)!.kill(); // the pending request now fails with the connection
  await sleep(250);
  assert.equal(lost, 0, `onLost fired ${lost} times after the unsubscribe`);
  s.close();
});

test("checkSocketPath follows the one config-root rule: XDG when absolute+set, else HOME/.config", async () => {
  const { checkSocketPath, herdrConfigRoot } = await import("./socket.ts");
  const mk = (base: string) => {
    const p = join(base, "herdr", "sessions", "x", "herdr.sock");
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "x");
    chmodSync(p, 0o755);
    return p;
  };
  const env = { HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "cfg") };
  assert.equal(herdrConfigRoot(env), join(dir, "cfg"));
  await assert.rejects(checkSocketPath(mk(join(dir, "cfg")), env), /failed/); // not a socket, but the PATH is accepted...
  // ...while a HOME-rooted path is rejected outright while XDG is set:
  const homeSock = mk(join(dir, "home", ".config"));
  await assert.rejects(checkSocketPath(homeSock, env), /failed/, "XDG set: the HOME root is not the config root");
  // XDG unset: the HOME root applies
  const env2 = { HOME: join(dir, "home") };
  assert.equal(herdrConfigRoot(env2), join(dir, "home", ".config"));
  // a relative XDG is ignored (not a root)
  assert.equal(herdrConfigRoot({ HOME: "/h", XDG_CONFIG_HOME: "relative" }), "/h/.config");
  // neither root derivable: empty
  assert.equal(herdrConfigRoot({}), "");
});

// --- requestOnce ack mode (reply-box T3): unconfirmed after the write, failed before ---

test("ack: success resolves and a herdr error keeps its code (like without ack)", async () => {
  await startServer({});
  const res = await requestOnce<{ type: string }>(sockPath(), "ping", undefined, undefined, { ack: true });
  assert.equal(res.type, "pong");
  await assert.rejects(requestOnce(sockPath(), "fail", undefined, undefined, { ack: true }), /nope/);
});

test("ack: after the write was confirmed, every loss is unconfirmed", async () => {
  await startRaw((conn) => conn.destroy()); // reads the request, then destroys the connection
  await assert.rejects(requestOnce(rawPath(), "ping", undefined, undefined, { ack: true }), /unconfirmed/);
  await startRaw(() => {}); // never answers: only the timeout ends it
  await assert.rejects(requestOnce(rawPath(), "ping", undefined, undefined, { ack: true, timeoutMs: 50 }), /unconfirmed/);
  await startRaw((conn) => conn.write("this is not json\n")); // garbage reply line
  await assert.rejects(requestOnce(rawPath(), "ping", undefined, undefined, { ack: true }), /unconfirmed/);
  await startRaw((conn) => conn.write(JSON.stringify({ type: "agent_prompted" }) + "\n")); // a reply without id
  await assert.rejects(requestOnce(rawPath(), "ping", undefined, undefined, { ack: true }), /unconfirmed/);
});

test("ack: a huge unterminated reply overflows the buffer to unconfirmed", async () => {
  await startServer({ bigLineMethod: "agent.prompt" });
  await assert.rejects(requestOnce(sockPath(), "agent.prompt", { target: "w1:p1", text: "hi" }, undefined, { ack: true, timeoutMs: 5000 }), /unconfirmed/);
});

test("ack: before the write, failures stay failed (refused connect, non-socket path)", async () => {
  // a SIGKILLed server leaves its socket file: the connect is refused before anything is written
  // (server.close() unlinks the file on this Node, so the process must die instead; a FRESH path:
  // a raw server of an earlier test still listening on rawPath would answer waitListening)
  const refused = join(dir, "cfg", "herdr", "sessions", "webui-test-1", "refused.sock");
  await startServer({}, refused);
  const server = servers[servers.length - 1]!;
  server.kill("SIGKILL");
  await new Promise<void>((r) => server.once("exit", r));
  assert.ok(existsSync(refused), "the socket file survives the kill: ECONNREFUSED, not a vanished file");
  await assert.rejects(requestOnce(refused, "ping", undefined, undefined, { ack: true, timeoutMs: 500 }), /failed/);
  const notSocket = join(dir, "cfg", "herdr", "notasock2.txt"); // under the root, but a plain file
  writeFileSync(notSocket, "x");
  await assert.rejects(requestOnce(notSocket, "ping", undefined, undefined, { ack: true }), /failed/);
});

test("without ack the same losses stay failed (byte-for-byte unchanged behaviour)", async () => {
  await startRaw((conn) => conn.destroy());
  await assert.rejects(requestOnce(rawPath(), "ping"), /failed/);
  await startRaw(() => {});
  await assert.rejects(requestOnce(rawPath(), "ping", undefined, undefined, { timeoutMs: 50 }), /failed/);
  await startRaw((conn) => conn.write("garbage\n"));
  await assert.rejects(requestOnce(rawPath(), "ping"), /failed/);
});

// --- [lc35] T5: a /proc/<pid>/root is never a config root (A2) ---

test("a /proc/<pid>/root XDG root is refused outright, everywhere the root is derived", async () => {
  const { checkSocketPath, herdrConfigRoot } = await import("./socket.ts");
  const { setReachDataDir } = await import("./cli.ts");
  setReachDataDir(join(dir, "appdata")); // the trusted data dir for the reach-root check
  // herdrConfigRoot is the ONE place where the wide PROC check is the only defence: every
  // /proc shape must refuse, including the resolved-path forms (self, task/tid, cwd, //, /./)
  for (const bad of [
    "/proc/4242/root/cfg", "/proc/1/root", "/proc/4242/root/cfg/herdr/sessions/x/herdr.sock",
    "/proc/self/root/cfg", "//proc/1/root/cfg", "/proc/1/./root/cfg",
    "/proc/42/task/42/root/cfg", "/proc/42/cwd/cfg", "/proc/42/root/cfg/../x",
  ]) {
    assert.throws(() => herdrConfigRoot({ HOME: "/h", XDG_CONFIG_HOME: bad }), /failed/, `root ${bad}`);
    await assert.rejects(checkSocketPath(`/proc/4242/root/cfg/herdr/sessions/x/herdr.sock`, { HOME: "/h", XDG_CONFIG_HOME: bad }), /failed/, `socket check ${bad}`);
  }
  await assert.rejects(checkSocketPath("/proc/4242/root/cfg/herdr/sessions/x/herdr.sock", { HOME: "/h", XDG_CONFIG_HOME: "/proc/4242/root/cfg" }), /failed/);
  // a synthetic reach root still works like any other absolute root (the GUARD behaviour for normal roots)
  const mk = (base: string) => {
    const p = join(base, "herdr", "sessions", "x", "herdr.sock");
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "x");
    chmodSync(p, 0o755);
    return p;
  };
  const reach = join(dir, "appdata", "r", "abcd1234");
  await assert.rejects(checkSocketPath(mk(reach), { HOME: "/h", XDG_CONFIG_HOME: reach }), /failed/, "not a socket, but the PATH is accepted");
  assert.equal(herdrConfigRoot({ HOME: "/h", XDG_CONFIG_HOME: reach }), reach);
});
