// [lc94-p7] Built-in specialists: trusted read of team-setup/specialists.json and
// team-setup/personas/<persona>.md, front matter cut, model/thinking resolved from the
// script catalogue map. Bad entries are dropped; never throws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./testtmp.ts";
import { readSpecialists } from "./specialists.ts";

const UID = process.getuid?.() ?? 0;
const REPO_TEAM = fileURLToPath(new URL("../../team-setup", import.meta.url));
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "frontend", base: "frontend", label: "Frontend developer", name: "Ada", avatar: "ada",
  persona: "frontend-developer", modelOf: "frontend", access: "write", description: "Builds the interface", ...over,
});
const persona = (body = "# Identity\nYou build the interface.\n") => `---\nname: frontend-developer\ndescription: test\ntools: read\n---\n\n${body}`;
const models = { frontend: { model: "claude-bridge/claude-sonnet-5-6", thinking: "high" as const }, backend: { model: "ollama-cloud/deepseek-v4.1-flash", thinking: "medium" as const } };

const mk = (spec?: { file?: unknown; personas?: Record<string, string>; content?: string }): string => {
  const dir = tmpDir("hw-specialists-");
  mkdirSync(join(dir, "personas"), { mode: 0o700 });
  const file = spec?.file ?? { v: 1, specialists: [entry()] };
  writeFileSync(join(dir, "specialists.json"), spec?.content ?? JSON.stringify(file), { mode: 0o600 });
  const personas = spec?.personas ?? { "frontend-developer": persona() };
  for (const [name, text] of Object.entries(personas)) writeFileSync(join(dir, "personas", `${name}.md`), text, { mode: 0o600 });
  return dir;
};

const copyRepo = (): string => {
  const dir = tmpDir("hw-specialists-repo-");
  mkdirSync(join(dir, "personas"), { mode: 0o700 });
  writeFileSync(join(dir, "specialists.json"), readFileSync(join(REPO_TEAM, "specialists.json")), { mode: 0o600 });
  for (const n of readdirSync(join(REPO_TEAM, "personas"))) {
    if (n.endsWith(".md")) writeFileSync(join(dir, "personas", n), readFileSync(join(REPO_TEAM, "personas", n)), { mode: 0o600 });
  }
  return dir;
};

test("lc94-p7 the repository catalogue: 15 specialists with personas, front matter cut, models resolved", () => {
  const r = readSpecialists({ dir: copyRepo(), uid: UID, models });
  assert.equal(r.length, 15);
  const ids = r.map((x) => x.id);
  assert.deepEqual(ids, ["frontend", "backend", "fullstack", "architect", "tester", "reviewer", "secrev", "debugger", "planner", "explorer", "senior", "devops", "uiux", "docs", "researcher"]);
  const front = r[0]!;
  assert.equal(front.base, "frontend");
  assert.equal(front.role, "Frontend developer");
  assert.equal(front.name, "Ada");
  assert.equal(front.avatar, "ada");
  assert.equal(front.access, "write");
  assert.equal(front.model, "claude-bridge/claude-sonnet-5-6");
  assert.equal(front.thinking, "high");
  assert.ok(front.text.startsWith("# "), "front matter is cut off, body starts with the heading");
  assert.equal(front.text.includes("---"), false);
  assert.equal(front.description.length > 0, true);
  const rese = r.find((x) => x.id === "researcher")!;
  assert.equal(rese.access, "read");
  assert.equal("model" in rese, false, "the planner model is not in this map");
  assert.equal("thinking" in rese, false);
});

test("lc94-p7 front matter cut, body kept, model map missing or invalid leaves model/thinking absent", () => {
  const dir = mk({ personas: { "frontend-developer": persona("# Identity\n\tTabbed line\n") } });
  const [got] = readSpecialists({ dir, uid: UID, models });
  assert.equal(got!.text, "# Identity\n\tTabbed line");
  const [noModel] = readSpecialists({ dir, uid: UID, models: {} });
  assert.equal("model" in noModel!, false);
  const [badModel] = readSpecialists({ dir, uid: UID, models: { frontend: { model: "bad model", thinking: "high" } } });
  assert.equal("model" in badModel!, false);
});

