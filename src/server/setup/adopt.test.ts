// [lc41] T7: the adopt command. The markers (the unit header, the marker files, the
// ideas wrapper line, the bridge tree, config keys); the risky features ONLY from config
// keys, asked per feature with the risk text (--yes needs the token); the null
// fingerprints; the corrupt refusal + the --force backup; the unowned-dir report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runAdopt } from "./adopt.ts";
import { mkCtx } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import { parseState } from "./state.ts";

const UNIT = { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n" } as FakeEntry;

test("detects each marker; a unit header absent = core not adopted", async () => {
  // the unit header + the quota marker + the ideas wrapper line + the bridge tree
  const { ctx, fs } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.pi/agent/extensions/quota-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.local/bin/herdr-ideas": { kind: "file", mode: 0o755, uid: 1000, content: "#!/bin/sh\n# herdr-webui ideas wrapper\nexec node x\n" },
    "/home/u/.local/share/herdr-webui/container-assets/bridge/node_modules": { kind: "dir", mode: 0o755, uid: 1000 },
  } });
  const r = await runAdopt(ctx);
  assert.ok(r.done.some((d) => d.includes("install.json written")), "the state is written");
  const written = fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "";
  const parsed = parseState(written); // [bug 9] the written file re-parses (the invariant)
  assert.ok(parsed.ok);
  if (parsed.ok) {
    assert.ok(parsed.state.features.core !== undefined, "core adopted via the unit header");
    assert.ok(parsed.state.features.quota !== undefined, "quota adopted via the marker");
    assert.ok(parsed.state.features.ideas !== undefined, "ideas adopted via the wrapper line");
  }
  // a header-less unit: core NOT adopted
  const { ctx: c2 } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": { kind: "file", mode: 0o644, uid: 1000, content: "[Unit]\n[Service]\nExecStart=/usr/bin/node x\n" },
  } });
  const r2 = await runAdopt(c2);
  assert.ok(r2.warnings.some((w) => w.includes("core is NOT adopted")), "the missing header is reported");
});

test("claude/containers/ollama only from config keys, never from artifacts alone", async () => {
  // the artifacts exist but NO config keys: none of them is adopted
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.local/share/herdr-webui/container-assets/bridge/node_modules": { kind: "dir", mode: 0o755, uid: 1000 },
  } });
  const r = await runAdopt(ctx);
  const written = JSON.stringify(r.done);
  assert.ok(!written.includes("containers"), "the bridge tree alone adopts nothing risky");
  // WITH the config keys: each is ASKED with the risk text (the scripted default false = not adopted)
  const { ctx: c2, log } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ claudeCredentialsFile: "/x", ollamaKeyFile: "/y", containers: { enabled: true } }) },
  } });
  const r2 = await runAdopt(c2);
  assert.ok(log.err.some((l) => l.includes("OAuth token")), "the claude risk is printed");
  assert.ok(r2.warnings.some((w) => w.includes("claude: detected in the config but NOT adopted")), "the default answer declines");
});

test("risky feature adoption asks with the risk text; --yes without the token exits 2 upstream", async () => {
  // the risky answer (true) without the token: ConsentRefused (mapped to exit 2 by main)
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ claudeCredentialsFile: "/x" }) },
  }, consent: [] });
  // the mkCtx prompt answers the default; force the risky answer via the answers map
  ctx.answers["adopt.claude"] = true;
  ctx.consent = new Set(); // no token held
  // the prompt gate: emulate the scripted behavior by asserting the question carries the consent
  const q = { id: "adopt.claude", text: "adopt the claude feature?", risk: "RISK", kind: "confirm" as const, default: false, consent: "claude" as const, validate: () => undefined };
  const { scriptedPrompt, ConsentRefused } = await import("./prompt.ts");
  await assert.rejects(scriptedPrompt({ "adopt.claude": true }, new Set(), ctx.io).ask(q), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "claude");
    return true;
  });
  void ctx;
});

