import { tmpDir } from "./testtmp.ts";
import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import { parseGuardSettings } from "../shared/quotaguard.ts";
import { createSettingsStore, type SettingsStore } from "./settingsstore.ts";
import { parseFailoverSetting } from "../shared/quotaguard.ts";

// Every test gets its own temp dir; the read-only cases restore the mode in a finally.
const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-settings-");
  dirs.push(d);
  return d;
};
const mode = (p: string): number => statSync(p).mode & 0o777;
const fileOf = (dir: string) => join(dir, "settings.json");
const read = (dir: string): unknown => JSON.parse(readFileSync(fileOf(dir), "utf8"));

interface LogLine { event: string; fields: Record<string, string> }
const logger = (): { lines: LogLine[]; log: (e: string, f: Record<string, string>) => void } => {
  const lines: LogLine[] = [];
  return { lines, log: (event, fields) => lines.push({ event, fields }) };
};

test("a missing file gives defaults and no log line", () => {
  const dir = tmp();
  const { lines, log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 0);
});

test("a valid file is loaded", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"light"}');
  const { lines, log } = logger();
  assert.deepEqual(createSettingsStore({ dir, log }).get(), { ...DEFAULT_SETTINGS, palette: "light" });
  assert.equal(lines.length, 0);
});

test("a corrupt file gives defaults and one log line without the content", () => {
  const dir = tmp();
  const hostile = '{"palette":"<script>alert(1)</script>"}';
  writeFileSync(fileOf(dir), "not json {{ ");
  const { lines, log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1, "exactly one line");
  assert.ok(!JSON.stringify(lines).includes("not json"), "no file content in the log");
  void hostile;
});

test("an unknown value gives defaults and one log line", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"pink"}');
  const { lines, log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1);
  assert.ok(!JSON.stringify(lines).includes("pink"), "the value is never echoed");
});

test("an oversize file (> 64 KiB) gives defaults and one log line", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"' + "a".repeat(70 * 1024) + '"}');
  const { lines, log } = logger();
  assert.deepEqual(createSettingsStore({ dir, log }).get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1);
});

test("a FIFO gives defaults and one log line (never opened)", () => {
  const dir = tmp();
  assert.equal(spawnSync("mkfifo", [fileOf(dir)]).status, 0, "mkfifo available on this host");
  const { lines, log } = logger();
  assert.deepEqual(createSettingsStore({ dir, log }).get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1);
});

test("a symlink gives defaults and one log line", () => {
  const dir = tmp();
  const outside = tmp();
  writeFileSync(join(outside, "real.json"), '{"palette":"contrast"}');
  symlinkSync(join(outside, "real.json"), fileOf(dir));
  const { lines, log } = logger();
  assert.deepEqual(createSettingsStore({ dir, log }).get(), DEFAULT_SETTINGS); // never followed
  assert.equal(lines.length, 1);
});

test("an unreadable file (EACCES) gives defaults and one log line, and the store stays alive", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"contrast"}');
  chmodSync(fileOf(dir), 0o000); // not readable even for the owner: the read must not throw out of the constructor
  try {
    const { lines, log } = logger();
    const s = createSettingsStore({ dir, log });
    assert.deepEqual(s.get(), DEFAULT_SETTINGS);
    assert.equal(lines.length, 1);
    assert.ok(!JSON.stringify(lines).includes("contrast"), "content never logged");
    chmodSync(fileOf(dir), 0o600);
    assert.equal(s.set("palette", "light"), "ok", "the store works after the file is readable again");
  } finally {
    chmodSync(fileOf(dir), 0o600);
  }
});

test("startup removes leftover .settings.<hex>.tmp files but never follows a same-named symlink", () => {
  const dir = tmp();
  const outside = tmp();
  writeFileSync(join(outside, "real"), "x");
  writeFileSync(join(dir, ".settings.deadbeef.tmp"), "leftover");
  writeFileSync(join(dir, ".settings.cafef00d.tmp"), "leftover");
  symlinkSync(join(outside, "real"), join(dir, ".settings.evil.tmp"));
  mkdirSync(join(dir, ".settings.abc123.tmp"));
  const { log } = logger();
  const s = createSettingsStore({ dir, log });
  const names = readdirSync(dir);
  assert.ok(!names.includes(".settings.deadbeef.tmp"), "leftover temp removed");
  assert.ok(!names.includes(".settings.cafef00d.tmp"), "leftover temp removed");
  assert.ok(names.includes(".settings.evil.tmp"), "the symlink is not followed, so not removed");
  assert.ok(names.includes(".settings.abc123.tmp"), "a directory of that name is left alone");
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.ok(existsSync(join(outside, "real")), "the symlink target is untouched");
});

test("a pending coalesced value survives a failed later set: the disk eventually holds the last pushed value", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 20_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.set("palette", "light"), "ok"); // written to disk
  clock.t += 300;
  const seen: string[] = [];
  s.onChange((x) => seen.push(x.palette));
  assert.equal(s.set("palette", "contrast"), "ok"); // coalesced (B, pushed)
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" }, "B is not on disk yet");
  clock.t += 1000; // window clear again
  chmodSync(dir, 0o500); // the write of C fails
  try {
    assert.equal(s.set("palette", "auto"), "failed"); // C is refused, B stays the pushed value
    assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "contrast" }, "memory keeps B, the last pushed value");
    assert.deepEqual(seen, ["contrast"], "C was never pushed");
    clock.t += 1000;
    chmodSync(dir, 0o700); // the disk recovers
    await s.flush(); // the forced drain: B lands
    assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "contrast" }, "B is persisted after the recovery");
    assert.equal(lines.filter((l) => l.event === "settings_write_failed").length, 1, "one failure line for the outage");
    assert.equal(lines.filter((l) => l.event === "settings_write_recovered").length, 1, "one recovery line, no file content anywhere");
  } finally {
    chmodSync(dir, 0o700);
    await s.flush();
  }
});

