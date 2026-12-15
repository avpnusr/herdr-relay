// The commit a build was made from (diagnostics spec, "Build commit"): `dist/build.json` = {"commit":"<7 hex>"} and the client constant __BUILD_COMMIT__.
// The file lives ONE level above the served dist/web (that directory is served without a login); the server reads it by the path staticDir/..
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Plugin } from "vite";

const realExec = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });

/** HEAD cut to 7 hex, or undefined when git fails or does not answer exactly one 40-hex id. The FULL hash is sliced here: `--short=7` can give 8+ characters and would never compare equal. */
export function buildCommit(exec: (cmd: string, args: string[]) => string = realExec): string | undefined {
  try {
    const out = exec("git", ["rev-parse", "HEAD"]).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out.slice(0, 7) : undefined;
  } catch {
    return undefined;
  }
}

/** Writes `outFile` after the bundle is written. With no commit, or when the build failed (closeBundle runs then too, writeBundle does not), it DELETES the file instead:
 *  `emptyOutDir` clears only dist/web, and a stale file (or one that names the new commit while the old dist/web stays) would claim "same". */
export function buildCommitPlugin(outFile: string, commit: string | undefined): Plugin {
  let written = false; // set by writeBundle: only a build that wrote its bundle may name its commit
  return {
    name: "hw-build-commit",
    apply: "build",
    writeBundle() { written = true; },
    closeBundle() {
      const ok = written;
      written = false;
      if (commit === undefined || !ok) { rmSync(outFile, { force: true }); return; }
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, JSON.stringify({ commit }));
    },
  };
}
