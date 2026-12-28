// lc98-w5: GET /api/artifact on the real server of http.ts - temp dirs, ephemeral port, no herdr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after } from "node:test";
import { initToken } from "./auth.ts";
import { createServer, type ServerDeps } from "./http.ts";
import { putBytes } from "./blobstore.ts";
import { tmpDir } from "./testtmp.ts";
import type { ArtifactDeps } from "./artifacthttp.ts";

const HOST = "hw.test";
const A = "aaaaaa01";

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
async function fx(over: { wired?: boolean } = {}) {
  const dir = tmpDir("artifact-");
  const authDir = join(dir, "auth");
  const staticDir = join(dir, "static");
  const work = join(dir, "work");
  for (const d of [authDir, staticDir]) mkdirSync(d, { mode: 0o700 });
  const token = initToken(authDir).plaintext!;
  const lines: string[] = [];
  const records = new Map<string, { name: string; sha: string; size: number }>();
  const asked: unknown[][] = [];
  const clock = { t: 1_000_000 };
  const artifacts: ArtifactDeps = {
    workDir: work,
    lookup: (session, a, rev, index) => {
      asked.push([session, a, rev, index]);
      return records.get(`${session}/${a}/${rev}/${index}`);
    },
  };
  const server = createServer({
    authDir, staticDir, allowedHosts: [HOST], allowedOrigins: [`https://${HOST}`], now: () => clock.t,
    audit: { log: (event: string, fields?: unknown, browser?: string) => lines.push(JSON.stringify([event, fields, browser])) },
    ...(over.wired === false ? {} : { artifacts }),
    push: { setLoginAlive: () => {}, removeLogin: () => 0 }, // createServer binds logins to push
  } as unknown as ServerDeps); // the HTTP routes under test use nothing else
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> =>
    new Promise((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port, method, path, headers: { host: HOST, ...headers }, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      r.on("error", reject);
      r.end(body);
    });
  const login = await call("POST", "/api/login", { origin: `https://${HOST}`, "content-type": "application/json" }, JSON.stringify({ token }));
  const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  /** Stores the bytes and records them as file `index` of revision 1. */
  const add = (content: string | Buffer, name: string, index = 0, session = "shop") => {
    const buf = Buffer.from(content);
    const r = putBytes(work, session, buf);
    assert.ok(r.ok);
    records.set(`${session}/${A}/1/${index}`, { name, sha: r.sha, size: r.size });
    return r.sha;
  };
  const get = async (query: string, headers: Record<string, string> = { cookie }): Promise<Res> => {
    clock.t += 1000; // past the per-second rate window
    return call("GET", `/api/artifact${query}`, headers);
  };
  const file = (index = 0, extra = "") => get(`?s=shop&a=${A}&r=1&f=${index}${extra}`);
  return { dir, work, lines, records, asked, clock, cookie, add, get, file, call };
}

const FIXED = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};
const fixed = (r: Res, what = ""): void => {
  for (const [k, v] of Object.entries(FIXED)) assert.equal(r.headers[k], v, `${what} ${k}`);
};
const png = (tail = ""): Buffer => Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from(tail)]);

test("[lc98-w5] without the injected store the route does not exist", async () => {
  const f = await fx({ wired: false });
  assert.equal((await f.file()).status, 404);
});

test("[lc98-w5] no login: 401 with the fixed headers, and nothing is looked up", async () => {
  const f = await fx();
  f.add("hi", "a.md");
  for (const headers of [{}, { cookie: "__Host-hw_session=" + "A".repeat(43) }]) {
    const r = await f.get(`?s=shop&a=${A}&r=1&f=0`, headers as Record<string, string>);
    assert.equal(r.status, 401);
    fixed(r);
  }
  assert.deepEqual(f.asked, []);
  assert.equal((await f.call("POST", "/api/artifact", { origin: `https://${HOST}`, cookie: f.cookie })).status, 405);
});

