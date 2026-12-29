// [lc130-p2a] ProvidersService: preview writes nothing, connect writes only our block, Relay record,
// network confirmation, id per origin, discovery limits/audit and rollback on failed verification.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProvidersServerMsg, type EndpointForm, type ProvidersServerMsg } from "../../shared/providers.ts";
import { modelsPath } from "./modelsfile.ts";
import { createProvidersService, type ProvidersServiceDeps } from "./service.ts";

const servers: Server[] = [];
after(async () => { for (const s of servers) await new Promise<void>((r) => s.close(() => r())); });

const FORM: EndpointForm = { label: "Lab Server", url: "http://127.0.0.1:1234", api: "openai-completions", needsKey: false, model: "llama-3.1:8b", contextWindow: 32768 };
const SENTINEL = "sk-SENTINEL-lc130-other";

interface RigOpts { probes?: Array<{ state: "ok"; providers: string[] } | { state: "failed" }>; deps?: Partial<ProvidersServiceDeps> }
function rig(o: RigOpts = {}) {
  const base = mkdtempSync(join(tmpdir(), "providers-svc-"));
  const home = join(base, "home");
  const configDir = join(base, "config");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const clock = { t: 1_700_000_000_000 };
  const logs: Array<Record<string, unknown>> = [];
  const ids = ["aaaa0001", "bbbb0002", "cccc0003"];
  let idIdx = 0;
  const probes = o.probes !== undefined ? [...o.probes] : undefined;
  let probeCalls = 0;
  const deps: ProvidersServiceDeps = {
    home, configDir, ownPort: 8787, systemdRunBin: "/nonexistent", sessionPath: "/usr/bin", audit: { log: (event, fields) => { logs.push({ event, ...fields }); } },
    now: () => clock.t, randomHex: () => ids[idIdx++] ?? `ffff${idIdx.toString().padStart(4, "0")}`,
    probeProviders: async (h) => {
      probeCalls++;
      if (probes !== undefined) return probes.shift() ?? { state: "failed" };
      try {
        const j = JSON.parse(readFileSync(modelsPath(h), "utf8")) as { providers?: Record<string, unknown> };
        // [lc130-s2 P1-2] like pi's model probe, list only providers with a configured login (a key here)
        const listed = Object.entries(j.providers ?? {}).filter(([, v]) => typeof v === "object" && v !== null && typeof (v as { apiKey?: unknown }).apiKey === "string").map(([k]) => k);
        return { state: "ok", providers: listed };
      } catch { return { state: "ok", providers: [] }; }
    },
    ...(o.deps ?? {}),
  };
  const svc = createProvidersService(deps);
  const send = async (m: unknown, fp = "aaaaaaaa"): Promise<ProvidersServerMsg> => {
    const got: ProvidersServerMsg[] = [];
    await svc.handle(m as never, { fp, send: (x) => got.push(x) });
    assert.equal(got.length, 1, "exactly one answer");
    const parsed = parseProvidersServerMsg(JSON.stringify(got[0]));
    assert.ok(parsed, `answer satisfies the strict parser: ${JSON.stringify(got[0])}`);
    return parsed;
  };
  return { base, home, configDir, clock, logs, svc, send, get probes() { return probeCalls; }, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}
const previewOf = (a: ProvidersServerMsg) => { assert.equal(a.t, "providers.preview"); if (a.t !== "providers.preview") throw new Error("type"); return a.preview; };
const connectOf = (a: ProvidersServerMsg) => { assert.equal(a.t, "providers.connect"); if (a.t !== "providers.connect") throw new Error("type"); return a; };

test("[lc130-p2a] preview writes nothing; connect writes only our block, the 0600 record and keeps other providers byte-identical", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const OTHER = `"other": { "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "${SENTINEL}", "headers": { "X-Keep": "1" }, "extra": {"z":[1,2]} }`;
  const raw = `{\n  "providers": {\n    ${OTHER}\n  },\n  "unknownTop": 1\n}\n`;
  writeFileSync(modelsPath(r.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r.home), 0o600);

  const pv = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  assert.equal(pv.address, "this_computer");
  assert.equal(pv.savedUrl, "http://127.0.0.1:1234/v1");
  assert.equal(pv.othersUnchanged, 1);
  assert.match(pv.id, /^relay-lab-server-[0-9a-f]{8}$/);
  assert.equal(pv.block.includes(SENTINEL), false, "M15: other provider secrets never reach the browser");
  assert.equal(JSON.stringify(pv).includes(SENTINEL), false);
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), raw, "preview wrote nothing");
  assert.equal(existsSync(join(r.configDir, "providers.json")), false, "preview wrote no record");
  assert.equal(existsSync(join(r.home, ".local")), false, "preview created no folder");

  const cn = connectOf(await r.send({ t: "providers.connect", hash: pv.hash, confirm: true }));
  assert.equal(cn.id, pv.id);
  assert.equal(cn.address, "this_computer");
  assert.equal(cn.savedUrl, pv.savedUrl);
  const after = readFileSync(modelsPath(r.home), "utf8");
  assert.ok(after.includes(OTHER), "other provider bytes stay identical");
  assert.ok(after.includes(`"unknownTop": 1`));
  assert.equal(statSync(modelsPath(r.home)).mode & 0o777, 0o600);
  const parsed = JSON.parse(after) as { providers: Record<string, Record<string, unknown>> };
  assert.deepEqual(parsed.providers[pv.id], {
    name: "Lab Server", baseUrl: "http://127.0.0.1:1234/v1", api: "openai-completions", apiKey: "relay-local",
    models: [{ id: "llama-3.1:8b", name: "llama-3.1:8b", contextWindow: 32768 }],
  });
  const recordFile = join(r.configDir, "providers.json");
  assert.equal(statSync(recordFile).mode & 0o777, 0o600);
  const recText = readFileSync(recordFile, "utf8");
  assert.equal(recText.includes(SENTINEL), false, "the Relay record holds no secret");
  const rec = JSON.parse(recText) as { endpoints: Record<string, Record<string, unknown>> };
  assert.equal(rec.endpoints[pv.id]!.origin, "http://127.0.0.1:1234");
  assert.equal(rec.endpoints[pv.id]!.label, "Lab Server");
  assert.equal(rec.endpoints[pv.id]!.address, "this_computer");
  // audit has fixed events only, no URLs, label or secret
  const auditText = JSON.stringify(r.logs);
  for (const bad of [SENTINEL, "127.0.0.1", "Lab Server", "llama-3.1"]) assert.equal(auditText.includes(bad), false, `audit must not hold ${bad}`);
  assert.deepEqual(r.logs.map((x) => x.event), ["providers_preview", "providers_connect"]);
  assert.equal(r.logs[1]!.provider, pv.id);
  assert.equal(r.logs[1]!.address, "this_computer");
  assert.equal(r.logs[1]!.result, "ok");

  // the same preview hash cannot be applied a second time after the file changed
  r.clock.t += 1001;
  const again = await r.send({ t: "providers.connect", hash: pv.hash, confirm: true });
  assert.equal(again.t === "providers.error" && again.code, "changed");
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), after);
  // a fresh preview of the same form reuses the same id for the same origin and changes nothing
  r.clock.t += 1001;
  const pv2 = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  assert.equal(pv2.id, pv.id);
  assert.equal(pv2.othersUnchanged, 1);
  const before2 = readFileSync(modelsPath(r.home));
  const probesBefore = r.probes;
  r.clock.t += 1001;
  const cn2 = connectOf(await r.send({ t: "providers.connect", hash: pv2.hash, confirm: true }));
  assert.equal(cn2.id, pv.id);
  assert.deepEqual(readFileSync(modelsPath(r.home)), before2);
  assert.equal(r.probes, probesBefore, "an unchanged write does not re-probe pi");
});