test("a failing disk attempts at most one write per second for window-clear sets (the floor)", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 30_000 };
  let attempts = 0;
  let failing = true;
  const s = createSettingsStore({
    dir, log, now: () => clock.t,
    writer: (json) => {
      attempts++;
      if (failing) throw new Error("ENOSPC");
      writeFileSync(fileOf(dir), json, { mode: 0o600 });
    },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.equal(s.set("palette", "light"), "failed"); // attempt 1 (window clear)
    clock.t += 400;
    assert.equal(s.set("palette", "contrast"), "ok"); // coalesced inside the second: NO attempt, pushed
    assert.equal(attempts, 1);
    clock.t += 600;
    assert.equal(s.set("palette", "auto"), "failed"); // attempt 2, one second after attempt 1
    assert.equal(attempts, 2, "at most one attempt per second");
    assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "contrast" }, "the last pushed value stays in memory");
    failing = false;
    await s.flush(); // settle: the owed value lands, no timer outlives the test
    assert.equal(attempts, 3);
    assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "contrast" });
    assert.equal(lines.filter((l) => l.event === "settings_write_recovered").length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("set writes atomically with mode 0600 and no leftover temp files; unchanged and bad values", async () => {
  const dir = tmp();
  const { log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.equal(s.set("palette", "light"), "ok");
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" });
  assert.equal(mode(fileOf(dir)), 0o600, "final file mode 0600");
  assert.deepEqual(readdirSync(dir), ["settings.json"], "no temp file left behind");
  // same value: unchanged, no write (the file content and mtime stay)
  const before = statSync(fileOf(dir));
  assert.equal(s.set("palette", "light"), "unchanged");
  const after = statSync(fileOf(dir));
  assert.equal(after.mtimeMs, before.mtimeMs, "no write for an unchanged value");
  // invalid values
  assert.equal(s.set("palette", "pink"), "bad");
  assert.equal(s.set("theme", "auto"), "bad");
  assert.equal(s.set("palette", "x".repeat(33)), "bad");
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" }, "file untouched by refused sets");
  // flush with nothing pending resolves without writing
  const mtime = statSync(fileOf(dir)).mtimeMs;
  await s.flush();
  assert.equal(statSync(fileOf(dir)).mtimeMs, mtime, "flush without pending changes writes nothing");
});

test("[af2-edge A1-7] settings writes go through writePrivateFile (fsync + atomic), cleaning its stale temp", () => {
  const dir = tmp();
  const { log } = logger();
  writeFileSync(fileOf(dir), '{"palette":"light"}');
  writeFileSync(join(dir, ".settings.json.abcdef.tmp"), "stale");
  const s = createSettingsStore({ dir, log });
  assert.equal(s.set("palette", "dark"), "ok");
  assert.equal(existsSync(join(dir, ".settings.json.abcdef.tmp")), false, "writePrivateFile's leftover temp was cleaned");
  assert.deepEqual(readdirSync(dir), ["settings.json"]);
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "dark" });
  const src = readFileSync(new URL("./settingsstore.ts", import.meta.url), "utf8");
  assert.match(src, /writePrivateFile\(o\.dir, FILE_NAME, json\)/, "the write uses privatefile.ts");
});

test("at most one write per second: three sets within 1 s -> one file write, the last value wins after flush", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const seen: string[] = [];
  s.onChange((x) => seen.push(x.palette));
  assert.equal(s.set("palette", "light"), "ok"); // window clear: written at once
  clock.t += 300;
  assert.equal(s.set("palette", "contrast"), "ok"); // coalesced
  clock.t += 300;
  assert.equal(s.set("palette", "auto"), "ok"); // coalesced
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" }, "still the first write only");
  assert.deepEqual(seen, ["light", "contrast", "auto"], "onChange fired for each real change");
  await s.flush(); // the coalesced remainder lands, the last value wins
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "auto" });
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "auto" });
  // a set after the window passes writes through again
  clock.t += 1000;
  seen.length = 0;
  assert.equal(s.set("palette", "contrast"), "ok");
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "contrast" });
  assert.deepEqual(seen, ["contrast"]);
});

test("a failing set with nothing owed arms no retry: 100 simulated seconds change nothing", () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 100_000 };
  let attempts = 0;
  const s = createSettingsStore({
    dir, log, now: () => clock.t,
    writer: () => {
      attempts++;
      throw new Error("EACCES");
    },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.equal(s.set("palette", "light"), "failed"); // refused: nothing is owed, nothing is pushed
    assert.deepEqual(s.get(), DEFAULT_SETTINGS);
    assert.equal(lines.filter((l) => l.event === "settings_write_failed").length, 1, "the first failure logs once");
    for (let i = 0; i < 100; i++) {
      clock.t += 1000;
      mock.timers.tick(1000);
    }
    assert.equal(attempts, 1, "no pointless retries: the disk already holds the live value");
    assert.equal(lines.length, 1, "no journal noise, no recovered line (nothing was owed)");
    assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  } finally {
    mock.timers.reset();
  }
});

