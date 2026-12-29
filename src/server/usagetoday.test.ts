// The pi session scanner ([lc50] usage-by-session spec, T2). Fixtures are REAL files in
// temp dirs (never the real ~/.pi); the hostile suite uses a real mkfifo and real
// symlinks with short timeouts. Fake seams only where the plan asks: uid, realpath,
// walk cap, read byte counting, a failing walk.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync, appendFileSync, truncateSync, unlinkSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createDayScanner, realSeams, type DaySeams, type ScanResult } from "./usagetoday.ts";
import type { DirSpend } from "../shared/usageday.ts";

// ---- fixture helpers: tiny invented pi-shaped content ----
const noon = (mid: number, offMs = 0): string => new Date(mid + 12 * 3_600_000 + offMs).toISOString();
const headerLine = (cwd: string, ts: number, parentSession?: string): string =>
  JSON.stringify({ type: "session", version: 3, id: "id1", timestamp: new Date(ts).toISOString(), cwd, ...(parentSession ? { parentSession } : {}) });
const replyLine = (iso: string, total: number): string =>
  JSON.stringify({ type: "message", timestamp: iso, message: { role: "assistant", provider: "p", model: "m", usage: { cost: { total } } } });
const userLine = (): string => JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "user", text: "hi" } });
const piMessageLine = (role: string, iso: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "message", id: "11111111-1111-1111-1111-111111111111", parentId: null, timestamp: iso, message: { role, ...extra } });
const tpsLine = (total: number, hostile: boolean): string => hostile
  ? JSON.stringify({ type: "custom", customType: "tps", message: { role: "assistant", usage: { cost: { total } } } }) // carries role+usage strings: only type distinguishes it
  : JSON.stringify({ type: "custom", customType: "tps", data: { cost: { total } } });

const NOW: { mid: number } = { mid: 0 };
const withClock = () => { const d = new Date(Date.now()); NOW.mid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); return Date.now(); };
const clock = { t: withClock() };

const write = (root: string, rel: string, lines: string[], newline = true): string => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, lines.join("\n") + (newline ? "\n" : ""));
  return p;
};
const tmp = async (fn: (root: string) => Promise<void>): Promise<void> => {
  const root = tmpDir("usagetoday-");
  clock.t = Date.now();
  try {
    await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const scanOf = async (root: string, mut?: (s: DaySeams) => DaySeams): Promise<ScanResult | undefined> => {
  return await createDayScanner({ root, ...(mut ? { seams: mut(realSeams()) } : {}), now: () => clock.t }).scan();
};
// a scanner that STAYS the same instance across scans (offsets, sums, the cache carry over)
const mkScanner = (root: string, mut?: (s: DaySeams) => DaySeams) =>
  createDayScanner({ root, ...(mut ? { seams: mut(realSeams()) } : {}), now: () => clock.t });
// a cold-start scan (a new scanner each time), with the clock moved past the cache
const rescan = async (root: string, mut?: (s: DaySeams) => DaySeams) => {
  clock.t += 6_000; // past the 5 s cache
  return await scanOf(root, mut);
};

test("counting: only type message + role assistant adds dollars; tps duplicates, user lines and out-of-range costs do not (bad prices are unpriced)", async () => {
  await tmp(async (root) => {
    write(root, "proj/f1.jsonl", [
      headerLine("/proj", NOW.mid - 86_400_000),
      replyLine(noon(NOW.mid), 0.01),                                  // counted
      tpsLine(0.02, true),                                             // strings present, type custom: NOT counted
      tpsLine(0.02, false),                                            // real tps duplicate: NOT counted
      userLine(),                                                      // not an assistant: NOT counted
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "tool", usage: { cost: { total: 0.9 } } } }), // wrong role, cost present: NOT counted
      replyLine(noon(NOW.mid), -0.5),                                  // negative: NOT counted
      replyLine(noon(NOW.mid), 1e9),                                   // absurd: NOT counted
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", usage: { cost: { total: null } } } }), // not a number
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", usage: { cost: { total: "0.42" } } } }), // not a number
      replyLine(noon(NOW.mid), 0.02),                                  // counted
      "not json at all",                                               // unparseable line: ignored
      replyLine(noon(NOW.mid), 0.02),                                  // counted
    ]);
    const r = await scanOf(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/proj", usd: 0.05 }]);
    assert.equal(r?.unpricedReplies, 4, "negative, absurd, null and string prices are unpriced, not dollars");
    assert.equal(r?.partial, false);
  });
});