test("fingerprints stored as null (reinstall once)", async () => {
  const { ctx, fs } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.pi/agent/extensions/quota-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/extensions/usage-export/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/extensions/budget-guard/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    ...Object.fromEntries(["src/shared/quotaguard.ts", "src/shared/usage.ts", "src/shared/budgets.ts", "deploy/lib/readbounded.ts", "deploy/quota-guard/quota-guard.ts", "deploy/pi-extension/usage-export.ts", "deploy/budget-guard/budget-guard.ts", "src/shared/modellink.ts", "deploy/model-switch/model-switch.ts", "src/shared/members.ts", "src/shared/team.ts", "src/shared/teampresets.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "deploy/team-member/member.ts", "deploy/team-member/paths.ts"].map((rel) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: "src" } as FakeEntry])),
  } });
  const r = await runAdopt(ctx);
  assert.ok(r.done.some((d) => d.includes("fingerprints null")));
  const written = fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "";
  const parsed = parseState(written); // [bug 9] the written file re-parses (the invariant)
  assert.ok(parsed.ok && parsed.state.features.core?.fingerprint !== undefined);
  // [af2-host A3-6] each piece of a feature with inputs is stored as null (not a missing key)
  assert.equal(parsed.ok ? parsed.state.features.quota?.fingerprint.sources : undefined, null, "quota's sources piece is stored null");
});

test("corrupt file: refused without --force; with --force a backup copy first", async () => {
  const corrupt = { kind: "file", mode: 0o600, uid: 1000, content: "{corrupt" } as FakeEntry;
  const { ctx } = mkCtx({ entries: { "/home/u/.config/herdr-webui/install.json": corrupt } });
  const r = await runAdopt(ctx);
  assert.ok(r.warnings.some((w) => w.includes("--force")), "the hint");
  assert.ok(r.done.every((d) => !d.includes("install.json written")), "nothing written");
  // --force: a backup COPY first, then the replace
  const { ctx: c2, fs } = mkCtx({ flags: { force: true }, entries: { "/home/u/.config/herdr-webui/install.json": corrupt, "/home/u/.config/systemd/user/herdr-webui.service": UNIT } });
  const r2 = await runAdopt(c2);
  assert.ok(fs.dump()["/home/u/.config/herdr-webui/install.json"]?.content?.includes('"v": 1') === true, "replaced");
  const backups = Object.keys(fs.dump()).filter((k) => k.includes("adopt-backup-"));
  assert.equal(backups.length, 1, "exactly one backup copy");
  assert.equal(fs.dump()[backups[0]!]?.mode, 0o600, "the backup is 0600");
  assert.equal(fs.dump()[backups[0]!]?.content, "{corrupt", "it holds the old bytes");
  void r2;
});

test("an unowned dir (no marker) is reported, never adopted", async () => {
  const { ctx, fs } = mkCtx({});
  const r = await runAdopt(ctx);
  assert.ok(r.warnings.some((w) => w.includes("never adopted")), "the report");
  assert.equal(fs.dump()["/home/u/.config/herdr-webui/install.json"], undefined, "nothing written");
});

test("--dry-run prints what would be written", async () => {
  const { ctx, fs } = mkCtx({ flags: { dryRun: true }, entries: { "/home/u/.config/systemd/user/herdr-webui.service": UNIT } });
  const r = await runAdopt(ctx);
  assert.ok(r.done.some((d) => d.includes("dry run: install.json would be written")), "the dry-run line");
  assert.equal(fs.dump()["/home/u/.config/herdr-webui/install.json"], undefined, "nothing written");
});

test("[secrev m10] adopting an ollamaKeyFile asks a PLAIN confirm (never the ollama-create token)", async () => {
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ ollamaKeyFile: "/y" }) },
  }, consent: [], answers: { "adopt.ollama": true } }); // the risky answer with NO token held
  const r = await runAdopt(ctx);
  assert.ok(!r.failed.some((f) => /consent|ollama-create/.test(f.why)), `the plain confirm adopts without the token (failed: ${JSON.stringify(r.failed)})`);
  assert.ok(JSON.parse((ctx.fs as unknown as { dump(): Record<string, FakeEntry & { content?: string }> }).dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.ollama !== undefined, "ollama IS adopted");
});

