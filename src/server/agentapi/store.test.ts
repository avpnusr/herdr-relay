// w114e39fb-b2: private store of the agent API (design 2, 8.1; R61-R63, A2, A15).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { writePrivateFile } from "../privatefile.ts";
import {
  AGENT_API_SUBDIR, AGENT_PORT_MAX, AGENT_PORT_MIN, AUDIT_FILE, AUDIT_MAX_BYTES, AUDIT_PREV_FILE,
  AUDIT_RETENTION_MS, CLOSED_REQUEST_RETENTION_MS, GRANTS_MAX_PER_INTEGRATION, INTEGRATIONS_FILE,
  INTEGRATIONS_MAX, INTEGRATIONS_MAX_BYTES, LAST_USE_FILE, LAST_USE_MAX_BYTES, LAST_USE_WRITE_INTERVAL_MS,
  PROXIES_MAX, REQUEST_MAX_BYTES, REQUESTS_MAX, REQUESTS_SUBDIR, TOMBS_SUBDIR, TOMBSTONE_RETENTION_MS,
  TOMB_MAX_BYTES, createAgentStore, parseIntegrations, parseRequestRecord, type AgentAuditEntry,
  type IntegrationsFile, type LastUsePeer, type RequestRecord, type StoreWriteResult, type Tombstone,
} from "./store.ts";
import { issueToken, parseToken, verifyToken } from "./tokens.ts";

const UID = process.getuid?.() ?? 0;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const SID = "ses_A2345678901234567890_-";
const SID2 = "ses_B2345678901234567890_-";
const RID = "req_A2345678901234567890_-";
const RID2 = "req_B2345678901234567890_-";
const RID3 = "req_C2345678901234567890_-";
const IID = "int_A2345678901234567890_-";
const SHA = "c".repeat(64);

const fresh = () => {
  const configDir = tmpDir("hw-agent-cfg-");
  const dataDir = tmpDir("hw-agent-data-");
  chmodSync(configDir, 0o700);
  chmodSync(dataDir, 0o700);
  return { configDir, dataDir };
};
const putFile = (dir: string, base: string, content: string, mode = 0o600): void => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const p = join(dir, base);
  writeFileSync(p, content);
  chmodSync(p, mode);
};

const integs = (): IntegrationsFile => ({
  v: 1, on: true, remote: false, loginFp: "a".repeat(64),
  listen: { port: 8788, publicName: "relay.example.test", proxies: ["10.0.0.2"] },
  sessions: [{ sid: SID, name: "shop", dir: "/home/shop", ino: "123", birthNs: "1700000000000000000", endedAt: null }],
  integrations: [{
    id: IID, label: "My assistant", createdAt: NOW, expiresAt: NOW + 90 * DAY, revokedAt: null, rev: 1,
    credentials: [issueToken({ now: NOW }).credential],
    grants: [{ sid: SID, scopes: ["sessions:read", "requests:create"], at: NOW }],
    limits: { open: 3, perDay: 20 },
  }],
});
const req = (o: Partial<RequestRecord> = {}): RequestRecord => ({
  v: 1, id: RID, rev: 1, integration: IID, sid: SID, createdAt: NOW, expiresAt: NOW + 72 * 3_600_000, closedAt: null,
  key: "b".repeat(64), payload: SHA,
  content: { title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", priority: "normal", review: true },
  phase: "pending", outcome: null, approval: null, dispatchAt: null, delivery: null, cancel: null, releases: [],
  ...o,
});
const storedReq = (r: RequestRecord) => {
  const { content: _content, ...head } = r;
  return head;
};
const intCounter = (s: { integrations(): unknown }): number => {
  const v = s.integrations() as { counter?: number } | undefined;
  return v?.counter ?? 0;
};
const putView = (s: { putIntegrations(v: IntegrationsFile, counter: number): StoreWriteResult; integrations(): unknown }, v: IntegrationsFile): StoreWriteResult =>
  s.putIntegrations(v, intCounter(s));
const requestPath = (config: { dataDir: string }, id: string): string => join(config.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR, `${id}.json`);
const tombPath = (config: { dataDir: string }, id: string): string => join(config.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR, `${id}.jsonl`);
const auditPath = (config: { dataDir: string }, prev = false): string => join(config.dataDir, AGENT_API_SUBDIR, prev ? AUDIT_PREV_FILE : AUDIT_FILE);
const lastUsePath = (config: { dataDir: string }): string => join(config.dataDir, AGENT_API_SUBDIR, LAST_USE_FILE);
const storeWith = (fixture: IntegrationsFile, extra: Parameters<typeof createAgentStore>[0] extends infer O ? Partial<O> : never = {}) => {
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  return { ...c, store: createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, ...extra }) };
};
const walkFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
};

test("[w114e39fb-b2] store bounds are the design values", () => {
  assert.equal(INTEGRATIONS_MAX_BYTES, 256 * 1024);
  assert.equal(REQUEST_MAX_BYTES, 512 * 1024);
  assert.equal(REQUESTS_MAX, 1_000);
  assert.equal(TOMB_MAX_BYTES, 2 * 1024 * 1024);
  assert.equal(AUDIT_MAX_BYTES, 1024 * 1024);
  assert.equal(LAST_USE_MAX_BYTES, 16 * 1024);
  assert.equal(INTEGRATIONS_MAX, 10);
  assert.equal(GRANTS_MAX_PER_INTEGRATION, 5);
  assert.equal(PROXIES_MAX, 4);
  assert.equal(AGENT_PORT_MIN, 1024);
  assert.equal(AGENT_PORT_MAX, 32767);
  assert.equal(CLOSED_REQUEST_RETENTION_MS, 30 * DAY);
  assert.equal(TOMBSTONE_RETENTION_MS, 90 * DAY);
  assert.equal(AUDIT_RETENTION_MS, 90 * DAY);
  assert.equal(LAST_USE_WRITE_INTERVAL_MS, 10 * 60_000);
  assert.equal(AGENT_API_SUBDIR, "agent-api");
  assert.equal(REQUESTS_SUBDIR, "requests");
  assert.equal(TOMBS_SUBDIR, "tombs");
  assert.equal(INTEGRATIONS_FILE, "integrations.json");
  assert.equal(AUDIT_FILE, "audit.jsonl");
  assert.equal(AUDIT_PREV_FILE, "audit.jsonl.1");
  assert.equal(LAST_USE_FILE, "last-use.json");
});

test("[w114e39fb-b2] integrations: valid load, memory decides, foreign change is reported then overwritten", () => {
  const fixture = integs();
  const { configDir, dataDir, store } = storeWith(fixture);
  assert.equal(store.offReason(), undefined);
  assert.deepEqual(store.integrations(), fixture);
  // reads return copies
  const got = store.integrations()!;
  (got as { on: boolean }).on = false;
  assert.equal(store.integrations()!.on, true);
  // an external edit is never loaded live
  const changed = { ...fixture, on: false };
  putFile(configDir, INTEGRATIONS_FILE, JSON.stringify(changed) + "\n");
  assert.equal(store.integrations()!.on, true, "memory stays authoritative");
  const res = putView(store, { ...fixture, remote: true });
  assert.deepEqual(res, { ok: true, foreignChanged: true });
  assert.equal(store.integrations()!.remote, true);
  assert.equal(JSON.parse(readFileSync(join(configDir, INTEGRATIONS_FILE), "utf8")).remote, true);
  assert.equal(statSync(join(configDir, INTEGRATIONS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(putView(store, { ...fixture, remote: false }), { ok: true, foreignChanged: false });
  // a fresh store reads the new bytes
  const again = createAgentStore({ configDir, dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.equal(again.integrations()!.remote, false);
});

test("[w114e39fb-b2] integrations: missing is off and writable once; corrupt, oversized, loose, linked, foreign and unknown keys are off", () => {
  const fixture = integs();
  const c = fresh();
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.offReason(), "missing");
  assert.equal(store.integrations(), undefined);
  assert.deepEqual(putView(store, fixture), { ok: false, reason: "missing" });
  assert.deepEqual(store.initializeIntegrations(fixture), { ok: true, foreignChanged: false });
  assert.equal(store.offReason(), undefined);
  assert.deepEqual(store.integrations(), fixture);
  assert.equal(statSync(c.configDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(c.configDir, INTEGRATIONS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(store.initializeIntegrations(fixture), { ok: false, reason: "exists" });

  const cases: Array<[string, (c: { configDir: string; dataDir: string }) => void, string]> = [
    ["corrupt JSON", (x) => putFile(x.configDir, INTEGRATIONS_FILE, "{"), "corrupt"],
    ["unknown top key", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify({ ...integs(), extra: 1 })), "unknown_key"],
    ["unknown nested key", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify({ ...integs(), listen: { ...integs().listen, extra: 1 } })), "unknown_key"],
    ["wrong shape", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify({ ...integs(), on: "yes" })), "corrupt"],
    ["oversized", (x) => putFile(x.configDir, INTEGRATIONS_FILE, "x".repeat(INTEGRATIONS_MAX_BYTES + 1)), "too_large"],
    ["loose mode", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify(integs()) + "\n", 0o644), "wrong_mode"],
    ["symlink", (x) => {
      const target = join(tmpDir("hw-agent-target-"), "integrations.json");
      writeFileSync(target, JSON.stringify(integs()) + "\n");
      chmodSync(target, 0o600);
      symlinkSync(target, join(x.configDir, INTEGRATIONS_FILE));
    }, "not_a_file"],
    ["loose dir", (x) => { x.configDir = tmpDir("hw-agent-loose-"); putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify(integs()) + "\n"); chmodSync(x.configDir, 0o755); }, "wrong_mode"],
  ];
  for (const [name, make, want] of cases) {
    const x = fresh();
    make(x);
    const s = createAgentStore({ configDir: x.configDir, dataDir: x.dataDir, now: () => NOW });
    assert.equal(s.offReason(), want, name);
    assert.equal(s.integrations(), undefined, name);
    assert.equal(putView(s, integs()).ok, false, name);
    assert.equal(s.initializeIntegrations(integs()).ok, false, name);
  }
  const foreign = storeWith(integs(), { uid: UID + 1 });
  assert.equal(foreign.store.offReason(), "foreign_owner");
  assert.equal(foreign.store.integrations(), undefined);
});

test("[w114e39fb-b2] integrations parser: listen (A2), bounds, grants, credentials and unknown keys", () => {
  const ok = integs();
  assert.deepEqual(parseIntegrations(ok), { ok: true, value: ok });
  const withProxy = (proxies: string[]) => ({ ...ok, listen: { ...ok.listen, proxies } });
  assert.equal(parseIntegrations(withProxy(["10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"])).ok, true);
  for (const [name, v, reason] of [
    ["five proxies", withProxy(["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"]), "corrupt"],
    ["cidr proxy", withProxy(["10.0.0.2/24"]), "corrupt"],
    ["hostname proxy", withProxy(["proxy.example.test"]), "corrupt"],
    ["duplicate proxy", withProxy(["10.0.0.2", "10.0.0.2"]), "corrupt"],
    ["port low", { ...ok, listen: { ...ok.listen, port: AGENT_PORT_MIN - 1 } }, "corrupt"],
    ["port high", { ...ok, listen: { ...ok.listen, port: AGENT_PORT_MAX + 1 } }, "corrupt"],
    ["port float", { ...ok, listen: { ...ok.listen, port: 8788.5 } }, "corrupt"],
    ["bad public name", { ...ok, listen: { ...ok.listen, publicName: "bad name/" } }, "corrupt"],
    ["unknown listen key", { ...ok, listen: { ...ok.listen, extra: 1 } }, "unknown_key"],
    ["unknown top key", { ...ok, extra: 1 }, "unknown_key"],
    ["unknown session key", { ...ok, sessions: [{ ...ok.sessions[0], extra: 1 }] }, "unknown_key"],
    ["unknown integration key", { ...ok, integrations: [{ ...ok.integrations[0], extra: 1 }] }, "unknown_key"],
    ["unknown grant key", { ...ok, integrations: [{ ...ok.integrations[0], grants: [{ ...ok.integrations[0]!.grants[0], extra: 1 }] }] }, "unknown_key"],
    ["unknown credential key", { ...ok, integrations: [{ ...ok.integrations[0], credentials: [{ ...ok.integrations[0]!.credentials[0], extra: 1 }] }] }, "unknown_key"],
    ["too many integrations", { ...ok, integrations: Array.from({ length: INTEGRATIONS_MAX + 1 }, (_, i) => ({ ...ok.integrations[0], id: `int_${String(i).padStart(22, "A")}` })) }, "corrupt"],
    ["too many grants", { ...ok, integrations: [{ ...ok.integrations[0], grants: Array.from({ length: GRANTS_MAX_PER_INTEGRATION + 1 }, () => ({ ...ok.integrations[0]!.grants[0] })) }] }, "corrupt"],
    ["duplicate integration", { ...ok, integrations: [ok.integrations[0], ok.integrations[0]] }, "corrupt"],
    ["grant unknown session", { ...ok, integrations: [{ ...ok.integrations[0], grants: [{ ...ok.integrations[0]!.grants[0], sid: RID }] }] }, "corrupt"],
    ["grant bad scope", { ...ok, integrations: [{ ...ok.integrations[0], grants: [{ ...ok.integrations[0]!.grants[0], scopes: ["admin"] }] }] }, "corrupt"],
    ["grant duplicate scope", { ...ok, integrations: [{ ...ok.integrations[0], grants: [{ ...ok.integrations[0]!.grants[0], scopes: ["sessions:read", "sessions:read"] }] }] }, "corrupt"],
    ["limits open 0", { ...ok, integrations: [{ ...ok.integrations[0], limits: { open: 0, perDay: 20 } }] }, "corrupt"],
    ["limits perDay 51", { ...ok, integrations: [{ ...ok.integrations[0], limits: { open: 3, perDay: 51 } }] }, "corrupt"],
    ["credential bad lookup", { ...ok, integrations: [{ ...ok.integrations[0], credentials: [{ ...ok.integrations[0]!.credentials[0], lookup: "xyz" }] }] }, "corrupt"],
    ["credential bad hash", { ...ok, integrations: [{ ...ok.integrations[0], credentials: [{ ...ok.integrations[0]!.credentials[0], sha256: "xyz" }] }] }, "corrupt"],
    ["credential duplicate lookup", { ...ok, integrations: [{ ...ok.integrations[0], credentials: [ok.integrations[0]!.credentials[0], ok.integrations[0]!.credentials[0]] }] }, "corrupt"],
    ["credential bad expiry", { ...ok, integrations: [{ ...ok.integrations[0], credentials: [{ ...ok.integrations[0]!.credentials[0], expiresAt: NOW }] }] }, "corrupt"],
  ] as Array<[string, unknown, string]>) {
    assert.deepEqual(parseIntegrations(v), { ok: false, reason }, name);
  }
});

test("[w114e39fb-b2] requests: strict parser and storage (0600/0700, memory decides, foreign overwrite, create/write/load)", () => {
  const r = req();
  assert.deepEqual(parseRequestRecord(r), { ok: true, value: r });
  for (const [name, v, reason] of [
    ["unknown top key", { ...r, extra: 1 }, "unknown_key"],
    ["unknown content key", { ...r, content: { ...r.content, extra: 1 } }, "unknown_key"],
    ["unknown approval key", { ...r, approval: { digest: SHA, at: NOW, login: "a".repeat(64), assignment: "0123abcd", closeApproval: true, reviewer: null, extra: 1 } }, "unknown_key"],
    ["unknown cancel key", { ...r, cancel: { at: NOW, by: "owner", extra: 1 } }, "unknown_key"],
    ["unknown release key", { ...r, releases: [{ artifactId: "art_A2345678901234567890_-", assignment: "0123abcd", version: 1, index: 0, sha256: SHA, name: "report.md", size: 1, mediaType: "text/plain; charset=utf-8", releasedAt: NOW, extra: 1 }] }, "unknown_key"],
    ["bad phase", { ...r, phase: "done" }, "corrupt"],
    ["bad outcome", { ...r, phase: "closed", outcome: "running" }, "corrupt"],
    ["bad delivery", { ...r, delivery: "lost" }, "corrupt"],
    ["bad key", { ...r, key: "xyz" }, "corrupt"],
    ["bad content title", { ...r, content: { ...r.content, title: "a<b" } }, "corrupt"],
    ["hidden brief", { ...r, content: { ...r.content, brief: "x\u200By" } }, "corrupt"],
    ["bad priority", { ...r, content: { ...r.content, priority: "high" } }, "corrupt"],
    ["bad release", { ...r, releases: [{ artifactId: "bad" }] }, "corrupt"],
  ] as Array<[string, unknown, string]>) {
    assert.deepEqual(parseRequestRecord(v), { ok: false, reason }, name);
  }

  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.deepEqual(store.createRequest(r), { ok: true, foreignChanged: false });
  assert.deepEqual(store.request(RID), storedReq(r));
  assert.deepEqual(store.requestContent(RID), r.content);
  assert.equal("content" in store.request(RID)!, false);
  assert.equal(JSON.stringify(store.requests()).includes("Check the guest checkout"), false);
  assert.equal(statSync(join(c.dataDir, AGENT_API_SUBDIR)).mode & 0o777, 0o700);
  assert.equal(statSync(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR)).mode & 0o777, 0o700);
  assert.equal(statSync(requestPath(c, RID)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(requestPath(c, RID), "utf8")).id, RID);
  assert.deepEqual(store.createRequest(r), { ok: false, reason: "exists" });
  const r2 = req({ id: RID2, key: "d".repeat(64) });
  assert.deepEqual(store.createRequest(r2), { ok: true, foreignChanged: false });
  assert.equal(store.requests().length, 2);
  // reads are copies
  const got = store.request(RID)!;
  (got as { rev: number }).rev = 99;
  assert.equal(store.request(RID)!.rev, 1);
  // normal update keeps the verified text; a changed file fails the digest check and only held can be written
  assert.deepEqual(store.updateRequest({ ...storedReq(r), rev: 2 }), { ok: true, foreignChanged: false });
  assert.equal(store.request(RID)!.rev, 2);
  assert.deepEqual(store.requestContent(RID), r.content);
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(req({ rev: 7 })) + "\n");
  assert.equal(store.request(RID)!.rev, 2, "memory decides");
  assert.equal(store.requestContent(RID), undefined, "changed file fails the digest check");
  const res = store.updateRequest({ ...store.request(RID)!, rev: 3, phase: "held" });
  assert.deepEqual(res, { ok: true, foreignChanged: true });
  assert.equal(store.request(RID)!.rev, 3);
  assert.equal(store.requestContent(RID), undefined);
  assert.equal(JSON.parse(readFileSync(requestPath(c, RID), "utf8")).content, null);
  assert.deepEqual(store.updateRequest({ ...store.request(RID)!, id: RID3, rev: 1 }), { ok: false, reason: "not_found" });
  // reload from disk: held with content null is valid
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.equal(again.request(RID)!.rev, 3);
  assert.equal(again.request(RID)!.phase, "held");
  assert.equal(again.requestContent(RID), undefined);
  assert.equal(again.requests().length, 2);
});

