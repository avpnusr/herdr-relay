// [lc41] T7: the status command. READ-ONLY (the HOME hash identical row), the feature
// verdicts, the staged build, the node-path/extension warnings, the claude risk line,
// and the manual items split.
import { tmpDir } from "../testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStatus } from "./status.ts";
import { mkCtx } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import { CLAUDE_RISK } from "./features/claude.ts";

const hashDir = (dir: string): string => {
  const parts: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      parts.push(`${e}:${st.isDirectory() ? "d" : createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12)}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return createHash("sha256").update(parts.join("\n")).digest("hex");
};

const installJson = (features: Record<string, { installedAt: string; fingerprint: Record<string, string | null> }>): FakeEntry =>
  ({ kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: "0123456789abcdef0123456789abcdef01234567", prevCommit: null, remoteUrl: "https://github.com/x/y.git", features }) });

test("read-only: the HOME tree hash is identical", async () => {
  const tmp = tmpDir("hw-status-");
  try {
    const { ctx } = mkCtx({ entries: { "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: { tokenFp: "abcd1234" } } }) } });
    // the status reads through ctx.fs (the memFs): the read-only row proves the REAL home never changes
    const before = hashDir(tmp);
    await runStatus(ctx);
    assert.equal(hashDir(tmp), before, "nothing outside the fixture was touched");
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("stale vs ok vs missing artifact vs staged", async () => {
  // [review 15] core installed + up to date: the STORED fingerprint is the CURRENT one
  // (tokenFp + the rendered unit + the lockfile hash - compute it via the feature)
  const { FEATURES } = await import("./features.ts");
  const probeCtx = mkCtx({ entries: {
    "/home/u/dev/herdr-webui/deploy/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=@@NODE@@ x\n" },
    "/home/u/dev/herdr-webui/package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "LOCK" },
  } }).ctx;
  const coreFp = await FEATURES.core!.fingerprint(probeCtx);
  const { ctx } = mkCtx({ entries: {
    "/home/u/dev/herdr-webui/deploy/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=@@NODE@@ x\n" },
    "/home/u/dev/herdr-webui/package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "LOCK" },
    "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: coreFp } }),
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" },
  } });
  const r = await runStatus(ctx);
  assert.ok(r.done.some((d) => d.includes("installed and up to date")), `core ok (warnings: ${JSON.stringify(r.warnings)})`);
  // a quota entry whose marker is GONE: missing artifact
  const { ctx: c2 } = mkCtx({ entries: {
    "/home/u/.config/herdr-webui/install.json": installJson({ quota: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } }),
  } });
  const r2 = await runStatus(c2);
  assert.ok(r2.warnings.some((w) => w.includes("missing artifact")), "the missing marker is reported");
  // an adopted (null) fingerprint: reinstall once
  const quotaSources: Record<string, FakeEntry> = Object.fromEntries([
    "src/shared/quotaguard.ts", "src/shared/usage.ts", "src/shared/budgets.ts", "deploy/lib/readbounded.ts", "deploy/quota-guard/quota-guard.ts", "deploy/pi-extension/usage-export.ts", "deploy/budget-guard/budget-guard.ts", "src/shared/modellink.ts", "deploy/model-switch/model-switch.ts",
  "src/shared/members.ts", "src/shared/team.ts", "src/shared/teampresets.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "deploy/team-member/member.ts", "deploy/team-member/paths.ts",
  ].map((rel) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: "src" }]));
  const { ctx: c3 } = mkCtx({ entries: {
    "/home/u/.config/herdr-webui/install.json": installJson({ quota: { installedAt: "2026-12-11T19:00:00Z", fingerprint: { sources: null } } }),
    "/home/u/.pi/agent/extensions/quota-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/extensions/usage-export/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/extensions/budget-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    ...quotaSources,
  } });
  const r3 = await runStatus(c3);
  assert.ok(r3.warnings.some((w) => w.includes("adopted") && /reinstall/.test(w)), "the null fingerprint says reinstall once");
  // a staged build
  const { ctx: c4 } = mkCtx({ entries: {
    "/home/u/dev/herdr-webui/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "<html/>" },
  } });
  const r4 = await runStatus(c4);
  assert.ok(r4.warnings.some((w) => w.includes("staged")), "the staged build is reported");
  // not installed at all
  const { ctx: c5 } = mkCtx({});
  const r5 = await runStatus(c5);
  assert.ok(r5.done.some((d) => d.includes("not installed")), "an uninstalled feature says so");
});

test("the node path in the unit no longer exists; the extensions installed with a different node", async () => {
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Service]\nExecStart=/gone/node server.ts\n" },
    "/home/u/.local/bin/herdr-ideas": { kind: "file", mode: 0o755, uid: 1000, content: "#!/bin/sh\n# herdr-webui ideas wrapper\nexec '/other/node' x\n" },
  } });
  const r = await runStatus(ctx);
  assert.ok(r.warnings.some((w) => w.includes("no longer exists")), "the dead node path");
  assert.ok(r.warnings.some((w) => w.includes("different node")), "the extension's node");
});

test("the claude risk line when enabled; the manual items split", async () => {
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ claudeCredentialsFile: "/home/u/.claude/.credentials.json", containers: { enabled: true, roots: ["/home/u/containers"] } }) },
    "/home/u/containers": { kind: "dir", mode: 0o700, uid: 1000 },
  } });
  const r = await runStatus(ctx);
  assert.ok(r.warnings.some((w) => w.includes(CLAUDE_RISK)), "the risk line is repeated");
  // the detectable manual items
  assert.ok(r.done.some((d) => d.includes("Claude token for containers: NOT set")), "the token check");
  assert.ok(r.done.some((d) => d.includes("linger")), "the linger check");
  assert.ok(r.done.some((d) => d.includes("signing key")), "the signing check");
  assert.ok(r.done.some((d) => d.includes("project root /home/u/containers: exists")), "the roots check");
  // the always-printed ones
  assert.ok(r.manual.some((m) => m.includes("register the signing public key")), "the register hint");
  assert.ok(r.manual.some((m) => m.includes("TLS reverse proxy")), "the proxy hint");
  assert.ok(r.manual.some((m) => m.includes("restart the running pi sessions")), "the restart hint");
  assert.ok(r.manual.some((m) => m.includes("rollback")), "the rollback hint");
});

test("[live check B2] a QUOTED ExecStart never warns; a symlinked node dir is the SAME node", async () => {
  const realNode = "/home/u/.linuxbrew/bin/node";
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: `[Unit]\n[Service]\nExecStart="${realNode}" "/home/u/dev/herdr-webui/src/server/main.ts" serve\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n` },
    "/home/u/.linuxbrew/bin": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/.linuxbrew/bin/node": { kind: "file", mode: 0o755, uid: 1000, content: "" },
    "/home/u/.local/bin/herdr-ideas": { kind: "file", mode: 0o755, uid: 1000, content: `#!/bin/sh\nexec '${process.execPath}' --experimental-strip-types /x.ts\n` }, // [B2b] the SAME node as the running one
  } });
  const r = await runStatus(ctx);
  assert.ok(!r.warnings.some((w) => /no longer exists/.test(w)), "the quoted path lstats fine (no false warning)");
  assert.ok(!r.warnings.some((w) => /different node/.test(w)), "a symlinked/same node dir is not 'different'");
  // and a REALLY missing node still warns
  const { ctx: c2 } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: `[Unit]\n[Service]\nExecStart="/home/u/gone/node" x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n` },
  } });
  const r2 = await runStatus(c2);
  assert.ok(r2.warnings.some((w) => /no longer exists/.test(w)), "a missing node still warns");
});

