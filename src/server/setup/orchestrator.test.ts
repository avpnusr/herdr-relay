// [lc41] T4: the orchestrator rows. Dependency order; ONE applyConfig for ALL patches;
// the decision-2 failure model (optional = warning, non-core = drop patches + exit 3,
// core = abort exit 1); the dry run (the throwing apply seam never throws, writes
// nothing); renderPlan (absolute binaries, argv, config keys, never secret contents);
// the interrupt (the partial report is exposed for the CLI to print, exit 130 is the
// T2 race's job).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildPlan, applyPlan, renderPlan, selectFeatures, swapDist } from "./orchestrator.ts";
import { FEATURES, orderFor } from "./features.ts";
import { mkCtx, memFs, type CtxLog } from "./testkit.ts";
import { DryRunWrite } from "./runner.ts";
import type { Ctx, FeatureId, Step } from "./types.ts";

const coreStep = (over: Partial<Step> = {}): Step => ({ id: "x", feature: "core", phase: "build", label: "a core step", kind: "run", argv: ["/bin/true"], timeoutMs: 1_000, network: false, ...over } as Step);

test("dependency order: core first, origin before the rest, a missing needs throws", () => {
  assert.deepEqual(orderFor(["core"]), ["core"]);
  assert.deepEqual(orderFor(["origin", "core"]), ["core", "origin"]);
  assert.deepEqual(orderFor(["origin"]), ["origin"], "a feature with no needs plans alone (the handler decides what is fresh)");
  assert.throws(() => orderFor(["nope" as FeatureId]), /unknown feature/, "an unknown id throws");
  // a feature whose dep is not registered: simulate by pointing quota at a REMOVED feature
  const saveQuota = FEATURES.quota;
  const saveTeam = FEATURES.team;
  FEATURES.quota = { ...(saveQuota as NonNullable<typeof saveQuota>), needs: ["team"] };
  delete FEATURES.team;
  try {
    assert.throws(() => orderFor(["quota"]), /not registered/, "a dep with no registered Feature throws");
  } finally {
    FEATURES.quota = saveQuota;
    FEATURES.team = saveTeam;
  }
});

test("steps run in phase order and ALL config patches land in ONE applyConfig call", async () => {
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host", "origin.pushSubject": "" } });
  const plan = await buildPlan(ctx, ["core", "origin"]);
  const phases = plan.steps.map((s) => s.phase);
  const configCount = phases.filter((p) => p === "config").length;
  const firstConfig = phases.indexOf("config");
  const lastConfig = phases.lastIndexOf("config");
  assert.ok(firstConfig !== -1, "there is a config phase");
  assert.equal(lastConfig - firstConfig, configCount - 1, "all config steps are contiguous (ONE applyConfig window)");
  const rank = (p: Step["phase"]): number => ["dirs", "build", "token", "features", "config", "unit", "start"].indexOf(p);
  assert.ok(phases.every((p, i) => i === 0 || rank(phases[i - 1]!) <= rank(p)), "the phases never go backwards");
  // the ONE applyConfig: run applyPlan with a recording fs and count the config writes
  const { ctx: c2, fs } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host", "origin.pushSubject": "" } });
  const plan2 = await buildPlan(c2, ["core", "origin"]);
  const report = await applyPlan(c2, plan2);
  const configWrites = Object.keys(fs.dump()).filter((k) => k.endsWith("config.json"));
  assert.equal(configWrites.length, 1, "config.json was written exactly once");
  assert.ok(report.done.some((d) => d.includes("config.json written")), "the write is reported");
  const written = JSON.parse(fs.dump()["/home/u/.config/herdr-webui/config.json"]?.content ?? "{}");
  assert.equal(written.cookieSecure, true, "the origin patch landed");
  assert.equal(written.herdrBin, "/usr/bin/herdr", "[secrev N2] the core patch writes the CHECKED herdr path (ctx.state.herdr.path, never a different binary)");
});