test("[w114e39fb-b2g] R10/P2-3: record text is not kept in memory; requestContent checks the digest; requestByKey and credential look up", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  const sentinel = "SENTINEL-BRIEF-b2g";
  const r = req({ content: { ...req().content, brief: `Keep this only on disk: ${sentinel}` } });
  assert.equal(store.createRequest(r).ok, true);
  const head = store.request(RID)!;
  assert.equal("content" in head, false);
  assert.equal(JSON.stringify(head).includes(sentinel), false);
  assert.equal(JSON.stringify(store.requests()).includes(sentinel), false);
  assert.deepEqual(store.requestContent(RID), r.content);
  assert.deepEqual(store.requestByKey(IID, SID, r.key), storedReq(r));
  assert.equal("content" in store.requestByKey(IID, SID, r.key)!, false);
  assert.equal(store.requestByKey(IID, SID2, r.key), undefined);
  assert.equal(store.requestByKey(IID, SID, "d".repeat(64)), undefined);
  assert.equal(store.requestByKey("bad", SID, r.key), undefined);
  const credential = fixture.integrations[0]!.credentials[0]!;
  assert.deepEqual(store.credential(credential.lookup)?.integration, fixture.integrations[0]);
  assert.deepEqual(store.credential(credential.lookup)?.credential, credential);
  assert.equal(store.credential("0".repeat(16)), undefined);
  assert.equal(store.credential("bad"), undefined);
  // A12: a changed text on disk no longer matches the digest held in memory
  const changed = JSON.parse(readFileSync(requestPath(c, RID), "utf8"));
  changed.content.brief = "tampered";
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(changed) + "\n");
  assert.equal(store.requestContent(RID), undefined);
  assert.deepEqual(store.request(RID), storedReq(r), "memory stays authoritative");
  assert.deepEqual(store.updateRequest({ ...storedReq(r), rev: 2, phase: "held" }), { ok: true, foreignChanged: true });
  assert.equal(store.requestContent(RID), undefined, "tampered text was not adopted");
  assert.equal(JSON.parse(readFileSync(requestPath(c, RID), "utf8")).content, null);
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.equal("content" in again.request(RID)!, false);
  assert.equal(again.requestContent(RID), undefined);
  assert.equal(again.request(RID)!.phase, "held");
  assert.equal(store.requestContent("bad"), undefined);
  assert.equal(store.requestContent(RID2), undefined);
  assert.deepEqual(store.requestByKey(IID, SID, r.key)?.rev, 2);
});

test("[w114e39fb-b2] requests: corrupt, oversized, loose, linked, foreign and unknown-key files or dirs are off", () => {
  const fixture = integs();
  const setup = (make: (c: { configDir: string; dataDir: string }) => void) => {
    const c = fresh();
    putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    make(c);
    return createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  };
  const reqDir = (c: { dataDir: string }) => join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR);
  const cases: Array<[string, (c: { configDir: string; dataDir: string }) => void, string]> = [
    ["corrupt JSON", (c) => putFile(reqDir(c), `${RID}.json`, "{"), "corrupt"],
    ["unknown key", (c) => putFile(reqDir(c), `${RID}.json`, JSON.stringify({ ...req(), extra: 1 })), "unknown_key"],
    ["nested unknown key", (c) => putFile(reqDir(c), `${RID}.json`, JSON.stringify({ ...req(), content: { ...req().content, extra: 1 } })), "unknown_key"],
    ["oversized", (c) => putFile(reqDir(c), `${RID}.json`, "x".repeat(REQUEST_MAX_BYTES + 1)), "too_large"],
    ["loose mode", (c) => putFile(reqDir(c), `${RID}.json`, JSON.stringify(req()) + "\n", 0o644), "wrong_mode"],
    ["symlink file", (c) => {
      const target = join(tmpDir("hw-agent-target-"), "r.json");
      writeFileSync(target, JSON.stringify(req()) + "\n");
      chmodSync(target, 0o600);
      mkdirSync(reqDir(c), { recursive: true, mode: 0o700 });
      chmodSync(join(c.dataDir, AGENT_API_SUBDIR), 0o700);
      chmodSync(reqDir(c), 0o700);
      symlinkSync(target, join(reqDir(c), `${RID}.json`));
    }, "not_a_file"],
    ["unknown filename", (c) => putFile(reqDir(c), "notes.json", JSON.stringify(req()) + "\n"), "corrupt"],
    ["loose dir", (c) => { putFile(reqDir(c), `${RID}.json`, JSON.stringify(req()) + "\n"); chmodSync(reqDir(c), 0o755); }, "wrong_mode"],
    ["symlink dir", (c) => {
      mkdirSync(join(c.dataDir, AGENT_API_SUBDIR), { recursive: true, mode: 0o700 });
      chmodSync(join(c.dataDir, AGENT_API_SUBDIR), 0o700);
      symlinkSync(join(tmpDir("hw-agent-target-"), "missing"), reqDir(c));
    }, "not_a_file"],
  ];
  for (const [name, make, want] of cases) {
    const s = setup(make);
    assert.equal(s.offReason(), want, name);
    assert.deepEqual(s.requests(), [], name);
    assert.deepEqual(s.createRequest(req()), { ok: false, reason: want }, name);
  }
  const foreignCase = fresh();
  putFile(foreignCase.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(foreignCase.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(req()) + "\n");
  const foreign = createAgentStore({ configDir: foreignCase.configDir, dataDir: foreignCase.dataDir, uid: UID + 1, now: () => NOW });
  assert.equal(foreign.offReason(), "foreign_owner");
});

test("[w114e39fb-b2] A15: full request store tombstones the oldest closed record early or answers backlog-full; tombstones are never evicted for room", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxRequests: 2, maxTombBytes: 300 });
  assert.equal(store.createRequest(req()).ok, true);
  assert.equal(store.createRequest(req({ id: RID2, key: "d".repeat(64) })).ok, true);
  assert.deepEqual(store.createRequest(req({ id: RID3, key: "e".repeat(64) })), { ok: false, reason: "backlog-full" }, "both open: no closed record to tombstone");
  assert.equal(existsSync(requestPath(c, RID3)), false);
  assert.equal(store.requests().length, 2);
  // closing RID makes it the oldest closed record
  assert.equal(store.updateRequest({ ...store.request(RID)!, rev: 2, phase: "closed", outcome: "completed", closedAt: NOW }).ok, true);
  assert.deepEqual(store.createRequest(req({ id: RID3, key: "e".repeat(64) })), { ok: true, foreignChanged: false });
  assert.equal(existsSync(requestPath(c, RID)), false, "closed record turned into a tombstone");
  assert.equal(store.request(RID), undefined);
  assert.equal(store.requests().length, 2);
  const t = store.tombstone(IID, SID, req().key, NOW);
  assert.deepEqual(t, { sid: SID, key: req().key, payload: req().payload, request: RID, state: "completed", at: NOW });
  const lines = readFileSync(tombPath(c, IID), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]!), t);
  assert.equal(statSync(join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR)).mode & 0o777, 0o700);
  assert.equal(statSync(tombPath(c, IID)).mode & 0o777, 0o600);
  // the tombstone file is full: a second tombstone is refused and the old one is not dropped for room
  assert.equal(store.updateRequest({ ...store.request(RID2)!, rev: 2, phase: "closed", outcome: "cancelled", closedAt: NOW }).ok, true);
  assert.deepEqual(store.tombstoneRequest(RID2, NOW), { ok: false, reason: "backlog-full" });
  const after = readFileSync(tombPath(c, IID), "utf8");
  assert.equal(after.includes(req().key), true, "the first tombstone is still there");
  assert.equal(after.split("\n").filter(Boolean).length, 1);
  assert.equal(store.request(RID2) !== undefined, true, "record stays when the tombstone cannot be written");
  assert.deepEqual(store.tombstone(IID, SID, req().key, NOW)?.request, RID);
  const later = NOW + TOMBSTONE_RETENTION_MS + 1;
  assert.equal(store.tombstone(IID, SID, req().key, later), undefined, "older than 90 days: unknown key");
});

