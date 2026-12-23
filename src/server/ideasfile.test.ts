// The ideas file rules (ideas view spec, I1): ONE absolute dir, lstat/uid/0700 checks,
// bounded reads (the size from fstat FIRST), ONE O_APPEND write per record with the LF
// prefix, the three caps, and the atomic compact. Temp dirs only, never the real home.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, closeSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// Node 22 has no fs.mkfifoSync: the FIFO rows make one with the mkfifo(1) tool
const mkfifo = (p: string): void => { const r = spawnSync("mkfifo", ["-m", "0600", p]); if (r.status !== 0) throw new Error(`mkfifo: ${r.stderr}`); };
import {
  IDEAS_ADD_CAP, IDEAS_HARD_CAP, IDEAS_READ_CAP, IDEA_ID_RE, IDEA_ITEMS_MAX, foldIdeas, viewOf,
} from "../shared/ideas.ts";
import {
  addAllowed, appendIdeaLine, compactIdeas, ensureIdeasDir, eventFor, ideasDir, ideasPath, readIdeas,
  type IdeasRead,
} from "./ideasfile.ts";

const tmp = (prefix = "ideas"): string => tmpDir(`${prefix}-`);
const mkDir = (): string => { const d = tmp(); return d; };
const uid = (): number => process.getuid?.() ?? 0;
const line = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, by: "web", ts: 1, ...o }) + "\n";
const addLine = (id: string, text = "x"): string => line({ op: "add", id, kind: "idea", text });
const statusLine = (id: string, status = "doing"): string => line({ op: "status", id, status });

test("ideasDir: <home>/.local/share/herdr-webui/ideas, never env or XDG", () => {
  const before = { ...process.env } as Record<string, string | undefined>;
  process.env.XDG_DATA_HOME = "/trap/xdg";
  process.env.HOME = "/trap/home";
  try {
    assert.equal(ideasDir("/tmp/home-x"), "/tmp/home-x/.local/share/herdr-webui/ideas");
  } finally {
    process.env.XDG_DATA_HOME = before.XDG_DATA_HOME;
    process.env.HOME = before.HOME;
  }
});

test("ensureIdeasDir: creates the leaf (and missing PARENTS) mode 0700; an existing parent is left as is", () => {
  const base = mkDir();
  const parent = join(base, "a", "b"); // 'a' and 'b' do not exist: mkdir -p
  const dir = join(parent, "ideas");
  assert.equal(ensureIdeasDir(dir, uid()), "ok");
  assert.equal(statSync(dir).mode & 0o777, 0o700, "the leaf is 0700");
  for (const p of [parent, join(base, "a")]) {
    assert.ok(statSync(p).isDirectory(), `the parent ${p} was created`);
  }
  // an existing parent is left as it is
  const existing = join(base, "open", "ideas");
  mkdirSync(join(base, "open"), { recursive: true, mode: 0o755 });
  assert.equal(ensureIdeasDir(existing, uid()), "ok");
  assert.equal(statSync(join(base, "open")).mode & 0o777, 0o755, "the existing parent keeps its mode");
});

test("ensureIdeasDir: refuses a symlinked leaf, a symlinked PARENT (realpath), wrong mode, wrong owner, a file", () => {
  const base = mkDir();
  // the leaf is a symlink
  const target = join(base, "target");
  mkdirSync(target, { mode: 0o700 });
  const link = join(base, "link");
  symlinkSync(target, link);
  assert.equal(ensureIdeasDir(link, uid()), "bad_dir", "the leaf symlinked");
  // a symlinked PARENT: the leaf itself is a real 0700 dir but the chain has a symlink
  const deep = join(base, "real", "ideas");
  mkdirSync(deep, { recursive: true, mode: 0o700 });
  const pl = join(base, "plink");
  symlinkSync(join(base, "real"), pl);
  assert.equal(ensureIdeasDir(join(pl, "ideas"), uid()), "bad_dir", "a symlink anywhere in the chain");
  // wrong modes
  for (const mode of [0o755, 0o770]) {
    const d = join(base, `m${mode.toString(8)}`);
    mkdirSync(d, { mode });
    assert.equal(ensureIdeasDir(d, uid()), "bad_dir", `mode ${mode.toString(8)}`);
  }
  // wrong owner (a sibling uid the dir cannot have here: the check must compare against the given uid)
  const mine = join(base, "mine");
  mkdirSync(mine, { mode: 0o700 });
  assert.equal(ensureIdeasDir(mine, uid() + 1), "bad_dir", "owned by another uid");
  assert.equal(ensureIdeasDir(mine, uid()), "ok", "owned by us: ok");
  // a path that is a file
  const f = join(base, "afile");
  writeFileSync(f, "x");
  assert.equal(ensureIdeasDir(f, uid()), "bad_dir", "a file is not a dir");
});

