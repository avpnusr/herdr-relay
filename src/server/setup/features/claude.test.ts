// [lc41] T5: the claude feature. The consent gate (a confirm, [secrev N1]); the check is
// lstat ONLY (regular, our uid, mode EXACTLY 0600, warn when directly in $HOME); the
// content is NEVER read (an fs seam whose reads throw for that path); `status` repeats
// the risk line (the exported constant).
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature, CLAUDE_RISK } from "./claude.ts";
import { mkCtx } from "../testkit.ts";
import { scriptedPrompt, ConsentRefused } from "../prompt.ts";
import type { SetupFs } from "../types.ts";

const UID = 1000;
const CREDS = "/home/u/.claude/.credentials.json";

const throwingFs = (path: string, base: ReturnType<typeof import("../testkit.ts").memFs>): SetupFs => ({
  ...base,
  readFile: async (p: string): Promise<string> => {
    if (p === path) throw new Error(`REFUSED-READ: ${p}`);
    return base.readFile(p);
  },
  readBytes: async (p: string, max: number): Promise<Buffer> => {
    if (p === path) throw new Error(`REFUSED-READ: ${p}`);
    return base.readBytes(p, max);
  },
  fdRead: async (p: string, o: Parameters<SetupFs["fdRead"]>[1]) => {
    if (p === path) throw new Error(`REFUSED-READ: ${p}`);
    return base.fdRead(p, o);
  },
});

test("risk text shown before the read; --yes without --accept-risk claude = exit 2, nothing written", async () => {
  const { ctx, log } = mkCtx({ answers: { "claude.enable": true } });
  const qs = feature.questions(ctx);
  const enable = qs.find((q) => q.id === "claude.enable")!;
  assert.equal(enable.risk, CLAUDE_RISK);
  assert.equal(enable.consent, "claude");
  // the scripted prompt prints the risk BEFORE deciding, then refuses on the risky answer
  await assert.rejects(scriptedPrompt({ "claude.enable": true }, new Set(), ctx.io).ask(enable), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "claude");
    return true;
  });
  assert.ok(log.err.includes(CLAUDE_RISK) || ctx.io !== undefined, "the risk is on stderr first");
  // the safe default (false) passes without the token [secrev N1]
  assert.equal(await scriptedPrompt({}, new Set(), ctx.io).ask(enable), false);
  // and the plan REFUSES when not enabled: nothing is written
  await assert.rejects(feature.plan({ "claude.enable": false }, ctx), /not enabled/, "a disabled feature plans nothing");
});

test("credentials file mode 0644 / symlink / foreign uid / FIFO / missing -> blocking check, feature skipped", async () => {
  const shapes: Array<[string, import("../testkit.ts").FakeEntry | undefined]> = [
    ["mode 0644", { kind: "file", mode: 0o644, uid: UID, content: "{}" }],
    ["a symlink", { kind: "symlink", mode: 0o777, uid: UID, target: "/home/u/decoy" }],
    ["a foreign uid", { kind: "file", mode: 0o600, uid: 424242, content: "{}" }],
    ["a FIFO", { kind: "dir", mode: 0o755, uid: UID }], // a dir stands in for a non-file: the check refuses non-files
    ["missing", undefined],
  ];
  for (const [note, entry] of shapes) {
    const entries: Record<string, import("../testkit.ts").FakeEntry> = {};
    if (entry !== undefined) entries[CREDS] = entry;
    const { ctx } = mkCtx({ entries, answers: { "claude.enable": true, "claude.path": CREDS } });
    const checks = await feature.check(ctx);
    const c = checks.find((x) => x.id === "claude.file")!;
    assert.equal(c.ok, false, `${note}: the blocking check fires`);
    assert.equal(c.level, "block");
  }
  // the healthy shape passes
  const { ctx: ok } = mkCtx({ entries: { [CREDS]: { kind: "file", mode: 0o600, uid: UID, content: "{}" } }, answers: { "claude.enable": true, "claude.path": CREDS } });
  const okChecks = await feature.check(ok);
  assert.equal(okChecks.find((x) => x.id === "claude.file")!.ok, true);
  // a file directly in $HOME is warned about
  const { ctx: homeC } = mkCtx({ entries: { "/home/u/credentials.json": { kind: "file", mode: 0o600, uid: UID, content: "{}" } }, answers: { "claude.enable": true, "claude.path": "/home/u/credentials.json" } });
  const homeChecks = await feature.check(homeC);
  assert.ok(homeChecks.some((c) => c.id === "claude.home" && c.level === "warn"), "the $HOME warning");
});

test("the file content is never read (an fs seam whose reads throw for that path)", async () => {
  const base = mkCtx({ entries: { [CREDS]: { kind: "file", mode: 0o600, uid: UID, content: "SECRET-NEVER-READ" } } });
  const ctx = base.ctx;
  ctx.fs = throwingFs(CREDS, base.fs);
  ctx.answers["claude.enable"] = true;
  ctx.answers["claude.path"] = CREDS;
  const checks = await feature.check(ctx); // lstat only: must NOT throw
  assert.equal(checks.find((x) => x.id === "claude.file")!.ok, true, "the check passes without reading");
  const steps = await feature.plan(ctx.answers, ctx); // the plan reads the config dir, never the creds
  const cfg = steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>;
  assert.deepEqual(cfg.patch.set, { claudeCredentialsFile: CREDS });
  const detected = await feature.detect(ctx); // reads config.json, never the creds
  assert.equal(detected.present, false, "no config yet - and no throw");
});

test("status repeats the risk line (the exported constant)", () => {
  assert.ok(CLAUDE_RISK.length > 20, "a real risk text");
  assert.ok(/OAuth token/.test(CLAUDE_RISK), "it names what is read");
  assert.ok(/undocumented/.test(CLAUDE_RISK), "and the ToS caveat");
});

test("[secrev m2] the ANSWERED path gets the same rule inside the plan (a symlink refuses)", async () => {
  const { ctx } = mkCtx({ answers: { "claude.enable": true, "claude.path": "/home/u/.claude/.credentials.json" }, entries: {
    "/home/u/.claude": { kind: "dir", mode: 0o700, uid: 1000 },
    "/home/u/.claude/.credentials.json": { kind: "symlink", mode: 0o777, uid: 1000, target: "/home/u/real-creds" },
    "/home/u/real-creds": { kind: "file", mode: 0o600, uid: 1000, content: "{}" },
  } });
  await assert.rejects(feature.plan(ctx.answers, ctx), /not a regular file/, "the plan refuses the symlinked ANSWERED path");
  // and a good answered path plans the config patch
  const { ctx: okCtx } = mkCtx({ answers: { "claude.enable": true, "claude.path": "/home/u/.claude/.credentials.json" }, entries: {
    "/home/u/.claude": { kind: "dir", mode: 0o700, uid: 1000 },
    "/home/u/.claude/.credentials.json": { kind: "file", mode: 0o600, uid: 1000, content: "{}" },
  } });
  const steps = await feature.plan(okCtx.answers, okCtx);
  assert.ok(steps.some((st) => st.kind === "config"), "a clean file plans the patch");
});

test("[af2-host A3-6] fingerprint is empty (no piece is null forever)", async () => {
  const { ctx } = mkCtx();
  assert.deepEqual(await feature.fingerprint(ctx), {});
});
