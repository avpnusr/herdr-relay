// w99197bf0-b2: deploy/setup.sh web - the one-command bootstrap. A REAL temp HOME,
// fake runner, injected build/wait seams; proves config/dirs/modes, the setup code and
// draft, install.json, "no rebuild" on rerun, --origin/--local, no code before the port
// is proven ours (S2) and the /proc/net/tcp check against a REAL listening socket.
import { tmpDir } from "../testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { runWeb, ownsLoopbackListen, socketInodesOf, type WebOpts } from "./web.ts";
import { realFs } from "./types.ts";
import type { Ctx } from "./types.ts";
import { fakeRunner, type RecordedRun } from "./testkit.ts";
import { createRunner } from "./runner.ts";
import { readSetupCode, verifySetupCode, SETUP_CODE_FILE } from "../setupcode.ts";
import { parseSetupDraft } from "../../shared/setup.ts";
import { parseState } from "./state.ts";
import { initToken } from "../auth.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const CODE_RE = /[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}/;
const UID = process.getuid?.() ?? 1000;

interface Fx {
  ctx: Ctx;
  root: string;
  home: string;
  configDir: string;
  dataDir: string;
  repo: string;
  binA: string;
  binBad: string;
  clock: { t: number };
  out: string[];
  err: string[];
  runs: RecordedRun[];
  setRunner(script: Parameters<typeof fakeRunner>[0]): void;
}

function mkFx(o: { flags?: Partial<Ctx["flags"]>; herdr?: boolean } = {}): Fx {
  const root = tmpDir("hw-web-");
  dirs.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o755 });
  chmodSync(home, 0o755);
  const repo = join(root, "repo");
  mkdirSync(repo, { mode: 0o755 });
  const binA = join(root, "bin-a");
  const binBad = join(root, "bin-bad");
  mkdirSync(binA, { mode: 0o755 });
  mkdirSync(binBad, { mode: 0o777 });
  chmodSync(binBad, 0o777);
  if (o.herdr === true) {
    writeFileSync(join(binA, "herdr"), "#!/bin/sh\necho 'herdr 0.9.5'\n");
    chmodSync(join(binA, "herdr"), 0o755);
  }
  const configDir = join(home, ".config", "herdr-webui");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const clock = { t: 1_700_000_000_000 };
  const out: string[] = [];
  const err: string[] = [];
  const fake = fakeRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("show") && a.includes("MainPID")) return { stdout: `MainPID=${process.pid}\n` };
    return { code: 0, stdout: "" };
  });
  const runs = fake.runs;
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: UID,
    env: { HOME: home, PATH: `${binA}:${binBad}:/usr/bin:/bin`, XDG_RUNTIME_DIR: `/run/user/${UID}` },
    fs: realFs(),
    runner: fake.runner,
    prompt: { interactive: false, ask: async () => undefined } as never,
    bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/usr/bin/bash", systemctl: "/usr/bin/systemctl", git: "/usr/bin/git" },
    now: () => clock.t,
    fetch: (async () => { throw new Error("no fetch in web tests"); }) as unknown as typeof fetch,
    io: { out: (s) => { out.push(s); }, err: (s) => { err.push(s); }, isTty: true },
    flags: { command: "web", yes: false, features: undefined, noFeatures: false, acceptRisk: [], dryRun: false, noStart: false, noRestart: false, pull: "ask", force: false, pulled: false, help: false, ...o.flags },
    answers: {}, consent: new Set(), state: {}, lockHeld: true, dryRun: false,
  };
  const fx: Fx = { ctx, root, home, configDir, dataDir, repo, binA, binBad, clock, out, err, runs, setRunner: (script) => { const n = fakeRunner(script); runs.length = 0; ctx.runner = n.runner; } };
  return fx;
}