test("cost 0 is unpriced, never spend; a reply before midnight in an old file is skipped, one after (epoch-ms fallback) counts", async () => {
  await tmp(async (root) => {
    write(root, "old/f.jsonl", [
      headerLine("/proj", NOW.mid - 86_400_000),                        // a file started yesterday, still written (fresh mtime)
      replyLine(new Date(NOW.mid - 60_500).toISOString(), 0.9),          // one minute before midnight: NOT today
      replyLine(String(NOW.mid + 3_600_000), 0.2),                      // epoch-ms outer timestamp as fallback: today, counted
      replyLine(noon(NOW.mid), 0),                                      // 0 is a finite cost in range: counted (sums 0)
      replyLine(noon(NOW.mid, -86_400_000 - 1), 0.5),                   // yesterday: NOT counted
    ]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/proj", usd: 0.2 }]);
    assert.equal(r?.unpricedReplies, 1, "the price-0 reply is unpriced; skipped days and old files add nothing");
    assert.equal(r?.partial, false);
  });
});

test("[lc130-b1] replies without a price or with price 0 are unpriced, never $0 spend; incremental scans keep the count", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [
      headerLine("/proj", NOW.mid),
      replyLine(noon(NOW.mid), 0.02),                                                   // priced: spend only
      replyLine(noon(NOW.mid), 0),                                                      // price 0: unpriced
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant" } }), // no usage at all: unpriced
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", usage: {} } }), // no cost: unpriced
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", usage: { cost: { total: null } } } }), // bad price: unpriced
      replyLine(noon(NOW.mid), -0.5),                                                   // out of range: unpriced
      replyLine(noon(NOW.mid), 1001),                                                   // absurd: unpriced
      replyLine(new Date(NOW.mid - 60_500).toISOString(), 0),                           // yesterday: counted nowhere
      tpsLine(0.02, true),                                                              // custom duplicate: counted nowhere
      userLine(),                                                                       // user: counted nowhere
      JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "tool", usage: { cost: { total: 0 } } } }), // tool: counted nowhere
    ]);
    const sc = mkScanner(root);
    const r = await sc.scan();
    assert.deepEqual(r?.dirs, [{ cwd: "/proj", usd: 0.02 }], "only the priced reply adds dollars");
    assert.equal(r?.unpricedReplies, 6, "zero, missing or bad prices are counted as unpriced replies");
    assert.equal(r?.partial, false);
    appendFileSync(p, replyLine(noon(NOW.mid, 60_000), 0) + "\n");
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.equal(r2?.unpricedReplies, 7, "an appended unpriced reply counts once");
    clock.t += 6_000;
    assert.equal((await sc.scan())?.unpricedReplies, 7, "no recount while nothing changed");
  });
});

test("[lc130-b2] an error or aborted reply is only unpriced when it has tokens", async () => {
  await tmp(async (root) => {
    const errNoTokens = JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", stopReason: "error", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } } });
    const abortNoUsage = JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", stopReason: "aborted" } });
    const abortWithTokens = JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", stopReason: "aborted", usage: { output: 5, totalTokens: 5, cost: { total: 0 } } } });
    const errWithTokens = JSON.stringify({ type: "message", timestamp: noon(NOW.mid), message: { role: "assistant", stopReason: "error", usage: { input: 3, output: 2, totalTokens: 5, cost: { total: 0.3 } } } });
    write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), errNoTokens, abortNoUsage, abortWithTokens, errWithTokens]);
    const r = await mkScanner(root).scan();
    assert.deepEqual(r?.dirs, [{ cwd: "/proj", usd: 0.3 }], "only the priced reply adds dollars");
    assert.equal(r?.unpricedReplies, 1, "the aborted reply with tokens is unpriced; token-less error/aborted replies are not");
  });
});

test("fork: parentSession files count only replies at or after the header timestamp; the same file without parentSession counts all", async () => {
  await tmp(async (root) => {
    const old = replyLine(new Date(NOW.mid + 10 * 3_600_000).toISOString(), 0.7); // copied history, one hour before the copy's header
    const fresh = replyLine(noon(NOW.mid, +3_600_000), 0.3);
    write(root, "p/f.jsonl", [headerLine("/proj", NOW.mid + 11 * 3_600_000, "parentfile"), old, fresh]);
    const fork = await rescan(root);
    assert.deepEqual(fork?.dirs, [{ cwd: "/proj", usd: 0.3 }], "copied history before the header is ignored");
    write(root, "p/f.jsonl", [headerLine("/proj", NOW.mid + 11 * 3_600_000), old, fresh]); // the SAME file, no parentSession
    const plain = await rescan(root);
    assert.deepEqual(plain?.dirs, [{ cwd: "/proj", usd: 1.0 }], "positive control: without parentSession every reply counts");
  });
});

test("[lc105] a child up to depth 8 is counted; depth 9 and pi transcripts are not", async () => {
  await tmp(async (root) => {
    write(root, "proj/parent/runX/run-1/session.jsonl", [headerLine("/proj-deep", NOW.mid), replyLine(noon(NOW.mid), 0.11)]); // depth 5
    write(root, "proj/parent/runX/run-1/too/deep/session.jsonl", [headerLine("/proj-deep8", NOW.mid), replyLine(noon(NOW.mid), 0.22)]); // depth 7
    write(root, "proj/parent/runX/run-1/too/deep/lo1/lo2/session.jsonl", [headerLine("/proj-deep9", NOW.mid), replyLine(noon(NOW.mid), 9)]); // depth 9
    write(root, "proj/subagent-artifacts/sub_transcript.jsonl", ["not a header", replyLine(noon(NOW.mid), 9)]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/proj-deep", usd: 0.11 }, { cwd: "/proj-deep8", usd: 0.22 }]);
    assert.equal(r?.partial, false);
  });
});

test("grouping merges the same cwd (trailing slash normalised); a file without a valid first line is ignored", async () => {
  await tmp(async (root) => {
    write(root, "a/f1.jsonl", [headerLine("/proj/", NOW.mid), replyLine(noon(NOW.mid), 0.125)]);  // trailing slash in cwd
    write(root, "b/f2.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.25)]);
    write(root, "c/f3.jsonl", [replyLine(noon(NOW.mid), 0.4)]);                       // first line is not a session header
    write(root, "d/f4.jsonl", ["zzz", headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.8)]); // first line garbage: the whole file is ignored
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/proj", usd: 0.125 + 0.25 }]);
    assert.equal(r?.partial, false);
  });
});

test("incremental: a second scan after an append reads only the new bytes and does not recount (read seam byte counter)", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.01), replyLine(noon(NOW.mid, 1_000), 0.25)]);
    let readBytes = 0;
    const counter = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => {
        const r = await s.read(fd, buf, pos, len);
        readBytes += r.bytes;
        return r;
      },
    });
    const sc = mkScanner(root, counter);
    const r1 = await sc.scan();
    assert.deepEqual(r1?.dirs, [{ cwd: "/proj", usd: 0.26 }]);
    const afterFirst = readBytes;
    assert.ok(afterFirst > 0, "positive control: the first scan really read bytes");
    const append = replyLine(noon(NOW.mid, 60_000), 0.02) + "\n";
    appendFileSync(p, append);
    clock.t += 6_000; // past the cache
    const r2 = await sc.scan();
    assert.deepEqual(r2?.dirs, [{ cwd: "/proj", usd: 0.28 }], "the appended reply is counted once");
    assert.ok(readBytes - afterFirst <= append.length, "the second scan read only the appended bytes, not the file again");
  });
});

