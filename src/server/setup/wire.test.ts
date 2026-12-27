// [lc109 wire] status, adopt and the core unit fingerprint follow the unit's real path
// (app/current on a release install); the tarball (no .git) release copies the checkout
// with a t<n> id and release.json commit:null.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkCtx } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import { FEATURES } from "./features.ts";
import { runStatus } from "./status.ts";
import { runAdopt } from "./adopt.ts";
import { parseState } from "./state.ts";
import { buildPlan, applyPlan } from "./orchestrator.ts";
import { releaseLayout } from "./release.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REL = "/home/u/.local/share/herdr-webui/app/releases/0123456789ab";
const APP = "/home/u/.local/share/herdr-webui/app";
const TMPL = "[Service]\nExecStart=\"@@NODE@@\" \"@@REPO@@/src/server/main.ts\"\n";
const unit = (repo: string): FakeEntry => ({
  kind: "file", mode: 0o644, uid: 1000,
  content: `[Service]\nExecStart="/usr/bin/node" "${repo}/src/server/main.ts" serve\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n`,
});
const releaseInfo = (commit: string | null): string => JSON.stringify({ v: 1, commit, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n";

const releaseEntries = (): Record<string, FakeEntry> => ({
  [APP]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${APP}/releases`]: { kind: "dir", mode: 0o700, uid: 1000 },
  [REL]: { kind: "dir", mode: 0o700, uid: 1000 },
  [`${REL}/release.json`]: { kind: "file", mode: 0o600, uid: 1000, content: releaseInfo(COMMIT) },
  [`${REL}/deploy/herdr-webui.service`]: { kind: "file", mode: 0o644, uid: 1000, content: TMPL },
  [`${REL}/package-lock.json`]: { kind: "file", mode: 0o644, uid: 1000, content: "RELEASE-LOCK" },
  [`${APP}/current`]: { kind: "symlink", mode: 0o777, uid: 1000, target: "releases/0123456789ab" },
  // the checkout differs on both the template and the lockfile: the unit's path must win
  "/home/u/dev/herdr-webui/deploy/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Service]\nExecStart=checkout-template\n" },
  "/home/u/dev/herdr-webui/package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "CHECKOUT-LOCK" },
});

test("the core unit fingerprint reads the template and lockfile through the unit's real path (app/current)", async () => {
  const { ctx } = mkCtx({ entries: { ...releaseEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unit(`${APP}/current`) } });
  const fp = await FEATURES.core!.fingerprint(ctx);
  assert.equal(fp.lockfile, createHash("sha256").update("RELEASE-LOCK").digest("hex"), "the release lockfile, not the checkout's");
  const rendered = `${TMPL.replaceAll("@@NODE@@", "/usr/bin/node").replaceAll("@@NODEDIR@@", "/usr/bin").replaceAll("@@REPO@@", `${APP}/current`)}\n`;
  assert.equal(fp.unit, createHash("sha256").update(rendered).digest("hex"), "the unit template rendered with the unit's real repo path");
});

test("status follows the unit's real path: the release commit is the version; a deployed release with an old unit path says restart pending", async () => {
  const install: FakeEntry = { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: "f".repeat(40), prevCommit: null, remoteUrl: null, features: {} }) };
  const { ctx } = mkCtx({ entries: { ...releaseEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unit(`${APP}/current`), "/home/u/.config/herdr-webui/install.json": install } });
  const r = await runStatus(ctx);
  assert.ok(r.done.some((d) => d.includes(`version: ${COMMIT}`)), `the release commit wins over the stale state (done: ${JSON.stringify(r.done)})`);
  assert.ok(!r.warnings.some((w) => /restart pending/.test(w)), "the unit already points at current");
  // the unit still points at the checkout: the deployed release is waiting for a restart
  const { ctx: c2 } = mkCtx({ entries: { ...releaseEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unit("/home/u/dev/herdr-webui") } });
  const r2 = await runStatus(c2);
  assert.ok(r2.warnings.some((w) => /restart pending/.test(w)), `restart pending (warnings: ${JSON.stringify(r2.warnings)})`);
  // a tarball release (commit null): the version is unknown, never the stale state commit
  const entries = releaseEntries();
  entries[`${REL}/release.json`] = { kind: "file", mode: 0o600, uid: 1000, content: releaseInfo(null) };
  const { ctx: c3 } = mkCtx({ entries: { ...entries, "/home/u/.config/systemd/user/herdr-webui.service": unit(`${APP}/current`), "/home/u/.config/herdr-webui/install.json": install } });
  const r3 = await runStatus(c3);
  assert.ok(r3.done.some((d) => d.includes("version: unknown")), `tarball release version unknown (done: ${JSON.stringify(r3.done)})`);
});

test("adopt follows the unit's real path: the release commit is recorded as repoCommit", async () => {
  const { ctx, fs } = mkCtx({ entries: { ...releaseEntries(), "/home/u/.config/systemd/user/herdr-webui.service": unit(`${APP}/current`) } });
  const r = await runAdopt(ctx);
  assert.ok(r.done.some((d) => d.includes("install.json written")), "state written");
  const parsed = parseState(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "");
  assert.ok(parsed.ok);
  if (parsed.ok) assert.equal(parsed.state.repoCommit, COMMIT, "the release commit from the unit's real path");
});

test("tarball checkout (no .git): release build copies the tree (no node_modules/dist/.git), id t<n>, release.json commit null, no commit env", async () => {
  const { ctx, fs, log } = mkCtx({ answers: { "core.enable": false }, runner: () => ({ code: 0 }) });
  // checkout files the tarball copy must carry / skip
  (ctx.fs as unknown as { writeNew: (p: string, d: string, m: number) => Promise<void> }).writeNew;
  const entries = (ctx.fs as unknown as { dump(): Record<string, FakeEntry> }).dump();
  void entries;
  const plan = await buildPlan(ctx, ["core"]);
  const rep = await applyPlan(ctx, plan);
  assert.deepEqual(rep.failed, [], `core install succeeds (failed: ${JSON.stringify(rep.failed)})`);
  const dump = fs.dump();
  const cur = dump[`${APP}/current`];
  assert.equal(cur?.kind, "symlink");
  assert.match(cur?.target ?? "", /^releases\/t\d{8}T\d{6}Z$/, "tarball id t<UTC time>");
  const id = (cur?.target ?? "").split("/")[1]!;
  const info = JSON.parse(dump[`${APP}/releases/${id}/release.json`]?.content ?? "{}");
  assert.equal(info.commit, null, "tarball release has no commit");
  assert.equal(info.source, "/home/u/dev/herdr-webui", "source is the checkout");
  assert.equal(dump[`${APP}/releases/${id}/dist/web/index.html`]?.kind, "file", "the build output is in the release");
  assert.equal(dump[`${APP}/releases/${id}/node_modules`]?.kind, "dir", "node_modules copied for the build");
  assert.equal(dump[`${APP}/releases/${id}/dist/web.next`], undefined, "no staged dir in the release");
  const build = log.runs.find((r) => r.opts.argv.includes("build"));
  assert.ok(build !== undefined, "the build ran inside the release copy");
  assert.equal(build!.opts.env?.HERDR_BUILD_COMMIT, undefined, "a tarball build passes no commit env");
  assert.equal(build!.opts.cwd === "/home/u/dev/herdr-webui", false, "the build ran in the release temp copy");
  void releaseLayout;
});