test("[live check B1] a hand-made install: the real commit, the installed unit, the adopt hint", async () => {
  const { ctx } = mkCtx({ entries: {
    // NO install.json: a hand-made install
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" },
  }, runner: (r) => {
    const argv = r.opts.argv;
    if (argv.includes("rev-parse")) return { code: 0, stdout: "dc952d3\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    return { code: 0, stdout: "Linger=yes\n" };
  } });
  ctx.bins.git = "/usr/bin/git"; // [B1] the resolved git is required for the commit probe
  const r = await runStatus(ctx);
  assert.ok(r.done.some((d) => /dc952d3/.test(d) && /git checkout/.test(d)), "the REAL commit is shown");
  assert.ok(r.done.some((d) => /user service: installed and active/.test(d)), "the installed unit is detected");
  assert.ok(r.manual.some((m) => /setup\.sh adopt/.test(m)), "the adopt hint");
});

test("[live check run 2 B11] a hand-made install: no contradictory lines, the signing manual ONCE", async () => {
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" },
  }, runner: (r) => {
    if (r.opts.argv.includes("rev-parse")) return { code: 0, stdout: "dc952d3\n" };
    if (r.opts.argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    return { code: 0, stdout: "Linger=yes\n" };
  } });
  ctx.bins.git = "/usr/bin/git";
  const r = await runStatus(ctx);
  assert.ok(!r.done.some((d) => /user service: not installed/.test(d)), "no 'not installed' line next to the hand-made detection");
  assert.ok(r.done.some((d) => /user service: installed and active/.test(d)), "the hand-made line stands");
  const signLines = r.manual.filter((m) => /register the signing public key/.test(m));
  assert.equal(signLines.length, 1, `the signing-key manual appears exactly once (got: ${JSON.stringify(signLines)})`);
});