test("[w114e39fb-b2] store maintenance: closed records tombstone after 30 days, tombstones expire after 90 days, pending stays", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let now = NOW;
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => now });
  assert.equal(store.createRequest(req({ id: RID, phase: "closed", outcome: "completed", closedAt: NOW, approval: null })).ok, true);
  assert.equal(store.createRequest(req({ id: RID2, key: "d".repeat(64) })).ok, true);
  const closedAt = now;
  now += CLOSED_REQUEST_RETENTION_MS + 1;
  const m = store.maintain(now);
  assert.deepEqual(m, { ok: true, tombstoned: 1, tombstonesPruned: 0, auditDropped: 0 });
  assert.equal(store.request(RID), undefined);
  assert.equal(existsSync(requestPath(c, RID)), false);
  assert.equal(store.request(RID2) !== undefined, true, "pending record is kept");
  const tombAt = store.tombstone(IID, SID, req().key, now)?.at;
  assert.equal(tombAt, now);
  // more than 90 days after the tombstone: key is unknown and maintenance removes the line
  now = (tombAt ?? 0) + TOMBSTONE_RETENTION_MS + 1;
  assert.equal(store.tombstone(IID, SID, req().key, now), undefined);
  const m2 = store.maintain(now);
  assert.deepEqual(m2, { ok: true, tombstoned: 0, tombstonesPruned: 1, auditDropped: 0 });
  assert.equal(readFileSync(tombPath(c, IID), "utf8"), "");
  // deleting an integration drops its tombstones
  assert.deepEqual(store.deleteTombstones(IID), { ok: true, foreignChanged: false });
  assert.deepEqual(store.tombstones(IID), []);
  assert.equal(existsSync(tombPath(c, IID)), false);
  // a crash with both record and tombstone: the record wins, and a later tombstone does not duplicate
  const cx = fresh();
  putFile(cx.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(cx.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(req({ phase: "closed", outcome: "completed", closedAt: NOW })) + "\n");
  const tombLine = JSON.stringify({ sid: SID, key: req().key, payload: req().payload, request: RID, state: "completed", at: NOW - 1000 }) + "\n";
  putFile(join(cx.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, tombLine + tombLine);
  const both = createAgentStore({ configDir: cx.configDir, dataDir: cx.dataDir, now: () => NOW });
  assert.equal(both.offReason(), undefined, "a duplicate tombstone line is accepted");
  assert.equal(both.request(RID) !== undefined, true);
  assert.equal(both.tombstone(IID, SID, req().key, NOW), undefined, "the record wins over the tombstone");
  assert.equal(both.tombstoneRequest(RID, NOW).ok, true);
  assert.equal(both.request(RID), undefined);
  assert.equal(both.tombstone(IID, SID, req().key, NOW)?.at, NOW);
  assert.equal(readFileSync(tombPath(cx, IID), "utf8").trim().split("\n").length, 1);
  const reload = createAgentStore({ configDir: cx.configDir, dataDir: cx.dataDir, now: () => NOW });
  assert.equal(reload.offReason(), undefined);
  assert.equal(reload.tombstone(IID, SID, req().key, NOW)?.at, NOW);
});

test("[w114e39fb-b2] tombstone files: strict parser, write before unlink and bad files are off", () => {
  const fixture = integs();
  const bad = [
    ["corrupt line", "{"],
    ["unknown key", JSON.stringify({ sid: SID, key: req().key, payload: req().payload, request: RID, state: "completed", at: NOW, extra: 1 })],
    ["bad state", JSON.stringify({ sid: SID, key: req().key, payload: req().payload, request: RID, state: "running", at: NOW })],
    ["bad key", JSON.stringify({ sid: SID, key: "x", payload: req().payload, request: RID, state: "completed", at: NOW })],
    ["bad sid", JSON.stringify({ sid: "ses_short", key: req().key, payload: req().payload, request: RID, state: "completed", at: NOW })],
  ] as const;
  for (const [name, text] of bad) {
    const c = fresh();
    putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    putFile(join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, text + (text.endsWith("\n") ? "" : "\n"));
    putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(req()) + "\n");
    const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
    assert.equal(s.offReason(), name === "unknown key" ? "unknown_key" : "corrupt", name);
    assert.deepEqual(s.requests(), [], name);
  }
  // loose, linked, foreign, oversized tomb file
  {
    const c = fresh();
    putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    const dir = join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR);
    putFile(dir, `${IID}.jsonl`, JSON.stringify({ sid: SID, key: req().key, payload: req().payload, request: RID, state: "completed", at: NOW }) + "\n", 0o644);
    assert.equal(createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW }).offReason(), "wrong_mode");
    unlinkSync(join(dir, `${IID}.jsonl`));
    const target = join(tmpDir("hw-agent-target-"), "t.jsonl");
    writeFileSync(target, "\n");
    chmodSync(target, 0o600);
    symlinkSync(target, join(dir, `${IID}.jsonl`));
    assert.equal(createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW }).offReason(), "not_a_file");
    unlinkSync(join(dir, `${IID}.jsonl`));
    putFile(dir, `${IID}.jsonl`, " ".repeat(TOMB_MAX_BYTES + 1));
    assert.equal(createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW }).offReason(), "too_large");
    assert.equal(createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, uid: UID + 1, now: () => NOW }).offReason(), "foreign_owner");
  }
  // write failure: record stays because the tombstone is written (fsync) before the unlink
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
  });
  assert.equal(store.createRequest(req({ phase: "closed", outcome: "completed", closedAt: NOW })).ok, true);
  assert.equal(store.tombstoneRequest(RID, NOW).ok, true);
  assert.equal(existsSync(requestPath(c, RID)), false);
  // a controlled failure on a second record keeps the record
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const failing = createAgentStore({
    configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === `${IID}.jsonl`) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(failing.createRequest(req({ phase: "closed", outcome: "completed", closedAt: NOW })).ok, true);
  assert.deepEqual(failing.tombstoneRequest(RID, NOW), { ok: false, reason: "write_failed" });
  assert.equal(failing.request(RID) !== undefined, true);
  assert.equal(existsSync(requestPath(c2, RID)), true);
});

test("[w114e39fb-b2] revoke: disk first then memory; a failed write stays revoked in memory and verification fails", () => {
  const fixture = integs();
  const { configDir, store } = storeWith(fixture);
  const integration = fixture.integrations[0]!;
  const issued = issueToken({ now: NOW });
  const fixture2 = { ...fixture, integrations: [{ ...integration, credentials: [issued.credential] }] };
  const r = storeWith(fixture2);
  assert.equal(verifyToken(issued.token, r.store.integrations()!.integrations[0]!.credentials[0], NOW), true);
  assert.deepEqual(r.store.revokeIntegration(IID, NOW + 1000), { ok: true, foreignChanged: false });
  assert.equal(r.store.integrations()!.integrations[0]!.revokedAt, NOW + 1000);
  assert.equal(r.store.integrations()!.integrations[0]!.credentials[0]!.revokedAt, NOW + 1000);
  assert.equal(verifyToken(issued.token, r.store.integrations()!.integrations[0]!.credentials[0], NOW), false);
  const disk = JSON.parse(readFileSync(join(r.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.integrations[0]!.revokedAt, NOW + 1000);
  assert.equal(disk.integrations[0]!.credentials[0]!.revokedAt, NOW + 1000);
  assert.equal(statSync(join(r.configDir, INTEGRATIONS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(r.store.revokeIntegration("int_missing", NOW), { ok: false, reason: "not_found" });
  assert.equal(store.revokeIntegration(IID, NOW).ok, true);

  // failed revoke write: memory and verification still revoked, disk unchanged
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture2) + "\n");
  const failing = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
    writePrivate: () => { throw new Error("disk full"); },
  });
  assert.equal(verifyToken(issued.token, failing.integrations()!.integrations[0]!.credentials[0], NOW), true);
  assert.deepEqual(failing.revokeIntegration(IID, NOW + 5000), { ok: false, reason: "write_failed" });
  assert.equal(failing.integrations()!.integrations[0]!.revokedAt, NOW + 5000);
  assert.equal(failing.integrations()!.integrations[0]!.credentials[0]!.revokedAt, NOW + 5000);
  assert.equal(verifyToken(issued.token, failing.integrations()!.integrations[0]!.credentials[0], NOW), false, "memory stays revoked after failed write");
  const oldDisk = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(oldDisk.integrations[0]!.revokedAt, null);
  // revokeCredential revokes only that credential, disk first, same failed-write rule
  const second = issueToken({ now: NOW });
  const twoCreds = { ...fixture, integrations: [{ ...fixture.integrations[0], credentials: [issued.credential, second.credential] }] };
  const r2 = storeWith(twoCreds);
  assert.deepEqual(r2.store.revokeCredential(IID, second.credential.lookup, NOW + 2000), { ok: true, foreignChanged: false });
  assert.equal(r2.store.integrations()!.integrations[0]!.credentials[0]!.revokedAt, null);
  assert.equal(r2.store.integrations()!.integrations[0]!.credentials[1]!.revokedAt, NOW + 2000);
  assert.equal(r2.store.integrations()!.integrations[0]!.revokedAt, null);
  assert.equal(r2.store.integrations()!.integrations[0]!.rev, twoCreds.integrations[0]!.rev, "revokeCredential leaves the integration rev alone (A34)");
  assert.equal(verifyToken(second.token, r2.store.integrations()!.integrations[0]!.credentials[1], NOW), false);
  assert.equal(verifyToken(issued.token, r2.store.integrations()!.integrations[0]!.credentials[0], NOW), true);
  assert.deepEqual(r2.store.revokeCredential(IID, "0".repeat(16), NOW), { ok: false, reason: "not_found" });
  const c3 = fresh();
  putFile(c3.configDir, INTEGRATIONS_FILE, JSON.stringify(twoCreds) + "\n");
  const failing2 = createAgentStore({
    configDir: c3.configDir, dataDir: c3.dataDir, now: () => NOW,
    writePrivate: () => { throw new Error("disk full"); },
  });
  assert.deepEqual(failing2.revokeCredential(IID, second.credential.lookup, NOW + 3000), { ok: false, reason: "write_failed" });
  assert.equal(failing2.integrations()!.integrations[0]!.credentials[1]!.revokedAt, NOW + 3000, "memory stays revoked after failed credential write");
});

test("[w114e39fb-b2f] P2-2: a write that fails after the rename sets unsaved; createRequest removes its new file", () => {
  // integrations.json: the write landed, then the directory fsync failed
  const narrow = integs();
  narrow.integrations[0]!.grants[0]!.scopes = ["sessions:read"];
  const wide = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(narrow) + "\n");
  let failOnce = true;
  const s = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && failOnce) {
        writePrivateFile(dir, base, text, o);
        failOnce = false;
        throw new Error("directory fsync failed after rename");
      }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(putView(s, wide), { ok: false, reason: "write_failed" });
  assert.equal(s.unsaved(), true, "the file may hold the new value even though the write was reported failed");
  assert.equal(s.integrations()!.integrations[0]!.grants[0]!.scopes.length, 1, "memory stays the old value");
  const diskWide = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(diskWide.integrations[0]!.grants[0]!.scopes.length, 2, "the failed call had in fact replaced the file");
  // writing memory back restores the old value on disk
  assert.equal(s.restrictIntegrations(s.integrations()!, intCounter(s)).ok, true);
  assert.equal(s.unsaved(), false);
  const sAgain = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(sAgain.offReason(), undefined);
  assert.equal(sAgain.integrations()!.integrations[0]!.grants[0]!.scopes.length, 1);

  // createRequest: the file was written before the failure; it must be removed again
  const fixture = integs();
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let failReq = true;
  const s2 = createAgentStore({
    configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === `${RID}.json` && failReq) {
        writePrivateFile(dir, base, text, o);
        failReq = false;
        throw new Error("directory fsync failed after rename");
      }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(s2.createRequest(req()), { ok: false, reason: "write_failed" });
  assert.equal(existsSync(requestPath(c2, RID)), false, "the new request file is removed after the failed write");
  assert.equal(s2.request(RID), undefined);
  assert.deepEqual(s2.createRequest(req()), { ok: true, foreignChanged: false });
  assert.equal(s2.request(RID)!.id, RID);
  assert.equal(existsSync(requestPath(c2, RID)), true);
  const s2Again = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW });
  assert.equal(s2Again.requests().length, 1);
});