test("ideasPath: only a valid session name reaches the path", () => {
  const d = "/data/ideas";
  assert.equal(ideasPath(d, "webui-test-1"), "/data/ideas/webui-test-1.jsonl");
  for (const bad of ["../x", "a/b", "", "x".repeat(65), "x..y"]) {
    assert.equal(ideasPath(d, bad), undefined, `refused: ${JSON.stringify(bad)}`);
  }
});

test("readIdeas: a missing file is an empty ok; an unterminated last line is ignored", () => {
  const dir = mkDir();
  assert.deepEqual(readIdeas(dir, "webui-test-1"), { items: [], skipped: 0, state: "ok", total: 0, dropped: [], bytes: 0 });
  const p = join(dir, "webui-test-1.jsonl");
  writeFileSync(p, addLine("aaaabbbb") + addLine("ccccdddd").slice(0, -1));
  const r = readIdeas(dir, "webui-test-1")!;
  assert.equal(r.items.length, 1, "the unterminated line is ignored");
  assert.equal(r.bytes, Buffer.byteLength(addLine("aaaabbbb") + addLine("ccccdddd").slice(0, -1)), "bytes = the fstat size");
});

test("readIdeas: a symlink, a FIFO and a directory at the file -> undefined at once (O_NOFOLLOW|O_NONBLOCK)", () => {
  const dir = mkDir();
  const real = join(dir, "real.jsonl");
  writeFileSync(real, addLine("aaaabbbb"));
  symlinkSync(real, join(dir, "link.jsonl"));
  assert.equal(readIdeas(dir, "link"), undefined, "a symlink at the file");
  mkfifo(join(dir, "fifo.jsonl"));
  assert.equal(readIdeas(dir, "fifo"), undefined, "a FIFO never hangs (O_NONBLOCK + the fd check)");
  mkdirSync(join(dir, "adir.jsonl"));
  assert.equal(readIdeas(dir, "adir"), undefined, "a directory at the file");
});

test("readIdeas: a 3 MiB file -> too_large, never an empty ok", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const chunk = statusLine("aaaabbbb").repeat(10_000); // ~600 KiB
  writeFileSync(p, chunk.repeat(6)); // ~3.6 MiB
  const r = readIdeas(dir, "webui-test-1")!;
  assert.equal(r.state, "too_large");
  assert.equal(r.items.length, 0, "never an empty OK list");
});

test("readIdeas: a file that grows between fstat and the read applies only the first size bytes", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  writeFileSync(p, addLine("aaaabbbb", "first"));
  const r = readIdeas(dir, "webui-test-1", { afterStat: () => { appendFileSync(p, addLine("ccccdddd", "grown later")); } })!;
  assert.equal(r.items.length, 1, "the tail written after the fstat is not applied");
  assert.equal(r.items[0]!.text, "first");
  assert.equal(r.bytes, Buffer.byteLength(addLine("aaaabbbb", "first")), "bytes is the size read");
});

test("appendIdeaLine: one append = one line, mode 0600, the LF prefix after an unterminated line", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  assert.equal(appendIdeaLine(dir, "webui-test-1", addLine("aaaabbbb"), "add"), "ok");
  assert.equal(readFileSync(p, "utf8"), addLine("aaaabbbb"), "exactly one line");
  assert.equal(statSync(p).mode & 0o777, 0o600);
  // a file whose last byte is not LF (a crashed writer's HALF line: invalid JSON on its own)
  const half = addLine("ccccdddd").slice(0, -20);
  appendFileSync(p, half, { flag: "a" });
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb"), "other"), "ok");
  const text = readFileSync(p, "utf8");
  assert.equal(text, addLine("aaaabbbb") + half + "\n" + statusLine("aaaabbbb"), "the LF prefix before the record, both lines present");
  const fold = foldIdeas(text);
  assert.equal(fold.skipped, 1, "the old half line is skipped by the fold and counted");
  assert.equal(fold.items.length, 1, "the old half line folds away, the new line applies");
  // no prefix when the file ends with LF already
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb", "planned"), "other"), "ok");
  const text2 = readFileSync(p, "utf8");
  assert.ok(!text2.includes("\n\n"), "no empty line was introduced");
  // no prefix on an empty file
  const dir2 = mkDir();
  assert.equal(appendIdeaLine(dir2, "webui-test-1", addLine("ddddeeee"), "add"), "ok");
  assert.equal(readFileSync(join(dir2, "webui-test-1.jsonl"), "utf8"), addLine("ddddeeee"));
});

