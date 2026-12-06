import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createECDH, randomBytes } from "node:crypto";
import { createPushSender, outcomeOf, type PushSender } from "./pushsender.ts";

const servers: http.Server[] = [];
type Hit = { headers: http.IncomingHttpHeaders; body: Buffer; url: string };
const sink = async (handler: (req: http.IncomingMessage, res: http.ServerResponse, hit: Hit) => void): Promise<{ url: string; hits: Hit[]; server: http.Server }> => {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const hit = { headers: req.headers, body: Buffer.concat(chunks), url: req.url ?? "" };
      hits.push(hit);
      handler(req, res, hit);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, server };
};
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

const recipient = createECDH("prime256v1");
recipient.generateKeys();
const target = (endpoint: string) => ({
  endpoint,
  p256dh: recipient.getPublicKey().toString("base64url"),
  auth: randomBytes(16).toString("base64url"),
});
const server = createECDH("prime256v1");
server.generateKeys();
const keys = { publicKey: server.getPublicKey().toString("base64url"), privateKey: server.getPrivateKey().toString("base64url") };
const SUBJECT = "https://herdr.example.org";
const mk = (extra: Partial<Parameters<typeof createPushSender>[0]> = {}): PushSender =>
  createPushSender({ subject: SUBJECT, ...keys, transport: http.request as never, ...extra });
const opts = { ttl: 3600, urgency: "high" as const };
const PAYLOAD = JSON.stringify({ v: 1, kind: "test" });

test("outcomeOf table", () => {
  for (const s of [200, 201, 202, 204]) assert.equal(outcomeOf(s), "ok", String(s));
  for (const s of [404, 410]) assert.equal(outcomeOf(s), "gone", String(s));
  for (const s of [400, 403, 413]) assert.equal(outcomeOf(s), "rejected", String(s));
  for (const s of [100, 301, 302, 304, 401, 405, 429, 500, 502, 503, 0, NaN]) assert.equal(outcomeOf(s), "failed", String(s));
});

test("the request carries encryption, ttl, urgency and a VAPID header for the endpoint origin", async () => {
  const s = await sink((_q, res) => res.writeHead(201).end());
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await mk().send(target(`${s.url}/x`), PAYLOAD, opts), "ok");
  assert.equal(s.hits.length, 1);
  const h = s.hits[0];
  assert.equal(h.url, "/x");
  assert.equal(h.headers["content-encoding"], "aes128gcm");
  assert.equal(h.headers.ttl, "3600");
  assert.equal(h.headers.urgency, "high");
  assert.ok(h.body.length >= PAYLOAD.length + 16, `body ${h.body.length}`);
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(String(h.headers.authorization));
  assert.ok(m, "authorization shape");
  assert.equal(m[2], keys.publicKey);
  const claims = JSON.parse(Buffer.from(m[1].split(".")[1], "base64url").toString());
  assert.equal(claims.aud, s.url);
  assert.equal(claims.sub, SUBJECT);
  assert.ok(claims.exp > now && claims.exp <= now + 12 * 3600 + 5, `exp ${claims.exp - now}`);
});

test("urgency normal and the status mapping come back through send", async () => {
  for (const [status, want] of [[404, "gone"], [410, "gone"], [403, "rejected"], [429, "failed"], [503, "failed"], [200, "ok"]] as const) {
    const s = await sink((_q, res) => res.writeHead(status).end());
    assert.equal(await mk().send(target(`${s.url}/x`), PAYLOAD, { ttl: 60, urgency: "normal" }), want, String(status));
    assert.equal(s.hits[0].headers.urgency, "normal");
    assert.equal(s.hits[0].headers.ttl, "60");
  }
});

test("a destroyed socket gives failed", async () => {
  const s = await sink((q) => q.socket.destroy());
  assert.equal(await mk().send(target(`${s.url}/x`), PAYLOAD, opts), "failed");
});

test("a refused connection gives failed", async () => {
  const s = await sink((_q, res) => res.end());
  const url = s.url;
  await new Promise<void>((r) => s.server.close(() => r()));
  assert.equal(await mk().send(target(`${url}/x`), PAYLOAD, opts), "failed");
});