test("a failing optional step is a warning and the feature stays", async () => {
  const { ctx } = mkCtx({ runner: (r) => (r.opts.argv[0] === "/bin/true" ? { code: 0 } : { code: 3 }) });
  const plan: import("./orchestrator.ts").Plan = { features: ["core"], checks: [], resolved: {}, questions: [], dropped: [], steps: [
    coreStep({ id: "opt", label: "the optional step", optional: true, argv: ["/bin/fail"] }),
    coreStep({ id: "must", label: "the mandatory step", argv: ["/bin/true"] }),
  ] };
  const report = await applyPlan(ctx, plan);
  assert.deepEqual(report.failed, [], "nothing failed");
  assert.ok(report.warnings.some((w) => w.includes("the optional step")), "the warning names the step");
  assert.ok(report.done.includes("the mandatory step"), "the rest ran");
});

test("a failing non-optional step drops that feature's patches, continues, exit 3", async () => {
  const { ctx } = mkCtx({ runner: (r) => (r.opts.argv[0] === "/bin/true" ? { code: 0 } : { code: 3 }) });
  const plan: import("./orchestrator.ts").Plan = { features: ["core", "origin"], checks: [], resolved: {}, questions: [], dropped: [], steps: [
    coreStep({ id: "must", label: "core step", argv: ["/bin/true"] }),
    { id: "obad", feature: "origin", phase: "features", label: "origin step", kind: "run", argv: ["/bin/fail"], timeoutMs: 1_000, network: false },
    { id: "ocfg", feature: "origin", phase: "config", kind: "config", label: "origin config", patch: { set: { cookieSecure: true } } },
    { id: "ccfg", feature: "core", phase: "config", kind: "config", label: "core config", patch: { set: { herdrBin: "/usr/bin/herdr" } } },
  ] };
  const report = await applyPlan(ctx, plan);
  assert.deepEqual(report.failed, [{ feature: "origin", why: "origin step: exit 3: origin step (/bin/fail)" }]);
  assert.equal(report.done.some((d) => d.includes("config.json written")), true, "the core config still landed");
  const written = JSON.parse((ctx.fs as ReturnType<typeof import("./testkit.ts").memFs>).dump()["/home/u/.config/herdr-webui/config.json"]?.content ?? "{}");
  assert.equal(written.cookieSecure, undefined, "the FAILED feature's patch was dropped");
  assert.equal(written.herdrBin, "/usr/bin/herdr", "the surviving feature's patch landed (the synthetic plan's own value)");
  const { exitFor } = await import("./report.ts");
  assert.equal(exitFor(report, 0), 3, "exit 3");
});

test("a failing core step aborts, exit 1, report lists what exists", async () => {
  const { ctx } = mkCtx({ runner: (r) => (r.opts.argv[0] === "/bin/true" ? { code: 0 } : { code: 2 }) });
  const plan: import("./orchestrator.ts").Plan = { features: ["core"], checks: [], resolved: {}, questions: [], dropped: [], steps: [
    coreStep({ id: "first", label: "the first step", argv: ["/bin/true"] }),
    coreStep({ id: "boom", label: "the failing core step", argv: ["/bin/fail"] }),
    coreStep({ id: "after", label: "never reached", argv: ["/bin/true"] }),
  ] };
  const report = await applyPlan(ctx, plan);
  assert.deepEqual(report.failed, [{ feature: "core", why: "the failing core step: exit 2: the failing core step (/bin/fail)" }]);
  assert.ok(report.done.includes("the first step"), "what ran is listed");
  assert.ok(!report.done.includes("never reached"), "nothing after the abort ran");
  const { exitFor } = await import("./report.ts");
  assert.equal(exitFor(report, 0), 1, "exit 1");
});