test("[w114e39fb-b2f] P2-1: putIntegrations refuses stale values that undo a revocation, undo endedAt or lower rev", () => {
  // integration and credential revocations cannot be undone
  const fixture = integs();
  const { configDir, store } = storeWith(fixture);
  assert.equal(putView(store, fixture).ok, true);
  assert.equal(store.revokeIntegration(IID, NOW + 1000).ok, true);
  assert.deepEqual(putView(store, fixture), { ok: false, reason: "stale" });
  assert.equal(store.integrations()!.integrations[0]!.revokedAt, NOW + 1000);
  const current = store.integrations()!;
  const unrevoked = { ...current, integrations: [{ ...current.integrations[0]!, revokedAt: null }] };
  assert.deepEqual(putView(store, unrevoked), { ok: false, reason: "stale" });
  const unrevokedCred = {
    ...current,
    integrations: [{ ...current.integrations[0]!, credentials: [{ ...current.integrations[0]!.credentials[0]!, revokedAt: null }] }],
  };
  assert.deepEqual(putView(store, unrevokedCred), { ok: false, reason: "stale" });
  const disk = JSON.parse(readFileSync(join(configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.integrations[0]!.revokedAt, NOW + 1000);
  assert.equal(disk.integrations[0]!.credentials[0]!.revokedAt, NOW + 1000);

  // an ended session stays ended
  const cEnd = fresh();
  putFile(cEnd.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const sEnd = createAgentStore({ configDir: cEnd.configDir, dataDir: cEnd.dataDir, now: () => NOW });
  const ended = { ...fixture, sessions: [{ ...fixture.sessions[0]!, endedAt: NOW + 50 }] };
  assert.equal(putView(sEnd, ended).ok, true);
  assert.deepEqual(putView(sEnd, fixture), { ok: false, reason: "stale" });
  assert.equal(sEnd.integrations()!.sessions[0]!.endedAt, NOW + 50);
  const changedEnd = { ...fixture, sessions: [{ ...fixture.sessions[0]!, endedAt: NOW + 99 }] };
  assert.deepEqual(putView(sEnd, changedEnd), { ok: false, reason: "stale" });

  // rev may only stay the same or grow
  const cRev = fresh();
  putFile(cRev.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const sRev = createAgentStore({ configDir: cRev.configDir, dataDir: cRev.dataDir, now: () => NOW });
  const rev2 = { ...fixture, integrations: [{ ...fixture.integrations[0]!, rev: 2 }] };
  assert.equal(putView(sRev, rev2).ok, true);
  assert.deepEqual(putView(sRev, fixture), { ok: false, reason: "stale" });
  assert.equal(sRev.integrations()!.integrations[0]!.rev, 2);
  const rev3 = { ...fixture, integrations: [{ ...fixture.integrations[0]!, rev: 3 }] };
  assert.equal(putView(sRev, rev3).ok, true);
});

test("[w114e39fb-b2f] P1-2: restrictIntegrations applies off, narrowing, deletion, proxy removal and endedAt in memory even when the write fails; putIntegrations stays disk-first", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
    writePrivate: () => { throw new Error("disk full"); },
  });
  const step = (next: IntegrationsFile) => {
    assert.deepEqual(store.restrictIntegrations(next, intCounter(store)), { ok: false, reason: "write_failed" });
    assert.equal(store.unsaved(), true);
  };
  // off works at once
  const off = store.integrations()!;
  off.on = false;
  step(off);
  assert.equal(store.integrations()!.on, false);
  // narrowing a grant
  const narrowed = store.integrations()!;
  narrowed.integrations[0]!.grants[0]!.scopes = ["sessions:read"];
  step(narrowed);
  assert.deepEqual(store.integrations()!.integrations[0]!.grants[0]!.scopes, ["sessions:read"]);
  // proxy removal
  const noProxy = store.integrations()!;
  noProxy.listen.proxies = [];
  step(noProxy);
  assert.deepEqual(store.integrations()!.listen.proxies, []);
  // session endedAt
  const ended = store.integrations()!;
  ended.sessions[0]!.endedAt = NOW + 5000;
  step(ended);
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 5000);
  // deleting an integration
  const deleted = store.integrations()!;
  deleted.integrations = [];
  step(deleted);
  assert.deepEqual(store.integrations()!.integrations, []);
  // disk still old because every write failed
  const disk = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.on, true);
  assert.equal(disk.integrations.length, 1);
  assert.equal(disk.sessions[0]!.endedAt, null);

  // putIntegrations is disk-first: a failed write leaves memory unchanged
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const s2 = createAgentStore({
    configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW,
    writePrivate: () => { throw new Error("disk full"); },
  });
  assert.deepEqual(putView(s2, { ...fixture, on: false }), { ok: false, reason: "write_failed" });
  assert.equal(s2.integrations()!.on, true, "putIntegrations keeps the old memory on a failed write");
  assert.equal(s2.unsaved(), true, "the failed file write may have landed, so a rewrite is owed");
});

test("[w114e39fb-b2f] notes: credential lifetime at most 365 days, lookup unique across integrations, revoke works when another file is broken, publicName lower-case and not loopback", () => {
  const fixture = integs();
  const cred = issueToken({ now: NOW }).credential;
  const withCred = (c: typeof cred) => ({ ...fixture, integrations: [{ ...fixture.integrations[0]!, credentials: [c] }] });
  assert.equal(parseIntegrations(withCred({ ...cred, expiresAt: NOW + 366 * DAY })).ok, false, "lifetime over 365 days");
  assert.equal(parseIntegrations(withCred({ ...cred, expiresAt: NOW + 365 * DAY })).ok, true, "lifetime exactly 365 days");
  const IID2 = "int_B2345678901234567890_-";
  const dupLookup = {
    ...fixture,
    integrations: [
      fixture.integrations[0]!,
      { ...fixture.integrations[0]!, id: IID2, label: "Second assistant" },
    ],
  };
  assert.deepEqual(parseIntegrations(dupLookup), { ok: false, reason: "corrupt" }, "lookup is unique over all integrations");

  // publicName is stored lower-case and loopback names/addresses are refused
  const upper = { ...fixture, listen: { ...fixture.listen, publicName: "Relay.Example.TEST" } };
  const parsed = parseIntegrations(upper);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.value.listen.publicName, "relay.example.test");
  for (const name of ["localhost", "LOCALHOST", "relay.localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback", "127.0.0.1", "127.9.9.9", "::1"]) {
    assert.equal(parseIntegrations({ ...fixture, listen: { ...fixture.listen, publicName: name } }).ok, false, name);
  }

  // revoking still works when another file is broken
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, "{");
  const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(s.offReason(), "corrupt");
  assert.deepEqual(s.revokeIntegration(IID, NOW + 1000), { ok: true, foreignChanged: false });
  const disk = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.integrations[0]!.revokedAt, NOW + 1000);
  assert.equal(disk.integrations[0]!.credentials[0]!.revokedAt, NOW + 1000);
  unlinkSync(requestPath(c, RID));
  const fixed = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(fixed.offReason(), undefined);
  assert.equal(fixed.integrations()!.integrations[0]!.revokedAt, NOW + 1000);

  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(withCred(cred)) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, "{\n");
  const s2 = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW });
  assert.equal(s2.offReason(), "corrupt");
  assert.deepEqual(s2.revokeCredential(IID, cred.lookup, NOW + 2000), { ok: true, foreignChanged: false });
  const disk2 = JSON.parse(readFileSync(join(c2.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk2.integrations[0]!.credentials[0]!.revokedAt, NOW + 2000);

  // if integrations.json itself is unreadable, nothing can be revoked
  const c3 = fresh();
  putFile(c3.configDir, INTEGRATIONS_FILE, "{");
  const s3 = createAgentStore({ configDir: c3.configDir, dataDir: c3.dataDir, now: () => NOW });
  assert.deepEqual(s3.revokeIntegration(IID, NOW), { ok: false, reason: "corrupt" });
});

test("[w114e39fb-b2f] P2-4/R8: loading removes our leftover temp files in the API folders without following symlinks", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const api = join(c.dataDir, AGENT_API_SUBDIR);
  const reqDir = join(api, REQUESTS_SUBDIR);
  const tombDir = join(api, TOMBS_SUBDIR);
  const tApi = join(api, ".audit.jsonl.abcdef123456.tmp");
  const tReq = join(reqDir, ".req_A2345678901234567890_-.json.abcdef123456.tmp");
  const tTomb = join(tombDir, ".int_A2345678901234567890_-.jsonl.abcdef123456.tmp");
  const victim = join(tmpDir("hw-agent-target-"), "victim");
  writeFileSync(victim, "keep");
  putFile(api, ".audit.jsonl.abcdef123456.tmp", "secret request text");
  putFile(reqDir, ".req_A2345678901234567890_-.json.abcdef123456.tmp", "secret request text");
  putFile(tombDir, ".int_A2345678901234567890_-.jsonl.abcdef123456.tmp", "secret request text");
  const link = join(reqDir, ".req_B2345678901234567890_-.json.abcdef123456.tmp");
  symlinkSync(victim, link);
  const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(s.offReason(), undefined);
  assert.equal(existsSync(tApi), false);
  assert.equal(existsSync(tReq), false);
  assert.equal(existsSync(tTomb), false);
  assert.equal(existsSync(link), true, "a symlink is not followed or removed");
  assert.equal(readFileSync(victim, "utf8"), "keep");
});

test("[w114e39fb-b2f] P2-5/R7: maintain prunes first, continues after a failure and reports it; createRequest tries the next closed record", () => {
  const fixture = integs();
  const second = issueToken({ now: NOW });
  const IID2 = "int_B2345678901234567890_-";
  const p = req().payload;
  const line = (sid: string, key: string, request: string, at: number) =>
    JSON.stringify({ sid, key, payload: p, request, state: "completed", at }) + "\n";
  const K1 = "1".repeat(64);
  const K2 = "2".repeat(64);
  const K3 = "3".repeat(64);
  const two: IntegrationsFile = {
    ...fixture,
    integrations: [
      fixture.integrations[0]!,
      { ...fixture.integrations[0]!, id: IID2, label: "Second assistant", credentials: [second.credential] },
    ],
  };
  const maintainAt = NOW + TOMBSTONE_RETENTION_MS + 1;
  const cap = Math.max(Buffer.byteLength(line(SID, K1, RID, maintainAt)), Buffer.byteLength(line(SID, K1, RID3, NOW)), Buffer.byteLength(line(SID, K2, RID3, maintainAt))) + 2;

  // maintain: expired tombstone in IID is pruned before the new tombstone is needed; IID2 stays full;
  // audit cleaning still happens and the failure is returned at the end
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(two) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`,
    JSON.stringify(req({ id: RID, integration: IID, key: K1, phase: "closed", outcome: "completed", closedAt: NOW })) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID2}.json`,
    JSON.stringify(req({ id: RID2, integration: IID2, key: K2, phase: "closed", outcome: "completed", closedAt: NOW })) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, line(SID, K3, RID3, NOW));
  putFile(join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID2}.jsonl`, line(SID, K2, RID3, maintainAt));
  const auditEntry: AgentAuditEntry = { at: NOW, event: "owner_approved", correlationId: "corr-old", fields: { request: RID3 } };
  putFile(join(c.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, JSON.stringify(auditEntry) + "\n");
  const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxTombBytes: cap });
  assert.equal(s.offReason(), undefined);
  assert.deepEqual(s.maintain(maintainAt), { ok: false, reason: "backlog-full" });
  assert.equal(s.request(RID), undefined, "IID tombstone succeeded after pruning the expired line");
  assert.equal(s.request(RID2) !== undefined, true, "IID2 record stays when its tombstone file is full");
  assert.equal(readFileSync(tombPath(c, IID), "utf8").trim().split("\n").length, 1);
  assert.equal(JSON.parse(readFileSync(tombPath(c, IID), "utf8")).request, RID);
  assert.equal(s.readAudit(maintainAt).length, 0, "audit was pruned despite the tombstone failure");

  // createRequest: oldest closed belongs to the full IID; it tries the next closed record (IID2)
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(two) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`,
    JSON.stringify(req({ id: RID, integration: IID, key: K1, createdAt: NOW - 4000, closedAt: NOW - 2000, phase: "closed", outcome: "completed" })) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID2}.json`,
    JSON.stringify(req({ id: RID2, integration: IID2, key: K2, createdAt: NOW - 3000, closedAt: NOW - 1000, phase: "closed", outcome: "completed" })) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, line(SID, K3, RID3, NOW));
  const s2 = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW, maxRequests: 2, maxTombBytes: cap });
  assert.equal(s2.offReason(), undefined);
  assert.equal(s2.createRequest(req({ id: RID3, integration: IID2, key: K3 })).ok, true);
  assert.equal(s2.request(RID) !== undefined, true, "the first closed record stays when its tombstone file is full");
  assert.equal(s2.request(RID2), undefined, "the next closed record was tombstoned");
  assert.equal(s2.request(RID3) !== undefined, true);
});

test("[w114e39fb-b2f] R5/P2-7: approval.login is 8 hex; only closed records tombstone; createRequest refuses duplicate integration+sid+key records and tombstones; loading refuses duplicate keys", () => {
  const approval = { digest: SHA, at: NOW, login: "0123abcd", assignment: "0123abcd", closeApproval: true, reviewer: null };
  const withApproval = req({ approval });
  assert.deepEqual(parseRequestRecord(withApproval), { ok: true, value: withApproval });
  assert.equal(parseRequestRecord(req({ approval: { ...approval, login: "a".repeat(64) } })).ok, false, "a 64-hex approval login is refused");
  assert.equal(parseRequestRecord(req({ approval: { ...approval, login: "0123abc" } })).ok, false);
  assert.equal(parseRequestRecord(req({ approval: { ...approval, login: "0123ABCD" } })).ok, false);

  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.createRequest(req()).ok, true);
  assert.deepEqual(store.tombstoneRequest(RID, NOW), { ok: false, reason: "corrupt" }, "a pending record is never tombstoned");
  assert.equal(store.request(RID) !== undefined, true);
  assert.deepEqual(store.createRequest(req({ id: RID2 })), { ok: false, reason: "exists" }, "second record with the same integration, session and key");
  assert.equal(store.request(RID2), undefined);

  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const s2 = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW });
  assert.equal(s2.createRequest(req({ phase: "closed", outcome: "completed", closedAt: NOW })).ok, true);
  assert.equal(s2.tombstoneRequest(RID, NOW).ok, true);
  assert.deepEqual(s2.createRequest(req({ id: RID2 })), { ok: false, reason: "exists" }, "a tombstone with the same integration, session and key refuses a new record");

  const c3 = fresh();
  putFile(c3.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(c3.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, JSON.stringify(req()) + "\n");
  putFile(join(c3.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID2}.json`, JSON.stringify(req({ id: RID2 })) + "\n");
  const s3 = createAgentStore({ configDir: c3.configDir, dataDir: c3.dataDir, now: () => NOW });
  assert.equal(s3.offReason(), "corrupt", "two records with the same integration, session and key are corrupt");
  assert.deepEqual(s3.requests(), []);
});

