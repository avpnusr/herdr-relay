// The upload store ([lc32] T3): content-addressed files `<16 hex>.(png|jpg)` under
// <home>/.local/share/herdr-webui/uploads, the ideas/backgrounds dir rules, ONE
// synchronous section: sweep (temps > 10 min, files > 7 days), mtime refresh on a
// re-upload, cap 64 with the 15-minute no-evict rule. Fake clock throughout; every
// age row sets mtimes with utimesSync relative to the injected now (the pitfall).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UPLOAD_GC_AGE_MS, UPLOAD_KEEP_MS, UPLOAD_MAX_BYTES, UPLOAD_MAX_FILES, UPLOAD_TEMP_AGE_MS, createUploadStore, uploadStoreFor, uploadsDir, type UploadStore } from "./uploadstore.ts";

const homes: string[] = [];
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-upstore-"));
  homes.push(d);
  return d;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const V = "0123456789abcdef";
const V2 = "fedcba9876543210";
const bytes = (n = 100): Buffer => Buffer.alloc(n, 7);
// A realistic ms base: /tmp is tmpfs, which silently clamps utimes to "now" for a
// NEGATIVE seconds value - with the 1e6 fixture clock every 7-day age would compute
// below the epoch and the plant would be a no-op. Ages up to 7 days stay positive here.
const T0 = 1_800_000_000_000;
const fileOf = (h: string, name: string): string => join(uploadsDir(h), name);
const mtime = (path: string, now: number, ageMs: number): void => {
  const s = (now - ageMs) / 1000;
  utimesSync(path, s, s);
};
const plant = (h: string, name: string, now: number, ageMs: number, size = 10): void => {
  mkdirSync(uploadsDir(h), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h, name), Buffer.alloc(size, 3), { mode: 0o600 });
  mtime(fileOf(h, name), now, ageMs);
};

test("the constants and the dir derivation", () => {
  assert.equal(UPLOAD_MAX_BYTES, 3 * 1024 * 1024);
  assert.equal(UPLOAD_MAX_FILES, 64);
  assert.equal(UPLOAD_GC_AGE_MS, 7 * 24 * 3600_000);
  assert.equal(UPLOAD_KEEP_MS, 15 * 60_000);
  assert.equal(UPLOAD_TEMP_AGE_MS, 10 * 60_000);
  assert.equal(uploadsDir("/tmp/x/"), uploadsDir("/tmp/x"), "one canonical form");
  assert.ok(uploadsDir(home()).endsWith(".local/share/herdr-webui/uploads"));
});

test("put stores the exact bytes at the realpath'd path, 0600 in a 0700 dir; jpg gives .jpg", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  const oldUmask = process.umask(0o000);
  try {
    const r = s.put(bytes(100), V, "png");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.ok && r.path, join(realpathSync(h), ".local", "share", "herdr-webui", "uploads", `${V}.png`));
    assert.deepEqual(readFileSync(fileOf(h, `${V}.png`), null), bytes(100), "the exact bytes");
    assert.equal(lstatSync(fileOf(h, `${V}.png`)).mode & 0o777, 0o600);
    assert.equal(lstatSync(uploadsDir(h)).mode & 0o777, 0o700);
    const r2 = s.put(bytes(50), V2, "jpg");
    assert.ok(r2.ok && r2.path.endsWith(`${V2}.jpg`), ".jpg for a JPEG");
  } finally {
    process.umask(oldUmask);
  }
});

test("a bad v or type never reaches a path: failed, nothing created", () => {
  const h = home();
  const s = createUploadStore({ home: h, now: () => T0 });
  for (const v of ["../x", "0123456789abcde", "0123456789ABCDEF", "0123456789abcdef0", "", "0123456789abcde.png"]) {
    const r = s.put(bytes(), v, "png");
    assert.ok(!r.ok, `v ${v} refused`);
  }
  for (const type of ["gif", "png/../x", "PNG", "", "jpeg"] as const) {
    const r = s.put(bytes(), V, type as "png");
    assert.ok(!r.ok, `type ${type} refused`);
  }
  assert.ok(!existsSync(uploadsDir(h)), "not even the directory was created");
});

