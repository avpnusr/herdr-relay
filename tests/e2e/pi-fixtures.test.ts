// Self-tests for the lc130 shared fixtures: fakepi.ts (providers, slash/tag ids, auth states, install, redacted log),
// pihome.ts (temp HOME seed, snapshot/diff/restore, guards) and sentinels.ts (sink scanning, label only, never the value).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { cleanEnv } from "./harness.ts";
import { createFakePi } from "./fakepi.ts";
import { createPiHome } from "./pihome.ts";
import { SENTINELS, assertNoSecret, makeSentinel } from "./sentinels.ts";

const tmp = mkdtempSync(join(tmpdir(), "hw-pi-fixtures-"));
after(() => { rmSync(tmp, { recursive: true, force: true }); });

test("fakepi: model list, auth states, login, install, --provider/--model, tool reply, redacted log and fake systemd-run", () => {
  const home = join(tmp, "fakepi-home");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const pi = createFakePi({ home });
  try {
    const run = (args: string[]) => spawnSync(pi.bin, args, { encoding: "utf8", env: cleanEnv({ HOME: home }), timeout: 15_000 });
    assert.equal(run(["--version"]).stdout.trim(), "1.12.0");

    const probe = run(["--mode", "rpc"]);
    assert.equal(probe.status, 0);
    assert.match(probe.stdout, /^HERDR-MODELS /);
    assert.deepEqual(JSON.parse(probe.stdout.trim().slice("HERDR-MODELS ".length)), pi.modelsList());

    const ready = run(["auth", "check", "--provider", "anthropic"]);
    assert.equal(ready.status, 0);
    assert.deepEqual(JSON.parse(ready.stdout), { status: "ready", provider: "anthropic", authType: "oauth" });
    const missing = run(["auth", "check", "--provider", "claude-bridge"]);
    assert.equal(missing.status, 1);
    assert.deepEqual(JSON.parse(missing.stdout), { status: "not_ready", provider: "claude-bridge", reason: "provider_not_found" });
    const expired = run(["auth", "check", "--provider", "openai-codex"]);
    assert.equal(expired.status, 1);
    assert.equal(JSON.parse(expired.stdout).reason, "token_expired");

    assert.equal(run(["auth", "login", "--provider", "openai"]).status, 0);
    assert.match(readFileSync(join(home, ".fake-pi/credentials/openai.json"), "utf8"), /"provider":"openai"/);
    assert.equal(run(["install", "npm:fake-ext@1.2.3"]).status, 0);
    assert.equal(JSON.parse(readFileSync(join(home, ".pi/agent/npm/node_modules/fake-ext/package.json"), "utf8")).version, "1.2.3");

    const json = run(["--mode", "json", "--provider", "openrouter", "--model", "anthropic/claude-opus-5-5:high"]);
    const msgs = json.stdout.trim().split("\n").map((l) => JSON.parse(l) as { type: string; message?: { provider?: string; model?: string; stopReason?: string } });
    const msg = msgs.find((m) => m.type === "message_end")!.message!;
    assert.deepEqual([msg.provider, msg.model, msg.stopReason], ["openrouter", "anthropic/claude-opus-5-5:high", "stop"]);
    pi.setProvider("openrouter", { toolWord: "cedar" });
    const tool = run(["--mode", "json", "--provider", "openrouter", "--model", "qwen/qwen3-coder:32b", "relay_check"]);
    assert.match(tool.stdout, /"toolName":"relay_check"/);
    assert.match(tool.stdout, /The word is cedar\./);
    const toolLines = tool.stdout.trim().split("\n").map((l) => JSON.parse(l) as { type: string; message?: { role?: string; toolName?: string; isError?: boolean } });
    const toolResult = toolLines.find((e) => e.type === "message_end" && e.message?.role === "toolResult");
    assert.ok(toolResult, "fakepi emits pi 1.12.0's role toolResult");
    assert.equal(toolResult.message!.toolName, "relay_check");
    assert.equal(toolResult.message!.isError, false);

    pi.clearLog();
    run(["--mode", "json", "--provider", "openai", "--api-key", SENTINELS.providerKey]);
    const raw = readFileSync(pi.logPath, "utf8");
    assert.ok(raw.includes('"***"'), "a key flag is redacted in the argv log");
    assert.equal(raw.includes(SENTINELS.providerKey), false, "the sentinel key never reaches the log");

    const sr = spawnSync(pi.systemdRunBin, ["--user", "--", "/bin/echo", "ok"], { encoding: "utf8", env: cleanEnv({ HOME: home }), timeout: 15_000 });
    assert.equal(sr.status, 0);
    assert.equal(sr.stdout.trim(), "ok");
  } finally {
    pi.cleanup();
  }
  assert.equal(spawnSync(pi.bin, ["--version"], { env: cleanEnv({ HOME: home }) }).status, null, "cleanup removed the stub");
});