test("appendIdeaLine: O_NOFOLLOW (a symlink target is untouched), a FIFO fails at once", () => {
  const dir = mkDir();
  const real = join(dir, "real.jsonl");
  writeFileSync(real, addLine("aaaabbbb"));
  symlinkSync(real, join(dir, "link.jsonl"));
  assert.equal(appendIdeaLine(dir, "link", statusLine("aaaabbbb"), "other"), "failed");
  assert.equal(readFileSync(real, "utf8"), addLine("aaaabbbb"), "the symlink target is untouched");
  mkfifo(join(dir, "fifo.jsonl"));
  assert.equal(appendIdeaLine(dir, "fifo", statusLine("aaaabbbb"), "other"), "failed", "a FIFO never hangs");
});

test("appendIdeaLine: a short write -> failed; an injected pread that throws -> failed, never a write", () => {
  const dir = mkDir();
  writeFileSync(join(dir, "webui-test-1.jsonl"), addLine("aaaabbbb").slice(0, -1)); // last byte is NOT LF
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb"), "other",
    { write: () => 3 }), "failed", "a short write is a failure");
  // the pread seam throws: no write may happen at all (the prefix check never completed)
  const before = readFileSync(join(dir, "webui-test-1.jsonl"), "utf8");
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb"), "other",
    { pread: () => { throw new Error("pread boom"); } }), "failed");
  assert.equal(readFileSync(join(dir, "webui-test-1.jsonl"), "utf8"), before, "nothing was written");
});

test("appendIdeaLine: the add cap at 1 MiB, the hard cap at 2 MiB, a status still succeeds at 1.1 MiB", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const add = "a".repeat(500); // the text cap: 500 units
  writeFileSync(p, addLine("aaaabbbb", add)); // a small file
  chmodSync(p, 0o600);
  // grow the file past the add cap with status lines (folding still shows the item)
  const st = statusLine("aaaabbbb");
  const toAddCap = Math.ceil((IDEAS_ADD_CAP + 1024) / st.length);
  writeFileSync(p, addLine("aaaabbbb", add) + st.repeat(toAddCap)); // ~1 MiB + a line
  const size = statSync(p).size;
  assert.ok(size >= IDEAS_ADD_CAP, `the file is at the add cap (${size})`);
  assert.equal(appendIdeaLine(dir, "webui-test-1", addLine("fff00001"), "add"), "full", "an add at/over 1 MiB is full");
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb"), "other"), "ok", "a status still succeeds");
  // the fold of the 1.1 MiB file still shows the item and every event
  let r = readIdeas(dir, "webui-test-1")!;
  assert.equal(r.state, "ok");
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]!.status, "doing");
  // grow past the hard cap: EVERY record is refused
  const toHard = Math.ceil((IDEAS_HARD_CAP + 1024 - statSync(p).size) / st.length);
  appendFileSync(p, st.repeat(toHard));
  assert.ok(statSync(p).size >= IDEAS_HARD_CAP);
  assert.equal(appendIdeaLine(dir, "webui-test-1", statusLine("aaaabbbb"), "other"), "full", "the hard cap refuses everything");
  // grown past the READ cap by hand: never a blank ok list
  const toRead = Math.ceil((IDEAS_READ_CAP + 1024 - statSync(p).size) / st.length);
  appendFileSync(p, st.repeat(toRead));
  r = readIdeas(dir, "webui-test-1")!;
  assert.equal(r.state, "too_large");
  assert.ok(IDEAS_READ_CAP >= IDEAS_HARD_CAP, "the read cap sits above the hard cap");
});

test("appendIdeaLine: two real child processes appending 200 lines each keep all 400 lines", () => {
  const dir = mkDir();
  const prog = `
    import { appendIdeaLine } from ${JSON.stringify(new URL("../../src/server/ideasfile.ts", import.meta.url).href)};
    const lines = [];
    for (let i = 0; i < 200; i++) lines.push(JSON.stringify({ v: 1, op: "status", id: process.argv[3], status: "doing", by: "web", ts: 1 }) + "\\n");
    for (const l of lines) {
      const r = appendIdeaLine(process.argv[2], "webui-test-1", l, "other");
      if (r !== "ok") { process.exit(1); }
    }
  `;
  const script = join(dir, "child.mjs");
  writeFileSync(script, prog);
  const a = spawnSync(process.execPath, [script, dir, "aaaabbbb"], { timeout: 60_000 });
  const b = spawnSync(process.execPath, [script, dir, "ccccdddd"], { timeout: 60_000 });
  assert.equal(a.status, 0, `child A: ${a.stderr}`);
  assert.equal(b.status, 0, `child B: ${b.stderr}`);
  const text = readFileSync(join(dir, "webui-test-1.jsonl"), "utf8");
  const lines = text.split("\n").filter((x) => x !== "");
  assert.equal(lines.length, 400, "every line of both writers survived");
});