test("[lc130-p2a] network endpoints need the extra confirm; a new origin gets a new id and never reuses another id", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const netForm = { ...FORM, url: "http://10.0.0.5:1234", label: "Office box" };
  const pv = previewOf(await r.send({ t: "providers.preview", form: netForm }));
  assert.equal(pv.address, "network");
  assert.equal(pv.savedUrl, "http://10.0.0.5:1234/v1");
  const no = await r.send({ t: "providers.connect", hash: pv.hash, confirm: true });
  assert.equal(no.t === "providers.error" && no.code, "confirm");
  assert.equal(existsSync(modelsPath(r.home)), false);
  r.clock.t += 1001;
  const noFile = await r.send({ t: "providers.preview", form: { ...FORM, label: "Local" } });
  const local = previewOf(noFile);
  r.clock.t += 1001;
  const ok = connectOf(await r.send({ t: "providers.connect", hash: local.hash, confirm: true }));
  assert.equal(ok.id, local.id);
  r.clock.t += 1001;
  const netSame = previewOf(await r.send({ t: "providers.preview", form: netForm }));
  assert.equal(netSame.id, local.id === netSame.id ? "bad" : netSame.id, "a different origin gets a different id");
  r.clock.t += 1001;
  const cnNet = connectOf(await r.send({ t: "providers.connect", hash: netSame.hash, confirm: true, network: true }));
  assert.notEqual(cnNet.id, local.id);
  const rec = JSON.parse(readFileSync(join(r.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, { origin: string }> };
  assert.equal(rec.endpoints[local.id]!.origin, "http://127.0.0.1:1234");
  assert.equal(rec.endpoints[cnNet.id]!.origin, "http://10.0.0.5:1234");
  // same origin later still gets its old id
  const pvSame = previewOf(await r.send({ t: "providers.preview", form: { ...FORM } }));
  assert.equal(pvSame.id, local.id);
});

test("[lc130-p2a] M14 obstacle: preview shows the paste block and connect writes nothing; blocked addresses get a fixed error", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const raw = `{\n  // keep this comment\n  "providers": { "other": { "apiKey": "${SENTINEL}" } }\n}\n`;
  writeFileSync(modelsPath(r.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r.home), 0o600);
  const pv = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  assert.equal(pv.obstacle, "comments");
  assert.equal(pv.othersUnchanged, 1);
  assert.equal(pv.block.includes(SENTINEL), false);
  const no = await r.send({ t: "providers.connect", hash: pv.hash, confirm: true });
  assert.equal(no.t === "providers.error" && no.code, "failed");
  assert.equal(no.t === "providers.error" && no.why !== undefined && no.why.includes("comments"), true);
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), raw);
  assert.equal(existsSync(join(r.configDir, "providers.json")), false);

  for (const url of ["http://169.254.169.254/latest", "http://127.0.0.1:8787", "http://8.8.8.8/v1"]) {
    r.clock.t += 1001;
    const a = await r.send({ t: "providers.preview", form: { ...FORM, url } });
    assert.equal(a.t === "providers.error" && a.code, "address", url);
    assert.equal(JSON.stringify(a).includes("169.254"), false, "no raw address echo in the answer");
  }
  r.clock.t += 1001;
  const unknown = await r.send({ t: "providers.connect", hash: "ab".repeat(32), confirm: true });
  assert.equal(unknown.t === "providers.error" && unknown.code, "changed");
});

test("[lc130-p2a] M14 verification failure rolls back; a missing earlier provider also rolls back; failed probe writes nothing", async (t) => {
  const raw = `{\n  "providers": { "other": { "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "k" } }\n}\n`;
  // before ok, after fails -> rollback
  const r1 = rig({ probes: [{ state: "ok", providers: ["other"] }, { state: "failed" }] });
  t.after(r1.cleanup);
  writeFileSync(modelsPath(r1.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r1.home), 0o600);
  const pv1 = previewOf(await r1.send({ t: "providers.preview", form: FORM }));
  const e1 = await r1.send({ t: "providers.connect", hash: pv1.hash, confirm: true });
  assert.equal(e1.t === "providers.error" && e1.code, "failed");
  assert.equal(readFileSync(modelsPath(r1.home), "utf8"), raw, "previous file restored");
  assert.equal(existsSync(join(r1.configDir, "providers.json")), false);
  assert.equal(r1.logs.at(-1)?.result, "failed");

  // before ok, after ok but missing the earlier custom provider -> rollback
  const r2 = rig({ probes: [{ state: "ok", providers: ["other"] }, { state: "ok", providers: ["relay-lab-server-aaaa0001"] }] });
  t.after(r2.cleanup);
  writeFileSync(modelsPath(r2.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r2.home), 0o600);
  const pv2 = previewOf(await r2.send({ t: "providers.preview", form: FORM }));
  const e2 = await r2.send({ t: "providers.connect", hash: pv2.hash, confirm: true });
  assert.equal(e2.t === "providers.error" && e2.code, "failed");
  assert.equal(readFileSync(modelsPath(r2.home), "utf8"), raw, "missing earlier provider rolls back");

  // before fails -> nothing is written at all
  const r3 = rig({ probes: [{ state: "failed" }] });
  t.after(r3.cleanup);
  writeFileSync(modelsPath(r3.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r3.home), 0o600);
  const pv3 = previewOf(await r3.send({ t: "providers.preview", form: FORM }));
  const e3 = await r3.send({ t: "providers.connect", hash: pv3.hash, confirm: true });
  assert.equal(e3.t === "providers.error" && e3.code, "failed");
  assert.equal(readFileSync(modelsPath(r3.home), "utf8"), raw);
  assert.equal(r3.probes, 1, "no after probe when the before load failed");
});

test("[lc130-p2a] M10 providers.discover through the service: fake 127.0.0.1 server, no key, audit, limit and one at a time", async (t) => {
  const log: Array<{ path: string; auth?: string }> = [];
  let delay = 0;
  const server = createServer((req, res) => {
    log.push({ path: req.url ?? "", ...(typeof req.headers.authorization === "string" ? { auth: req.headers.authorization } : {}) });
    const answer = () => {
      if ((req.url ?? "").endsWith("/models")) {
        const text = JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b:7b" }] });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
        res.end(text);
      } else { res.writeHead(404); res.end("SECRET"); }
    };
    if (delay > 0) setTimeout(answer, delay); else answer();
  });
  servers.push(server);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = (server.address() as AddressInfo).port;
  const r = rig();
  t.after(r.cleanup);
  const ok = await r.send({ t: "providers.discover", url: `http://127.0.0.1:${port}` });
  assert.equal(ok.t, "providers.discover");
  if (ok.t === "providers.discover") {
    assert.equal(ok.address, "this_computer");
    assert.deepEqual(ok.models, ["model-a", "model-b:7b"]);
  }
  assert.equal(log[0]!.path, "/v1/models");
  assert.equal(log[0]!.auth, undefined, "discovery never sends a key");
  assert.equal(r.logs.at(-1)?.event, "providers_discover");
  assert.equal(r.logs.at(-1)?.result, "ok");
  assert.equal(JSON.stringify(r.logs).includes("127.0.0.1"), false, "audit holds no address");
  // per-login rate limit (1/s)
  const lim = await r.send({ t: "providers.discover", url: `http://127.0.0.1:${port}` });
  assert.equal(lim.t === "providers.error" && lim.code, "limit");
  r.clock.t += 1001;
  // one at a time: a slow first call makes the second busy
  delay = 120;
  const first = r.svc.handle({ t: "providers.discover", url: `http://127.0.0.1:${port}` }, { fp: "bbbbbbbb", send: () => {} });
  await new Promise((res) => setTimeout(res, 10));
  const busyGot: ProvidersServerMsg[] = [];
  await r.svc.handle({ t: "providers.discover", url: `http://127.0.0.1:${port}` }, { fp: "cccccccc", send: (m) => busyGot.push(m) });
  assert.deepEqual(busyGot, [{ t: "providers.error", code: "busy", ref: "providers.discover", why: "another request is already running" }]);
  await first;
  delay = 0;
  // blocked URL through the service: no request is made
  const before = log.length;
  const blocked = await r.send({ t: "providers.discover", url: "http://169.254.169.254/latest" }, "dddddddd");
  assert.equal(blocked.t === "providers.error" && blocked.code, "address");
  assert.equal(log.length, before);
});

