// [lc94-p7w] Template service: built-ins trusted only after checkTeamTrust, personal store always
// works, templates.state has no texts, save/delete op binding and audits only id+result, subscribers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { createTemplateService, type TemplateCatalogRole } from "./templateservice.ts";
import { templatesFileFor } from "./templatestore.ts";
import { parseTemplatesState, type TemplatesState } from "../shared/templates.ts";

const UID = process.getuid?.() ?? 0;
const until = async (fn: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 3000;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "frontend", base: "frontend", label: "Frontend developer", name: "Ada", avatar: "ada",
  persona: "frontend-developer", modelOf: "frontend", access: "write", description: "Builds the interface", ...over,
});
const persona = "# Identity\nYou build the interface.\n";
const TPL = {
  name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "SECRET ROLE TEXT", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write",
} as const;

const mkSetup = (over: { file?: unknown; persona?: string; missing?: "script" | "lib" } = {}): string => {
  const dir = tmpDir("hw-tplsvc-setup-");
  mkdirSync(join(dir, "lib"), { mode: 0o700 });
  mkdirSync(join(dir, "templates"), { mode: 0o700 });
  mkdirSync(join(dir, "personas"), { mode: 0o700 });
  if (over.missing !== "script") writeFileSync(join(dir, "herdr-team-full.sh"), "#!/bin/sh\n", { mode: 0o600 });
  if (over.missing !== "lib") writeFileSync(join(dir, "lib", "herdr-team-lib.sh"), "# lib\n", { mode: 0o600 });
  writeFileSync(join(dir, "specialists.json"), JSON.stringify(over.file ?? { v: 1, specialists: [entry()] }), { mode: 0o600 });
  writeFileSync(join(dir, "personas", "frontend-developer.md"), over.persona ?? `---\nname: frontend-developer\n---\n\n${persona}`, { mode: 0o600 });
  return dir;
};

const mk = (opts: { setup?: string | false; catalog?: TemplateCatalogRole[] | null; seed?: boolean } = {}) => {
  const root = tmpDir("hw-tplsvc-");
  const file = join(root, "data", "templates.json");
  const logs: Array<{ event: string; fields: Record<string, string | number> }> = [];
  let t = 1000;
  const rd = { t, n: 0, get: () => t, tick: (n = 0) => { t += n; } };
  const service = createTemplateService({
    file,
    cfg: { teamSetupDir: opts.setup === false ? undefined : (opts.setup ?? mkSetup()), sessionPath: "" },
    catalog: async () => opts.catalog === undefined ? [{ key: "frontend", model: "claude-bridge/claude-sonnet-5-6", thinking: "high" }] : opts.catalog,
    uid: UID,
    now: () => { rd.tick(0); return rd.t; },
    rand: () => `t${(++rd.n).toString(16).padStart(8, "0")}`,
    audit: { log: (event, fields) => logs.push({ event, fields: fields ?? {} }) },
  });
  return { root, file, logs, rd, service };
};

test("[lc94-p7w] trusted built-ins are listed without text, with catalogue model/thinking", async () => {
  const f = mk();
  const got = await f.service.state();
  assert.deepEqual(parseTemplatesState(got), got);
  assert.equal(got.builtins.length, 1);
  assert.equal(got.builtins[0]!.id, "frontend");
  assert.equal(got.builtins[0]!.role, "Frontend developer");
  assert.equal(got.builtins[0]!.model, "claude-bridge/claude-sonnet-5-6");
  assert.equal(got.builtins[0]!.thinking, "high");
  assert.equal("text" in got.builtins[0]!, false);
  assert.equal("builtinsWhy" in got, false);
  assert.deepEqual(got.personal, []);
  const txt = await f.service.text("frontend");
  assert.deepEqual(txt, { ok: true, text: persona.trim() });
});

