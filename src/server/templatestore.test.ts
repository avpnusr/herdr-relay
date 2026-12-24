// [lc94-p7] Personal template store: templates.json under the data root, atomic 0600 writes,
// 0700 dir, O_NOFOLLOW, revision checks, 40-template and 1 MiB caps, corrupt files never
// overwritten, no names or text in logs. Temp dirs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { createTemplateStore } from "./templatestore.ts";
import { TEMPLATES_FILE_MAX_BYTES } from "../shared/templates.ts";

const input = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "# Identity\nYou build the server.", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write", ...over,
});

const mk = () => {
  const root = tmpDir("hw-tplstore-");
  const dir = join(root, "data");
  const file = join(dir, "templates.json");
  const logs: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const clock = { t: 1000, seq: 0 };
  const store = createTemplateStore({
    file,
    now: () => clock.t,
    log: (event, fields) => logs.push({ event, fields }),
    rand: () => `t${(++clock.seq).toString(16).padStart(8, "0")}`,
  });
  return { root, dir, file, logs, clock, store };
};

test("lc94-p7 create: 0700 dir, 0600 file, id/rev, list without text, getText, persistence; missing file is empty", () => {
  const f = mk();
  assert.deepEqual(f.store.list(), { ok: true, templates: [] });
  assert.deepEqual(f.store.load(), { ok: true, templates: [] });
  assert.equal(f.store.getText("t00000001"), undefined);
  const oldUmask = process.umask(0o000);
  let created: ReturnType<typeof f.store.save>;
  try {
    created = f.store.save(input());
  } finally {
    process.umask(oldUmask);
  }
  assert.equal(created.ok, true);
  const t = (created as { ok: true; template: any }).template;
  assert.equal(t.id, "t00000001");
  assert.equal(t.rev, 1);
  assert.equal("text" in t, false, "save answer carries the list entry, no text");
  assert.equal(lstatSync(f.dir).mode & 0o777, 0o700, "dir 0700");
  assert.equal(lstatSync(f.file).mode & 0o777, 0o600, "file 0600");
  const listed = f.store.list();
  assert.equal(listed.ok, true);
  const entries = (listed as { ok: true; templates: any[] }).templates;
  assert.equal(entries.length, 1);
  assert.equal("text" in entries[0], false);
  assert.equal(entries[0].name, "Shop builder");
  assert.equal(f.store.getText("t00000001"), "# Identity\nYou build the server.");
  assert.equal(f.store.getText("bad id"), undefined);
  const loaded = f.store.load();
  assert.equal((loaded as any).templates[0].text, "# Identity\nYou build the server.");
  assert.deepEqual(readdirSync(f.dir).filter((n) => n.endsWith(".tmp")), [], "no temp left");
  const again = createTemplateStore({ file: f.file, log: () => {} });
  assert.equal((again.load() as any).templates[0].name, "Shop builder", "persisted across store instances");
});

test("lc94-p7 update and delete need the current rev; changed, gone and bad codes", () => {
  const f = mk();
  f.store.save(input({ name: "SecretName", text: "SECRET TEXT" }));
  const before = readFileSync(f.file, "utf8");
  assert.deepEqual(f.store.save(input({ name: "x" }), { id: "t00000001" }), { ok: false, code: "bad" }, "update needs rev");
  assert.deepEqual(f.store.save(input(), { id: "Bad Id", rev: 1 }), { ok: false, code: "bad" }, "bad id");
  assert.deepEqual(f.store.save(input(), { id: "", rev: 1 }), { ok: false, code: "bad" });
  assert.deepEqual(f.store.save(input(), { rev: 1 }), { ok: false, code: "bad" }, "create with rev");
  assert.deepEqual(f.store.save(input(), { id: "t00000009", rev: 1 }), { ok: false, code: "gone" });
  assert.deepEqual(f.store.save(input(), { id: "t00000001", rev: 2 }), { ok: false, code: "changed" });
  assert.equal(readFileSync(f.file, "utf8"), before, "changed leaves the file untouched");
  const noDesc = input({ name: "Renamed", text: "New text." });
  delete noDesc.description;
  const upd = f.store.save(noDesc, { id: "t00000001", rev: 1 });
  assert.equal(upd.ok, true);
  const ut = (upd as any).template;
  assert.equal(ut.rev, 2);
  assert.equal(ut.name, "Renamed");
  assert.equal("description" in ut, false, "update replaces the whole template (description removed)");
  assert.equal(f.store.getText("t00000001"), "New text.");
  assert.deepEqual(f.store.delete("t00000001", 1), "changed");
  assert.deepEqual(f.store.delete("t00000001", 2.5), "bad");
  assert.deepEqual(f.store.delete("t00000001", -1), "bad");
  assert.deepEqual(f.store.delete("Bad Id", 2), "bad");
  assert.deepEqual(f.store.delete("t00000009", 2), "gone");
  assert.deepEqual(f.store.delete("t00000001", 2), "ok");
  assert.deepEqual(f.store.delete("t00000001", 2), "gone");
  assert.deepEqual(f.store.list(), { ok: true, templates: [] });
});

