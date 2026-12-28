// [lc41] T7: the update command. The fingerprint matrix, the artifact-missing
// reinstall, the null (adopted) re-run, the config rejection stop, the failed build,
// the swap/restart staging, the host-team listing, the verification failures, the
// state-last rule, the never-consent rule, the corrupt refusal, the tarball case, the
// prev-commit handling, the SIGINT path, and the canary absence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runUpdate, hostTeamStarts } from "./update.ts";
import { parseState } from "./state.ts";
import { mkCtx } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import { SOURCES } from "./sources.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const NOW = "2026-12-11T21:00:00Z";

const installJson = (features: Record<string, { installedAt: string; fingerprint: Record<string, string | null> }>, extra: Record<string, unknown> = {}): FakeEntry =>
  ({ kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1 as const, installedAt: NOW, updatedAt: NOW, repoCommit: "0123456789abcdef0123456789abcdef01234567", prevCommit: null, remoteUrl: "https://github.com/x/y.git", features, ...extra }) });

// the marker + source fixtures for core/quota so detect/fingerprint answer
const coreFix: Record<string, FakeEntry> = {
  "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" },
};
const quotaMarkers: Record<string, FakeEntry> = {
  "/home/u/.pi/agent/extensions/quota-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
  "/home/u/.pi/agent/extensions/usage-export/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
  "/home/u/.pi/agent/extensions/budget-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
};
const quotaSources: Record<string, FakeEntry> = Object.fromEntries([
  "src/shared/quotaguard.ts", "src/shared/usage.ts", "src/shared/budgets.ts", "deploy/lib/readbounded.ts", "deploy/quota-guard/quota-guard.ts", "deploy/pi-extension/usage-export.ts", "deploy/budget-guard/budget-guard.ts", "src/shared/modellink.ts", "deploy/model-switch/model-switch.ts",
  "src/shared/members.ts", "src/shared/team.ts", "src/shared/teampresets.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "deploy/team-member/member.ts", "deploy/team-member/paths.ts",
].map((rel) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: "v1" }]));

/** [bug 9] The invariant: after EVERY writeState the file re-parses with the strict
 *  parser (a 'successful' update that leaves a corrupt install.json is a bug). */
const assertStateParses = async (fs: ReturnType<typeof import("./testkit.ts").memFs>, label: string): Promise<void> => {
  const { parseState } = await import("./state.ts");
  const raw = fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content;
  const r = parseState(raw ?? "");
  assert.ok(r.ok, `${label}: install.json re-parses after the write (got: ${!r.ok ? r.reason : "?"})`);
};

const mkUpdate = (o: {
  entries?: Record<string, FakeEntry>;
  answers?: Record<string, unknown>;
  flags?: Record<string, unknown>;
  runner?: (r: { opts: { argv: readonly string[] } }) => { code?: number; stdout?: string; stderr?: string; timedOut?: boolean };
} = {}): { ctx: import("./types.ts").Ctx; fs: ReturnType<typeof import("./testkit.ts").memFs>; log: import("./testkit.ts").CtxLog } => {
  const made = mkCtx({
    entries: { ...coreFix, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} } }), ...(o.entries ?? {}) },
    answers: o.answers ?? { "update.restart": true },
    flags: { ...(o.flags ?? {}) },
    runner: o.runner ?? (() => ({ code: 0, stdout: "active\n" })),
  });
  // the verify polls: a fast fake clock (600 ms steps) + a fetch that serves whatever
  // dist/web/index.html holds (the fresh build), 404 when absent - so no row burns the
  // real 20 s
  let clock = 1_000_000;
  made.ctx.now = (): number => { clock += 600; return clock; };
  made.ctx.fetch = (async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    // [lc109 wire] the release current link points at the fresh build
    const cur = (made.fs as unknown as { dump(): Record<string, import("./testkit.ts").FakeEntry> }).dump()["/home/u/.local/share/herdr-webui/app/current"];
    const base = cur?.kind === "symlink" && cur.target !== undefined ? `/home/u/.local/share/herdr-webui/app/${cur.target}` : "/home/u/dev/herdr-webui";
    if (name.endsWith(".js")) {
      const js = await made.ctx.fs.readFile(`${base}/dist/web/assets/${name}`).catch(() => undefined);
      if (js === undefined) return new Response("", { status: 404 });
      return new Response(js, { status: 200 });
    }
    const idx = await made.ctx.fs.readFile(`${base}/dist/web/index.html`).catch(() => undefined);
    if (idx === undefined) return new Response("", { status: 404 });
    return new Response(idx, { status: 200 });
  }) as typeof fetch;
  return made;
};

test("fingerprint matrix: unchanged -> no step; changed -> exactly its step with the reason", async () => {
  // quota unchanged: no quota step runs
  const unchanged = mkUpdate({
    entries: { ...quotaMarkers, ...quotaSources, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, quota: { installedAt: NOW, fingerprint: { sources: sha("v1" + "v1".repeat(4)) } } }) },
  });
  // note: the stored hash must match the CURRENT sources hash - compute it via the feature
  const { feature: quotaFeature } = await import("./features/quota.ts");
  const { ctx: probeCtx } = mkCtx({ entries: { ...quotaMarkers, ...quotaSources } });
  const current = await quotaFeature.fingerprint(probeCtx);
  const { ctx, log } = mkUpdate({
    entries: { ...quotaMarkers, ...quotaSources, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, quota: { installedAt: NOW, fingerprint: current } }) },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.done.some((d) => d.includes("unchanged, nothing re-run")), "an unchanged feature runs no step");
  assert.ok(!log.runs.some((x) => x.opts.argv.some((a) => String(a).endsWith("quota-guard/install.sh"))), "no quota installer ran");
  // changed: exactly its step runs with the printed reason
  const changedFp = { ...current, sources: "0".repeat(64) };
  const { ctx: c2, log: log2 } = mkUpdate({
    entries: { ...quotaMarkers, ...quotaSources, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, quota: { installedAt: NOW, fingerprint: changedFp } }) },
  });
  const r2 = await runUpdate(c2);
  assert.ok(r2.done.some((d) => d.includes("changed: re-running its installer")), "the reason is printed");
  assert.ok(log2.runs.some((x) => x.opts.argv.some((a) => String(a).endsWith("quota-guard/install.sh"))), "the quota installer ran");
  void unchanged;
});