test("[w114e39fb-b2f] R2: maintain prunes each audit file by itself", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const oldE: AgentAuditEntry = { at: NOW, event: "owner_approved", correlationId: "corr-old", fields: { request: RID } };
  const cur1: AgentAuditEntry = { at: NOW + 1000, event: "owner_approved", correlationId: "corr-c1", fields: { request: RID } };
  const cur2: AgentAuditEntry = { at: NOW + 2000, event: "owner_approved", correlationId: "corr-c2", fields: { request: RID } };
  const line = (e: AgentAuditEntry) => JSON.stringify(e) + "\n";
  const oneFile = line(oldE) + line(cur1) + line(cur2);
  const cap = Buffer.byteLength(oneFile, "utf8");
  assert.ok(Buffer.byteLength(line(cur1) + line(cur2), "utf8") <= cap);
  assert.ok(Buffer.byteLength(line(cur1) + line(cur2) + line(cur1) + line(cur2), "utf8") > cap, "combined kept lines exceed one file cap");
  putFile(join(c.dataDir, AGENT_API_SUBDIR), AUDIT_PREV_FILE, oneFile);
  putFile(join(c.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, oneFile);
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxAuditBytes: cap });
  assert.equal(store.offReason(), undefined);
  const m = store.maintain(NOW + AUDIT_RETENTION_MS);
  assert.deepEqual(m, { ok: true, tombstoned: 0, tombstonesPruned: 0, auditDropped: 2 });
  assert.equal(store.readAudit(maintainAt()).length, 4);
  assert.ok(statSync(auditPath(c)).size <= cap);
  assert.ok(statSync(auditPath(c, true)).size <= cap);
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW + AUDIT_RETENTION_MS, maxAuditBytes: cap });
  assert.equal(again.offReason(), undefined, "pruned files stay within the cap and the store loads");
  assert.equal(again.readAudit(maintainAt()).length, 4);
  function maintainAt(): number { return NOW + AUDIT_RETENTION_MS; }
});

test("[w114e39fb-b2f] R3: closedAt is set exactly when closed and drives 30-day retention and oldest-closed eviction", () => {
  const open = req();
  assert.deepEqual(parseRequestRecord(open), { ok: true, value: open });
  const closed = req({ phase: "closed", outcome: "completed", closedAt: NOW + 5 });
  assert.deepEqual(parseRequestRecord(closed), { ok: true, value: closed });
  for (const [name, v] of [
    ["closed without closedAt", { ...closed, closedAt: null }],
    ["open with closedAt", { ...open, closedAt: NOW }],
    ["negative closedAt", { ...closed, closedAt: -1 }],
    ["unknown closedAt key", { ...open, closedAt: null, extra: 1 }],
  ] as Array<[string, unknown]>) {
    assert.equal(parseRequestRecord(v).ok, false, name);
  }

  // a request closed now keeps its record although it was created 40 days ago
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.createRequest(req({ id: RID, createdAt: NOW - 40 * DAY, expiresAt: NOW - 39 * DAY, phase: "closed", outcome: "completed", closedAt: NOW })).ok, true);
  assert.deepEqual(store.maintain(NOW + 1), { ok: true, tombstoned: 0, tombstonesPruned: 0, auditDropped: 0 });
  assert.equal(store.request(RID) !== undefined, true, "closedAt is newer than the 30-day window");
  assert.deepEqual(store.maintain(NOW + CLOSED_REQUEST_RETENTION_MS + 1), { ok: true, tombstoned: 1, tombstonesPruned: 0, auditDropped: 0 });
  assert.equal(store.request(RID), undefined);

  // oldest closed is by closedAt, not createdAt
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const s2 = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW, maxRequests: 2 });
  assert.equal(s2.createRequest(req({ id: RID, key: "d".repeat(64), createdAt: NOW - 5000, closedAt: NOW - 1000, phase: "closed", outcome: "completed" })).ok, true);
  assert.equal(s2.createRequest(req({ id: RID2, key: "e".repeat(64), createdAt: NOW - 2000, closedAt: NOW - 3000, phase: "closed", outcome: "completed" })).ok, true);
  assert.equal(s2.createRequest(req({ id: RID3, key: "f".repeat(64) })).ok, true);
  assert.equal(s2.request(RID2), undefined, "RID2 closed earlier even though it was created later");
  assert.equal(s2.request(RID) !== undefined, true);
  assert.equal(s2.request(RID3) !== undefined, true);
});

test("[w114e39fb-b2f] R4: tombstones carry sid; load de-duplicates by request, not by key", () => {
  const fixture = integs();
  const two = {
    ...fixture,
    sessions: [...fixture.sessions, { sid: SID2, name: "docs", dir: "/home/docs", ino: "456", birthNs: "1700000000000000001", endedAt: null }],
  };
  const K = req().key;
  const P = req().payload;
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(two) + "\n");
  const t1 = JSON.stringify({ sid: SID, key: K, payload: P, request: RID, state: "completed", at: NOW });
  const t2 = JSON.stringify({ sid: SID2, key: K, payload: P, request: RID2, state: "completed", at: NOW + 1 });
  putFile(join(c.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, t1 + "\n" + t2 + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.offReason(), undefined);
  assert.equal(store.tombstone(IID, SID, K, NOW + 10)?.request, RID);
  assert.equal(store.tombstone(IID, SID2, K, NOW + 10)?.request, RID2);
  assert.equal(store.tombstone(IID, "ses_C2345678901234567890_-", K, NOW + 10), undefined);

  // a tombstone in one session does not block the same key in another session
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(two) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR, TOMBS_SUBDIR), `${IID}.jsonl`, t1 + "\n");
  const s2 = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW });
  assert.equal(s2.createRequest(req({ id: RID2, sid: SID2, key: K })).ok, true, "same key in another session is new work");
});

test("[w114e39fb-b2f] P1-1: a failed revoke leaves unsaved set and the next call really writes; a new store sees it revoked", () => {
  const fixture = integs();
  const issued = issueToken({ now: NOW });
  const fixture2 = { ...fixture, integrations: [{ ...fixture.integrations[0]!, credentials: [issued.credential] }] };
  // integration revoke: fail once, retry writes
  const c1 = fresh();
  putFile(c1.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture2) + "\n");
  let failed = false;
  const s1 = createAgentStore({
    configDir: c1.configDir, dataDir: c1.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && !failed) { failed = true; throw new Error("disk full"); }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(s1.unsaved(), false);
  assert.deepEqual(s1.revokeIntegration(IID, NOW + 1000), { ok: false, reason: "write_failed" });
  assert.equal(s1.unsaved(), true);
  assert.equal(s1.integrations()!.integrations[0]!.revokedAt, NOW + 1000);
  assert.deepEqual(s1.revokeIntegration(IID, NOW + 2000), { ok: true, foreignChanged: false });
  assert.equal(s1.unsaved(), false);
  assert.equal(s1.integrations()!.integrations[0]!.revokedAt, NOW + 1000, "retry does not change the recorded time");
  assert.equal(s1.integrations()!.integrations[0]!.rev, 2, "retry does not bump rev again");
  const s1b = createAgentStore({ configDir: c1.configDir, dataDir: c1.dataDir, now: () => NOW });
  assert.equal(s1b.offReason(), undefined);
  assert.equal(s1b.integrations()!.integrations[0]!.revokedAt, NOW + 1000);
  assert.equal(s1b.integrations()!.integrations[0]!.credentials[0]!.revokedAt, NOW + 1000);
  assert.equal(verifyToken(issued.token, s1b.integrations()!.integrations[0]!.credentials[0], NOW), false);

  // credential revoke: fail once, retry writes, a new store sees the credential revoked
  const second = issueToken({ now: NOW });
  const twoCreds = { ...fixture, integrations: [{ ...fixture.integrations[0]!, credentials: [issued.credential, second.credential] }] };
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(twoCreds) + "\n");
  let failed2 = false;
  const s2 = createAgentStore({
    configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && !failed2) { failed2 = true; throw new Error("disk full"); }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(s2.revokeCredential(IID, second.credential.lookup, NOW + 3000), { ok: false, reason: "write_failed" });
  assert.equal(s2.unsaved(), true);
  assert.deepEqual(s2.revokeCredential(IID, second.credential.lookup, NOW + 4000), { ok: true, foreignChanged: false });
  assert.equal(s2.unsaved(), false);
  assert.equal(s2.integrations()!.integrations[0]!.revokedAt, null);
  const s2b = createAgentStore({ configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW });
  assert.equal(s2b.offReason(), undefined);
  assert.equal(s2b.integrations()!.integrations[0]!.credentials[1]!.revokedAt, NOW + 3000);
  assert.equal(s2b.integrations()!.integrations[0]!.credentials[0]!.revokedAt, null);
  assert.equal(verifyToken(second.token, s2b.integrations()!.integrations[0]!.credentials[1], NOW), false);
  assert.equal(verifyToken(issued.token, s2b.integrations()!.integrations[0]!.credentials[0], NOW), true);
});

test("[w114e39fb-b2] audit: append, read, rotate at the cap, 90-day retention, strict files", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxAuditBytes: 250 });
  assert.deepEqual(store.readAudit(), []);
  const e1: AgentAuditEntry = { at: NOW, event: "owner_approved", correlationId: "corr-1", fields: { request: RID, assignment: "0123abcd", via: "owner" } };
  assert.deepEqual(store.appendAudit({ event: "owner_approved", correlationId: "corr-1", fields: { request: RID, assignment: "0123abcd", via: "owner" } }, NOW), { ok: true, foreignChanged: false });
  assert.deepEqual(store.readAudit(), [e1]);
  const e2 = { at: NOW + 1000, event: "owner_denied", correlationId: "corr-2", fields: { request: RID, reason: "bad-request" } };
  assert.deepEqual(store.appendAudit({ event: "owner_denied", correlationId: "corr-2", fields: { request: RID, reason: "bad-request" } }, NOW + 1000), { ok: true, foreignChanged: false });
  assert.equal(existsSync(auditPath(c)), true);
  assert.equal(existsSync(auditPath(c, true)), true, "rotation kept the previous file at .1");
  assert.deepEqual(store.readAudit(), [e1, e2]);
  assert.equal(statSync(auditPath(c)).mode & 0o777, 0o600);
  assert.equal(statSync(auditPath(c, true)).mode & 0o777, 0o600);
  const e3 = { at: NOW + 2000, event: "request_cancelled", correlationId: "corr-3", fields: { request: RID } };
  assert.equal(store.appendAudit({ event: e3.event, correlationId: e3.correlationId, fields: e3.fields }, e3.at).ok, true);
  assert.deepEqual(store.readAudit(), [e2, e3]);
  assert.deepEqual(store.readAudit(NOW + AUDIT_RETENTION_MS + 2500), []);
  // reload
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxAuditBytes: 250 });
  assert.equal(again.offReason(), undefined);
  assert.deepEqual(again.readAudit(NOW), [e2, e3]);
  // invalid input is refused without writing
  assert.equal(store.appendAudit({ event: "bad event", correlationId: "c", fields: {} }).ok, false);
  assert.equal(store.appendAudit({ event: "ok", correlationId: "c", fields: { bad: { nested: 1 } as unknown as string } }).ok, false);
  // bad files are off
  const badDir = (x: { dataDir: string }) => join(x.dataDir, AGENT_API_SUBDIR);
  for (const [name, make, want] of [
    ["corrupt", (x: { dataDir: string }) => putFile(badDir(x), AUDIT_FILE, "{\n"), "corrupt"],
    ["unknown key", (x: { dataDir: string }) => putFile(badDir(x), AUDIT_FILE, JSON.stringify({ ...e1, extra: 1 }) + "\n"), "unknown_key"],
    ["loose", (x: { dataDir: string }) => { putFile(badDir(x), AUDIT_FILE, JSON.stringify(e1) + "\n", 0o644); }, "wrong_mode"],
    ["oversized", (x: { dataDir: string }) => putFile(badDir(x), AUDIT_FILE, " ".repeat(AUDIT_MAX_BYTES + 1)), "too_large"],
    ["linked", (x: { dataDir: string }) => {
      const target = join(tmpDir("hw-agent-target-"), "audit.jsonl");
      writeFileSync(target, JSON.stringify(e1) + "\n");
      chmodSync(target, 0o600);
      mkdirSync(badDir(x), { recursive: true, mode: 0o700 });
      chmodSync(badDir(x), 0o700);
      symlinkSync(target, join(badDir(x), AUDIT_FILE));
    }, "not_a_file"],
  ] as Array<[string, (x: { dataDir: string }) => void, string]>) {
    const cc = fresh();
    putFile(cc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    make(cc);
    const s = createAgentStore({ configDir: cc.configDir, dataDir: cc.dataDir, now: () => NOW });
    assert.equal(s.offReason(), want, name);
    assert.deepEqual(s.readAudit(), [], name);
  }
});

