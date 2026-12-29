// The background file store (terminal backgrounds spec, T3): content-addressed files under
// <home>/.local/share/herdr-webui/backgrounds, directory rules like the ideas store, ONE
// synchronous write section, GC of unreferenced orphans and leftover temps. Every path is
// built from a validated 16-hex v; nothing client-controlled ever reaches the disk.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { BG_GC_AGE_MS, BG_MAX_FILES, backgroundStoreFor, backgroundsDir, createBackgroundStore, type BackgroundStore } from "./backgroundstore.ts";
import { JPEG_MAX_BYTES } from "./jpegstrip.ts";
import { jpeg } from "./jpegfixture.ts";

const homes: string[] = [];
const home = (): string => {
  const d = tmpDir("hw-bgstore-");
  homes.push(d);
  return d;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const vOf = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 16);
const fileOf = (h: string, v: string): string => join(backgroundsDir(h), `${v}.jpg`);
const store = (h: string, o: { referenced?: () => Set<string>; now?: () => number } = {}): BackgroundStore =>
  createBackgroundStore({ home: h, referenced: o.referenced ?? (() => new Set()), now: o.now });

test("the dir is 0700 and every stored file 0600 even under a lax umask", () => {
  const h = home();
  const oldUmask = process.umask(0o000);
  try {
    const s = store(h);
    const bytes = jpeg();
    const v = vOf(bytes);
    assert.equal(s.put(bytes, v), "ok");
    assert.equal(lstatSync(backgroundsDir(h)).mode & 0o777, 0o700, "dir 0700");
    assert.equal(lstatSync(fileOf(h, v)).mode & 0o777, 0o600, "file 0600");
  } finally {
    process.umask(oldUmask);
  }
});

test("put then read round trips; re-putting an existing v is ok, a content no-op and re-arms the grace window", () => {
  const h = home();
  const s = store(h);
  const bytes = jpeg({ sof: { w: 100, h: 100 } });
  const v = vOf(bytes);
  assert.equal(s.put(bytes, v), "ok");
  assert.deepEqual(s.read(v), bytes);
  const before = lstatSync(fileOf(h, v)).mtimeMs;
  assert.equal(s.put(bytes, v), "ok", "an existing v is a no-op rename");
  assert.deepEqual(s.read(v), bytes, "the content is unchanged");
  assert.ok(lstatSync(fileOf(h, v)).mtimeMs >= before, "the mtime refresh re-arms the 10-minute grace");
  assert.deepEqual(readdirSync(backgroundsDir(h)).filter((n) => n.endsWith(".tmp")), [], "no temp file left behind");
  assert.equal(s.read("eeeeffff00001111"), undefined, "an unknown v reads undefined");
});

test("a bad v never reaches a path; symlinks, FIFOs and directories at <v>.jpg are never followed", () => {
  const h = home();
  const s = store(h);
  assert.equal(s.put(jpeg(), "../x"), "failed", "put checks the v itself");
  assert.equal(s.put(jpeg(), "0123456789abcde"), "failed");
  assert.equal(s.put(jpeg(), "0123456789ABCDEF"), "failed");
  assert.equal(s.read("../x"), undefined);
  assert.equal(s.read("0123456789abcde"), undefined);
  assert.equal(s.read("0123456789ABCDEF"), undefined);
  assert.equal(s.read(""), undefined);
  mkdirSync(backgroundsDir(h), { recursive: true, mode: 0o700 });
  // a symlink at <v>.jpg: read refuses, put refuses, the target is untouched
  const target = join(h, "outside.jpg");
  writeFileSync(target, "TARGET");
  symlinkSync(target, fileOf(h, "aaaaaaaaaaaaaaaa"));
  assert.equal(s.read("aaaaaaaaaaaaaaaa"), undefined, "a symlink is never followed");
  assert.equal(s.put(jpeg(), "aaaaaaaaaaaaaaaa"), "failed", "put neither follows nor replaces it");
  assert.equal(readFileSync(target, "utf8"), "TARGET", "the symlink target is untouched");
  // a FIFO and a directory at <v>.jpg: read refuses
  assert.equal(spawnSync("mkfifo", [fileOf(h, "bbbbbbbbbbbbbbbb")]).status, 0, "mkfifo available");
  assert.equal(s.read("bbbbbbbbbbbbbbbb"), undefined);
  mkdirSync(fileOf(h, "cccccccccccccccc"));
  assert.equal(s.read("cccccccccccccccc"), undefined);
  assert.equal(s.put(jpeg(), "cccccccccccccccc"), "failed");
  assert.ok(!existsSync(join(backgroundsDir(h), "cccccccccccccccc2.jpg")));
});

