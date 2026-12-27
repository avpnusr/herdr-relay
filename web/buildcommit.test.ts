import { tmpDir } from "../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCommit, buildCommitPlugin, BUILD_COMMIT_ENV } from "./buildcommit.ts";

const FULL = "0123456789abcdef0123456789abcdef01234567";

test("buildCommit: a full 40-hex hash is cut to 7; the exact git command is rev-parse HEAD", () => {
  let call: [string, string[]] | undefined;
  assert.equal(buildCommit((cmd, args) => { call = [cmd, args]; return FULL + "\n"; }), "0123456");
  assert.deepEqual(call, ["git", ["rev-parse", "HEAD"]]);
});

test("buildCommit: anything but 40 hex is undefined (8-char --short answer, uppercase, 41 chars, empty, noise, a throw)", () => {
  for (const out of ["0123456\n", "01234567\n", FULL.toUpperCase(), FULL + "a", "", "fatal: not a git repository", FULL.slice(0, 39) + "g", `${FULL}\n${FULL}`]) {
    assert.equal(buildCommit(() => out), undefined, JSON.stringify(out));
  }
  assert.equal(buildCommit(() => { throw new Error("no git"); }), undefined);
  assert.equal(buildCommit(() => FULL), "0123456", "positive control: the bare hash is fine");
});

test("buildCommit: the real git runs in this repo (7 hex) or answers undefined, never throws", () => {
  const c = buildCommit(undefined, {});
  assert.ok(c === undefined || /^[0-9a-f]{7}$/.test(c), String(c));
});

test("[lc109] buildCommit reads HERDR_BUILD_COMMIT (40 hex, cut to 7) without calling git; a bad env value is undefined; empty falls back to git", () => {
  let called = 0;
  const exec = (): string => { called += 1; return "fedcba9876543210fedcba9876543210fedcba98\n"; };
  assert.equal(buildCommit(exec, { [BUILD_COMMIT_ENV]: FULL }), "0123456", "env commit sliced to 7");
  assert.equal(called, 0, "git was not called when the env value is set");
  assert.equal(buildCommit(exec, { [BUILD_COMMIT_ENV]: FULL.toUpperCase() }), undefined, "uppercase env is refused");
  assert.equal(buildCommit(exec, { [BUILD_COMMIT_ENV]: "abc1234" }), undefined, "a short env value is refused");
  assert.equal(buildCommit(exec, { [BUILD_COMMIT_ENV]: "" }), "fedcba9", "empty falls back to git");
  assert.equal(called, 1);
});

function tmp() { return tmpDir("bc-"); }
type P = ReturnType<typeof buildCommitPlugin>;
const hook = (p: P, k: "writeBundle" | "closeBundle") => (p[k] as () => void).call({});
/** A build that wrote its bundle and closed. */
const closeBundle = (p: P) => { hook(p, "writeBundle"); hook(p, "closeBundle"); };

test("plugin: apply build, writes {commit} and overwrites an old file", () => {
  const dir = tmp();
  try {
    const file = join(dir, "build.json");
    writeFileSync(file, '{"commit":"aaaaaaa"}');
    const p = buildCommitPlugin(file, "0123456");
    assert.equal(p.apply, "build");
    assert.equal(existsSync(file) && readFileSync(file, "utf8"), '{"commit":"aaaaaaa"}', "nothing is written before closeBundle");
    closeBundle(p);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { commit: "0123456" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("plugin: with no commit it DELETES an existing file (a stale one would claim same) and does not throw when none exists", () => {
  const dir = tmp();
  try {
    const file = join(dir, "build.json");
    writeFileSync(file, '{"commit":"aaaaaaa"}');
    const p = buildCommitPlugin(file, undefined);
    closeBundle(p);
    assert.equal(existsSync(file), false);
    assert.doesNotThrow(() => closeBundle(p));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("plugin: a FAILED build (closeBundle without writeBundle) writes nothing and removes an old file; positive control: with writeBundle it writes", () => {
  const dir = tmp();
  try {
    const file = join(dir, "build.json");
    writeFileSync(file, '{"commit":"aaaaaaa"}');
    const p = buildCommitPlugin(file, "0123456");
    hook(p, "closeBundle"); // the build failed
    assert.equal(existsSync(file), false, "the old file is removed, not overwritten with the new commit");
    hook(p, "closeBundle");
    assert.equal(existsSync(file), false, "and nothing is created");
    closeBundle(p);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { commit: "0123456" });
    hook(p, "closeBundle"); // the next build fails: the flag does not carry over
    assert.equal(existsSync(file), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("plugin: a missing parent directory is created (dist/ may not exist yet)", () => {
  const dir = tmp();
  try {
    const file = join(dir, "nested", "build.json");
    closeBundle(buildCommitPlugin(file, "abcdef0"));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { commit: "abcdef0" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const config = readFileSync(new URL("./vite.config.ts", import.meta.url), "utf8");
test("vite.config wiring: __BUILD_COMMIT__ is defined next to __BUILD_ID__, the plugin writes ../dist/build.json (above the served dist/web)", () => {
  assert.match(config, /__BUILD_COMMIT__: JSON\.stringify\(commit \?\? null\)/);
  assert.match(config, /buildCommitPlugin\(fileURLToPath\(new URL\("\.\.\/dist\/build\.json", import\.meta\.url\)\), commit\)/);
  assert.match(config, /outDir: "\.\.\/dist\/web"/);
  assert.match(readFileSync(new URL("./src/vite-env.d.ts", import.meta.url), "utf8"), /declare const __BUILD_COMMIT__: string \| null/);
});