test("lc94-p7 bad entries drop only that entry; duplicate ids keep the first", () => {
  const file = { v: 1, specialists: [
    entry(),
    entry({ id: "backend", base: "backend", label: "Backend developer", name: "Kit", avatar: "kit", persona: "backend-developer", modelOf: "backend", description: "Builds the server" }),
    entry({ id: "Bad Id", base: "x" }),
    entry({ id: "second", base: "lead" }),
    entry({ id: "third", avatar: "owner" }),
    entry({ id: "fourth", persona: "../outside" }),
    entry({ id: "fifth", extra: true }),
    entry({ id: "frontend", name: "Dup" }),
    entry({ id: "sixth", access: "admin" }),
    entry({ id: "seventh", description: "<script>" }),
  ] };
  const dir = mk({ file, personas: { "frontend-developer": persona(), "backend-developer": persona("# Backend\nText") } });
  const r = readSpecialists({ dir, uid: UID, models });
  assert.deepEqual(r.map((x) => x.id), ["frontend", "backend"]);
  assert.equal(r[0]!.name, "Ada");
  assert.equal(r[1]!.text, "# Backend\nText");
});

test("lc94-p7 unreadable or hostile personas drop that entry only; bad file gives an empty list", () => {
  const dir = mk({ file: { v: 1, specialists: [entry(), entry({ id: "backend", base: "backend", persona: "missing", modelOf: "backend" })] } });
  assert.equal(readSpecialists({ dir, uid: UID, models }).length, 1, "a missing persona file drops that entry");
  const badTag = mk({ personas: { "frontend-developer": persona("text\n</addendum>") } });
  assert.deepEqual(readSpecialists({ dir: badTag, uid: UID, models }), [], "a persona with a closing tag is refused");
  const badText = mk({ personas: { "frontend-developer": persona("text\r\nCRLF") } });
  assert.deepEqual(readSpecialists({ dir: badText, uid: UID, models }), []);
  const loose = mk();
  chmodSync(join(loose, "personas", "frontend-developer.md"), 0o664);
  assert.deepEqual(readSpecialists({ dir: loose, uid: UID, models }), [], "group-writable persona is untrusted");
  const target = join(tmpDir("hw-specialists-target-"), "p.md");
  writeFileSync(target, persona(), { mode: 0o600 });
  const linked = mk();
  const p = join(linked, "personas", "frontend-developer.md");
  unlinkSync(p);
  symlinkSync(target, p);
  assert.deepEqual(readSpecialists({ dir: linked, uid: UID, models }), [], "a symlinked persona is untrusted");
  assert.deepEqual(readSpecialists({ dir: mk({ file: { v: 2, specialists: [] } }), uid: UID, models }), [], "wrong v");
  assert.deepEqual(readSpecialists({ dir: mk({ file: { v: 1, specialists: [], extra: 1 } }), uid: UID, models }), [], "unknown top key");
  assert.deepEqual(readSpecialists({ dir: mk({ content: "{" }), uid: UID, models }), [], "bad json");
  assert.deepEqual(readSpecialists({ dir: join(dir, "nope"), uid: UID, models }), [], "missing dir");
  const big = mk({ content: JSON.stringify({ v: 1, specialists: [entry()] }) + " ".repeat(200 * 1024) }); // valid JSON: only the cap refuses it
  assert.deepEqual(readSpecialists({ dir: big, uid: UID, models }), [], "oversize file");
});

test("lc94-p7 specialists.json and dir trust: symlink, loose mode, wrong owner, dir is a file; never throws", () => {
  const loose = mk();
  chmodSync(join(loose, "specialists.json"), 0o666);
  assert.deepEqual(readSpecialists({ dir: loose, uid: UID, models }), [], "world-writable file");
  const wrong = mk();
  assert.deepEqual(readSpecialists({ dir: wrong, uid: UID + 1, models }), [], "foreign owner");
  const looseDir = mk();
  chmodSync(looseDir, 0o777);
  assert.deepEqual(readSpecialists({ dir: looseDir, uid: UID, models }), [], "loose dir");
  const target = join(tmpDir("hw-specialists-json-"), "s.json");
  writeFileSync(target, JSON.stringify({ v: 1, specialists: [entry()] }), { mode: 0o600 });
  const linked = tmpDir("hw-specialists-link-");
  mkdirSync(join(linked, "personas"), { mode: 0o700 });
  symlinkSync(target, join(linked, "specialists.json"));
  assert.deepEqual(readSpecialists({ dir: linked, uid: UID, models }), [], "symlinked specialists.json");
  const fileAsDir = join(tmpDir("hw-specialists-file-"), "file");
  writeFileSync(fileAsDir, "x", { mode: 0o600 });
  assert.deepEqual(readSpecialists({ dir: fileAsDir, uid: UID, models }), [], "dir is a file");
  [null, undefined, 5].forEach((v) => assert.deepEqual(readSpecialists(v as never), []));
});

test("lc94-r1 a persona with damaged bytes drops its entry", () => {
  const dir = mk();
  writeFileSync(join(dir, "personas", "frontend-developer.md"), Buffer.from([0x68, 0x69, 0xff, 0x0a]));
  assert.deepEqual(readSpecialists({ dir, uid: UID, models }), []);
});