function webOpts(fx: Fx, o: Partial<WebOpts> = {}): WebOpts {
  let builds = 0;
  return {
    build: async () => { builds++; return { ok: true }; },
    sleep: async () => {},
    waitAttempts: 3,
    waitIntervalMs: 0,
    portOwned: async (port, uid) => port > 0 && uid === fx.ctx.uid,
    ...o,
    ...(o.build !== undefined ? {} : { build: async () => { void builds; builds++; return { ok: true }; } }),
  };
}
const printedCode = (out: string[]): string | undefined => {
  const all = out.join("\n");
  const m = new RegExp(`Setup code[^\\n]*:\\s*(${CODE_RE.source})`).exec(all);
  return m?.[1];
};
const applyCalls = (runs: RecordedRun[]): Array<readonly string[]> => runs.filter((r) => r.mode === "apply").map((r) => r.opts.argv);
const markInstalled = (fx: Fx): void => {
  mkdirSync(join(fx.dataDir, "app", "releases", "aaaaaaaaaaaa"), { recursive: true, mode: 0o700 });
  chmodSync(fx.dataDir, 0o700);
  chmodSync(join(fx.dataDir, "app"), 0o700);
  chmodSync(join(fx.dataDir, "app", "releases"), 0o700);
  chmodSync(join(fx.dataDir, "app", "releases", "aaaaaaaaaaaa"), 0o700);
  try { rmSync(join(fx.dataDir, "app", "current"), { force: true }); } catch { /* missing */ }
  symlinkSync("releases/aaaaaaaaaaaa", join(fx.dataDir, "app", "current"));
  const unitDir = join(fx.home, ".config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(join(unitDir, "herdr-webui.service"), "[Unit]\n");
};

test("fresh web: build, config (no herdr/pi needed), code, draft, install.json, unit, enable --now, proof before print", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  const builds = { n: 0 };
  const portOwnedCalls: Array<[number, number]> = [];
  const code = await runWeb(fx.ctx, webOpts(fx, {
    build: async () => { builds.n++; return { ok: true }; },
    portOwned: async (port, uid) => { portOwnedCalls.push([port, uid]); return port === 8787 && uid === UID; },
  }));
  assert.equal(code, 0, `exit 0 (err: ${fx.err.join(" | ")})`);
  assert.equal(builds.n, 1, "one build on a fresh machine");
  const cfg = JSON.parse(readFileSync(join(fx.configDir, "config.json"), "utf8")) as Record<string, unknown>;
  assert.equal(cfg.herdrBin, join(fx.home, ".local", "bin", "herdr"), "default herdr path when herdr is absent");
  assert.equal(cfg.cookieSecure, false);
  assert.equal(statSync(join(fx.configDir, "config.json")).mode & 0o077, 0, "config is private");
  const sp = String(cfg.sessionPath);
  assert.ok(sp.split(":").includes(fx.binA), "trusted terminal PATH entries land in sessionPath");
  assert.ok(!sp.split(":").includes(fx.binBad), "a world-writable PATH entry is dropped");
  // setup.code: 0600, hash only, valid code printed once on stdout
  const codeFile = join(fx.configDir, SETUP_CODE_FILE);
  assert.equal(statSync(codeFile).mode & 0o777, 0o600);
  const printed = printedCode(fx.out);
  assert.ok(printed !== undefined, `the code was printed once (out: ${fx.out.join(" | ")})`);
  assert.ok(fx.out.join("\n").includes("http://127.0.0.1:8787"), "URL is 127.0.0.1, never localhost");
  assert.ok(!fx.out.join("\n").includes("localhost"));
  assert.ok(!readFileSync(codeFile, "utf8").includes(printed!), "the file holds only the hash");
  const read = readSetupCode(fx.configDir, fx.clock.t);
  assert.equal(read.state, "ok");
  if (read.state === "ok") assert.equal(verifySetupCode(read.record, printed!, fx.clock.t), "ok");
  // draft.json: valid initial draft, 0600
  const draftPath = join(fx.dataDir, "setup", "draft.json");
  assert.equal(statSync(draftPath).mode & 0o777, 0o600);
  const draftText = readFileSync(draftPath, "utf8");
  const draft = parseSetupDraft(draftText);
  assert.ok(draft !== undefined, "draft.json satisfies the shared strict parser");
  assert.equal(draft!.step, 1);
  assert.equal(draft!.v, 1);
  // install.json: valid state with core recorded
  const stateFile = join(fx.configDir, "install.json");
  assert.equal(statSync(stateFile).mode & 0o777, 0o600);
  const parsed = parseState(readFileSync(stateFile, "utf8"));
  assert.ok(parsed.ok, "install.json re-parses");
  if (parsed.ok) assert.ok(parsed.state.features.core !== undefined, "core is recorded");
  // unit + enable --now ran; the port was proven owned before the code appeared
  const applies = applyCalls(fx.runs);
  assert.ok(applies.some((a) => a[0] === "/usr/bin/bash" && a[1] === join(fx.repo, "deploy", "install.sh")), "install.sh ran for the unit");
  assert.ok(applies.some((a) => a[0] === "/usr/bin/npm" && a[1] === "ci" && a[2] === "--ignore-scripts"), "npm ci --ignore-scripts ran before the build");
  const ciAt = fx.runs.findIndex((r) => r.mode === "apply" && r.opts.argv[1] === "ci");
  assert.ok(ciAt >= 0, "npm ci is an apply run");
  assert.ok(fx.out.join("\n").includes("ssh -L 8787:127.0.0.1:8787 user@server"), "the ssh tunnel line is printed with the real port");
  assert.ok(applies.some((a) => a.join(" ") === "/usr/bin/systemctl --user enable --now herdr-webui"), "enable --now ran");
  assert.ok(applies.some((a) => a.join(" ") === "/usr/bin/systemctl --user restart herdr-webui"), "restart ran");
  assert.deepEqual(portOwnedCalls[0], [8787, UID]);
  assert.ok(!fx.out.join("\n").includes(printed!.replaceAll("-", "")), "the unformatted code is not printed");
});