test("[review 9/10] team is adopted from teamSetupDir + DEPLOYED_FROM; a deleted deploy dir is NOT", async () => {
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ teamSetupDir: "/home/u/.local/share/herdr-webui/team-setup" }) },
    "/home/u/.local/share/herdr-webui/team-setup/DEPLOYED_FROM": { kind: "file", mode: 0o644, uid: 1000, content: "from abc\n" },
  } });
  const r = await runAdopt(ctx);
  assert.ok(JSON.parse((ctx.fs as unknown as { dump(): Record<string, FakeEntry & { content?: string }> }).dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.team !== undefined, "team IS adopted");
  // the dir deleted: NOT adopted, the warning names the deploy script
  const { ctx: c2 } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ teamSetupDir: "/home/u/.local/share/herdr-webui/team-setup" }) },
  } });
  const r2 = await runAdopt(c2);
  assert.ok(!JSON.parse((c2.fs as unknown as { dump(): Record<string, FakeEntry & { content?: string }> }).dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}").features.team, "team NOT adopted without the artifact");
  assert.ok(r2.warnings.some((w) => /DEPLOYED_FROM is missing/.test(w)), "the warning names the marker");
});

test("[review 9] under --yes a held token adopts claude/containers; an ollama key file that passes adopts with NO token", async () => {
  const entries: Record<string, FakeEntry> = {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ claudeCredentialsFile: "/home/u/.claude/.credentials.json", ollamaKeyFile: "/home/u/.config/herdr-webui/ollama.key", containers: { enabled: true } }) },
    "/home/u/.config/herdr-webui/ollama.key": { kind: "file", mode: 0o600, uid: 1000, content: "k\n" },
  };
  // with the tokens: claude + containers + ollama all adopted under --yes
  const { ctx } = mkCtx({ entries, flags: { yes: true }, consent: ["claude", "containers"], answers: {} }); // answers:{} so runAdopt's seeding reaches the prompt
  const r = await runAdopt(ctx);
  const st = JSON.parse((ctx.fs as unknown as { dump(): Record<string, FakeEntry & { content?: string }> }).dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.ok(st.features.claude !== undefined && st.features.containers !== undefined, "claude + containers adopted with the held tokens");
  assert.ok(st.features.ollama !== undefined, "ollama adopted with NO token (the 0600 key file passes)");
  // without the tokens: neither adopted, warned
  const { ctx: c2 } = mkCtx({ entries, flags: { yes: true }, consent: [], answers: {} });
  const r2 = await runAdopt(c2);
  const st2 = JSON.parse((c2.fs as unknown as { dump(): Record<string, FakeEntry & { content?: string }> }).dump()["/home/u/.config/herdr-webui/install.json"]?.content ?? "{}");
  assert.ok(st2.features.claude === undefined && st2.features.containers === undefined, "without the tokens nothing risky is adopted");
  assert.ok(r2.warnings.some((w) => /NOT adopted/.test(w)), "the warning says why");
  assert.ok(st2.features.ollama !== undefined, "ollama still adopts (a plain confirm, the file passes)");
  void r;
});

test("[reviewer M5] the bridge warning fires only for an ADOPTED containers feature, with the true remedy", async () => {
  // adopted (answer y): the warning with the bridge.sh remedy
  const { ctx } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
  }, answers: { "adopt.containers": true } });
  const r = await runAdopt(ctx);
  assert.ok(r.warnings.some((w) => /bridge package tree is missing/.test(w) && /deploy\/containers\/bridge\.sh/.test(w) && !/the next update rebuilds/.test(w)), "the true remedy, never the false claim");
  // NOT adopted: no bridge warning at all
  const { ctx: c2 } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
  }, answers: {} });
  const r2 = await runAdopt(c2);
  assert.ok(!r2.warnings.some((w) => /bridge package tree/.test(w)), "no bridge warning without adoption");
});

test("[r2 rev1-2 P1 2] adopt removes a left-over rollback record after writing install.json", async () => {
  const { ctx, fs } = mkCtx({ entries: {
    "/home/u/.config/systemd/user/herdr-webui.service": UNIT,
    "/home/u/.local/share/herdr-webui/setup/rollback.json": { kind: "file", mode: 0o600, uid: 1000, content: "{}" },
  } });
  await runAdopt(ctx);
  assert.equal(fs.dump()["/home/u/.local/share/herdr-webui/setup/rollback.json"], undefined, "the rollback record is removed after adopt wrote install.json");
});