test("a re-upload refreshes the mtime through a read-only fd: one file, never swept while young", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  assert.ok(s.put(bytes(), V, "png").ok);
  mtime(fileOf(h, `${V}.png`), t.v, 6 * 24 * 3600_000 + 23 * 3600_000); // 6 d 23 h old
  const again = s.put(bytes(), V, "png");
  assert.ok(again.ok && again.path.endsWith(`${V}.png`), "the same path, no duplicate");
  assert.equal(readdirSync(uploadsDir(h)).length, 1, "still ONE file");
  assert.equal(statSync(fileOf(h, `${V}.png`)).mtimeMs, t.v, "the mtime is now");
  t.v += 2 * 24 * 3600_000; // 2 days later: 8 d 23 h since the ORIGINAL write - swept without the refresh
  assert.ok(s.put(bytes(20), V2, "png").ok);
  assert.ok(existsSync(fileOf(h, `${V}.png`)), "the refreshed file survived the sweep");
  // the refresh needs no write permission (0400)
  chmodSync(fileOf(h, `${V}.png`), 0o400);
  const r3 = s.put(bytes(), V, "png");
  assert.ok(r3.ok, "a read-only file is refreshed through the fd");
});

test("the 7-day sweep and the 10-minute temp sweep; foreign names never touched, never counted", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  plant(h, "aaaaaaaaaaaaaaaa.png", t.v, UPLOAD_GC_AGE_MS + 1000); // 7 d + 1 s
  plant(h, "bbbbbbbbbbbbbbbb.png", t.v, 6 * 24 * 3600_000 + 23 * 3600_000); // 6 d 23 h
  mkdirSync(uploadsDir(h), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h, ".cccccccccccccccc.deadbeef.tmp"), "old temp", { mode: 0o600 });
  writeFileSync(fileOf(h, ".dddddddddddddddd.cafef00d.tmp"), "young temp", { mode: 0o600 });
  mtime(fileOf(h, ".cccccccccccccccc.deadbeef.tmp"), t.v, UPLOAD_TEMP_AGE_MS + 60_000);
  mtime(fileOf(h, ".dddddddddddddddd.cafef00d.tmp"), t.v, 9 * 60_000);
  // 64 foreign names: never touched, never counted (the cap cannot see them)
  for (let i = 0; i < 60; i++) plant(h, `notes-${i}.txt`, t.v, 20 * 60_000);
  plant(h, "X.png", t.v, 20 * 60_000);
  plant(h, "0123456789ABCDEF.png", t.v, 20 * 60_000);
  plant(h, "0123456789abcdef.gif", t.v, 20 * 60_000);
  plant(h, "0123456789abcdef.png.bak", t.v, 20 * 60_000);
  assert.ok(s.put(bytes(), V, "png").ok, "the foreign names do not bind the cap");
  const names = readdirSync(uploadsDir(h));
  assert.ok(!names.includes("aaaaaaaaaaaaaaaa.png"), "the 7-day file was swept");
  assert.ok(!names.includes(".cccccccccccccccc.deadbeef.tmp"), "the 11-minute temp was swept");
  assert.ok(names.includes("bbbbbbbbbbbbbbbb.png"), "the 6 d 23 h file stays");
  assert.ok(names.includes(".dddddddddddddddd.cafef00d.tmp"), "the 9-minute temp stays");
  for (const keep of ["notes-0.txt", "X.png", "0123456789ABCDEF.png", "0123456789abcdef.gif", "0123456789abcdef.png.bak"]) {
    assert.ok(names.includes(keep), `${keep} never touched`);
  }
});

