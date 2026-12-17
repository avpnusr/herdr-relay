// lc56 contract: the queue model's PROJECT_DIR_RE must stay identical to the bash
// HT_PATH_RE in the team-setup script (herdr types paths built from it into a shell).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROJECT_DIR_RE } from "./queue.ts";

test("PROJECT_DIR_RE equals the team script's HT_PATH_RE", () => {
  const p = fileURLToPath(new URL("../../team-setup/lib/herdr-team-lib.sh", import.meta.url)); // the in-repo copy
  assert.ok(existsSync(p), "team-setup/lib/herdr-team-lib.sh is in the repository");
  const m = /^HT_PATH_RE='(.*)'/m.exec(readFileSync(p, "utf8")); // the line may carry a trailing comment
  assert.ok(m, "a quoted HT_PATH_RE= line was found");
  assert.equal(PROJECT_DIR_RE.source.replaceAll("\\/", "/"), m[1]);
});