// --- compactIdeas ---------------------------------------------------------------------------------

test("compactIdeas: keeps live + the newest 30 done, drops the dropped, mode 0600, no resurrection", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  let log = "";
  for (let i = 0; i < 35; i++) log += line({ op: "add", id: i.toString(16).padStart(8, "0"), kind: "task", text: `done ${i}` }) + line({ op: "status", id: i.toString(16).padStart(8, "0"), status: "done", ts: 1000 + i });
  log += addLine("aaaabbbb", "live one") + statusLine("aaaabbbb") + line({ op: "drop", id: "00000000" });
  writeFileSync(p, log);
  const res = compactIdeas(dir, "webui-test-1");
  assert.equal(res.result, "ok");
  assert.equal(res.live, 1);
  assert.equal(res.done, 30, "only the newest 30 done are kept");
  const after = readIdeas(dir, "webui-test-1")!;
  assert.equal(statSync(p).mode & 0o777, 0o600);
  // the visible list is the same before and after (every field, ids included)
  const before = viewOf(foldIdeas(log).items).items;
  const now = viewOf(after.items).items;
  assert.deepEqual(now, before, "kind/text/status/note/createdAt/updatedAt/by survive the re-encode");
  assert.ok(!after.items.some((x) => x.id === "00000000"), "the dropped item is gone for good");
  assert.equal(after.total, 31, "the re-encoded adds count: 1 live + 30 done");
});

test("compactIdeas: the re-encode is ONE add line plus ONE status line per item", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const log = addLine("aaaabbbb", "note target") + line({ op: "status", id: "aaaabbbb", status: "doing", note: "the note", by: "cli", ts: 900 });
  writeFileSync(p, log);
  assert.equal(compactIdeas(dir, "webui-test-1").result, "ok");
  const lines = readFileSync(p, "utf8").split("\n").filter((x) => x !== "");
  assert.equal(lines.length, 2, "one add line and one status line");
  const add = JSON.parse(lines[0]!) as Record<string, unknown>;
  const status = JSON.parse(lines[1]!) as Record<string, unknown>;
  assert.equal(add.op, "add");
  assert.equal(add.ts, 1, "the add carries createdAt");
  assert.equal(add.by, "cli", "the add carries the ITEM's by (the last writer)");
  assert.equal(status.op, "status");
  assert.equal(status.note, "the note");
  assert.equal(status.ts, 900, "the status carries updatedAt");
  assert.equal(status.by, "cli", "the last writer");
});

test("compactIdeas: a symlink at the file -> failed; a read-only dir never reaches the rename; the temp is removed on failure", () => {
  const dir = mkDir();
  const real = join(dir, "real.jsonl");
  writeFileSync(real, addLine("aaaabbbb"));
  symlinkSync(real, join(dir, "link.jsonl"));
  assert.deepEqual(compactIdeas(dir, "link"), { result: "failed" }, "a symlink at the file");
  // a read-only dir: the temp write fails before any rename
  const ro = join(dir, "ro");
  mkdirSync(ro, { mode: 0o700 });
  writeFileSync(join(ro, "webui-test-1.jsonl"), addLine("aaaabbbb"));
  chmodSync(ro, 0o500); // read-only AFTER the file exists: the temp write fails before the rename
  let renameCalled = false;
  const res = compactIdeas(ro, "webui-test-1", { rename: () => { renameCalled = true; } });
  assert.equal(res.result, "failed");
  assert.equal(renameCalled, false, "the rename was never reached");
  assert.ok(!readdirSync(ro).some((f) => f.endsWith(".tmp")), "no temp left");
  // a throwing rename: the temp is removed
  const ok2 = mkDir();
  writeFileSync(join(ok2, "webui-test-1.jsonl"), addLine("aaaabbbb"));
  let seenTemp = "";
  assert.equal(compactIdeas(ok2, "webui-test-1", { rename: (from) => { seenTemp = from; throw new Error("rename boom"); } }).result, "failed");
  assert.ok(seenTemp.includes(".webui-test-1.") && seenTemp.endsWith(".tmp"), "the temp path shape");
  assert.ok(!readdirSync(ok2).some((f) => f.endsWith(".tmp")), "the temp was removed");
});