test("herdr found on the trusted terminal PATH is written into herdrBin", { timeout: 30_000 }, async () => {
  const fx = mkFx({ herdr: true });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  const cfg = JSON.parse(readFileSync(join(fx.configDir, "config.json"), "utf8")) as { herdrBin: string };
  assert.equal(cfg.herdrBin, join(fx.binA, "herdr"));
});

test("web again without a token: new code, no rebuild, restart, draft and config preserved", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  const builds = { n: 0 };
  const opts = { build: async () => { builds.n++; return { ok: true }; } };
  assert.equal(await runWeb(fx.ctx, webOpts(fx, opts)), 0, fx.err.join(" | "));
  const firstCode = printedCode(fx.out);
  assert.ok(firstCode !== undefined);
  const cfgBytes = readFileSync(join(fx.configDir, "config.json"), "utf8");
  const draftPath = join(fx.dataDir, "setup", "draft.json");
  const draft = JSON.parse(readFileSync(draftPath, "utf8")) as Record<string, unknown>;
  draft.rev = 7;
  draft.step = 3;
  draft.answers = { port: 8787 };
  writeFileSync(draftPath, JSON.stringify(draft) + "\n", { mode: 0o600 });
  markInstalled(fx);
  fx.out.length = 0;
  fx.runs.length = 0;
  const code = await runWeb(fx.ctx, webOpts(fx, opts));
  assert.equal(code, 0, fx.err.join(" | "));
  assert.equal(builds.n, 1, "no rebuild on the second run");
  const secondCode = printedCode(fx.out);
  assert.ok(secondCode !== undefined && secondCode !== firstCode, "a new code");
  const read = readSetupCode(fx.configDir, fx.clock.t);
  assert.equal(read.state, "ok");
  if (read.state === "ok") {
    assert.equal(verifySetupCode(read.record, secondCode!, fx.clock.t), "ok");
    assert.equal(verifySetupCode(read.record, firstCode!, fx.clock.t), "wrong");
  }
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), cfgBytes, "config only when absent");
  assert.deepEqual(JSON.parse(readFileSync(draftPath, "utf8")), draft, "an existing draft is preserved (resumable progress)");
  const applies = applyCalls(fx.runs);
  assert.ok(applies.some((a) => a.join(" ") === "/usr/bin/systemctl --user restart herdr-webui"), "restart on rerun");
  assert.ok(applies.some((a) => a.join(" ") === "/usr/bin/systemctl --user enable --now herdr-webui"), "enable --now always (a rerun after a crash before enable must enable it)");
  assert.ok(!applies.some((a) => a[0] === "/usr/bin/npm"), "no npm ci on rerun");
});

test("web with a token: prints the URL and the real place to run setup again, writes no code", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9123, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  const builds = { n: 0 };
  const code = await runWeb(fx.ctx, webOpts(fx, { build: async () => { builds.n++; return { ok: true }; } }));
  assert.equal(code, 0, fx.err.join(" | "));
  assert.equal(builds.n, 0, "no build when a token exists");
  assert.ok(fx.out.join("\n").includes("http://127.0.0.1:9123"));
  assert.match(fx.out.join("\n") + fx.err.join("\n"), /Settings > System health > Status > Run setup again/);
  assert.doesNotMatch(fx.out.join("\n") + fx.err.join("\n"), /Settings > Setup/);
  assert.equal(existsSync(join(fx.configDir, SETUP_CODE_FILE)), false, "no setup code for an existing install");
  assert.equal(existsSync(join(fx.dataDir, "setup", "draft.json")), false, "no draft for an existing install");
  assert.equal(existsSync(join(fx.configDir, "install.json")), false, "no install.json written");
  assert.equal(printedCode(fx.out), undefined);
  assert.match(fx.out.join("\n"), /deploy\/setup\.sh adopt/, "hand-made install is pointed to adopt");
  assert.deepEqual(applyCalls(fx.runs), [], "plain web with a token runs no command and changes nothing");
});