test("an owed value retries with a doubling backoff (capped), logs once and recovers once", () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 0 };
  let attempts = 0;
  let failing = true;
  const s = createSettingsStore({
    dir, log, now: () => clock.t,
    writer: (json) => {
      attempts++;
      if (failing) throw new Error("ENOSPC");
      writeFileSync(fileOf(dir), json, { mode: 0o600 });
    },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.equal(s.set("palette", "light"), "failed"); // attempt 1: window clear, refused
    const seen: string[] = [];
    s.onChange((x) => seen.push(x.palette));
    assert.equal(s.set("palette", "contrast"), "ok"); // same ms: coalesced, pushed, now owed
    // 100 simulated failing seconds: retries at 1, 3, 7, 15, 31, 63 s (doubling), nothing at 60 s steps more
    for (let i = 1; i <= 100; i++) {
      clock.t = i * 1000;
      mock.timers.tick(1000);
    }
    assert.equal(attempts, 7, "one set attempt + six backoff retries in 100 s (bounded)");
    assert.equal(lines.filter((l) => l.event === "settings_write_failed").length, 1, "one failure line for the whole outage");
    assert.equal(lines.filter((l) => l.event === "settings_write_recovered").length, 0, "not recovered yet");
    assert.deepEqual(seen, ["contrast"], "the pushed value never bounced");
    // the disk recovers: the next retry (123 s) lands the owed value
    failing = false;
    for (let i = 101; i <= 123; i++) {
      clock.t = i * 1000;
      mock.timers.tick(1000);
    }
    assert.equal(attempts, 8, "the owed value is written on the next retry");
    assert.equal(lines.filter((l) => l.event === "settings_write_recovered").length, 1, "one recovery line");
    assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "contrast" }, "the last pushed value survived the outage");
    // and it settles: no further attempts
    for (let i = 124; i <= 300; i++) {
      clock.t = i * 1000;
      mock.timers.tick(1000);
    }
    assert.equal(attempts, 8, "no retries once the disk and memory agree");
    assert.equal(lines.length, 2, "no more lines");
  } finally {
    mock.timers.reset();
  }
});

test("a failing write answers failed, keeps the old value, fires no onChange, leaves no temp file and logs once per second", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 5_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.set("palette", "light"), "ok"); // establish a value on disk
  const seen: string[] = [];
  const unsub = s.onChange((x) => seen.push(x.palette));
  clock.t += 1000; // past the spacing window: the next set writes through (and fails)
  chmodSync(dir, 0o500); // read-only: the temp file cannot be created
  try {
    const rejections: unknown[] = [];
    const onRej = (r: unknown) => rejections.push(r);
    process.on("unhandledRejection", onRej);
    try {
      assert.equal(s.set("palette", "contrast"), "failed");
      await s.flush(); // a forced drain on the dead disk: also refused, also caught
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(rejections.length, 0, "no unhandled rejection");
    } finally {
      process.removeListener("unhandledRejection", onRej);
    }
    assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "light" }, "the old value is kept");
    assert.deepEqual(seen, [], "no onChange on a failed write");
    assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" }, "the file keeps the old value");
    assert.deepEqual(readdirSync(dir), ["settings.json"], "no temp file left behind");
    assert.equal(lines.filter((l) => l.event === "settings_write_failed").length, 1, "the whole outage is ONE line (state-change logging)");
    clock.t += 1000; // a new second: the next window-clear set attempts again, but does not log again
    assert.equal(s.set("palette", "auto"), "failed");
    assert.equal(lines.filter((l) => l.event === "settings_write_failed").length, 1, "still one line: no state change");
    assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "light" }, "still the old value");
  } finally {
    chmodSync(dir, 0o700);
    unsub();
    await s.flush(); // clear the pending state so no drain timer outlives the test
  }
});

test("a failing rename (the target is a directory) removes the temp file and answers failed", () => {
  const dir = tmp();
  const { lines, log } = logger();
  mkdirSync(fileOf(dir)); // settings.json as a directory: the startup read warns, the rename fails
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1, "the startup read logged the unusable file");
  assert.equal(s.set("palette", "contrast"), "failed");
  assert.deepEqual(s.get(), DEFAULT_SETTINGS, "the value is kept");
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "the temp file was removed");
});

test("onChange unsubscribes and get() returns a fresh object", () => {
  const dir = tmp();
  const { log } = logger();
  const s = createSettingsStore({ dir, log });
  const seen: string[] = [];
  const unsub = s.onChange((x) => seen.push(x.palette));
  assert.equal(s.set("palette", "light"), "ok");
  unsub();
  assert.equal(s.set("palette", "auto"), "ok");
  assert.deepEqual(seen, ["light"], "no callback after unsubscribe");
  const got = s.get();
  (got as { palette?: string }).palette = "hacked";
  assert.equal(s.get().palette, "auto", "get() returns a copy");
});

test("flush forces the pending write even inside the spacing window", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 50_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.set("palette", "light"), "ok");
  clock.t += 1; // inside the window
  assert.equal(s.set("palette", "contrast"), "ok");
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "contrast" });
  assert.ok(existsSync(fileOf(dir)) && lstatSync(fileOf(dir)).isFile());
});

// keep TypeScript honest: the store implements the published interface
type _t = SettingsStore;
void (null as unknown as _t);