test("compactIdeas: a 3 MiB file compacts; over 64 MiB -> too_large (checked BEFORE the read)", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const st = statusLine("aaaabbbb");
  writeFileSync(p, addLine("aaaabbbb") + st.repeat(Math.ceil(3 * 1024 * 1024 / st.length)));
  assert.equal(compactIdeas(dir, "webui-test-1").result, "ok", "3 MiB is under the 64 MiB compact cap");
  assert.ok(statSync(p).size < 1024 * 1024, "the compact shrank the file");
  // a 65 MiB sparse file: the size check fires before any read
  const big = join(dir, "big.jsonl");
  const fd = openSync(big, "w");
  ftruncateSync(fd, 65 * 1024 * 1024);
  closeSync(fd);
  assert.deepEqual(compactIdeas(dir, "big"), { result: "too_large" });
});

// --- addAllowed -------------------------------------------------------------------------------------

test("addAllowed: items under the cap AND state ok (the store and the command share it)", () => {
  const ok: IdeasRead = { items: [{ id: "aaaabbbb", kind: "idea", text: "x", status: "open", by: "web", createdAt: 1, updatedAt: 1 }], skipped: 0, state: "ok", total: 1, dropped: [], bytes: 10 };
  assert.equal(addAllowed(ok), true);
  const full = { ...ok, items: Array.from({ length: IDEA_ITEMS_MAX }, (_, i) => ok.items[0]!) };
  assert.equal(addAllowed(full), false, `${IDEA_ITEMS_MAX} items: no more adds`);
  const tooLarge = { ...ok, state: "too_large" as const };
  assert.equal(addAllowed(tooLarge), false, "a too-large list refuses adds");
});

test("source: ideasfile.ts imports only node:*, ./ids.ts and ../shared/ideas.ts", () => {
  const src = readFileSync(new URL("./ideasfile.ts", import.meta.url), "utf8");
  for (const m of src.matchAll(/^import .*? from "([^"]+)";/gm)) {
    const spec = m[1]!;
    assert.ok(spec.startsWith("node:") || spec === "./ids.ts" || spec === "../shared/ideas.ts", `unexpected import: ${spec}`);
  }
});

// --- the compact fix: a list over the READ cap is compacted from the WHOLE fold, never wiped ------

test("compactIdeas: a 3 MiB file (over the read cap) keeps its live item; the compacted file reads ok again", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const st = statusLine("aaaabbbb", "doing");
  // one live item + enough VALID status lines to pass the read cap
  writeFileSync(p, addLine("aaaabbbb", "the one live item") + st.repeat(Math.ceil((2 * 1024 * 1024 + 64 * 1024 + 1024) / st.length)));
  assert.ok(statSync(p).size > 2 * 1024 * 1024 + 64 * 1024, "the file is over the read cap");
  assert.equal(readIdeas(dir, "webui-test-1")!.state, "too_large", "the READ path still reports too_large");
  const res = compactIdeas(dir, "webui-test-1");
  assert.equal(res.result, "ok", "compact runs on the whole file, not on the capped fold");
  assert.equal(res.live, 1);
  const after = readIdeas(dir, "webui-test-1")!;
  assert.equal(after.state, "ok", "the compacted file is readable again");
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0]!.text, "the one live item");
  assert.ok(statSync(p).size < 1024 * 1024, "the compact shrank the file");
});

test("compactIdeas: every add dropped is the ONLY way a non-empty file compacts to an empty list; garbage alone is refused", () => {
  // all adds dropped: the empty list IS the fold result
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  writeFileSync(p, addLine("aaaabbbb") + statusLine("aaaabbbb") + line({ op: "drop", id: "aaaabbbb" }));
  const res = compactIdeas(dir, "webui-test-1");
  assert.equal(res.result, "ok");
  assert.equal(res.live, 0);
  assert.equal(res.done, 0);
  assert.equal(readFileSync(p, "utf8"), "", "every add was dropped: the compact wrote the true (empty) list");
  // a file of ONLY garbage lines: refuse, never turn it into an empty file
  const dir2 = mkDir();
  const p2 = join(dir2, "webui-test-1.jsonl");
  writeFileSync(p2, "not json\n{\"v\":1,op\":\"add\" (broken\n" + statusLine("ffffffff").repeat(3));
  const before = readFileSync(p2, "utf8");
  assert.deepEqual(compactIdeas(dir2, "webui-test-1"), { result: "skipped_lines", skipped: 2 }, "a garbage file is never wiped (its skipped lines are counted)");
  assert.equal(readFileSync(p2, "utf8"), before, "the file is untouched");
});