test("web --origin writes allowedOrigins + cookieSecure true, prints the origin URL; --local resets the bind and warns", { timeout: 30_000 }, async () => {
  const origin = "https://hw.example.org";
  const fx = mkFx({ flags: { webOrigin: origin } });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  const cfg = JSON.parse(readFileSync(join(fx.configDir, "config.json"), "utf8")) as { allowedOrigins: string[]; cookieSecure: boolean };
  assert.deepEqual(cfg.allowedOrigins, [origin]);
  assert.equal(cfg.cookieSecure, true);
  assert.ok(fx.out.join("\n").includes(origin), "the URL is the configured https origin");
  assert.ok(printedCode(fx.out) !== undefined);

  // --local on an https install with a token: back in through loopback
  const fx2 = mkFx({ flags: { webLocal: true } });
  mkdirSync(fx2.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx2.configDir, 0o700);
  initToken(fx2.configDir);
  writeFileSync(join(fx2.configDir, "config.json"), JSON.stringify({
    port: 9999, host: "100.64.1.2", allowExternalBind: true, cookieSecure: true,
    allowedOrigins: [origin], herdrBin: "/usr/bin/herdr",
  }) + "\n", { mode: 0o600 });
  const code2 = await runWeb(fx2.ctx, webOpts(fx2));
  assert.equal(code2, 0, fx2.err.join(" | "));
  const cfg2 = JSON.parse(readFileSync(join(fx2.configDir, "config.json"), "utf8")) as Record<string, unknown>;
  assert.equal(cfg2.host, "127.0.0.1");
  assert.equal(cfg2.allowExternalBind, false);
  assert.equal(cfg2.cookieSecure, false);
  assert.equal(cfg2.port, 9999, "other config keys survive");
  assert.deepEqual(cfg2.allowedOrigins, [origin]);
  assert.ok(applyCalls(fx2.runs).some((a) => a.join(" ") === "/usr/bin/systemctl --user restart herdr-webui"), "restart applies the config");
  assert.ok(fx2.out.join("\n").includes("http://127.0.0.1:9999"));
  const text = fx2.err.join("\n") + "\n" + fx2.out.join("\n");
  assert.match(text, /not limited to https/i);
  assert.match(text, /Finish securing/);
  assert.equal(existsSync(join(fx2.configDir, SETUP_CODE_FILE)), false, "no code for an existing token");
  assert.equal(printedCode(fx2.out), undefined);
});

test("S2: no code is printed when the unit is inactive or the port is not owned by our uid", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  const code = await runWeb(fx.ctx, webOpts(fx, { portOwned: async () => false }));
  assert.notEqual(code, 0);
  assert.equal(printedCode(fx.out), undefined, "the code line is absent");
  assert.equal(fx.out.join("\n").includes("Setup code"), false);
  assert.equal(existsSync(join(fx.configDir, SETUP_CODE_FILE)), true, "the hash exists on disk, the plaintext was not shown");
  assert.match(fx.err.join("\n"), /not shown/);

  const fx2 = mkFx();
  fx2.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("is-active")) return { stdout: "inactive\n" };
    return { code: 0, stdout: "" };
  });
  const code2 = await runWeb(fx2.ctx, webOpts(fx2));
  assert.notEqual(code2, 0);
  assert.equal(printedCode(fx2.out), undefined, "inactive unit: no code line");
});

