// [lc130-p2a] models.json safe writer (M13/M14/M15): own block only, byte-preserved others,
// atomic 0600, backup, conflicts, obstacles and rollback. Temp homes only; sentinels never in previews.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EndpointForm } from "../../shared/providers.ts";
import { applyModelsPlan, commitModelsWrite, modelsPath, planModels, planModelsRemove, readModelsSnapshot, rollbackModelsWrite } from "./modelsfile.ts";

const FORM: EndpointForm = { label: "Lab", url: "http://127.0.0.1:1234/v1", api: "openai-completions", needsKey: false, model: "llama-3.1:8b", contextWindow: 32768 };
const ID = "relay-lab-0123abcd";
const SAVED = "http://127.0.0.1:1234/v1";
const home = (): string => { const h = mkdtempSync(join(tmpdir(), "modelsfile-")); mkdirSync(join(h, ".pi"), { recursive: true, mode: 0o700 }); mkdirSync(join(h, ".pi", "agent"), { recursive: true, mode: 0o700 }); return h; };
const writeModels = (h: string, text: string, mode = 0o600): string => { const p = modelsPath(h); writeFileSync(p, text, { mode }); chmodSync(p, mode); return p; };
const OTHER_RAW = `"other": { "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "sk-SENTINEL-lc130-other", "headers": { "X-Keep": "keep-me" }, "unknownField": { "z": [1, 2] } }`;

test("[lc130-p2a] preview writes nothing; missing file gets a private 0600 models.json with our block only", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  const plan = planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED });
  assert.equal(existsSync(modelsPath(h)), false);
  assert.equal(existsSync(join(h, ".local")), false);
  assert.equal(plan.snapshot.exists, false);
  assert.equal(plan.baseHash, "missing");
  assert.equal(plan.obstacle, undefined);
  assert.equal(plan.othersUnchanged, 0);
  const shown = JSON.parse(`{${plan.block}}`) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(shown), [ID]);
  assert.deepEqual(shown[ID], { name: "Lab", baseUrl: SAVED, api: "openai-completions", apiKey: "relay-local", models: [{ id: "llama-3.1:8b", name: "llama-3.1:8b", contextWindow: 32768 }] });
  const w = applyModelsPlan(h, plan);
  assert.equal(w.ok && w.changed, true);
  const st = statSync(modelsPath(h));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(statSync(join(h, ".pi", "agent")).mode & 0o077, 0);
  const parsed = JSON.parse(readFileSync(modelsPath(h), "utf8")) as { providers: Record<string, unknown> };
  assert.deepEqual(parsed.providers[ID], shown[ID]);
  if (w.ok && w.rollback !== undefined) {
    assert.equal(Object.hasOwn(w.rollback, "backupFile"), false, "no backup file is written");
    commitModelsWrite(w.rollback);
  }
  assert.deepEqual(planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED }).snapshot.exists, true);
});

test("[lc130-p2a] keys needed -> no dummy apiKey; keySavedAt-like no secret ever enters the block", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  const plan = planModels({ home: h, id: ID, form: { ...FORM, needsKey: true }, savedUrl: "https://lab.example.com/v1" });
  const cfg = (JSON.parse(`{${plan.block}}`) as Record<string, Record<string, unknown>>)[ID]!;
  assert.equal(Object.hasOwn(cfg, "apiKey"), false);
  assert.equal(JSON.stringify(cfg).includes("$"), false);
  assert.equal(JSON.stringify(cfg).startsWith("!"), false);
});