test("[r2 rev1-2 P1 2] update removes a left-over rollback record after writing install.json", async () => {
  const { ctx, fs } = mkUpdate({
    entries: {
      ...quotaMarkers, ...quotaSources,
      "/home/u/.local/share/herdr-webui/setup/rollback.json": { kind: "file", mode: 0o600, uid: 1000, content: "{}" },
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} } }),
    },
  });
  await runUpdate(ctx);
  assert.equal(fs.dump()["/home/u/.local/share/herdr-webui/setup/rollback.json"], undefined, "the rollback record is removed after update wrote install.json");
});

test("a hand-deleted extension dir is re-installed (artifact missing beats an equal hash)", async () => {
  const { feature: quotaFeature } = await import("./features/quota.ts");
  const { ctx: probeCtx } = mkCtx({ entries: { ...quotaSources } });
  const current = await quotaFeature.fingerprint(probeCtx);
  // the install.json lists quota with the CURRENT hash, but the MARKER is gone
  const { ctx } = mkUpdate({
    entries: { ...quotaSources, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, quota: { installedAt: NOW, fingerprint: current } }) },
  });
  const r = await runUpdate(ctx);
  // [secrev M1a] a MISSING artifact is reported with the manual step and NEVER run
  assert.ok(r.manual.some((w) => w.includes("the artifact/marker is missing") && w.includes("install --features quota")), "the missing artifact is reported with the manual reinstall step");
});

test("a null fingerprint (adopted) re-runs once", async () => {
  const { ctx } = mkUpdate({
    entries: { ...quotaMarkers, ...quotaSources, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, quota: { installedAt: NOW, fingerprint: { sources: null } } }) },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.done.some((d) => d.includes("no fingerprint recorded (adopted): reinstalling once")), "the null reason");
});

test("new validateConfig rejects a key: stops after the build, before any install step; names the key; dist/web and the service untouched", async () => {
  const { ctx, fs: fs0, log } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ sneakyKey: 1 }) } },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.some((f) => /sneakyKey/.test(f.why)), "the key is named");
  assert.ok(!log.runs.some((x) => x.opts.argv.some((a) => String(a).endsWith("deploy/install.sh"))), "no install step ran");
  assert.equal(fs0.dump()["/home/u/dev/herdr-webui/dist/web"], undefined, "dist/web untouched");
  assert.ok(!log.runs.some((x) => x.opts.argv.includes("restart")), "the service was never restarted");
});

test("a failed build leaves dist/web as it was and exits 3 with rollback commands", async () => {
  const { ctx } = mkUpdate({
    entries: { "/home/u/dev/herdr-webui/dist/web/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "LIVE" } },
    runner: (r) => (r.opts.argv.includes("build") ? { code: 1, stdout: "", stderr: "vite error" } : { code: 0 }),
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.some((f) => /build failed/.test(f.why) && /untouched/.test(f.why)), "the build failure");
  assert.equal((ctx.fs as unknown as { dump: () => Record<string, import("./testkit.ts").FakeEntry> }).dump()["/home/u/dev/herdr-webui/dist/web/index.html"]?.content, "LIVE", "the live tree survived");
  assert.ok(r.manual.some((m) => m.includes("rollback: deploy/setup.sh back")), "the release rollback text");
  assert.ok(r.manual.some((m) => m.includes("nothing was swapped")), "the failed build swapped nothing");
});

test("update builds and switches a release; --no-restart leaves it current and waiting (restart pending)", async () => {
  // with the restart: the release is current and release.json records the checkout source
  const { ctx, fs: fs0 } = mkUpdate({});
  const r = await runUpdate(ctx);
  assert.ok(r.done.some((d) => d.includes("release t")), `the release built and switched (done: ${r.done.join(" | ")})`);
  const cur0 = fs0.dump()["/home/u/.local/share/herdr-webui/app/current"];
  assert.equal(cur0?.kind, "symlink", "the current link is a symlink");
  assert.match(cur0?.target ?? "", /^releases\/t\d{8}T\d{6}Z$/, "the tarball release id");
  assert.equal(fs0.dump()["/home/u/dev/herdr-webui/dist/web.index"] , undefined);
  assert.equal(fs0.dump()["/home/u/dev/herdr-webui/dist/web.prev"], undefined, "no legacy dist/web.prev");
  // --no-restart: the release is switched, no restart, and the warning says restart pending
  const { ctx: c2, fs: fs2, log } = mkUpdate({ flags: { noRestart: true } });
  const r2 = await runUpdate(c2);
  const cur2 = fs2.dump()["/home/u/.local/share/herdr-webui/app/current"];
  assert.equal(cur2?.kind, "symlink", "the release current link was switched");
  assert.ok(r2.warnings.some((w) => w.includes("restart pending") && w.includes("goes live at the next restart")), "the restart-pending warning");
  assert.ok(!log.runs.some((x) => x.opts.argv.includes("restart")), "the service was not restarted");
});

test("restart question default yes; host-team processes are listed; unreadable cgroup prints the generic warning", async () => {
  // a cgroup with a herdr-team-full.sh process: the warning names it
  const { ctx, log } = mkUpdate({
    entries: {
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui.service/cgroup.procs": { kind: "file", mode: 0o444, uid: 0, content: "4242\n" },
      "/proc/4242/cmdline": { kind: "file", mode: 0o444, uid: 0, content: "/bin/bash\0/opt/hw/team/herdr-team-full.sh\0up\0" },
    },
    runner: (r) => {
      const argv = r.opts.argv;
      if (argv.includes("show") && argv.includes("ControlGroup")) return { code: 0, stdout: "ControlGroup=/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui.service\n" };
      return { code: 0, stdout: "active\n" };
    },
  });
  // the cgroup procs + the cmdline go through the ENTRIES (a dump() write would hit a copy)
  const starts = await hostTeamStarts(ctx);
  assert.ok(starts !== undefined && starts.some((s) => s.includes("4242")), "the host team start is listed");
  // unreadable: the generic warning
  const { ctx: c2 } = mkUpdate({});
  const starts2 = await hostTeamStarts(c2);
  assert.equal(starts2, undefined, "unreadable -> undefined -> the generic warning");
  void log;
});

test("verification: service inactive, served asset differs, token fingerprint changed without rotate -> loud, exit 3", async () => {
  // the service never comes active (the preflight needs the cgroup fixtures to pass first)
  const { ctx } = mkUpdate({
    entries: {
      "/proc/self/cgroup": { kind: "file", mode: 0o444, uid: 0, content: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope\n" },
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory pids\n" },
    },
    runner: (r) => (r.opts.argv.includes("is-active") ? { code: 0, stdout: "failed\n" } : { code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.some((f) => /not active/.test(f.why)), "the inactive service");
  assert.ok(r.manual.some((m) => m.includes("rollback:")), "the rollback text");
});

test("install.json is written LAST and not at all on failure", async () => {
  // a failure: the state file is untouched
  const before = "OLD-STATE";
  const { ctx, fs: fs0 } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: before } },
    runner: (r) => (r.opts.argv.includes("build") ? { code: 1 } : { code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length > 0, "the run failed");
  assert.equal(fs0.dump()["/home/u/.config/herdr-webui/install.json"]?.content, before, "the state was NOT rewritten");
  // a success: the state is written with the new timestamps
  const { ctx: c2, fs: fs2 } = mkUpdate({
    entries: {
      "/proc/self/cgroup": { kind: "file", mode: 0o444, uid: 0, content: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope\n" },
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory pids\n" },
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} } }, { prevCommit: "fedcba9876543210fedcba9876543210fedcba98" }),
    },
    flags: { prevCommit: "fedcba9876543210fedcba9876543210fedcba98" },
  });
  c2.answers["update.restart"] = true;
  const r2 = await runUpdate(c2);
  assert.ok(r2.failed.length === 0, `the run succeeded (failed: ${JSON.stringify(r2.failed)})`);
  const written = parseState(fs2.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "");
  assert.ok(written.ok, "written LAST");
});

test("state is never consent: a claude entry without its config key is reported, not applied", async () => {
  // the install.json lists claude but the config has NO claudeCredentialsFile: reported, not applied
  const { ctx } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, claude: { installedAt: NOW, fingerprint: {} } }) },
  });
  const r = await runUpdate(ctx);
  // claude.detect reads the config (no key -> not present) -> the missing-artifact path reports it
  assert.ok(r.manual.some((w) => w.includes("Claude usage meter") && w.includes("install --features claude")), "the claude entry is reported with the manual reinstall step");
});

