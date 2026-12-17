import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupError } from "./format.ts";
import { readPassphrase, type TtyIn, type TtyOut } from "./passphrase.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-pass-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const fakeInput = (): { input: TtyIn & EventEmitter; raw: boolean[]; type(text: string): void } => {
  const raw: boolean[] = [];
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    setRawMode: (on: boolean): void => { raw.push(on); },
    resume: (): void => {},
  }) as TtyIn & EventEmitter;
  return { input, raw, type: (text: string): void => { input.emit("data", Buffer.from(text, "utf8")); } };
};

const fakeOutput = (): { output: TtyOut; writes: string[] } => {
  const writes: string[] = [];
  return { output: { write: (s: string): void => { writes.push(s); } }, writes };
};

const errOf = async (p: Promise<unknown>): Promise<string> => {
  try { await p; } catch (e) {
    assert.ok(e instanceof BackupError, `expected BackupError, got ${String(e)}`);
    return (e as Error).message;
  }
  throw new Error("expected BackupError, resolved instead");
};

// a real terminal types slower than a microtask: let the next readLine install its data listener
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

test("file with one trailing \\n or \\r\\n equals the same text typed on a terminal", async () => {
  const dir = tmp();
  const f1 = join(dir, "pw1");
  writeFileSync(f1, "s3cret!\n", { mode: 0o600 });
  chmodSync(f1, 0o600);
  const f2 = join(dir, "pw2");
  writeFileSync(f2, "s3cret!\r\n", { mode: 0o600 });
  chmodSync(f2, 0o600);
  const fromFile = await readPassphrase({ file: f1, confirm: false, uid: process.getuid?.() });
  const fromFile2 = await readPassphrase({ file: f2, confirm: false, uid: process.getuid?.() });
  const f = fakeInput();
  const out = fakeOutput();
  const p = readPassphrase({ confirm: false, input: f.input, output: out.output });
  f.type("s3cret!\r");
  const typed = await p;
  assert.deepEqual(typed, fromFile);
  assert.deepEqual(typed, fromFile2);
});

test("only ONE trailing newline is stripped (two newlines keep one)", async () => {
  const dir = tmp();
  const f = join(dir, "pw");
  writeFileSync(f, "pw\n\n", { mode: 0o600 });
  chmodSync(f, 0o600);
  const got = await readPassphrase({ file: f, confirm: false, uid: process.getuid?.() });
  assert.deepEqual(got, Buffer.from("pw\n", "utf8"));
});

test("leading and trailing spaces are kept", async () => {
  const dir = tmp();
  const f = join(dir, "pw");
  writeFileSync(f, "  pw  \n", { mode: 0o600 });
  chmodSync(f, 0o600);
  const got = await readPassphrase({ file: f, confirm: false, uid: process.getuid?.() });
  assert.deepEqual(got, Buffer.from("  pw  ", "utf8"));
});

test("file must be mode 0600, own uid, regular, not a symlink (each refused with the fixed text)", async () => {
  const dir = tmp();
  const fixed = "passphrase file must be a regular file of yours with mode 0600";
  const f = join(dir, "pw");
  writeFileSync(f, "pw\n", { mode: 0o600 });
  chmodSync(f, 0o644);
  assert.equal(await errOf(readPassphrase({ file: f, confirm: false, uid: process.getuid?.() })), fixed);
  chmodSync(f, 0o600);
  assert.equal(await errOf(readPassphrase({ file: f, confirm: false, uid: (process.getuid?.() ?? -1) + 1 })), fixed);
  const link = join(dir, "link");
  symlinkSync(f, link);
  assert.equal(await errOf(readPassphrase({ file: link, confirm: false, uid: process.getuid?.() })), fixed);
});

test("missing file says not found", async () => {
  assert.equal(await errOf(readPassphrase({ file: join(tmp(), "nope"), confirm: false })), "passphrase file not found");
});