test("[w114e39fb-b2g] S P2-9/R10: audit uses O_APPEND, accepts one torn last line, and enforces events, fields and hrat_", () => {
  const fixture = integs();
  const e1: AgentAuditEntry = { at: NOW, event: "owner_approved", correlationId: "corr-1", fields: { request: RID, assignment: "0123abcd", via: "owner" } };
  const e2: AgentAuditEntry = { at: NOW + 1000, event: "owner_denied", correlationId: "corr-2", fields: { request: RID, reason: "bad-request" } };
  const line = (e: AgentAuditEntry) => JSON.stringify(e) + "\n";
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.deepEqual(store.appendAudit({ event: e1.event, correlationId: e1.correlationId, fields: e1.fields }, e1.at), { ok: true, foreignChanged: false });
  const ino = statSync(auditPath(c)).ino;
  assert.deepEqual(store.appendAudit({ event: e2.event, correlationId: e2.correlationId, fields: e2.fields }, e2.at), { ok: true, foreignChanged: false });
  assert.equal(statSync(auditPath(c)).ino, ino, "a normal append does not replace the file");
  assert.equal(readFileSync(auditPath(c), "utf8"), line(e1) + line(e2));
  assert.deepEqual(store.readAudit(), [e1, e2]);

  // one torn last line (no trailing newline) is accepted on load and dropped; the next append cleans it
  const torn = fresh();
  putFile(torn.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(torn.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, line(e1) + '{"at":');
  const ts = createAgentStore({ configDir: torn.configDir, dataDir: torn.dataDir, now: () => NOW });
  assert.equal(ts.offReason(), undefined);
  assert.deepEqual(ts.readAudit(), [e1]);
  assert.equal(ts.appendAudit({ event: e2.event, correlationId: e2.correlationId, fields: e2.fields }, e2.at).ok, true);
  assert.deepEqual(ts.readAudit(), [e1, e2]);
  const reload = createAgentStore({ configDir: torn.configDir, dataDir: torn.dataDir, now: () => NOW });
  assert.equal(reload.offReason(), undefined);
  assert.deepEqual(reload.readAudit(), [e1, e2]);
  assert.equal(readFileSync(auditPath(torn), "utf8"), line(e1) + line(e2));

  // a complete but bad line with a trailing newline is still corrupt
  const bad = fresh();
  putFile(bad.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(bad.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, "{\n");
  assert.equal(createAgentStore({ configDir: bad.configDir, dataDir: bad.dataDir, now: () => NOW }).offReason(), "corrupt");

  // event and field allow list
  const okRows: Array<[string, Record<string, string | number | boolean>]> = [
    ["request_created", { integration: IID, session: SID, request: RID, state: "pending" }],
    ["dispatch_refused", { integration: IID, request: RID, assignment: "0123abcd", reason: "bad-request" }],
    ["release_added", { integration: IID, request: RID, artifact: "art_A2345678901234567890_-", version: 1, via: "owner" }],
    ["deliverable_downloaded", { integration: IID, request: RID, artifact: "art_A2345678901234567890_-", via: "client" }],
    ["denial", { action: "list_sessions", reason: "rate-limited", peer: "loopback" }],
    ["switch_changed", { action: "off", state: "off", via: "owner" }],
    ["foreign_change", { integration: IID, request: RID, action: "overwritten" }],
    ["outside_orphan", { integration: IID, session: SID, request: RID, assignment: "0123abcd", reason: "orphan" }],
  ];
  for (const [event, fields] of okRows) {
    assert.equal(store.appendAudit({ event, correlationId: "corr-ok", fields }, NOW + 10_000).ok, true, event);
  }
  assert.equal(store.readAudit(NOW + 10_000).some((e) => e.event === "release_added"), true);
  assert.deepEqual(store.appendAudit({ event: "not_in_the_table", correlationId: "corr-x", fields: {} }), { ok: false, reason: "corrupt" });
  assert.deepEqual(store.appendAudit({ event: "request_created", correlationId: "corr-x", fields: { title: "Check the guest checkout" } }), { ok: false, reason: "unknown_key" });
  assert.deepEqual(store.appendAudit({ event: "owner_denied", correlationId: "corr-x", fields: { request: RID, reason: "x hrat_abcdef" } }), { ok: false, reason: "corrupt" });
  assert.deepEqual(store.appendAudit({ event: "owner_denied", correlationId: "hrat_corr", fields: { request: RID, reason: "bad-request" } }), { ok: false, reason: "corrupt" });
  assert.equal(store.readAudit(NOW + 10_000).some((e) => e.correlationId === "hrat_corr"), false);
  assert.equal(existsSync(auditPath(c)), true);
  assert.equal(readFileSync(auditPath(c), "utf8").includes("hrat_"), false);

  // a foreign change (size differs) is reported and overwritten, not appended to
  const fc = fresh();
  putFile(fc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(fc.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, line(e1));
  const fs = createAgentStore({ configDir: fc.configDir, dataDir: fc.dataDir, now: () => NOW, log: () => {} });
  assert.equal(fs.offReason(), undefined);
  putFile(join(fc.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, line(e1) + "foreign\n");
  assert.deepEqual(fs.appendAudit({ event: e2.event, correlationId: e2.correlationId, fields: e2.fields }, e2.at), { ok: true, foreignChanged: true });
  assert.equal(readFileSync(auditPath(fc), "utf8"), line(e1) + line(e2));
  assert.deepEqual(fs.readAudit(), [e1, e2]);
});

test("[w114e39fb-b2] last-use: at most every 10 min, bounded file, strict load, harmless loss", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.deepEqual(store.lastUse(), []);
  const lookup = "a".repeat(16);
  assert.deepEqual(store.recordUse(lookup, "loopback", NOW), { ok: true, wrote: true });
  assert.deepEqual(store.lastUse(), [{ lookup, at: NOW, peer: "loopback" }]);
  assert.equal(statSync(lastUsePath(c)).mode & 0o777, 0o600);
  const disk1 = readFileSync(lastUsePath(c), "utf8");
  assert.deepEqual(store.recordUse(lookup, "proxy", NOW + 1000), { ok: true, wrote: false });
  assert.deepEqual(store.lastUse(), [{ lookup, at: NOW + 1000, peer: "proxy" }]);
  assert.equal(readFileSync(lastUsePath(c), "utf8"), disk1, "not written before 10 minutes");
  const lookup2 = "b".repeat(16);
  assert.deepEqual(store.recordUse(lookup2, "loopback", NOW + 2000), { ok: true, wrote: false });
  assert.equal(store.lastUse().length, 2);
  assert.deepEqual(store.recordUse(lookup, "loopback", NOW + LAST_USE_WRITE_INTERVAL_MS), { ok: true, wrote: true });
  assert.equal(store.lastUse().length, 2, "same lookup is one entry");
  assert.equal(store.lastUse().find((u) => u.lookup === lookup)!.at, NOW + LAST_USE_WRITE_INTERVAL_MS);
  assert.equal(JSON.parse(readFileSync(lastUsePath(c), "utf8")).uses.length, 2);
  assert.deepEqual(store.recordUse("bad", "loopback", NOW), { ok: false, reason: "corrupt" });
  assert.deepEqual(store.recordUse(lookup, "carrier-pigeon" as LastUsePeer, NOW), { ok: false, reason: "corrupt" });
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.equal(again.lastUse().length, 2);
  // missing file after load is harmless; next 10-min write recreates it
  unlinkSync(lastUsePath(c));
  assert.equal(store.recordUse(lookup2, "loopback", NOW + 2 * LAST_USE_WRITE_INTERVAL_MS).ok, true);
  assert.equal(existsSync(lastUsePath(c)), true);
  // [w114e39fb-b2f] R11: a damaged last-use.json starts empty, is logged, and the store stays on
  for (const [name, make, want] of [
    ["corrupt", (x: { dataDir: string }) => putFile(join(x.dataDir, AGENT_API_SUBDIR), LAST_USE_FILE, "{"), "corrupt"],
    ["unknown key", (x: { dataDir: string }) => putFile(join(x.dataDir, AGENT_API_SUBDIR), LAST_USE_FILE, JSON.stringify({ v: 1, uses: [{ lookup, at: NOW, peer: "loopback", extra: 1 }] })), "unknown_key"],
    ["loose", (x: { dataDir: string }) => putFile(join(x.dataDir, AGENT_API_SUBDIR), LAST_USE_FILE, JSON.stringify({ v: 1, uses: [] }), 0o644), "wrong_mode"],
    ["oversized", (x: { dataDir: string }) => putFile(join(x.dataDir, AGENT_API_SUBDIR), LAST_USE_FILE, " ".repeat(LAST_USE_MAX_BYTES + 1)), "too_large"],
    ["linked", (x: { dataDir: string }) => {
      const target = join(tmpDir("hw-agent-target-"), "last-use.json");
      writeFileSync(target, JSON.stringify({ v: 1, uses: [] }));
      chmodSync(target, 0o600);
      mkdirSync(join(x.dataDir, AGENT_API_SUBDIR), { recursive: true, mode: 0o700 });
      chmodSync(join(x.dataDir, AGENT_API_SUBDIR), 0o700);
      symlinkSync(target, join(x.dataDir, AGENT_API_SUBDIR, LAST_USE_FILE));
    }, "not_a_file"],
  ] as Array<[string, (x: { dataDir: string }) => void, string]>) {
    const cc = fresh();
    putFile(cc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    make(cc);
    const logs: string[] = [];
    const s = createAgentStore({ configDir: cc.configDir, dataDir: cc.dataDir, now: () => NOW, log: (event, fields) => logs.push(JSON.stringify([event, fields])) });
    assert.equal(s.offReason(), undefined, name);
    assert.deepEqual(s.lastUse(), [], name);
    assert.ok(logs.some((l) => l.includes("agent_store_last_use_reset") && l.includes(want)), `${name} logs reset: ${logs.join(" ")}`);
    assert.equal(s.recordUse(lookup, "loopback", NOW).ok, true, name);
    assert.deepEqual(s.lastUse(), [{ lookup, at: NOW, peer: "loopback" }], name);
    assert.equal(statSync(lastUsePath(cc)).mode & 0o777, 0o600, name);
  }
});

test("[w114e39fb-b2] sentinel token never appears in the store files, returned state or logs", () => {
  const { token } = issueToken({ now: NOW });
  const credential = { ...parseToken(token)!, createdAt: NOW, expiresAt: NOW + 90 * DAY, revokedAt: null };
  const fixture: IntegrationsFile = { ...integs(), integrations: [{ ...integs().integrations[0]!, credentials: [credential] }] };
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const logs: string[] = [];
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, log: (event, fields) => logs.push(JSON.stringify([event, fields])) });
  assert.equal(store.createRequest(req()).ok, true);
  assert.equal(store.updateRequest({ ...store.request(RID)!, rev: 2 }).ok, true);
  assert.equal(store.appendAudit({ event: "owner_approved", correlationId: "corr-1", fields: { request: RID, via: "owner" } }, NOW).ok, true);
  assert.equal(store.recordUse(credential.lookup, "loopback", NOW).ok, true);
  assert.equal(store.revokeIntegration(IID, NOW + 1).ok, true);
  assert.equal(JSON.stringify(store.integrations()).includes(token), false);
  const secret = /^hrat_[0-9a-f]{16}_(.+)$/.exec(token)![1]!;
  assert.equal(JSON.stringify(store.integrations()).includes(secret), false);
  assert.equal(logs.join("").includes(token), false);
  assert.equal(logs.join("").includes(secret), false);
  for (const file of [...walkFiles(c.configDir), ...walkFiles(c.dataDir)]) {
    const text = readFileSync(file).toString("utf8");
    assert.equal(text.includes(token), false, file);
    assert.equal(text.includes(secret), false, file);
  }
});


// ---------- w114e39fb-b2h: storage round 2 ----------

test("[w114e39fb-b2h] A27/R1: updateRequest takes a head, keeps verified text, writes null only held/closed, checks rev/identity/closed", () => {
  const fixture = integs();
  const { store } = storeWith(fixture);
  const r0 = req();
  assert.deepEqual(store.createRequest(r0), { ok: true, foreignChanged: false });
  const upd = (h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } => (store as unknown as { updateRequest(h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } }).updateRequest(h);
  // normal update keeps the text read and verified from disk
  assert.deepEqual(upd({ ...storedReq(r0), rev: 2, cancel: { at: NOW + 1, by: "owner" } }), { ok: true, foreignChanged: false });
  assert.equal(store.request(RID)!.rev, 2);
  assert.deepEqual(store.requestContent(RID), r0.content);
  // rev must be stored + 1
  assert.deepEqual(upd({ ...storedReq(r0), rev: 4 }), { ok: false, reason: "stale" });
  // identity fields never change
  for (const over of [{ integration: "int_B2345678901234567890_-" }, { sid: SID2 }, { key: "e".repeat(64) }, { payload: "f".repeat(64) }]) {
    assert.deepEqual(upd({ ...store.request(RID)!, rev: 3, ...over }), { ok: false, reason: "stale" }, JSON.stringify(over));
  }
  // missing record
  assert.deepEqual(upd({ ...storedReq(r0), id: RID2, rev: 1 }), { ok: false, reason: "not_found" });
  // close at rev 3, then closed is final
  const closed = { ...store.request(RID)!, rev: 3, phase: "closed", outcome: "cancelled", closedAt: NOW + 2 };
  assert.equal(upd(closed).ok, true);
  assert.deepEqual(upd({ ...closed, rev: 4, phase: "pending", outcome: null, closedAt: null }), { ok: false, reason: "stale" });
  assert.equal(store.request(RID)!.phase, "closed");
  // parser allows null only for held and closed
  assert.deepEqual(parseRequestRecord({ ...req(), phase: "held", content: null }), { ok: true, value: { ...req(), phase: "held", content: null } });
  assert.deepEqual(parseRequestRecord({ ...req(), phase: "closed", outcome: "cancelled", closedAt: NOW, content: null }), { ok: true, value: { ...req(), phase: "closed", outcome: "cancelled", closedAt: NOW, content: null } });
  for (const phase of ["pending", "approved", "dispatching", "dispatched"]) {
    assert.deepEqual(parseRequestRecord({ ...req(), phase, content: null }), { ok: false, reason: "corrupt" }, phase);
  }
});

test("[w114e39fb-b2h] R1/S N1: damaged text writes content null for held/closed, never adopts disk text; tombstone and reload work", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.createRequest(req()).ok, true);
  const upd = (h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } => (store as unknown as { updateRequest(h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } }).updateRequest(h);
  const reqDir = join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR);
  const disk = JSON.parse(readFileSync(requestPath(c, RID), "utf8")) as RequestRecord;
  disk.content!.brief = "tampered text on disk";
  putFile(reqDir, `${RID}.json`, JSON.stringify(disk) + "\n");
  assert.equal(store.requestContent(RID), undefined);
  const held = { ...store.request(RID)!, rev: 2, phase: "held" as const };
  assert.deepEqual(upd(held), { ok: true, foreignChanged: true });
  assert.equal(store.requestContent(RID), undefined);
  assert.equal(JSON.parse(readFileSync(requestPath(c, RID), "utf8")).content, null, "text found on disk is never adopted");
  // non held/closed phase cannot be written from damaged text
  assert.deepEqual(upd({ ...store.request(RID)!, rev: 3, phase: "pending" }), { ok: false, reason: "corrupt" });
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.equal(again.request(RID)!.phase, "held");
  assert.equal(again.requestContent(RID), undefined);
  assert.equal((again as unknown as { updateRequest(h: unknown): { ok: boolean } }).updateRequest({ ...again.request(RID)!, rev: 3, phase: "closed", outcome: "cancelled", closedAt: NOW + 5 }).ok, true);
  assert.equal(again.tombstoneRequest(RID, NOW + 6).ok, true);
  const third = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(third.offReason(), undefined);
  assert.ok(third.tombstone(IID, SID, req().key, NOW + 7) !== undefined);
  assert.deepEqual(third.createRequest(req({ id: RID2 })), { ok: false, reason: "exists" });
});