test("the startup read refuses everything but a plain readable regular file, with a fixed reason per case", () => {
  // a symlink: O_NOFOLLOW refuses it without ever following
  const symDir = tmp();
  const outside = tmp();
  writeFileSync(join(outside, "real.json"), '{"palette":"contrast"}');
  symlinkSync(join(outside, "real.json"), fileOf(symDir));
  const sym = logger();
  createSettingsStore({ dir: symDir, log: sym.log });
  assert.equal(sym.lines[0]?.fields.reason, "not a regular file");
  // a FIFO
  const fifoDir = tmp();
  assert.equal(spawnSync("mkfifo", [fileOf(fifoDir)]).status, 0);
  const fifo = logger();
  createSettingsStore({ dir: fifoDir, log: fifo.log });
  assert.equal(fifo.lines[0]?.fields.reason, "not a regular file");
  // an oversize file
  const bigDir = tmp();
  writeFileSync(fileOf(bigDir), '{"palette":"' + "a".repeat(70 * 1024) + '"}');
  const big = logger();
  createSettingsStore({ dir: bigDir, log: big.log });
  assert.equal(big.lines[0]?.fields.reason, "larger than 64 KiB");
  // an unreadable file
  const accDir = tmp();
  writeFileSync(fileOf(accDir), '{"palette":"contrast"}');
  chmodSync(fileOf(accDir), 0o000);
  try {
    const acc = logger();
    createSettingsStore({ dir: accDir, log: acc.log });
    assert.equal(acc.lines[0]?.fields.reason, "unreadable");
  } finally {
    chmodSync(fileOf(accDir), 0o600);
  }
  // a normal file: silent
  const okDir = tmp();
  writeFileSync(fileOf(okDir), '{"palette":"light"}');
  const ok = logger();
  const s = createSettingsStore({ dir: okDir, log: ok.log });
  assert.equal(ok.lines.length, 0);
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "light" });
  // and a missing file stays the silent normal first run
  const miss = logger();
  createSettingsStore({ dir: tmp(), log: miss.log });
  assert.equal(miss.lines.length, 0);
});

test("a failing read on an open fd (EIO) gives defaults and one 'unreadable' line, and the store stays alive", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"contrast"}');
  const { lines, log } = logger();
  const s = createSettingsStore({
    dir, log,
    readFromFd: () => { throw new Error("EIO"); }, // test seam: fstat/read on the open fd fails
  });
  assert.deepEqual(s.get(), DEFAULT_SETTINGS);
  assert.equal(lines.length, 1, "one warning");
  assert.equal(lines[0]?.fields.reason, "unreadable");
  assert.ok(!JSON.stringify(lines).includes("contrast"), "content never logged");
  assert.equal(s.set("palette", "light"), "ok", "the store works after the read failure (never a crash)");
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" });
});

// --- alertDelay (alert delay spec) ---------------------------------------------------------------

test("set(alertDelay) works like the palette: ok, unchanged, bad, broadcast carries both keys", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  assert.equal(s.set("alertDelay", "5"), "ok");
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, alertDelay: "5" });
  clock.t += 1000;
  assert.equal(s.set("alertDelay", "5"), "unchanged"); // no write, no broadcast
  assert.equal(s.set("alertDelay", "3"), "bad"); // not in the enum
  assert.equal(s.set("alertDelay", ""), "bad");
  assert.equal(s.set("alertDelay", "x".repeat(33)), "bad");
  assert.equal(s.set("delay", "5"), "bad"); // unknown key
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, alertDelay: "5" });
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, alertDelay: "5" }, "the persisted file carries both keys");
  assert.deepEqual(seen, [{ ...DEFAULT_SETTINGS, alertDelay: "5" }], "one broadcast, both keys");
});

test("palette and alertDelay coalesce into one write carrying both current values", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.set("palette", "light"), "ok"); // window clear: written at once
  clock.t += 300;
  assert.equal(s.set("alertDelay", "15"), "ok"); // coalesced
  clock.t += 300;
  assert.equal(s.set("alertDelay", "1"), "ok"); // coalesced
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" }, "still the first write only");
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light", alertDelay: "1" }, "one write, both keys, the last values");
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "light", alertDelay: "1" });
});

// --- sessionOrder (session order spec, O2) -------------------------------------------------------

test("readSettings keeps the per-key parse: a broken order next to a valid palette keeps the palette", () => {
  const dir = tmp();
  const { lines, log } = logger();
  writeFileSync(fileOf(dir), '{"palette":"light","sessionOrder":"x"}');
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "light" });
  const ignored = lines.filter((l) => l.event === "settings_file_default");
  assert.equal(ignored.length, 1, "exactly one log line");
  assert.ok(!JSON.stringify(lines).includes("light"), "the line never carries file content"); // safe: 8 chars cannot fit mkdtemp's 6-char random suffix
  // the marker name is far longer than mkdtemp's 6-char random suffix, so no tmp path can
  // ever contain it (the flake: 's0' matched the random dir name ~0.13% of runs)
  const dir2 = tmp();
  const { lines: lines2, log: log2 } = logger();
  writeFileSync(fileOf(dir2), JSON.stringify({ palette: "auto", sessionOrder: Array.from({ length: 5000 }, (_, i) => `SESSION-NAME-MARKER-77-${i}`) }));
  const s2 = createSettingsStore({ dir: dir2, log: log2 });
  assert.deepEqual(s2.get().sessionOrder, [], "over the cap: order []");
  assert.equal(lines2.filter((l) => l.event === "settings_file_default").length, 1);
  assert.ok(!lines2.some((l) => JSON.stringify(l).includes("SESSION-NAME-MARKER")), "never a session name");
});

test("setOrder: ok persists and broadcasts once; the same order again is unchanged", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  assert.equal(s.setOrder(["b", "a"]), "ok");
  assert.deepEqual(s.get().sessionOrder, ["b", "a"]);
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, sessionOrder: ["b", "a"] }, "the file holds it after the write");
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].sessionOrder, ["b", "a"]);
  assert.equal(s.setOrder(["b", "a"]), "unchanged");
  await s.flush();
  assert.equal(seen.length, 1, "no second broadcast");
});