test("lc94-p7 caps: 40 templates, and the 1 MiB file cap refuses before writing", () => {
  const f = mk();
  for (let i = 0; i < 40; i++) {
    const r = f.store.save(input({ name: `T${i}` }));
    assert.equal(r.ok, true, `template ${i}`);
  }
  const before = readFileSync(f.file);
  assert.deepEqual(f.store.save(input({ name: "41" })), { ok: false, code: "full" });
  assert.deepEqual(readFileSync(f.file), before, "full leaves the file untouched");
  const g = mk();
  let hit: string | undefined;
  for (let i = 0; i < 40; i++) {
    const r = g.store.save(input({ name: `Big${i}`, text: "é".repeat(16000) }));
    if (!r.ok) { hit = r.code; break; }
  }
  assert.equal(hit, "full", "the file cap is enforced before the 40 cap");
  assert.ok(lstatSync(g.file).size <= TEMPLATES_FILE_MAX_BYTES);
  assert.equal(g.store.list().ok, true);
});

test("lc94-p7 corrupt file is never overwritten; every write answers corrupt; no throw", () => {
  const f = mk();
  f.store.save(input());
  writeFileSync(f.file, "{broken", { mode: 0o600 });
  assert.deepEqual(f.store.load(), { ok: false, code: "corrupt" });
  assert.deepEqual(f.store.list(), { ok: false, code: "corrupt" });
  assert.equal(f.store.getText("t00000001"), undefined);
  assert.deepEqual(f.store.save(input()), { ok: false, code: "corrupt" });
  assert.deepEqual(f.store.save(input(), { id: "t00000001", rev: 1 }), { ok: false, code: "corrupt" });
  assert.deepEqual(f.store.delete("t00000001", 1), "corrupt");
  assert.equal(readFileSync(f.file, "utf8"), "{broken", "the corrupt file is kept byte for byte");
  assert.ok(f.logs.length > 0, "fixed log lines");
  assert.ok(f.logs.every((l) => !JSON.stringify(l).includes("SecretName") && !JSON.stringify(l).includes("SECRET")), "no name or text logged");

  // loose mode, oversize, and a symlink at the file path are corrupt too
  const loose = mk();
  loose.store.save(input());
  chmodSync(loose.file, 0o644);
  assert.deepEqual(loose.store.save(input()), { ok: false, code: "corrupt" });
  const big = mk();
  big.store.save(input());
  writeFileSync(big.file, readFileSync(big.file, "utf8") + " ".repeat(TEMPLATES_FILE_MAX_BYTES)); // valid JSON: only the cap refuses it
  assert.deepEqual(big.store.save(input()), { ok: false, code: "corrupt" });
  const target = join(tmpDir("hw-tpl-target-"), "target.json");
  writeFileSync(target, "TARGET", { mode: 0o600 });
  const linked = mk();
  linked.store.save(input());
  unlinkSync(linked.file);
  symlinkSync(target, linked.file);
  assert.deepEqual(linked.store.save(input()), { ok: false, code: "corrupt" });
  assert.equal(readFileSync(target, "utf8"), "TARGET", "the symlink target is untouched");
});

test("lc94-p7 a failing write answers failed and leaves the file unchanged; no names or text in logs", () => {
  const f = mk();
  f.store.save(input({ name: "SecretName", text: "SECRET TEXT" }));
  const before = readFileSync(f.file, "utf8");
  chmodSync(f.dir, 0o500);
  let r;
  try {
    r = f.store.save(input({ name: "SecretName2", text: "SECRET TEXT2" }));
  } finally {
    chmodSync(f.dir, 0o700);
  }
  assert.deepEqual(r, { ok: false, code: "failed" });
  assert.equal(readFileSync(f.file, "utf8"), before, "the file is unchanged");
  assert.equal(JSON.stringify(f.logs).includes("Secret"), false, "no names or text logged");
  assert.equal(f.store.getText("t00000001"), "SECRET TEXT", "the old template still loads");
});

test("lc94-r1 damaged bytes are corrupt and never rewritten", () => {
  const f = mk();
  f.store.save(input());
  const bytes = readFileSync(f.file);
  const at = bytes.indexOf(Buffer.from('"text":"')) + 8;
  bytes[at] = 0xff;
  writeFileSync(f.file, bytes);
  assert.deepEqual(f.store.save(input()), { ok: false, code: "corrupt" });
  assert.deepEqual(readFileSync(f.file), bytes);
});


test("[lc94-p5b A] templates_read_failed is logged once per reason, not on every poll", () => {
  const f = mk();
  f.store.save(input({ name: "SecretName", text: "SECRET TEXT" }));
  writeFileSync(f.file, "{bad", { mode: 0o600 });
  chmodSync(f.file, 0o600);
  for (let i = 0; i < 5; i++) f.store.list();
  const lines = f.logs.filter((l) => l.event === "templates_read_failed");
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.fields.reason, "corrupt");
});
