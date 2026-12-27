// [lc49 T3] the snapshot collector over FAKE seams: exact unit math, the root disk
// added only on a real different filesystem, the load rule, every failing read absent
// (never a throw), the result passes parseDiag, and no path-looking seam value escapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectDiag, createDiag, gitFlagsOf, type DiagSeams } from "./diagnostics.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDiag, type Diag } from "../shared/diag.ts";

const seam = (over: Partial<DiagSeams> = {}): DiagSeams => ({
  home: "/home/u",
  // both fixture homes get the home triple, so a test may rename `home` (the path-leak test) without breaking the fakes
  statfs: (p: string) => (p === "/home/u" || p === "/home/x"
    ? { bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 }
    : { bsize: 512, blocks: 100, bfree: 50, bavail: 40 }),
  devOf: (p: string) => (p === "/home/u" || p === "/home/x" ? 2053 : 2054),
  loadavg: () => [1.1, 0.4, 0.9],
  cores: () => 8,
  freemem: () => 1e9,
  totmem: () => 16e9,
  uptime: () => 123.5,
  checkout: () => "abc1234",
  build: () => "def5678",
  running: "abc1234",
  ...over,
});

test("disk units: freeB = bavail*bsize, usedB = (blocks-bfree)*bsize, totalB = blocks*bsize; both disks present", () => {
  const d = collectDiag(seam());
  assert.deepEqual(d.disks, [
    { id: "home", usedB: (1000 - 300) * 4096, freeB: 250 * 4096, totalB: 1000 * 4096 },
    { id: "root", usedB: (100 - 50) * 512, freeB: 40 * 512, totalB: 100 * 512 },
  ]);
  assert.equal(d.uptimeS, 123.5);
  assert.deepEqual(d.versions, { running: "abc1234", checkout: "abc1234", build: "def5678" });
  assert.deepEqual({ cores: d.cores, load5: d.load5, memFreeB: d.memFreeB, memTotalB: d.memTotalB },
    { cores: 8, load5: 0.4, memFreeB: 1e9, memTotalB: 16e9 });
});

test("the root disk needs BOTH a different dev AND a different (bsize, blocks, bfree): neither alone adds it", () => {
  assert.deepEqual(collectDiag(seam({ devOf: (p: string) => (p === "/home/u" ? 2053 : 2054), statfs: () => ({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 9999 }) })).disks.length, 1,
    "different dev but the same statfs triple: the same filesystem, no root disk");
  assert.deepEqual(collectDiag(seam({ devOf: () => 2053 })).disks.length, 1,
    "same dev, different statfs numbers: no root disk");
  assert.deepEqual(collectDiag(seam()).disks.length, 2, "both different: the root disk is added");
});

test("load5: [0,0,0] is unknown -> absent; otherwise loadavg()[1] (the 5-minute average)", () => {
  const none = collectDiag(seam({ loadavg: () => [0, 0, 0] }));
  assert.equal(none.load5, undefined);
  assert.equal(collectDiag(seam({ loadavg: () => [7, 2.5, 1] })).load5, 2.5);
  assert.equal(collectDiag(seam({ loadavg: () => [5, 0, 1] })).load5, 0, "a genuine 0 on [1] with other values IS the value");
  assert.equal(collectDiag(seam({ loadavg: () => { throw new Error("boom"); } })).load5, undefined, "a throwing loadavg is absent");
});

test("a throwing statfs drops only that disk; both failing leaves [] and parseDiag still accepts it", () => {
  const noHome = collectDiag(seam({ statfs: (p: string) => { if (p === "/home/u") throw new Error("boom"); return { bsize: 512, blocks: 100, bfree: 50, bavail: 40 }; } }));
  assert.deepEqual(noHome.disks, [{ id: "root", usedB: 25_600, freeB: 20_480, totalB: 51_200 }]);
  const noRoot = collectDiag(seam({ statfs: (p: string) => { if (p === "/") throw new Error("boom"); return { bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 }; } }));
  assert.deepEqual(noRoot.disks, [{ id: "home", usedB: (1000 - 300) * 4096, freeB: 250 * 4096, totalB: 1000 * 4096 }]);
  const none = collectDiag(seam({ statfs: () => { throw new Error("boom"); } }));
  assert.deepEqual(none.disks, []);
  assert.deepEqual(parseDiag(none), none, "parseDiag accepts an empty disk list (T1)");
});