test("setOrder: reset to [], unchanged-from-empty, bad values, failures, coalescing, freeze", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  let writes = 0;
  const s = createSettingsStore({ dir, log, now: () => clock.t, writer: (json: string) => { writes += 1; mkdirSync(dir, { recursive: true }); writeFileSync(fileOf(dir), json); } });
  assert.equal(s.setOrder([]), "unchanged", "[] from []");
  assert.equal(writes, 0);
  assert.equal(s.setOrder(["a"]), "ok");
  clock.t += 300;
  assert.equal(s.setOrder([]), "ok", "[] from a non-empty order");
  clock.t += 300;
  for (const bad of [["a", "a"], Array.from({ length: 201 }, (_, i) => `s${i}`), ["../x"]] as unknown[][]) {
    assert.equal(s.setOrder(bad as string[]), "bad", JSON.stringify(bad).slice(0, 30));
  }
  assert.equal(writes, 1, "the bad values wrote nothing");
  assert.deepEqual(s.get().sessionOrder, []);
  // a failing writer: failed, old order kept, no rejection
  const dir2 = tmp();
  const { log: log2 } = logger();
  const clock2 = { t: 10_000 };
  const s2 = createSettingsStore({ dir: dir2, log: log2, now: () => clock2.t, writer: () => { throw new Error("disk full"); } });
  assert.equal(s2.setOrder(["x"]), "failed");
  assert.deepEqual(s2.get().sessionOrder, [], "the old order is kept");
  await s2.flush(); // no unhandled rejection
  // a palette set and a setOrder inside one second -> one later write carrying both
  const dir3 = tmp();
  const { log: log3 } = logger();
  const clock3 = { t: 10_000 };
  let writes3 = 0;
  const s3 = createSettingsStore({ dir: dir3, log: log3, now: () => clock3.t, writer: (json: string) => { writes3 += 1; mkdirSync(dir3, { recursive: true }); writeFileSync(fileOf(dir3), json); } });
  assert.equal(s3.set("palette", "light"), "ok");
  clock3.t += 300;
  assert.equal(s3.setOrder(["a", "b"]), "ok");
  clock3.t += 300;
  assert.equal(s3.set("palette", "auto"), "ok");
  assert.equal(writes3, 1, "the window coalesced both into the pending write");
  await s3.flush();
  assert.equal(writes3, 2, "the drain wrote them once");
  assert.deepEqual(read(dir3), { ...DEFAULT_SETTINGS, sessionOrder: ["a", "b"] }, "one later write carries both keys");
  // the frozen order and the store refusing a string order through set()
  assert.throws(() => (s3.get().sessionOrder as unknown as string[]).push("x"), "get().sessionOrder is frozen");
  assert.equal(s3.set("sessionOrder", "x"), "bad", "a string cannot carry an order");
});

// --- settings.put (settings put groundwork) ------------------------------------------------------

test("put: ok / unchanged / bad / failed through the shared apply path", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  assert.equal(s.put("usageAlert", { on: false }), "ok");
  assert.deepEqual(s.get().usageAlert, { on: false });
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, usageAlert: { on: false } }, "the file holds the key");
  assert.equal(s.put("usageAlert", { on: false }), "unchanged", "field-wise equal");
  assert.equal(s.put("usageAlert", { on: "nope" }), "bad");
  assert.equal(s.put("nope", { on: false }), "bad");
  assert.equal(s.put("__proto__", { on: false }), "bad", "a prototype key never reaches the table");
  assert.equal(seen.length, 1, "onChange only when something changed");
  // a failing writer: failed, the old value kept, no onChange, no rejection
  const dir2 = tmp();
  const { log: log2 } = logger();
  const clock2 = { t: 10_000 };
  const s2 = createSettingsStore({ dir: dir2, log: log2, now: () => clock2.t, writer: () => { throw new Error("disk full"); } });
  assert.equal(s2.put("usageAlert", { on: false }), "failed");
  assert.deepEqual(s2.get().usageAlert, { on: true }, "the old value is kept");
  await s2.flush();
  // a palette set and a put inside one second -> ONE later write carrying both
  const dir3 = tmp();
  const { log: log3 } = logger();
  const clock3 = { t: 10_000 };
  let writes3 = 0;
  const s3 = createSettingsStore({ dir: dir3, log: log3, now: () => clock3.t, writer: (json: string) => { writes3 += 1; mkdirSync(dir3, { recursive: true }); writeFileSync(fileOf(dir3), json); } });
  assert.equal(s3.set("palette", "light"), "ok");
  clock3.t += 300;
  assert.equal(s3.put("usageAlert", { on: false }), "ok");
  assert.equal(writes3, 1);
  await s3.flush();
  assert.equal(writes3, 2);
  assert.deepEqual(read(dir3), { ...DEFAULT_SETTINGS, palette: "light", usageAlert: { on: false } }, "one later write carries both");
});

test("put(quotaGuard): ok / unchanged / bad; the file holds the key; a hostile file value loads as the default", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.put("quotaGuard", { on: false, percent: 99 }), "ok");
  assert.deepEqual(s.get().quotaGuard, { on: false, percent: 99 });
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, quotaGuard: { on: false, percent: 99 } }, "the file holds the key");
  assert.deepEqual(parseGuardSettings(readFileSync(fileOf(dir), "utf8")), { on: false, percent: 99 }, "the guard's own parser reads the store's file format: a wrapped format must break a test, not the web switch");
  assert.equal(s.put("quotaGuard", { on: false, percent: 99 }), "unchanged", "field-wise equal");
  assert.equal(s.put("quotaGuard", { on: true, percent: 50 }), "bad", "50 is not a chip");
  assert.equal(s.put("quotaGuard", { on: true, percent: 1e9 }), "bad", "a planted percent");
  // a hand-edited hostile file: the validator resets only that key, with the one warning
  const hdir = tmp();
  const { lines: hlines, log: hlog } = logger();
  writeFileSync(fileOf(hdir), '{"quotaGuard":{"on":true,"percent":1e9}}');
  const h = createSettingsStore({ dir: hdir, log: hlog });
  assert.deepEqual(h.get(), DEFAULT_SETTINGS, "the default guard");
  assert.equal(hlines.length, 1, "one warning line");
  assert.ok(!JSON.stringify(hlines).includes("1e9"), "no file content in the log");
});