test("[lc130-p2a] M14/M15 existing file: other providers byte-identical, unknown fields kept, run twice changes nothing, only our id updated", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  const raw = `{\n  "$schema": "https://pi.dev/schemas/models.schema.json",\n  "providers": {\n    ${OTHER_RAW}\n  },\n  "unknownTop": { "a": true }\n}\n`;
  writeModels(h, raw);
  const plan = planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED });
  assert.equal(plan.obstacle, undefined);
  assert.equal(plan.othersUnchanged, 1);
  assert.equal(plan.block.includes("sk-SENTINEL"), false, "M15: another provider's key never appears in the preview");
  const w = applyModelsPlan(h, plan);
  assert.equal(w.ok && w.changed, true);
  const after1 = readFileSync(modelsPath(h), "utf8");
  assert.ok(after1.includes(OTHER_RAW), "the other provider's bytes are unchanged");
  assert.ok(after1.includes(`"unknownTop": { "a": true }`));
  const p1 = JSON.parse(after1) as { providers: Record<string, Record<string, unknown>> };
  assert.deepEqual(p1.providers[ID], (JSON.parse(`{${plan.block}}`) as Record<string, Record<string, unknown>>)[ID]);
  assert.deepEqual(p1.providers.other, JSON.parse(`{${OTHER_RAW}}`).other);
  if (w.ok && w.rollback !== undefined) commitModelsWrite(w.rollback);
  // same preview plan cannot be applied again after the file changed
  const conflict = applyModelsPlan(h, plan);
  assert.deepEqual(conflict, { ok: false, code: "changed" });
  // a fresh preview of the same form is a no-op write: bytes and mode stay, no backup
  const before = readFileSync(modelsPath(h));
  const plan2 = planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED });
  assert.equal(plan2.unchanged, true);
  assert.equal(plan2.othersUnchanged, 1);
  const w2 = applyModelsPlan(h, plan2);
  assert.deepEqual(w2, { ok: true, changed: false });
  assert.deepEqual(readFileSync(modelsPath(h)), before);
  assert.equal(statSync(modelsPath(h)).mode & 0o777, 0o600);
  // update only our block
  const plan3 = planModels({ home: h, id: ID, form: { ...FORM, label: "Lab Two", model: "qwen2.5:7b" }, savedUrl: SAVED });
  assert.equal(plan3.othersUnchanged, 1);
  const w3 = applyModelsPlan(h, plan3);
  assert.equal(w3.ok && w3.changed, true);
  if (w3.ok && w3.rollback !== undefined) commitModelsWrite(w3.rollback);
  const after3 = readFileSync(modelsPath(h), "utf8");
  assert.ok(after3.includes(OTHER_RAW), "the other provider's bytes stay identical on update");
  const p3 = JSON.parse(after3) as { providers: Record<string, Record<string, unknown>> };
  assert.equal(p3.providers[ID]!.name, "Lab Two");
  assert.deepEqual((p3.providers[ID]!.models as Array<Record<string, unknown>>).map((m) => m.id), ["llama-3.1:8b", "qwen2.5:7b"], "the new model is added beside the existing one");
});

test("[lc130-p2a] M14 obstacles: comments, invalid JSON, symlink and loose mode change nothing and still show our block", (t) => {
  const cases: Array<{ obstacle: string; setup: (h: string) => void; raw?: string; mode?: number }> = [
    {
      obstacle: "comments",
      setup: (h) => writeModels(h, `{\n  // local server\n  "providers": { ${OTHER_RAW} }\n}\n`),
    },
    { obstacle: "invalid", setup: (h) => writeModels(h, "{ not json\n") },
    {
      obstacle: "symlink",
      setup: (h) => {
        const target = join(h, "elsewhere.json");
        writeFileSync(target, `{"providers":{}}\n`, { mode: 0o600 });
        symlinkSync(target, modelsPath(h));
      },
    },
    { obstacle: "mode", setup: (h) => writeModels(h, `{"providers":{}}\n`, 0o644), mode: 0o644 },
  ];
  for (const c of cases) {
    const h = home();
    t.after(() => rmSync(h, { recursive: true, force: true }));
    c.setup(h);
    const path = modelsPath(h);
    const before = c.obstacle === "symlink" ? readlinkSync(path) : readFileSync(path);
    const plan = planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED });
    assert.equal(plan.obstacle, c.obstacle, c.obstacle);
    assert.ok(plan.block.includes(ID), "the block to paste is shown");
    assert.equal(plan.block.includes("sk-SENTINEL"), false);
    const planByteBefore = c.obstacle === "symlink" ? readlinkSync(path) : readFileSync(path);
    assert.deepEqual(planByteBefore, before, "preview wrote nothing");
    const w = applyModelsPlan(h, plan);
    assert.deepEqual(w, { ok: false, code: "obstacle" }, c.obstacle);
    if (c.obstacle === "symlink") {
      assert.equal(lstatSync(path).isSymbolicLink(), true);
      assert.equal(readlinkSync(path), before);
    } else {
      assert.deepEqual(readFileSync(path), before);
      if (c.mode !== undefined) assert.equal(statSync(path).mode & 0o777, c.mode);
    }
  }
});

