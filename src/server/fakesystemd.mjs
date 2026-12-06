#!/usr/bin/env node
// Fake `systemd-run` / `systemctl` for herdr-webui tests. Which one it emulates comes
// from its own file name (the tests copy this script to bin/systemd-run and bin/systemctl).
// State file: ${XDG_CONFIG_HOME}/herdr-webui/fakesystemd-state.json
//   argvLog (path; one JSON {mode, argv, envKeys} per line), runFail, showActive
//   (default "active"), showMainPid (default 1234), showFail, stopFail, pidFile
//   (path; the fake appends its pid so after() hooks can wait for real death).
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const mode = basename(process.argv[1]);
const argv = process.argv.slice(2);
// state file: XDG_CONFIG_HOME first, XDG_RUNTIME_DIR as the fallback (both are
// allowlisted by childEnv, so a test can vary one without losing the fake)
let state = {};
for (const d of [process.env.XDG_CONFIG_HOME, process.env.XDG_RUNTIME_DIR]) {
  if (!d || !d.startsWith("/")) continue;
  try { state = JSON.parse(readFileSync(join(d, "herdr-webui", "fakesystemd-state.json"), "utf8")); break; } catch { /* next candidate */ }
}

if (state.pidFile) {
  try { appendFileSync(state.pidFile, process.pid + "\n"); } catch { /* never crash the fake */ }
}

if (state.argvLog) {
  try {
    mkdirSync(dirname(state.argvLog), { recursive: true });
    appendFileSync(state.argvLog, JSON.stringify({ mode, argv, envKeys: Object.keys(process.env).sort() }) + "\n");
  } catch {
    /* logging must never crash the fake */
  }
}

if (mode.includes("systemd-run")) {
  // systemd-run returns at once; the started service is out of this script's hands
  process.exit(state.runFail ? 1 : 0);
}

// systemctl
if (argv[0] === "--user" && argv[1] === "show") {
  if (state.showFail) process.exit(1);
  process.stdout.write(`ActiveState=${state.showActive ?? "active"}\nMainPID=${state.showMainPid ?? 1234}\n`);
  process.exit(0);
}
if (argv[0] === "--user" && argv[1] === "stop") {
  process.exit(state.stopFail ? 1 : 0);
}
process.exit(1);