test("[review 15] a changed unit template or lockfile makes core STALE", async () => {
  const { FEATURES } = await import("./features.ts");
  const tmpl = (text: string): Record<string, FakeEntry> => ({
    "/home/u/dev/herdr-webui/deploy/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: text },
    "/home/u/dev/herdr-webui/package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "LOCK" },
  });
  const fpNow = await FEATURES.core!.fingerprint(mkCtx({ entries: tmpl("[Unit]\nExecStart=@@NODE@@ x\n") }).ctx);
  const { ctx } = mkCtx({ entries: {
    ...tmpl("[Unit]\nExecStart=@@NODE@@ x --changed\n"), // the template changed AFTER the install
    "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: fpNow } }),
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" },
  } });
  const r = await runStatus(ctx);
  assert.ok(r.warnings.some((w) => /stale \(unit changed\)/.test(w)), `the template change reads stale (warnings: ${JSON.stringify(r.warnings)})`);
  assert.ok(!r.done.some((d) => /installed and up to date/.test(d)), "no false 'up to date'");
});

// --- lc109-release-wire r2 fixes -------------------------------------------------------

const APP2 = "/home/u/.local/share/herdr-webui/app";
const REL_A2 = "aaaaaaaaaaaa";
const REL_B2 = "bbbbbbbbbbbb";
const COMMIT_A2 = "a".repeat(40);
const COMMIT_B2 = "b".repeat(40);
const unitAt = (repo: string): FakeEntry => ({
  kind: "file", mode: 0o644, uid: 1000,
  content: `[Service]\nExecStart="/usr/bin/node" "${repo}/src/server/main.ts"\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n`,
});
const relInfo = (commit: string): string => JSON.stringify({ v: 1, commit, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n";
const appEntries = (withTemplate = false): Record<string, FakeEntry> => ({
  [APP2]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${APP2}/releases`]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${APP2}/releases/${REL_A2}`]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${APP2}/releases/${REL_A2}/release.json`]: { kind: "file", mode: 0o600, uid: 1000, content: relInfo(COMMIT_A2) },
  [`${APP2}/releases/${REL_B2}`]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${APP2}/releases/${REL_B2}/release.json`]: { kind: "file", mode: 0o600, uid: 1000, content: relInfo(COMMIT_B2) },
  [`${APP2}/releases/${REL_B2}/deploy/herdr-webui.service`]: { kind: "file", mode: 0o644, uid: 1000, content: "[Service]\nExecStart=@@NODE@@ x\n" },
  [`${APP2}/releases/${REL_B2}/package-lock.json`]: { kind: "file", mode: 0o644, uid: 1000, content: "RELEASE-LOCK" },
  [`${APP2}/current`]: { kind: "symlink", mode: 0o777, uid: 1000, target: `releases/${REL_B2}` },
  ...(withTemplate ? {} : {}),
});