test("[lc130-p2a] M14 backup and rollback: restore only while the file is still ours; deleted after success", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  const raw = `{\n  "providers": {\n    ${OTHER_RAW}\n  }\n}\n`;
  writeModels(h, raw);
  const plan = planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED });
  const w = applyModelsPlan(h, plan);
  assert.equal(w.ok && w.changed, true);
  if (!w.ok || w.rollback === undefined) return;
  assert.equal(Object.hasOwn(w.rollback, "backupFile"), false, "P2-1: no copy of models.json is written to /tmp");
  assert.equal(Object.hasOwn(w.rollback, "backupDir"), false);
  assert.deepEqual(rollbackModelsWrite(w.rollback), { restored: true });
  assert.equal(readFileSync(modelsPath(h), "utf8"), raw);
  assert.equal(statSync(modelsPath(h)).mode & 0o777, 0o600);

  // a missing file rollback removes it again
  const h2 = home();
  t.after(() => rmSync(h2, { recursive: true, force: true }));
  const w2 = applyModelsPlan(h2, planModels({ home: h2, id: ID, form: FORM, savedUrl: SAVED }));
  assert.equal(w2.ok && w2.changed, true);
  if (w2.ok && w2.rollback !== undefined) {
    assert.deepEqual(rollbackModelsWrite(w2.rollback), { restored: true });
    assert.equal(existsSync(modelsPath(h2)), false);
  }

  // someone edited the file in between: never overwrite their edit
  const h3 = home();
  t.after(() => rmSync(h3, { recursive: true, force: true }));
  writeModels(h3, raw);
  const w3 = applyModelsPlan(h3, planModels({ home: h3, id: ID, form: FORM, savedUrl: SAVED }));
  assert.equal(w3.ok && w3.changed, true);
  if (w3.ok && w3.rollback !== undefined) {
    const external = `{"providers":{"someone-else":{"baseUrl":"http://127.0.0.1:9/v1"}}}\n`;
    writeFileSync(modelsPath(h3), external, { mode: 0o600 });
    assert.deepEqual(rollbackModelsWrite(w3.rollback), { restored: false });
    assert.equal(readFileSync(modelsPath(h3), "utf8"), external);
  }
});

test("[lc130-p2a] models.json with no providers property and empty providers both accept our block", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  writeModels(h, `{\n  "$schema": "x",\n  "otherTop": 1\n}\n`);
  const w = applyModelsPlan(h, planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED }));
  assert.equal(w.ok && w.changed, true);
  if (w.ok && w.rollback !== undefined) commitModelsWrite(w.rollback);
  const text = readFileSync(modelsPath(h), "utf8");
  assert.ok(text.includes(`"otherTop": 1`), "other top-level bytes kept");
  assert.ok(text.includes(`"${ID}"`));

  writeModels(h, `{"providers":{}}\n`);
  const w2 = applyModelsPlan(h, planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED }));
  assert.equal(w2.ok && w2.changed, true);
  if (w2.ok && w2.rollback !== undefined) commitModelsWrite(w2.rollback);
  assert.equal((JSON.parse(readFileSync(modelsPath(h), "utf8")) as { providers: Record<string, unknown> }).providers[ID] !== undefined, true);
  const snap = readModelsSnapshot(h);
  assert.equal(snap.obstacle, undefined);
});