// --- backgrounds (terminal backgrounds spec, T1) ------------------------------------------------------

test("put(backgrounds): ok / unchanged / bad; the file holds the key; a hostile file value loads as the default", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const value = { default: { kind: "preset", id: 2, dim: "strong" }, sessions: { "sess-a": { kind: "none" }, "sess-b": { kind: "image", v: "0123456789abcdef", dim: "subtle" } } };
  assert.equal(s.put("backgrounds", value), "ok");
  assert.deepEqual(JSON.parse(JSON.stringify(s.get().backgrounds)), JSON.parse(JSON.stringify(value)), "the value is stored (JSON round trip: the map is null-prototype)");
  await s.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(read(dir))).backgrounds, JSON.parse(JSON.stringify(value)), "the file holds the key");
  assert.equal(s.put("backgrounds", value), "unchanged", "the same value again");
  assert.equal(
    s.put("backgrounds", { sessions: { "sess-b": { dim: "subtle", v: "0123456789abcdef", kind: "image" }, "sess-a": { kind: "none" } }, default: { dim: "strong", id: 2, kind: "preset" } }),
    "unchanged", "canonical JSON: the session keys AND the choice keys in reverse order are still the same value");
  assert.equal(s.put("backgrounds", { default: { kind: "none" }, sessions: { "x../": { kind: "none" } } }), "bad", "a session key that is not a name");
  assert.equal(s.put("backgrounds", { default: { kind: "preset" } }), "bad", "a choice missing its dim");
  assert.equal(s.put("backgrounds", 5), "bad");
  assert.deepEqual(JSON.parse(JSON.stringify(s.get().backgrounds)), JSON.parse(JSON.stringify(value)), "unchanged after the refusals");
  // a hand-edited hostile file: the validator resets only that key, with the one warning
  const hdir = tmp();
  const { lines: hlines, log: hlog } = logger();
  writeFileSync(fileOf(hdir), '{"backgrounds":{"default":{"kind":"evil"},"sessions":{}}}');
  const h = createSettingsStore({ dir: hdir, log: hlog });
  assert.deepEqual(h.get(), DEFAULT_SETTINGS, "the default backgrounds");
  assert.equal(hlines.length, 1, "one warning line");
  assert.ok(!JSON.stringify(hlines).includes("evil"), "no file content in the log");
});

test("put(quickReplies): ok in the file order, unchanged by the joined list, bad values refused", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.put("quickReplies", ["two", "one", " three "]), "ok");
  assert.deepEqual(s.get().quickReplies, ["two", "one", "three"], "normalised, in the given order");
  await s.flush();
  assert.deepEqual((read(dir) as { quickReplies: unknown }).quickReplies, ["two", "one", "three"], "the file holds the list in the file order");
  assert.equal(s.put("quickReplies", ["two", "one", "three"]), "unchanged", "the same joined list");
  assert.equal(s.put("quickReplies", ["a", "a"]), "bad");
  assert.equal(s.put("quickReplies", ["!ls"]), "bad");
  assert.equal(s.put("quickReplies", Array.from({ length: 13 }, (_, i) => `r${i}`)), "bad");
  assert.deepEqual(s.get().quickReplies, ["two", "one", "three"], "unchanged after the refusals");
});

test("put(snooze/quietHours): ok, unchanged, bad; the keys are independent (a stale device)", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const until = clock.t + 3600_000;
  assert.equal(s.put("snooze", { until }), "ok");
  assert.equal(s.put("quietHours", { on: true, from: 0, to: 960, tz: "europe/berlin" }), "ok");
  assert.deepEqual(s.get().snooze, { until }, "putting quietHours leaves the standing snooze untouched");
  assert.deepEqual(s.get().quietHours, { on: true, from: 0, to: 960, tz: "Europe/Berlin" }, "canonicalised");
  assert.equal(s.put("snooze", { until }), "unchanged");
  assert.equal(s.put("quietHours", { on: true, from: 0, to: 960, tz: "Europe/Berlin" }), "unchanged", "field-wise incl. the canonical tz");
  assert.equal(s.put("snooze", { until: clock.t + 8 * 24 * 3600_000 }), "ok", "a far-future put is accepted...");
  assert.deepEqual(s.get().snooze, { until: 0 }, "...and stored as 0 (over 7 days)");
  assert.equal(s.put("snooze", { until: clock.t + 3600_000 }), "ok");
  assert.equal(s.put("snooze", { until: 0 }), "ok");
  assert.equal(s.put("snooze", { until: 5 }), "unchanged", "0 from 0: the past normalises and matches");
  assert.equal(s.put("snooze", { until: 1, x: 1 }), "bad");
  assert.equal(s.put("quietHours", { on: true, from: 0, to: 1500, tz: "UTC" }), "bad");
  assert.deepEqual(s.get().quietHours, { on: true, from: 0, to: 960, tz: "Europe/Berlin" }, "unchanged after the refusals");
  await s.flush();
  assert.deepEqual((read(dir) as { snooze: unknown }).snooze, { until: 0 }, "the file holds the snooze");
});