test("the /proc/net/tcp ownership check against a real listening socket and hostile rows", async () => {
  const srv = createNetServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const tcp = readFileSync("/proc/net/tcp", "utf8");
    assert.equal(ownsLoopbackListen(tcp, port, UID), true, "our real 127.0.0.1 listener belongs to our uid");
    assert.equal(ownsLoopbackListen(tcp, port + 1 > 65535 ? 1 : port + 1, UID), false, "wrong port");
    assert.equal(ownsLoopbackListen(tcp, port, UID + 1), false, "wrong uid");
    const fd = (srv as unknown as { _handle: { fd: number } })._handle.fd;
    const target = readlinkSync(`/proc/self/fd/${fd}`);
    const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
    assert.ok(inode !== undefined, `server socket inode (${target})`);
    const inodes = await socketInodesOf(process.pid);
    assert.ok(inodes.has(inode!), "socketInodesOf finds our own listening socket");
    assert.equal(ownsLoopbackListen(tcp, port, UID, [inode!]), true, "our MainPID inode is the proof");
    assert.equal(ownsLoopbackListen(tcp, port, UID, ["0"]), false, "another process on the same port is not the service");
    const hex = port.toString(16).toUpperCase().padStart(4, "0");
    const hdr = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
    const row = (local: string, st: string, uid: number): string => `   0: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000 ${uid}        0 1\n`;
    assert.equal(ownsLoopbackListen(hdr + row(`00000000:${hex}`, "0A", UID), port, UID), false, "a wildcard bind is not our 127.0.0.1 proof");
    assert.equal(ownsLoopbackListen(hdr + row(`0100007F:${hex}`, "01", UID), port, UID), false, "not LISTEN");
    assert.equal(ownsLoopbackListen(hdr + row(`0100007F:${hex}`, "0A", UID + 1), port, UID), false, "foreign uid");
    assert.equal(ownsLoopbackListen(hdr + row(`0100007F:${hex}`, "0A", UID), port, UID), true, "synthetic positive row");
    assert.equal(ownsLoopbackListen(hdr + row("0100007f:abcd", "0A", UID), 0xabcd, UID), false, "lowercase hex row (never produced by the kernel) is not trusted");
    assert.equal(ownsLoopbackListen("", port, UID), false);
    assert.equal(ownsLoopbackListen(tcp, 0, UID), false);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test("--origin appends to existing allowedOrigins (does not replace other addresses)", { timeout: 30_000 }, async () => {
  const fx = mkFx({ flags: { webOrigin: "https://new.example.org" } });
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9222, herdrBin: "/usr/bin/herdr", allowedOrigins: ["https://old.example.org"] }) + "\n", { mode: 0o600 });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  const cfg = JSON.parse(readFileSync(join(fx.configDir, "config.json"), "utf8")) as { allowedOrigins: string[]; cookieSecure: boolean };
  assert.deepEqual(cfg.allowedOrigins, ["https://old.example.org", "https://new.example.org"], "the existing origin is kept");
  assert.equal(cfg.cookieSecure, true);
  assert.ok(applyCalls(fx.runs).some((a) => a.join(" ") === "/usr/bin/systemctl --user restart herdr-webui"), "--origin always restarts");
});

test("--local with a token always restarts even when the config already has the loopback values", { timeout: 30_000 }, async () => {
  const fx = mkFx({ flags: { webLocal: true } });
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9333, host: "127.0.0.1", allowExternalBind: false, cookieSecure: false, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  const before = readFileSync(join(fx.configDir, "config.json"), "utf8");
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), before, "config unchanged");
  assert.ok(applyCalls(fx.runs).some((a) => a.join(" ") === "/usr/bin/systemctl --user restart herdr-webui"), "restart still happens");
});

test("[r2 rev1-2 P1 2] --local clears a left-over rollback record after its own config write", { timeout: 30_000 }, async () => {
  const fx = mkFx({ flags: { webLocal: true } });
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  mkdirSync(join(fx.dataDir, "setup"), { recursive: true, mode: 0o700 });
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9333, host: "0.0.0.0", allowExternalBind: true, cookieSecure: true, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  const oldText = JSON.stringify({ port: 9333, host: "127.0.0.1", allowExternalBind: false, cookieSecure: false, herdrBin: "/usr/bin/herdr" }) + "\n";
  writeFileSync(join(fx.dataDir, "setup", "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldText }, install: { existed: false, text: "" } }), { mode: 0o600 });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  const cfg = JSON.parse(readFileSync(join(fx.configDir, "config.json"), "utf8")) as { host: string; allowExternalBind: boolean };
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.allowExternalBind, false);
  assert.equal(existsSync(join(fx.dataDir, "setup", "rollback.json")), false, "the rollback record is removed after web wrote the config");
});

test("restart is refused while a host team start runs (before any config write)", { timeout: 30_000 }, async () => {
  const fx = mkFx({ flags: { webLocal: true } });
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  const text = JSON.stringify({ port: 9444, host: "100.64.1.2", allowExternalBind: true, cookieSecure: true, herdrBin: "/usr/bin/herdr" }) + "\n";
  writeFileSync(join(fx.configDir, "config.json"), text, { mode: 0o600 });
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("show") && a.includes("ControlGroup")) return { code: 1, stdout: "", stderr: "cannot show" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    return { code: 0, stdout: "" };
  });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.notEqual(code, 0, "refused");
  assert.match(fx.err.join("\n"), /host team start/i);
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), text, "config is untouched");
  assert.ok(!applyCalls(fx.runs).some((a) => a.includes("restart")), "no restart");
});