test("[lc130-s2 P1-1] a second model keeps the first; update only the same id; a block field Relay does not write is refused", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  const w1 = applyModelsPlan(h, planModels({ home: h, id: ID, form: FORM, savedUrl: SAVED }));
  assert.equal(w1.ok && w1.changed, true);
  if (w1.ok && w1.rollback !== undefined) commitModelsWrite(w1.rollback);
  const formB = { ...FORM, model: "qwen2.5:7b", contextWindow: 65536 };
  const pB = planModels({ home: h, id: ID, form: formB, savedUrl: SAVED });
  assert.equal(pB.refused, undefined);
  const w2 = applyModelsPlan(h, pB);
  assert.equal(w2.ok && w2.changed, true);
  if (w2.ok && w2.rollback !== undefined) commitModelsWrite(w2.rollback);
  const afterB = readFileSync(modelsPath(h), "utf8");
  const blockB = (JSON.parse(afterB) as { providers: Record<string, Record<string, unknown>> }).providers[ID]!;
  assert.deepEqual((blockB.models as Array<Record<string, unknown>>).map((m) => m.id), ["llama-3.1:8b", "qwen2.5:7b"], "both models stay in the block");
  // updating model A changes only A; B and the order stay
  const pA = planModels({ home: h, id: ID, form: { ...FORM, label: "Lab Renamed", contextWindow: 4096 }, savedUrl: SAVED });
  const w3 = applyModelsPlan(h, pA);
  assert.equal(w3.ok && w3.changed, true);
  if (w3.ok && w3.rollback !== undefined) commitModelsWrite(w3.rollback);
  const blockA = (JSON.parse(readFileSync(modelsPath(h), "utf8")) as { providers: Record<string, Record<string, unknown>> }).providers[ID]!;
  assert.equal(blockA.name, "Lab Renamed");
  assert.deepEqual((blockA.models as Array<Record<string, unknown>>).map((m) => [m.id, m.contextWindow]), [
    ["llama-3.1:8b", 4096], ["qwen2.5:7b", 65536],
  ]);
  // re-planning the same form is a no-op even with several models
  const same = planModels({ home: h, id: ID, form: { ...FORM, label: "Lab Renamed", contextWindow: 4096 }, savedUrl: SAVED });
  assert.equal(same.unchanged, true);
  assert.equal(same.refused, undefined);

  // a block field Relay does not write (headers) or a secret apiKey is refused, never overwritten
  for (const extra of [{ headers: { "X-User": "keep" } }, { apiKey: "sk-SENTINEL-user-key" }]) {
    const h2 = home();
    t.after(() => rmSync(h2, { recursive: true, force: true }));
    const userBlock = { name: "Lab", baseUrl: SAVED, api: "openai-completions", apiKey: "relay-local", models: [{ id: "llama-3.1:8b", name: "llama-3.1:8b", contextWindow: 32768 }], ...extra };
    const raw = `{\n  "providers": {\n    "other": { "apiKey": "sk-SENTINEL-lc130-other" },\n    "${ID}": ${JSON.stringify(userBlock)}\n  }\n}\n`;
    writeModels(h2, raw);
    const p = planModels({ home: h2, id: ID, form: { ...FORM, model: "qwen2.5:7b" }, savedUrl: SAVED });
    assert.equal(p.refused, "fields", JSON.stringify(extra));
    assert.equal(readFileSync(modelsPath(h2), "utf8"), raw);
    assert.deepEqual(applyModelsPlan(h2, p), { ok: false, code: "obstacle" });
    assert.equal(readFileSync(modelsPath(h2), "utf8"), raw);
  }
});