test("[lc98-w5] text comes as plain utf-8 text, HTML and SVG included", async () => {
  const f = await fx();
  const docs = ["<!doctype html><script>alert(1)</script>", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "# Überschrift\n", ""];
  for (const [i, text] of docs.entries()) f.add(text, ["x.html", "x.svg", "x.md", "x"][i]!, i);
  for (const [i, text] of docs.entries()) {
    const r = await f.file(i);
    assert.equal(r.status, 200);
    fixed(r, String(i));
    assert.equal(r.headers["content-type"], "text/plain; charset=utf-8");
    assert.match(String(r.headers["content-disposition"]), /^inline; filename=/);
    assert.equal(r.headers["content-length"], String(Buffer.byteLength(text)));
    assert.equal(r.body.toString("utf8"), text);
  }
});

test("[lc98-w5] images by their first bytes; a script behind a PNG stays an image; the name decides nothing", async () => {
  const f = await fx();
  const cases: [Buffer, string][] = [
    [png("<script>alert(1)</script>"), "image/png"],
    [Buffer.from("ffd8ffe000104a464946", "hex"), "image/jpeg"],
    [Buffer.from("GIF89a<html>"), "image/gif"],
    [Buffer.from("GIF87a"), "image/gif"],
    [Buffer.from("RIFF\x04\0\0\0WEBPVP8 "), "image/webp"],
  ];
  for (const [i, [buf]] of cases.entries()) f.add(buf, "x.html", i);
  for (const [i, [buf, type]] of cases.entries()) {
    const r = await f.file(i);
    assert.equal(r.status, 200);
    fixed(r, type);
    assert.equal(r.headers["content-type"], type);
    assert.match(String(r.headers["content-disposition"]), /^inline;/);
    assert.deepEqual(r.body, buf);
  }
});

test("[lc98-w5] NUL bytes and broken UTF-8 are downloads only; a PDF is one only with its mark at byte 0, under the same sandbox", async () => {
  const f = await fx();
  f.add("<html>\0</html>", "a.html", 0);
  f.add(Buffer.from([0x3c, 0xff, 0xfe]), "b.txt", 1);
  f.add("%PDF-1.7\n1 0 obj", "c.pdf", 2);
  f.add(" %PDF-1.7", "d.pdf", 3);
  for (const [i, type] of ["application/octet-stream", "application/octet-stream", "application/pdf", "text/plain; charset=utf-8"].entries()) {
    const r = await f.file(i);
    fixed(r, type);
    assert.equal(r.headers["content-type"], type);
    assert.match(String(r.headers["content-disposition"]), i < 2 ? /^attachment;/ : /^inline;/);
  }
});

test("[lc98-w5] dl=1 downloads; a hostile or huge name cannot break the header", async () => {
  const f = await fx();
  f.add("x", 'a"; filename="evil.exe\'(1)*ü.md', 0);
  f.add("x", "😀".repeat(120), 1);
  f.add("x", "x".repeat(5000), 2);
  f.add("x", "a\r\nSet-Cookie: b=1", 3);
  f.add("x", "\ud800.md", 4);
  const a = await f.file(0, "&dl=1");
  assert.equal(a.status, 200);
  assert.equal(a.headers["content-disposition"], `attachment; filename="a__ filename__evil.exe__1___.md"; filename*=UTF-8''a%22%3B%20filename%3D%22evil.exe%27%281%29%2A%C3%BC.md`);
  const b = await f.file(1, "&dl=1");
  assert.equal(b.status, 200);
  assert.ok(String(b.headers["content-disposition"]).endsWith("%F0%9F%98%80".repeat(120)));
  for (const i of [2, 3]) {
    const r = await f.file(i, "&dl=1");
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-disposition"], `attachment; filename="file"; filename*=UTF-8''file`);
    assert.equal(r.headers["set-cookie"], undefined);
  }
  assert.equal((await f.file(4)).status, 200);
});

