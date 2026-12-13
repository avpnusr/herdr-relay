// Guarded tail reader tests [lc44]: real temp directories only, never the real ~/.pi.
// The host umask is 0002 (group-writable): every directory created here is chmod 0700 and
// every file 0600, because the reader refuses group/world-writable paths.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, closeSync, linkSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "conv-")));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const userLine = (text: string): string => JSON.stringify({ type: "message", message: { role: "user", content: text } });

const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const newDir = (name: string): string => {
  const p = join(root, name);
  mkdirSync(p);
  chmodSync(p, 0o700);
  return p;
};

const rejects = async (p: string, o?: { home?: string }): Promise<void> => {
  const r = await createConversationReader({ home: o?.home ?? base }).read(p, root);
  assert.deepEqual(r, { ok: false });
  assert.ok(!JSON.stringify(r).includes("jsonl"), `the path must not leak: ${JSON.stringify(r)}`);
};

test("happy path: renders user + assistant lines, version is 32 hex; the second read is cached", async () => {
  const p = newFile("a.jsonl", `${userLine("hello from the user")}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "assistant says hi" }] } })}\n`);
  const reader = createConversationReader({ home: base });
  const r1 = await reader.read(p, root);
  assert.ok(r1.ok);
  assert.ok(r1.text.includes("hello from the user"));
  assert.ok(r1.text.includes("assistant says hi"));
  assert.match(r1.version, /^[0-9a-f]{32}$/);
  assert.equal(r1.cached, false);
  const r2 = await reader.read(p, root);
  assert.ok(r2.ok);
  assert.equal(r2.cached, true);
  assert.equal(r2.version, r1.version);
  assert.equal(r2.text, r1.text);
});

test("cache invalidation on size change; LRU of 8 evicts the oldest", async () => {
  const p = newFile("b.jsonl", `${userLine("first")}\n`);
  const reader = createConversationReader({ home: base });
  const r1 = await reader.read(p, root);
  assert.ok(r1.ok);
  writeFileSync(p, `${userLine("first")}\n${userLine("second")}\n`);
  chmodSync(p, 0o600);
  const r2 = await reader.read(p, root);
  assert.ok(r2.ok);
  assert.equal(r2.cached, false);
  assert.notEqual(r2.version, r1.version);
  assert.ok(r2.text.includes("second"));

  const files: string[] = [];
  for (let i = 0; i < 9; i++) files.push(newFile(`lru${i}.jsonl`, `${userLine(`lru ${i}`)}\n`));
  for (const f of files) {
    const r = await reader.read(f, root);
    assert.ok(r.ok && !r.cached, f);
  }
  // T2: a hit must re-insert (move to most-recent), so the next eviction takes file 2, not file 1
  const rehit = await reader.read(files[1]!, root);
  assert.ok(rehit.ok && rehit.cached === true, "file 1 is a cache hit before the eviction");
  const extra = newFile("lru9.jsonl", `${userLine("lru 9")}\n`);
  const r9 = await reader.read(extra, root);
  assert.ok(r9.ok && r9.cached === false);
  const again1 = await reader.read(files[1]!, root);
  assert.ok(again1.ok && again1.cached === true, "the hit re-inserted file 1: it survives the eviction");
  const again2 = await reader.read(files[2]!, root);
  assert.ok(again2.ok && again2.cached === false, "file 2 was the LRU eviction victim");
  const first = await reader.read(files[0]!, root);
  assert.ok(first.ok && first.cached === false, "file 0 stayed evicted");
});

