import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, CSP, HOST, login, ORIGIN, req, start, wsOpen } from "./http-fixture.ts";
import { createSettingsStore } from "./settingsstore.ts";
import { PALETTES } from "../shared/settings.ts";

test("login ok sets a 30-day __Host-hw_session cookie", async () => {
  const f = await start();
  const res = await login(f);
  assert.equal(res.status, 200);
  const set = String((res.headers["set-cookie"] as string[])[0]);
  assert.ok(set.startsWith("__Host-hw_session="), set);
  assert.match(set, /Max-Age=2592000(;|$)/); // 30 days (owner, lc78)
  assert.match(set, /HttpOnly/);
  assert.match(set, /Secure/);
  assert.match(set, /SameSite=Strict/);
  assert.match(set, /Path=\//);
});

test("421 on unknown Host", async () => {
  const f = await start();
  const res = await req(f, "GET", "/", { headers: { host: "evil.example" } });
  assert.equal(res.status, 421);
  assert.equal(JSON.parse(res.body).error, "misdirected");
});

test("POST without Origin is 403; PUT/DELETE without Origin are 403 too", async () => {
  const f = await start();
  assert.equal((await req(f, "POST", "/api/login", { noOrigin: true, json: { token: f.token } })).status, 403);
  assert.equal((await req(f, "PUT", "/api/me", { noOrigin: true })).status, 403);
  assert.equal((await req(f, "DELETE", "/api/logout", { noOrigin: true })).status, 403);
  // with an allowed Origin the request is routed (and 405s on the wrong method)
  assert.equal((await req(f, "PUT", "/api/me")).status, 405);
});

test("cookie name is __Host-hw_session; a planted plain hw_session cookie is ignored", async () => {
  const f = await start();
  const res = await login(f);
  assert.ok(cookieOf(res).startsWith("__Host-hw_session="));
  const planted = await req(f, "GET", "/api/me", { cookie: "hw_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
  assert.equal(planted.status, 401);
});

test("/api/me returns ok and the browser count, and has no roots field", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const res = await req(f, "GET", "/api/me", { cookie });
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body).sort(), ["browsers", "ok"]);
  assert.equal(body.ok, true);
  assert.equal(body.browsers, 1);
  await login(f); // a second browser
  assert.equal(JSON.parse((await req(f, "GET", "/api/me", { cookie })).body).browsers, 2);
});

test("the CSP is pinned exactly and script-src never has unsafe-*", async () => {
  const f = await start();
  const res = await req(f, "GET", "/");
  assert.equal(res.headers["content-security-policy"], CSP);
  assert.ok(!/script-src[^;]*unsafe/.test(CSP), "script-src must never be relaxed");
  assert.ok(CSP.includes("style-src 'self' 'unsafe-inline'"), "style-src is the only relaxation (xterm injects styles)");
});

test("upgrade is refused on wrong Origin and without a session cookie", async () => {
  const f = await start();
  const { wsReject } = await import("./http-fixture.ts");
  assert.equal((await wsReject(f, { origin: "https://evil.example" })).status, 403);
  assert.equal((await wsReject(f, { origin: null })).status, 403);
  assert.equal((await wsReject(f, { cookie: "" })).status, 401);
  assert.equal((await wsReject(f, { host: "evil.example" })).status, 421);
});

test("refused WebSocket upgrades are closed even when the client sends junk or stays half-open (A1-1)", async () => {
  const f = await start();
  const { connect } = await import("node:net");
  const count = () => new Promise<number>((r) => f.server.getConnections((_e, n) => r(n)));
  const attempt = async (junk: boolean): Promise<string> => {
    const s = connect({ port: f.port, host: "127.0.0.1", allowHalfOpen: true }, () => {
      s.write("GET /ws HTTP/1.1\r\nHost: evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      if (junk) setTimeout(() => { if (!s.destroyed) s.write(Buffer.alloc(65536, 1)); }, 30);
    });
    let got = "";
    s.on("data", (d) => { got += d.toString("latin1"); });
    s.on("error", () => {});
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => { if (done) return; done = true; resolve(); };
      s.on("end", finish); s.on("close", finish); s.on("error", finish);
      setTimeout(finish, 1200);
    });
    for (let i = 0; i < 50; i++) { if (await count() === 0) break; await new Promise((r) => setTimeout(r, 20)); }
    const held = await count();
    s.destroy();
    assert.equal(held, 0, junk ? "server closed a refused socket after the client sent junk" : "server closed a refused half-open socket");
    return got;
  };
  for (const junk of [true, false]) {
    const got = await attempt(junk);
    assert.match(got, /^HTTP\/1\.1 421 /, "client still receives the status line");
    assert.ok(got.includes('{"error":"misdirected"}'), "client still receives the body");
  }
});

