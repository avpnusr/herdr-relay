// [lc41] T1: the trusted binary resolver. ONE table (resolve.table.json) is executed by
// this file AND later by the bash door test, so the two implementations cannot drift.
// The setup vocabulary lives in the table's own _vocabulary line: dirs/files/symlinks are
// virtual entries (owner uid|root|other, mode as octal text); ancestors not listed
// answer as clean root-owned 0755 dirs; expect pins the reason word for refusals.
// A candidate that exists but is not a regular file maps to not_found (the fixed reason
// vocabulary has no "not_regular": the lookup found nothing usable).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveBinary } from "./resolve.ts";
import { fakeFs, type FakeEntry } from "./testkit.ts";

const table = JSON.parse(readFileSync(join(dirname(new URL(import.meta.url).pathname), "resolve.table.json"), "utf8")) as {
  _vocabulary: string;
  rows: Array<{ name: string; setup: ResSetup; expect: ResExpect }>;
};
interface ResSetup { lookup: string; path: string[]; refuse?: string[]; dirs?: Array<{ path: string; mode: string; owner: string }>; files?: Array<{ path: string; mode: string; owner: string; exec?: boolean }>; symlinks?: Array<{ link: string; target: string }> }
type ResExpect = { ok: true; path: string; real: string } | { ok: false; reason: string };

const ROOT = "/fx"; // the virtual fixture root ($ROOT in the table; the bash door substitutes a real temp root)
const UID = 1000;
const sub = (s: string): string => s.replaceAll("$ROOT", ROOT);
const ownerUid = (owner: string): number => (owner === "root" ? 0 : owner === "uid" ? UID : 424242);

for (const row of table.rows) {
  test(`resolver table: ${row.name}`, async () => {
    const entries: Record<string, FakeEntry> = {};
    for (const d of row.setup.dirs ?? []) entries[sub(d.path)] = { kind: "dir", mode: Number.parseInt(d.mode, 8), uid: ownerUid(d.owner) };
    for (const f of row.setup.files ?? []) entries[sub(f.path)] = { kind: "file", mode: Number.parseInt(f.mode, 8), uid: ownerUid(f.owner) };
    for (const l of row.setup.symlinks ?? []) entries[sub(l.link)] = { kind: "symlink", mode: 0o777, uid: UID, target: sub(l.target) };
    const fs = fakeFs(entries, UID);
    const r = await resolveBinary(row.setup.lookup, { env: { PATH: row.setup.path.map(sub).join(":") }, uid: UID, fs, refuse: (row.setup.refuse ?? []).map(sub) });
    const want = row.expect;
    if (want.ok) {
      assert.deepEqual(r, { ok: true, path: sub(want.path), real: sub(want.real) }, "the resolved pair (the hit path and the realpath)");
    } else {
      assert.ok(!r.ok, "refused");
      assert.deepEqual(r, { ok: false, reason: want.reason }, "the fixed reason word");
    }
  });
}

test("bash is resolved by the same rules", async () => {
  const fs = fakeFs({ [`${ROOT}/usr/bin`]: { kind: "dir", mode: 0o755, uid: 0 }, [`${ROOT}/usr/bin/bash`]: { kind: "file", mode: 0o755, uid: 0 } }, UID);
  const r = await resolveBinary("bash", { env: { PATH: `${ROOT}/usr/bin` }, uid: UID, fs, refuse: [] });
  assert.deepEqual(r, { ok: true, path: `${ROOT}/usr/bin/bash`, real: `${ROOT}/usr/bin/bash` });
});

test("a refused first hit refuses, never falls through to a later clean hit", async () => {
  const fs = fakeFs({
    [`${ROOT}/bad`]: { kind: "dir", mode: 0o777, uid: UID },
    [`${ROOT}/bad/node`]: { kind: "file", mode: 0o755, uid: UID },
    [`${ROOT}/good`]: { kind: "dir", mode: 0o755, uid: UID },
    [`${ROOT}/good/node`]: { kind: "file", mode: 0o755, uid: UID },
  }, UID);
  const r = await resolveBinary("node", { env: { PATH: `${ROOT}/bad:${ROOT}/good` }, uid: UID, fs, refuse: [] });
  assert.deepEqual(r, { ok: false, reason: "writable_dir" }, "the first existing candidate's refusal wins; the clean later entry is never reached");
});

test("[secrev M5] trustedPath: only clean absolute entries + the node dir; a planted entry and a refused-dir entry are absent", async () => {
  const { trustedPath, dirTrusted } = await import("./resolve.ts");
  const entries: Record<string, FakeEntry> = {
    "/clean/bin": { kind: "dir", mode: 0o755, uid: UID },
    "/refused/bin": { kind: "dir", mode: 0o755, uid: UID },
    "/loose": { kind: "dir", mode: 0o777, uid: UID },
  };
  const fs = fakeFs(entries, UID);
  const ctx = { env: { PATH: `/clean/bin:/refused/bin:/loose:./rel::/clean/bin` }, uid: UID, fs, refuse: ["/refused"] };
  const p = await trustedPath({ ...ctx, nodeReal: "/usr/bin/node" });
  assert.equal(p, "/clean/bin:/usr/bin", "the clean entry + the node dir only; the refused dir, the loose dir, the relative and the empty entries are dropped");
  assert.equal(await dirTrusted("/clean/bin", ctx), true);
  assert.equal(await dirTrusted("/refused/bin", ctx), false, "under a refused dir");
  assert.equal(await dirTrusted("/loose", ctx), false, "group/world-writable");
  assert.equal(await dirTrusted("./rel", ctx), false, "relative");
  assert.equal(await dirTrusted("", ctx), false, "empty");
});