test("every seam failing yields a valid Diag and never throws; bad commits are dropped", () => {
  const dead: DiagSeams = {
    home: "/home/u",
    statfs: () => { throw new Error("boom"); },
    devOf: () => { throw new Error("boom"); },
    loadavg: () => { throw new Error("boom"); },
    cores: () => { throw new Error("boom"); },
    freemem: () => { throw new Error("boom"); },
    totmem: () => { throw new Error("boom"); },
    uptime: () => { throw new Error("boom"); },
    checkout: () => { throw new Error("boom"); },
    build: () => { throw new Error("boom"); },
    running: "not-a-sha",
  };
  let d: Diag | undefined;
  assert.doesNotThrow(() => { d = collectDiag(dead); });
  assert.equal(parseDiag(d!) !== undefined, true, "the all-dead snapshot is still a valid Diag");
  assert.deepEqual(d!.versions, {}, "a bad running and dead readers leave versions empty");
  assert.deepEqual(d!.disks, []);
  assert.equal(d!.load5, undefined);
});

test("a non-7-hex commit from a seam is dropped, a good one survives (the message never carries junk)", () => {
  const d = collectDiag(seam({ checkout: () => "/etc/passwd", build: () => "1234567890abcdef", running: "abc1234" }));
  assert.deepEqual(d.versions, { running: "abc1234" });
});

test("no path-looking seam value reaches the result; the good values do", () => {
  const d = collectDiag(seam({ home: "/home/x" }));
  const json = JSON.stringify(d);
  assert.ok(!json.includes("/"), "no path (the home never, and no seam string) leaves the collector");
  assert.ok(json.includes("abc1234") && json.includes("def5678"), "positive control: the commits survive");
  assert.ok(json.includes(String(250 * 4096)), "positive control: the disk numbers survive");
});

test("collectDiag reads the disk of home and root through shared statfs results, one call per path", () => {
  const calls = { checkout: 0, build: 0, statfsHome: 0, statfsRoot: 0 };
  const s = seam({
    checkout: () => { calls.checkout++; return "abc1234"; },
    build: () => { calls.build++; return "def5678"; },
    statfs: (p: string) => {
      if (p === "/home/u") calls.statfsHome++;
      else calls.statfsRoot++;
      return p === "/home/u" || p === "/home/x"
        ? { bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 }
        : { bsize: 512, blocks: 100, bfree: 50, bavail: 40 };
    },
  });
  const d = collectDiag(s);
  assert.deepEqual(d.disks.map((x) => x.id).sort(), ["home", "root"], "both disks still collected");
  assert.deepEqual(calls, { checkout: 1, build: 1, statfsHome: 1, statfsRoot: 1 }, "each seam read exactly once");
});

test("createDiag caches the snapshot server-wide for 1 s (deterministic via the injected now)", () => {
  let collects = 0;
  let clock = 0;
  const s = seam({ uptime: () => { collects++; return 1; } });
  const get = createDiag({ running: "abc1234", repoRoot: "/nowhere", buildFile: "/nowhere", seams: s, now: () => clock });
  get();
  get();
  get();
  assert.equal(collects, 1, "three calls inside a second collect once");
  clock = 999;
  get();
  assert.equal(collects, 1, "999 ms after the first collect is still cached");
  clock = 1000;
  const v = get();
  assert.equal(collects, 2, "at exactly 1 s it collects again");
  assert.equal(v.uptimeS, 1, "the fresh snapshot is returned");
});

test("the collected snapshot survives a JSON roundtrip through parseDiag unchanged", () => {
  const d = collectDiag(seam());
  assert.deepEqual(parseDiag(JSON.parse(JSON.stringify(d))), d);
});

// ---- [lc54 B8] the .git guard flags of the container projects ----------------------------