test("refusals: every hostile shape is exactly {ok:false} with no path leak", async () => {
  const outsideDir = join(base, ".pi", "other");
  mkdirSync(outsideDir);
  chmodSync(outsideDir, 0o700);
  const outsideFile = join(outsideDir, "out.jsonl");
  writeFileSync(outsideFile, `${userLine("outside")}\n`);
  chmodSync(outsideFile, 0o600);
  const alone = join(outsideDir, "alone.jsonl"); // nlink 1, own, private: only the "inside the root" rule can refuse it
  writeFileSync(alone, `${userLine("alone")}\n`);
  chmodSync(alone, 0o600);
  const plain = newFile("plain.txt", "not a conversation\n");
  const traversal = newFile("outside.jsonl", `${userLine("traversal")}\n`);
  symlinkSync(alone, join(root, "x.jsonl"));
  symlinkSync(plain, join(root, "y.jsonl"));
  linkSync(outsideFile, join(root, "h.jsonl"));
  newDir("d.jsonl");
  execFileSync("mkfifo", [join(root, "f.jsonl")]);
  newFile("empty.jsonl", "");
  const modeFile = newFile("mode.jsonl", `${userLine("mode")}\n`);
  const foreignTarget = newFile("foreign.jsonl", `${userLine("foreign")}\n`);
  const secret = newFile("secretname.jsonl", `${userLine("secret")}\n`);
  try {
    // positive control: with the root private, the same setup reads a good file, so every refusal below is for its own reason
    const control = await createConversationReader({ home: base }).read(secret, root);
    assert.equal(control.ok, true, "the control file reads with a private root");
    // C4 positive control of its own: a file whose NAME starts with '..' is not a traversal
    const dotsFile = newFile("..odd.jsonl", `${userLine("dots")}\n`);
    const dots = await createConversationReader({ home: base }).read(dotsFile, root);
    assert.ok(dots.ok, "..odd.jsonl reads: only the exact component '..' is traversal");
    await rejects("relative.jsonl"); // not absolute — defence in depth (realpath would refuse too)
    await rejects(join(root, "plain.txt")); // no .jsonl
    await rejects(join(root, "a\u0000.jsonl")); // NUL — defence in depth (realpath would refuse too)
    await rejects(`/${"a".repeat(4090)}.jsonl`); // 4097 chars WITH the suffix, so MAX_PATH refuses it (without the length rule realpath would give ENAMETOOLONG anyway)
    // C2 proof: lexically outside but realpath INSIDE (a symlinked root path) is refused before resolving
    symlinkSync(root, join(base, ".pi", "link-sessions"));
    await rejects(join(root, "..", "..", "link-sessions", "a.jsonl"));
    // C2: a sibling directory that does not exist — refused without a realpath call
    await rejects(join(root, "..", "sibling-missing", "x.jsonl"));
    await rejects(outsideFile); // outside the root, inside home
    await rejects(alone); // outside the root, nothing else wrong with it
    await rejects(join(root, "..", "..", "other", "alone.jsonl")); // traversal to a real file outside
    await rejects(join(root, "x.jsonl")); // symlink to outside
    await rejects(join(root, "y.jsonl")); // symlink to a non-.jsonl file
    await rejects(join(root, "h.jsonl")); // hard link: nlink 2
    await rejects(join(root, "d.jsonl")); // a directory
    await rejects(join(root, "empty.jsonl")); // size 0
    chmodSync(modeFile, 0o664);
    await rejects(modeFile); // group-writable
    chmodSync(modeFile, 0o666);
    await rejects(modeFile); // world-writable
    chmodSync(modeFile, 0o600);
    const foreign = createConversationReader({ uid: (process.getuid?.() ?? 0) + 1, home: base });
    // refused at the ROOT owner check; a foreign-owned FILE cannot be created without chown, so the root is what this case exercises
    assert.deepEqual(await foreign.read(foreignTarget, root), { ok: false });
    chmodSync(root, 0o777);
    await rejects(secret); // world-writable root
    chmodSync(root, 0o775);
    await rejects(secret); // group-writable root
    chmodSync(root, 0o700);
    // a root outside home (a different home)
    const otherHome = realpathSync(mkdtempSync(join(tmpdir(), "conv-home-")));
    chmodSync(otherHome, 0o700);
    try {
      const r = await createConversationReader({ home: otherHome }).read(secret, root);
      assert.deepEqual(r, { ok: false });
    } finally {
      rmSync(otherHome, { recursive: true, force: true });
    }
    await rejects(join(root, "missing.jsonl")); // path does not exist
    const noleak = await createConversationReader({ home: base }).read(join(root, "leak-check-secretname.jsonl"), root);
    assert.deepEqual(noleak, { ok: false });
    assert.ok(!JSON.stringify(noleak).includes("secretname"), "no path fragment in the failure");
  } finally {
    chmodSync(root, 0o700);
  }
});

test("a FIFO read returns instead of hanging", { timeout: 5000 }, async () => {
  const p = join(root, "hanging.jsonl");
  execFileSync("mkfifo", [p]);
  await rejects(p);
});

test("tail: a ~9.5 MiB file of invisible entries drops the FIRST line in the reader window; one huge line gives empty text", async () => {
  // assistant entries with ONLY a thinking block render to nothing, so the output is tiny:
  // the missing FIRST-MARK can only be the reader's 8 MiB window, never the renderer cap
  const think = JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "t".repeat(1000) }] } });
  const lines: string[] = [userLine("FIRST-MARK")];
  for (let i = 0; i < 9500; i++) lines.push(think);
  lines.push(userLine("LAST-MARK"));
  const p = newFile("big.jsonl", lines.join("\n") + "\n");
  const reader = createConversationReader({ home: base });
  const r = await reader.read(p, root);
  assert.ok(r.ok);
  assert.equal(r.truncated, true);
  assert.ok(r.text.includes("LAST-MARK"), "the LAST line survives");
  assert.ok(!r.text.includes("FIRST-MARK"), "the FIRST line is cut");

  const huge = newFile("oneline.jsonl", "a".repeat(9 * 1024 * 1024)); // one line, no newline
  const r2 = await reader.read(huge, root);
  assert.ok(r2.ok);
  assert.equal(r2.text, "");
  assert.equal(r2.truncated, true);
});

test("a line that is not JSON in the middle is skipped, the others render", async () => {
  const p = newFile("mixed.jsonl", `${userLine("before")}\nthis is not json\n${userLine("after")}\n`);
  const r = await createConversationReader({ home: base }).read(p, root);
  assert.ok(r.ok);
  assert.ok(r.text.includes("before"));
  assert.ok(r.text.includes("after"));
});
