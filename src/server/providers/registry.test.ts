// [lc130-p2a] Relay's own record providers.json: strict, 0600, no secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProviderRegistry, emptyProvidersRecord, parseProvidersRecord, type EndpointRecord } from "./registry.ts";

const tmp = (): string => mkdtempSync(join(tmpdir(), "providers-reg-"));
const entry = (over: Partial<EndpointRecord> = {}): EndpointRecord => ({
  id: "relay-lab-0123abcd", origin: "http://127.0.0.1:1234", savedUrl: "http://127.0.0.1:1234/v1", label: "Lab",
  address: "this_computer", at: 1_700_000_000_000, ...over,
});

test("[lc130-p2a] registry: missing file is empty; write is 0600, strict and contains no secret", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reg = createProviderRegistry({ configDir: dir });
  const r0 = reg.read();
  assert.deepEqual(r0, { ok: true, record: emptyProvidersRecord(), existed: false });
  const rec = { ...r0.record, endpoints: { [entry().id]: entry() } };
  assert.equal(reg.write(rec), true);
  const file = join(dir, "providers.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, "utf8");
  assert.equal(text.includes("sk-"), false);
  const r1 = reg.read();
  assert.equal(r1.ok && r1.existed, true);
  assert.equal(r1.ok && r1.record.endpoints[entry().id]?.label, "Lab");
  assert.deepEqual(parseProvidersRecord(text), rec);
  // unknown keys, bad ids, bad URL, bad marks and wrong modes refuse
  assert.equal(parseProvidersRecord(JSON.stringify({ ...rec, extra: 1 })), undefined);
  assert.equal(parseProvidersRecord(JSON.stringify({ ...rec, endpoints: { x: { ...entry(), id: "openai" } } })), undefined);
  assert.equal(parseProvidersRecord(JSON.stringify({ ...rec, endpoints: { [entry().id]: { ...entry(), origin: "ftp://x" } } })), undefined);
  assert.equal(parseProvidersRecord(JSON.stringify({ ...rec, endpoints: { [entry().id]: { ...entry(), reply: { model: "a/b", word: "ok", at: 1, ms: 1, extra: 1 } } } })), undefined);
  chmodSync(file, 0o644);
  assert.deepEqual(reg.read(), { ok: false });
});

test("[lc130-p2a] registry: same origin finds its id for ever; a new origin never reuses another id", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reg = createProviderRegistry({ configDir: dir });
  const rec = { ...emptyProvidersRecord(), endpoints: { [entry().id]: entry() } };
  assert.equal(reg.byOrigin(rec, "http://127.0.0.1:1234")?.id, entry().id);
  assert.equal(reg.byOrigin(rec, "http://127.0.0.1:1235"), undefined);
  assert.equal(reg.byOrigin(rec, "https://127.0.0.1:1234"), undefined);
  const added = reg.upsert(rec, entry({ id: "relay-lab-aaaaaaaa", origin: "http://127.0.0.1:1235", savedUrl: "http://127.0.0.1:1235/v1" }));
  assert.deepEqual(Object.keys(added.endpoints).sort(), ["relay-lab-0123abcd", "relay-lab-aaaaaaaa"]);
  // updating the same id keeps keySavedAt/marks unless overwritten
  const marked = { ...rec, endpoints: { [entry().id]: { ...entry(), keySavedAt: 5, reply: { model: "a/b", word: "ok" as const, at: 6 } } } };
  const updated = reg.upsert(marked, entry({ label: "Renamed" }));
  assert.equal(updated.endpoints[entry().id]?.label, "Renamed");
  assert.equal(updated.endpoints[entry().id]?.keySavedAt, 5);
  assert.equal(updated.endpoints[entry().id]?.reply?.word, "ok");
});