test("dry run: applyPlan with the throwing apply seam never throws and writes nothing (HOME hash identical)", async () => {
  const before: string = JSON.stringify(Object.keys(mkCtx().fs.dump()).sort());
  const { ctx, fs } = mkCtx({ flags: { dryRun: true, yes: true, noFeatures: true }, runner: (r) => { void r; return { code: 0 }; } });
  ctx.dryRun = true;
  const plan = await buildPlan(ctx, ["core"]);
  const report = await applyPlan(ctx, plan);
  assert.ok(report.failed.every((f) => !f.why.includes("DryRunWrite")), "a DryRunWrite is never an error");
  const after: string = JSON.stringify(Object.keys(fs.dump()).sort());
  assert.equal(after, before, "the fs tree is identical - nothing was written, not even directories");
  // and the runner's apply WAS the throwing one: a direct apply call throws
  const { dryRunner } = await import("./runner.ts");
  const real = ctx.runner;
  const dry = dryRunner(real);
  await assert.rejects(dry.apply({ argv: ["/bin/true"], timeoutMs: 100 }), (e) => e instanceof DryRunWrite);
});

test("renderPlan shows resolved absolute binaries, argv, config keys; no secret content", async () => {
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host" } });
  const plan = await buildPlan(ctx, ["core", "origin"]);
  const text = renderPlan(plan);
  assert.ok(text.includes("/usr/bin/npm"), "the resolved npm");
  assert.ok(text.includes("ci --ignore-scripts"), "the argv");
  assert.ok(text.includes("deploy/install.sh"), "the installer step");
  assert.ok(text.includes("cookieSecure = true"), "the config key with a value summary");
  assert.ok(text.includes("allowedOrigins += "), "the append");
  assert.ok(!text.includes("ollama.key"), "no secret file contents");
  // every resolved path is absolute
  for (const v of Object.values(plan.resolved)) assert.ok(v.startsWith("/"), `resolved ${v} is absolute`);
});

test("selectFeatures: --no-features is core only; --features order kept; questions in catalogue order", async () => {
  const a = await selectFeatures(mkCtx({ flags: { noFeatures: true } }).ctx);
  assert.deepEqual(a, ["core"]);
  const b = await selectFeatures(mkCtx({ flags: { features: ["origin", "core"] } }).ctx);
  assert.deepEqual(b, ["core", "origin"], "core is moved first, the rest keeps order");
  const { ctx, log } = mkCtx({ answers: { "select.origin": false } });
  ctx.flags.features = undefined;
  ctx.flags.noFeatures = false;
  const c = await selectFeatures(ctx);
  assert.deepEqual(c, ["core"], "origin's default is no");
  assert.ok(log.asked.some((q) => q.id === "select.origin"), "the selection was asked");
});