test("[lc130-p2a] registry trouble refuses preview/connect without writing; needsKey block omits apiKey", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const regFile = join(r.configDir, "providers.json");
  writeFileSync(regFile, "{bad", { mode: 0o600 });
  chmodSync(regFile, 0o600);
  const p = await r.send({ t: "providers.preview", form: FORM });
  assert.equal(p.t === "providers.error" && p.code, "failed");
  assert.equal(existsSync(modelsPath(r.home)), false);
  rmSync(regFile);
  r.clock.t += 1001;
  const pv = previewOf(await r.send({ t: "providers.preview", form: { ...FORM, needsKey: true } }));
  const blockCfg = (JSON.parse(`{${pv.block}}`) as Record<string, Record<string, unknown>>)[pv.id]!;
  assert.equal(Object.hasOwn(blockCfg, "apiKey"), false);
});


test("[lc130-s2 P1-2] an earlier provider missing from both probes (no login) does not roll back a connect; one that disappears does", async (t) => {
  const raw = `{\n  "providers": {\n    "other": { "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "k" },\n    "keyless": { "baseUrl": "https://lab.example.com/v1", "api": "openai-completions", "models": [] }\n  }\n}\n`;
  const r = rig({ probes: [{ state: "ok", providers: ["other"] }, { state: "ok", providers: ["other", "relay-lab-server-aaaa0001"] }] });
  t.after(r.cleanup);
  writeFileSync(modelsPath(r.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r.home), 0o600);
  const pv = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  const ok = connectOf(await r.send({ t: "providers.connect", hash: pv.hash, confirm: true }));
  assert.equal(ok.id, pv.id, "a provider not listed by either probe does not block the connect");
  const after = JSON.parse(readFileSync(modelsPath(r.home), "utf8")) as { providers: Record<string, unknown> };
  assert.deepEqual(Object.keys(after.providers).sort(), ["keyless", "other", pv.id].sort());
  assert.equal(readFileSync(join(r.configDir, "providers.json"), "utf8").includes(pv.id), true);

  // a provider listed before that is gone after still rolls back
  const r2 = rig({ probes: [{ state: "ok", providers: ["other", "keyless"] }, { state: "ok", providers: ["keyless"] }] });
  t.after(r2.cleanup);
  writeFileSync(modelsPath(r2.home), raw, { mode: 0o600 });
  chmodSync(modelsPath(r2.home), 0o600);
  const pv2 = previewOf(await r2.send({ t: "providers.preview", form: FORM }));
  const bad = await r2.send({ t: "providers.connect", hash: pv2.hash, confirm: true });
  assert.equal(bad.t === "providers.error" && bad.code, "failed");
  assert.equal(readFileSync(modelsPath(r2.home), "utf8"), raw, "the listed provider that disappeared rolls the write back");
});

test("[lc130-s2 P2-2] preview and connect have their own limiter; preview is one at a time and bounded by the DNS timeout", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const p1 = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  const p2 = await r.send({ t: "providers.preview", form: FORM });
  assert.equal(p2.t === "providers.error" && p2.code, "limit", "preview is rate-limited per login");
  r.clock.t += 1001;
  const c1 = connectOf(await r.send({ t: "providers.connect", hash: p1.hash, confirm: true }));
  assert.equal(c1.id, p1.id);
  const p3 = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  const c2 = await r.send({ t: "providers.connect", hash: p3.hash, confirm: true });
  assert.equal(c2.t === "providers.error" && c2.code, "limit", "connect has its own limiter");

  // one preview at a time: a slow DNS lookup makes a second preview busy
  const slow = rig({ deps: { lookup: async () => { await new Promise((res) => setTimeout(res, 120)); return ["127.0.0.1"]; } } });
  t.after(slow.cleanup);
  const first = slow.svc.handle({ t: "providers.preview", form: { ...FORM, url: "http://localhost:1234" } }, { fp: "aaaaaaaa", send: () => {} });
  await new Promise((res) => setTimeout(res, 10));
  const busyGot: ProvidersServerMsg[] = [];
  await slow.svc.handle({ t: "providers.preview", form: FORM }, { fp: "bbbbbbbb", send: (m) => busyGot.push(m) });
  assert.deepEqual(busyGot, [{ t: "providers.error", code: "busy", ref: "providers.preview", why: "another request is already running" }]);
  await first;

  // a lookup that never answers returns offline within the bounded lookup timeout, not hang
  const hang = rig({ deps: { discoverTimeoutMs: 60, lookup: () => new Promise<string[]>(() => {}) } });
  t.after(hang.cleanup);
  const started = Date.now();
  const timed = await hang.send({ t: "providers.preview", form: { ...FORM, url: "http://slow.example:1234" } });
  assert.equal(timed.t === "providers.error" && timed.code, "offline");
  assert.ok(Date.now() - started < 1000, "preview DNS lookup was bounded");
});

test("[lc130-s2 note] discovery 404 or broken JSON is code failed, not address; no body text leaks", async (t) => {
  const server = createServer((req, res) => {
    if ((req.url ?? "").startsWith("/bad-json")) { res.writeHead(200, { "Content-Type": "application/json" }); res.end("<html>SECRET-BODY</html>"); return; }
    res.writeHead(404, { "Content-Type": "text/plain" }); res.end("SECRET-NOT-FOUND");
  });
  servers.push(server);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = (server.address() as AddressInfo).port;
  const r = rig();
  t.after(r.cleanup);
  const a = await r.send({ t: "providers.discover", url: `http://127.0.0.1:${port}/missing` });
  assert.equal(a.t === "providers.error" && a.code, "failed");
  assert.equal(JSON.stringify(a).includes("SECRET"), false);
  r.clock.t += 1001;
  const b = await r.send({ t: "providers.discover", url: `http://127.0.0.1:${port}/bad-json` });
  assert.equal(b.t === "providers.error" && b.code, "failed");
  assert.equal(JSON.stringify(b).includes("SECRET"), false);
});

// --- [lc130-p2b] refs, detach, summary ---
const REF_ID = "relay-lab-server-aaaa0001";
const refsOf = (a: ProvidersServerMsg) => { assert.equal(a.t, "providers.refs"); if (a.t !== "providers.refs") throw new Error("type"); return a; };

function seedEndpoint(r: ReturnType<typeof rig>, o: { keySavedAt?: number; models?: string; auth?: string; record?: Record<string, unknown> } = {}) {
  const rawModels = o.models ?? `{\n  "providers": {\n    "other": { "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "${SENTINEL}", "headers": { "X-Keep": "1" } },\n    "${REF_ID}": { "name": "Lab Server", "baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions", "apiKey": "relay-local", "models": [{ "id": "llama-3.1:8b", "name": "llama-3.1:8b", "contextWindow": 32768 }] }\n  },\n  "unknownTop": 1\n}\n`;
  writeFileSync(modelsPath(r.home), rawModels, { mode: 0o600 });
  chmodSync(modelsPath(r.home), 0o600);
  const entry = { id: REF_ID, origin: "http://127.0.0.1:1234", savedUrl: "http://127.0.0.1:1234/v1", label: "Lab Server", address: "this_computer", at: 1_700_000_000_000, ...(o.keySavedAt !== undefined ? { keySavedAt: o.keySavedAt } : {}) };
  writeFileSync(join(r.configDir, "providers.json"), JSON.stringify({ v: 1, endpoints: { [REF_ID]: entry }, detached: [] }) + "\n", { mode: 0o600 });
  chmodSync(join(r.configDir, "providers.json"), 0o600);
  if (o.auth !== undefined) {
    mkdirSync(join(r.home, ".pi", "agent"), { recursive: true, mode: 0o700 });
    writeFileSync(join(r.home, ".pi", "agent", "auth.json"), o.auth, { mode: 0o600 });
    chmodSync(join(r.home, ".pi", "agent", "auth.json"), 0o600);
  }
  const settingsPath = join(r.home, ".pi", "agent", "settings.json");
  writeFileSync(settingsPath, `{"keep": "${SENTINEL}"}\n`, { mode: 0o600 });
  chmodSync(settingsPath, 0o600);
  return { rawModels, settingsPath, settingsRaw: `{"keep": "${SENTINEL}"}\n` };
}

