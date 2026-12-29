// [lc130-p2a] providers.* over the real websocket: strict parsing, routing to the service,
// login fingerprint, absent-service refusal and one real preview/connect with a temp pi home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wsOpen, start, until, type Frame } from "./http-fixture.ts";
import { parseProvidersServerMsg, type EndpointForm, type ProvidersClientMsg } from "../shared/providers.ts";
import { createProvidersService, type ProvidersService } from "./providers/service.ts";
import { modelsPath } from "./providers/modelsfile.ts";

const FORM: EndpointForm = { label: "Lab", url: "http://127.0.0.1:1234", api: "openai-completions", needsKey: false, model: "llama-3.1:8b", contextWindow: 32768 };

test("[lc130-p2a] ws: providers.* reaches the service with the login fingerprint; malformed ones are refused in the providers.error shape", async () => {
  const seen: Array<{ m: ProvidersClientMsg; fp: string }> = [];
  const providers: ProvidersService = {
    handle: async (m, c) => {
      seen.push({ m, fp: c.fp });
      if (m.t === "providers.discover") c.send({ t: "providers.discover", address: "this_computer", models: ["llama-3.1:8b"] });
      else if (m.t === "providers.preview") c.send({ t: "providers.preview", preview: { hash: "ab".repeat(32), id: "relay-lab-0123abcd", address: "this_computer", savedUrl: "http://127.0.0.1:1234/v1", block: `"relay-lab-0123abcd": {}`, othersUnchanged: 0 } });
      else if (m.t === "providers.refs") c.send({ t: "providers.refs", id: m.id, refs: { isDefault: false, presets: [], templates: [], sessions: [] }, hash: "cd".repeat(32), canDetach: false, models: 0 });
      else if (m.t === "providers.detach") c.send({ t: "providers.detach", id: m.id, removed: true });
      else if (m.t === "providers.summary") c.send({ t: "providers.summary", summary: { relayVersion: "0.6.1", piVersion: "unknown", modelList: "failed", providers: [] } });
      else c.send({ t: "providers.connect", id: "relay-lab-0123abcd", address: "this_computer", savedUrl: "http://127.0.0.1:1234/v1" });
    },
    idle: async () => {},
  };
  const f = await start({ providers } as never);
  const c = await wsOpen(f);
  c.send({ t: "providers.discover", url: "http://127.0.0.1:1234" });
  const disc = await c.waitFor((x: Frame) => x.t === "providers.discover");
  assert.ok(parseProvidersServerMsg(JSON.stringify(disc)), "valid answer");
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.fp, /^[0-9a-f]{8}$/);

  c.send({ t: "providers.connect", hash: "short", confirm: true });
  const bad = await c.waitFor((x: Frame) => x.t === "providers.error" && x.ref === "providers.connect");
  assert.deepEqual(bad, { t: "providers.error", code: "bad_request", ref: "providers.connect" });
  assert.equal(seen.length, 1, "invalid message never reaches the service");

  c.send({ t: "providers.preview", form: FORM });
  const pv = await c.waitFor((x: Frame) => x.t === "providers.preview");
  assert.ok(parseProvidersServerMsg(JSON.stringify(pv)));
  assert.equal(seen[1]!.m.t, "providers.preview");
  assert.deepEqual(seen[1]!.m.t === "providers.preview" && seen[1]!.m.form, FORM);
  c.send({ t: "providers.discover", url: "ftp://x" });
  const bad2 = await c.waitFor((x: Frame) => x.t === "providers.error" && x.code === "bad_request" && x.ref === "providers.discover");
  assert.equal(bad2.ref, "providers.discover");

  // [lc130-p2b] refs, detach and summary reach the service with the same fingerprint; malformed forms are refused
  const n = seen.length;
  c.send({ t: "providers.refs", id: "relay-lab-0123abcd" });
  const refs = await c.waitFor((x: Frame) => x.t === "providers.refs");
  assert.ok(parseProvidersServerMsg(JSON.stringify(refs)));
  c.send({ t: "providers.detach", id: "relay-lab-0123abcd", hash: "cd".repeat(32), confirm: true });
  const det = await c.waitFor((x: Frame) => x.t === "providers.detach");
  assert.ok(parseProvidersServerMsg(JSON.stringify(det)));
  c.send({ t: "providers.summary" });
  const sum = await c.waitFor((x: Frame) => x.t === "providers.summary");
  assert.ok(parseProvidersServerMsg(JSON.stringify(sum)));
  assert.deepEqual(seen.slice(n).map((x) => x.m.t), ["providers.refs", "providers.detach", "providers.summary"]);
  assert.equal(seen.slice(n).every((x) => x.fp === seen[0]!.fp), true);
  const m = seen.length;
  c.send({ t: "providers.refs", id: "bad id" });
  const bad3 = await c.waitFor((x: Frame) => x.t === "providers.error" && x.ref === "providers.refs");
  assert.equal(bad3.code, "bad_request");
  c.send({ t: "providers.detach", id: "relay-lab-0123abcd", hash: "cd".repeat(32), confirm: false });
  const bad4 = await c.waitFor((x: Frame) => x.t === "providers.error" && x.ref === "providers.detach");
  assert.equal(bad4.code, "bad_request");
  c.send({ t: "providers.summary", extra: 1 });
  const bad5 = await c.waitFor((x: Frame) => x.t === "providers.error" && x.ref === "providers.summary");
  assert.equal(bad5.code, "bad_request");
  assert.equal(seen.length, m, "malformed p2b messages never reach the service");
});

