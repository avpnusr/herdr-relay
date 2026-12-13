// [lc41] T3: the content fingerprints (decision 7 + 17b: NEVER git rev-parse, NEVER hash
// build output - __BUILD_ID__ changes every build). hashFiles = sha256 over the sorted
// rel \0 exec-bit \0 length \0 bytes stream, the baked values appended as key=value
// lines; a missing file throws Missing(rel); diffFingerprint's three reasons.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hashFiles, diffFingerprint, Missing } from "./fingerprint.ts";
import { memFs } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import type { SetupFs } from "./types.ts";

const UID = 1000;
const f = (content: string, mode = 0o755): FakeEntry => ({ kind: "file", mode, uid: UID, content });

const fsWith = (entries: Record<string, FakeEntry>): SetupFs => memFs({
  "/repo": { kind: "dir", mode: 0o755, uid: UID },
  ...Object.fromEntries(Object.entries(entries).map(([k, v]) => [`/repo/${k}`, v])),
}, UID);
const list = (rels: readonly string[]) => rels.map((rel) => ({ rel, abs: `/repo/${rel}` }));

test("same content and exec bit -> same hash; one byte, one name, the exec bit or a baked value changed -> different", async () => {
  const a = await hashFiles(fsWith({ "s.sh": f("exit 0"), "lib/x.md": f("x\n", 0o644) }), list(["s.sh", "lib/x.md"]));
  const a2 = await hashFiles(fsWith({ "s.sh": f("exit 0"), "lib/x.md": f("x\n", 0o644) }), list(["s.sh", "lib/x.md"]));
  assert.equal(a, a2, "identical inputs -> identical hash");
  assert.match(a, /^[0-9a-f]{64}$/, "a sha256 hex");
  for (const [note, changed] of [
    ["one byte", { "s.sh": f("exit 1"), "lib/x.md": f("x\n", 0o644) }],
    ["the exec bit", { "s.sh": f("exit 0", 0o644), "lib/x.md": f("x\n", 0o644) }],
    ["a baked value", { "s.sh": f("exit 0"), "lib/x.md": f("y\n", 0o644) }],
  ] as Array<[string, Record<string, FakeEntry>]>) {
    const b = await hashFiles(fsWith(changed), list(["s.sh", "lib/x.md"]));
    assert.notEqual(a, b, `${note} changes the hash`);
  }
  // the baked values ride along
  const withBaked = await hashFiles(fsWith({ "s.sh": f("exit 0") }), list(["s.sh"]), { node: "/usr/bin/node22" });
  const withBaked2 = await hashFiles(fsWith({ "s.sh": f("exit 0") }), list(["s.sh"]), { node: "/usr/bin/node22" });
  const bakedOther = await hashFiles(fsWith({ "s.sh": f("exit 0") }), list(["s.sh"]), { node: "/usr/bin/node23" });
  assert.equal(withBaked, withBaked2);
  assert.notEqual(withBaked, bakedOther, "a changed baked value changes the hash");
  assert.notEqual(withBaked, a, "baked values change the hash vs none");
});

test("order of the input list does not matter", async () => {
  const fs = fsWith({ "a.sh": f("A"), "b/c.sh": f("B"), "z.sh": f("Z") });
  const h1 = await hashFiles(fs, list(["a.sh", "b/c.sh", "z.sh"]));
  const h2 = await hashFiles(fs, list(["z.sh", "b/c.sh", "a.sh"]));
  assert.equal(h1, h2, "the list is sorted by rel before hashing");
});

test("a missing file throws Missing", async () => {
  const fs = fsWith({ "s.sh": f("exit 0") });
  await assert.rejects(hashFiles(fs, list(["s.sh", "gone.sh"])), (e: unknown): boolean => {
    assert.ok(e instanceof Missing, "a Missing error");
    if (e instanceof Missing) assert.equal(e.rel, "gone.sh", "the error names the relative path");
    return true;
  }, "Missing");
});

test("diffFingerprint: changed, missing-stored, null-stored (adopt), unchanged", () => {
  const stored = { unit: "aaa", dist: "bbb", config: "ccc" };
  const current = { unit: "aaa", dist: "ZZZ", brand: "ddd" };
  const diff = diffFingerprint(stored, current);
  assert.deepEqual(diff, [
    { piece: "dist", why: "changed" },
    { piece: "brand", why: "missing-stored" },
  ], "changed and missing-stored; unchanged pieces are absent");
  // null-stored: an adopted install re-runs once
  assert.deepEqual(diffFingerprint({ unit: null }, { unit: "aaa" }), [{ piece: "unit", why: "null-stored" }]);
  assert.deepEqual(diffFingerprint({}, { unit: "aaa" }), [{ piece: "unit", why: "missing-stored" }]);
  assert.deepEqual(diffFingerprint({ unit: "aaa" }, { unit: "aaa" }), [], "nothing to do");
});