test("[lc130-p2b] detach writer removes only our provider and keeps every other byte; rollback restores exactly", (t) => {
  const home = mkdtempSync(join(tmpdir(), "models-rm-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
  const other = `{ "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "sk-SENTINEL-lc130-other", "headers": { "X-Keep": "1" } }`;
  const raw = `{\n  "providers": {\n    "alpha": ${other},\n    "${ID}": { "name": "Lab", "baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions", "apiKey": "relay-local", "models": [{ "id": "a", "name": "a", "contextWindow": 100000 }, { "id": "b", "name": "b", "contextWindow": 100000 }] },\n    "zeta": { "baseUrl": "https://z.example.com/v1", "models": [] }\n  },\n  "unknownTop": [1, 2]\n}\n`;
  writeFileSync(modelsPath(home), raw, { mode: 0o600 });
  chmodSync(modelsPath(home), 0o600);
  const plan = planModelsRemove({ home, id: ID });
  assert.equal(plan.exists, true);
  assert.equal(plan.obstacle, undefined);
  const after = plan.nextContent!;
  assert.ok(after.includes(`"alpha": ${other}`), "other provider bytes identical");
  assert.ok(after.includes(`"zeta": { "baseUrl": "https://z.example.com/v1", "models": [] }`), "later provider bytes identical");
  assert.ok(after.includes(`"unknownTop": [1, 2]`));
  assert.equal(after.includes(ID), false);
  const j = JSON.parse(after) as { providers: Record<string, unknown> };
  assert.deepEqual(Object.keys(j.providers), ["alpha", "zeta"]);
  const w = applyModelsPlan(home, plan);
  assert.equal(w.ok, true);
  if (!w.ok || !w.changed) return assert.fail("expected changed");
  assert.equal(readFileSync(modelsPath(home), "utf8"), after);
  assert.equal(rollbackModelsWrite(w.rollback!).restored, true);
  assert.equal(readFileSync(modelsPath(home), "utf8"), raw);
  // only provider: providers becomes empty object; absent id is unchanged; comments are an obstacle
  const only = `{"providers":{"${ID}":{"x":1}},"k":2}\n`;
  writeFileSync(modelsPath(home), only, { mode: 0o600 });
  const op = planModelsRemove({ home, id: ID });
  assert.deepEqual(JSON.parse(op.nextContent!), { providers: {}, k: 2 });
  assert.equal(planModelsRemove({ home, id: "relay-missing-00000000" }).unchanged, true);
  writeFileSync(modelsPath(home), `{ // c\n "providers": { "${ID}": {} } }\n`, { mode: 0o600 });
  assert.equal(planModelsRemove({ home, id: ID }).obstacle, "comments");
});

test("[lc130-p2d] planModelsRemove: a comments file whose JSON parses but lacks our block is nothing to remove; a failed parse stays an obstacle", (t) => {
  const h = home();
  t.after(() => rmSync(h, { recursive: true, force: true }));
  writeModels(h, `{\n  // note\n  "providers": { "other": { "baseUrl": "http://127.0.0.1:9/v1", "models": [] } }\n}\n`);
  const none = planModelsRemove({ home: h, id: ID });
  assert.equal(none.exists, false);
  assert.equal(none.obstacle, undefined, "parsed comments without our block: nothing to remove");
  assert.equal(none.unchanged, true);
  writeModels(h, `{\n  // note\n  not json\n`);
  const broken = planModelsRemove({ home: h, id: ID });
  assert.equal(broken.obstacle, "comments", "a failed parse cannot prove our block is absent");
});

test("[lc130-p2c] the real preview block pasted inside providers after another provider parses as JSON", () => {
  const plan = planModels({ home: "/nonexistent-temp-home", id: ID, form: FORM, savedUrl: SAVED });
  const pasted = `{ "providers": { "other": { "baseUrl": "http://127.0.0.1:9/v1", "models": [] }, ${plan.block} } }`;
  const j = JSON.parse(pasted) as { providers: Record<string, Record<string, unknown>> };
  assert.equal(j.providers.other!.baseUrl, "http://127.0.0.1:9/v1");
  assert.deepEqual(j.providers[ID], JSON.parse(`{${plan.block}}`)[ID]);
  assert.doesNotMatch(plan.block.trim(), /^\{/, "no outer braces: the entry itself is what gets pasted");
});
