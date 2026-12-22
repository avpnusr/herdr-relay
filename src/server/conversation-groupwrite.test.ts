// A group-writable file in a group-writable root is read (this host's umask is 0002: every pi session file is 0664); world-writable stays refused.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";

const base = realpathSync(tmpDir("conv-groupwrite-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
for (const d of [base, join(base, ".pi"), join(base, ".pi", "agent")]) chmodSync(d, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });
const OPTS = { first: 4096, chunk: 4096, lineMax: 8192, budget: Infinity, onLine: () => {} };

test("0664 file in a 0775 root: read; 0666 file or 0777 root: refused", async () => {
  const f = join(root, "a.jsonl");
  writeFileSync(f, '{"type":"message"}\n');
  const rd = createConversationReader({ home: base });
  chmodSync(root, 0o775);
  chmodSync(f, 0o664);
  assert.equal((await rd.readFrom(f, root, undefined, OPTS)).ok, true, "group-writable is fine");
  chmodSync(f, 0o666);
  assert.deepEqual(await rd.readFrom(f, root, undefined, OPTS), { ok: false }, "world-writable file");
  chmodSync(f, 0o664);
  chmodSync(root, 0o777);
  assert.deepEqual(await rd.readFrom(f, root, undefined, OPTS), { ok: false }, "world-writable root");
  chmodSync(root, 0o700);
});