test("pihome: temp HOME only, snapshot/diff/restore roundtrip, and no path escape", () => {
  assert.throws(() => createPiHome({ home: userInfo().homedir }), /temp directory/, "refuses the real home as a seed target");
  const ph = createPiHome();
  try {
    assert.ok(resolve(ph.home).startsWith(resolve(tmpdir())), "home lives under the temp dir");
    assert.ok(ph.read(".pi/agent/auth.json").includes(SENTINELS.authAccess), "seeded with synthetic sentinels only");
    assert.equal(ph.initial.files["agent/auth.json"]?.mode, 0o600);
    assert.ok(Object.hasOwn(ph.initial.files, "agent/settings.json"));
    assert.equal(ph.diff(ph.initial, ph.snapshot()).same, true);

    ph.write(".pi/agent/settings.json", JSON.stringify({ theme: "light" }));
    ph.write(".pi/agent/new-file.md", "# new\n");
    const d = ph.diff(ph.initial, ph.snapshot());
    assert.equal(d.same, false);
    assert.deepEqual(d.changed, ["agent/settings.json"]);
    assert.deepEqual(d.added, ["agent/new-file.md"]);
    ph.restore();
    assert.equal(ph.diff(ph.initial, ph.snapshot()).same, true, "restore returns to the initial snapshot");
    assert.throws(() => ph.read("../outside"), /escapes HOME/);
    assert.throws(() => ph.write("/etc/nope", "x"), /relative to HOME/);
  } finally {
    ph.cleanup();
  }
});

test("sentinels: scans page/text/file/dir sinks, names only the sink, and refuses non-sentinel values", async () => {
  const cleanDir = join(tmp, "scan-clean");
  const leakDir = join(tmp, "scan-leak");
  mkdirSync(join(leakDir, "nested"), { recursive: true });
  mkdirSync(cleanDir, { recursive: true });
  writeFileSync(join(cleanDir, "ok.txt"), "nothing here\n");
  writeFileSync(join(leakDir, "nested", "leak.txt"), `key ${SENTINELS.apiKey}\n`);
  const cleanFile = join(cleanDir, "ok.txt");
  const fakePage = (text: string): Page => ({
    evaluate: async () => ({ href: "http://127.0.0.1/", html: text, text, inputs: [], ls: {}, ss: {}, resources: [], cookie: "" }),
    context: () => ({ cookies: async () => [] }),
  }) as unknown as Page;

  await assertNoSecret([SENTINELS.apiKey], {
    page: fakePage("no secret here"),
    texts: { clean: "no secret here" },
    files: { clean: cleanFile },
    dirs: { clean: cleanDir },
  });
  const rejectsAt = async (scan: Parameters<typeof assertNoSecret>[1], sink: string) => {
    await assert.rejects(
      () => assertNoSecret([SENTINELS.apiKey], scan),
      (err: Error) => {
        assert.match(err.message, new RegExp(`synthetic sentinel found in ${sink}`));
        assert.equal(err.message.includes(SENTINELS.apiKey), false, "the matched value is never printed");
        return true;
      },
    );
  };
  await rejectsAt({ texts: { "setup plan": `x ${SENTINELS.apiKey}` } }, "setup plan");
  await rejectsAt({ page: fakePage(`<p>${SENTINELS.apiKey}</p>`) }, "page");
  await rejectsAt({ files: { "backup output": join(leakDir, "nested", "leak.txt") } }, "backup output");
  await rejectsAt({ dirs: { out: leakDir } }, "out: nested/leak.txt");
  await assert.rejects(() => assertNoSecret(["sk-short"], { texts: { x: "sk-short" } }), /synthetic sentinels/);
  assert.equal(makeSentinel("demo").endsWith("-demo"), true);
  assert.throws(() => makeSentinel("Bad Label"), /lowercase/);
});