// --- logout-all snooze clear: FAIL CLOSED (security review M1) -----------------------------------

test("force: the memory value stands even when the write fails; the drain persists it later", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 10_000 };
  let fail = false;
  const s = createSettingsStore({
    dir, log, now: () => clock.t,
    writer: (json: string) => {
      if (fail) throw new Error("disk full");
      mkdirSync(dir, { recursive: true });
      writeFileSync(fileOf(dir), json);
    },
  });
  clock.t += 2000; // out of the write spacing window
  assert.equal(s.put("snooze", { until: clock.t + 3600_000 }), "ok", "the snooze stands");
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  fail = true;
  assert.equal(s.force("snooze", { until: 0 }), "failed", "the write failed");
  assert.deepEqual(s.get().snooze, { until: 0 }, "but the MEMORY is cleared: fail closed");
  assert.ok(seen.some((x) => x.snooze.until === 0), "the clear was broadcast even though the write failed");
  assert.ok(lines.some((l) => l.event === "settings_write_failed"), "one outage line");
  clock.t += 30_000; // the drain retry backs off; give it a window
  fail = false;
  await s.flush(); // the retry path: the disk recovered
  assert.deepEqual((read(dir) as { snooze: unknown }).snooze, { until: 0 }, "the later write persists the clear");
  assert.equal(s.force("snooze", { until: 0 }), "ok", "a healthy disk answers ok");
});

test("force skips validation never: a bad value is refused, a valid one writes at once", async () => {
  const dir = tmp();
  const { log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.equal(s.force("snooze", { until: 1, x: 1 }), "bad", "invalid values never reach memory");
  assert.deepEqual(s.get().snooze, { until: 0 });
  const until = Date.now() + 3600_000;
  assert.equal(s.force("snooze", { until }), "ok");
  assert.deepEqual(s.get().snooze, { until });
  await s.flush();
  assert.deepEqual((read(dir) as { snooze: unknown }).snooze, { until }, "written immediately");
});

// --- quotaFailover (provider failover spec, lc42 T2) ----------------------------------------------

test("put(quotaFailover): ok / unchanged / bad; the file holds the key; the guard's parser reads the store's file", async () => {
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 10_000 };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  assert.equal(s.put("quotaFailover", "stay"), "ok");
  assert.equal(s.get().quotaFailover, "stay");
  await s.flush();
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, quotaFailover: "stay" }, "the file holds the key");
  assert.equal(parseFailoverSetting(readFileSync(fileOf(dir), "utf8")), "stay", "the guard's own parser reads the store's file format");
  assert.equal(s.put("quotaFailover", "stay"), "unchanged");
  assert.equal(s.put("quotaFailover", "off"), "ok");
  assert.equal(s.get().quotaFailover, "off");
  clock.t += 300;
  assert.equal(s.put("quotaFailover", "return"), "ok");
  await s.flush();
  assert.equal(parseFailoverSetting(readFileSync(fileOf(dir), "utf8")), "return");
  for (const bad of ["STAY", "", 1, null, ["stay"], { mode: "stay" }] as unknown[]) {
    assert.equal(s.put("quotaFailover", bad as never), "bad", JSON.stringify(bad));
  }
  assert.equal(s.get().quotaFailover, "return", "unchanged after the refusals");
  // a hand-edited hostile file: the validator resets only that key, with the one warning
  const hdir = tmp();
  const { lines: hlines, log: hlog } = logger();
  writeFileSync(fileOf(hdir), '{"quotaFailover":"sometimes"}');
  const h = createSettingsStore({ dir: hdir, log: hlog });
  assert.equal(h.get().quotaFailover, "return", "the default mode");
  assert.equal(hlines.length, 1, "one warning line");
  assert.ok(!JSON.stringify(hlines).includes("sometimes"), "no file content in the log");
});

// --- lc63 T0b: a legacy palette in the file stays readable and unchanged on disk --------

test("[lc63] a stored legacy palette teal reads as dark, silently; setting dark is unchanged (file keeps teal)", () => {
  const dir = tmp();
  writeFileSync(fileOf(dir), '{"palette":"teal"}');
  const { lines, log } = logger();
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "dark" }, "teal maps to dark silently");
  assert.equal(lines.length, 0, "no warning line");
  assert.equal(s.set("palette", "dark"), "unchanged", "the mapped value equals the current one");
  assert.equal(readFileSync(fileOf(dir), "utf8"), '{"palette":"teal"}', "the file may hold teal forever (no rewrite needed)");
  assert.equal(s.set("palette", "light"), "ok", "a real change writes through");
  assert.deepEqual(read(dir), { ...DEFAULT_SETTINGS, palette: "light" });
});

// --- lc63 T6: default palette auto; a stored dark stays dark ------------------------------

test("[lc63 T6] missing file defaults to auto; a stored dark stays dark after load", () => {
  const dir = tmp();
  const { lines, log } = logger();
  assert.equal(createSettingsStore({ dir, log }).get().palette, "auto", "fresh install -> auto");
  writeFileSync(fileOf(dir), '{"palette":"dark"}');
  const s = createSettingsStore({ dir, log });
  assert.deepEqual(s.get(), { ...DEFAULT_SETTINGS, palette: "dark" }, "stored dark stays dark");
  assert.equal(lines.length, 0);
  assert.equal(s.set("palette", "dark"), "unchanged");
});