test("the cap: the oldest file older than 15 minutes is evicted; only-young answers full; nothing else moves", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  // 64 files 20 min old with distinct mtimes: the OLDEST (largest age = i=0) goes
  for (let i = 0; i < 64; i++) plant(h, `${(i * 7 + 1).toString(16).padStart(16, "0")}.png`, t.v, 20 * 60_000 + (64 - i) * 1000);
  const oldest = `${(1).toString(16).padStart(16, "0")}.png`; // i=0 has the largest age
  const r = s.put(bytes(), V, "png");
  assert.ok(r.ok, "the cap evicted one");
  assert.ok(!existsSync(fileOf(h, oldest)), "exactly the oldest was evicted");
  assert.equal(readdirSync(uploadsDir(h)).filter((n) => /^[0-9a-f]{16}\.(png|jpg)$/.test(n)).length, 64, "the count stays 64");
  // a name tie: same mtime -> the lexicographically first name goes
  const h2 = home();
  const s2 = createUploadStore({ home: h2, now: () => t.v });
  for (let i = 0; i < 64; i++) plant(h2, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 20 * 60_000);
  assert.ok(s2.put(bytes(), V, "png").ok);
  assert.ok(!existsSync(fileOf(h2, `${(1).toString(16).padStart(16, "0")}.png`)), "the name tie-break evicts the first name");
  // 64 files, the oldest 14 min: full, NOTHING deleted
  const h3 = home();
  const s3 = createUploadStore({ home: h3, now: () => t.v });
  for (let i = 0; i < 64; i++) plant(h3, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 14 * 60_000);
  const full = s3.put(bytes(), V, "png");
  assert.ok(!full.ok && full.why === "full", "only young files: full, no eviction");
  assert.equal(readdirSync(uploadsDir(h3)).length, 64, "nothing deleted");
  // 64 with ONE 16-min file: only that one is evicted
  const h4 = home();
  const s4 = createUploadStore({ home: h4, now: () => t.v });
  for (let i = 0; i < 63; i++) plant(h4, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 5 * 60_000);
  plant(h4, "ffffffffffffffff.png", t.v, 16 * 60_000);
  assert.ok(s4.put(bytes(), V, "png").ok);
  assert.ok(!existsSync(fileOf(h4, "ffffffffffffffff.png")), "the one old file evicted");
  assert.equal(readdirSync(uploadsDir(h4)).filter((n) => /^[0-9a-f]{16}\.(png|jpg)$/.test(n)).length, 64);
  // 63 files: no eviction at all
  const h5 = home();
  const s5 = createUploadStore({ home: h5, now: () => t.v });
  for (let i = 0; i < 63; i++) plant(h5, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 5 * 60_000);
  assert.ok(s5.put(bytes(), V, "png").ok);
  assert.equal(readdirSync(uploadsDir(h5)).filter((n) => /^[0-9a-f]{16}\.(png|jpg)$/.test(n)).length, 64, "no eviction under the cap");
});