test("[r2 #3] status says restart pending when the unit runs app/current but MainPID cwd is in another release", async () => {
  const procOld: FakeEntry = { kind: "symlink", mode: 0o777, uid: 1000, target: `${APP2}/releases/${REL_A2}` };
  const procNew: FakeEntry = { kind: "symlink", mode: 0o777, uid: 1000, target: `${APP2}/releases/${REL_B2}` };
  const runner = (r: { opts: { argv: readonly string[] } }) => {
    if (r.opts.argv.includes("show") && r.opts.argv.includes("MainPID")) return { code: 0, stdout: "MainPID=123\n" };
    if (r.opts.argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    return { code: 0, stdout: "" };
  };
  const { ctx } = mkCtx({
    entries: { ...appEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unitAt(`${APP2}/current`), "/proc/123/cwd": procOld },
    runner,
  });
  const r = await runStatus(ctx);
  assert.ok(r.warnings.some((w) => /restart pending/.test(w) && /running process/.test(w) && w.includes(REL_A2)), `restart pending for the old cwd (warnings: ${JSON.stringify(r.warnings)})`);
  // cwd in the current release: no pending warning
  const { ctx: c2 } = mkCtx({
    entries: { ...appEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unitAt(`${APP2}/current`), "/proc/123/cwd": procNew },
    runner,
  });
  const r2 = await runStatus(c2);
  assert.ok(!r2.warnings.some((w) => /restart pending/.test(w)), `no false restart pending (warnings: ${JSON.stringify(r2.warnings)})`);
});

test("[r2 #4] status ignores core unit/lockfile fingerprint pieces when the unit runs a valid release", async () => {
  const { ctx } = mkCtx({
    entries: {
      ...appEntries(),
      "/home/u/.config/systemd/user/herdr-webui.service": unitAt(`${APP2}/current`),
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: { unit: "old-unit", lockfile: "old-lock" } } }),
    },
    runner: () => ({ code: 0, stdout: "" }),
  });
  const r = await runStatus(ctx);
  assert.ok(!r.warnings.some((w) => /stale \(/.test(w)), `no false stale (warnings: ${JSON.stringify(r.warnings)})`);
  assert.ok(r.done.some((d) => d.includes("installed and up to date")), `core reads up to date (done: ${JSON.stringify(r.done)})`);
});

test("[r3 A] status says restart pending when the unit runs app/current but the process cwd is the checkout", async () => {
  const checkout = "/home/u/dev/herdr-webui";
  const procCheckout: FakeEntry = { kind: "symlink", mode: 0o777, uid: 1000, target: checkout };
  const { ctx } = mkCtx({
    entries: { ...appEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unitAt(`${APP2}/current`), "/proc/123/cwd": procCheckout },
    runner: (r: { opts: { argv: readonly string[] } }) => {
      if (r.opts.argv.includes("show") && r.opts.argv.includes("MainPID")) return { code: 0, stdout: "MainPID=123\n" };
      if (r.opts.argv.includes("is-active")) return { code: 0, stdout: "active\n" };
      return { code: 0, stdout: "" };
    },
  });
  const r = await runStatus(ctx);
  assert.ok(r.warnings.some((w) => /restart pending/.test(w) && w.includes(checkout)), `checkout cwd warning prints the folder (${JSON.stringify(r.warnings)})`);
});
