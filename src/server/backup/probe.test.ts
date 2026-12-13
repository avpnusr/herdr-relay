import { after, test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { serviceRunning } from "./probe.ts";

const servers: net.Server[] = [];
after(() => { for (const s of servers) { try { s.close(); } catch { /* already closed */ } } });

const listenLoopback = (): Promise<number> => new Promise((resolve, reject) => {
  const s = net.createServer(() => {});
  servers.push(s);
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => resolve((s.address() as net.AddressInfo).port));
});

const closeServer = (s: net.Server): Promise<void> => new Promise((resolve) => { s.close(() => resolve()); });

test("a real listener on 127.0.0.1 makes the default connect return true", async () => {
  const port = await listenLoopback();
  assert.equal(await serviceRunning({ port }), true);
});

test("no listener returns false quickly", async () => {
  const port = await listenLoopback();
  const s = servers.pop();
  if (!s) throw new Error("no server");
  await closeServer(s);
  const t0 = Date.now();
  assert.equal(await serviceRunning({ port, timeoutMs: 500 }), false);
  assert.ok(Date.now() - t0 < 2000, `refused connects should be fast, took ${Date.now() - t0}ms`);
});

test("probes 127.0.0.1 and ::1 with an injected connect (records the calls)", async () => {
  const calls: string[] = [];
  const r = await serviceRunning({ port: 1234, connect: async (host) => { calls.push(host); return false; } });
  assert.equal(r, false);
  assert.ok(calls.includes("127.0.0.1"), `calls: ${calls.join(",")}`);
  assert.ok(calls.includes("::1"), `calls: ${calls.join(",")}`);
  assert.equal(calls.length, 2);
});

test("a configured host is probed only if it is a local interface address and not a wildcard or loopback name", async () => {
  const calls: string[] = [];
  const connect = async (host: string): Promise<boolean> => { calls.push(host); return false; };
  const localAddrs = (): string[] => ["192.168.1.5", "10.0.0.2"];
  await serviceRunning({ port: 1, host: "192.168.1.5", connect, localAddrs });
  assert.ok(calls.includes("192.168.1.5"), `calls: ${calls.join(",")}`);
  calls.length = 0;
  await serviceRunning({ port: 1, host: "0.0.0.0", connect, localAddrs });
  await serviceRunning({ port: 1, host: "::", connect, localAddrs });
  await serviceRunning({ port: 1, host: "", connect, localAddrs });
  await serviceRunning({ port: 1, host: "localhost", connect, localAddrs });
  await serviceRunning({ port: 1, host: "127.0.0.1", connect, localAddrs });
  await serviceRunning({ port: 1, host: "203.0.113.9", connect, localAddrs });
  assert.deepEqual([...new Set(calls)].sort(), ["127.0.0.1", "::1"]);
});

test("any successful connect returns true", async () => {
  assert.equal(await serviceRunning({ port: 1, connect: async (host) => host === "::1" }), true);
  assert.equal(await serviceRunning({ port: 1, connect: async () => true }), true);
});

test("a hung connect (injected, never resolves) returns false after timeoutMs (50 ms)", async () => {
  const t0 = Date.now();
  const r = await serviceRunning({ port: 1, timeoutMs: 50, connect: (): Promise<boolean> => new Promise(() => {}) });
  assert.equal(r, false);
  const took = Date.now() - t0;
  assert.ok(took >= 50, `should wait the full timeout, took ${took}ms`);
  assert.ok(took < 2000, `should not hang, took ${took}ms`);
});