test("[lc94-p7w] r1 #5: readSpecialists is not used unless checkTeamTrust passed; reason is fixed, personal still works", async () => {
  const bad = mk({ setup: mkSetup({ missing: "script" }) });
  const s = await bad.service.state();
  assert.deepEqual(s.builtins, []);
  assert.equal(s.builtinsWhy, "script");
  assert.deepEqual(await bad.service.text("frontend"), { ok: false, code: "off" }); // [lc94-p5b C] unavailable built-ins answer off
  // personal templates still work while built-ins are untrusted
  const saved = bad.service.save({ op: "0123456789abcdef", template: TPL });
  assert.equal(saved.ok, true);
  assert.equal((await bad.service.state()).personal.length, 1);
  assert.deepEqual(await bad.service.text(saved.id!), { ok: true, text: TPL.text });
  // symlinked teamSetupDir is refused with dir, even though readSpecialists on the target would find entries
  const real = mkSetup();
  const root = tmpDir("hw-tplsvc-link-");
  const link = join(root, "team");
  symlinkSync(real, link);
  const linked = mk({ setup: link });
  const ls = await linked.service.state();
  assert.deepEqual(ls.builtins, []);
  assert.equal(ls.builtinsWhy, "dir");
  // no teamSetupDir = off
  const off = mk({ setup: false });
  const os = await off.service.state();
  assert.deepEqual(os.builtins, []);
  assert.equal(os.builtinsWhy, "off");
});

test("[lc94-p7w] subscribe sends initial state and every save/delete change; unsubscribe stops pushes", async () => {
  const f = mk();
  const frames: TemplatesState[] = [];
  const off = f.service.subscribe((s) => frames.push(s));
  await until(() => frames.length === 1, "initial state");
  assert.equal(frames[0]!.personal.length, 0);
  const saved = f.service.save({ op: "0123456789abcdef", template: TPL });
  await until(() => frames.length === 2, "push after save");
  assert.equal(frames[1]!.personal[0]!.id, saved.id);
  assert.equal("text" in frames[1]!.personal[0]!, false);
  const del = f.service.delete({ id: saved.id!, rev: saved.rev! });
  assert.deepEqual(del, { id: saved.id, ok: true });
  await until(() => frames.length === 3, "push after delete");
  assert.deepEqual(frames[2]!.personal, []);
  off();
  f.service.save({ op: "fedcba9876543210", template: TPL });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(frames.length, 3);
});

test("[lc94-p7w] save: create/update/rev conflict/gone/full, op bound to type+body, replay returns same result", async () => {
  const f = mk({ setup: false });
  const op = "0123456789abcdef";
  const r1 = f.service.save({ op, template: TPL });
  assert.deepEqual(r1, { op, ok: true, id: "t00000001", rev: 1 });
  assert.deepEqual(f.service.save({ op, template: TPL }), r1, "same op + body replay returns same created id");
  assert.equal((await f.service.state()).personal.length, 1, "no duplicate created");
  assert.deepEqual(f.service.save({ op, template: { ...TPL, name: "Other" } }), { op, ok: false, code: "changed" });
  const r2 = f.service.save({ op: "1111111111111111", id: r1.id, rev: 1, template: { ...TPL, text: "NEW TEXT" } });
  assert.deepEqual(r2, { op: "1111111111111111", ok: true, id: r1.id, rev: 2 });
  assert.deepEqual(f.service.save({ op: "2222222222222222", id: r1.id, rev: 1, template: TPL }), { op: "2222222222222222", ok: false, id: r1.id, code: "changed" });
  assert.deepEqual(f.service.save({ op: "3333333333333333", id: "missing", rev: 1, template: TPL }), { op: "3333333333333333", ok: false, id: "missing", code: "gone" });
  assert.deepEqual(f.service.save({ op: "4444444444444444", template: { ...TPL, text: "" } }), { op: "4444444444444444", ok: false, code: "bad" });
  assert.deepEqual(await f.service.text(r1.id!), { ok: true, text: "NEW TEXT" });
  // corrupt file is never overwritten; result is corrupt
  writeFileSync(f.file, "{", { mode: 0o600 });
  assert.deepEqual(f.service.save({ op: "5555555555555555", template: TPL }), { op: "5555555555555555", ok: false, code: "corrupt" });
  assert.equal((await f.service.state()).personalWhy, "corrupt");
});