test("source check: readIdeas is the ONLY foldIdeas call with the bytes option", () => {
  const src = readFileSync(new URL("./ideasfile.ts", import.meta.url), "utf8");
  const uses = [...src.matchAll(/foldIdeas\(([^)]*)\)/g)].map((m) => m[1]!);
  assert.ok(uses.length >= 2, "both folds are present");
  for (const u of uses) {
    const withBytes = u.includes("bytes");
    if (u.startsWith("buf.toString(\"utf8\", 0, read), { bytes: st.size }")) continue; // the READ path: the read cap stands
    assert.equal(withBytes, false, `only the read path folds with bytes: foldIdeas(${u.slice(0, 60)})`);
  }
});

// --- the security-fix round: M1 (the short write), m1 (skipped lines), m2 (resolve) ---------------

test("compactIdeas: a SHORT write is failed, the temp is removed, the original file is byte-identical", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const original = addLine("aaaabbbb", "the good list") + statusLine("aaaabbbb");
  writeFileSync(p, original);
  // the write seam: 5 bytes, then it stops progressing (ENOSPC-style)
  let calls = 0;
  const res = compactIdeas(dir, "webui-test-1", { write: (_fd: number, _data: Buffer) => (calls++ === 0 ? 5 : 0) });
  assert.equal(res.result, "failed", "a short write never reaches fsync or the rename");
  assert.equal(readFileSync(p, "utf8"), original, "the original file is byte-identical");
  assert.ok(!readdirSync(dir).some((x) => x.endsWith(".tmp")), "no temp left");
  // the happy loop: a seam that writes the whole buffer works (the real writeSync path)
  const ok2 = mkDir();
  const p2 = join(ok2, "webui-test-1.jsonl");
  writeFileSync(p2, original);
  let written = 0;
  const res2 = compactIdeas(ok2, "webui-test-1", { write: (_fd: number, data: Buffer) => { written += data.length; return data.length; } });
  assert.equal(res2.result, "ok", "a full-write seam succeeds");
  assert.ok(written > 0, "the loop wrote the whole payload");
});

test("compactIdeas: skipped lines refuse (skipped_lines) unless force; the file is untouched without it", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const original = addLine("aaaabbbb", "good") + "not json\n" + statusLine("aaaabbbb");
  writeFileSync(p, original);
  const res = compactIdeas(dir, "webui-test-1");
  assert.deepEqual(res, { result: "skipped_lines", skipped: 1 }, "a skipped line never silently disappears");
  assert.equal(readFileSync(p, "utf8"), original, "nothing was written");
  // force compacts (the skipped line is then genuinely gone - the CLI asks for it)
  const forced = compactIdeas(dir, "webui-test-1", { force: true });
  assert.equal(forced.result, "ok");
  const after = readIdeas(dir, "webui-test-1")!;
  assert.equal(after.skipped, 0, "the skipped line is gone - that is what force means");
  assert.equal(after.items.length, 1);
});

test("compactIdeas: the garbage-only file reports its skipped lines (never a silent wipe)", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const garbage = "not json\n{\"v\":1,op\":\"add\" (broken\n" + statusLine("ffffffff").repeat(3);
  writeFileSync(p, garbage);
  const res = compactIdeas(dir, "webui-test-1");
  assert.deepEqual(res, { result: "skipped_lines", skipped: 2 }, "the malformed lines are counted (the unknown-id status lines are ignored, not skipped), nothing written");
  assert.equal(readFileSync(p, "utf8"), garbage, "untouched");
});

test("ideasDir: the home is resolved once - a trailing slash or a double slash still ensures ok", () => {
  const base = mkDir();
  // 'base' with trailing slashes: the dir must come out normalised
  assert.equal(ideasDir(`${base}/`), `${base}/.local/share/herdr-webui/ideas`);
  assert.equal(ideasDir(`${base}//`), `${base}/.local/share/herdr-webui/ideas`);
  assert.equal(ensureIdeasDir(ideasDir(`${base}//`), uid()), "ok", "the realpath compare passes with the resolved path");
});

// --- eventFor: the ONE event builder the store AND the CLI share (review C) ------------------------