test("[w114e39fb-b2h] S N1: an update whose write fails after the rename keeps the new digest and can be retried", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let fail = false;
  const store = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === `${RID}.json` && fail) {
        writePrivateFile(dir, base, text, o);
        fail = false;
        throw new Error("directory fsync failed after rename");
      }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(store.createRequest(req()).ok, true);
  fail = true;
  const upd = (h: unknown) => (store as unknown as { updateRequest(h: unknown): { ok: boolean; reason?: string } }).updateRequest(h);
  const head = { ...store.request(RID)!, rev: 2, cancel: { at: NOW + 1, by: "owner" as const } };
  assert.deepEqual(upd(head), { ok: false, reason: "write_failed" });
  assert.equal(store.request(RID)!.rev, 1, "memory keeps the old head after a failed write");
  assert.deepEqual(store.requestContent(RID), req().content, "digest of the new bytes on disk");
  assert.equal(upd(head).ok, true);
  assert.equal(store.request(RID)!.rev, 2);
  assert.deepEqual(store.requestContent(RID), req().content);
});

test("[w114e39fb-b2h] N2/R3: integrations counter refuses older copies with stale and rises on accepted changes", () => {
  const fixture = integs();
  const { store } = storeWith(fixture);
  const c0 = store.integrations()!;
  assert.equal(typeof c0.counter, "number");
  const deleted = { ...c0, integrations: [] };
  assert.equal(store.putIntegrations(deleted, c0.counter).ok, true);
  const c1 = store.integrations()!;
  assert.ok(c1.counter > c0.counter);
  assert.deepEqual(store.putIntegrations({ ...fixture }, c0.counter), { ok: false, reason: "stale" }, "copy from before the delete");
  assert.deepEqual(store.integrations()!.integrations, []);
  // a revocation raises the counter and an old copy is stale
  const s2 = storeWith(fixture).store;
  const b = s2.integrations()!;
  assert.equal(s2.revokeIntegration(IID, NOW + 100).ok, true);
  const afterRev = s2.integrations()!;
  assert.ok(afterRev.counter > b.counter);
  assert.deepEqual(s2.putIntegrations(b, b.counter), { ok: false, reason: "stale" });
  // the current counter still allows a valid change
  assert.equal(s2.putIntegrations({ ...afterRev, remote: true }, afterRev.counter).ok, true);
  assert.ok(s2.integrations()!.counter > afterRev.counter);
  // restrictIntegrations also advances the counter and refuses old copies before parsing or writing
  const r0 = storeWith(fixture).store;
  const rBase = r0.integrations()!;
  const narrowed = { ...rBase, integrations: [{ ...rBase.integrations[0]!, grants: [{ ...rBase.integrations[0]!.grants[0]!, scopes: ["sessions:read" as const] }] }] };
  assert.equal(r0.restrictIntegrations(narrowed, rBase.counter).ok, true);
  const rAfter = r0.integrations()!;
  assert.ok(rAfter.counter > rBase.counter);
  assert.deepEqual(r0.restrictIntegrations(rBase, rBase.counter), { ok: false, reason: "stale" });
  assert.deepEqual(r0.restrictIntegrations({ ...fixture, extra: 1 } as never, rBase.counter), { ok: false, reason: "stale" }, "counter is checked before parsing");
  assert.deepEqual(r0.integrations()!.integrations, rAfter.integrations, "a refused old copy changes nothing in memory");
  assert.deepEqual(r0.putIntegrations(rBase, rBase.counter), { ok: false, reason: "stale" });
});

test("[w114e39fb-b2i] P1-1: a closed request accepts only added releases and newly set withdrawnAt; outcome and the rest never change", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  const upd = (h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } => (store as unknown as { updateRequest(h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } }).updateRequest(h);
  const rel = (o: Record<string, unknown> = {}) => ({
    artifactId: "art_A2345678901234567890_-", assignment: "0123abcd", version: 1, index: 0, sha256: SHA,
    name: "report.md", size: 1, mediaType: "text/plain; charset=utf-8", releasedAt: NOW + 10, ...o,
  });
  const R1 = rel();
  const R2 = rel({ artifactId: "art_B2345678901234567890_-", index: 1, name: "notes.md" });
  const R3 = rel({ artifactId: "art_C2345678901234567890_-", index: 2, name: "summary.md" });
  assert.deepEqual(store.createRequest(req({ phase: "closed", outcome: "completed", closedAt: NOW + 5 })), { ok: true, foreignChanged: false });
  // add a release to a closed record
  assert.deepEqual(upd({ ...store.request(RID)!, rev: 2, releases: [R1] }), { ok: true, foreignChanged: false });
  // withdraw it and add another release in the same update
  const W1 = { ...R1, withdrawnAt: NOW + 20 };
  assert.deepEqual(upd({ ...store.request(RID)!, rev: 3, releases: [W1, R2] }), { ok: true, foreignChanged: false });
  const again = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(again.offReason(), undefined);
  assert.deepEqual(again.request(RID)!.releases, [W1, R2], "the withdrawal survives a reload");
  assert.equal(again.request(RID)!.rev, 3);
  const cur = again.request(RID)!;
  const upd2 = (h: unknown) => (again as unknown as { updateRequest(h: unknown): { ok: boolean; foreignChanged?: boolean; reason?: string } }).updateRequest(h);
  const refuse = (changes: Record<string, unknown>, label: string) => {
    assert.deepEqual(upd2({ ...cur, rev: 4, ...changes }), { ok: false, reason: "stale" }, label);
    assert.deepEqual(again.request(RID), cur, `${label}: nothing changed`);
  };
  refuse({ outcome: "failed" }, "another outcome");
  refuse({ phase: "pending", outcome: null, closedAt: null, releases: [] }, "reopen");
  refuse({ closedAt: NOW + 6 }, "changed closedAt");
  refuse({ createdAt: NOW - 1 }, "changed createdAt");
  refuse({ expiresAt: cur.expiresAt + 1 }, "changed expiresAt");
  refuse({ dispatchAt: NOW + 7 }, "changed dispatchAt");
  refuse({ delivery: "typed" }, "changed delivery");
  refuse({ approval: { digest: SHA, at: NOW, login: "0123abcd", assignment: "0123abcd", closeApproval: false, reviewer: null } }, "changed approval");
  refuse({ cancel: { at: NOW + 1, by: "owner" } }, "changed cancel");
  refuse({ releases: [R2] }, "removed a release");
  refuse({ releases: [R1, R2] }, "removed withdrawnAt");
  refuse({ releases: [{ ...W1, withdrawnAt: NOW + 21 }, R2] }, "changed withdrawnAt");
  refuse({ releases: [{ ...W1, name: "other.md" }, R2] }, "changed a release field");
  // new releases may still be added while the withdrawn one stays as it is
  assert.deepEqual(upd2({ ...cur, rev: 4, releases: [W1, R2, R3] }), { ok: true, foreignChanged: false });
  assert.deepEqual(again.request(RID)!.releases, [W1, R2, R3]);
});