test("[secrev N3] swapDist: the staged build goes live; a planted SYMLINK refuses; missing staging fails (a result, never a throw); the rollback restores the live tree; keepPrev keeps web.prev", async () => {
  const { ctx, fs } = mkCtx({ entries: {
    "/home/u/dev/herdr-webui/dist/web.next": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/dev/herdr-webui/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "<html/>" },
    "/home/u/dev/herdr-webui/dist": { kind: "dir", mode: 0o755, uid: 1000 },
  } });
  const r = await swapDist(ctx.fs, ctx.repo);
  assert.deepEqual(r, { ok: true }, "no prior live tree: no aside kept");
  assert.ok(fs.dump()["/home/u/dev/herdr-webui/dist/web/index.html"] !== undefined, "the staged build is live");
  assert.equal(fs.dump()["/home/u/dev/herdr-webui/dist/web.next"], undefined, "the staging dir is gone");
  // a planted SYMLINK at dist/web.next refuses (never followed)
  const linkFs = memFs({ "/r/dist": { kind: "dir", mode: 0o755, uid: 1000 }, "/r/decoy": { kind: "dir", mode: 0o755, uid: 1000 }, "/r/dist/web.next": { kind: "symlink", mode: 0o777, uid: 1000, target: "/r/decoy" } }, 1000);
  const r2 = await swapDist(linkFs, "/r");
  assert.ok(!r2.ok && /not a real directory/.test(r2.why), "a symlinked staging dir refuses");
  assert.ok(linkFs.dump()["/r/decoy"] !== undefined, "the decoy is untouched");
  // nothing staged: a failing RESULT, never a throw; the live tree untouched
  const fs2 = memFs({ "/r": { kind: "dir", mode: 0o755, uid: 1000 }, "/r/dist": { kind: "dir", mode: 0o755, uid: 1000 }, "/r/dist/web": { kind: "dir", mode: 0o755, uid: 1000 } }, 1000);
  const r3 = await swapDist(fs2, "/r");
  assert.ok(!r3.ok && /missing/.test(r3.why), "no staging: a result");
  assert.ok(fs2.dump()["/r/dist/web"] !== undefined, "the live tree survived");
  // a re-run over an EXISTING live tree: live -> aside -> next -> live, the aside removed
  const fs3 = memFs({
    "/r/dist": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web/old.html": { kind: "file", mode: 0o644, uid: 1000, content: "OLD" },
    "/r/dist/web.next": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "NEW" },
  }, 1000);
  const r4 = await swapDist(fs3, "/r");
  assert.ok(r4.ok, "the re-run swaps over the live tree");
  assert.equal(fs3.dump()["/r/dist/web/index.html"]?.content, "NEW", "the new build is live");
  assert.equal(fs3.dump()["/r/dist/web/old.html"], undefined, "the OLD live tree is gone (the aside removed)");
  // the ROLLBACK: a failing second rename restores the live tree
  const fs4 = memFs({
    "/r/dist": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web/old.html": { kind: "file", mode: 0o644, uid: 1000, content: "OLD" },
    "/r/dist/web.next": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "NEW" },
  }, 1000);
  const origRename = fs4.rename.bind(fs4);
  let failedOnce = false;
  (fs4 as unknown as { rename: unknown }).rename = async (a: string, b: string): Promise<void> => {
    if (b === "/r/dist/web" && !failedOnce) { failedOnce = true; throw new Error("second rename failed"); } // fail ONCE: the rollback rename must pass
    await origRename(a, b);
  };
  const r5 = await swapDist(fs4, "/r");
  assert.ok(!r5.ok, "the failing second rename surfaces");
  assert.equal(fs4.dump()["/r/dist/web/old.html"]?.content, "OLD", "the ROLLBACK restored the live tree");
  assert.ok(fs4.dump()["/r/dist/web.next"] !== undefined, "the staging dir is still there (retryable)");
  // keepPrev (T7's update semantics): the aside is KEPT as dist/web.prev
  const fs5 = memFs({
    "/r/dist": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web.next": { kind: "dir", mode: 0o755, uid: 1000 },
    "/r/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "NEW" },
  }, 1000);
  const r6 = await swapDist(fs5, "/r", { keepPrev: true });
  assert.ok(r6.ok && r6.keptPrev === "/r/dist/web.prev", "the prev dir is reported");
  assert.ok(fs5.dump()["/r/dist/web.prev"] !== undefined, "web.prev is KEPT");
  void ({} as CtxLog | Ctx);
});

test("[secrev M3] a feature's plan error drops THAT feature only (core still plans)", async () => {
  // a GOOD credentials file so the CHECK passes and the PLAN is what throws (enable false)
  const { ctx } = mkCtx({ answers: { "claude.enable": false }, entries: {
    "/home/u/.claude": { kind: "dir", mode: 0o700, uid: 1000 },
    "/home/u/.claude/.credentials.json": { kind: "file", mode: 0o600, uid: 1000, content: "{}" },
  } });
  const plan = await buildPlan(ctx, ["core", "claude"]);
  assert.ok(plan.dropped.some((d) => d.feature === "claude" && /not enabled/.test(d.why)), "claude is dropped with the text");
  assert.ok(!plan.dropped.some((d) => d.feature === "core"), "core is not dropped");
  assert.ok(plan.features.includes("core"), "core still plans its steps");
});

const installJsonO = (features: Record<string, { installedAt: string; fingerprint: Record<string, string | null> }>): import("./testkit.ts").FakeEntry =>
  ({ kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features }) }) as import("./testkit.ts").FakeEntry;