test("eventFor: builds the exact event, gates adds with addAllowed, resolves not_found, redraws ids", () => {
  const base: IdeasRead = {
    items: [{ id: "aaaabbbb", kind: "idea", text: "live", status: "open", by: "web", createdAt: 1, updatedAt: 1 }],
    skipped: 0, state: "ok", total: 2, dropped: ["ccccdddd"], bytes: 10,
  };
  // add: a fresh id drawn against items AND dropped
  const ev = eventFor(base, { op: "add", kind: "task", text: "new one" }, "cli", 500);
  assert.deepEqual(ev, { op: "add", v: 1, id: (ev as { id: string }).id, kind: "task", text: "new one", by: "cli", ts: 500 });
  assert.ok(IDEA_ID_RE.test((ev as { id: string }).id));
  assert.notEqual((ev as { id: string }).id, "ccccdddd", "never a dropped id");
  assert.notEqual((ev as { id: string }).id, "aaaabbbb", "never a live id");
  // the scripted rand: the dropped id first, then a fresh one
  const script = (() => { let i = 0; return () => ["ccccdddd", "ddddeeee"][i++ % 2]!; })();
  assert.equal((eventFor(base, { op: "add", kind: "idea", text: "x" }, "web", 1, script) as { id: string }).id, "ddddeeee");
  // status / edit / drop build the exact events
  assert.deepEqual(eventFor(base, { op: "status", id: "aaaabbbb", status: "doing", note: "n" }, "web", 2),
    { op: "status", v: 1, id: "aaaabbbb", status: "doing", note: "n", by: "web", ts: 2 });
  assert.deepEqual(eventFor(base, { op: "status", id: "aaaabbbb", note: "" }, "web", 3),
    { op: "status", v: 1, id: "aaaabbbb", note: "", by: "web", ts: 3 }, "note '' clears");
  assert.deepEqual(eventFor(base, { op: "edit", id: "aaaabbbb", text: "edited" }, "cli", 4),
    { op: "edit", v: 1, id: "aaaabbbb", text: "edited", by: "cli", ts: 4 });
  assert.deepEqual(eventFor(base, { op: "drop", id: "aaaabbbb" }, "web", 5),
    { op: "drop", v: 1, id: "aaaabbbb", by: "web", ts: 5 });
  // not_found: an unknown or DROPPED id is never resurrected
  assert.equal(eventFor(base, { op: "status", id: "ffffffff", status: "doing" }, "web", 6), "not_found");
  assert.equal(eventFor(base, { op: "edit", id: "ccccdddd", text: "x" }, "web", 7), "not_found", "dropped");
  assert.equal(eventFor(base, { op: "drop", id: "ccccdddd" }, "web", 8), "not_found", "dropped twice");
  // full: the item cap or a too-large list
  const capped: IdeasRead = { ...base, items: Array.from({ length: IDEA_ITEMS_MAX }, () => base.items[0]!) };
  assert.equal(eventFor(capped, { op: "add", kind: "idea", text: "x" }, "web", 9), "full");
  assert.equal(eventFor({ ...base, state: "too_large" }, { op: "add", kind: "idea", text: "x" }, "web", 10), "full");
});

// --- [lc85-e3] new idea fields: eventFor, fold, compact keeps them ------------------------------------
test("lc85-e3 eventFor: add carries title/priority/task; meta carries one change", () => {
  const r: IdeasRead = { items: [], skipped: 0, state: "ok", total: 0, dropped: [], bytes: 0 };
  assert.deepEqual(eventFor(r, { op: "add", kind: "task", text: "t", title: "Ship presets", priority: "high", task: "lc85-e3" }, "web", 5, () => "aaaa0001"),
    { op: "add", v: 1, id: "aaaa0001", kind: "task", text: "t", title: "Ship presets", priority: "high", task: "lc85-e3", by: "web", ts: 5 });
  assert.deepEqual(eventFor(r, { op: "add", kind: "idea", text: "old" }, "cli", 6, () => "aaaa0002"),
    { op: "add", v: 1, id: "aaaa0002", kind: "idea", text: "old", by: "cli", ts: 6 }, "old input unchanged");
  const withItem: IdeasRead = { ...r, items: [{ id: "aaaa0001", kind: "task", text: "t", status: "open", by: "web", createdAt: 1, updatedAt: 1 }] };
  assert.deepEqual(eventFor(withItem, { op: "meta", id: "aaaa0001", archived: true }, "web", 7), { op: "meta", v: 1, id: "aaaa0001", archived: true, by: "web", ts: 7 });
  assert.deepEqual(eventFor(withItem, { op: "meta", id: "aaaa0001", title: "", priority: "low" }, "cli", 8), { op: "meta", v: 1, id: "aaaa0001", title: "", priority: "low", by: "cli", ts: 8 });
  assert.equal(eventFor(withItem, { op: "meta", id: "ffffffff", archived: true }, "web", 9), "not_found");
});