test("logout destroys only that browser's session and closes its sockets", async () => {
  const f = await start();
  const cookieA = cookieOf(await login(f));
  const cookieB = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie: cookieA });
  const b = await wsOpen(f, { cookie: cookieB });
  const res = await req(f, "POST", "/api/logout", { cookie: cookieA });
  assert.equal(res.status, 200);
  assert.equal(await a.closed, 1008);
  await b.waitFor((fr) => fr.t === "list"); // b is untouched and alive
  assert.equal((await req(f, "GET", "/api/me", { cookie: cookieB })).status, 200);
  assert.equal((await req(f, "GET", "/api/me", { cookie: cookieA })).status, 401);
});

test("logout-all closes every websocket and invalidates every session", async () => {
  const f = await start();
  const cookieA = cookieOf(await login(f));
  const cookieB = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie: cookieA });
  const b = await wsOpen(f, { cookie: cookieB });
  const res = await req(f, "POST", "/api/logout-all", { cookie: cookieA });
  assert.equal(res.status, 200);
  assert.equal(await a.closed, 1008);
  assert.equal(await b.closed, 1008);
  assert.equal((await req(f, "GET", "/api/me", { cookie: cookieA })).status, 401);
  assert.equal((await req(f, "GET", "/api/me", { cookie: cookieB })).status, 401);
  assert.ok(f.auditLines.some((l) => l.includes('"logout_all"')), "logout_all is audited");
});

test("a token in the query string is rejected and never logged or echoed", async () => {
  const f = await start();
  for (const path of ["/?token=xyz", "/api/me?token=xyz", "/ws?access_token=xyz"]) {
    const res = await req(f, "GET", path);
    assert.equal(res.status, 400, path);
    assert.ok(!res.body.includes(f.token));
  }
  assert.ok(!f.auditLines.join("\n").includes("xyz"));
});

test("login failures are a generic 401; the limiter locks out with 429", async () => {
  const f = await start();
  for (let i = 0; i < 9; i++) {
    const r = await login(f, "wrong-token-" + i);
    assert.equal(r.status, 401);
  }
  assert.equal((await login(f)).status, 200); // 10th attempt: the right token still passes
  const res = await login(f); // 11th: the source is limited
  assert.equal(res.status, 429);
  assert.ok(f.auditLines.some((l) => l.includes('"login_failed"')));
  assert.ok(f.auditLines.some((l) => l.includes('"login_rate_limited"')));
  assert.ok(f.auditLines.some((l) => l.includes('"login_ok"')));
});

test("[af2-edge A1-4] refused websocket upgrades audit at most once per second", async () => {
  const f = await start();
  const { wsReject } = await import("./http-fixture.ts");
  for (let i = 0; i < 4; i++) assert.equal((await wsReject(f, { cookie: "" })).status, 401);
  const count = () => f.auditLines.filter((l) => l.includes('"ws_refused"')).length;
  assert.equal(count(), 1, "four refusals in one second leave one audit line");
  f.clock.t += 1001;
  assert.equal((await wsReject(f, { cookie: "" })).status, 401);
  assert.equal(count(), 2, "the next second audits again");
});