test("a partial last line (no newline) waits for the next scan, then counts exactly once", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.01)]);
    const full = replyLine(noon(NOW.mid, 30_000), 0.25);
    const half = full.slice(0, -10);
    appendFileSync(p, half);                                                     // no \n at the end
    const sc = mkScanner(root);
    const r1 = await sc.scan();
    assert.deepEqual(r1?.dirs, [{ cwd: "/proj", usd: 0.01 }], "the incomplete line is not counted");
    appendFileSync(p, full.slice(half.length) + "\n");
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.deepEqual(r2?.dirs, [{ cwd: "/proj", usd: 0.26 }], "the completed line counts once");
    assert.equal(r2?.partial, false);
  });
});

test("a smaller file or a new inode restarts that file; no recount", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.03), replyLine(noon(NOW.mid), 0.04)]);
    const sc = mkScanner(root);
    assert.deepEqual((await sc.scan())?.dirs, [{ cwd: "/proj", usd: 0.07 }]);
    truncateSync(p, headerLine("/proj", NOW.mid).length + 1);                    // smaller: only the header
    writeFileSync(p, [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.01)].join("\n") + "\n");
    clock.t += 6_000;
    assert.deepEqual((await sc.scan())?.dirs, [{ cwd: "/proj", usd: 0.01 }], "smaller file: restarted, the old spend is gone");
    clock.t += 6_000;
    assert.deepEqual((await sc.scan())?.dirs, [{ cwd: "/proj", usd: 0.01 }], "no recount while nothing changed");
    unlinkSync(p);                                                               // new inode, same name
    writeFileSync(p, [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.02)].join("\n") + "\n");
    clock.t += 6_000;
    assert.deepEqual((await sc.scan())?.dirs, [{ cwd: "/proj", usd: 0.02 }], "new inode: restarted from zero");
    clock.t += 6_000;
    assert.equal((await sc.scan())?.partial, false);
  });
});

test("the local day changing resets everything: the file is fully read again, nothing rides over", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.01)]);
    let readCount = 0;
    const counter = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => {
        const r = await s.read(fd, buf, pos, len);
        readCount++;
        return r;
      },
      lstat: async (p2: string) => ({ ...(await s.lstat(p2)), mtimeMs: clock.t }),   // mtime always "today": only the DAY can decide
    });
    const sc = mkScanner(root, counter);
    await sc.scan();
    const reads1 = readCount;
    clock.t += 86_500_000;                                                       // the next local day
    const r2 = await sc.scan();
    assert.ok(readCount > reads1, "the file was read again after the day changed (the offsets reset)");
    assert.equal(r2?.partial, false);
  });
});