test("refusals: symlinked dir, loose dir, uploads-is-a-file, symlink/FIFO/dir at the name - never followed, never blocking", () => {
  const outside = mkdtempSync(join(tmpdir(), "hw-up-out-"));
  // the dir replaced by a symlink
  const h1 = home();
  mkdirSync(uploadsDir(h1), { recursive: true, mode: 0o700 });
  rmSync(uploadsDir(h1), { recursive: true, force: true });
  symlinkSync(outside, uploadsDir(h1));
  assert.ok(!createUploadStore({ home: h1, now: () => T0 }).put(bytes(), V, "png").ok, "a symlinked dir fails");
  // a loose dir
  const h2 = home();
  mkdirSync(uploadsDir(h2), { recursive: true, mode: 0o700 });
  chmodSync(uploadsDir(h2), 0o755);
  assert.ok(!createUploadStore({ home: h2, now: () => T0 }).put(bytes(), V, "png").ok, "a 0755 dir fails");
  // uploads is a plain file
  const h3 = home();
  mkdirSync(join(h3, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(uploadsDir(h3), "x");
  assert.ok(!createUploadStore({ home: h3, now: () => T0 }).put(bytes(), V, "png").ok, "uploads-as-file fails");
  // a SYMLINK at <v>.png: never followed, never replaced, the decoy untouched
  const h4 = home();
  const s4 = createUploadStore({ home: h4, now: () => T0 });
  writeFileSync(join(h4, "decoy"), "DECOY");
  mkdirSync(uploadsDir(h4), { recursive: true, mode: 0o700 });
  symlinkSync(join(h4, "decoy"), fileOf(h4, `${V}.png`));
  const sym = s4.put(bytes(), V, "png");
  assert.ok(!sym.ok, "a symlink at the name fails");
  assert.equal(readFileSync(join(h4, "decoy"), "utf8"), "DECOY", "the target is untouched");
  assert.ok(lstatSync(fileOf(h4, `${V}.png`)).isSymbolicLink(), "the symlink itself stays");
  // a FIFO at the name: no hang
  const h5 = home();
  mkdirSync(uploadsDir(h5), { recursive: true, mode: 0o700 });
  assert.equal(spawnSync("mkfifo", [fileOf(h5, `${V2}.png`)]).status, 0, "mkfifo available");
  const t5 = { v: T0 };
  assert.ok(!createUploadStore({ home: h5, now: () => t5.v }).put(bytes(), V2, "png").ok, "a FIFO fails without blocking");
  // a DIRECTORY named like an upload: skipped by the sweep and the count
  const h6 = home();
  const t6 = { v: T0 };
  const s6 = createUploadStore({ home: h6, now: () => t6.v });
  mkdirSync(uploadsDir(h6), { recursive: true, mode: 0o700 });
  mkdirSync(fileOf(h6, `${V}.png`));
  mtime(fileOf(h6, `${V}.png`), t6.v, 30 * 24 * 3600_000); // a month old, still never touched
  assert.ok(s6.put(bytes(), V2, "png").ok, "the directory does not bind the cap");
  assert.ok(existsSync(fileOf(h6, `${V}.png`)), "the directory was not evicted or swept");
});

test("a failing write: failed, no temp left behind (skipped as root)", () => {
  if (process.getuid?.() === 0) return;
  const h = home();
  const s = createUploadStore({ home: h, now: () => T0 });
  assert.ok(s.put(bytes(), V, "png").ok);
  chmodSync(uploadsDir(h), 0o500); // appends to the EXISTING file would work; a NEW file cannot be created
  assert.ok(!s.put(bytes(), V2, "png").ok, "the read-only dir refuses a new file");
  assert.deepEqual(readdirSync(uploadsDir(h)).filter((n) => n.endsWith(".tmp")), [], "no temp left");
  chmodSync(uploadsDir(h), 0o700);
  assert.ok(s.put(bytes(5), V2, "png").ok, "recovered");
});

test("source row + uploadStoreFor honours the injected clock", () => {
  const src = readFileSync(new URL("./uploadstore.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bawait\b|\basync\b/.test(code), "one synchronous section");
  assert.ok(!/fs\/promises/.test(code), "no promise fs");
  assert.ok(code.includes("fsyncSync"), "fsynced before the rename");
  // uploadStoreFor(home, now): the GC rows work through the helper too
  const h = home();
  const t = { v: T0 };
  const s = uploadStoreFor(h, () => t.v);
  plant(h, "aaaaaaaaaaaaaaaa.png", t.v, UPLOAD_GC_AGE_MS + 1000);
  assert.ok(s.put(bytes(), V, "png").ok);
  assert.ok(!existsSync(fileOf(h, "aaaaaaaaaaaaaaaa.png")), "the helper's store sweeps with the fake clock");
});

// --- the secrev fix: one clock model, future-dated files, no data lost for nothing ---

test("future-dated files are never SWEPT; at the cap they are the first eviction (a backwards clock step never locks, never loses below the cap)", () => {
  // a file dated 1 year ahead SURVIVES a put into a small store: the retention sweep uses the real age
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  plant(h, "aaaaaaaaaaaaaaaa.png", t.v, -365 * 24 * 3600_000); // dated 1 year AHEAD
  assert.ok(s.put(bytes(), V, "png").ok);
  assert.ok(existsSync(fileOf(h, "aaaaaaaaaaaaaaaa.png")), "the future-dated file survives below the cap");
  // 64 files dated up to 1 h ahead: not swept, but the CAP sees them as old - a put evicts
  // exactly ONE (all infinitely old: the name tie-break picks the first name) and succeeds
  const h2 = home();
  const s2 = createUploadStore({ home: h2, now: () => t.v });
  for (let i = 0; i < 64; i++) plant(h2, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, -(60 - i) * 60_000);
  const r2 = s2.put(bytes(), V, "png");
  assert.ok(r2.ok, "the skewed cap evicts instead of answering full");
  assert.ok(!existsSync(fileOf(h2, "0000000000000001.png")), "the name tie-break evicted the first name");
  assert.equal(readdirSync(uploadsDir(h2)).filter((n) => /^[0-9a-f]{16}\.(png|jpg)$/.test(n)).length, 64, "exactly one eviction");
  assert.ok(existsSync(fileOf(h2, "0000000000000040.png")), "the one within the 60 s tolerance is young: kept");
});

test("a fresh put is stamped with the STORE's clock: young under any clock, never swept by a later put", () => {
  const h = home();
  const t = { v: 1_000_000 }; // the fixture clock: a stamp here is 1970 - still 'young' under that clock
  const s = createUploadStore({ home: h, now: () => t.v });
  assert.ok(s.put(bytes(), V, "png").ok);
  assert.equal(statSync(fileOf(h, `${V}.png`)).mtimeMs, t.v, "stamped with the store's clock, not the fs clock");
  assert.ok(s.put(bytes(), V2, "png").ok, "a later put does not sweep the 1970-stamped file");
  assert.ok(existsSync(fileOf(h, `${V}.png`)));
  // and it is not evictable: V and V2 are already stored (2 files), so 61 YOUNG plants + one
  // old = 64; the cap evicts only the OLD one
  for (let i = 0; i < 61; i++) plant(h, `${(i + 2).toString(16).padStart(16, "0")}.png`, t.v, 5 * 60_000);
  plant(h, "ffffffffffffffff.png", t.v, 16 * 60_000); // one old file
  const r = s.put(bytes(), "9999999999999999", "png");
  assert.ok(r.ok, "the cap bound");
  assert.ok(!existsSync(fileOf(h, "ffffffffffffffff.png")), "the OLD file evicted");
  assert.ok(existsSync(fileOf(h, `${V}.png`)), "the 1970-stamped fresh file is young: kept");
});

test("70 files with only 1 old: full and NOTHING deleted (no data lost for nothing)", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  for (let i = 0; i < 69; i++) plant(h, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 5 * 60_000);
  plant(h, "ffffffffffffffff.png", t.v, 20 * 60_000); // one old among 70
  const r = s.put(bytes(), V, "png");
  assert.ok(!r.ok && r.why === "full", "evicting the one old file cannot free the cap");
  assert.equal(readdirSync(uploadsDir(h)).length, 70, "nothing was deleted");
  assert.ok(existsSync(fileOf(h, "ffffffffffffffff.png")), "the old file survives too");
});

// --- the T4-fix rows: the outer temp, the eviction order ---

test("source rows: the temp variable is never shadowed, the eviction sorts by effective age", () => {
  const src = readFileSync(new URL("./uploadstore.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/const temp\s*=/.test(code), "the outer catch must see the temp: no shadowing const");
  assert.ok(/eligible\.sort\(\(a, b\) => effAge\(t, b\.mtimeMs\) - effAge\(t, a\.mtimeMs\)/.test(code), "oldest effective age first");
});

test("the eviction prefers the oldest EFFECTIVE age: an old file goes before a near-future young one", () => {
  const h = home();
  const t = { v: T0 };
  const s = createUploadStore({ home: h, now: () => t.v });
  for (let i = 0; i < 62; i++) plant(h, `${(i + 1).toString(16).padStart(16, "0")}.png`, t.v, 5 * 60_000);
  plant(h, "eeeeeeeeeeeeeeee.png", t.v, -30_000); // 30 s in the FUTURE: inside the 60 s tolerance -> young, never evicted
  plant(h, "ffffffffffffffff.png", t.v, 20 * 60_000); // the oldest effective age
  const r = s.put(bytes(), "9999999999999999", "png");
  assert.ok(r.ok, "the cap bound");
  assert.ok(!existsSync(fileOf(h, "ffffffffffffffff.png")), "the 20-minute file was evicted first");
  assert.ok(existsSync(fileOf(h, "eeeeeeeeeeeeeeee.png")), "the near-future young file is kept");
});

test("source pin: main.ts and http-fixture.ts each call uploadStoreFor exactly once", () => {
  for (const file of ["./main.ts", "./http-fixture.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal(src.split("uploadStoreFor(").length - 1, 1, `${file}: the ONE wiring`);
  }
});