test("the dir itself replaced by a symlink or loosened: put answers failed", () => {
  const h = home();
  const s = store(h);
  const bytes = jpeg({ sof: { w: 96, h: 96 } });
  assert.equal(s.put(bytes, vOf(bytes)), "ok", "the first put creates the dir");
  const real = tmpDir("hw-bg-real-");
  rmSync(backgroundsDir(h), { recursive: true });
  symlinkSync(real, backgroundsDir(h));
  assert.equal(s.put(jpeg({ sof: { w: 200, h: 100 } }), vOf(jpeg({ sof: { w: 200, h: 100 } }))), "failed", "the dir is a symlink");
  rmSync(backgroundsDir(h));
  mkdirSync(backgroundsDir(h), { mode: 0o700 });
  assert.equal(s.put(jpeg({ sof: { w: 210, h: 110 } }), vOf(jpeg({ sof: { w: 210, h: 110 } }))), "ok", "a real dir works again");
  chmodSync(backgroundsDir(h), 0o755);
  assert.equal(s.put(jpeg({ sof: { w: 220, h: 120 } }), vOf(jpeg({ sof: { w: 220, h: 120 } }))), "failed", "a loose dir is refused");
});

test("GC: an old unreferenced file is unlinked before the write; referenced and young ones stay; strangers are never touched", () => {
  const h = home();
  const t = { v: 1_000_000 };
  const s = store(h, { now: () => t.v, referenced: () => new Set(["aaaabbbbccccdddd"]) });
  const oldUnref = jpeg({ sof: { w: 64, h: 64 } });
  const vOld = vOf(oldUnref);
  const referenced = jpeg({ sof: { w: 65, h: 65 } });
  const young = jpeg({ sof: { w: 66, h: 66 } });
  const vYoung = vOf(young);
  assert.equal(s.put(oldUnref, vOld), "ok");
  assert.equal(s.put(referenced, "aaaabbbbccccdddd"), "ok");
  assert.equal(s.put(young, vYoung), "ok");
  const elevenMin = (t.v - 11 * 60_000) / 1000;
  utimesSync(fileOf(h, vOld), elevenMin, elevenMin);
  utimesSync(fileOf(h, "aaaabbbbccccdddd"), elevenMin, elevenMin);
  const twoMin = (t.v - 2 * 60_000) / 1000;
  utimesSync(fileOf(h, vYoung), twoMin, twoMin);
  writeFileSync(join(backgroundsDir(h), "notes.txt"), "x"); // a stranger: never touched, never counted
  writeFileSync(join(backgroundsDir(h), "x.jpg"), "x");
  const fresh = jpeg({ sof: { w: 300, h: 200 } });
  assert.equal(s.put(fresh, vOf(fresh)), "ok", "the write triggers GC first");
  assert.ok(!existsSync(fileOf(h, vOld)), "the 11-minute orphan was collected");
  assert.ok(existsSync(fileOf(h, "aaaabbbbccccdddd")), "old but referenced: stays");
  assert.ok(existsSync(fileOf(h, vYoung)), "young unreferenced: stays");
  assert.ok(existsSync(join(backgroundsDir(h), "notes.txt")) && existsSync(join(backgroundsDir(h), "x.jpg")), "strangers untouched");
});

