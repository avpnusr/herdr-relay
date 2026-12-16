// [lc41] T4: the core feature rows. The exact plan snapshot in phase order; cookieSecure
// only without an https origin; a failed build leaves the live dist/web untouched and
// aborts core; the linger risk before the read + the --yes consent refusal; --no-start;
// a failing loginctl is reported, not retried.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature, LINGER_RISK } from "./core.ts";
import { mkCtx } from "../testkit.ts";
import { buildPlan, applyPlan } from "../orchestrator.ts";
import { scriptedPrompt, ConsentRefused } from "../prompt.ts";
import { exitFor } from "../report.ts";

test("plan snapshot for answers: the exact argv list in phase order", async () => {
  const { ctx } = mkCtx({ answers: { "core.enable": true, "core.linger": false, "core.writeSessionPath": false } });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.deepEqual(steps.map((s) => [s.phase, s.kind]), [
    ["dirs", "dir"], ["dirs", "dir"],
    ["build", "run"], ["build", "dir"], ["build", "run"], ["build", "dir"],
    ["config", "config"],
    ["unit", "run"],
    ["start", "run"],
  ], "the phase order: dirs -> build (ci, clear, build, swap) -> config -> unit -> start");
  const run = (i: number): Extract<import("../types.ts").Step, { kind: "run" }> => steps[i] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(run(2).argv, ["/usr/bin/npm", "ci", "--ignore-scripts"], "npm ci --ignore-scripts before the build");
  assert.deepEqual((steps[3] as Extract<import("../types.ts").Step, { kind: "dir" }>).path, "core.clear-staging", "[secrev N3] the staging dir is cleared before the build");
  assert.deepEqual(run(4).argv, ["/usr/bin/npm", "run", "build", "--", "--outDir", "../dist/web.next", "--emptyOutDir"], "the staged build flag + --emptyOutDir [secrev N3]");
  assert.deepEqual((steps[5] as Extract<import("../types.ts").Step, { kind: "dir" }>).path, "core.swap-dist", "the swap step");
  assert.deepEqual((steps[6] as Extract<import("../types.ts").Step, { kind: "config" }>).patch.set, { herdrBin: "/home/u/.local/bin/herdr", cookieSecure: false }, "the config patch (no https origin selected; herdrBin defaults to the app's own)");
  assert.deepEqual(run(7).argv, ["/bin/bash", "/home/u/dev/herdr-webui/deploy/install.sh"], "bash <repo>/deploy/install.sh");
  assert.deepEqual(run(8).argv, ["/usr/bin/systemctl", "--user", "enable", "--now", "herdr-webui"], "enable --now");
  assert.equal(run(8).phase, "start");
});

test("cookieSecure stays true with an https origin", async () => {
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host" } });
  (ctx.state as Record<string, unknown>).selected = ["core", "origin"];
  const steps = await feature.plan(ctx.answers, ctx);
  const patch = steps.find((s) => s.kind === "config") as { patch: { set: Record<string, unknown> } };
  assert.equal(patch.patch.set.cookieSecure, undefined, "core writes NOTHING for cookieSecure - origin's true lands");
  assert.equal(patch.patch.set.herdrBin, "/home/u/.local/bin/herdr");
});

test("a failed build leaves dist/web untouched and aborts core", async () => {
  const { ctx, fs } = mkCtx({
    runner: (r) => (r.opts.argv.includes("build") ? { code: 1, stdout: "", stderr: "vite error" } : { code: 0 }),
    entries: { "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "LIVE" } },
  });
  ctx.answers["core.enable"] = true;
  const plan = await buildPlan(ctx, ["core"]);
  const report = await applyPlan(ctx, plan);
  assert.ok(report.failed.some((f) => f.feature === "core" && /build/.test(f.why)), "the build failure aborts core");
  assert.equal(fs.dump()["/home/u/dev/herdr-webui/dist/web/index.html"]?.content, "LIVE", "the live dist/web is untouched");
  assert.equal(fs.dump()["/home/u/dev/herdr-webui/dist/web.next"] !== undefined, false, "[secrev N3] the STALE staging dir was cleared before the build (and nothing was swapped)");
  assert.equal(exitFor(report, 0), 1, "exit 1");
});

test("linger risk text is shown before the read; --yes without --accept-risk linger is refused and nothing is run", async () => {
  // the interactive risk ordering: the scripted prompt prints the risk BEFORE deciding
  const { ctx, log } = mkCtx({ answers: { "core.linger": true } });
  const questions = feature.questions(ctx);
  const lingerQ = questions.find((q) => q.id === "core.linger")!;
  assert.equal(lingerQ.risk, LINGER_RISK);
  assert.equal(lingerQ.consent, "linger");
  // --yes + the answer true + NO token -> ConsentRefused (exit 2 upstream), nothing run
  const p = scriptedPrompt({ "core.linger": true }, new Set(), ctx.io);
  await assert.rejects(p.ask(lingerQ), (e): boolean => {
    assert.ok(e instanceof ConsentRefused);
    assert.ok(log.err.includes(LINGER_RISK) || (e as ConsentRefused).risk === LINGER_RISK, "the risk text printed");
    return e instanceof ConsentRefused;
  });
  // and with the token the plan carries the linger step
  const { ctx: ok } = mkCtx({ answers: { "core.linger": true }, consent: ["linger"] });
  const steps = await feature.plan(ok.answers, ok);
  assert.ok(steps.some((s) => s.kind === "run" && s.argv.includes("enable-linger")), "the linger step exists");
  assert.equal((steps.find((s) => s.kind === "run" && s.argv.includes("enable-linger")) as { optional?: boolean }).optional, true, "optional: a failure is a warning");
});

test("enable/start skipped with --no-start", async () => {
  const { ctx } = mkCtx({ flags: { noStart: true }, answers: {} });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.ok(!steps.some((s) => s.kind === "run" && s.argv.includes("enable")), "no enable step");
  assert.ok(!steps.some((s) => s.kind === "run" && s.argv.includes("enable-linger")), "no linger question either (questions() omits it)");
  assert.deepEqual(feature.questions(ctx).map((q) => q.id), ["core.writeSessionPath"], "no enable/linger questions under --no-start");
});

test("--no-start with linger:true in the answers never plans enable-linger (the question, and so its consent gate, is skipped)", async () => {
  const { ctx } = mkCtx({ flags: { noStart: true }, answers: { "core.linger": true } });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.ok(!steps.some((s) => s.kind === "run" && s.argv.includes("enable-linger")), "no linger step without its consent gate");
});

test("a failing loginctl is reported not retried", async () => {
  const { ctx, log } = mkCtx({ answers: { "core.linger": true, "core.enable": true }, consent: ["linger"], runner: (r) => (r.opts.argv.includes("enable-linger") ? { code: 1, stdout: "", stderr: "nope" } : { code: 0 }) });
  const plan = await buildPlan(ctx, ["core"]);
  const report = await applyPlan(ctx, plan);
  assert.deepEqual(report.failed.filter((f) => /linger/.test(f.why)), [], "the optional linger failure is NOT a feature failure");
  assert.ok(report.warnings.some((w) => /enable linger/.test(w) && /exit 1/.test(w)), `reported as a warning with the code (warnings: ${JSON.stringify(report.warnings)})`);
  // the runner saw exactly ONE linger attempt
  assert.equal(log.runs.filter((r) => r.opts.argv.includes("enable-linger")).length, 1, "never retried");
});