test("lc85-e3 compactIdeas KEEPS title, priority, task and archived", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  const log = addLine("aaaabbbb", "note target")
    + line({ op: "meta", id: "aaaabbbb", title: "Ship presets", priority: "high", task: "lc85-e3", ts: 5 })
    + statusLine("aaaabbbb", "doing")
    + line({ op: "meta", id: "aaaabbbb", archived: true, ts: 9 })
    + addLine("ccccdddd", "plain old item");
  writeFileSync(p, log);
  assert.equal(compactIdeas(dir, "webui-test-1").result, "ok");
  const after = readIdeas(dir, "webui-test-1")!;
  assert.equal(after.state, "ok");
  const rich = after.items.find((x) => x.id === "aaaabbbb")!;
  assert.equal(rich.title, "Ship presets");
  assert.equal(rich.priority, "high");
  assert.equal(rich.task, "lc85-e3");
  assert.equal(rich.archived, true);
  assert.equal(rich.status, "doing");
  const plain = after.items.find((x) => x.id === "ccccdddd")!;
  assert.equal("title" in plain, false);
  assert.equal("archived" in plain, false);
  // the compacted file itself: the add line carries title/priority/task, a meta line carries archived
  const outLines = readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const adds = outLines.filter((l) => l.op === "add");
  assert.equal(adds.length, 2, "still one add per item");
  assert.equal(adds[0]!.title, "Ship presets");
  assert.equal(adds[0]!.priority, "high");
  assert.equal(adds[0]!.task, "lc85-e3");
  const metas = outLines.filter((l) => l.op === "meta");
  assert.equal(metas.length, 1, "only the archived item needs a meta line");
  assert.deepEqual({ id: metas[0]!.id, archived: metas[0]!.archived }, { id: "aaaabbbb", archived: true });
  // a second compact is a no-op on the values
  assert.equal(compactIdeas(dir, "webui-test-1").result, "ok");
  const again = readIdeas(dir, "webui-test-1")!.items.find((x) => x.id === "aaaabbbb")!;
  assert.deepEqual(again, rich);
});

test("lc85-e3f compactIdeas: 31 done + 30 archived done keeps all 30 archived and the newest 30 other done", () => {
  const dir = mkDir();
  const p = join(dir, "webui-test-1.jsonl");
  let log = "";
  for (let i = 0; i < 31; i++) {
    const id = (0x100 + i).toString(16).padStart(8, "0");
    log += line({ op: "add", id, kind: "task", text: `d${i}`, ts: i + 1 }) + line({ op: "status", id, status: "done", ts: 5000 + i });
  }
  for (let i = 0; i < 30; i++) {
    const id = (0x200 + i).toString(16).padStart(8, "0");
    log += line({ op: "add", id, kind: "task", text: `a${i}`, ts: 100 + i }) + line({ op: "status", id, status: "done", ts: 100 + i }) + line({ op: "meta", id, archived: true, ts: 200 + i });
  }
  writeFileSync(p, log);
  const before = viewOf(foldIdeas(log).items).items;
  const res = compactIdeas(dir, "webui-test-1");
  assert.equal(res.result, "ok");
  assert.equal(res.done, 60, "kept items with status done: 30 archived + 30 other");
  assert.equal(res.live, 0);
  const after = readIdeas(dir, "webui-test-1")!;
  assert.equal(after.state, "ok");
  const kept = after.items;
  for (let i = 0; i < 30; i++) {
    const id = (0x200 + i).toString(16).padStart(8, "0");
    const it = kept.find((x) => x.id === id);
    assert.ok(it !== undefined, `archived ${id} kept`);
    assert.equal(it.archived, true, "archive flag survives compact");
    assert.equal(it.status, "done");
  }
  const oldest = (0x100).toString(16).padStart(8, "0");
  assert.ok(!kept.some((x) => x.id === oldest), "oldest non-archived done dropped");
  assert.equal(kept.filter((x) => x.status === "done" && x.archived !== true).length, 30);
  assert.deepEqual(viewOf(kept).items, before, "the visible list is the same before and after compact");
});