test("empty refused (file and terminal)", async () => {
  const dir = tmp();
  const f = join(dir, "pw");
  writeFileSync(f, "\n", { mode: 0o600 });
  chmodSync(f, 0o600);
  assert.equal(await errOf(readPassphrase({ file: f, confirm: false, uid: process.getuid?.() })), "passphrase is empty");
  const fi = fakeInput();
  const out = fakeOutput();
  const p = readPassphrase({ confirm: false, input: fi.input, output: out.output });
  fi.type("\r");
  assert.equal(await errOf(p), "passphrase is empty");
});

test("a file is its own confirmation (confirm is ignored in file mode)", async () => {
  const dir = tmp();
  const f = join(dir, "pw");
  writeFileSync(f, "pw\n", { mode: 0o600 });
  chmodSync(f, 0o600);
  assert.deepEqual(await readPassphrase({ file: f, confirm: true, uid: process.getuid?.() }), Buffer.from("pw", "utf8"));
});

test("minLength counts characters (a 12-character passphrase of multi-byte letters passes at minLength 12)", async () => {
  const dir = tmp();
  const ok = join(dir, "ok");
  writeFileSync(ok, "äöüäöüäöüäöü\n", { mode: 0o600 });
  chmodSync(ok, 0o600);
  assert.deepEqual(await readPassphrase({ file: ok, confirm: false, minLength: 12, uid: process.getuid?.() }), Buffer.from("äöüäöüäöüäöü", "utf8"));
  const short = join(dir, "short");
  writeFileSync(short, "äöüäöüäöüä\n", { mode: 0o600 });
  chmodSync(short, 0o600);
  assert.equal(await errOf(readPassphrase({ file: short, confirm: false, minLength: 12, uid: process.getuid?.() })), "passphrase must be at least 12 characters");
});

test("confirm mismatch refused", async () => {
  const f = fakeInput();
  const out = fakeOutput();
  const p = readPassphrase({ confirm: true, input: f.input, output: out.output });
  f.type("pw\r");
  await tick();
  f.type("px\r");
  assert.equal(await errOf(p), "passphrases do not match");
});

test("no tty and no file refused", async () => {
  const fixed = "no terminal: use --passphrase-file";
  assert.equal(await errOf(readPassphrase({ confirm: false, input: { isTTY: false, on: (): void => {}, off: (): void => {} }, output: fakeOutput().output })), fixed);
  assert.equal(await errOf(readPassphrase({ confirm: false })), fixed);
});

test("typed text is never written to the output", async () => {
  const f = fakeInput();
  const out = fakeOutput();
  const p = readPassphrase({ confirm: true, input: f.input, output: out.output });
  f.type("topsecret\r");
  await tick();
  f.type("topsecret\r");
  await p;
  const all = out.writes.join("");
  assert.ok(all.includes("Passphrase: "));
  assert.ok(all.includes("Repeat passphrase: "));
  assert.ok(!all.includes("topsecret"), "the passphrase must never be echoed");
});

test("backspace removes one character incl. a multi-byte one", async () => {
  const f = fakeInput();
  const out = fakeOutput();
  const p = readPassphrase({ confirm: false, input: f.input, output: out.output });
  f.type("abä\x7fc\r");
  assert.deepEqual(await p, Buffer.from("abc", "utf8"));
  const f2 = fakeInput();
  const p2 = readPassphrase({ confirm: false, input: f2.input, output: fakeOutput().output });
  f2.type("ä\x7f\x7f\r");
  assert.equal(await errOf(p2), "passphrase is empty");
});

test("backspace removes one astral code point; an escape sequence split across two chunks never leaks", async () => {
  const f = fakeInput();
  const p = readPassphrase({ confirm: false, input: f.input, output: fakeOutput().output });
  f.type("a\u{1F600}");
  f.type("\x7f\r");
  assert.deepEqual(await p, Buffer.from("a", "utf8"));

  const f2 = fakeInput();
  const p2 = readPassphrase({ confirm: false, input: f2.input, output: fakeOutput().output });
  f2.type("pw\x1b");
  f2.type("[A\x1b[1;5");
  f2.type("R\x1bOC\r");
  assert.deepEqual(await p2, Buffer.from("pw", "utf8"));
});