test("with a token a LAN bind only checks is-active and takes the URL from the config (no port proof)", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({
    port: 9555, host: "100.64.1.2", allowExternalBind: true, cookieSecure: true,
    allowedOrigins: ["https://relay.example.org"], herdrBin: "/usr/bin/herdr",
  }) + "\n", { mode: 0o600 });
  let proofCalled = 0;
  const code = await runWeb(fx.ctx, webOpts(fx, { portOwned: async () => { proofCalled++; return false; } }));
  assert.equal(code, 0, fx.err.join(" | "));
  assert.equal(proofCalled, 0, "no port proof with a token");
  assert.ok(fx.out.join("\n").includes("https://relay.example.org"), "URL comes from the config");
});

test("missing unit runs install.sh and shows its last error line; missing app/current + no unit builds even with config", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9666, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  let builds = 0;
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("deploy/install.sh") || (a[0] === "/usr/bin/bash" && a[1]!.endsWith("deploy/install.sh"))) {
      return { code: 1, stdout: "some earlier line\n", stderr: "first error line\nreal reason here\n" };
    }
    return { code: 0, stdout: "" };
  });
  const code = await runWeb(fx.ctx, webOpts(fx, { build: async () => { builds++; return { ok: true }; } }));
  assert.notEqual(code, 0);
  assert.equal(builds, 1, "builds when app/current is missing and no unit is installed");
  assert.match(fx.err.join("\n"), /deploy\/install\.sh failed \(exit 1\): real reason here/);
});

test("install.json records repoCommit and the remote pin (like install)", { timeout: 30_000 }, async () => {
  const sha = "a".repeat(40);
  const remote = "https://example.com/repo.git";
  const fx = mkFx();
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("rev-parse")) return { stdout: `${sha}\n` };
    if (a.includes("config") && a.includes("remote.origin.url")) return { stdout: `${remote}\n` };
    return { code: 0, stdout: "" };
  });
  const code = await runWeb(fx.ctx, webOpts(fx));
  assert.equal(code, 0, fx.err.join(" | "));
  const state = parseState(readFileSync(join(fx.configDir, "install.json"), "utf8"));
  assert.ok(state.ok);
  if (state.ok) {
    assert.equal(state.state.repoCommit, sha);
    const { createHash } = await import("node:crypto");
    assert.equal(state.state.remoteUrlSha256, createHash("sha256").update(remote).digest("hex"));
    assert.equal(state.state.remoteUrl, null);
  }
});

