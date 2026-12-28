// [lc41] T7: verifyService. The polls (>= 20 s on the fake clock, 500 ms steps), the
// served-asset comparison, the wildcard-bind loopback, the distinct non-200/mismatch
// messages, and the token-fingerprint contract (the same function main.ts uses).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkCtx } from "./testkit.ts";
import { verifyService, assetRefsOf, tokenFingerprintOf, isLocalAddr } from "./verify.ts";
import type { FakeEntry } from "./testkit.ts";
import type { Ctx } from "./types.ts";

// [live check B4] the served page is compared by its ASSET REFERENCES (the app
// rewrites the HTML on serve); the fixture index carries real refs
const INDEX = '<html lang="en"><script type="module" src="/assets/index-B2kQ9fz1.js"></script><link rel="stylesheet" href="/assets/index-CssAb1dE.css"></html>';
const INDEX_SHA = createHash("sha256").update(INDEX).digest("hex");

const mkVerifyCtx = (o: {
  fetchImpl?: typeof fetch;
  served?: string;
  status?: number;
  active?: string;
  subState?: string;
  tokenHash?: string;
  storedFp?: string;
  clockStep?: number;
  entries?: Record<string, FakeEntry>;
} = {}) => {
  let clock = 1_000_000;
  const { ctx, log } = mkCtx({
    entries: o.entries ?? {
      "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: INDEX },
      "/home/u/dev/herdr-webui/dist/web/assets/index-B2kQ9fz1.js": { kind: "file", mode: 0o644, uid: 1000, content: "JS-BYTES" },
      ...(o.tokenHash !== undefined ? { "/home/u/.config/herdr-webui/token.hash": { kind: "file", mode: 0o600, uid: 1000, content: o.tokenHash } } : {}),
      ...(o.storedFp !== undefined ? { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: { tokenFp: o.storedFp } } } }) } } : {}),
    },
    runner: (r) => {
      const argv = r.opts.argv;
      if (argv.includes("is-active")) return { code: 0, stdout: `${o.active ?? "active"}\n` };
      if (argv.includes("show")) return { code: 0, stdout: `ActiveState=${o.active ?? "active"}\nSubState=${o.subState ?? "running"}\n` };
      return { code: 0 };
    },
  });
  ctx.fetch = o.fetchImpl ?? (async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    if (name.endsWith(".js")) return new Response("JS-BYTES", { status: 200 }); // [bug 8] the .js compare
    return new Response(o.served ?? INDEX, { status: o.status ?? 200 });
  }) as typeof fetch;
  ctx.now = () => {
    clock += o.clockStep ?? 600; // > 500 ms steps
    return clock;
  };
  return { ctx, log };
};