test("[af2-edge-r rev5] the ws_refused limiter code carries the refusal reason", async () => {
  const f = await start();
  const { wsReject } = await import("./http-fixture.ts");
  assert.equal((await wsReject(f, { cookie: "" })).status, 401);
  assert.equal((await wsReject(f, { cookie: "", origin: "https://evil.example" })).status, 403);
  assert.equal((await wsReject(f, { cookie: "" })).status, 401);
  assert.equal((await wsReject(f, { cookie: "", origin: "https://evil.example" })).status, 403);
  const rows = f.auditLines.filter((l) => l.includes('"ws_refused"')).map((l) => JSON.parse(l));
  assert.equal(rows.length, 2, "each reason has its own limiter code inside one second");
  const noSession = rows.find((r) => r.why === "no session")!;
  assert.equal(noSession.code, "no session");
  const origin = rows.find((r) => r.why === "origin")!;
  assert.equal(origin.code, "origin");
});

test("[af2-edge A1-4] login_rate_limited audits at most once per second", async () => {
  const f = await start({ limits: { loginMax: 1, globalLoginMax: 100 } });
  assert.equal((await login(f, "wrong")).status, 401);
  for (let i = 0; i < 4; i++) assert.equal((await login(f, "wrong")).status, 429);
  const count = () => f.auditLines.filter((l) => l.includes('"login_rate_limited"')).length;
  assert.equal(count(), 1, "four limited attempts in one second leave one audit line");
  f.clock.t += 1001;
  assert.equal((await login(f, "wrong")).status, 429);
  assert.equal(count(), 2, "the next second audits again");
});

test("every response carries the strict security headers", async () => {
  const f = await start();
  const res = await req(f, "GET", "/api/me"); // static files may set their own Cache-Control
  for (const [k, v] of [
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
    ["cross-origin-opener-policy", "same-origin"],
    ["cache-control", "no-store"],
  ] as const) {
    assert.equal(res.headers[k], v);
  }
});

test("logout-all requires a valid session, carries the browser fp and clears the cookie", async () => {
  const f = await start();
  const { createHash } = await import("node:crypto");
  const cookieB = cookieOf(await login(f));
  const idB = cookieB.split("=")[1];
  const fpB = createHash("sha256").update(idB).digest("hex").slice(0, 8);
  const b = await wsOpen(f, { cookie: cookieB });
  assert.equal((await req(f, "POST", "/api/logout-all")).status, 401); // no cookie: nothing is destroyed
  b.send({ t: "list.sub" });
  await b.waitFor((x) => x.t === "list", "the other browser survived the anonymous logout-all");
  const res = await req(f, "POST", "/api/logout-all", { cookie: cookieB });
  assert.equal(res.status, 200);
  assert.match(String((res.headers["set-cookie"] as string[])[0]), /Max-Age=0/); // like logout
  assert.equal(await b.closed, 1008);
  const line = f.auditLines.find((l) => l.includes('"logout_all"'));
  assert.ok(line, "logout_all audited");
  assert.ok(line!.includes(`"browser":"${fpB}"`), `audit carries the caller's fingerprint: ${line}`);
});

test("a client aborting mid-login-body is a non-event, not an internal error", async () => {
  const f = await start();
  const { request } = await import("node:http");
  await new Promise<void>((resolve) => {
    const r = request({ host: "127.0.0.1", port: f.port, method: "POST", path: "/api/login", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "content-length": "4096" }, agent: false }, () => resolve());
    r.on("error", () => {});
    r.write('{"token":"abc');
    setTimeout(() => {
      r.destroy();
      resolve();
    }, 50);
  });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!f.auditLines.some((l) => l.includes("internal_error")), `audit noise: ${f.auditLines.join(" | ")}`);
});

// --- index rendering: the saved palette is in every navigation response (settings panel spec) ---