test("default port proof requires the LISTEN inode to belong to the service MainPID", { timeout: 30_000 }, async () => {
  const srv = createNetServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const fx = mkFx();
    mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
    chmodSync(fx.configDir, 0o700);
    writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
    fx.setRunner((r) => {
      const a = r.opts.argv;
      if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
      if (a.includes("show") && a.includes("MainPID")) return { stdout: `MainPID=${process.pid}\n` };
      if (a.includes("is-active")) return { stdout: "active\n" };
      return { code: 0, stdout: "" };
    });
    // mark release + unit so no build/install runs; existing service without token
    markInstalled(fx);
    const code = await runWeb(fx.ctx, webOpts(fx, { portOwned: undefined as never, waitAttempts: 3 }));
    assert.equal(code, 0, `our MainPID owns the port (${fx.err.join(" | ")})`);
    assert.ok(printedCode(fx.out) !== undefined);

    // another process (MainPID 1) does not own our socket: no code printed
    const fx2 = mkFx();
    mkdirSync(fx2.configDir, { recursive: true, mode: 0o700 });
    chmodSync(fx2.configDir, 0o700);
    writeFileSync(join(fx2.configDir, "config.json"), JSON.stringify({ port, herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
    fx2.setRunner((r) => {
      const a = r.opts.argv;
      if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
      if (a.includes("show") && a.includes("MainPID")) return { stdout: "MainPID=1\n" };
      if (a.includes("is-active")) return { stdout: "active\n" };
      return { code: 0, stdout: "" };
    });
    markInstalled(fx2);
    const code2 = await runWeb(fx2.ctx, webOpts(fx2, { portOwned: undefined as never, waitAttempts: 2 }));
    assert.notEqual(code2, 0, "a foreign MainPID is refused");
    assert.equal(printedCode(fx2.out), undefined);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test("fresh copy of the real repo tree: web runs npm ci, builds a release, installs the unit and prints the code", { timeout: 120_000 }, async () => {
  const repoRoot = join(import.meta.dirname, "..", "..", "..");
  const fx = mkFx();
  // start from an EMPTY home + a fresh copy of the repo (no .git, no node_modules, no dist)
  rmSync(fx.repo, { recursive: true, force: true });
  mkdirSync(fx.repo, { mode: 0o755 });
  for (const name of ["src", "deploy", "package.json", "package-lock.json"]) {
    cpSync(join(repoRoot, name), join(fx.repo, name), { recursive: true });
  }
  const stubs = join(fx.root, "stubs");
  mkdirSync(join(stubs, "ws"), { recursive: true });
  mkdirSync(join(stubs, "web-push"), { recursive: true });
  writeFileSync(join(stubs, "ws", "package.json"), JSON.stringify({ name: "ws", version: "8.23.1", type: "module", main: "index.js", exports: "./index.js" }));
  writeFileSync(join(stubs, "ws", "index.js"), "export class WebSocketServer { constructor() {} on() {} close() {} }\nexport class WebSocket {}\n");
  writeFileSync(join(stubs, "web-push", "package.json"), JSON.stringify({ name: "web-push", version: "4.0.0", type: "module", main: "index.js", exports: "./index.js" }));
  writeFileSync(join(stubs, "web-push", "index.js"), "export function generateRequestDetails() { return {}; }\n");
  const npmLog = join(fx.root, "npm.log");
  const sysLog = join(fx.root, "systemctl.log");
  const pidFile = join(fx.root, "service.pid");
  const fakeNpm = `#!/bin/sh
echo "$* (cwd=$PWD)" >> "${npmLog}"
case "$1" in
  ci)
    mkdir -p node_modules/ws node_modules/web-push
    cp "${join(fx.repo, "package-lock.json")}" node_modules/.package-lock.json
    cp -R "${join(stubs, "ws")}/." node_modules/ws/
    cp -R "${join(stubs, "web-push")}/." node_modules/web-push/
    ;;
  run)
    mkdir -p dist/web/assets
    printf '<!doctype html><html><body><script src="/assets/app.js"></script></body></html>' > dist/web/index.html
    echo "console.log(1)" > dist/web/assets/app.js
    ;;
esac
exit 0
`;
  const nodeBinDir = dirname(process.execPath);
  const fakeSystemctl = `#!/bin/sh
echo "$*" >> "${sysLog}"
case "$*" in
  *"show -p MainPID"*)
    if [ -f "${pidFile}" ]; then echo "MainPID=$(cat "${pidFile}")"; else echo "MainPID=0"; fi
    exit 0 ;;
  *"show -p ControlGroup"*) echo "ControlGroup="; exit 0 ;;
  *"is-system-running"*) echo running; exit 0 ;;
  *"is-active"*)
    if [ -f "${pidFile}" ] && kill -0 "$(cat "${pidFile}")" 2>/dev/null; then echo active; exit 0; fi
    echo inactive; exit 3 ;;
  *"enable --now"*|*" restart "*)
    if [ -f "${pidFile}" ]; then kill "$(cat "${pidFile}")" 2>/dev/null || true; rm -f "${pidFile}"; fi
    "${process.execPath}" -e "require('node:net').createServer().listen(8787,'127.0.0.1'); setInterval(()=>{},1000)" </dev/null >/dev/null 2>&1 &
    echo $! > "${pidFile}"
    sleep 0.3
    exit 0 ;;
  *) exit 0 ;;
esac
`;
  writeFileSync(join(fx.binA, "npm"), fakeNpm); chmodSync(join(fx.binA, "npm"), 0o755);
  writeFileSync(join(fx.binA, "systemctl"), fakeSystemctl); chmodSync(join(fx.binA, "systemctl"), 0o755);
  fx.ctx.repo = fx.repo;
  fx.ctx.bins = { node: process.execPath, npm: join(fx.binA, "npm"), bash: "/usr/bin/bash", systemctl: join(fx.binA, "systemctl"), loginctl: "/usr/bin/loginctl" };
  const tpath = `${fx.binA}:${nodeBinDir}:/usr/bin:/bin`;
  fx.ctx.env = { HOME: fx.home, PATH: tpath, XDG_RUNTIME_DIR: `/run/user/${UID}` };
  fx.ctx.runner = createRunner({ env: fx.ctx.env, configPath: join(fx.configDir, "config.json"), trustedPath: tpath });
  try {
    const code = await runWeb(fx.ctx, { sleep: async () => {}, waitAttempts: 10, waitIntervalMs: 50 });
    assert.equal(code, 0, `fresh web run (out: ${fx.out.join(" | ")}; err: ${fx.err.join(" | ")})`);
    const npmText = readFileSync(npmLog, "utf8");
    assert.match(npmText, /^ci --ignore-scripts/m, "npm ci --ignore-scripts ran first");
    assert.match(npmText, /^run build/m, "npm run build ran inside the release copy");
    assert.ok(statSync(join(fx.dataDir, "app", "current", "release.json")).isFile(), "a release was built and switched");
    assert.ok(statSync(join(fx.home, ".config", "systemd", "user", "herdr-webui.service")).isFile(), "the unit was installed");
    assert.ok(statSync(join(fx.configDir, "config.json")).isFile(), "config.json was written");
    assert.ok(printedCode(fx.out) !== undefined, "the setup code was printed after the proof");
    assert.ok(existsSync(join(fx.configDir, "install.json")));
  } finally {
    try {
      if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGTERM");
    } catch { /* already gone */ }
  }
});

test("[lc125] with a token and no installed service, a failed check says to run install", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  fx.setRunner((r) => (r.opts.argv.includes("is-active") ? { code: 3, stdout: "inactive\n" } : { code: 0, stdout: "" }));
  assert.notEqual(await runWeb(fx.ctx, webOpts(fx)), 0);
  assert.match(fx.err.join("\n"), /not installed yet: run deploy\/setup\.sh install/);
});

test("[lc125] with a token a loopback install prints its https address; --origin prints that one; --local the loopback one", { timeout: 30_000 }, async () => {
  const run = async (flags: Partial<Ctx["flags"]>): Promise<string> => {
    const fx = mkFx({ flags });
    mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
    chmodSync(fx.configDir, 0o700);
    initToken(fx.configDir);
    writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9123, herdrBin: "/usr/bin/herdr", allowedOrigins: ["https://relay.example.org", "http://lan.example.org"] }) + "\n", { mode: 0o600 });
    assert.equal(await runWeb(fx.ctx, webOpts(fx)), 0, fx.err.join(" | "));
    return fx.out.find((l) => l.startsWith("Herdr Relay is running at ")) ?? "";
  };
  assert.equal(await run({}), "Herdr Relay is running at https://relay.example.org");
  assert.equal(await run({ webOrigin: "https://new.example.org" }), "Herdr Relay is running at https://new.example.org");
  assert.equal(await run({ webLocal: true }), "Herdr Relay is running at http://127.0.0.1:9123");
});

test("[lc125] the unit file gone but install.json kept: says which two commands, not install", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: "/usr/bin/herdr" }) + "\n", { mode: 0o600 });
  const at = "2026-01-01T00:00:00Z";
  writeFileSync(join(fx.configDir, "install.json"), JSON.stringify({ v: 1, installedAt: at, updatedAt: at, repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: at, fingerprint: {} } } }) + "\n", { mode: 0o600 });
  fx.setRunner((r) => (r.opts.argv.includes("is-active") ? { code: 3, stdout: "inactive\n" } : { code: 0, stdout: "" }));
  assert.notEqual(await runWeb(fx.ctx, webOpts(fx)), 0);
  assert.match(fx.err.join("\n"), /run deploy\/install\.sh, then systemctl --user enable --now herdr-webui/);
});

test("[lc125] after --local (cookieSecure false) a plain web prints the loopback address and only mentions https", { timeout: 30_000 }, async () => {
  const fx = mkFx();
  mkdirSync(fx.configDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.configDir, 0o700);
  initToken(fx.configDir);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ port: 9123, herdrBin: "/usr/bin/herdr", cookieSecure: false, allowedOrigins: ["https://relay.example.org"] }) + "\n", { mode: 0o600 });
  assert.equal(await runWeb(fx.ctx, webOpts(fx)), 0, fx.err.join(" | "));
  assert.ok(fx.out.includes("Herdr Relay is running at http://127.0.0.1:9123"));
  assert.ok(fx.out.includes("An https address is also allowed: https://relay.example.org"));
});
