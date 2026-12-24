// [lc41] T5: the quota feature. The plan is ONE bash step with the resolved bash; the
// default is yes only when ~/.pi/agent exists; the fingerprint changes when a source
// byte, the node path or a config path changes; detect reads BOTH marker files; the
// installer's refusal of an unowned dir is a FEATURE failure (exit 3), the rest continues.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature } from "./quota.ts";
import { SOURCES } from "../sources.ts";
import { mkCtx } from "../testkit.ts";
import type { FakeEntry } from "../testkit.ts";
import { buildPlan, applyPlan } from "../orchestrator.ts";
import { exitFor } from "../report.ts";

test("plan = one bash step with the resolved bash", async () => {
  const { ctx } = mkCtx();
  const steps = await feature.plan({}, ctx);
  assert.equal(steps.length, 1);
  const s = steps[0] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(s.argv, ["/bin/bash", "/home/u/dev/herdr-webui/deploy/quota-guard/install.sh"]);
  assert.equal(s.phase, "features");
  assert.equal(s.env?.HERDR_WEBUI_CONFIG, "/home/u/.config/herdr-webui/config.json");
});

test("default yes only when ~/.pi/agent exists", async () => {
  const withPi = mkCtx({ entries: { "/home/u/.pi/agent": { kind: "dir", mode: 0o755, uid: 1000 } } });
  assert.equal(await feature.defaultOn(withPi.ctx), true);
  const withoutPi = mkCtx();
  assert.equal(await feature.defaultOn(withoutPi.ctx), false);
});

test("fingerprint changes when a source byte, the node path or a config path changes", async () => {
  // every source of the table must exist (hashFiles throws Missing otherwise)
  const srcEntry = (content: string): Record<string, FakeEntry> =>
    Object.fromEntries(SOURCES.quota.map((rel, i) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: i === 0 ? content : "shared" }]));
  const a = mkCtx({ entries: srcEntry("v1") });
  const b = mkCtx({ entries: srcEntry("v1") });
  assert.equal((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(b.ctx)).sources, "identical inputs hash equal");
  const c = mkCtx({ entries: srcEntry("v2") });
  assert.notEqual((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(c.ctx)).sources, "one source byte changes it");
  // a changed node path changes it (the BAKED values)
  const d = mkCtx({ entries: srcEntry("v1") });
  d.ctx.bins.node = "/opt/other-node";
  assert.notEqual((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(d.ctx)).sources, "the node path is baked");
  // a changed config dir changes it
  const e = mkCtx({ entries: srcEntry("v1") });
  e.ctx.configDir = "/home/u/.config/other";
  assert.notEqual((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(e.ctx)).sources, "the config path is baked");
  assert.ok(Object.keys(SOURCES.quota).length === 16);
});

test("detect: both marker files present/missing", async () => {
  const marker = (on: boolean): Record<string, FakeEntry> => ({
    "/home/u/.pi/agent/extensions/quota-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/extensions/budget-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    ...(on ? { "/home/u/.pi/agent/extensions/usage-export/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" } } : {}),
  });
  const both = mkCtx({ entries: marker(true) });
  const d1 = await feature.detect(both.ctx);
  assert.equal(d1.present, true);
  const one = mkCtx({ entries: marker(false) });
  const d2 = await feature.detect(one.ctx);
  assert.equal(d2.present, false, "one marker missing = not detected");
  // [lc55] an install made before the budget guard existed (two markers) is not complete: the update re-runs the installer
  const old = mkCtx({ entries: Object.fromEntries(Object.entries(marker(true)).filter(([k]) => !k.includes("budget-guard"))) });
  assert.equal((await feature.detect(old.ctx)).present, false, "the budget guard marker missing = not detected");
  // [lc90-t4] the markers above are those of an install made before the model switch: it stays present, so
  // `update` re-runs the installer through the changed sources (a missing marker would only print a manual step)
  assert.equal(d1.markerOk, true);
});

test("the installer refusing an unowned dir is reported as a feature failure, exit 3, others continue", async () => {
  const { ctx } = mkCtx({
    answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host" },
    entries: { "/usr/bin/pi": { kind: "file", mode: 0o755, uid: 1000 } }, // the prerequisite passes so the INSTALLER runs and refuses
    runner: (r) => (r.opts.argv.some((a) => a.endsWith("quota-guard/install.sh")) ? { code: 1, stdout: "", stderr: "refusing: not our installation" } : { code: 0 }),
  });
  const plan = await buildPlan(ctx, ["core", "quota", "origin"]);
  const report = await applyPlan(ctx, plan);
  assert.ok(report.failed.some((f) => f.feature === "quota"), "quota failed");
  assert.ok(report.failed.every((f) => f.feature !== "core"), "core survived");
  const written = JSON.parse((ctx.fs as ReturnType<typeof import("../testkit.ts").memFs>).dump()["/home/u/.config/herdr-webui/config.json"]?.content ?? "{}");
  assert.equal(written.cookieSecure, true, "the origin patch still landed");
  assert.equal(exitFor(report, 0), 3, "exit 3");
});

test("[review 12] a changed claudeUsageFile config key makes quota stale", async () => {
  const srcEntry = (content: string): Record<string, FakeEntry> =>
    Object.fromEntries(SOURCES.quota.map((rel, i) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: i === 0 ? content : "shared" }]));
  const mk = async (cfg: Record<string, unknown> | undefined): Promise<import("../types.ts").Fingerprint> => {
    const entries: Record<string, FakeEntry> = srcEntry("v1");
    if (cfg !== undefined) entries["/home/u/.config/herdr-webui/config.json"] = { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify(cfg) };
    const { ctx } = mkCtx({ entries });
    return feature.fingerprint(ctx);
  };
  const plain = await mk(undefined);
  const withKey = await mk({ claudeUsageFile: "/home/u/usage/claude.json" });
  assert.notEqual(plain.sources, withKey.sources, "the configured usage path changes the fingerprint");
});