test("[lc130-p2b] refs: default, presets, templates and running roles; canDetach and key date for Relay's endpoint only", async (t) => {
  const auth = `{\n  "openai": { "type": "oauth", "access": "a", "refresh": "r", "expires": 1 },\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const r = rig({ deps: {
    settings: () => ({
      modelDefault: { mode: "model", ref: `${REF_ID}/llama-3.1:8b` },
      teamPresets: [{ name: "Lab pair", roles: ["backend"], models: { lead: `${REF_ID}/llama-3.1:8b` } }],
    }),
    templates: async () => ({ personal: [{ name: "Lab helper", model: `${REF_ID}/llama-3.1:8b` }], builtins: [{ name: "Architect", model: "openai/gpt" }] }) as never,
    sessions: async () => [{ name: "shop", roles: [{ key: "lead", model: `${REF_ID}/llama-3.1:8b` }, { key: "backend", model: "openai-codex/o" }] }],
  } });
  t.after(r.cleanup);
  seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const a = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(a.id, REF_ID);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.equal(a.canDetach, true);
  assert.equal(a.keySavedAt, 1_700_000_000_500);
  assert.deepEqual(a.refs, { isDefault: true, presets: ["Lab pair"], templates: ["Lab helper"], sessions: [{ name: "shop", roles: ["lead"] }] });
  assert.equal(a.models, 1);
  assert.equal(Object.hasOwn(a, "extraFields"), false);
  assert.equal(Object.hasOwn(a, "unrecorded"), false);
  // a built-in provider not created by Relay: refs shown, no detach
  const b = refsOf(await r.send({ t: "providers.refs", id: "openai" }));
  assert.equal(b.canDetach, false);
  assert.equal(Object.hasOwn(b, "keySavedAt"), false);
  assert.equal(JSON.stringify(b).includes(SENTINEL), false);
  // no key saved by Relay: no keySavedAt even if an auth entry exists
  const r2 = rig();
  t.after(r2.cleanup);
  seedEndpoint(r2, { auth });
  const c = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(c.canDetach, true);
  assert.equal(Object.hasOwn(c, "keySavedAt"), false);
  // corrupt registry refuses
  const r3 = rig();
  t.after(r3.cleanup);
  writeFileSync(join(r3.configDir, "providers.json"), "{bad", { mode: 0o600 });
  chmodSync(join(r3.configDir, "providers.json"), 0o600);
  const bad = await r3.send({ t: "providers.refs", id: REF_ID });
  assert.equal(bad.t === "providers.error" && bad.code, "failed");
});

test("[lc130-p2b] detach: removes only our block and our auth entry, leaves every other byte, never settings.json", async (t) => {
  const auth = `{\n  "openai": { "type": "oauth", "access": "a", "refresh": "r", "expires": 1 },\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" },\n  "anthropic": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const r = rig();
  t.after(r.cleanup);
  const { rawModels, settingsPath, settingsRaw } = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  // [lc130-p2d s3 P1] removeKey is always refused for now and changes nothing
  const refusedKey = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
  assert.equal(refusedKey.t === "providers.error" && refusedKey.code, "failed");
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels);
  assert.equal(readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8"), auth);
  r.clock.t += 1001;
  const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true });
  assert.deepEqual(ans, { t: "providers.detach", id: REF_ID, removed: true });
  const afterModels = readFileSync(modelsPath(r.home), "utf8");
  const mj = JSON.parse(afterModels) as { providers: Record<string, unknown>; unknownTop: number };
  assert.equal(Object.hasOwn(mj.providers, REF_ID), false);
  assert.equal(mj.unknownTop, 1);
  const otherLine = rawModels.split(`"${REF_ID}"`)[0]!.split('"providers": {')[1]!.trim().replace(/,$/, "");
  assert.ok(afterModels.includes(otherLine), `other provider bytes identical:\n${afterModels}`);
  const afterAuth = readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8");
  assert.equal(afterAuth, auth, "auth.json is never touched by detach");
  assert.equal(readFileSync(settingsPath, "utf8"), settingsRaw, "pi settings.json is never touched");
  const rec = JSON.parse(readFileSync(join(r.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, unknown>; detached: string[] };
  assert.equal(Object.hasOwn(rec.endpoints, REF_ID), false);
  assert.deepEqual(rec.detached, [REF_ID]);
  assert.equal(JSON.stringify(r.logs).includes(SENTINEL), false, "audit holds no secrets");
  assert.equal(JSON.stringify(ans).includes(SENTINEL), false);
  // second refs on the now detached id: no detach offered
  const again = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(again.canDetach, false);
  assert.equal(Object.hasOwn(again, "keySavedAt"), false);
});

test("[lc130-p2b] detach confirm, stale hash, no saved key, obstacle and auth safety refuse before any write", async (t) => {
  const auth = `{\n  "openai": { "type": "oauth", "access": "a", "refresh": "r", "expires": 1 },\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const r = rig();
  t.after(r.cleanup);
  const { rawModels, settingsPath, settingsRaw } = seedEndpoint(r, { auth });
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  // no keySavedAt: removeKey is refused and nothing changes
  r.clock.t += 1001;
  const noKey = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
  assert.equal(noKey.t === "providers.error" && noKey.code, "failed");
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels);
  assert.equal(readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8"), auth);
  // without removeKey the detach removes the block and leaves auth.json byte-identical
  r.clock.t += 1001;
  const ok = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true });
  assert.deepEqual(ok, { t: "providers.detach", id: REF_ID, removed: true });
  assert.equal(readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8"), auth);
  assert.equal(readFileSync(settingsPath, "utf8"), settingsRaw);

  // stale hash: refs change after refs answer
  const r2 = rig({ deps: { settings: () => ({ modelDefault: { mode: "unset" }, teamPresets: [] }) } });
  t.after(r2.cleanup);
  seedEndpoint(r2, { keySavedAt: 1_700_000_000_500, auth });
  const rA = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  // a different registry state (new keySavedAt) makes the old hash stale
  const recPath = join(r2.configDir, "providers.json");
  const rec = JSON.parse(readFileSync(recPath, "utf8")) as { endpoints: Record<string, { keySavedAt?: number }> };
  rec.endpoints[REF_ID]!.keySavedAt = 1_700_000_000_999;
  writeFileSync(recPath, JSON.stringify(rec) + "\n", { mode: 0o600 });
  chmodSync(recPath, 0o600);
  const stale = await r2.send({ t: "providers.detach", id: REF_ID, hash: rA.hash, confirm: true });
  assert.equal(stale.t === "providers.error" && stale.code, "changed");
  assert.equal(readFileSync(modelsPath(r2.home), "utf8").includes(REF_ID), true);

  // unknown id (not Relay's endpoint): not found, no writes
  const r3 = rig();
  t.after(r3.cleanup);
  seedEndpoint(r3, { auth });
  const refs3 = refsOf(await r3.send({ t: "providers.refs", id: REF_ID }));
  const recPath3 = join(r3.configDir, "providers.json");
  writeFileSync(recPath3, JSON.stringify({ v: 1, endpoints: {}, detached: [] }) + "\n", { mode: 0o600 });
  chmodSync(recPath3, 0o600);
  const missing = await r3.send({ t: "providers.detach", id: REF_ID, hash: refs3.hash, confirm: true });
  assert.equal(missing.t === "providers.error" && missing.code, "changed", "hash no longer matches after the record changed");
  r3.clock.t += 1001;
  const refs3b = refsOf(await r3.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(refs3b.canDetach, false);
  const notOurs = await r3.send({ t: "providers.detach", id: REF_ID, hash: refs3b.hash, confirm: true });
  assert.equal(notOurs.t === "providers.error" && notOurs.code, "not_found");
  assert.equal(readFileSync(modelsPath(r3.home), "utf8").includes(REF_ID), true);
  assert.equal(readFileSync(join(r3.home, ".pi", "agent", "auth.json"), "utf8"), auth);

  // loose auth.json mode with removeKey: refused before any write
  const r4 = rig();
  t.after(r4.cleanup);
  seedEndpoint(r4, { keySavedAt: 1_700_000_000_500, auth });
  chmodSync(join(r4.home, ".pi", "agent", "auth.json"), 0o644);
  const refs4 = refsOf(await r4.send({ t: "providers.refs", id: REF_ID }));
  const loose = await r4.send({ t: "providers.detach", id: REF_ID, hash: refs4.hash, confirm: true, removeKey: true });
  assert.equal(loose.t === "providers.error" && loose.code, "failed");
  assert.equal(readFileSync(modelsPath(r4.home), "utf8").includes(REF_ID), true);
  assert.equal(readFileSync(join(r4.home, ".pi", "agent", "auth.json"), "utf8"), auth);

  // models.json with comments: refused before any write
  const r5 = rig();
  t.after(r5.cleanup);
  seedEndpoint(r5, { keySavedAt: 1_700_000_000_500, auth, models: `{ // note\n  "providers": { "${REF_ID}": { "baseUrl": "http://127.0.0.1:1234/v1", "models": [] } }\n}\n` });
  const refs5 = refsOf(await r5.send({ t: "providers.refs", id: REF_ID }));
  const obs = await r5.send({ t: "providers.detach", id: REF_ID, hash: refs5.hash, confirm: true });
  assert.equal(obs.t === "providers.error" && obs.code, "failed");
  assert.equal(readFileSync(modelsPath(r5.home), "utf8").includes(REF_ID), true);
  assert.equal(readFileSync(join(r5.home, ".pi", "agent", "auth.json"), "utf8"), auth);
});

test("[lc130-p2b] summary: fixed redacted answer, no sentinels in answer or audit; corrupt record fails", async (t) => {
  const auth = `{ "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" } }\n`;
  const r = rig({ deps: {
    relayVersion: "0.6.1", piVersion: "1.12.0",
    models: { get: async () => ({ state: "ok" }) },
    summary: async () => ({ rows: [
      { id: "openai", name: "SECRET-NAME", kind: "builtin", owner: "pi", login: "key", status: "signed_in", listed: 1, models: ["openai/m"], test: "answered", reply: { model: "openai/m", word: "ok", at: 5 } },
      { id: "myext", name: "SECRET-NAME", kind: "extension", owner: "pi", login: "unknown", status: "could_not_check", listed: null, models: [], test: "not_tested" },
    ] }),
  } });
  t.after(r.cleanup);
  seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const a = await r.send({ t: "providers.summary" });
  assert.deepEqual(a, { t: "providers.summary", summary: { relayVersion: "0.6.1", piVersion: "1.12.0", modelList: "ok", providers: [
    { label: "custom endpoint 1", kind: "endpoint", login: "key", address: "this_computer" },
    { label: "built-in provider 1", kind: "builtin", login: "key", status: "signed_in", reply: { word: "ok", at: 5 } },
    { label: "extension provider 1", kind: "extension", login: "unknown", status: "could_not_check" },
  ] } });
  const out = JSON.stringify(a) + JSON.stringify(r.logs);
  for (const s of [SENTINEL, REF_ID, "Lab Server", "127.0.0.1", "SECRET-NAME", "http://"]) assert.equal(out.includes(s), false, `summary/audit leak ${s}`);

  // corrupt record refuses summary, fixed error only
  const r2 = rig();
  t.after(r2.cleanup);
  writeFileSync(join(r2.configDir, "providers.json"), `{bad ${SENTINEL}`, { mode: 0o600 });
  chmodSync(join(r2.configDir, "providers.json"), 0o600);
  const bad = await r2.send({ t: "providers.summary" });
  assert.equal(bad.t === "providers.error" && bad.code, "failed");
  assert.equal(JSON.stringify(bad).includes(SENTINEL), false);
});

// --- [lc130-p2c] review fixes ---
test("[lc130-p2c] connect refreshes the shared model probe with get(false, 0) after a successful write, before answering", async (t) => {
  const calls: Array<[boolean | undefined, number | undefined]> = [];
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const r = rig({ deps: { models: { get: async (refresh?: boolean, maxAgeMs?: number) => { calls.push([refresh, maxAgeMs]); await gate; return { state: "ok" }; } } } });
  t.after(r.cleanup);
  const pv = previewOf(await r.send({ t: "providers.preview", form: FORM }));
  const got: ProvidersServerMsg[] = [];
  const handling = r.svc.handle({ t: "providers.connect", hash: pv.hash, confirm: true }, { fp: "aaaaaaaa", send: (m) => got.push(m) });
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(calls, [[false, 0]], "the shared probe is asked for a fresh list once");
  assert.equal(got.length, 0, "the connect answer waits for the probe refresh");
  release();
  await handling;
  assert.equal(got.length, 1);
  assert.equal(parseProvidersServerMsg(JSON.stringify(got[0]))?.t, "providers.connect");
});

test("[lc130-p2c] preview refuses a joined provider/model ref over 101 chars with a clear reason; 101 passes", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  // longest generated id: relay- + 12-char slug + - + 8 hex = 27; 27 + 1 + 74 = 102
  const longModel = "m".repeat(74);
  const refused = await r.send({ t: "providers.preview", form: { ...FORM, label: "aaaaaaaaaaaa", model: longModel } });
  assert.equal(refused.t, "providers.error");
  if (refused.t === "providers.error") {
    assert.equal(refused.code, "model_too_long");
    assert.match(refused.why ?? "", /shorter model id/);
  }
  assert.equal(existsSync(modelsPath(r.home)), false, "nothing written");
  r.clock.t += 1001;
  const ok = previewOf(await r.send({ t: "providers.preview", form: { ...FORM, label: "aaaaaaaaaaaa", model: "m".repeat(73) } }));
  assert.equal(`${ok.id}/${"m".repeat(73)}`.length, 101);
  assert.equal(ok.block.includes("m".repeat(73)), true);
});

test("[lc130-p2c] a needsKey endpoint connects without being listed by the probe after the write", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const form = { ...FORM, needsKey: true };
  const pv = previewOf(await r.send({ t: "providers.preview", form }));
  assert.equal(pv.block.includes("apiKey"), false, "no dummy key for a key endpoint");
  const cn = connectOf(await r.send({ t: "providers.connect", hash: pv.hash, confirm: true }));
  assert.equal(cn.id, pv.id);
  const parsed = JSON.parse(readFileSync(modelsPath(r.home), "utf8")) as { providers: Record<string, Record<string, unknown>> };
  assert.equal(Object.hasOwn(parsed.providers[pv.id]!, "apiKey"), false);
  assert.equal(r.probes, 2, "before and after probes ran");
  const rec = JSON.parse(readFileSync(join(r.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, unknown> };
  assert.equal(Object.hasOwn(rec.endpoints, pv.id), true);
});


// --- [lc130-p2d] review fixes ---
test("[lc130-p2d] detach refreshes the shared model probe with get(false, 0) before answering", async (t) => {
  const calls: Array<[boolean | undefined, number | undefined]> = [];
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const r = rig({ deps: { models: { get: async (refresh?: boolean, maxAgeMs?: number) => { calls.push([refresh, maxAgeMs]); await gate; return { state: "ok" }; } } } });
  t.after(r.cleanup);
  seedEndpoint(r);
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  const got: ProvidersServerMsg[] = [];
  const handling = r.svc.handle({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true }, { fp: "aaaaaaaa", send: (m) => got.push(m) });
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(calls, [[false, 0]], "the shared probe is asked for a fresh list once");
  assert.equal(got.length, 0, "the detach answer waits for the probe refresh");
  release();
  await handling;
  assert.equal(got.length, 1);
  assert.equal(parseProvidersServerMsg(JSON.stringify(got[0]))?.t, "providers.detach");
});

test("[lc130-p2d] refs: model count and extraFields without names/values; unrecorded block marked; sessionsWithoutReport passes through", async (t) => {
  const r = rig({ deps: { sessions: async () => ({ sessions: [], withoutReport: true }) as never } });
  t.after(r.cleanup);
  const raw = `{\n  "providers": {\n    "${REF_ID}": { "name": "Lab", "baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions", "apiKey": "${SENTINEL}", "headers": { "X-Secret": "${SENTINEL}" }, "models": [{ "id": "MODEL-FIRST", "name": "MODEL-FIRST", "contextWindow": 4096 }, { "id": "MODEL-SECOND", "name": "MODEL-SECOND", "contextWindow": 4096, "input": ["text"] }] }\n  }\n}\n`;
  seedEndpoint(r, { models: raw });
  const a = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(a.models, 2);
  assert.equal(a.extraFields, true);
  assert.equal(a.refs.sessionsWithoutReport, true);
  const text = JSON.stringify(a);
  for (const bad of [SENTINEL, "X-Secret", "baseUrl", "apiKey", "headers", "MODEL-FIRST", "MODEL-SECOND", "4096"]) assert.equal(text.includes(bad), false, `refs answer leaks ${bad}`);
  // a standard Relay block: 1 model, no extra fields
  const r2 = rig();
  t.after(r2.cleanup);
  seedEndpoint(r2);
  const b = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(b.models, 1);
  assert.equal(Object.hasOwn(b, "extraFields"), false);
});

test("[lc130-p2d] refs marks a relay block that has no record, and summary counts it as a custom endpoint", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  seedEndpoint(r);
  writeFileSync(join(r.configDir, "providers.json"), JSON.stringify({ v: 1, endpoints: {}, detached: [] }) + "\n", { mode: 0o600 });
  chmodSync(join(r.configDir, "providers.json"), 0o600);
  const a = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(a.canDetach, false);
  assert.equal(a.unrecorded, true);
  assert.equal(a.models, 1);
  const r2 = rig({ deps: { summary: async () => ({ rows: [
    { id: REF_ID, name: "x", kind: "endpoint", owner: "relay", login: "unknown", status: "no_models", listed: 0, models: [], test: "not_tested" },
  ] }) } });
  t.after(r2.cleanup);
  seedEndpoint(r2);
  writeFileSync(join(r2.configDir, "providers.json"), JSON.stringify({ v: 1, endpoints: {}, detached: [] }) + "\n", { mode: 0o600 });
  chmodSync(join(r2.configDir, "providers.json"), 0o600);
  const sum = await r2.send({ t: "providers.summary" });
  assert.equal(sum.t, "providers.summary");
  if (sum.t === "providers.summary") {
    assert.equal(sum.summary.modelList, "failed");
    assert.deepEqual(sum.summary.providers, [{ label: "custom endpoint 1", kind: "endpoint", login: "unknown", status: "no_models" }]);
  }
});

test("[lc130-p2d] summary: modelList status and provider status per row", async (t) => {
  const r = rig({ deps: {
    models: { get: async () => ({ state: "ok", problem: "models_json" }) },
    summary: async () => ({ rows: [
      { id: "openai", name: "OpenAI", kind: "builtin", owner: "pi", login: "key", status: "signed_in", listed: 1, models: [], test: "not_tested" },
      { id: "myext", name: "Ext", kind: "extension", owner: "pi", login: "unknown", status: "could_not_check", listed: null, models: [], test: "not_tested" },
    ] }),
  } });
  t.after(r.cleanup);
  const a = await r.send({ t: "providers.summary" });
  assert.equal(a.t, "providers.summary");
  if (a.t === "providers.summary") {
    assert.equal(a.summary.modelList, "models_json");
    assert.equal(a.summary.providers.find((p) => p.kind === "builtin")?.status, "signed_in");
    assert.equal(a.summary.providers.find((p) => p.kind === "extension")?.status, "could_not_check");
  }
});

test("[lc130-b2] summary counts a stale ok model list as failed", async (t) => {
  const r = rig({ deps: {
    models: { get: async () => ({ state: "ok", stale: true, at: 1, list: { providers: [], models: [] } }) },
    summary: async () => ({ rows: [] }),
  } });
  t.after(r.cleanup);
  const a = await r.send({ t: "providers.summary" });
  assert.equal(a.t, "providers.summary");
  if (a.t === "providers.summary") assert.equal(a.summary.modelList, "failed", "a stale model list is not ok");
});

test("[lc130-s4b] P2-1: detach re-reads the record after logout and keeps changes made meanwhile", async (t) => {
  const auth = `{\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  let entered!: () => void;
  const enteredP = new Promise<void>((r) => { entered = r; });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const r = rig({ deps: { keys: {
    logout: async () => { entered(); await gate; return { ok: true as const }; },
    keyLeft: async () => true,
  } } });
  t.after(r.cleanup);
  seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const idB = "relay-other-bbbb0002";
  const recPath = join(r.configDir, "providers.json");
  const rec0 = JSON.parse(readFileSync(recPath, "utf8"));
  rec0.endpoints[idB] = { id: idB, origin: "http://127.0.0.1:5678", savedUrl: "http://127.0.0.1:5678/v1", label: "Other", address: "this_computer", at: 1_700_000_000_000 };
  writeFileSync(recPath, JSON.stringify(rec0) + "\n"); chmodSync(recPath, 0o600);
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  const pending = r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
  await enteredP;
  const latest = JSON.parse(readFileSync(recPath, "utf8"));
  latest.endpoints[idB].keySavedAt = 1_700_000_000_900;
  writeFileSync(recPath, JSON.stringify(latest) + "\n"); chmodSync(recPath, 0o600);
  release();
  const ans = await pending;
  assert.deepEqual(ans, { t: "providers.detach", id: REF_ID, removed: true, keyLeft: true });
  const after = JSON.parse(readFileSync(recPath, "utf8"));
  assert.equal(after.endpoints[idB]?.keySavedAt, 1_700_000_000_900, "a keySavedAt written during logout is kept");
  assert.equal(Object.hasOwn(after.endpoints, REF_ID), false);
  assert.ok(after.detached.includes(REF_ID));
  assert.equal(r.logs.at(-1)?.event, "providers_detach");
  assert.equal(r.logs.at(-1)?.result, "ok_key", "a detach that removed the key has its own audit word");
});

test("[lc130-b3] detach clears keySavedAt right after logout, even when a later step fails", async (t) => {
  const auth = `{\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  let modelsPathForHook: string | undefined;
  const r = rig({ deps: { keys: { logout: async () => {
    if (modelsPathForHook !== undefined) {
      writeFileSync(modelsPathForHook, readFileSync(modelsPathForHook, "utf8") + "\n");
      chmodSync(modelsPathForHook, 0o600);
    }
    return { ok: true as const };
  }, keyLeft: async () => false } } });
  t.after(r.cleanup);
  seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  modelsPathForHook = modelsPath(r.home);
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(refs.keySavedAt, 1_700_000_000_500);
  const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
  assert.equal(ans.t === "providers.error" && ans.code, "changed");
  if (ans.t === "providers.error") assert.match(ans.why ?? "", /the key was already removed/);
  const rec = JSON.parse(readFileSync(join(r.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, Record<string, unknown>> };
  assert.ok(rec.endpoints[REF_ID] !== undefined, "the record still holds the endpoint after the failed models write");
  assert.equal(Object.hasOwn(rec.endpoints[REF_ID]!, "keySavedAt"), false, "keySavedAt was cleared right after logout");
});

test("[lc130-s4c] detach failures after removing the key say the key was already removed", async (t) => {
  const auth = `{\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const keyed = { keys: { logout: async () => ({ ok: true as const }), keyLeft: async () => false } };
  // record write fails after logout -> rolled back, but the key was already removed
  {
    const r = rig({ deps: keyed });
    t.after(() => { chmodSync(r.configDir, 0o700); r.cleanup(); });
    const { rawModels } = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
    const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
    chmodSync(r.configDir, 0o500);
    const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
    assert.equal(ans.t === "providers.error" && ans.code, "failed");
    if (ans.t === "providers.error") {
      assert.match(ans.why ?? "", /the key was already removed/);
      assert.match(ans.why ?? "", /rolled back/);
    }
    assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels, "models.json restored");
    assert.equal(r.logs.at(-1)?.result, "failed_key", "a failed detach after key removal audits failed_key");
  }
  // models.json changes during logout -> changed, and says the key was already removed
  {
    let files: { home: string; models: string } | undefined;
    const r = rig({ deps: { keys: { logout: async () => {
      if (files !== undefined) {
        writeFileSync(files.models, readFileSync(files.models, "utf8") + "\n");
        chmodSync(files.models, 0o600);
      }
      return { ok: true as const };
    }, keyLeft: async () => false } } });
    t.after(r.cleanup);
    const seeded = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
    files = { home: r.home, models: modelsPath(r.home) };
    const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
    const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
    assert.equal(ans.t === "providers.error" && ans.code, "changed");
    if (ans.t === "providers.error") assert.match(ans.why ?? "", /the key was already removed/);
    assert.notEqual(readFileSync(modelsPath(r.home), "utf8"), seeded.rawModels, "the changed models.json is left alone");
    assert.equal(r.logs.at(-1)?.result, "changed_key", "a changed detach after key removal audits changed_key");
  }
  // the record entry disappears during logout -> changed (models restored), says the key was already removed
  {
    let recPathForHook: string | undefined;
    const r = rig({ deps: { keys: { logout: async () => {
      if (recPathForHook !== undefined) {
        const j = JSON.parse(readFileSync(recPathForHook, "utf8")) as { endpoints: Record<string, unknown> };
        delete j.endpoints[REF_ID];
        writeFileSync(recPathForHook, JSON.stringify(j) + "\n"); chmodSync(recPathForHook, 0o600);
      }
      return { ok: true as const };
    }, keyLeft: async () => false } } });
    t.after(r.cleanup);
    const { rawModels } = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
    recPathForHook = join(r.configDir, "providers.json");
    const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
    const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
    assert.equal(ans.t === "providers.error" && ans.code, "changed");
    if (ans.t === "providers.error") assert.match(ans.why ?? "", /the key was already removed/);
    assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels, "models.json restored");
    assert.equal(r.logs.at(-1)?.result, "changed_key", "a vanished entry after key removal audits changed_key");
  }
  // a logout that fails before removing the key keeps the plain failed word
  {
    const r = rig({ deps: { keys: { logout: async () => ({ ok: false as const, reason: "failed" as const }), keyLeft: async () => true } } });
    t.after(r.cleanup);
    seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
    const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
    const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
    assert.equal(ans.t === "providers.error" && ans.code, "failed");
    assert.equal(r.logs.at(-1)?.result, "failed", "no key was removed, so no _key audit word");
  }
});

test("[lc130-p2d] preview: hand-added fields in our block get their own code; a comments file without our block detaches cleanly", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  const raw = `{\n  "providers": {\n    "${REF_ID}": { "name": "Lab Server", "baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions", "apiKey": "relay-local", "headers": { "X-Mine": "1" }, "models": [] }\n  }\n}\n`;
  seedEndpoint(r, { models: raw });
  const pv = await r.send({ t: "providers.preview", form: FORM });
  assert.equal(pv.t, "providers.error");
  if (pv.t === "providers.error") {
    assert.equal(pv.code, "block_fields");
    assert.match(pv.why ?? "", /fields in this endpoint/);
  }
  // a comments file that parses and lacks our block can be detached without touching models.json
  const r2 = rig();
  t.after(r2.cleanup);
  const comments = `{\n  // note\n  "providers": { "other": { "baseUrl": "http://127.0.0.1:9/v1", "models": [] } }\n}\n`;
  seedEndpoint(r2, { models: comments });
  const refs = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  assert.equal(refs.models, 0);
  const ans = await r2.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true });
  assert.deepEqual(ans, { t: "providers.detach", id: REF_ID, removed: true });
  assert.equal(readFileSync(modelsPath(r2.home), "utf8"), comments, "comments file stayed byte-identical");
  const rec = JSON.parse(readFileSync(join(r2.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, unknown>; detached: string[] };
  assert.equal(Object.hasOwn(rec.endpoints, REF_ID), false);
  assert.deepEqual(rec.detached, [REF_ID]);
});

test("[lc130-p2d] detach: record write failure rolls models back and says so; stale refs or models refs refuse", async (t) => {
  const r = rig();
  t.after(() => { chmodSync(r.configDir, 0o700); r.cleanup(); });
  const { rawModels } = seedEndpoint(r);
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  chmodSync(r.configDir, 0o500);
  const ans = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true });
  assert.equal(ans.t === "providers.error" && ans.code, "failed");
  if (ans.t === "providers.error") assert.match(ans.why ?? "", /rolled back/);
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels, "models.json restored");
  assert.equal(readFileSync(join(r.configDir, "providers.json"), "utf8").includes(REF_ID), true, "record unchanged");

  // changed default reference after refs answer -> hash no longer matches
  let ref: string = `${REF_ID}/llama-3.1:8b`;
  const r2 = rig({ deps: { settings: () => ({ modelDefault: { mode: "model", ref }, teamPresets: [] }) } });
  t.after(r2.cleanup);
  seedEndpoint(r2);
  const refs2 = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  ref = "openai/gpt";
  r2.clock.t += 1001;
  const staleRef = await r2.send({ t: "providers.detach", id: REF_ID, hash: refs2.hash, confirm: true });
  assert.equal(staleRef.t === "providers.error" && staleRef.code, "changed");
  // changed session roles after refs answer -> hash no longer matches
  const r3 = rig({ deps: { sessions: async () => [{ name: "shop", roles: [{ key: "lead", model: `${REF_ID}/llama-3.1:8b` }] }] } });
  t.after(r3.cleanup);
  seedEndpoint(r3);
  const refs3 = refsOf(await r3.send({ t: "providers.refs", id: REF_ID }));
  const r4 = rig({ deps: { sessions: async () => [{ name: "other", roles: [{ key: "backend", model: `${REF_ID}/llama-3.1:8b` }] }] } });
  t.after(r4.cleanup);
  seedEndpoint(r4);
  const refs4 = refsOf(await r4.send({ t: "providers.refs", id: REF_ID }));
  assert.notEqual(refs3.hash, refs4.hash, "session references are part of the hash");
  // models.json changed after refs answer -> hash no longer matches
  const r5 = rig();
  t.after(r5.cleanup);
  seedEndpoint(r5);
  const refs5 = refsOf(await r5.send({ t: "providers.refs", id: REF_ID }));
  writeFileSync(modelsPath(r5.home), readFileSync(modelsPath(r5.home), "utf8") + "\n", { mode: 0o600 });
  chmodSync(modelsPath(r5.home), 0o600);
  r5.clock.t += 1001;
  const staleModels = await r5.send({ t: "providers.detach", id: REF_ID, hash: refs5.hash, confirm: true });
  assert.equal(staleModels.t === "providers.error" && staleModels.code, "changed");
});

test("[lc130-p2d] detach: an auth.json changed in between is left alone and removeKey stays refused", async (t) => {
  const auth = `{\n  "openai": { "type": "oauth", "access": "a", "refresh": "r", "expires": 1 },\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const r = rig();
  t.after(r.cleanup);
  const { rawModels } = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  const changedAuth = auth.replace("\n}\n", `,\n  "anthropic": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`);
  writeFileSync(join(r.home, ".pi", "agent", "auth.json"), changedAuth, { mode: 0o600 });
  chmodSync(join(r.home, ".pi", "agent", "auth.json"), 0o600);
  // removeKey is always refused, even with keySavedAt present
  const refused = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true, removeKey: true });
  assert.equal(refused.t === "providers.error" && refused.code, "failed");
  assert.equal(readFileSync(modelsPath(r.home), "utf8"), rawModels);
  assert.equal(readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8"), changedAuth);
  r.clock.t += 1001;
  const ok = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true });
  assert.deepEqual(ok, { t: "providers.detach", id: REF_ID, removed: true });
  assert.equal(readFileSync(join(r.home, ".pi", "agent", "auth.json"), "utf8"), changedAuth, "auth.json is never rewritten");
});

test("[lc130-p2d] detach and summary enforce limit and busy", async (t) => {
  const r = rig();
  t.after(r.cleanup);
  seedEndpoint(r);
  const refs = refsOf(await r.send({ t: "providers.refs", id: REF_ID }));
  const first = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true }, "aaaaaaaa");
  assert.equal(first.t, "providers.detach");
  const limited = await r.send({ t: "providers.detach", id: REF_ID, hash: refs.hash, confirm: true }, "aaaaaaaa");
  assert.equal(limited.t === "providers.error" && limited.code, "limit");

  // detach busy: second connection while another is awaiting refs
  let releaseDetach!: () => void;
  const detachGate = new Promise<void>((res) => { releaseDetach = res; });
  let detachRefCalls = 0;
  const r2 = rig({ deps: { sessions: async () => { detachRefCalls++; if (detachRefCalls > 1) await detachGate; return []; } } });
  t.after(r2.cleanup);
  seedEndpoint(r2);
  const refs2 = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  const hold = r2.svc.handle({ t: "providers.detach", id: REF_ID, hash: refs2.hash, confirm: true }, { fp: "aaaaaaaa", send: () => {} });
  await new Promise((res) => setTimeout(res, 20));
  const busy = await r2.send({ t: "providers.detach", id: REF_ID, hash: refs2.hash, confirm: true }, "bbbbbbbb");
  assert.equal(busy.t === "providers.error" && busy.code, "busy");
  releaseDetach();
  await hold;

  // summary limit and busy
  let releaseSummary!: () => void;
  const summaryGate = new Promise<void>((res) => { releaseSummary = res; });
  const r3 = rig({ deps: { summary: async () => { await summaryGate; return { rows: [] }; } } });
  t.after(r3.cleanup);
  const s1 = r3.svc.handle({ t: "providers.summary" }, { fp: "aaaaaaaa", send: () => {} });
  await new Promise((res) => setTimeout(res, 20));
  const sb = await r3.send({ t: "providers.summary" }, "bbbbbbbb");
  assert.equal(sb.t === "providers.error" && sb.code, "busy");
  releaseSummary();
  await s1;
  const r4 = rig();
  t.after(r4.cleanup);
  await r4.send({ t: "providers.summary" }, "aaaaaaaa");
  const sl = await r4.send({ t: "providers.summary" }, "aaaaaaaa");
  assert.equal(sl.t === "providers.error" && sl.code, "limit");
});

test("[lc130-p3] detach with keys: logout runs before the models change, a failed logout changes nothing, keyLeft warns", async (t) => {
  const auth = `{\n  "openai": { "type": "oauth", "access": "a", "refresh": "r", "expires": 1 },\n  "${REF_ID}": { "type": "api_key", "key": "${SENTINEL}" }\n}\n`;
  const r = rig();
  t.after(r.cleanup);
  const { rawModels } = seedEndpoint(r, { keySavedAt: 1_700_000_000_500, auth });
  const recPath = join(r.configDir, "providers.json");
  const recBefore = readFileSync(recPath, "utf8");
  const authPath = join(r.home, ".pi", "agent", "auth.json");
  const order: string[] = [];
  let logoutAns: { ok: true } | { ok: false; reason: "locked" } = { ok: false, reason: "locked" };
  let loggedOut = false;
  const r2 = rig({ deps: { keys: {
    logout: async (id) => {
      assert.equal(id, REF_ID);
      order.push("logout");
      assert.ok(readFileSync(modelsPath(r.home), "utf8").includes(REF_ID), "models.json is still untouched during logout");
      assert.ok(readFileSync(recPath, "utf8").includes(REF_ID), "record still present during logout");
      if (logoutAns.ok) loggedOut = true;
      return logoutAns;
    },
    keyLeft: async (id) => { assert.equal(id, REF_ID); return !loggedOut && readFileSync(authPath, "utf8").includes(REF_ID); },
  } } });
  t.after(r2.cleanup);
  seedEndpoint(r2, { keySavedAt: 1_700_000_000_500, auth });
  const refsA = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  const locked = await r2.send({ t: "providers.detach", id: REF_ID, hash: refsA.hash, confirm: true, removeKey: true });
  assert.equal(locked.t === "providers.error" && locked.code, "failed");
  assert.equal(locked.t === "providers.error" && locked.why, "pi's credential file is locked; try again");
  assert.equal(readFileSync(modelsPath(r2.home), "utf8").includes(REF_ID), true);
  assert.equal(readFileSync(authPath, "utf8"), auth);
  assert.equal(readFileSync(join(r2.configDir, "providers.json"), "utf8").includes(REF_ID), true);
  // now logout succeeds; it must happen BEFORE models.json loses our block
  logoutAns = { ok: true };
  r2.clock.t += 1001;
  const refsB = refsOf(await r2.send({ t: "providers.refs", id: REF_ID }));
  const ok = await r2.send({ t: "providers.detach", id: REF_ID, hash: refsB.hash, confirm: true, removeKey: true });
  assert.deepEqual(ok, { t: "providers.detach", id: REF_ID, removed: true });
  assert.equal(order.filter((x) => x === "logout").length, 2);
  assert.equal(readFileSync(modelsPath(r2.home), "utf8").includes(REF_ID), false);
  const recAfter = JSON.parse(readFileSync(join(r2.configDir, "providers.json"), "utf8")) as { endpoints: Record<string, unknown>; detached: string[] };
  assert.equal(Object.hasOwn(recAfter.endpoints, REF_ID), false);
  assert.ok(recAfter.detached.includes(REF_ID));
  // without removeKey: detach succeeds and answers keyLeft when the entry is still in auth.json
  const r3 = rig({ deps: { keys: { logout: async () => ({ ok: true as const }), keyLeft: async () => true } } });
  t.after(r3.cleanup);
  seedEndpoint(r3, { keySavedAt: 1_700_000_000_500, auth });
  const refs3 = refsOf(await r3.send({ t: "providers.refs", id: REF_ID }));
  const left = await r3.send({ t: "providers.detach", id: REF_ID, hash: refs3.hash, confirm: true });
  assert.deepEqual(left, { t: "providers.detach", id: REF_ID, removed: true, keyLeft: true });
  assert.equal(readFileSync(join(r3.home, ".pi", "agent", "auth.json"), "utf8"), auth, "auth untouched without removeKey");
  // removeKey with no keySavedAt is refused before calling logout (M20)
  const r4 = rig({ deps: { keys: { logout: async () => { throw new Error("must not run"); }, keyLeft: async () => false } } });
  t.after(r4.cleanup);
  seedEndpoint(r4, { auth });
  const refs4 = refsOf(await r4.send({ t: "providers.refs", id: REF_ID }));
  const none = await r4.send({ t: "providers.detach", id: REF_ID, hash: refs4.hash, confirm: true, removeKey: true });
  assert.equal(none.t === "providers.error" && none.code, "failed");
  assert.equal(none.t === "providers.error" && none.why!.includes("no key saved by Relay"), true);
  assert.ok(readFileSync(modelsPath(r4.home), "utf8").includes(REF_ID));
});
