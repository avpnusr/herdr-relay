// Test helper: a temp dir that is removed when the test file ends, even when a test leaves a read-only
// subdir behind. /tmp is a RAM-backed tmpfs on the dev host: a leaked dir is leaked memory (it OOM-killed
// the herdr session on 2026-12-16).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const dirs = new Set<string>();

/** Like mkdtempSync(join(tmpdir(), prefix)), removed at the end of the test file. */
export function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.add(d);
  return d;
}

after(() => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {
      spawnSync("chmod", ["-R", "u+rwX", d], { timeout: 10_000 }); // a test left a 0555 dir: make it removable, then retry
      try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* nothing more to do */ }
    }
  }
  dirs.clear();
});