test("a sink that never answers: failed within 500 ms with timeoutMs 100", async () => {
  const s = await sink(() => { /* never answers */ });
  const t0 = Date.now();
  assert.equal(await mk({ timeoutMs: 100 }).send(target(`${s.url}/x`), PAYLOAD, opts), "failed");
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});

test("a sink that drips headers forever hits the overall deadline too", async () => {
  const s = await sink((_q, res) => {
    res.socket?.write("HTTP/1.1 200 OK\r\n");
    const t = setInterval(() => res.socket?.write("X-A: b\r\n"), 20);
    res.socket?.on("close", () => clearInterval(t));
  });
  const t0 = Date.now();
  assert.equal(await mk({ timeoutMs: 150 }).send(target(`${s.url}/x`), PAYLOAD, opts), "failed");
  assert.ok(Date.now() - t0 < 600, `took ${Date.now() - t0} ms`);
});

test("a redirect is not followed: the second sink gets no hit", async () => {
  const second = await sink((_q, res) => res.writeHead(201).end());
  const first = await sink((_q, res) => res.writeHead(302, { location: `${second.url}/y` }).end());
  assert.equal(await mk().send(target(`${first.url}/x`), PAYLOAD, opts), "failed");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(second.hits.length, 0);
});

test("a huge slow body is never read: send resolves after the headers and the socket closes", async () => {
  let closed: () => void = () => {};
  const closedP = new Promise<void>((r) => (closed = r));
  const s = await sink((_q, res) => {
    res.writeHead(201, { "content-length": String(5 * 1024 * 1024) });
    const chunk = Buffer.alloc(16 * 1024, 1);
    const t = setInterval(() => res.write(chunk), 5);
    res.on("close", () => { clearInterval(t); closed(); });
  });
  const t0 = Date.now();
  assert.equal(await mk().send(target(`${s.url}/x`), PAYLOAD, opts), "ok");
  assert.ok(Date.now() - t0 < 1000);
  await Promise.race([closedP, new Promise((_r, rej) => setTimeout(() => rej(new Error("socket never closed")), 2000))]);
});

test("a p256dh of the right length that is not a curve point: failed, transport never called", async () => {
  let called = 0;
  const bad = { ...target("http://127.0.0.1:9/x"), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString("base64url") };
  assert.equal(bad.p256dh.length, 87);
  const sender = mk({ transport: (() => { called++; throw new Error("no"); }) as never });
  assert.equal(await sender.send(bad, PAYLOAD, opts), "failed");
  assert.equal(called, 0);
});

test("send never rejects whatever the transport throws or does", async () => {
  const t = target("http://127.0.0.1:9/x");
  const throwing = mk({ transport: (() => { throw new Error("boom"); }) as never });
  assert.equal(await throwing.send(t, PAYLOAD, opts), "failed");
  const nonError = mk({ transport: (() => { throw "string"; }) as never }); // eslint-disable-line no-throw-literal
  assert.equal(await nonError.send(t, PAYLOAD, opts), "failed");
  const nullish = mk({ transport: (() => undefined) as never });
  assert.equal(await nullish.send(t, PAYLOAD, opts), "failed");
  let called = 0;
  const counting = mk({ transport: (() => { called++; throw new Error("no network in tests"); }) as never });
  assert.equal(await counting.send({ ...t, endpoint: "not a url" }, PAYLOAD, opts), "failed");
  assert.equal(await counting.send({ ...t, endpoint: "https://fcm.googleapis.com/x", auth: "x" }, PAYLOAD, opts), "failed");
  assert.equal(called, 0); // both die in the encryption/VAPID step, before any transport
});

test("bad VAPID configuration makes send fail instead of throwing", async () => {
  const s = await sink((_q, res) => res.writeHead(201).end());
  const sender = createPushSender({ subject: "not a subject", ...keys, transport: http.request as never });
  assert.equal(await sender.send(target(`${s.url}/x`), PAYLOAD, opts), "failed");
  assert.equal(s.hits.length, 0);
});