test("GET /, /index.html and an extension-less fallback all carry the saved palette", async () => {
  const f = await start();
  f.settings.set("palette", "light");
  for (const path of ["/", "/index.html", "/foo"]) {
    const res = await req(f, "GET", path);
    assert.equal(res.status, 200, `200 for ${path}`);
    assert.match(res.body, /<html lang="en" data-palette="light"/, `attribute on ${path}`);
    assert.equal((res.body.match(/<meta name="theme-color"/g) ?? []).length, 1, `one theme-color meta on ${path}`);
    assert.ok(res.body.includes(`content="${PALETTES.light.statusBar}"`), `the light status bar on ${path}`);
    assert.ok(!res.body.includes("prefers-color-scheme"), `media metas gone on ${path}`);
    assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(res.headers["cache-control"], "no-store", `no-store on ${path}`);
  }
  // the change is live on the next request (read per request, no startup cache)
  f.settings.set("palette", "contrast");
  const again = await req(f, "GET", "/");
  assert.match(again.body, /<html lang="en" data-palette="contrast"/);
  assert.ok(again.body.includes(`content="${PALETTES.contrast.statusBar}"`));
});

test("[lc63] palette auto emits TWO theme-color metas with the light/dark media queries", async () => {
  const f = await start();
  f.settings.set("palette", "auto");
  for (const path of ["/", "/index.html", "/foo"]) {
    const res = await req(f, "GET", path);
    assert.equal(res.status, 200, `200 for ${path}`);
    assert.match(res.body, /<html lang="en" data-palette="auto"/, `attribute on ${path}`);
    assert.equal((res.body.match(/<meta name="theme-color"/g) ?? []).length, 2, `two theme-color metas on ${path}`);
    assert.ok(res.body.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">`), `light meta on ${path}`);
    assert.ok(res.body.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBarDark}" media="(prefers-color-scheme: dark)">`), `dark meta on ${path}`);
    assert.ok(!res.body.includes(`content="${PALETTES.auto.statusBar}">`), `no bare meta on ${path}`);
  }
});

test("HEAD / has the same headers and no body; Content-Length is the byte length, multi-byte included", async () => {
  const f = await start();
  f.settings.set("palette", "contrast");
  const get = await req(f, "GET", "/");
  const head = await req(f, "HEAD", "/");
  assert.equal(head.body, "", "no body on HEAD");
  assert.equal(head.status, get.status);
  assert.equal(head.headers["content-length"], String(Buffer.byteLength(get.body, "utf8")));
  assert.equal(head.headers["cache-control"], "no-store");
  assert.equal(head.headers["content-type"], get.headers["content-type"]);
  assert.equal(head.headers["content-security-policy"], CSP, "the security headers are unchanged");
  assert.ok(get.body.includes("ü"), "the fixture page is multi-byte");
});

test("an asset keeps its plain caching and is never rendered", async () => {
  const f = await start();
  const asset = await req(f, "GET", "/assets/app.js");
  assert.equal(asset.status, 200);
  assert.equal(asset.headers["cache-control"], "no-cache");
  assert.equal(asset.body, "console.log(1)");
});

test("a fixture index without the anchor is served unchanged with one warning", async () => {
  const f = await start();
  const raw = "<!doctype html><title>no anchor</title>";
  writeFileSync(join(f.staticDir, "index.html"), raw);
  const res = await req(f, "GET", "/");
  assert.equal(res.body, raw, "served unchanged");
  assert.equal(res.headers["cache-control"], "no-cache");
  assert.equal(f.auditLines.filter((l) => l.includes("index_render_skipped")).length, 1, "one warning");
  await req(f, "GET", "/"); // the fixture clock is frozen: still the same second
  assert.equal(f.auditLines.filter((l) => l.includes("index_render_skipped")).length, 1, "rate-limited to one per second");
  f.clock.t += 1000;
  await req(f, "GET", "/");
  assert.equal(f.auditLines.filter((l) => l.includes("index_render_skipped")).length, 2, "a new second logs again");
});

test("a hostile settings.json value never reaches any response", async () => {
  const settingsDir = tmpDir("hw-hostile-");
  writeFileSync(join(settingsDir, "settings.json"), '{"palette":"<script>alert(1)</script>"}');
  const store = createSettingsStore({ dir: settingsDir, log: () => {} });
  const f = await start({ settings: store });
  const res = await req(f, "GET", "/");
  assert.match(res.body, /<html lang="en" data-palette="auto"/, "defaults (auto), not the hostile value");
  assert.equal((res.body.match(/<meta name="theme-color"/g) ?? []).length, 2, "auto carries two media metas");
  assert.ok(!res.body.includes("<script>alert"), "never echoed");
  rmSync(settingsDir, { recursive: true, force: true });
});

test("[lc63 T6] a fresh install's first paint is auto with two theme-color metas", async () => {
  const f = await start();
  const res = await req(f, "GET", "/");
  assert.equal(res.status, 200);
  assert.match(res.body, /<html lang="en" data-palette="auto"/);
  assert.equal((res.body.match(/data-palette=/g) ?? []).length, 1);
  assert.equal((res.body.match(/<meta name="theme-color"/g) ?? []).length, 2);
  assert.ok(res.body.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">`));
  assert.ok(res.body.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBarDark}" media="(prefers-color-scheme: dark)">`));
  assert.ok(!res.body.includes(`content="${PALETTES.auto.statusBar}">`), "no bare meta");
});


// ---------------------------------------------------------------- [lc109] persisted sessions

test("[lc109] login saves sessions.json (0600, sha256 key, no cookie or token); logout removes it; log has no cookie", async () => {
  const f = await start();
  const res = await login(f);
  const cookie = cookieOf(res);
  const id = cookie.split("=")[1]!;
  const file = join(f.authDir, "sessions.json");
  assert.ok(existsSync(file));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(id), "cookie value not in file");
  assert.ok(!raw.includes(f.token), "login token not in file");
  const j = JSON.parse(raw) as { v: number; fp: string; sessions: [string, number][] };
  const { createHash } = await import("node:crypto");
  assert.equal(j.v, 1);
  assert.match(j.fp, /^[0-9a-f]{64}$/);
  assert.deepEqual(j.sessions.map(([k]) => k), [createHash("sha256").update(id).digest("hex")]);
  assert.ok(!f.auditLines.join("\n").includes(id), "cookie value not in any log");
  const out = await req(f, "POST", "/api/logout", { cookie });
  assert.equal(out.status, 200);
  const j2 = JSON.parse(readFileSync(file, "utf8")) as { sessions: unknown[] };
  assert.deepEqual(j2.sessions, []);
});

test("[lc109] a login whose file write fails still works until restart and audits; a logout with a failing disk answers 500 and audits", async () => {
  const f = await start();
  chmodSync(f.authDir, 0o500);
  try {
    const res = await login(f);
    assert.equal(res.status, 200);
    const c = cookieOf(res);
    assert.equal((await req(f, "GET", "/api/me", { cookie: c })).status, 200, "the login works in memory");
    assert.ok(f.auditLines.some((l) => l.includes("sessions_write_failed")), "a failed save is audited");
    assert.ok(!f.auditLines.join("\n").includes(c.split("=")[1]!), "no cookie value in the log");
  } finally {
    chmodSync(f.authDir, 0o700);
  }
  // a logout whose write and delete both fail answers 500 and audits
  const c3 = cookieOf(await login(f)); // make sure a session exists in memory
  chmodSync(f.authDir, 0o500);
  try {
    const out = await req(f, "POST", "/api/logout", { cookie: c3 });
    assert.equal(out.status, 500);
    assert.ok(f.auditLines.some((l) => l.includes("sessions_write_failed")), "failed delete/write audited");
    assert.ok(!f.auditLines.join("\n").includes(c3.split("=")[1]!));
  } finally {
    chmodSync(f.authDir, 0o700);
  }
});

test("[lc109] logout-all with a failing disk answers 500 and audits", async () => {
  const f = await start();
  const c = cookieOf(await login(f));
  chmodSync(f.authDir, 0o500);
  try {
    const res = await req(f, "POST", "/api/logout-all", { cookie: c });
    assert.equal(res.status, 500);
    assert.ok(f.auditLines.some((l) => l.includes(`"logout_all"`)));
    assert.ok(f.auditLines.some((l) => l.includes("sessions_write_failed")));
  } finally {
    chmodSync(f.authDir, 0o700);
  }
});