test("gitFlags: flagged names appear sorted, deduped and validated; read once per collect", () => {
  let calls = 0;
  const many = Array.from({ length: 25 }, (_, i) => `proj-${String(i).padStart(2, "0")}`);
  const d = collectDiag(seam({
    gitFlags: () => {
      calls++;
      return { tamper: ["zeta", "alpha", "zeta", "bad name", "../up", 42 as unknown as string, ...many], unverified: ["beta", "alpha"] };
    },
  }));
  assert.deepEqual(d.git?.tamper, ["alpha", ...many.slice(0, 19)], "sorted, deduped, invalid dropped, cut to the first 20");
  assert.equal(d.git?.tamper.length, 20, "the cap");
  assert.deepEqual(d.git?.unverified, ["alpha", "beta"], "sorted, deduped, invalid entries dropped; a name in both lists stays in both");
  assert.equal(calls, 1, "the seam is read exactly once per collect");
});

test("gitFlags: a throwing seam and two empty lists both give no git key", () => {
  assert.equal("git" in collectDiag(seam({ gitFlags: () => { throw new Error("boom"); } })), false, "a throw = no git key");
  assert.equal("git" in collectDiag(seam({ gitFlags: () => ({ tamper: [], unverified: [] }) })), false, "nothing flagged: no git key");
});

test("gitFlagsOf: corrupt state = empty lists; tamper outranks unverified; a host session (no entry) is ignored", () => {
  const modes = (over: Partial<Pick<import("./sessionmodes.ts").SessionModes, "state" | "names" | "get">> = {}) => ({
    state: () => "ok" as const,
    names: () => ["shop", "blog", "host1"],
    get: (n: string) => (n === "shop" ? { backend: "podman" as const, dir: "/d/shop", gitTamper: true, gitUnverified: true }
      : n === "blog" ? { backend: "podman" as const, dir: "/d/blog", gitUnverified: true }
      : undefined), // host1 has no entry
    ...over,
  });
  assert.deepEqual(gitFlagsOf(modes()), { tamper: ["shop"], unverified: ["blog"] }, "tamper wins for shop; blog stays unverified; host1 ignored");
  assert.deepEqual(gitFlagsOf(modes({ state: () => "corrupt" as const })), { tamper: [], unverified: [] }, "corrupt = no reliable reading");
});

test("createDiag passes gitFlags through: within the 1 s cache the seam is read once", () => {
  let calls = 0;
  const get = createDiag({
    running: "abc1234",
    repoRoot: "/fake",
    buildFile: "/fake/build.json",
    now: () => 1_000_000,
    seams: seam({ gitFlags: () => { calls++; return { tamper: ["shop"], unverified: [] }; } }),
  });
  const a = get();
  const b = get(); // inside the 1 s window
  assert.deepEqual(a.git, { tamper: ["shop"], unverified: [] });
  assert.deepEqual(b.git, { tamper: ["shop"], unverified: [] });
  assert.equal(calls, 1, "the 1 s cache covers the flag seam too");
});

test("[lc109 wire] createDiag: running reads its own release.json; the checkout value is the commit of current (no current -> the git checkout)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hw-diag-rel-"));
  try {
    const write = (p: string, commit: string | null): string => {
      writeFileSync(p, JSON.stringify({ v: 1, commit, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }));
      return p;
    };
    const own = write(join(dir, "release.json"), "a".repeat(40));
    const cur = write(join(dir, "current.json"), "b".repeat(40));
    const s: DiagSeams = seam({ home: dir, running: undefined, checkout: undefined });
    const get = createDiag({ running: undefined, repoRoot: "/nonexistent", buildFile: join(dir, "none"), releaseFile: own, currentFile: cur, seams: s, now: () => 10 });
    const d = get();
    // the seams fixture overrides checkout/running; check the real createDiag seams through a second call without seams
    assert.equal(parseDiag(d) !== undefined, true);
    const real = createDiag({ running: undefined, repoRoot: dir, buildFile: join(dir, "none"), releaseFile: own, currentFile: cur, now: () => 10 });
    const realD = real();
    assert.deepEqual(realD.versions, { running: "aaaaaaa", checkout: "bbbbbbb" });
    // a tarball release commit null: running absent; current tarball absent (unreadable)
    const tarOwn = write(join(dir, "tar-release.json"), null);
    const tarCur = write(join(dir, "tar-current.json"), null);
    const tarGet = createDiag({ running: undefined, repoRoot: dir, buildFile: join(dir, "none"), releaseFile: tarOwn, currentFile: tarCur, now: () => 10 });
    assert.deepEqual(tarGet().versions, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
