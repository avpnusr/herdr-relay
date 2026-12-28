import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable, type Writable as TWritable } from "node:stream";
import { EventEmitter } from "node:events";
import { createServer as createHttpServer, request as httpRequest, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { serveStatic } from "./static.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-static-");
  dirs.push(d);
  mkdirSync(join(d, "assets"), { recursive: true });
  writeFileSync(join(d, "index.html"),
    '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="theme-color" content="#0f1218" media="(prefers-color-scheme: dark)">\n  <title>ü — ✓</title>\n</head>\n<body><div id="app"></div></body>\n</html>\n');
  writeFileSync(join(d, "assets", "app.js"), "console.log(1)");
  return d;
};

/** A minimal fake ServerResponse: a real Writable so createReadStream().pipe() works. */
const fakeRes = (): [{ status: number; headers: Record<string, unknown>; body: string; destroyed: boolean }, TWritable & { writeHead(s: number, h: Record<string, unknown>): void }] => {
  const chunks: Buffer[] = [];
  const state = { status: 0, headers: {} as Record<string, unknown>, body: "", destroyed: false };
  const res = new Writable({
    write(c, _enc, cb) { chunks.push(c as Buffer); cb(); },
    final(cb) { cb(); },
  }) as TWritable & { writeHead(s: number, h: Record<string, unknown>): void; destroy(): void };
  res.writeHead = (status, headers) => {
    state.status = status;
    Object.assign(state.headers, headers);
  };
  (res as unknown as { destroy(): void }).destroy = () => { state.destroyed = true; };
  res.on("finish", () => { state.body = Buffer.concat(chunks).toString("utf8"); });
  return [state, res as unknown as TWritable & { writeHead(s: number, h: Record<string, unknown>): void }];
};

const upper = (html: string) => html.toUpperCase();
const renderOk = (html: string) => html.replace("<html ", `<html data-palette="dark" `);

test("the render hook rewrites only the resolved index.html, with no-store and a byte-exact Content-Length", async () => {
  const dir = tmp();
  const [state, res] = fakeRes();
  const failed = await serveStatic(dir, "/", false, res as unknown as ServerResponse, renderOk);
  assert.equal(failed, undefined, "answered 200 itself");
  await new Promise((r) => res.on("finish", r));
  assert.equal(state.status, 200);
  assert.equal(state.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(state.headers["Cache-Control"], "no-store", "the rendered page is never cached");
  assert.equal(state.headers["Content-Length"], Buffer.byteLength(state.body, "utf8"), "Content-Length is the byte length");
  assert.match(state.body, /<html data-palette="dark"/);
  assert.ok(state.body.includes("ü — ✓"), "multi-byte content survives");
});

test("HEAD on the rendered index has the same headers and no body", async () => {
  const dir = tmp();
  const [state, res] = fakeRes();
  await serveStatic(dir, "/index.html", true, res as unknown as ServerResponse, renderOk);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(state.status, 200);
  assert.equal(state.headers["Cache-Control"], "no-store");
  assert.equal(state.body, "", "no body on HEAD");
  assert.ok(Number(state.headers["Content-Length"]) > 0, "the length header is present");
});

test("an asset is served through the plain path even with a render hook", async () => {
  const dir = tmp();
  const [state, res] = fakeRes();
  await serveStatic(dir, "/assets/app.js", false, res as unknown as ServerResponse, renderOk);
  await new Promise((r) => res.on("finish", r));
  assert.equal(state.status, 200);
  assert.equal(state.headers["Cache-Control"], "no-cache", "assets keep the plain cache header");
  assert.equal(state.body, "console.log(1)", "the render hook does not touch assets");
});

test("a render hook that returns undefined serves the file unchanged (the anchor is missing)", async () => {
  const dir = tmp();
  const [state, res] = fakeRes();
  await serveStatic(dir, "/", false, res as unknown as ServerResponse, () => undefined);
  await new Promise((r) => res.on("finish", r));
  assert.equal(state.status, 200);
  assert.equal(state.headers["Cache-Control"], "no-cache", "plain static caching");
  assert.ok(!state.body.includes("data-palette"), "nothing was rendered into it");
  assert.ok(state.body.includes("ü — ✓"));
});

test("the file is read per request: two serveStatic calls see the current file", async () => {
  const dir = tmp();
  const [s1, r1] = fakeRes();
  await serveStatic(dir, "/", false, r1 as unknown as ServerResponse, renderOk);
  await new Promise((r) => r1.on("finish", r));
  assert.ok(!s1.body.includes("SECOND"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><html><head><meta name=\"theme-color\" content=\"#000\"><title>SECOND ü</title></head><body></body></html>");
  const [s2, r2] = fakeRes();
  await serveStatic(dir, "/", false, r2 as unknown as ServerResponse, upper);
  await new Promise((r) => r2.on("finish", r));
  assert.ok(s2.body.includes("SECOND"), "the new content was read");
  assert.ok(s2.body === s2.body.toUpperCase(), "the render hook ran on the fresh content");
});

test("the render hook matches the ROOT index by identity: a nested index.html and a symlinked index are not rendered", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "index.html"),
    '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="theme-color" content="#0f1218" media="(prefers-color-scheme: dark)">\n  <title>nested ü</title>\n</head>\n<body></body>\n</html>\n');
  const [nestedState, nestedRes] = fakeRes();
  await serveStatic(dir, "/sub/index.html", false, nestedRes as unknown as ServerResponse, renderOk);
  await new Promise((r) => nestedRes.on("finish", r));
  assert.equal(nestedState.status, 200);
  assert.ok(!nestedState.body.includes("data-palette"), "a nested index.html is served plain");

  const [symState, symRes] = fakeRes();
  writeFileSync(join(dir, "inner.html"), '<!doctype html>\n<html lang="en">\n<head><meta name="theme-color" content="#111315"><title>target ü</title></head>\n<body></body>\n</html>\n');
  writeFileSync(join(dir, "index.html"), '<!doctype html>\n<html lang="en">\n<head>\n  <meta name="theme-color" content="#0f1218">\n  <title>root ü</title>\n</head>\n<body></body>\n</html>\n');
  unlinkSync(join(dir, "index.html"));
  symlinkSync(join(dir, "inner.html"), join(dir, "index.html")); // points INSIDE the root: passes the escape check
  await serveStatic(dir, "/", false, symRes as unknown as ServerResponse, renderOk);
  await new Promise((r) => symRes.on("finish", r));
  assert.equal(symState.status, 200);
  assert.ok(symState.body.includes("target ü"), "the symlinked target is served");
  assert.ok(!symState.body.includes("data-palette"), "a symlink named index.html is NOT rendered");
});