// --- [lc85-e2f] the 64 KiB settings.json cap: valid puts must not exceed it -----------------------------
const maxNames = (): string[] => Array.from({ length: 200 }, (_, i) => `s${String(i).padStart(3, "0")}${"x".repeat(60)}`);
const maxBudgets = (names: string[]): { sessions: Record<string, { limit: number; until: string }> } => {
  const now = new Date();
  const until = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return { sessions: Object.fromEntries(names.map((n) => [n, { limit: 100_000, until }])) };
};
const maxPresets = (totalTrim = 0): unknown[] => Array.from({ length: 12 }, (_, i) => {
  const roles = Array.from({ length: 16 }, (_, j) => `r${i}x${j}`.padEnd(20, "y").slice(0, 20));
  const model = "a".repeat(101);
  const models: Record<string, string> = { lead: model };
  for (const r of roles) models[r] = model;
  const len = Math.max(1, 40 - Math.floor(totalTrim / 12) - (i < totalTrim % 12 ? 1 : 0));
  return { name: "é".repeat(len - 1) + "abcdefghijkl"[i], roles, models };
});

test("lc85-e2f put: a value that would push settings.json over 64 KiB answers failed; memory, file and broadcast unchanged; a new store loads the earlier values", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: Date.now() };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const names = maxNames();
  assert.equal(s.put("budgets", maxBudgets(names)), "ok");
  clock.t += 2_000;
  assert.equal(s.setOrder(names), "ok");
  clock.t += 2_000;
  await s.flush();
  const before = s.get();
  const fileBefore = readFileSync(fileOf(dir), "utf8");
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  // precondition: the full valid set would exceed 64 KiB
  const full = { ...before, teamPresets: maxPresets() };
  assert.ok(Buffer.byteLength(JSON.stringify(full)) + 1 > 64 * 1024, "the limits really overflow the cap");
  assert.equal(s.put("teamPresets", maxPresets()), "failed");
  assert.deepEqual(s.get(), before, "memory unchanged");
  assert.deepEqual(seen, [], "no broadcast on the refused put");
  assert.equal(readFileSync(fileOf(dir), "utf8"), fileBefore, "file unchanged");
  await s.flush();
  assert.equal(readFileSync(fileOf(dir), "utf8"), fileBefore, "still unchanged after flush");
  assert.equal(s.put("teamPresets", [{ name: "Small", roles: ["backend"] }]), "ok", "a value that fits is still accepted");
  clock.t += 2_000;
  await s.flush();
  const fresh = createSettingsStore({ dir, log });
  assert.deepEqual(fresh.get().budgets, before.budgets, "budgets survive a new store");
  assert.deepEqual(fresh.get().sessionOrder, before.sessionOrder, "sessionOrder survives a new store");
  assert.deepEqual(fresh.get().teamPresets, [{ name: "Small", roles: ["backend"] }]);
});

test("lc85-e2f setOrder: an order that would push settings.json over 64 KiB answers failed, no write, no broadcast", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: Date.now() };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const names = maxNames();
  assert.equal(s.put("budgets", maxBudgets(names)), "ok");
  clock.t += 2_000;
  assert.equal(s.put("teamPresets", maxPresets()), "ok");
  clock.t += 2_000;
  await s.flush();
  const before = s.get();
  const fileBefore = readFileSync(fileOf(dir), "utf8");
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  assert.ok(Buffer.byteLength(JSON.stringify({ ...before, sessionOrder: names })) + 1 > 64 * 1024, "the limits really overflow the cap");
  assert.equal(s.setOrder(names), "failed");
  assert.deepEqual(s.get(), before, "memory unchanged");
  assert.deepEqual(seen, [], "no broadcast on the refused order");
  assert.equal(readFileSync(fileOf(dir), "utf8"), fileBefore, "file unchanged");
  clock.t += 2_000;
  await s.flush();
  const fresh = createSettingsStore({ dir, log });
  assert.deepEqual(fresh.get().budgets, before.budgets, "budgets survive a new store");
  assert.deepEqual(fresh.get().teamPresets, before.teamPresets, "teamPresets survive a new store");
  assert.deepEqual(fresh.get().sessionOrder, [], "the refused order was never written");
});

test("lc85-r1f set: a palette change near the 64 KiB cap answers failed; memory, file and broadcast unchanged", async () => {
  const dir = tmp();
  const { log } = logger();
  const clock = { t: Date.now() };
  const s = createSettingsStore({ dir, log, now: () => clock.t });
  const names = maxNames();
  assert.equal(s.put("budgets", maxBudgets(names)), "ok");
  clock.t += 2_000;
  assert.equal(s.setOrder(names), "ok");
  clock.t += 2_000;
  // shrink the preset names until the serialized file just fits under 64 KiB
  let trim = 0;
  let total = 0;
  for (; trim < 400; trim++) {
    const full = { ...s.get(), teamPresets: maxPresets(trim) };
    total = Buffer.byteLength(JSON.stringify(full)) + 1;
    if (total <= 64 * 1024) break;
  }
  assert.ok(total > 64 * 1024 - 4, `near the cap: ${total}`);
  assert.equal(s.put("teamPresets", maxPresets(trim)), "ok");
  clock.t += 2_000;
  await s.flush();
  const before = s.get();
  const fileBefore = readFileSync(fileOf(dir), "utf8");
  const seen: Settings[] = [];
  s.onChange((x) => seen.push(x));
  assert.equal(s.set("palette", "contrast"), "failed");
  assert.deepEqual(s.get(), before, "memory unchanged");
  assert.deepEqual(seen, [], "no broadcast on the refused set");
  assert.equal(readFileSync(fileOf(dir), "utf8"), fileBefore, "file unchanged");
});