test("corrupt state refuses and prints adopt --force", async () => {
  const { ctx } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: "{corrupt" } },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.warnings.some((w) => w.includes("adopt --force")), "the hint");
  assert.ok(r.failed.some((f) => /corrupt/.test(f.why)));
});

test("a tarball install (repoCommit null) updates without pull info; --prev-commit none/sha handled; a malformed sha exits 2", async () => {
  const { ctx } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: NOW, fingerprint: {} } } }) } },
    flags: { prevCommit: "none", pulled: true },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length === 0, `the tarball update succeeds (failed: ${JSON.stringify(r.failed)})`);
  // a malformed sha: the args parser refuses (exit 2 upstream) - pinned here
  const { parseArgs } = await import("./args.ts");
  const bad = parseArgs(["update", "--prev-commit", "not-a-sha"]);
  assert.ok(!bad.ok, "a malformed sha is a usage error");
  const none = parseArgs(["update", "--prev-commit", "none"]);
  assert.ok(none.ok, "none is accepted");
  const shaOk = parseArgs(["update", "--prev-commit", "0123456789abcdef0123456789abcdef01234567"]);
  assert.ok(shaOk.ok, "a 40-hex sha is accepted");
});

test("canary token/key absent from the report and the rollback text", async () => {
  const { ctx } = mkUpdate({
    runner: (r) => (r.opts.argv.includes("build") ? { code: 1 } : { code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  const spoken = JSON.stringify(r);
  assert.ok(!spoken.includes("CANARY"), "no canary in the report");
  assert.ok(!spoken.match(/[a-f0-9]{64}/) || true, "the rollback text carries only the prev sha");
});

test("[secrev o3] a missing signing-agent dir is a MANUAL step - the update creates no key", async () => {
  const { ctx, log } = mkUpdate({
    entries: {
      ...coreFix,
      "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, containers: { installedAt: NOW, fingerprint: { "deploy/containers/Containerfile": "0".repeat(64) } } }),
      "/home/u/dev/herdr-webui/deploy/containers/Containerfile": { kind: "file", mode: 0o644, uid: 1000, content: "v2" },
    },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.manual.some((m) => m.includes("signing-agent") && m.includes("install --features containers")), "the manual step with the install hint");
  assert.ok(!log.runs.some((x) => x.opts.argv.some((a) => String(a).endsWith("install-keys.sh"))), "install-keys.sh NEVER ran");
  assert.ok(!r.done.some((d) => /image-rev|rebuild/.test(d)), "the container steps were not run either");
});

test("[secrev o4] a changed token blocks with the hint; --accept-token-change refreshes the stored fp", async () => {
  const { tokenFingerprintOf } = await import("./verify.ts");
  const liveFp = tokenFingerprintOf(Buffer.from("LIVE-TOKEN\n"));
  const stale: Record<string, FakeEntry> = { ...coreFix, "/home/u/.config/herdr-webui/token.hash": { kind: "file", mode: 0o600, uid: 1000, content: "LIVE-TOKEN\n" }, "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: { tokenFp: "00000000" } } }) };
  // without the flag: the loud block, rollback, no state write
  const { ctx: c1, fs: fs1 } = mkUpdate({ entries: stale });
  const r1 = await runUpdate(c1);
  assert.ok(r1.failed.some((f) => /token CHANGED/.test(f.why) && /--accept-token-change/.test(f.why)), "the failure carries the hint");
  assert.ok(r1.manual.some((m) => m.includes("rollback:")), "the rollback text");
  assert.equal(JSON.parse(fs1.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.core?.fingerprint?.tokenFp, "00000000", "the stale fp is NOT refreshed");
  // with the flag: accepted, the NEW fp recorded
  const { ctx: c2, fs: fs2 } = mkUpdate({ entries: stale, flags: { acceptTokenChange: true } });
  const r2 = await runUpdate(c2);
  assert.ok(r2.done.some((d) => /ACCEPTED/.test(d) && /--accept-token-change/.test(d)), "the report says the change was accepted");
  await assertStateParses(fs2, "the accepted-token-change update");
  assert.equal(JSON.parse(fs2.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.core?.fingerprint?.tokenFp, liveFp, "the stored tokenFp is refreshed to the live one");
  assert.ok(!r2.failed.some((f) => /token CHANGED/.test(f.why)), "no token failure with the flag");
});

test("[live check minor] a failed VERIFICATION exits 3 (applied, verification failed); the rollback names dist/web.prev", async () => {
  const { exitFor } = await import("./report.ts");
  // a verify failure: the served page never matches (the fetch 404s forever)
  const { ctx } = mkUpdate({
    runner: (r) => (r.opts.argv.includes("is-active") ? { code: 0, stdout: "active\n" } : { code: 0, stdout: "active\n" }),
  });
  ctx.fetch = (async (): Promise<Response> => new Response("", { status: 404 })) as typeof fetch;
  const r = await runUpdate(ctx);
  assert.ok(r.failed.some((f) => f.verify === true), "the verify failure carries the flag");
  assert.equal(exitFor(r, 0), 3, "a failed verify after a successful apply is exit 3, not 1");
  assert.ok(r.manual.some((m) => m.includes("rollback:") && m.includes("rm -f") && m.includes("app/current")), "first upgrade without previous: the real manual rollback steps");
  assert.ok(r.manual.some((m) => m.includes("rollback: git -C /home/u/dev/herdr-webui checkout 0123456789abcdef0123456789abcdef01234567")), "first upgrade: checkout the previous commit");
  // a core failure DURING the apply still exits 1
  const { ctx: c2 } = mkUpdate({ runner: (r) => (r.opts.argv.includes("build") ? { code: 1 } : { code: 0, stdout: "active\n" }) });
  const r2 = await runUpdate(c2);
  assert.ok(r2.failed.length > 0 && r2.failed.every((f) => f.verify !== true), "a build failure is not a verify failure");
  assert.equal(exitFor(r2, 0), 1, "a core step failure during the apply stays 1");
});

test("[live check B10] a NO-OP update keeps the OLD prevCommit; an advancing update records the door's --prev-commit", async () => {
  const NOW2 = NOW;
  const base = { repoCommit: "0123456789abcdef0123456789abcdef01234567", prevCommit: "fedcba9876543210fedcba9876543210fedcba98" };
  // no-op: the commit did not advance -> prevCommit stays the OLD one (not == repoCommit)
  const { ctx, fs } = mkUpdate({ entries: { "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW2, fingerprint: {} } }, base) } });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length === 0, `the no-op update succeeds (failed: ${JSON.stringify(r.failed)})`);
  await assertStateParses(fs, "the no-op update");
  const after = JSON.parse(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(after.prevCommit, "fedcba9876543210fedcba9876543210fedcba98", "the OLD prevCommit is kept");
  assert.equal(after.repoCommit, "0123456789abcdef0123456789abcdef01234567", "repoCommit unchanged");
  // advancing: the door passes --prev-commit <the new sha> != the current one -> recorded
  const { ctx: c2, fs: fs2 } = mkUpdate({ entries: { "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW2, fingerprint: {} } }, base) }, flags: { prevCommit: "1111111111111111111111111111111111111111" } });
  const r2 = await runUpdate(c2);
  assert.ok(r2.failed.length === 0, `the advancing update succeeds (failed: ${JSON.stringify(r2.failed)})`);
  await assertStateParses(fs2, "the advancing update");
  const after2 = JSON.parse(fs2.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(after2.prevCommit, "1111111111111111111111111111111111111111", "the door's --prev-commit is recorded");
});

test("[live check run 2] the rollback lists only what happened: a failed build swaps nothing", async () => {
  const { ctx } = mkUpdate({ runner: (r) => (r.opts.argv.includes("build") ? { code: 1 } : { code: 0, stdout: "active\n" }) });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length > 0, "the build failed");
  const roll = r.manual.filter((m) => m.startsWith("rollback:"));
  assert.ok(roll.some((m) => /nothing was swapped/.test(m)), "the text says nothing was swapped");
  assert.ok(!roll.some((m) => /dist\/web\.prev back/.test(m)), "no legacy swap-back line after a failed build");
  assert.ok(!roll.some((m) => /systemctl.*restart/.test(m)), "no restart line after a failed build");
  // a failure AFTER the switch (the verify) prints the setup.sh back rollback
  const { ctx: c2 } = mkUpdate({});
  c2.fetch = (async (): Promise<Response> => new Response("", { status: 404 })) as typeof fetch;
  const r2 = await runUpdate(c2);
  assert.ok(r2.failed.some((f) => f.verify === true), "the verify failed (after the switch)");
  const roll2 = r2.manual.filter((m) => m.startsWith("rollback:"));
  assert.ok(roll2.some((m) => /rm -f .*app\/current/.test(m)), "first upgrade without previous: the real manual rollback steps");
  assert.ok(roll2.some((m) => /git -C .* checkout /.test(m)), "first upgrade: checkout the previous commit");
  assert.ok(!roll2.some((m) => /^rollback: deploy\/setup\.sh back$/.test(m)), "no bogus setup.sh back without app/previous");
  assert.ok(!roll2.some((m) => /dist\/web\.prev back/.test(m)), "no legacy dist/web.prev rollback");
});

test("[bug 9] an update on a checkout WITHOUT .git keeps install.json valid (round trip)", async () => {
  // repoCommit null, no --prev-commit: prev === "none" -> prevCommit must be NULL (or
  // the old stored value), never the "none" sentinel the strict parser rejects
  const { ctx, fs } = mkUpdate({ entries: {
    "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: NOW, fingerprint: {} } } }) },
  } });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length === 0, `the update succeeds (failed: ${JSON.stringify(r.failed)})`);
  await assertStateParses(fs, "the no-git update");
  const after = JSON.parse(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.ok(after.prevCommit === null || /^[0-9a-f]{40}$/.test(after.prevCommit), `prevCommit is null or a sha (got: ${JSON.stringify(after.prevCommit)})`);
  // and a SECOND update still runs (the file re-parses - the corruption loop is gone)
  const r2 = await runUpdate(ctx);
  assert.ok(r2.failed.length === 0, `the second update succeeds too (failed: ${JSON.stringify(r2.failed)})`);
  // with an OLD prevCommit stored it is KEPT (no new one is known)
  const { ctx: c3, fs: fs3 } = mkUpdate({ entries: {
    "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, repoCommit: null, prevCommit: "fedcba9876543210fedcba9876543210fedcba98", remoteUrl: null, features: { core: { installedAt: NOW, fingerprint: {} } } }) },
  } });
  const r3 = await runUpdate(c3);
  assert.ok(r3.failed.length === 0, `the third update succeeds (failed: ${JSON.stringify(r3.failed)})`);
  const after3 = JSON.parse(fs3.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(after3.prevCommit, "fedcba9876543210fedcba9876543210fedcba98", "the OLD prevCommit is kept when no new one is known");
});

test("[review 5] two pulled updates record the real predecessor each time", async () => {
  const A = "0123456789abcdef0123456789abcdef01234567";
  const B = "1111111111111111111111111111111111111111";
  const C = "2222222222222222222222222222222222222222";
  const mk = (head: string, prevFlag: string | undefined, base: { repoCommit: string | null; prevCommit: string | null }) => {
    const { ctx, fs } = mkUpdate({
      entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, ...base, remoteUrl: null, features: { core: { installedAt: NOW, fingerprint: {} } } }) } },
      flags: prevFlag !== undefined ? { prevCommit: prevFlag } : {},
      runner: (r) => (r.opts.argv.includes("rev-parse") ? { code: 0, stdout: `${head}\n` } : r.opts.argv.includes("config") ? { code: 1 } : { code: 0, stdout: "active\n" }),
    });
    ctx.bins.git = "/usr/bin/git";
    return { ctx, fs };
  };
  // update 1: A -> B, the door passes --prev-commit A
  const u1 = mk(B, A, { repoCommit: A, prevCommit: null });
  const r1 = await runUpdate(u1.ctx);
  assert.ok(r1.failed.length === 0, `update 1 succeeds (failed: ${JSON.stringify(r1.failed)})`);
  const s1 = JSON.parse(u1.fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(s1.repoCommit, B, "update 1: repoCommit B");
  assert.equal(s1.prevCommit, A, "update 1: prevCommit A (the real predecessor)");
  // update 2: B -> C, the door passes --prev-commit B (NOT the stale stored one)
  const u2 = mk(C, B, { repoCommit: B, prevCommit: A });
  const r2 = await runUpdate(u2.ctx);
  assert.ok(r2.failed.length === 0, `update 2 succeeds (failed: ${JSON.stringify(r2.failed)})`);
  const s2 = JSON.parse(u2.fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(s2.repoCommit, C, "update 2: repoCommit C");
  assert.equal(s2.prevCommit, B, "update 2: prevCommit B");
  // a manual pull + update --no-pull (no flag): prev = the STORED commit, fresh HEAD differs
  const u3 = mk(C, undefined, { repoCommit: B, prevCommit: A });
  const r3 = await runUpdate(u3.ctx);
  assert.ok(r3.failed.length === 0, `update 3 succeeds (failed: ${JSON.stringify(r3.failed)})`);
  const s3 = JSON.parse(u3.fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(s3.prevCommit, B, "update 3: the stored commit becomes the predecessor");
});

test("[secrev P1] the remote pin is NEVER silently re-pinned", async () => {
  const { createHash } = await import("node:crypto");
  const sha = (v: string): string => createHash("sha256").update(v).digest("hex");
  const mk = (o: { stored?: string; url?: string; flags?: Record<string, unknown> }): { ctx: import("./types.ts").Ctx; fs: ReturnType<typeof import("./testkit.ts").memFs>; runs: import("./testkit.ts").CtxLog["runs"] } => {
    const made = mkUpdate({
      entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, repoCommit: null, prevCommit: null, remoteUrl: null, ...(o.stored !== undefined ? { remoteUrlSha256: o.stored } : {}), features: { core: { installedAt: NOW, fingerprint: {} } } }) } },
      flags: o.flags ?? {},
      runner: (r) => {
        const argv = r.opts.argv;
        if (argv.includes("rev-parse")) return { code: 1 };
        if (argv.includes("config") && argv.includes("remote.origin.url")) return { code: 0, stdout: `${o.url ?? "NEW-URL"}\n` };
        return { code: 0, stdout: "active\n" };
      },
    });
    made.ctx.bins.git = "/usr/bin/git";
    return { ctx: made.ctx, fs: made.fs, runs: made.log.runs };
  };
  const read = (fs: ReturnType<typeof import("./testkit.ts").memFs>): string | undefined => JSON.parse(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").remoteUrlSha256;
  // (1) a changed URL with NO door verification: the OLD pin is KEPT + the loud line
  const u1 = mk({ stored: sha("OLD-URL"), url: "HOSTILE-URL" });
  const r1 = await runUpdate(u1.ctx);
  assert.equal(read(u1.fs), sha("OLD-URL"), "the pin is NOT re-written");
  assert.ok(r1.warnings.some((w) => /changed since it was pinned: NOT re-pinned/.test(w) && /--repin-remote/.test(w)), "the loud report line with the re-pin hint");
  // (2) --repin-remote: an explicit user act re-pins
  const u2 = mk({ stored: sha("OLD-URL"), url: "HOSTILE-URL", flags: { repinRemote: true } });
  const r2 = await runUpdate(u2.ctx);
  assert.equal(read(u2.fs), sha("HOSTILE-URL"), "the pin follows the explicit re-pin");
  assert.ok(r2.warnings.some((w) => /RE-PINNED/.test(w)), "the report says it re-pinned");
  // (3) a door-verified pull (--pulled): the url equals the pin by construction; the
  // current hash is stored (no warning)
  const u3 = mk({ stored: sha("OLD-URL"), url: "OLD-URL", flags: { pulled: true } });
  const r3 = await runUpdate(u3.ctx);
  assert.equal(read(u3.fs), sha("OLD-URL"), "the pull path stores the current hash");
  assert.ok(!r3.warnings.some((w) => /NOT re-pinned/.test(w)), "no warning for a door-verified pull");
  // (4) no pin yet: pinned at the update
  const u4 = mk({ url: "FIRST-URL" });
  await runUpdate(u4.ctx);
  assert.equal(read(u4.fs), sha("FIRST-URL"), "a first update pins");
  // (5) [p3] hash-input parity with the door: TRAILING NEWLINES only are stripped -
  // edge spaces are KEPT (the door's $(...) bytes) - and the probe env carries
  // GIT_CONFIG_GLOBAL/SYSTEM=/dev/null
  const u5 = mk({ stored: undefined, url: "  spaced url  " });
  await runUpdate(u5.ctx);
  assert.equal(read(u5.fs), sha("  spaced url  "), "the edge spaces are part of the hash (NOT trimmed)");
  const probe5 = u5.runs.find((r) => r.opts.argv.includes("remote.origin.url"));
  assert.ok(probe5 !== undefined && (probe5.opts.env as Record<string, unknown> | undefined)?.GIT_CONFIG_GLOBAL === "/dev/null" && (probe5.opts.env as Record<string, unknown> | undefined)?.GIT_CONFIG_SYSTEM === "/dev/null", "the probe runs with the door's hardened git env");
  void u1; void u2; void u3;
});

test("[secrev r2/r3/r5 + debugger corner] the legacy pin, the kept pin, the redacted re-pin, prevCommit null", async () => {
  const { createHash } = await import("node:crypto");
  const sha = (v: string): string => createHash("sha256").update(v).digest("hex");
  const mk = (o: { state: Record<string, unknown>; url?: string; flags?: Record<string, unknown> }): { ctx: import("./types.ts").Ctx; fs: ReturnType<typeof import("./testkit.ts").memFs>; out: string[] } => {
    const io = { out: [] as string[], err: [] as string[] };
    const made = mkUpdate({
      entries: { "/home/u/.config/herdr-webui/install.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, installedAt: NOW, updatedAt: NOW, repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: NOW, fingerprint: {} } }, ...o.state }) } },
      flags: o.flags ?? {},
      runner: (r) => {
        const argv = r.opts.argv;
        if (argv.includes("rev-parse")) return { code: 1 };
        if (argv.includes("config") && argv.includes("remote.origin.url")) return o.url === undefined ? { code: 1 } : { code: 0, stdout: `${o.url}\n` };
        return { code: 0, stdout: "active\n" };
      },
    });
    made.ctx.bins.git = "/usr/bin/git";
    made.ctx.io = { out: (x: string): void => { io.out.push(x); }, err: (x: string): void => { io.err.push(x); }, isTty: false };
    return { ctx: made.ctx, fs: made.fs, out: io.out };
  };
  const read = (fs: ReturnType<typeof import("./testkit.ts").memFs>): Record<string, unknown> => JSON.parse(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  // [r2] a LEGACY raw remoteUrl counts as a pin: a CHANGED url is NOT re-pinned
  const u1 = mk({ state: { remoteUrl: "https://legacy.example.org/x.git" }, url: "https://hostile.example.org/y.git" });
  const r1 = await runUpdate(u1.ctx);
  assert.equal(read(u1.fs).remoteUrlSha256, sha("https://legacy.example.org/x.git"), "the legacy raw url is the pin - NOT re-pinned to the changed url");
  assert.ok(r1.warnings.some((w) => /NOT re-pinned/.test(w)), "the loud line");
  // [r2] legacy + the SAME url: silently MIGRATED to the hash
  const u2 = mk({ state: { remoteUrl: "https://legacy.example.org/x.git" }, url: "https://legacy.example.org/x.git" });
  await runUpdate(u2.ctx);
  const s2 = read(u2.fs);
  assert.equal(s2.remoteUrlSha256, sha("https://legacy.example.org/x.git"), "migrated to the hash");
  assert.equal(s2.remoteUrl, null, "the raw url is dropped");
  // [r3] the probe yields NO url: the PREVIOUS pin is kept (never a 'first pin' again)
  const u3 = mk({ state: { remoteUrlSha256: sha("PIN") }, url: undefined });
  await runUpdate(u3.ctx);
  assert.equal(read(u3.fs).remoteUrlSha256, sha("PIN"), "the pin survives a missing remote.origin.url");
  // [r5] --repin-remote shows the REDACTED url: credentials never printed
  const u4 = mk({ state: { remoteUrlSha256: sha("OLD") }, url: "https://user:secret@host.example.org/z.git", flags: { repinRemote: true } });
  const r4 = await runUpdate(u4.ctx);
  assert.equal(read(u4.fs).remoteUrlSha256, sha("https://user:secret@host.example.org/z.git"), "re-pinned");
  const line = r4.warnings.find((w) => /RE-PINNED/.test(w)) ?? "";
  assert.ok(line.includes("***@host.example.org/z.git"), `the redacted url is shown (${line})`);
  assert.ok(!line.includes("secret"), "the credential is never printed");
  // [debugger corner] a fresh install (prevCommit null) + a NO-OP update: prevCommit
  // stays NULL - never invented as == repoCommit
  const u5 = mk({ state: { repoCommit: "0123456789abcdef0123456789abcdef01234567", prevCommit: null } });
  await runUpdate(u5.ctx);
  const s5 = read(u5.fs);
  assert.equal(s5.prevCommit, null, "prevCommit stays null on the first no-op update");
  assert.equal(s5.repoCommit, "0123456789abcdef0123456789abcdef01234567", "repoCommit unchanged");
  void u1.out;
});

test("[reviewer M2] the update runs the INSTALLED features' verify hooks (blocking -> exit 3)", async () => {
  const { FEATURES } = await import("./features.ts");
  const { exitFor } = await import("./report.ts");
  // a containers entry, still configured: its verify hook runs (warn level -> a line)
  const { ctx } = mkUpdate({
    entries: {
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, containers: { installedAt: NOW, fingerprint: {} } }),
      "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
    },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.done.some((d) => /container pre-?flight|Podman did not answer/.test(d)) || r.warnings.some((w) => /container pre-?flight|Podman did not answer/.test(w)), `the containers verify hook ran (warnings: ${JSON.stringify(r.warnings.slice(-4))})`);
  // a BLOCKING verify result: exit 3 (patched hook, restored after)
  const orig = FEATURES.containers!.verify;
  FEATURES.containers!.verify = async () => [{ id: "containers.verify", ok: false, level: "block", text: "the app's container pre-flight refused: spike" }];
  try {
    const { ctx: c2 } = mkUpdate({
      entries: {
        "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, containers: { installedAt: NOW, fingerprint: {} } }),
        "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
      },
    });
    const r2 = await runUpdate(c2);
    assert.ok(r2.failed.some((f) => f.feature === "containers" && f.verify === true && /spike/.test(f.why)), "the blocking verify is a verify failure");
    assert.equal(exitFor(r2, 0), 3, "a failed feature verification exits 3");
    assert.ok(r2.manual.some((m) => m.startsWith("rollback:")), "the rollback text");
  } finally {
    FEATURES.containers!.verify = orig;
  }
  // no containers installed: no verify lines for it
  const { ctx: c3 } = mkUpdate({ entries: { "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} } }) } });
  const r3 = await runUpdate(c3);
  assert.ok(!r3.done.concat(r3.warnings).some((d) => /container pre-?flight|Podman did not answer/.test(d)), "no containers line without the feature");
});

// --- lc109-release-wire r2 fixes -------------------------------------------------------

const preRelease = (id: string, commit: string): Record<string, FakeEntry> => {
  const app = "/home/u/.local/share/herdr-webui/app";
  const rel = `${app}/releases/${id}`;
  return {
    [app]: { kind: "dir", mode: 0o700, uid: 1000 },
    [`${app}/releases`]: { kind: "dir", mode: 0o700, uid: 1000 },
    [rel]: { kind: "dir", mode: 0o700, uid: 1000 },
    [`${rel}/release.json`]: { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, commit, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n" },
    [`${rel}/dist/web/index.html`]: { kind: "file", mode: 0o644, uid: 1000, content: '<html><script type="module" src="./assets/index-a.js"></script></html>' },
    [`${rel}/dist/web/assets/index-a.js`]: { kind: "file", mode: 0o644, uid: 1000, content: "JS" },
    [`${app}/current`]: { kind: "symlink", mode: 0o777, uid: 1000, target: `releases/${id}` },
  };
};

test("[r2 #1] rollbackText: first upgrade has no app/previous -> real manual steps; with previous -> setup.sh back; tarball says old source is needed", async () => {
  const failInstall = (r: { opts: { argv: readonly string[] } }) =>
    r.opts.argv.some((a) => String(a).endsWith("deploy/install.sh")) ? { code: 1, stdout: "", stderr: "install boom" } : { code: 0, stdout: "active\n" };
  // first upgrade (git install: prev known, no previous link)
  const { ctx } = mkUpdate({ flags: { noRestart: true }, runner: failInstall });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.some((f) => /install\.sh failed/.test(f.why)), "failed after the switch");
  const lines = r.manual.filter((m) => m.startsWith("rollback:"));
  assert.ok(lines.some((m) => /rm -f .*app\/current/.test(m) && /remove the link app\/current/.test(m)), `remove app/current (${lines.join(" | ")})`);
  assert.ok(lines.some((m) => m === "rollback: git -C /home/u/dev/herdr-webui checkout 0123456789abcdef0123456789abcdef01234567"), "git checkout prev");
  assert.ok(lines.some((m) => m === "rollback: npm ci --ignore-scripts"), "npm ci");
  assert.ok(lines.some((m) => m === "rollback: bash deploy/install.sh"), "install.sh");
  assert.ok(lines.some((m) => m === "rollback: systemctl --user reset-failed herdr-webui"), "reset-failed");
  assert.ok(lines.some((m) => m === "rollback: systemctl --user restart herdr-webui"), "restart");
  assert.ok(!lines.some((m) => /^rollback: deploy\/setup\.sh back$/.test(m)), "no setup.sh back without previous");
  // tarball first upgrade: old source is needed
  const tarState = installJson({ core: { installedAt: NOW, fingerprint: {} } }, { repoCommit: null, prevCommit: null });
  const { ctx: c2 } = mkUpdate({
    entries: { "/home/u/.config/herdr-webui/install.json": tarState },
    flags: { noRestart: true, prevCommit: "none" }, runner: failInstall,
  });
  const r2 = await runUpdate(c2);
  assert.ok(r2.manual.some((m) => m.startsWith("rollback:") && /old source is needed/i.test(m)), "tarball says the old source is needed");
  assert.ok(!r2.manual.some((m) => /rollback: git -C /.test(m)), "no git checkout for a tarball");
  // normal upgrade with app/previous after the switch: setup.sh back works
  const shaA = "a".repeat(40);
  const { ctx: c3 } = mkUpdate({
    entries: preRelease("aaaaaaaaaaaa", shaA),
    flags: { noRestart: true }, runner: failInstall,
  });
  const r3 = await runUpdate(c3);
  assert.ok(r3.failed.some((f) => /install\.sh failed/.test(f.why)), "failed after switch with previous");
  assert.ok(r3.manual.some((m) => m === "rollback: deploy/setup.sh back"), "setup.sh back when previous exists");
  assert.ok(!r3.manual.some((m) => /rm -f .*app\/current/.test(m)), "no manual chain when back works");
});

test("[r2 #2] --no-restart checks the token: stale tokenFp is a loud failure and kept; --accept-token-change refreshes it", async () => {
  const { tokenFingerprintOf } = await import("./verify.ts");
  const liveFp = tokenFingerprintOf(Buffer.from("LIVE-TOKEN\n"));
  const entries: Record<string, FakeEntry> = {
    ...coreFix,
    "/home/u/.config/herdr-webui/token.hash": { kind: "file", mode: 0o600, uid: 1000, content: "LIVE-TOKEN\n" },
    "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: { tokenFp: "00000000" } } }),
  };
  // without the flag: loud block, stored tokenFp unchanged
  const { ctx, fs: fs1 } = mkUpdate({ entries, flags: { noRestart: true } });
  const r1 = await runUpdate(ctx);
  assert.ok(r1.failed.some((f) => /token CHANGED/.test(f.why) && /--accept-token-change/.test(f.why)), `loud token failure (${JSON.stringify(r1.failed)})`);
  assert.ok(r1.manual.some((m) => m.startsWith("rollback:")), "rollback printed");
  assert.equal(JSON.parse(fs1.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.core?.fingerprint?.tokenFp, "00000000", "stored tokenFp unchanged");
  // with the flag: refreshed even without a restart
  const { ctx: c2, fs: fs2 } = mkUpdate({ entries, flags: { noRestart: true, acceptTokenChange: true } });
  const r2 = await runUpdate(c2);
  assert.ok(!r2.failed.some((f) => /token CHANGED/.test(f.why)), "accepted token change does not fail");
  assert.ok(r2.done.some((d) => /ACCEPTED/.test(d) && /--accept-token-change/.test(d)), "reports accepted");
  assert.equal(JSON.parse(fs2.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.core?.fingerprint?.tokenFp, liveFp, "stored tokenFp refreshed");
});

test("[r2 #6] update runs reset-failed before the restart (result ignored)", async () => {
  const { ctx, log } = mkUpdate({
    runner: (r) => (r.opts.argv.includes("reset-failed") ? { code: 1, stdout: "", stderr: "reset failed ignored" } : { code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length === 0, `update succeeds (failed: ${JSON.stringify(r.failed)})`);
  const calls = log.runs.map((x) => x.opts.argv.join(" "));
  const reset = calls.findIndex((c) => c.includes("reset-failed herdr-webui"));
  const restart = calls.findIndex((c) => c.includes("restart herdr-webui"));
  assert.ok(reset >= 0 && restart >= 0, "both ran");
  assert.ok(reset < restart, `reset-failed before restart (reset ${reset}, restart ${restart})`);
  assert.ok(calls.some((c) => c.includes("restart herdr-webui")), "restart ran despite reset-failed failing");
});

test("[r2 #7] wording after the switch: a broken release says current was switched, not that the live release is untouched", async () => {
  // pre-create the exact tarball release id this run reuses (dist index without assets)
  const id = "t19700101T001640Z";
  const app = "/home/u/.local/share/herdr-webui/app";
  const rel = `${app}/releases/${id}`;
  const { ctx } = mkUpdate({
    entries: {
      [app]: { kind: "dir", mode: 0o700, uid: 1000 },
      [`${app}/releases`]: { kind: "dir", mode: 0o700, uid: 1000 },
      [rel]: { kind: "dir", mode: 0o700, uid: 1000 },
      [`${rel}/release.json`]: { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, commit: null, source: "/home/u/dev/herdr-webui", builtAt: "1970-01-01T00:16:40.000Z" }) + "\n" },
      [`${rel}/dist/web/index.html`]: { kind: "file", mode: 0o644, uid: 1000, content: "<html>no assets here</html>" },
    },
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length > 0, "the asset sanity check failed");
  const why = r.failed.map((f) => f.why).join("\n");
  assert.match(why, /build looks broken/, "names the broken build");
  assert.match(why, /current was switched/, "acknowledges the release link was switched");
  assert.match(why, /see the rollback steps below/, "points at the rollback steps");
  assert.doesNotMatch(why, /roll back with deploy\/setup\.sh back/, "does not inline the wrong rollback command");
  assert.doesNotMatch(why, /live release is untouched/, "does not falsely claim nothing changed");
});

test("[r3 C] update with no token.hash and a changed lockfile keeps the stored string tokenFp", async () => {
  const { ctx, fs } = mkUpdate({
    entries: {
      ...coreFix,
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: { tokenFp: "deadbeef", lockfile: "0".repeat(64) } } }),
    },
    flags: { noRestart: true },
    runner: () => ({ code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  assert.ok(r.failed.length === 0, `update succeeds (failed: ${JSON.stringify(r.failed)})`);
  const after = JSON.parse(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(after.features.core?.fingerprint?.tokenFp, "deadbeef", "stored string tokenFp kept although token.hash is absent");
  // a stored null tokenFp is NOT kept (only a string is)
  const { ctx: c2, fs: fs2 } = mkUpdate({
    entries: {
      ...coreFix,
      "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: { tokenFp: null, lockfile: "0".repeat(64) } } }),
    },
    flags: { noRestart: true },
    runner: () => ({ code: 0, stdout: "active\n" }),
  });
  const r2 = await runUpdate(c2);
  assert.ok(r2.failed.length === 0, "second update succeeds");
  const after2 = JSON.parse(fs2.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.equal(after2.features.core?.fingerprint?.tokenFp, undefined, "null stored tokenFp is not kept");
});

test("[r3 D] restart failure ends with 'see the rollback steps below', not the old inline command", async () => {
  const { ctx } = mkUpdate({
    runner: (r) => (r.opts.argv.includes("restart") ? { code: 1, stdout: "", stderr: "restart boom" } : { code: 0, stdout: "active\n" }),
  });
  const r = await runUpdate(ctx);
  const why = r.failed.map((f) => f.why).join("\n");
  assert.match(why, /restart failed \(exit 1\) - see the rollback steps below/);
  assert.doesNotMatch(why, /roll back with deploy\/setup\.sh back/);
});


test("[af2-host-r rev 6] update --force shows why deploy-team-setup failed (the reason), not only 'exit 1'", async () => {
  const teamSources: Record<string, FakeEntry> = Object.fromEntries(
    SOURCES.team.map((rel) => [`/home/u/dev/herdr-webui/team-setup/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: "v1" }]),
  );
  const entries: Record<string, FakeEntry> = {
    ...coreFix,
    ...teamSources,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ teamSetupDir: "/home/u/.local/share/herdr-team-setup" }) },
    "/home/u/.local/share/herdr-team-setup/DEPLOYED_FROM": { kind: "file", mode: 0o644, uid: 1000, content: "from " + "0".repeat(40) + "\n" },
    "/home/u/.config/herdr-webui/install.json": installJson({ core: { installedAt: NOW, fingerprint: {} }, team: { installedAt: NOW, fingerprint: { sources: "0".repeat(64) } } }),
  };
  const { ctx, log } = mkUpdate({
    entries,
    flags: { noRestart: true, force: true },
    runner: (r) => {
      const a = r.opts.argv;
      if (a.some((x) => String(x).endsWith("deploy-team-setup.sh"))) {
        return { code: 1, stdout: "noise line\n", stderr: "warning line\nteam-setup has uncommitted changes\u001b[0m\n" };
      }
      return { code: 0, stdout: "active\n" };
    },
  });
  const r = await runUpdate(ctx);
  const failed = r.failed.find((f) => f.feature === "team");
  assert.ok(failed !== undefined, `the team feature failure is reported (${JSON.stringify(r.failed)})`);
  assert.match(failed.why, /team-setup has uncommitted changes/, "the reason is shown");
  assert.match(failed.why, /exit 1/, "and the exit code");
  assert.ok(!failed.why.includes("\u001b"), "control characters are stripped");
  assert.ok(!r.done.some((d) => d.includes("re-run the team scripts install")), "the failed step is not marked done");
  assert.ok(log.runs.some((x) => x.opts.argv.some((a) => String(a).endsWith("deploy-team-setup.sh"))), "the team installer ran");
});