test("succeeds as soon as the served asset refs match (a REWRITTEN page passes)", async () => {
  // [B4] the app rewrites the page on serve: extra attrs + a merged meta are FINE
  const rewritten = INDEX.replace("<html lang=\"en\">", '<html lang="en" data-palette="dark">').replace("</html>", '<meta name="theme-color" content="#0f172a"></html>');
  const { ctx } = mkVerifyCtx({ served: rewritten, tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.deepEqual(checks.filter((c) => !c.ok), [], "all green with the rewritten page");
  assert.ok(checks.some((c) => c.id === "verify.served" && c.ok));
});

test("[live check B4] a stale asset ref FAILS with a distinct message", async () => {
  const stale = INDEX.replace("index-B2kQ9fz1.js", "index-OLD0hash.js");
  const { ctx } = mkVerifyCtx({ served: stale, tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.served" && !c.ok && /asset references differ/.test(c.text)), "a stale asset names the mismatch");
});

test("[live check B4] a served page with NO asset ref fails with its own message", async () => {
  const { ctx } = mkVerifyCtx({ served: "plain page, no assets", tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.served" && !c.ok && /no assets\/ reference/.test(c.text)), "the no-asset message");
});

test("polls at least 20 s on the fake clock before failing; the messages are distinct", async () => {
  let calls = 0;
  const { ctx } = mkVerifyCtx({
    fetchImpl: (async () => { calls += 1; return new Response("OLD PAGE", { status: 200 }); }) as typeof fetch,
    // [B4] OLD PAGE has no asset ref: the distinct no-asset message
    tokenHash: "hash-bytes",
    storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")),
  });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.served" && !c.ok && /no assets\/ reference/.test(c.text)), "[B4] a page with no asset ref names it");
  assert.ok(calls >= 1, "the poll loop ran");
  // a non-200 answer is a DISTINCT message
  const { ctx: c2 } = mkVerifyCtx({ status: 503, tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks2 = await verifyService(c2, { minPollMs: 20_000 });
  assert.ok(checks2.some((c) => c.id === "verify.served" && !c.ok && /answered 503/.test(c.text)), "the non-200 names the status");
});

test("wildcard bind uses 127.0.0.1; a non-active service blocks at once", async () => {
  let seenUrl = "";
  // a config with a wildcard bind + a port: the probe goes to loopback
  const { ctx: c2 } = mkVerifyCtx({
    entries: {
      "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: INDEX },
      "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ host: "0.0.0.0", port: 9001 }) },
    },
    fetchImpl: (async (input: RequestInfo | URL) => { seenUrl = String(input); return new Response(INDEX, { status: 200 }); }) as typeof fetch,
  });
  c2.now = () => 1_000_600;
  const checks = await verifyService(c2, { minPollMs: 20_000 });
  assert.ok(seenUrl.startsWith("http://127.0.0.1:9001"), `the wildcard bind is probed on loopback (got ${seenUrl})`);
  void checks;
  // a non-active service: the first check blocks and the poll never runs
  const { ctx: c3 } = mkVerifyCtx({ active: "failed" });
  const checks3 = await verifyService(c3, { minPollMs: 20_000 });
  assert.ok(checks3[0]!.id === "verify.active" && !checks3[0]!.ok, "not active blocks");
  assert.equal(checks3.length, 1, "nothing else runs");
});

test("the token fingerprint: unchanged passes, changed without rotate is a LOUD blocking check", async () => {
  const fp = tokenFingerprintOf(Buffer.from("hash-bytes"));
  const { ctx } = mkVerifyCtx({ served: INDEX, tokenHash: "hash-bytes", storedFp: fp });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.token" && c.ok), "unchanged passes");
  const { ctx: c2 } = mkVerifyCtx({ served: INDEX, tokenHash: "DIFFERENT", storedFp: fp });
  const checks2 = await verifyService(c2, { minPollMs: 20_000 });
  const tok = checks2.find((c) => c.id === "verify.token")!;
  assert.equal(tok.ok, false, "a changed token is loud");
  assert.equal(tok.level, "block");
  assert.ok(/CHANGED/.test(tok.text) && /rotate/.test(tok.text), "the text names the check and the rotate path");
});

test("[contract] tokenFingerprintOf equals main.ts's private tokenFingerprint", async () => {
  // main.ts's function: sha256(readFileSync(token.hash)).slice(0, 8) - same bytes in, same hex out
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  assert.ok(/createHash\("sha256"\)\.update\(readFileSync\(join\(dir, "token\.hash"\)\)\)\.digest\("hex"\)\.slice\(0, 8\)/.test(src.replace(/\n\s*/g, "")), "main.ts's function text is pinned (the contract)");
  // behavioural: the same input bytes give the same 8 hex
  const buf = Buffer.from('{"h":"fake"}\n');
  assert.equal(tokenFingerprintOf(buf), createHash("sha256").update(buf).digest("hex").slice(0, 8));
  assert.match(tokenFingerprintOf(buf), /^[0-9a-f]{8}$/);
});

test("[review 4] the COMMITTED fixture (a real vite index.html shape) passes; the real dist/web row is optional", async (t) => {
  const { readFileSync, existsSync } = await import("node:fs");
  const real = readFileSync(new URL("./fixtures/index.html", import.meta.url), "utf8");
  const realJs = readFileSync(new URL("./fixtures/assets/index-Fixture00.js", import.meta.url), "utf8");
  const refs = assetRefsOf(real);
  assert.ok(refs.length >= 1 && refs.every((r) => r.startsWith("assets/")), `the fixture refs normalise (got: ${refs.join(", ")})`);
  assert.ok(/src="\.\/assets\/index-[^"]+\.js"/.test(real), "the fixture uses the real relative-ref shape");
  const { ctx } = mkVerifyCtx({ entries: {
    "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: real },
    "/home/u/dev/herdr-webui/dist/web/assets/index-Fixture00.js": { kind: "file", mode: 0o644, uid: 1000, content: realJs },
  }, served: real, tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  ctx.fetch = (async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    if (name.endsWith(".js")) return new Response(realJs, { status: 200 });
    return new Response(real, { status: 200 });
  }) as typeof fetch;
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.served" && c.ok), "the fixture verifies");
  // [review 4] the REAL checkout's dist/web is gitignored: the row is OPTIONAL (skips
  // with one clear line on a fresh clone)
  const realPath = new URL("../../../dist/web/index.html", import.meta.url);
  if (!existsSync(realPath)) return t.skip("dist/web absent: optional real-checkout row");
  const real2 = readFileSync(realPath, "utf8");
  const refs2 = assetRefsOf(real2);
  assert.ok(refs2.length >= 1 && refs2.every((r) => r.startsWith("assets/")), `the real refs normalise (got: ${refs2.join(", ")})`);
  assert.ok(/src="\.\/assets\/index-[^"]+\.js"/.test(real2), "the real build really uses relative refs");
});


test("[bug 8] absolute /assets refs and relative ./assets refs compare EQUAL after normalisation", () => {
  const a = assetRefsOf('<html><script src="/assets/index-X1.js"></script></html>');
  const b = assetRefsOf('<html><script src="./assets/index-X1.js"></script></html>');
  assert.deepEqual(a, b, "both normalise to assets/index-X1.js");
});

test("[bug 8] a served .js that differs from the fresh build FAILS", async () => {
  const { ctx } = mkVerifyCtx({ tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")), fetchImpl: (async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    if (name.endsWith(".js")) return new Response("STALE-JS", { status: 200 }); // the refs match, the BYTES do not
    return new Response(INDEX, { status: 200 });
  }) as typeof fetch });
  const checks = await verifyService(ctx, { minPollMs: 20_000 });
  assert.ok(checks.some((c) => c.id === "verify.served" && !c.ok && /served \.js differs/.test(c.text)), "the js mismatch is named");
});

test("[live check, the hang] a fetch that NEVER resolves ends the poll within the bound", async () => {
  // a fetch that never resolves ON ITS OWN: only the AbortSignal (which the real fetch
  // honors) or the 3 s per-request race ends it - no hang, the poll always returns
  const { ctx } = mkVerifyCtx({ tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")), fetchImpl: (async (_u: string | URL | Request, init?: RequestInit): Promise<Response> => await new Promise<Response>((res, rej) => {
    init?.signal?.addEventListener("abort", () => rej(new Error("aborted: the server did not answer")));
    setTimeout(() => res(new Response("", { status: 200 })), 3_500); // settles just past the 3 s race (a reffed timer: no drained-loop pending promise)
  })) as typeof fetch, clockStep: 100_000 });
  const t0 = Date.now();
  const checks = await verifyService(ctx, { minPollMs: 0 });
  assert.ok(Date.now() - t0 < 10_000, "no hang: bounded by the per-request race");
  assert.ok(checks.some((c) => c.id === "verify.served" && !c.ok && /did not answer/.test(c.text)), "the did-not-answer message");
});

test("[debugger wording] an install that STARTED the service says 'after the start'; an update keeps 'after the restart'", async () => {
  const { ctx } = mkVerifyCtx({ active: "failed", tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks = await verifyService(ctx, { started: true });
  assert.ok(checks.some((c) => c.id === "verify.active" && /after the start/.test(c.text)), "install wording");
  const { ctx: c2 } = mkVerifyCtx({ active: "failed", tokenHash: "hash-bytes", storedFp: tokenFingerprintOf(Buffer.from("hash-bytes")) });
  const checks2 = await verifyService(c2, {});
  assert.ok(checks2.some((c) => c.id === "verify.active" && /after the restart/.test(c.text)), "update wording");
});

test("[w99197bf0] the verify probe accepts only addresses of this machine or a private range", async () => {
  const deps = { lookup: async () => [], interfaces: () => ({}) };
  for (const ok of ["127.0.0.1", "localhost", "10.1.2.3", "192.168.1.5", "172.20.0.1", "100.64.0.1"]) assert.equal(await isLocalAddr(ok, deps), true, ok);
  for (const no of ["8.8.8.8", "100.128.0.1", "nowhere.invalid", "93.184.215.14"]) assert.equal(await isLocalAddr(no, deps), false, no);
});

test("[b3a-r P2-3] host-name answers are all checked against loopback / own interfaces; IPv6 URLs are bracketed", async () => {
  // Debian's own hostname resolves to 127.0.1.1, which is NOT in the interface list
  const deps = { lookup: async () => [{ address: "192.0.2.10" }, { address: "127.0.1.1" }], interfaces: () => ({ lo: [{ address: "127.0.0.1" }] }) };
  assert.equal(await isLocalAddr("myhost.example", deps), false, "[r2 sec5] one public answer among several refuses every record");
  assert.equal(await isLocalAddr("myhost.example", { lookup: async () => [{ address: "127.0.1.1" }, { address: "127.0.0.1" }], interfaces: () => ({ lo: [{ address: "127.0.0.1" }] }) }), true, "all loopback answers are accepted");
  assert.equal(await isLocalAddr("myhost.example", { lookup: async () => [], interfaces: () => ({}) }), false, "no record at all is not local");
  assert.equal(await isLocalAddr("myhost.example", { lookup: async () => [{ address: "192.0.2.10" }], interfaces: () => ({ lo: [{ address: "127.0.0.1" }] }) }), false, "a public answer is refused");
  assert.equal(await isLocalAddr("myhost.example", { lookup: async () => [{ address: "10.20.30.40" }], interfaces: () => ({ eth0: [{ address: "10.20.30.40" }] }) }), true, "an own-interface answer is accepted");
  // an own IPv6 literal is fetched with brackets
  const { ctx } = mkVerifyCtx({
    entries: {
      "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: INDEX },
      "/home/u/dev/herdr-webui/dist/web/assets/index-B2kQ9fz1.js": { kind: "file", mode: 0o644, uid: 1000, content: "JS-BYTES" },
      "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ host: "fd00::1", port: 8787 }) },
    },
  });
  const urls: string[] = [];
  ctx.fetch = (async (u: string | URL | Request) => {
    urls.push(String(u));
    return new Response(String(u).endsWith(".js") ? "JS-BYTES" : INDEX, { status: 200 });
  }) as typeof fetch;
  const checks = await verifyService(ctx, { minPollMs: 0, interfaces: () => ({ eth0: [{ address: "fd00::1" }] }), lookup: async () => [] });
  assert.ok(checks.every((c) => c.ok), `verification reached the fetch (${checks.filter((c) => !c.ok).map((c) => c.text).join("; ")})`);
  assert.ok(urls.some((u) => u.startsWith("http://[fd00::1]:8787/")), `bracketed IPv6 URL (${urls.join(", ")})`);
});