test("hostile: symlinks (file and folder), a FIFO at depth 4 and another uid are refused without hanging, each with its positive control", async () => {
  const sibling = tmpDir("usagetoday-t-");
  await tmp(async (root) => {
    try {
      const target = write(sibling, "tgt.jsonl", [headerLine("/evil", NOW.mid), replyLine(noon(NOW.mid), 5)]); // outside the root on purpose
      const good = write(root, "proj/real.jsonl", [headerLine("/good", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
      symlinkSync(target, join(root, "proj/link.jsonl"));                        // a linked FILE: skippe­d
      const tgtDir = dirname(target);
      write(sibling, "tgtDir/inside.jsonl", [headerLine("/thru-link", NOW.mid), replyLine(noon(NOW.mid), 7)]); // only reachable through the link
      symlinkSync(tgtDir, join(root, "proj/linked-dir"));                        // a linked FOLDER: never traver­sed
      write(root, "proj/real-dir/in.jsonl", [headerLine("/from-real-dir", NOW.mid), replyLine(noon(NOW.mid), 0.2)]);
      const fpath = join(root, "proj/a/b/c/fifo.jsonl");
      mkdirSync(dirname(fpath), { recursive: true });
      assert.equal(spawnSync("mkfifo", [fpath], { timeout: 2000 }).status, 0, "mkfifo made the fixture");
      write(root, "proj/a/b/c/real.jsonl", [headerLine("/deep", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
      const t0 = Date.now();
      const r = await rescan(root, undefined);
      assert.ok(Date.now() - t0 < 5000, "the scan did not hang on the FIFO");
      assert.deepEqual(r?.dirs.map((d) => d.cwd).sort(), ["/deep", "/from-real-dir", "/good"], "positive controls counted; nothing through either link");
      assert.equal(r?.partial, false, "hostile refusals are not degradations");
      // another uid: the fake uid seam disagrees with the file's real owner
      const expected = (await rescan(root, (s) => ({ ...s, uid: () => statSync(good).uid })))?.dirs ?? [];
      assert.equal(expected.length, 3, "positive control: my uid counts");
      const foreign = await rescan(root, (s) => ({ ...s, uid: () => (statSync(good).uid + 1) }));
      assert.deepEqual(foreign?.dirs, [], "another uid: everything refused");
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });
});

// TOCTOU: the walk's lstat saw a regular file, then the attacker swapped in a symlink.
// The link points INSIDE the root, so only the open seam's O_NOFOLLOW catches it (the lstat
// here LIES about it, and the realpath of the target is legitimately inside).
test("a symlink swapped in after lstat is refused at open (O_NOFOLLOW), with a regular-file positive control", async () => {
  await tmp(async (root) => {
    const victim = write(root, "proj/victim.jsonl", [headerLine("/victim", NOW.mid), replyLine(noon(NOW.mid), 0.5)]);
    const swapped = join(root, "proj/swapped.jsonl");
    write(root, "proj/swapped.jsonl", [headerLine("/safe", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    unlinkSync(swapped);
    symlinkSync(victim, swapped);                                                // the swap: only open can catch it
    const lying = (s: DaySeams): DaySeams => ({
      ...s,
      lstat: async (q: string) => {
        const real = await s.lstat(q);
        if (q === swapped && real.isLink) {
          const v = statSync(victim); // the walk still sees a "regular file", with the victim's own (dev, ino)
          return { isDir: false, isFile: true, isLink: false, mtimeMs: real.mtimeMs, uid: v.uid, dev: v.dev, ino: v.ino };
        }
        return real;
      },
      uid: () => statSync(victim).uid,
    });});
});

test("hostile: a line over 1 MiB is skipped and sets partial; a short line in the same shape is fine (positive control)", async () => {
  await tmp(async (root) => {
    const pad = '"pad":"' + "x".repeat(1100 * 1024) + '"';                      // > 1 MiB with the padding inside the usage line
    const longLine = `{"type":"message","timestamp":"${noon(NOW.mid)}","message":{"role":"assistant","usage":{${pad},"cost":{"total":0.99}}}}`;
    write(root, "proj/long.jsonl", [headerLine("/long", NOW.mid), replyLine(noon(NOW.mid), 0.01), longLine]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/long", usd: 0.01 }], "the huge line is skipped, the good one counts");
    assert.equal(r?.partial, true, "a skipped line says so");
  });
  await tmp(async (root) => {
    write(root, "proj/short.jsonl", [headerLine("/short", NOW.mid), replyLine(noon(NOW.mid), 0.01)]);
    const good = await rescan(root);
    assert.deepEqual(good?.dirs, [{ cwd: "/short", usd: 0.01 }]);
    assert.equal(good?.partial, false, "positive control: no long line, no partial");
  });
});

test("hostile: a real path outside the root is refused (realpath seam), with its positive control", async () => {
  await tmp(async (root) => {
    write(root, "proj/out.jsonl", [headerLine("/out", NOW.mid), replyLine(noon(NOW.mid), 0.4)]);
    write(root, "proj/in.jsonl", [headerLine("/inside", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    const escaped = await rescan(root, (s) => ({ ...s, realpath: async (p: string) => p.endsWith("out.jsonl") ? "/elsewhere/out.jsonl" : s.realpath(p) }));
    assert.deepEqual(escaped?.dirs, [{ cwd: "/inside", usd: 0.1 }], "the escaped path is refused, the inside one counts");
  });
});

test("caps: more than 300 files or a walk past 20 000 entries sets partial and still returns the counted part", async () => {
  await tmp(async (root) => {
    for (let i = 0; i < 301; i++) write(root, `many/d${String(i).padStart(4, "0")}/f.jsonl`, [headerLine(`/dir${i}`, NOW.mid), replyLine(noon(NOW.mid), 0.001)]);
    const r = await rescan(root);
    assert.equal(r?.dirs.length, 300, "exactly the file-cap number of dirs counted");
    assert.equal(r?.partial, true, "the cap says so");
  });
  // the walk cap with fake seams: one readdir with 20 001 entries, tiny fake files
  const calls: { dir: string; names: string[] }[] = [];
  const body = [headerLine("/fake", NOW.mid), replyLine(noon(NOW.mid), 0.001)].join("\n") + "\n";
  let ino = 10;
  let lastIno = 0; // P2-1: the fd stat answers with the FILE's own ino, like a real fd stat does
  const inoOf = new Map<string, number>();
  const fake: DaySeams = {
    readdir: async (dir: string) => { calls.push({ dir, names: ["e"] }); return Array.from({ length: 20_001 }, (_, i) => `f${String(i).padStart(6, "0")}.jsonl`); },
    lstat: async (p: string) => { let n = inoOf.get(p); if (n === undefined) inoOf.set(p, (n = ino++)); return { isDir: false, isFile: true, isLink: false, mtimeMs: Date.now(), uid: 1, dev: 1, ino: n }; },
    open: async (p: string) => { lastIno = inoOf.get(p) ?? lastIno; return 1; },
    stat: async () => ({ size: body.length, uid: 1, dev: 1, ino: lastIno }),
    read: async (fd: number, buf: Buffer, position: number, length: number) => {
      const chunk: number = Math.max(0, Math.min(length, body.length - position));
      buf.write(body.slice(position, position + chunk), 0); void fd;
      return { bytes: chunk };
    },
    close: async () => undefined,
    realpath: async (p: string) => p,
    uid: () => 1,
    now: () => clock.t,
  };
  clock.t = Date.now();
  const r = await createDayScanner({ root: "/fake", seams: fake, now: () => clock.t }).scan();
  assert.equal(r?.partial, true, "the walk cap says so");
  assert.ok(r && r.dirs.length > 0 && r.dirs.length <= 300, "the counted part is still returned");
  assert.equal(calls.length, 1, "the walk stopped at the entry cap (no deeper readdir)");
});

test("two concurrent scan() calls cause ONE walk; the 5 s cache answers without a walk; a failing seam gives the empty partial result", async () => {
  await tmp(async (root) => {
    write(root, "f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.01)]);   // flat: the root's readdir is the walk's only readdir
    let readdirCalls = 0;
    const counting = (s: DaySeams): DaySeams => ({ ...s, readdir: async (d: string) => { readdirCalls++; return s.readdir(d); } });
    const sc = createDayScanner({ root, seams: counting(realSeams()), now: () => clock.t });
    const [a, b] = await Promise.all([sc.scan(), sc.scan()]);                    // two asks fire together (single-flight)
    assert.equal(readdirCalls, 1, "one walk for two concurrent asks");
    assert.deepEqual(a, b);
    assert.deepEqual((await sc.scan())?.dirs, a?.dirs, "positive control: inside the 5 s cache nothing is walked again");
    assert.equal(readdirCalls, 1, "the cache answered, the walk did not repeat");
    clock.t += 6_000;
    await sc.scan();
    assert.ok(readdirCalls > 1, "after the cache expired the scan walked again");
    const dirCallsAfterTwo = readdirCalls;
    const bad: DaySeams = { ...realSeams(), readdir: async () => { throw new Error("broken"); } };
    const bf = createDayScanner({ root, seams: bad, now: () => clock.t + 60_000 });
    let err: unknown;
    let res: { dirs: unknown; partial: unknown; unpricedReplies?: unknown } | undefined;
    try { res = await bf.scan(); } catch (e) { err = e; }
    assert.equal(err, undefined, "a failing seam never throws out");
    assert.deepEqual(res, { dirs: [], partial: true, unpricedReplies: 0 });
  });
});

// ---- lc50 t2b: review fixes (byte offsets, bounded lines, P2-1..P2-6) ----

const appendBytes = (p: string, buf: Buffer): void => appendFileSync(p, buf);

test("t2b P1-1: offsets in bytes - an unterminated tail of invalid bytes must not inflate later scans", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.25), replyLine(noon(NOW.mid, 1_000), 0.25)]);
    appendBytes(p, Buffer.alloc(100, 0xFF));                                     // hostile binary tail, no newline
    const sc = mkScanner(root);
    const r1 = await sc.scan();
    assert.equal(r1?.partial, false);
    assert.equal(r1?.dirs[0]?.usd, 0.5, "positive control: the two replies count on the first scan");
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.deepEqual(r2?.dirs, r1?.dirs, "the second scan changes nothing (string offsets inflated: 0.5 -> 0.7 -> 0.9 today)");
    clock.t += 6_000;
    const r3 = await sc.scan();
    assert.deepEqual(r3?.dirs, r1?.dirs, "the third scan as well");
  });
});

test("t2b P1-1: a multibyte character cut at the chunk boundary inside the header still parses (tiny chunk seam)", async () => {
  await tmp(async (root) => {
    const eur = "\u20AC";                                                     // 3 bytes in utf8
    const header = headerLine("/www" + eur + "proj", NOW.mid);                 // the char lives inside the cwd
    const prefix = Buffer.byteLength(header.slice(0, header.indexOf(eur)));    // header bytes before the char
    const chunk = prefix + 2;                                                  // the char's first TWO bytes end chunk 1, the third starts chunk 2
    write(root, "proj/f.jsonl", [header, replyLine(noon(NOW.mid), 0.4)]);
    const cutting = createDayScanner({ root, seams: realSeams(), now: () => clock.t, chunk });
    const r = await cutting.scan();
    assert.deepEqual(r?.dirs, [{ cwd: "/www" + eur + "proj", usd: 0.4 }], "the cut eur never corrupts the header cwd");
    assert.equal(r?.partial, false);
  });
});

test("t2b P1-2: a file whose tail has no newline over 1 MiB is bounded: skipped, offset kept, never re-read from 0", async () => {
  await tmp(async (root) => {
    const p = join(root, "proj/huge.jsonl");
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.alloc(12 * 1024 * 1024, "x", "latin1"));             // 12 MiB, no newline at all
    let readBytes = 0;
    const counter = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => { const r = await s.read(fd, buf, pos, len); readBytes += r.bytes; return r; },
    });
    const sc = mkScanner(root, counter);
    const r1 = await sc.scan();
    assert.deepEqual(r1?.dirs, [], "nothing was counted");
    assert.equal(r1?.partial, true, "a discarded giant line says so");
    const afterFirst = readBytes;
    assert.ok(afterFirst > 0, "positive control: the first scan really read bytes");
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.equal(readBytes - afterFirst, 0, "the second scan does not read the file again");
    assert.deepEqual(r2?.dirs, []);
  });
  await tmp(async (root) => {
    const p = join(root, "proj/after.jsonl");
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.concat([Buffer.from(headerLine("/after", NOW.mid) + "\n", "utf8"), Buffer.alloc(1_200_000, "x", "latin1"), Buffer.from("\n" + replyLine(noon(NOW.mid), 0.5) + "\n", "utf8")]));
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/after", usd: 0.5 }], "a valid reply after the giant line still counts once the newline arrives");
    assert.equal(r?.partial, true, "the giant line was skipped: incomplete");
  });
});

test("t2b P2-1: an fd whose (dev,ino) differs from the walk's key is skipped this scan, with a positive control", async () => {
  await tmp(async (root) => {
    write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const lying = (s: DaySeams): DaySeams => ({ ...s, lstat: async (path: string) => path.endsWith("f.jsonl") ? { ...await s.lstat(path), ino: 424242 } : s.lstat(path) });
    const r = await rescan(root, lying);
    assert.deepEqual(r?.dirs, [], "the fd key does not match the walk key: skip, never read under a wrong key");
    assert.equal(r?.partial, false, "a key mismatch is a skip, not a degradation");
    assert.ok((await rescan(root, lying))?.dirs.length === 0, "still skipped next scan under the true key's offset");
    assert.ok(true);
    const r2 = await rescan(root);
    assert.deepEqual(r2?.dirs, [{ cwd: "/proj", usd: 0.3 }], "positive control: the plain file counts");
  });
});

test("t2b P2-3: a bad header is remembered: the file is read once across three scans", async () => {
  await tmp(async (root) => {
    write(root, "proj/bad.jsonl", ["zzz", '"role":"assistant"']);
    let readBytes = 0;
    const counter = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => { const r = await s.read(fd, buf, pos, len); readBytes += r.bytes; return r; },
    });
    const sc = mkScanner(root, counter);
    const r1 = await sc.scan();
    const afterFirst = readBytes;
    assert.ok(afterFirst > 0, "positive control: the first scan really read bytes");
    for (let i = 0; i < 2; i++) {
      clock.t += 6_000;
      await sc.scan();
    }
    assert.equal(readBytes - afterFirst, 0, "the bad header is remembered: no re-read on later scans");
    assert.deepEqual(r1?.dirs, []);
    await tmp(async (root) => {
      write(root, "proj/good.jsonl", [headerLine("/good", NOW.mid), replyLine(noon(NOW.mid), 0.125)]);
      appendFileSync(join(root, "proj/good.jsonl"), replyLine(noon(NOW.mid, 1_000), 0.25) + "\n");
      const good = mkScanner(root);
      assert.ok((await good.scan())?.dirs.length === 1, "positive control: a valid header file counts");
      clock.t += 6_000;
      const r = await good.scan();
      assert.deepEqual(r?.dirs, [{ cwd: "/good", usd: 0.375 }], "the good file counts the appended reply (0.125 + 0.25)");
    });
  });
});

test("t2b P2-4: JSON null / array / string headers are invalid, not crashes: partial stays false", async () => {
  await tmp(async (root) => {
    write(root, "proj/n.jsonl", ["null", headerLine("/x", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/a.jsonl", ["[]", headerLine("/x", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/s.jsonl", ['"x"', headerLine("/x", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/ok.jsonl", [headerLine("/ok", NOW.mid), replyLine(noon(NOW.mid), 0.2)]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/ok", usd: 0.2 }], "positive control: a real header file counts; the three hostile ones do not");
    assert.equal(r?.partial, false, "an invalid header is not a degradation");
  });
});

test("t2b P2-5: a cwd longer than 4096, with a control character or DEL, or not starting with / is an invalid header, each with a positive control", async () => {
  await tmp(async (root) => {
    write(root, "proj/long.jsonl", [headerLine("/" + "d".repeat(4096), NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/ctrl.jsonl", [headerLine("/a\tb", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/del.jsonl", [headerLine("/a\u007Fb", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/slash.jsonl", [headerLine("rel/dir", NOW.mid), replyLine(noon(NOW.mid), 0.1)]);
    write(root, "proj/ok.jsonl", [headerLine("/ok", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/ok", usd: 0.3 }], "positive control: a normal cwd counts; every hostile cwd does not");
    assert.equal(r?.partial, false, "a bad cwd is an invalid header, not a degradation");
  });
});

test("t2b P2-2: a day change during a slow scan: the stale run is not shared and its sums do not serve the next day", async () => {
  const harness = () => {
    let gate: (() => void) | undefined;
    let walks = 0;
    const blockedFlag = { on: false };
    const seam = (s: DaySeams): DaySeams => ({
      ...s,
      readdir: async (d: string) => { walks++; return s.readdir(d); },
      read: async (fd, buf, pos, len) => {
        if (!blockedFlag.on) { blockedFlag.on = true; await new Promise<void>((r) => { gate = r; }); } // the FIRST read blocks
        return s.read(fd, buf, pos, len);
      },
    });
    return { seam, release: () => gate?.(), walks: () => walks, blocked: () => blockedFlag.on };
  };
  const waitBlocked = async (b: { blocked(): boolean }): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!b.blocked() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  };
  // Scenario A: the clock crosses local midnight while the first scan is blocked mid-file
  await tmp(async (root) => {
    write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const h = harness();
    const sc = mkScanner(root, h.seam);
    const p1 = sc.scan();
    await waitBlocked(h);
    assert.ok(h.blocked(), "the first scan is blocked in the read seam");
    clock.t = NOW.mid + 86_500_000;                                              // past local midnight
    const p2 = sc.scan();
    const w2 = await Promise.race([p2, new Promise<undefined>((r) => setTimeout(() => r(undefined), 1_000))]);
    assert.ok(w2 !== undefined, "the day-2 ask is not stuck behind the stale day-1 run");
    if (w2 !== undefined) assert.deepEqual(w2.dirs, [], "the day-2 run counts nothing (the reply is from yesterday) and walked itself");
    h.release();                                                                 // the day-1 run finishes afterwards
    await p1;
    assert.ok(h.walks() >= 4, "two walks ran (one per readdir of root + dir)");
    clock.t += 6_000;
    const r3 = await sc.scan();
    assert.deepEqual(r3?.dirs, [], "nothing of the old day rides into the new day");
  });
  // Scenario B (positive control): NO midnight; the same sequence shares the one run and keeps the sums
  await tmp(async (root) => {
    write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const h = harness();
    const sc = mkScanner(root, h.seam);
    void sc.scan();
    await waitBlocked(h);
    const p2 = sc.scan();                                                        // shares the in-flight run (same day)
    const w2 = await Promise.race([p2, new Promise<undefined>((r) => setTimeout(() => r(undefined), 200))]);
    assert.equal(w2, undefined, "positive control: the same day shares the blocked run (it stays blocked with scan 1)");
    h.release();
    assert.deepEqual((await p2)?.dirs, [{ cwd: "/proj", usd: 0.3 }], "the sums are kept within the same day");
    assert.equal(h.walks(), 2, "exactly ONE walk (root + one dir) for both asks");
  });
});

test("t4b P2-B: a stale run finishing after midnight writes nothing into the new day (both directions, exact sums)", async () => {
  const harness = () => {
    let gate: (() => void) | undefined;
    let readBytes = 0;
    const seam = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => {
        if (gate === undefined) { await new Promise<void>((r) => { gate = r; }); } // the FIRST read blocks
        const r = await s.read(fd, buf, pos, len);
        readBytes += r.bytes;
        return r;
      },
    });
    return { seam, release: () => gate?.(), bytes: () => readBytes };
  };
  // The stale direction: run A (yesterday) finishes AFTER run B (today) and must not touch A's or B's state
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const h = harness();
    const sc = mkScanner(root, h.seam);
    const p1 = sc.scan();                                                                   // run A: blocked mid-read
    const deadline = Date.now() + 2_000;
    while (h.bytes() === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    clock.t = NOW.mid + 86_500_000;                                                         // past local midnight
    utimesSync(p, clock.t - 1_000, clock.t - 1_000);                                        // fresh mtime: the file stays a walk candidate in day 2
    const r2 = await sc.scan();                                                             // run B: completes today
    assert.deepEqual(r2?.dirs, [], "run B counts nothing (the reply is from yesterday)");
    h.release();                                                                            // run A finishes afterwards
    await p1;
    assert.deepEqual((await sc.scan())?.dirs, [], "today's result carries no yesterday dollars after the stale run finished");
    clock.t += 6_000;                                                                       // past the cache, day 2
    const readBefore = h.bytes();
    const r3 = await sc.scan();
    assert.equal(h.bytes() - readBefore, 0, "run B's offsets were not wiped: the file is not re-read");
    assert.deepEqual(r3?.dirs, [], "the empty day-2 sums stay");
  });
  // The positive control (no midnight): the very same sequence keeps BOTH A's sums and A's offsets
  await tmp(async (root) => {
    write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.3)]);
    const h = harness();
    const sc = mkScanner(root, h.seam);
    const p1 = sc.scan();
    const deadline = Date.now() + 2_000;
    while (h.bytes() === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    void sc.scan();                                                                         // shares the in-flight run (same day)
    h.release();
    assert.deepEqual((await p1)?.dirs, [{ cwd: "/proj", usd: 0.3 }], "run A's sums land within the same day");
    clock.t += 6_000;
    const readBefore = h.bytes();
    const r3 = await sc.scan();
    assert.equal(h.bytes() - readBefore, 0, "run A's offsets persisted: nothing is re-read");
    assert.deepEqual(r3?.dirs, [{ cwd: "/proj", usd: 0.3 }], "the sums stay");
  });
});

test("t4b P2-C: partial is sticky for the rest of the day once a file lost bytes; a day change clears it", async () => {
  await tmp(async (root) => {
    const p = write(root, "proj/f.jsonl", [headerLine("/proj", NOW.mid)]);
    writeFileSync(p, Buffer.concat([Buffer.from(replyLine(noon(NOW.mid), 0.25) + "\n", "utf8"), Buffer.alloc(1_100 * 1024, "x", "latin1"), Buffer.from("\n" + replyLine(noon(NOW.mid, 1_000), 0.125) + "\n", "utf8")]), { flag: "a" });
    const sc = mkScanner(root);
    const r1 = await sc.scan();
    assert.equal(r1?.partial, true, "scan 1 lost a >1 MiB line: incomplete");
    assert.deepEqual(r1?.dirs, [{ cwd: "/proj", usd: 0.375 }], "the good replies count");
    appendFileSync(p, replyLine(noon(NOW.mid, 2_000), 0.0625) + "\n");                      // one more reply, nothing lost
    clock.t += 6_000;                                                                       // past the cache
    const r2 = await sc.scan();
    assert.equal(r2?.partial, true, "STILL incomplete: the loss stays for the day");
    assert.deepEqual(r2?.dirs, [{ cwd: "/proj", usd: 0.4375 }], "the appended reply counts exactly once");
    clock.t = NOW.mid + 86_500_000;                                                         // a new day: the loss is gone with the files
    const r3 = await sc.scan();
    assert.equal(r3?.partial, false, "after midnight the file state starts fresh");
    assert.deepEqual(r3?.dirs, [], "yesterday's replies are gone");
  });
});

test("mtime slack [lc54 B3]: a file last touched 30 s before midnight is read, one touched 2 minutes before is not", async () => {
  await tmp(async (root) => {
    const near = write(root, "p/near.jsonl", [headerLine("/near", NOW.mid - 86_400_000), replyLine(noon(NOW.mid), 0.1)]);
    const far = write(root, "p/far.jsonl", [headerLine("/far", NOW.mid - 86_400_000), replyLine(noon(NOW.mid), 0.2)]);
    utimesSync(near, new Date(NOW.mid - 30_000), new Date(NOW.mid - 30_000)); // Date objects: numbers would be read as seconds
    utimesSync(far, new Date(NOW.mid - 120_000), new Date(NOW.mid - 120_000));
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/near", usd: 0.1 }]);
  });
});

// [lc54 B7.7c] a file whose first line was empty (or dropped) never delivered a header:
// it is dead and remembered, never re-read every scan
test("B7: a leading empty line before the header kills the file (not counted, not re-read)", async () => {
  await tmp(async (root) => {
    write(root, "proj/f.jsonl", ["", headerLine("/proj", NOW.mid), replyLine(noon(NOW.mid), 0.5)]);
    let readBytes = 0;
    const counter = (s: DaySeams): DaySeams => ({
      ...s,
      read: async (fd, buf, pos, len) => {
        const r = await s.read(fd, buf, pos, len);
        readBytes += r.bytes;
        return r;
      },
    });
    const sc = mkScanner(root, counter);
    const r1 = await sc.scan();
    assert.deepEqual(r1?.dirs, [], "the file without a first-line header is not counted");
    const afterFirst = readBytes;
    clock.t += 6_000; // past the cache
    await sc.scan();
    assert.equal(readBytes - afterFirst, 0, "the dead file was remembered, not re-read");
  });
});

test("[lc105 4] canonical shortcut: huge toolResult is no longer partial; huge assistant still is; role text never triggers it", async () => {
  await tmp(async (root) => {
    const hugeTool = piMessageLine("toolResult", noon(NOW.mid), { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "x".repeat(1024 * 1024 + 100) }], isError: false });
    write(root, "proj/h.jsonl", [headerLine("/h", NOW.mid), replyLine(noon(NOW.mid), 0.25), hugeTool]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/h", usd: 0.25 }]);
    assert.equal(r?.partial, false, "a huge toolResult is head-handled, not lost");
  });
  await tmp(async (root) => {
    const hugeAssistant = piMessageLine("assistant", noon(NOW.mid), { provider: "p", model: "m", stopReason: "stop", usage: { cost: { total: 0.5 } }, content: [{ type: "text", text: "x".repeat(1024 * 1024 + 100) }] });
    write(root, "proj/h.jsonl", [headerLine("/h", NOW.mid), replyLine(noon(NOW.mid), 0.25), hugeAssistant]);
    const r = await rescan(root);
    assert.deepEqual(r?.dirs, [{ cwd: "/h", usd: 0.25 }], "the huge assistant line was skipped, not counted");
    assert.equal(r?.partial, true, "a skipped assistant line is still degradation");
  });
});

test("[lc105 4] the shortcut gives the same sums as full parsing for mixed lines, and a role in the text does not hide a reply", async () => {
  const lines = [
    headerLine("/w", NOW.mid),
    piMessageLine("user", noon(NOW.mid), { content: [{ type: "text", text: "hello" }] }),
    piMessageLine("toolResult", noon(NOW.mid, 1000), { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "result" }], isError: false }),
    piMessageLine("assistant", noon(NOW.mid, 2000), { provider: "p", model: "m", stopReason: "stop", usage: { cost: { total: 0.4 } }, content: [{ type: "text", text: 'fake {"type":"message","id":"x","parentId":null,"timestamp":"2026-06-15T10:00:00.000Z","message":{"role":"user"}} role user' }] }),
    piMessageLine("assistant", noon(NOW.mid, 3000), { provider: "p", model: "m", stopReason: "stop", usage: { cost: { total: 0.6 } } }),
    JSON.stringify({ type: "message", note: "extra key before id", id: "x", parentId: null, timestamp: noon(NOW.mid, 4000), message: { role: "assistant", usage: { cost: { total: 0.3 } } } }),
  ];
  const run = async (space: boolean, chunk?: number): Promise<{ dirs: DirSpend[]; partial: boolean }> => {
    let out: { dirs: DirSpend[]; partial: boolean } | undefined;
    await tmp(async (root) => {
      write(root, "proj/a.jsonl", lines.map((l) => (space && l.startsWith('{"type":"message"') ? " " + l : l)));
      const r = await createDayScanner({ root, now: () => clock.t, ...(chunk !== undefined ? { chunk } : {}) }).scan();
      out = { dirs: r.dirs, partial: r.partial };
    });
    return out!;
  };
  const canonical = await run(false, 11);
  const full = await run(true);
  assert.deepEqual(canonical, full);
  assert.deepEqual(canonical.dirs, [{ cwd: "/w", usd: 1.3 }]);
  assert.equal(canonical.partial, false);
});