test("[af2-host P2-2] serveStatic lifts the socket listener limit before adding per-download close listeners", async () => {
  const dir = tmp();
  const ee = new EventEmitter();
  const calls: number[] = [];
  const sock = {
    destroyed: false,
    once: (ev: string, fn: (...a: never[]) => void) => { ee.once(ev, fn as (...a: unknown[]) => void); return sock; },
    off: (ev: string, fn: (...a: never[]) => void) => { ee.off(ev, fn as (...a: unknown[]) => void); return sock; },
    setMaxListeners: (n: number) => { calls.push(n); ee.setMaxListeners(n); return sock; },
  };
  const [state, res] = fakeRes();
  (res as unknown as { req: { socket: typeof sock } }).req = { socket: sock };
  await serveStatic(dir, "/assets/app.js", false, res as unknown as ServerResponse);
  await new Promise((r) => res.on("finish", r));
  assert.equal(state.status, 200);
  assert.deepEqual(calls, [0], "setMaxListeners(0) ran before the close listener");
});

test("[af2-edge A1-3] an aborted static download closes its file handle", async () => {
  const dir = tmp();
  const big = join(dir, "assets", "big.bin");
  writeFileSync(big, Buffer.alloc(4 * 1024 * 1024, 0x41));
  const realBig = realpathSync(big);
  const server = createHttpServer((req, res) => {
    void serveStatic(dir, req.url ?? "/", false, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const openBig = (): number => {
    let n = 0;
    for (const f of readdirSync("/proc/self/fd")) {
      try {
        if (readlinkSync(`/proc/self/fd/${f}`) === realBig) n++;
      } catch { /* closed between listing and readlink */ }
    }
    return n;
  };
  try {
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) => {
        const r = httpRequest({ host: "127.0.0.1", port, path: "/assets/big.bin", agent: false }, (res) => {
          res.on("error", () => {});
          r.destroy();
          resolve();
        });
        r.on("error", () => {});
        r.end();
      });
    }
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(openBig(), 0, "no file descriptor stays open after aborted downloads");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});


test("[af2-edge-r sec P1-1] pipelined requests and an early reset leave no file handle open", async () => {
  const dir = tmp();
  const big = join(dir, "assets", "big.bin");
  writeFileSync(big, Buffer.alloc(4 * 1024 * 1024, 0x41));
  const realBig = realpathSync(big);
  const server = createHttpServer((req, res) => {
    void serveStatic(dir, req.url ?? "/", false, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const openBig = (): number => {
    let n = 0;
    for (const f of readdirSync("/proc/self/fd")) {
      try {
        if (readlinkSync(`/proc/self/fd/${f}`) === realBig) n++;
      } catch { /* closed between listing and readlink */ }
    }
    return n;
  };
  try {
    // 20 pipelined requests in one write, then the socket dies before reading anything
    await new Promise<void>((resolve) => {
      const s = createConnection({ host: "127.0.0.1", port });
      s.on("error", () => {});
      s.on("connect", () => {
        let req = "";
        for (let i = 0; i < 20; i++) req += "GET /assets/big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n";
        s.write(req);
        s.destroy();
        resolve();
      });
    });
    // early resets: send the request and destroy before any headers arrive
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => {
        const s = createConnection({ host: "127.0.0.1", port });
        s.on("error", () => {});
        s.on("connect", () => {
          s.write("GET /assets/big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n");
          s.destroy();
          resolve();
        });
      });
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(openBig(), 0, "no descriptor stays open after pipelined aborts or early resets");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
