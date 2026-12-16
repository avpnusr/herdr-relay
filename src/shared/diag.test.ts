// [lc49 T1] the diagnostics snapshot type and its strict validator: unknown keys are
// dropped, a bad commit id is dropped from versions (not fatal), a bad number or disk
// shape refuses the whole snapshot. The collector (T3) is the only producer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiag, type Diag, type DiskDiag } from "./diag.ts";

const disk = (id: "home" | "root", over: Partial<DiskDiag> = {}): DiskDiag => ({ id, usedB: 10, freeB: 5, totalB: 15, ...over });

const good = (): Diag => ({
  uptimeS: 123.5,
  versions: { running: "abc1234", checkout: "abc1234", build: "def5678" },
  disks: [disk("home"), disk("root", { usedB: 1, freeB: 2, totalB: 3 })],
  load5: 0.42,
  cores: 8,
  memFreeB: 1e9,
  memTotalB: 1.6e10,
});

test("a good object round-trips exactly (unknown keys dropped everywhere)", () => {
  const raw = { ...good(), extra: "x" };
  (raw.disks[0] as unknown as Record<string, unknown>).pwned = "/etc/passwd";
  (raw.versions as unknown as Record<string, unknown>).evil = "1234567890abcdef";
  const d = parseDiag(raw)!;
  assert.deepEqual(d, good(), "only the known fields survive");
  assert.ok(!JSON.stringify(d).includes("pwned") && !JSON.stringify(d).includes("evil"));
  assert.ok(!JSON.stringify(d).includes("extra"));
});

test("a commit that is not 7 lowercase hex is dropped from versions, never fatal", () => {
  for (const bad of ["ABC1234", "1234567X", "abc123", "abc1 34", "abc12345", 7, null]) {
    const base = good();
    const d = parseDiag({ ...base, versions: { ...base.versions, running: bad } })!;
    assert.ok(d, `running = ${JSON.stringify(bad)} is not fatal`);
    assert.equal(d.versions.running, undefined, "the bad commit is dropped");
    assert.equal(d.versions.checkout, "abc1234", "the good fields survive");
  }
});

test("non-finite or negative numbers refuse the snapshot", () => {
  for (const over of [
    { uptimeS: NaN },
    { uptimeS: Infinity },
    { memFreeB: -1 },
    { cores: -0.5 },
    { memTotalB: 1e400 }, // parses as Infinity: non-finite
    { load5: NaN },
    { load5: -0.1 },
    { disks: [disk("home", { usedB: NaN })] },
  ]) {
    assert.equal(parseDiag({ ...good(), ...over }), undefined, JSON.stringify(over));
  }
  const d = parseDiag(good())!;
  assert.equal(d.load5, 0.42, "positive control: the same fields with valid values pass");
});

test("disks: 0 allowed, more than 2 refused, duplicate or unknown id refused; bad id values (hostile) refused", () => {
  assert.deepEqual(parseDiag({ ...good(), disks: [] })!.disks, [], "0 disks (both statfs failed) is valid");
  assert.equal(parseDiag({ ...good(), disks: [disk("home"), disk("root"), disk("home", { usedB: 9, freeB: 9, totalB: 9 })] }), undefined, "3 disks");
  assert.equal(parseDiag({ ...good(), disks: [disk("home"), disk("home")] }), undefined, "duplicate id");
  assert.equal(parseDiag({ ...good(), disks: [{ ...(disk("home") as unknown as Record<string, unknown>), id: "pwned" } as never] }), undefined, "unknown id");
  assert.equal(parseDiag({ ...good(), disks: [{ ...(disk("home") as unknown as Record<string, unknown>), id: 5 } as never] }), undefined, "a non-string id (the __proto__ class)");
  assert.equal(parseDiag({ ...good(), disks: "x" }), undefined);
  assert.equal(parseDiag({ ...good(), disks: [null] }), undefined);
  const two = parseDiag({ ...good(), disks: [disk("home"), disk("root", { usedB: 1, freeB: 2, totalB: 3 })] })!;
  assert.deepEqual(two.disks, good().disks, "positive control: home + root pass");
});

test("a missing cores refuses the snapshot; a missing load5 is fine", () => {
  const noCores = good() as unknown as Record<string, unknown>;
  delete noCores.cores;
  assert.equal(parseDiag(noCores), undefined);
  const noLoad = good() as unknown as Record<string, unknown>;
  delete noLoad.load5;
  const d = parseDiag(noLoad)!;
  assert.equal(d.load5, undefined, "load5 stays absent");
  assert.equal(d.cores, 8, "positive control: the rest survives");
});

test("garbage shapes are undefined (not an object, a missing versions of the wrong shape, a raw array)", () => {
  for (const bad of [undefined, null, 5, "x", [], true]) {
    assert.equal(parseDiag(bad), undefined, String(JSON.stringify(bad) ?? bad));
  }
  assert.equal(parseDiag({ ...good(), versions: "x" }), undefined);
  assert.equal(parseDiag({ ...good(), versions: [] }), undefined);
  const noVersions = good() as unknown as Record<string, unknown>;
  delete noVersions.versions;
  assert.deepEqual(parseDiag(noVersions)!.versions, {}, "versions entirely absent is fine (every read may fail)");
  assert.equal(parseDiag({ ...good(), disks: [{ ...disk("home"), totalB: {} } as never] }), undefined);
});

// ---- [lc54 B8] git guard flags: which container projects are flagged --------------------

test("git flags: a valid git object parses and keeps both lists; a snapshot without git has no git key", () => {
  const withGit = parseDiag({ ...good(), git: { tamper: ["shop"], unverified: [] } })!;
  assert.deepEqual(withGit.git, { tamper: ["shop"], unverified: [] }, "the flags survive");
  const withoutGit = parseDiag(good())!;
  assert.equal("git" in withoutGit, false, "no git key without git input");
});

test("git flags: an invalid entry is dropped, never fatal", () => {
  const d = parseDiag({ ...good(), git: { tamper: ["a b", "../x", "x".repeat(100), 42, "ok-name"], unverified: [] } })!;
  assert.deepEqual(d.git?.tamper, ["ok-name"], "only the valid name survives");
});

test("git flags: duplicates are removed and more than 20 are cut to the first 20", () => {
  const many = Array.from({ length: 30 }, (_, i) => `proj-${i}`);
  const d = parseDiag({ ...good(), git: { tamper: ["a", "a", "a", ...many], unverified: [] } })!;
  assert.deepEqual(d.git?.tamper, ["a", ...Array.from({ length: 19 }, (_, i) => `proj-${i}`)], "deduped then cut to 20");
  assert.equal(d.git?.tamper.length, 20);
});

test("git flags: a hostile git shape refuses the whole snapshot", () => {
  assert.equal(parseDiag({ ...good(), git: "x" }), undefined, "git as a string refuses");
  assert.equal(parseDiag({ ...good(), git: { tamper: "x" } }), undefined, "tamper as a string refuses");
  assert.equal(parseDiag({ ...good(), git: { tamper: ["ok"], unverified: "x" } }), undefined, "unverified as a string refuses");
});

test("git flags: unknown keys inside git never appear in the output; git with both lists empty is absent", () => {
  const d = parseDiag({ ...good(), git: { tamper: [], unverified: [], path: "/etc" } })!;
  assert.equal("git" in d, false, "both lists empty: no git key at all");
  const d2 = parseDiag({ ...good(), git: { tamper: ["a"], unverified: [], path: "/etc" } })!;
  assert.deepEqual(d2.git, { tamper: ["a"], unverified: [] }, "the unknown key never rides along");
});