test("lc126: at 131 kept files a NEW v answers full and changes nothing on disk; re-putting an existing v is ok", () => {
  const h = home();
  const t = { v: 1_000_000 };
  const s = store(h, { now: () => t.v, referenced: () => new Set() });
  for (let i = 0; i < BG_MAX_FILES; i++) {
    // the fake clock (t = 1e6) is far BEHIND the real mtimes of these writes, so every file
    // reads as young to the GC: they all stay, which is exactly what this row needs
    assert.equal(s.put(jpeg({ sof: { w: 64 + (i % 8), h: 64 } }), i.toString(16).padStart(16, "0")), "ok", `file ${i}`);
  }
  assert.equal(readdirSync(backgroundsDir(h)).filter((n) => n.endsWith(".jpg")).length, BG_MAX_FILES);
  const fresh = jpeg({ sof: { w: 500, h: 300 } });
  assert.equal(s.put(fresh, vOf(fresh)), "full", "the 132nd distinct v");
  assert.equal(readdirSync(backgroundsDir(h)).filter((n) => n.endsWith(".jpg")).length, BG_MAX_FILES, "nothing changed on disk");
  assert.equal(s.read(vOf(fresh)), undefined, "the full refusal stored nothing");
  assert.equal(s.put(jpeg({ sof: { w: 900, h: 900 } }), "0000000000000000"), "ok", "an existing v needs no slot");
  assert.equal(BG_GC_AGE_MS, 10 * 60_000, "the grace window is ten minutes");
});

test("re-putting a 9-minute-old unreferenced file re-arms its grace window: the next upload keeps it", () => {
  const h = home();
  const t = { v: 1_000_000 };
  const s = store(h, { now: () => t.v, referenced: () => new Set() });
  const bytes = jpeg({ sof: { w: 64, h: 64 } });
  const v = vOf(bytes);
  assert.equal(s.put(bytes, v), "ok");
  const nineMin = (t.v - 9 * 60_000) / 1000;
  utimesSync(fileOf(h, v), nineMin, nineMin);
  t.v += 500;
  assert.equal(s.put(bytes, v), "ok", "the re-put refreshes the mtime");
  t.v += 2 * 60_000; // past the ORIGINAL ten-minute mark
  const other = jpeg({ sof: { w: 400, h: 200 } });
  assert.equal(s.put(other, vOf(other)), "ok", "an upload triggers GC");
  assert.ok(existsSync(fileOf(h, v)), "the refreshed file survived the GC");
});

test("leftover temps older than ten minutes are swept; young temps stay; OLD symlink and dir temps are kept by the isFile guard", () => {
  const h = home();
  const t = { v: 1_000_000 };
  const s = store(h, { now: () => t.v, referenced: () => new Set() });
  const dir = backgroundsDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, ".aaaaaaaaaaaaaaaa.deadbeef.tmp"), "old temp");
  writeFileSync(join(dir, ".bbbbbbbbbbbbbbbb.cafef00d.tmp"), "young temp");
  writeFileSync(join(h, "outside"), "x");
  // hex names and OLD mtimes: without the lstat+isFile guard these two would be swept
  symlinkSync(join(h, "outside"), join(dir, ".cccccccccccccccc.0000cafe.tmp"));
  mkdirSync(join(dir, ".dddddddddddddddd.0badc0de.tmp"));
  const old = (t.v - 11 * 60_000) / 1000;
  utimesSync(join(dir, ".aaaaaaaaaaaaaaaa.deadbeef.tmp"), old, old);
  const young = (t.v - 2 * 60_000) / 1000;
  utimesSync(join(dir, ".bbbbbbbbbbbbbbbb.cafef00d.tmp"), young, young);
  lutimesSync(join(dir, ".cccccccccccccccc.0000cafe.tmp"), old, old); // the LINK's own mtime
  utimesSync(join(dir, ".dddddddddddddddd.0badc0de.tmp"), old, old);
  const bytes = jpeg();
  assert.equal(s.put(bytes, vOf(bytes)), "ok");
  const names = readdirSync(dir);
  assert.ok(!names.includes(".aaaaaaaaaaaaaaaa.deadbeef.tmp"), "the old temp was swept");
  assert.ok(names.includes(".bbbbbbbbbbbbbbbb.cafef00d.tmp"), "the young temp stays");
  assert.ok(names.includes(".cccccccccccccccc.0000cafe.tmp"), "an old SYMLINK temp is kept by the isFile guard");
  assert.ok(names.includes(".dddddddddddddddd.0badc0de.tmp"), "an old DIR temp is kept by the isFile guard");
  assert.ok(existsSync(join(h, "outside")), "the symlink target is untouched");
});

test("read refuses a file over the cap", () => {
  const h = home();
  const s = store(h);
  mkdirSync(backgroundsDir(h), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h, "aaaaaaaaaaaaaaaa"), Buffer.alloc(JPEG_MAX_BYTES + 1, 1));
  assert.equal(s.read("aaaaaaaaaaaaaaaa"), undefined, "over the 512 KiB cap");
});

