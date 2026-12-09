#!/usr/bin/env node
// Fake `podman` for herdr-webui tests (T8). Selected by its own file name: the tests
// copy this script to bin/podman. State file: ${XDG_CONFIG_HOME}/herdr-webui/fakepodman-state.json
//   argvLog (path; one JSON {argv, envKeys} per line), pidFile (appends its pid for after()
//   hooks), infoFail (exit 1 on info), rootless (default true), imageMissing,
//   inspectJson (printed verbatim on inspect; unset = exit 1), psOut (printed on ps),
//   rmFail, unscriptedExit (default 1). Every behaviour is scriptable through the file.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const argv = process.argv.slice(2);
// state file: XDG_CONFIG_HOME first, XDG_RUNTIME_DIR as the fallback (childEnv allowlists both)
let state = {};
for (const d of [process.env.XDG_CONFIG_HOME, process.env.XDG_RUNTIME_DIR]) {
  if (!d || !d.startsWith("/")) continue;
  try { state = JSON.parse(readFileSync(join(d, "herdr-webui", "fakepodman-state.json"), "utf8")); break; } catch { /* next candidate */ }
}

if (state.pidFile) {
  try { appendFileSync(state.pidFile, process.pid + "\n"); } catch { /* never crash the fake */ }
}
if (state.argvLog) {
  try {
    mkdirSync(dirname(state.argvLog), { recursive: true });
    appendFileSync(state.argvLog, JSON.stringify({ argv, envKeys: Object.keys(process.env).sort() }) + "\n");
  } catch { /* logging must never crash the fake */ }
}

const verb = argv[0];
if (verb === "info") {
  if (state.infoFail) process.exit(1);
  process.stdout.write(JSON.stringify({ host: { security: { rootless: state.rootless ?? true } } }) + "\n"); // [T17-fix2 BUG #2] the REAL shape: host.security.rootless
  process.exit(0);
}
if (verb === "image" && argv[1] === "exists") {
  process.exit(state.imageMissing ? 1 : 0);
}
if (verb === "inspect") {
  if (state.inspectJson === undefined) process.exit(1);
  process.stdout.write(String(state.inspectJson) + "\n");
  process.exit(0);
}
if (verb === "ps") {
  process.stdout.write(String(state.psOut ?? "") + "\n");
  process.exit(0);
}
if (verb === "rm") {
  process.exit(state.rmFail ? 1 : 0);
}
process.exit(state.unscriptedExit ?? 1); // an unscripted verb fails: the callers must never rely on it