test("[lc130-p2a] ws: without a providers service a valid providers.* message answers failed in its own shape", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "providers.discover", url: "http://127.0.0.1:1234" });
  const fr = await c.waitFor((x: Frame) => x.t === "providers.error");
  assert.deepEqual(fr, { t: "providers.error", code: "failed", ref: "providers.discover" });
});

test("[lc130-p2a] ws: real service preview then connect writes the temp home's models.json and providers.json only", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "providers-ws-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "home");
  const configDir = join(base, "config");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".pi", "settings.json"), `{"defaultProvider":"openai"}`);
  writeFileSync(join(home, ".pi", "settings.json"), `{"defaultProvider":"openai"}`, { mode: 0o600 });
  chmodSync(join(home, ".pi", "settings.json"), 0o600);
  const beforeSettings = readFileSync(join(home, ".pi", "settings.json"));
  const svc = createProvidersService({
    home, configDir, ownPort: 8787, systemdRunBin: "/nonexistent", sessionPath: "/usr/bin", audit: { log: () => {} },
    now: () => 1_700_000_000_000, randomHex: () => "aaaa0001",
    probeProviders: async (h) => {
      try {
        const j = JSON.parse(readFileSync(modelsPath(h), "utf8")) as { providers?: Record<string, unknown> };
        return { state: "ok", providers: Object.keys(j.providers ?? {}) };
      } catch { return { state: "ok", providers: [] }; }
    },
  });
  const f = await start({ providers: svc } as never);
  const c = await wsOpen(f);
  c.send({ t: "providers.preview", form: FORM });
  const pvFrame = await c.waitFor((x: Frame) => x.t === "providers.preview");
  const pv = parseProvidersServerMsg(JSON.stringify(pvFrame));
  assert.equal(pv?.t, "providers.preview");
  if (pv?.t !== "providers.preview") return;
  c.send({ t: "providers.connect", hash: pv.preview.hash, confirm: true });
  const cnFrame = await c.waitFor((x: Frame) => x.t === "providers.connect");
  const cn = parseProvidersServerMsg(JSON.stringify(cnFrame));
  assert.deepEqual(cn, { t: "providers.connect", id: pv.preview.id, address: "this_computer", savedUrl: "http://127.0.0.1:1234/v1" });
  assert.equal(statSync(modelsPath(home)).mode & 0o777, 0o600);
  assert.equal(statSync(join(configDir, "providers.json")).mode & 0o777, 0o600);
  assert.equal((JSON.parse(readFileSync(modelsPath(home), "utf8")) as { providers: Record<string, unknown> }).providers[pv.preview.id] !== undefined, true);
  assert.deepEqual(readFileSync(join(home, ".pi", "settings.json")), beforeSettings, "pi settings.json is never touched");

  // blocked address refused in the providers.error shape, no HTTP attempted
  c.send({ t: "providers.discover", url: "http://169.254.169.254/latest" });
  const blocked = await c.waitFor((x: Frame) => x.t === "providers.error" && x.ref === "providers.discover");
  assert.equal(blocked.code, "address");
});