test("[wizard bug 7] the signing public key fact is PRINTED with the register hint", async () => {
  const { ctx } = mkCtx({ runner: (r) => (r.opts.argv.some((a) => String(a).endsWith("install-keys.sh")) ? { code: 0, facts: { publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample" } } : { code: 0 }) });
  const plan: import("./orchestrator.ts").Plan = { features: ["containers"], checks: [], resolved: {}, questions: [], dropped: [], steps: [
    { id: "keys", feature: "containers", phase: "features", kind: "run", label: "create the shared signing key", argv: ["/bin/bash", "/home/u/dev/herdr-webui/deploy/containers/install-keys.sh"], timeoutMs: 60_000, network: false, facts: [{ name: "publicKey", re: /^(ssh-ed25519 \S+)/ }] } as import("./types.ts").Step,
  ] };
  const report = await applyPlan(ctx, plan);
  assert.ok(report.done.some((d) => d.includes("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample")), "the pub key line is in the report");
  assert.ok(report.manual.some((m) => m.includes("register the signing public key") && m.includes("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample")), "the manual item carries the register hint");
  assert.ok(!JSON.stringify(report).includes("private"), "the private key is never mentioned");
});

test("[wizard bug 7] status prints the pub line while containers is installed", async () => {
  const { runStatus } = await import("./status.ts");
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/herdr-webui/install.json": installJsonO({ containers: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } }),
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
    "/home/u/.config/herdr-webui/container-keys/container-signing.pub": { kind: "file", mode: 0o644, uid: 1000, content: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample herdr-webui-container\n" },
  } });
  const r = await runStatus(ctx);
  assert.ok(r.manual.some((m) => m.includes("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample") && m.includes("register the signing public key")), "status prints the pub line with the hint");
});

test("[live check B8] the --answers port is WRITTEN to the config (only when non-default)", async () => {
  const { ctx } = mkCtx({ answers: { port: 9000 } });
  const plan = await buildPlan(ctx, ["core"]);
  const cfg = plan.steps.find((st) => st.kind === "config") as Extract<import("./types.ts").Step, { kind: "config" }>;
  assert.equal((cfg.patch.set as Record<string, unknown>).port, 9000, "the answered port lands in the patch");
  const { ctx: c2 } = mkCtx({});
  const plan2 = await buildPlan(c2, ["core"]);
  const cfg2 = plan2.steps.find((st) => st.kind === "config") as Extract<import("./types.ts").Step, { kind: "config" }>;
  assert.ok(!("port" in (cfg2.patch.set as Record<string, unknown>)), "the default port is not written");
});

test("[review 1] a failed non-core feature runs NOTHING later (build fails -> no label probe, no install-keys)", async () => {
  const { ctx } = mkCtx({ runner: (r) => (r.opts.argv.some((a) => String(a).endsWith("build.sh")) ? { code: 1 } : { code: 0, stdout: "42\n" }) });
  const plan: import("./orchestrator.ts").Plan = { features: ["containers"], checks: [], resolved: {}, questions: [], dropped: [], steps: [
    { id: "b", feature: "containers", phase: "features", kind: "run", label: "build the container image", argv: ["/bin/bash", "/x/build.sh"], timeoutMs: 1000, network: true } as import("./types.ts").Step,
    { id: "l", feature: "containers", phase: "features", kind: "run", label: "read the image-rev label", argv: ["/bin/podman", "inspect"], timeoutMs: 1000, network: false } as import("./types.ts").Step,
    { id: "k", feature: "containers", phase: "features", kind: "run", label: "create the shared signing key", argv: ["/bin/bash", "/x/install-keys.sh"], timeoutMs: 1000, network: false } as import("./types.ts").Step,
  ] };
  const report = await applyPlan(ctx, plan);
  assert.ok(report.failed.some((f) => f.feature === "containers" && /build the container image/.test(f.why)), "the build failure is reported");
  assert.ok(!report.done.some((d) => d.includes("image-rev") || d.includes("signing key")), "neither the label probe nor install-keys ran");
  assert.ok(report.warnings.some((w) => /skipped \(containers failed\)/.test(w)), "the skipped steps warn");
  const { runs } = (ctx.runner as unknown as { runs?: Array<{ opts: { argv: readonly string[] } }> });
  assert.ok(!runs?.some((r) => r.opts.argv.some((a) => String(a).endsWith("install-keys.sh"))), "install-keys NEVER ran");
});
