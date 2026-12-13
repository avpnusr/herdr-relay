// [lc41] T3: install.json (decision 16: backups never include it; the schema is strict
// v:1; a corrupt file never consents). The reason of a refusal NEVER contains file
// content; a missing file is NOT corrupt; the file itself must be a regular 0600 file
// of ours (a symlink or a foreign uid is corrupt).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseState, readState, writeState, type InstallState } from "./state.ts";
import { memFs } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import type { SetupFs } from "./types.ts";

const UID = 1000;
const PATH = "/home/u/.config/herdr-webui/install.json";
const CANARY = "CANARY-STATE-CONTENT-xyz";

const good = (): InstallState => ({
  v: 1,
  installedAt: "2026-12-11T19:00:00.000Z",
  updatedAt: "2026-12-11T19:00:00.000Z",
  repoCommit: "0123456789abcdef0123456789abcdef01234567",
  prevCommit: null,
  remoteUrl: "https://github.com/x/y.git",
  features: { core: { installedAt: "2026-12-11T19:00:00.000Z", fingerprint: { unit: "abc", dist: null } } },
});

test("round trip", () => {
  const r = parseState(JSON.stringify(good()));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.deepEqual(r.state, good());
  // a minimal state with no features
  const m = parseState(JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: {} }));
  assert.ok(m.ok, "a tarball install (all null) is valid");
  assert.equal(m.ok ? m.state.repoCommit : "", null);
});

test("corrupt rows: each = {ok:false} with a reason that never contains the file content", () => {
  const base = good();
  const plant = (mutate: (s: Record<string, unknown>) => void): { ok: false; reason: string } => {
    const o = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    mutate(o);
    const r = parseState(JSON.stringify(o));
    assert.ok(!r.ok, `must refuse: ${JSON.stringify(mutate)}`);
    if (r.ok) return { ok: false, reason: "" };
    assert.ok(!r.reason.includes(CANARY), "the reason never echoes content");
    return r;
  };
  const noCanary = (r: { reason: string }): void => assert.ok(!r.reason.includes(CANARY));
  noCanary(plant((o) => { o.extraField = CANARY; }));
  noCanary(plant((o) => { (o.features as Record<string, unknown>)["nope"] = { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} }; }));
  noCanary(plant((o) => { o.v = 2; }));
  noCanary(plant((o) => { o.installedAt = "yesterday"; }));
  noCanary(plant((o) => { o.updatedAt = "2026-12-11 19:00:00"; }));
  noCanary(plant((o) => { o.repoCommit = "abc"; }));
  noCanary(plant((o) => { o.repoCommit = 42; }));
  noCanary(plant((o) => { o.remoteUrl = 5; }));
  noCanary(plant((o) => { (o.features as Record<string, Record<string, unknown>>).core!.installedAt = "not-a-time"; }));
  noCanary(plant((o) => { (o.features as Record<string, Record<string, unknown>>).core!.fingerprint = { x: 5 }; }));
  noCanary(plant((o) => { (o.features as Record<string, Record<string, unknown>>).core!.extra = 1; }));
  // over 64 KiB
  const big = JSON.parse(JSON.stringify(base)) as Record<string, Record<string, unknown>>;
  (big.features as Record<string, unknown>).core = { installedAt: "2026-12-11T19:00:00Z", fingerprint: { blob: "x".repeat(70 * 1024) } };
  const rBig = parseState(JSON.stringify(big));
  assert.ok(!rBig.ok, "over 64 KiB is corrupt");
  // not JSON at all
  const rNot = parseState("not json");
  assert.ok(!rNot.ok);
});

test("missing file is not corrupt", async () => {
  const fs = memFs({ "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID } }, UID);
  const r = await readState(fs, PATH);
  assert.ok(r.ok && r.state === undefined, "missing = ok + undefined");
});

test("a symlink / foreign uid / wrong mode / a dir = corrupt; the content never leaks", async () => {
  const content = JSON.stringify(good());
  const mk = (entry: FakeEntry): SetupFs => memFs({
    "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID },
    [PATH]: entry,
  }, UID);
  for (const [note, entry] of [
    ["symlink", { kind: "symlink", mode: 0o777, uid: UID, target: "/home/u/other" } as FakeEntry],
    ["foreign uid", { kind: "file", mode: 0o600, uid: 424242, content } as FakeEntry],
    ["mode 0644", { kind: "file", mode: 0o644, uid: UID, content } as FakeEntry],
    ["a directory", { kind: "dir", mode: 0o700, uid: UID } as FakeEntry],
  ] as Array<[string, FakeEntry]>) {
    const r = await readState(mk(entry), PATH);
    assert.ok(!r.ok, `${note}: corrupt`);
    if (!r.ok) assert.ok(!r.reason.includes(content.slice(0, 20)), `${note}: the reason never contains the content`);
  }
  // a healthy file reads
  const ok = await readState(mk({ kind: "file", mode: 0o600, uid: UID, content }), PATH);
  assert.ok(ok.ok && ok.state !== undefined, "a 0600 own file reads");
});

test("write is atomic 0600", async () => {
  const fs = memFs({ "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID } }, UID);
  await writeState(fs, PATH, good());
  const e = fs.dump()[PATH];
  assert.ok(e !== undefined, "written");
  assert.equal(e?.mode, 0o600, "0600");
  assert.deepEqual(Object.keys(JSON.parse(e?.content ?? "{}")), Object.keys(good()), "the exact schema");
  assert.equal(Object.keys(fs.dump()).filter((k) => k.includes(".new") || k.includes(".tmp")).length, 0, "no temp left");
  // a rename failure leaves the old file intact and no partial
  const fs2 = memFs({ "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID }, [PATH]: { kind: "file", mode: 0o600, uid: UID, content: "OLD" } }, UID);
  const origRename = fs2.rename.bind(fs2);
  (fs2 as unknown as { rename: unknown }).rename = async (a: string, b: string): Promise<void> => {
    if (b === PATH) throw new Error("rename failed");
    await origRename(a, b);
  };
  await assert.rejects(writeState(fs2, PATH, good()), /rename failed/, "the failure surfaces");
  assert.equal(fs2.dump()[PATH]?.content, "OLD", "the old file is intact");
  assert.equal(Object.keys(fs2.dump()).filter((k) => k.includes(".new")).length, 0, "no partial file");
});

test("[secrev m13] remoteUrlSha256: 64-hex accepted, junk refused, absent fine", () => {
  const base = { v: 1, installedAt: "2026-12-11T00:00:00.000Z", updatedAt: "2026-12-11T00:00:00.000Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: {} };
  const ok = parseState(JSON.stringify({ ...base, remoteUrlSha256: "a".repeat(64) }));
  assert.ok(ok.ok && ok.state.remoteUrlSha256 === "a".repeat(64), "64-hex accepted");
  const ok2 = parseState(JSON.stringify(base));
  assert.ok(ok2.ok, "absent stays fine (compat with the old schema)");
  const bad = parseState(JSON.stringify({ ...base, remoteUrlSha256: "not-hex" }));
  assert.ok(!bad.ok, "junk refused");
});