test("[lc94-p7w] delete: ok, changed, gone; audit carries id and result only, never name or text", async () => {
  const f = mk();
  const saved = f.service.save({ op: "0123456789abcdef", template: TPL });
  assert.deepEqual(f.service.delete({ id: saved.id!, rev: 99 }), { id: saved.id, ok: false, code: "changed" });
  assert.deepEqual(f.service.delete({ id: "missing", rev: 1 }), { id: "missing", ok: false, code: "gone" });
  assert.deepEqual(f.service.delete({ id: saved.id!, rev: 1 }), { id: saved.id, ok: true });
  assert.deepEqual(f.service.delete({ id: saved.id!, rev: 1 }), { id: saved.id, ok: false, code: "gone" });
  const lines = JSON.stringify(f.logs);
  assert.equal(lines.includes("Shop builder"), false);
  assert.equal(lines.includes("SECRET ROLE TEXT"), false);
  assert.equal(lines.includes("Backend developer"), false);
  const saveLine = f.logs.find((l) => l.event === "template_save" && l.fields.id === saved.id);
  assert.deepEqual(saveLine?.fields, { id: saved.id, result: "ok" });
  const delLine = f.logs.find((l) => l.event === "template_delete" && l.fields.id === saved.id && l.fields.result === "ok");
  assert.ok(delLine);
});

test("[lc94-p7w] templatesFileFor derives the data-root templates.json from home", () => {
  const home = tmpDir("hw-tplsvc-home-");
  assert.equal(templatesFileFor(home), join(realpathSync(home), ".local", "share", "herdr-webui", "templates.json"));
  assert.equal(dirname(templatesFileFor(home)).endsWith("herdr-webui"), true);
});


test("[lc94-p5b C] trusted but zero built-ins = builtinsWhy list; unknown built-in text answers off", async () => {
  const f = mk({ setup: mkSetup({ file: { v: 1, specialists: [] } }) });
  const st = await f.service.state();
  assert.deepEqual(st.builtins, []);
  assert.equal(st.builtinsWhy, "list");
  assert.deepEqual(await f.service.text("frontend"), { ok: false, code: "off" });
  assert.equal(parseTemplatesState(st) !== null, true);
});

test("[lc94-p5b D] text() serves a personal template without waiting for the model catalogue", async () => {
  const root = tmpDir("hw-tplsvc-d-");
  const file = join(root, "data", "templates.json");
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const service = createTemplateService({
    file,
    cfg: { teamSetupDir: mkSetup(), sessionPath: "" },
    catalog: async () => { await hold; return []; },
    uid: UID,
    now: () => 1000,
    rand: () => "t00000001",
    audit: { log: () => {} } as unknown as import("./audit.ts").Audit,
  });
  const saved = service.save({ op: "0123456789abcdef", template: TPL });
  assert.equal(saved.ok, true);
  const r = await Promise.race([
    service.text(saved.id!),
    new Promise<null>((res) => setTimeout(() => res(null), 100)),
  ]);
  assert.deepEqual(r, { ok: true, text: TPL.text });
  release();
  await new Promise((res) => setTimeout(res, 20));
});

test("[lc94-p5b A] rapid saves coalesce pushes and the final state has every template", async () => {
  const f = mk();
  const frames: TemplatesState[] = [];
  const off = f.service.subscribe((s) => frames.push(s));
  await until(() => frames.length === 1, "initial");
  const r1 = f.service.save({ op: "1111111111111111", template: { ...TPL, name: "One" } });
  const r2 = f.service.save({ op: "2222222222222222", template: { ...TPL, name: "Two" } });
  assert.equal(r1.ok && r2.ok, true);
  await until(() => frames.at(-1)!.personal.length === 2, "final pushed state");
  assert.ok(frames.length <= 4, "no unbounded push per save");
  off();
});