test("put is ONE synchronous section: no await, no async fs anywhere in the module (source pin)", () => {
  const src = readFileSync(new URL("./backgroundstore.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""); // comments may say it; the code may not
  assert.ok(!/\bawait\b/.test(code), "no await");
  assert.ok(!/\basync\b/.test(code), "no async");
  assert.ok(!/fs\/promises/.test(code), "no promise fs");
  assert.ok(code.includes("fsyncSync"), "the write is fsynced before the rename");
});

test("lc90-t3: the wired store keeps the owner avatar and still collects an unreferenced file; the cap is 131", () => {
  assert.equal(BG_MAX_FILES, 131, "130 pictures + 1 owner avatar (66 backgrounds + 64 session icons)");
  const h = home();
  const t = { v: 1_000_000 };
  const state = {
    backgrounds: { default: { kind: "none" as const }, sessions: {} },
    owner: { name: "Milo", avatar: "aaaabbbbccccdddd" },
    sessionIcons: {},
  };
  const s = backgroundStoreFor({ get: () => state }, h, () => t.v);
  const oldUnref = jpeg({ sof: { w: 64, h: 64 } });
  const vOld = vOf(oldUnref);
  const ownerPic = jpeg({ sof: { w: 65, h: 65 } });
  assert.equal(s.put(oldUnref, vOld), "ok");
  assert.equal(s.put(ownerPic, "aaaabbbbccccdddd"), "ok");
  const elevenMin = (t.v - 11 * 60_000) / 1000;
  utimesSync(fileOf(h, vOld), elevenMin, elevenMin);
  utimesSync(fileOf(h, "aaaabbbbccccdddd"), elevenMin, elevenMin);
  const fresh = jpeg({ sof: { w: 300, h: 200 } });
  assert.equal(s.put(fresh, vOf(fresh)), "ok", "the write triggers GC first");
  assert.ok(!existsSync(fileOf(h, vOld)), "the unreferenced orphan was collected");
  assert.ok(existsSync(fileOf(h, "aaaabbbbccccdddd")), "the owner avatar is referenced and stays");
  // clearing the owner avatar makes the old file collectable again
  state.owner = { name: "Milo", avatar: "" };
  const fresh2 = jpeg({ sof: { w: 301, h: 200 } });
  assert.equal(s.put(fresh2, vOf(fresh2)), "ok");
  assert.ok(!existsSync(fileOf(h, "aaaabbbbccccdddd")), "an unreferenced avatar is collected as before");
});

test("lc126: the wired store keeps a picture referenced only by sessionIcons and collects it when removed", () => {
  const h = home();
  const t = { v: 1_000_000 };
  const iconV = "bbbbccccddddeeee";
  const state: { backgrounds: { default: { kind: "none" }; sessions: Record<string, never> }; owner: { name: string; avatar: string }; sessionIcons: Record<string, string> } = {
    backgrounds: { default: { kind: "none" }, sessions: {} },
    owner: { name: "Milo", avatar: "" },
    sessionIcons: { "shop-api": iconV },
  };
  const s = backgroundStoreFor({ get: () => state }, h, () => t.v);
  const iconPic = jpeg({ sof: { w: 70, h: 70 } });
  const orphan = jpeg({ sof: { w: 71, h: 71 } });
  assert.equal(s.put(iconPic, iconV), "ok");
  assert.equal(s.put(orphan, vOf(orphan)), "ok");
  const elevenMin = (t.v - 11 * 60_000) / 1000;
  utimesSync(fileOf(h, iconV), elevenMin, elevenMin);
  utimesSync(fileOf(h, vOf(orphan)), elevenMin, elevenMin);
  const fresh = jpeg({ sof: { w: 300, h: 200 } });
  assert.equal(s.put(fresh, vOf(fresh)), "ok", "the write triggers GC first");
  assert.ok(existsSync(fileOf(h, iconV)), "referenced only by sessionIcons: survives");
  assert.ok(!existsSync(fileOf(h, vOf(orphan))), "the unreferenced picture was collected");
  state.sessionIcons = {};
  const fresh2 = jpeg({ sof: { w: 301, h: 200 } });
  assert.equal(s.put(fresh2, vOf(fresh2)), "ok");
  assert.ok(!existsSync(fileOf(h, iconV)), "an unreferenced icon is collected");
});