test("[w114e39fb-b2h] N3/A26: readListen reads only the listen block strictly and writes nothing", async () => {
  const mod = await import("./store.ts") as unknown as { readListen?: (dir: string, uid?: number) => unknown };
  assert.equal(typeof mod.readListen, "function");
  const readListen = mod.readListen!;
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  const configBefore = walkFiles(c.configDir);
  const dataBefore = walkFiles(c.dataDir);
  assert.deepEqual(readListen(c.configDir), { ok: true, value: { on: true, listen: fixture.listen } });
  assert.deepEqual(walkFiles(c.configDir), configBefore);
  assert.deepEqual(walkFiles(c.dataDir), dataBefore);
  const offFixture = { ...fixture, on: false };
  const co = fresh();
  putFile(co.configDir, INTEGRATIONS_FILE, JSON.stringify(offFixture) + "\n");
  assert.deepEqual(readListen(co.configDir), { ok: true, value: { on: false, listen: offFixture.listen } });
  assert.deepEqual(readListen(fresh().configDir), { ok: false, reason: "missing" });
  const cases: Array<[string, (x: { configDir: string; dataDir: string }) => void, string]> = [
    ["corrupt", (x) => putFile(x.configDir, INTEGRATIONS_FILE, "{"), "corrupt"],
    ["unknown top key", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify({ ...fixture, extra: 1 })), "unknown_key"],
    ["unknown listen key", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify({ ...fixture, listen: { ...fixture.listen, extra: 1 } })), "unknown_key"],
    ["wrong mode", (x) => putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n", 0o644), "wrong_mode"],
    ["loose dir", (x) => { putFile(x.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n"); chmodSync(x.configDir, 0o755); }, "wrong_mode"],
    ["symlink", (x) => {
      const target = join(tmpDir("hw-agent-target-"), "integrations.json");
      writeFileSync(target, JSON.stringify(fixture) + "\n");
      chmodSync(target, 0o600);
      symlinkSync(target, join(x.configDir, INTEGRATIONS_FILE));
    }, "not_a_file"],
    ["oversized", (x) => putFile(x.configDir, INTEGRATIONS_FILE, "x".repeat(INTEGRATIONS_MAX_BYTES + 1)), "too_large"],
  ];
  for (const [name, make, want] of cases) {
    const x = fresh();
    make(x);
    assert.deepEqual(readListen(x.configDir), { ok: false, reason: want }, name);
  }
  const cf = fresh();
  putFile(cf.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  assert.deepEqual(readListen(cf.configDir, UID + 1), { ok: false, reason: "foreign_owner" });
});

test("[w114e39fb-b2h] N4: a valid audit last line without a newline is torn and cleaned by the next append", () => {
  const fixture = integs();
  const e1: AgentAuditEntry = { at: NOW, event: "owner_approved", correlationId: "corr-1", fields: { request: RID, assignment: "0123abcd", via: "owner" } };
  const e2: AgentAuditEntry = { at: NOW + 1000, event: "owner_denied", correlationId: "corr-2", fields: { request: RID, reason: "bad-request" } };
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR), AUDIT_FILE, JSON.stringify(e1));
  const store = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(store.offReason(), undefined);
  assert.deepEqual(store.readAudit(), [e1]);
  assert.equal(store.appendAudit({ event: e2.event, correlationId: e2.correlationId, fields: e2.fields }, e2.at).ok, true);
  assert.equal(readFileSync(auditPath(c), "utf8"), JSON.stringify(e1) + "\n" + JSON.stringify(e2) + "\n");
  const reload = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.equal(reload.offReason(), undefined);
  assert.deepEqual(reload.readAudit(), [e1, e2]);
});

test("[w114e39fb-b2h] N5/R2: loader accepts unknown events and fields and constructor; writing enforces the table with hasOwn and fixed reason/action words", () => {
  const fixture = integs();
  const auditDir = (x: { dataDir: string }) => join(x.dataDir, AGENT_API_SUBDIR);
  const loadOne = (event: string, fields: Record<string, unknown>) => {
    const c = fresh();
    putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    const entry = { at: NOW, event, correlationId: "corr-1", fields };
    putFile(auditDir(c), AUDIT_FILE, JSON.stringify(entry) + "\n");
    const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
    return { c, s, entry };
  };
  // unknown event loads; writing it is refused
  const u = loadOne("future_event", { future_field: "x", request: RID });
  assert.equal(u.s.offReason(), undefined);
  assert.deepEqual(u.s.readAudit(), [u.entry]);
  assert.deepEqual(u.s.appendAudit({ event: "future_event", correlationId: "c", fields: { request: RID } }), { ok: false, reason: "corrupt" });
  // constructor event loads and writing it refuses without throwing
  const ctor = loadOne("constructor", { request: RID });
  assert.equal(ctor.s.offReason(), undefined);
  assert.deepEqual(ctor.s.readAudit(), [ctor.entry]);
  let ctorRes: unknown;
  assert.doesNotThrow(() => { ctorRes = ctor.s.appendAudit({ event: "constructor", correlationId: "c", fields: {} }); });
  assert.deepEqual(ctorRes, { ok: false, reason: "corrupt" });
  // a known event with an unknown field loads; writing the unknown field is refused
  const uf = loadOne("owner_denied", { request: RID, reason: "bad-request", future_field: "x" });
  assert.equal(uf.s.offReason(), undefined);
  assert.deepEqual(uf.s.readAudit(), [uf.entry]);
  assert.deepEqual(uf.s.appendAudit({ event: "owner_denied", correlationId: "c", fields: { request: RID, reason: "bad-request", future_field: "x" } as unknown as Record<string, string> }), { ok: false, reason: "unknown_key" });
  // fixed words for reason and action on writing
  const s = storeWith(fixture).store;
  for (const fields of [
    { request: RID, reason: "Bad Word" },
    { request: RID, reason: "a".repeat(65) },
    { request: RID, reason: "" },
  ]) {
    assert.deepEqual(s.appendAudit({ event: "owner_denied", correlationId: "c", fields }, NOW), { ok: false, reason: "corrupt" }, JSON.stringify(fields));
  }
  for (const action of ["list sessions", "a".repeat(65), "", "ListSessions"]) {
    assert.deepEqual(s.appendAudit({ event: "denial", correlationId: "c", fields: { action, reason: "rate-limited" } }, NOW), { ok: false, reason: "corrupt" }, action);
  }
  for (const action of ["listSessions", "submitAssignment", "list_sessions", "a"]) {
    assert.equal(s.appendAudit({ event: "denial", correlationId: "c", fields: { action, reason: "rate-limited" } }, NOW).ok, true, action);
  }
  assert.equal(s.appendAudit({ event: "owner_denied", correlationId: "c", fields: { request: RID, reason: "badWord" } }, NOW).ok, false, "reason stays lower case");
  assert.equal(s.appendAudit({ event: "owner_denied", correlationId: "c", fields: { request: RID, reason: "bad-request_2" } }, NOW).ok, true);
  // loader keeps shape, length and hrat_ checks
  for (const [name, entry, want] of [
    ["hrat in event", { at: NOW, event: "hrat_x", correlationId: "c", fields: {} }, "corrupt"],
    ["hrat in correlation", { at: NOW, event: "owner_approved", correlationId: "x hrat_abc", fields: {} }, "corrupt"],
    ["hrat in field", { at: NOW, event: "owner_approved", correlationId: "c", fields: { request: "hrat_abc" } }, "corrupt"],
    ["long event", { at: NOW, event: "a".repeat(65), correlationId: "c", fields: {} }, "corrupt"],
    ["long field value", { at: NOW, event: "owner_approved", correlationId: "c", fields: { request: "a".repeat(201) } }, "corrupt"],
    ["missing field", { at: NOW, event: "owner_approved", correlationId: "c" }, "corrupt"],
    ["unknown top key", { at: NOW, event: "owner_approved", correlationId: "c", fields: {}, extra: 1 }, "unknown_key"],
  ] as Array<[string, unknown, string]>) {
    const c = fresh();
    putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
    putFile(auditDir(c), AUDIT_FILE, JSON.stringify(entry) + "\n");
    const bad = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
    assert.equal(bad.offReason(), want, name);
  }
});

test("[w114e39fb-b2h] S notes: createRequest stops on write_failed; recordUse backs off after a failed write; flush writes owed state", () => {
  // note 1: stop at the first write_failed tombstone
  const fixture = integs();
  const IID2 = "int_B2345678901234567890_-";
  const cred2 = issueToken({ now: NOW + 1 }).credential;
  const two: IntegrationsFile = {
    ...fixture,
    integrations: [
      fixture.integrations[0]!,
      { ...fixture.integrations[0]!, id: IID2, credentials: [cred2] },
    ],
  };
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(two) + "\n");
  let tombWrites = 0;
  const s = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, maxRequests: 2,
    writePrivate: (dir, base, text, o) => {
      if (base.endsWith(".jsonl")) { tombWrites++; throw new Error("disk full"); }
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(s.createRequest(req({ phase: "closed", outcome: "completed", closedAt: NOW - 10 })).ok, true);
  assert.equal(s.createRequest(req({ id: RID2, key: "d".repeat(64), integration: IID2, phase: "closed", outcome: "completed", closedAt: NOW - 20 })).ok, true);
  const before = tombWrites;
  assert.deepEqual(s.createRequest(req({ id: RID3, key: "e".repeat(64) })), { ok: false, reason: "write_failed" });
  assert.equal(tombWrites - before, 1, "stopped after the first write_failed instead of trying the next closed record");
  assert.ok(s.request(RID) !== undefined && s.request(RID2) !== undefined && s.request(RID3) === undefined);

  // note 2: recordUse does not retry before the interval after a failed write
  const lc = fresh();
  putFile(lc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let luWrites = 0;
  let luFail = true;
  const ls = createAgentStore({
    configDir: lc.configDir, dataDir: lc.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === LAST_USE_FILE) { luWrites++; if (luFail) throw new Error("disk full"); }
      return writePrivateFile(dir, base, text, o);
    },
  });
  const lookup = "a".repeat(16);
  assert.deepEqual(ls.recordUse(lookup, "loopback", NOW), { ok: false, reason: "write_failed" });
  assert.equal(luWrites, 1);
  assert.deepEqual(ls.recordUse(lookup, "proxy", NOW + 1000), { ok: true, wrote: false });
  assert.equal(luWrites, 1, "no second write attempt inside the interval");
  assert.equal(ls.lastUse()[0]!.peer, "proxy");
  luFail = false;
  assert.deepEqual(ls.recordUse(lookup, "proxy", NOW + LAST_USE_WRITE_INTERVAL_MS), { ok: true, wrote: true });
  assert.equal(luWrites, 2);

  // note 3: flush writes the owed state even after a failed restrict
  const fc = fresh();
  putFile(fc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let fail = true;
  const fs = createAgentStore({
    configDir: fc.configDir, dataDir: fc.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(fs.restrictIntegrations({ ...fixture, on: false }, intCounter(fs)), { ok: false, reason: "write_failed" });
  assert.equal(fs.unsaved(), true);
  fail = false;
  assert.equal(fs.flush().ok, true);
  assert.equal(fs.unsaved(), false);
  const fs2 = createAgentStore({ configDir: fc.configDir, dataDir: fc.dataDir, now: () => NOW });
  assert.equal(fs2.integrations()!.on, false);
  // flush also works when another file turned the store off (integrations() is undefined)
  const oc = fresh();
  putFile(oc.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(oc.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, "{");
  let ofail = true;
  const os = createAgentStore({
    configDir: oc.configDir, dataDir: oc.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && ofail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(os.offReason(), "corrupt");
  assert.equal(os.integrations(), undefined);
  assert.deepEqual(os.restrictIntegrations({ ...fixture, on: false }, 0), { ok: false, reason: "write_failed" });
  assert.equal(os.unsaved(), true);
  ofail = false;
  assert.equal(os.flush().ok, true);
  assert.equal(os.unsaved(), false);
  const disk = JSON.parse(readFileSync(join(oc.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.on, false);
});

test("[w114e39fb-b8a] deleteIntegration: only revoked or expired, memory first, disk follows", () => {
  const day = 86_400_000;
  const withState = (i: Partial<IntegrationsFile["integrations"][number]>): IntegrationsFile => {
    const f = integs();
    return { ...f, integrations: [{ ...f.integrations[0]!, ...i }] };
  };
  const writes = (failFirst: boolean) => {
    let fail = failFirst;
    let writes = 0;
    return {
      get calls() { return writes; },
      stop() { fail = false; },
      write: (dir: string, base: string, text: string, o?: { fsyncDir?: boolean }) => {
        if (base === INTEGRATIONS_FILE) { writes++; if (fail) throw new Error("disk full"); }
        return writePrivateFile(dir, base, text, o);
      },
    };
  };

  // active: refused, nothing changes
  const a = storeWith(integs());
  assert.deepEqual(a.store.deleteIntegration(IID, NOW), { ok: false, reason: "stale" });
  assert.deepEqual(a.store.integrations()?.integrations.map((i) => i.id), [IID]);
  assert.equal(a.store.unsaved(), false);

  // missing id / bad id / off store
  assert.deepEqual(a.store.deleteIntegration("int_B2345678901234567890_-", NOW), { ok: false, reason: "not_found" });
  assert.deepEqual(a.store.deleteIntegration("nope", NOW), { ok: false, reason: "not_found" });
  const off = fresh();
  putFile(off.configDir, INTEGRATIONS_FILE, "{");
  const offStore = createAgentStore({ configDir: off.configDir, dataDir: off.dataDir, now: () => NOW });
  assert.deepEqual(offStore.deleteIntegration(IID, NOW), { ok: false, reason: "corrupt" });

  // revoked: deleted in memory and on disk
  const r = storeWith(withState({ revokedAt: NOW - 1000, rev: 2, credentials: [{ ...integs().integrations[0]!.credentials[0]!, revokedAt: NOW - 1000 }] }));
  assert.deepEqual(r.store.deleteIntegration(IID, NOW), { ok: true, foreignChanged: false });
  assert.deepEqual(r.store.integrations()?.integrations, []);
  const rDisk = JSON.parse(readFileSync(join(r.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.deepEqual(rDisk.integrations, []);
  assert.equal(r.store.unsaved(), false);

  // expired via integration end
  const e1 = storeWith(withState({ createdAt: NOW - 10 * day, expiresAt: NOW, credentials: [{ ...integs().integrations[0]!.credentials[0]!, createdAt: NOW - 10 * day, expiresAt: NOW + 20 * day }] }));
  assert.deepEqual(e1.store.deleteIntegration(IID, NOW), { ok: true, foreignChanged: false });
  assert.deepEqual(e1.store.integrations()?.integrations, []);

  // expired via the current token's end (the earlier of the two, as shown by the page)
  const e2 = storeWith(withState({ credentials: [{ ...integs().integrations[0]!.credentials[0]!, createdAt: NOW - 10 * day, expiresAt: NOW }] }));
  assert.deepEqual(e2.store.deleteIntegration(IID, NOW), { ok: true, foreignChanged: false });
  assert.deepEqual(e2.store.integrations()?.integrations, []);

  // one second before expiry: still active, refused
  const e3 = storeWith(withState({ credentials: [{ ...integs().integrations[0]!.credentials[0]!, createdAt: NOW - 10 * day, expiresAt: NOW + 1 }] }));
  assert.deepEqual(e3.store.deleteIntegration(IID, NOW), { ok: false, reason: "stale" });
  assert.deepEqual(e3.store.integrations()?.integrations.map((i) => i.id), [IID]);

  // memory decides when the disk write fails; flush writes the deletion later
  const f = writes(true);
  const c = fresh();
  const fx = withState({ revokedAt: NOW - 1000, rev: 2, credentials: [{ ...integs().integrations[0]!.credentials[0]!, revokedAt: NOW - 1000 }] });
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fx) + "\n");
  const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW, writePrivate: f.write });
  assert.deepEqual(s.deleteIntegration(IID, NOW), { ok: false, reason: "write_failed" });
  assert.deepEqual(s.integrations()?.integrations, [], "memory no longer lists it");
  assert.equal(s.unsaved(), true);
  const diskBefore = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.deepEqual(diskBefore.integrations.map((i) => i.id), [IID]);
  f.stop();
  assert.equal(s.flush().ok, true);
  assert.equal(s.unsaved(), false);
  const diskAfter = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.deepEqual(diskAfter.integrations, []);
  const reload = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.deepEqual(reload.integrations()?.integrations, []);
});

test("[w114e39fb-b8af] formRev: optional on old files, stored per assistant, never goes down", () => {
  const plain = integs();
  const parsed0 = parseIntegrations(plain);
  assert.equal(parsed0.ok, true);
  if (parsed0.ok) assert.equal(parsed0.value.integrations[0]!.formRev, undefined);
  const withRev = {
    ...plain,
    integrations: [{ ...plain.integrations[0]!, formRev: 4 }],
  };
  const parsed = parseIntegrations(withRev);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  if (parsed.ok) assert.equal(parsed.value.integrations[0]!.formRev, 4);
  for (const bad of [-1, 1.5, "4", null]) {
    assert.deepEqual(parseIntegrations({ ...withRev, integrations: [{ ...withRev.integrations[0]!, formRev: bad }] }), { ok: false, reason: "corrupt" });
  }
  const { store } = storeWith(withRev);
  assert.equal(store.integrations()!.integrations[0]!.formRev, 4);
  const put = (formRev: number) => putView(store, { ...store.integrations()!, integrations: [{ ...store.integrations()!.integrations[0]!, formRev }] });
  assert.deepEqual(put(3), { ok: false, reason: "stale" });
  assert.equal(put(5).ok, true);
  assert.equal(store.integrations()!.integrations[0]!.formRev, 5);
  const disk = JSON.parse(readFileSync(join(storeWith(withRev).configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.integrations[0]!.formRev, 4);
});

test("[w114e39fb-b8af] ahead() tells a write that is owed from memory that is ahead of the disk", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  let fail = true;
  const s = createAgentStore({
    configDir: c.configDir, dataDir: c.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.equal(s.ahead(), false);
  // disk-first put: memory unchanged, only an owed write
  assert.deepEqual(putView(s, { ...fixture, on: false }), { ok: false, reason: "write_failed" });
  assert.equal(s.unsaved(), true);
  assert.equal(s.ahead(), false, "memory is still the old value");
  // memory-first revoke: memory is ahead
  assert.deepEqual(s.revokeIntegration(IID, NOW + 100), { ok: false, reason: "write_failed" });
  assert.equal(s.unsaved(), true);
  assert.equal(s.ahead(), true);
  fail = false;
  assert.equal(s.flush().ok, true);
  assert.equal(s.unsaved(), false);
  assert.equal(s.ahead(), false);
});

test("[w114e39fb-b8af] switchState and switchOff work while a request file keeps the store off", () => {
  const fixture = integs();
  const c = fresh();
  putFile(c.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(c.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, "{broken");
  const s = createAgentStore({ configDir: c.configDir, dataDir: c.dataDir, now: () => NOW });
  assert.notEqual(s.offReason(), undefined);
  assert.equal(s.integrations(), undefined);
  assert.equal(s.switchState()?.on, true);
  assert.deepEqual(s.switchOff(), { ok: true, foreignChanged: false });
  assert.equal(s.switchState()?.on, false);
  assert.equal(s.integrations(), undefined, "the store stays hard off");
  const disk = JSON.parse(readFileSync(join(c.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.on, false, "the switch write landed although another file is damaged");
  // a failed switch write keeps memory off, and a retry writes
  const c2 = fresh();
  putFile(c2.configDir, INTEGRATIONS_FILE, JSON.stringify(fixture) + "\n");
  putFile(join(c2.dataDir, AGENT_API_SUBDIR, REQUESTS_SUBDIR), `${RID}.json`, "{broken");
  let fail = true;
  const s2 = createAgentStore({
    configDir: c2.configDir, dataDir: c2.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(s2.switchOff(), { ok: false, reason: "write_failed" });
  assert.equal(s2.switchState()?.on, false, "memory decides");
  fail = false;
  assert.equal(s2.switchOff().ok, true);
  assert.equal(s2.switchState()?.on, false);
  // unreadable integrations.json: no switch facts, switchOff fails
  const c3 = fresh();
  putFile(c3.configDir, INTEGRATIONS_FILE, "{not json");
  const s3 = createAgentStore({ configDir: c3.configDir, dataDir: c3.dataDir, now: () => NOW });
  assert.equal(s3.switchState(), undefined);
  assert.deepEqual(s3.switchOff(), { ok: false, reason: "corrupt" });
});