test("Ctrl-C cancels (\\x03 and \\x04)", async () => {
  const f = fakeInput();
  const p = readPassphrase({ confirm: false, input: f.input, output: fakeOutput().output });
  f.type("\x03");
  assert.equal(await errOf(p), "cancelled");
  const f2 = fakeInput();
  const p2 = readPassphrase({ confirm: false, input: f2.input, output: fakeOutput().output });
  f2.type("\x04");
  assert.equal(await errOf(p2), "cancelled");
});

test("raw mode is restored after success, mismatch, cancel and an exception thrown by the input; the exit handler is removed", async () => {
  const exitBefore = process.listenerCount("exit");
  const success = fakeInput();
  const p1 = readPassphrase({ confirm: false, input: success.input, output: fakeOutput().output });
  success.type("a");
  await new Promise((r) => setImmediate(r));
  assert.equal(process.listenerCount("exit"), exitBefore + 1, "the exit safety handler is installed while raw mode is on");
  success.type("\r");
  await p1;
  assert.deepEqual(success.raw, [true, false]);
  assert.equal(process.listenerCount("exit"), exitBefore, "the exit handler is removed after success");

  const mismatch = fakeInput();
  const p2 = readPassphrase({ confirm: true, input: mismatch.input, output: fakeOutput().output });
  mismatch.type("pw\r");
  await tick();
  mismatch.type("px\r");
  await errOf(p2);
  assert.deepEqual(mismatch.raw, [true, false, true, false]); // one enable/restore pair per prompt
  assert.equal(process.listenerCount("exit"), exitBefore);

  const cancel = fakeInput();
  const p3 = readPassphrase({ confirm: false, input: cancel.input, output: fakeOutput().output });
  cancel.type("\x03");
  await errOf(p3);
  assert.deepEqual(cancel.raw, [true, false]);
  assert.equal(process.listenerCount("exit"), exitBefore);

  const boom = fakeInput();
  (boom.input as unknown as { setRawMode: (on: boolean) => void }).setRawMode = () => { throw new Error("boom"); };
  await assert.rejects(readPassphrase({ confirm: false, input: boom.input, output: fakeOutput().output }), /boom/);
  assert.equal(process.listenerCount("exit"), exitBefore, "the exit handler is removed when the input throws");
});

test("a multi-byte character split across two chunks is decoded", async () => {
  const f = fakeInput();
  const p = readPassphrase({ confirm: false, input: f.input, output: fakeOutput().output });
  f.input.emit("data", Buffer.from([0xc3]));
  f.input.emit("data", Buffer.from([0xa4, 0x0d]));
  assert.deepEqual(await p, Buffer.from("ä", "utf8"));
});

test("Ctrl-C always cancels, also after typing; \\x04 only cancels on an empty buffer", async () => {
  const f = fakeInput();
  const p = readPassphrase({ confirm: false, input: f.input, output: fakeOutput().output });
  f.type("secret");
  f.type("\x03");
  assert.equal(await errOf(p), "cancelled");
  // \x04 with a non-empty buffer is ignored, the rest of the line is kept
  const f2 = fakeInput();
  const p2 = readPassphrase({ confirm: false, input: f2.input, output: fakeOutput().output });
  f2.type("secret");
  f2.type("\x04abc\r");
  assert.deepEqual(await p2, Buffer.from("secretabc", "utf8"));
});

test("arrow keys, Delete and SS3 sequences never enter the passphrase", async () => {
  const f = fakeInput();
  const p = readPassphrase({ confirm: false, input: f.input, output: fakeOutput().output });
  f.type("\x1b[A\x1b[B\x1b[C\x1b[D\x1b[3~\x1b[1;5R\x1bOAab\x1bOBcd\x1b[Z\r");
  assert.deepEqual(await p, Buffer.from("abcd", "utf8"));
});