test("[lc98-w5] parameters are strict: extra, repeated, missing and malformed are 404 before any lookup", async () => {
  const f = await fx();
  f.add("x", "a.md");
  const ok = `s=shop&a=${A}&r=1&f=0`;
  const bad = [
    "", `${ok}&x=1`, `${ok}&s=shop`, `${ok}&f=0`, `${ok}&dl=0`, `${ok}&dl=`, `${ok}&dl=1&dl=1`, `${ok}&name=a.md`, `${ok}&sha=${"a".repeat(64)}`,
    `a=${A}&r=1&f=0`, `s=..&a=${A}&r=1&f=0`, `s=a%2Fb&a=${A}&r=1&f=0`, `s=shop%00&a=${A}&r=1&f=0`,
    `s=shop&a=AAAAAA01&r=1&f=0`, `s=shop&a=${A}0&r=1&f=0`, `s=shop&a=${A}&r=0&f=0`, `s=shop&a=${A}&r=01&f=0`, `s=shop&a=${A}&r=1e3&f=0`,
    `s=shop&a=${A}&r=1&f=-1`, `s=shop&a=${A}&r=1&f=1.0`, `s=shop&a=${A}&r=1&f=100`, `s=shop&a=${A}&r=1&f=`,
  ];
  for (const q of bad) {
    const r = await f.get(`?${q}`);
    assert.equal(r.status, 404, q);
    fixed(r, q);
  }
  assert.deepEqual(f.asked, []);
  assert.equal((await f.get(`?${ok}&session=shop`)).status, 400, "http.ts refuses a credential-like name");
});

test("[lc98-w5] another session's assignment and an index that is not there are 404", async () => {
  const f = await fx();
  f.add("x", "a.md", 0, "docs");
  assert.equal((await f.file(0)).status, 404, "asked in shop, recorded in docs");
  assert.equal((await f.get(`?s=docs&a=${A}&r=1&f=7`)).status, 404);
  assert.equal((await f.get(`?s=docs&a=${A}&r=2&f=0`)).status, 404);
  assert.deepEqual(f.asked[0], ["shop", A, 1, 0]);
});

test("[lc98-w5] a missing, swapped, symlinked or wrong-sized blob is 410, never the content", async () => {
  const f = await fx();
  const sha = f.add("approved text", "a.md", 0);
  const blob = join(f.work, "shop", "blobs", sha);
  const check = async (why: string) => {
    const r = await f.file(0);
    assert.equal(r.status, 410, why);
    fixed(r, why);
    assert.deepEqual(JSON.parse(r.body.toString()), { error: why });
  };
  f.records.set(`shop/${A}/1/0`, { name: "a.md", sha, size: 12 });
  await check("damaged");
  f.records.set(`shop/${A}/1/0`, { name: "a.md", sha, size: 13 });
  writeFileSync(blob, "swapped text!");
  await check("damaged");
  renameSync(blob, `${blob}.old`);
  await check("missing");
  writeFileSync(join(f.dir, "same"), "approved text");
  symlinkSync(join(f.dir, "same"), blob);
  await check("damaged");
  const other = createHash("sha256").update("never stored").digest("hex");
  f.records.set(`shop/${A}/1/0`, { name: "a.md", sha: other, size: 12 });
  await check("missing");
});

test("[lc98-w5] ten a second per login, then 429; a refusal is logged with fixed words only", async () => {
  const f = await fx();
  const sha = f.add("x", "private-name.md");
  const q = `/api/artifact?s=shop&a=${A}&r=1&f=0`;
  const seen: number[] = [];
  for (let i = 0; i < 11; i++) seen.push((await f.call("GET", q, { cookie: f.cookie })).status);
  assert.deepEqual(seen, [...Array(10).fill(200), 429]);
  f.records.set(`shop/${A}/1/0`, { name: "private-name.md", sha, size: 2 });
  await f.file(0);
  await f.get(q.slice("/api/artifact".length), {});
  const log = f.lines.join("\n");
  assert.ok(!log.includes("private-name") && !log.includes(sha) && !log.includes(f.work), log);
  for (const code of ["rate", "damaged", "unauthorized"]) assert.ok(log.includes(`"artifact_refused",{"code":"${code}"}`), code);
  assert.match(log, /\["artifact_refused",\{"code":"damaged"\},"[0-9a-f]{8}"\]/);
});

test("[lc98-w5] a lookup that throws answers 500 and leaks nothing", async () => {
  const f = await fx();
  f.records.get = () => { throw new Error("/home/x/secret"); };
  const r = await f.file(0);
  assert.equal(r.status, 500);
  assert.ok(!f.lines.join("").includes("secret") && !r.body.toString().includes("secret"));
});
