// [lc35] T8 rows: the agent-home assets. Every row FAILS on the pre-T8 code (the module
// does not exist). The scan row is the secrets gate: NO marker string from the source
// tree may appear anywhere in the produced tree or the env file.
import { tmpDir } from "./testtmp.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { agentHomeDir, ensureAgentHome, envFileFor, realFsAssets, removeAgentHome, type AssetsIn, type FsAssets } from "./containerassets.ts";

const fs = realFsAssets();
let root: string;
const markers = ["MARKER-SECRET-ANTHROPIC", "MARKER-SECRET-OPENAI", "MARKER-SECRET-SECRETS-ENV", "MARKER-SECRET-N8N"];

const mkSource = () => {
  const agent = join(root, "pi-agent");
  mkdirSync(join(agent, "bin"), { recursive: true });
  mkdirSync(join(agent, "extensions", "quota-guard"), { recursive: true });
  mkdirSync(join(agent, "extensions", "usage-export"), { recursive: true });
  writeFileSync(join(agent, "bin", "pi"), "#!/bin/sh\nexec pi-real\n", { mode: 0o755 });
  writeFileSync(join(agent, "bin", "fd"), "fd-bin", { mode: 0o755 });
  writeFileSync(join(agent, "bin", "rg"), "rg-bin", { mode: 0o755 });
  writeFileSync(join(agent, "extensions", "quota-guard", "index.ts"), "export const q = 1;\n");
  writeFileSync(join(agent, "extensions", "usage-export", "index.ts"), "export const u = 2;\n");
  // the secrets that must NEVER cross the boundary
  writeFileSync(join(agent, "auth.json"), JSON.stringify({
    anthropic: { key: "MARKER-SECRET-ANTHROPIC" },
    "ollama-cloud": { key: "fake-ollama-0000" },
    openai: { key: "MARKER-SECRET-OPENAI" },
  }));
  writeFileSync(join(agent, "secrets.env"), "TOKEN=MARKER-SECRET-SECRETS-ENV\n");
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ n8n: { apiKey: "MARKER-SECRET-N8N" } }));
  return agent;
};

const tokenFile = () => {
  const t = join(root, "claude-token");
  writeFileSync(t, "fake-claude-token-0000\n", { mode: 0o600 });
  return t;
};

const assetsIn = (over: Partial<AssetsIn> = {}): AssetsIn => ({
  name: "sess-a",
  dataDir: join(root, "appdata"),
  creds: {
    piAgentFrom: mkSource(),
    piInstallDir: join(root, "pi-install"),
    nodeDir: join(root, "node"),
    bridgeDir: join(root, "bridge"),
    claudeTokenFile: tokenFile(),
    keyDir: join(root, "keys"),
  },
  extensions: ["quota-guard", "usage-export"],
  ...over,
});

const walk = (p: string): string[] => readdirSync(p, { withFileTypes: true }).flatMap((e) => {
  const q = join(p, e.name);
  if (e.isSymbolicLink()) return []; // the in-container symlinks point at ro mounts absent here
  return e.isDirectory() ? walk(q) : [q];
});

test("T8: the derived auth.json holds ONLY the ollama-cloud entry (0600), a source without it is empty, invalid JSON or >256 KiB refuses, and NO source marker appears anywhere in the produced tree", async () => {
  root = tmpDir("hw-t8-auth-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const auth = JSON.parse(readFileSync(join(r.home, ".pi/agent/auth.json"), "utf8"));
    assert.deepEqual(Object.keys(auth), ["ollama-cloud"]); // deepEqual keys: nothing else crosses
    assert.equal(auth["ollama-cloud"].key, "fake-ollama-0000");
    assert.equal(statSync(join(r.home, ".pi/agent/auth.json")).mode & 0o777, 0o600);
    // a source without the entry: an EMPTY object file
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({ anthropic: { key: "MARKER-SECRET-ANTHROPIC" } }));
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    assert.deepEqual(JSON.parse(readFileSync(join(r2.home, ".pi/agent/auth.json"), "utf8")), {});
    // invalid JSON refuses, nothing created
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), "{not json");
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    // > 256 KiB refuses
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), `{ "x": "${"a".repeat(256 * 1024)}" }`);
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    // the source auth.json may be a SYMLINK: resolved once, content copied, never followed at the destination
    writeFileSync(join(root, "auth-real.json"), JSON.stringify({ "ollama-cloud": { key: "fake-ollama-0000" } }));
    rmSync(join(i.creds.piAgentFrom, "auth.json"));
    symlinkSync(join(root, "auth-real.json"), join(i.creds.piAgentFrom, "auth.json"));
    const r3 = await ensureAgentHome(i, fs);
    assert.ok(r3.ok && !lstatSync(join(r3.home, ".pi/agent/auth.json")).isSymbolicLink());
    // THE SCAN: no marker string anywhere in the produced tree or the env file
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({
      anthropic: { key: "MARKER-SECRET-ANTHROPIC" },
      "ollama-cloud": { key: "fake-ollama-0000" },
      openai: { key: "MARKER-SECRET-OPENAI" },
    }));
    const r4 = await ensureAgentHome(i, fs);
    assert.ok(r4.ok);
    const files = [...walk(r4.home), r4.envFile];
    for (const m of markers) {
      for (const f of files) {
        assert.ok(!readFileSync(f, "utf8").includes(m), `${m} must not appear in ${f}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T8: the env file is exactly one CLAUDE_CODE_OAUTH_TOKEN line, 0600; a bad token file (0644, symlink, foreign owner, two lines, 5 KiB, a space) yields an EMPTY file and token:false, and the token value is never returned", async () => {
  root = tmpDir("hw-t8-env-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok && r.token === true, "the token flag");
    assert.equal(readFileSync(r.envFile, "utf8"), "CLAUDE_CODE_OAUTH_TOKEN=fake-claude-token-0000\n");
    assert.equal(statSync(r.envFile).mode & 0o777, 0o600);
    assert.equal(envFileFor(i.dataDir, i.name), r.envFile, "the env file path is derived, never returned from the spec");
    const bad = [
      { name: "mode 0644", make: (t: string) => { rmSync(t, { force: true }); writeFileSync(t, "fake-claude-token-0000\n", { mode: 0o644 }); } },
      { name: "a symlink", make: (t: string) => { rmSync(t, { force: true }); symlinkSync(join(root, "decoy-token"), t); writeFileSync(join(root, "decoy-token"), "fake-claude-token-0000\n", { mode: 0o600 }); } },
      { name: "two lines", make: (t: string) => { rmSync(t, { force: true }); writeFileSync(t, "fake-claude-token-0000\nline-two\n", { mode: 0o600 }); } },
      { name: "5 KiB", make: (t: string) => { rmSync(t, { force: true }); writeFileSync(t, "x".repeat(5 * 1024), { mode: 0o600 }); } },
      { name: "a space in the token", make: (t: string) => { rmSync(t, { force: true }); writeFileSync(t, "fake claude token\n", { mode: 0o600 }); } },
    ];
    for (const b of bad) {
      b.make(i.creds.claudeTokenFile);
      const r2 = await ensureAgentHome(i, fs);
      assert.ok(r2.ok, `${b.name}: ok (the session is not refused for a bad token)`);
      assert.equal(readFileSync(r2.envFile, "utf8"), "", `${b.name}: an EMPTY env file, never a partial secret`);
      assert.equal(r2.token, false, `${b.name}: the flag`);
    }
    // a missing token file: the empty file still exists (the mount always has a source)
    rmSync(i.creds.claudeTokenFile, { force: true });
    const r3 = await ensureAgentHome(i, fs);
    assert.ok(r3.ok && r3.token === false && readFileSync(r3.envFile, "utf8") === "");
  } finally {
    if (existsSync(join(root, "claude-token"))) chmodSync(join(root, "claude-token"), 0o600);
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T8: a second ensureAgentHome (a start-kind refresh) rewrites extensions and auth.json but KEEPS pi's session history and .claude's contents; the in-container config files are the constants", async () => {
  root = tmpDir("hw-t8-refresh-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    // pi's history and the .claude content appear between the two runs
    mkdirSync(join(r.home, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(r.home, ".pi", "agent", "sessions", "hist.json"), '{"v":1}');
    writeFileSync(join(r.home, ".claude", "settings.json"), '{"x":1}');
    // the source extension changed: the refresh must show it
    writeFileSync(join(i.creds.piAgentFrom, "extensions", "quota-guard", "index.ts"), "export const q = 2;\n");
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "extensions", "quota-guard", "index.ts"), "utf8"), "export const q = 2;\n", "the extension is rewritten (under .pi/agent, T8-compat)");
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "sessions", "hist.json"), "utf8"), '{"v":1}', "pi's history is KEPT");
    assert.equal(readFileSync(join(r2.home, ".claude", "settings.json"), "utf8"), '{"x":1}', ".claude's contents are KEPT");
    assert.deepEqual(JSON.parse(readFileSync(join(r2.home, ".pi", "agent", "settings.json"), "utf8")).packages, ["/opt/hw/bridge/node_modules/pi-claude-bridge", "/opt/hw/bridge/node_modules/pi-ollama-cloud"], "[lc40] T4] the solo profile: bridge + ollama, plain absolute paths");
    assert.equal(JSON.parse(readFileSync(join(r2.home, ".pi", "agent", "settings.json"), "utf8")).radiusIntroShown, true, "[PI191] the pi 1.9.1 Radius intro is marked shown (no first-run animation + modal)");
    assert.equal(JSON.parse(readFileSync(join(r2.home, ".pi", "agent", "claude-bridge.json"), "utf8")).provider.pathToClaudeCodeExecutable, "/opt/hw/claude/claude");
    // the launcher farm: the copied launcher + the two fixed in-container symlinks
    assert.ok(readFileSync(join(r2.home, ".pi", "agent", "bin", "pi"), "utf8").includes("pi-real"), "the launcher is refreshed from the source (under .pi/agent/bin, T8-compat)");
    assert.equal(lstatSync(join(r2.home, ".pi", "agent", "install")).isSymbolicLink(), true, "the install symlink");
    assert.equal(lstatSync(join(r2.home, ".local", "share", "pi-node")).isDirectory(), true, "the node dir is REAL (T8-compat)");
    assert.equal(lstatSync(join(r2.home, ".local", "share", "pi-node", "current")).isSymbolicLink(), true, "with current -> the mount inside");
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "bin", "fd"), "utf8"), "fd-bin");
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "bin", "rg"), "utf8"), "rg-bin");
    assert.equal(statSync(join(r2.home, ".pi", "agent", "bin", "pi")).mode & 0o777, 0o755, "the launcher stays executable");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T8: planted symlinks at the managed entries (decoy FILE and decoy DIR) are replaced without following: the decoys stay byte-identical, the symlinks are gone", async () => {
  root = tmpDir("hw-t8-hostile-");
  try {
    const i = assetsIn({ signing: { pubKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey0123456789abcdef", userName: "Agent Dev", userEmail: "agent@example.internal", knownHosts: join(root, "known-hosts") } });
    writeFileSync(join(root, "known-hosts"), "ssh.github.com ssh-ed25519 AAAAFAKE\n");
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    // the decoys outside the home
    writeFileSync(join(root, "decoy-file"), "DECOY-CONTENT-FILE");
    mkdirSync(join(root, "decoy-dir"));
    writeFileSync(join(root, "decoy-dir", "inner.txt"), "DECOY-CONTENT-DIR");
    const home = r.home;
    const plant = (rel: string) => {
      rmSync(join(home, rel), { recursive: true, force: true });
      symlinkSync(join(root, "decoy-file"), join(home, rel));
    };
    for (const rel of [".pi/agent/extensions/quota-guard/index.ts", ".pi/agent/auth.json", ".pi/agent/bin/rg", ".claude", ".gitconfig", ".ssh/config"]) plant(rel);
    rmSync(join(home, ".pi/agent/extensions/usage-export"), { recursive: true, force: true });
    symlinkSync(join(root, "decoy-dir"), join(home, ".pi/agent/extensions/usage-export"));
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok, "a start-kind refresh succeeds over the planted links");
    // the decoys are byte-identical
    assert.equal(readFileSync(join(root, "decoy-file"), "utf8"), "DECOY-CONTENT-FILE");
    assert.equal(readFileSync(join(root, "decoy-dir", "inner.txt"), "utf8"), "DECOY-CONTENT-DIR");
    // the symlinks are GONE, replaced by the real content (lstat: stat FOLLOWS links and never sees one)
    assert.ok(!lstatSync(join(home, ".pi/agent/bin/rg")).isSymbolicLink());
    assert.ok(!lstatSync(join(home, ".claude")).isSymbolicLink());
    assert.ok(lstatSync(join(home, ".claude")).isDirectory(), ".claude is a real fresh dir when the old one was a link");
    assert.ok(!lstatSync(join(home, ".gitconfig")).isSymbolicLink());
    assert.ok(!lstatSync(join(home, ".ssh", "config")).isSymbolicLink());
    assert.equal(readFileSync(join(home, ".pi/agent/bin/rg"), "utf8"), "rg-bin");
    assert.ok(readFileSync(join(home, ".gitconfig"), "utf8").includes("signingKey = ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey0123456789abcdef"));
    assert.ok(readFileSync(join(home, ".ssh/config"), "utf8").includes("ProxyCommand socat - PROXY:127.0.0.1:%h:%p,proxyport=3128"));
    assert.equal(readFileSync(join(home, ".ssh/known_hosts"), "utf8"), "ssh.github.com ssh-ed25519 AAAAFAKE\n");
    // the home itself planted as a symlink: replaced, the decoy dir compared BY LISTING + CONTENTS
    rmSync(home, { recursive: true, force: true });
    symlinkSync(join(root, "decoy-dir"), home);
    const r3 = await ensureAgentHome(i, fs);
    assert.ok(r3.ok);
    assert.deepEqual(readdirSync(join(root, "decoy-dir")), ["inner.txt"], "the decoy dir is unchanged, by listing");
    assert.equal(readFileSync(join(root, "decoy-dir", "inner.txt"), "utf8"), "DECOY-CONTENT-DIR", "and by contents");
    assert.ok(lstatSync(home).isDirectory() && !lstatSync(home).isSymbolicLink());
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T8: removeAgentHome removes everything and never follows a planted symlink inside it; a missing home is a no-op", async () => {
  root = tmpDir("hw-t8-rm-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    assert.ok(existsSync(r.home) && existsSync(r.envFile));
    // a planted symlink INSIDE the home + a decoy outside
    writeFileSync(join(root, "decoy-rm"), "DECOY-RM");
    symlinkSync(join(root, "decoy-rm"), join(r.home, "escape"));
    assert.equal(await removeAgentHome(i.dataDir, i.name, fs), "ok");
    assert.ok(!existsSync(r.home), "the home is gone");
    assert.ok(!existsSync(r.envFile), "the env file is gone");
    assert.equal(readFileSync(join(root, "decoy-rm"), "utf8"), "DECOY-RM", "the decoy is intact");
    assert.equal(await removeAgentHome(i.dataDir, i.name, fs), "ok", "a no-op, never a throw");
    assert.ok(!existsSync(agentHomeDir(i.dataDir, i.name)));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix C1] the INTERMEDIATE-symlink rows: a planted PARENT link inside the old home
// must never drag the host into the target tree - not on the kept-copy walk, not on the
// swap. Every decoy is compared BY LISTING + CONTENTS.
test("T8fix C1: planted PARENT symlinks (.pi, .pi/agent, extensions, .ssh, .local, .local/share) never touch the decoy trees: the whole-home swap replaces the home top-level only", async () => {
  root = tmpDir("hw-t8-c1-");
  try {
    const i = assetsIn({ signing: { pubKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey0123456789abcdef", userName: "Agent Dev", userEmail: "agent@example.internal" } });
    // one FRESH refresh per planted parent: nested parents (.pi vs .pi/agent, .local vs
    // .local/share) cannot be planted in one home without corrupting the earlier decoy
    const cases: Array<{ rel: string; tag: string; files: Record<string, string> }> = [
      { rel: ".pi", tag: "pi", files: { "agent/auth.json": "DECOY-PI-AUTH", "agent/settings.json": "DECOY-PI-SETTINGS", "agent/sessions/hist.json": "DECOY-PI-HIST" } },
      { rel: ".pi/agent", tag: "piagent", files: { "auth.json": "DECOY-PIAGENT-AUTH", "install/current-version": "1.2.3" } },
      { rel: ".pi/agent/extensions", tag: "ext", files: { "quota-guard/index.ts": "DECOY-EXT-QG", "usage-export/index.ts": "DECOY-EXT-UE" } },
      { rel: ".ssh", tag: "ssh", files: { config: "DECOY-SSH-CONFIG", known_hosts: "DECOY-SSH-KH" } },
      { rel: ".local", tag: "local", files: { "share/pi-node/node": "DECOY-NODE" } },
      { rel: ".local/share", tag: "share", files: { "pi-node/current/node": "DECOY-SHARE-NODE", "other": "DECOY-SHARE-OTHER" } },
    ];
    for (const c of cases) {
      const r = await ensureAgentHome(i, fs);
      assert.ok(r.ok, `${c.rel}: the home builds`);
      const decoy = join(root, "decoy-" + c.tag);
      for (const [rel, text] of Object.entries(c.files)) {
        mkdirSync(dirname(join(decoy, rel)), { recursive: true });
        writeFileSync(join(decoy, rel), text);
      }
      const home = r.home;
      rmSync(join(home, c.rel), { recursive: true, force: true });
      symlinkSync(decoy, join(home, c.rel));
      const r2 = await ensureAgentHome(i, fs);
      assert.ok(r2.ok, `${c.rel}: a start-kind refresh over the planted PARENT succeeds`);
      // the decoy is byte-identical, by listing + contents
      for (const [rel, text] of Object.entries(c.files)) {
        assert.equal(readFileSync(join(decoy, rel), "utf8"), text, `${c.rel}: the decoy ${rel} is untouched`);
      }
      assert.deepEqual(readdirSync(decoy, { recursive: true }).length > 0, true, `${c.rel}: the decoy is still a tree`);
      // the new home is real at the planted level, the managed files exist
      assert.ok(!lstatSync(join(r2.home, c.rel)).isSymbolicLink(), `${c.rel}: no longer a link`);
      assert.ok(JSON.parse(readFileSync(join(r2.home, ".pi/agent/auth.json"), "utf8"))["ollama-cloud"] !== undefined, `${c.rel}: the real derived auth.json`);
      assert.ok(readFileSync(join(r2.home, ".gitconfig"), "utf8").includes("gpgsign = true"), `${c.rel}: the real .gitconfig`);
      // the kept-content walk did NOT read through the planted parent: no decoy history crossed
      const keptHist = join(r2.home, ".pi/agent/sessions/hist.json");
      assert.ok(!existsSync(keptHist) || readFileSync(keptHist, "utf8") !== "DECOY-PI-HIST", `${c.rel}: no decoy content crossed`);
      await removeAgentHome(i.dataDir, i.name, fs);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix m1] the entry-KEY allowlist: only type+key cross, extra fields are dropped
test("T8fix m1: the derived entry copies ONLY the allowlisted keys (type+key): a refresh-token field never crosses", async () => {
  root = tmpDir("hw-t8-m1-");
  try {
    const i = assetsIn();
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({
      "ollama-cloud": { type: "api", key: "fake-ollama-0000", refresh: "MARKER-SECRET-REFRESH" },
    }));
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const auth = JSON.parse(readFileSync(join(r.home, ".pi/agent/auth.json"), "utf8"));
    assert.deepEqual(Object.keys(auth["ollama-cloud"]).sort(), ["key", "type"], "exactly the allowlisted keys");
    assert.equal(readFileSync(join(r.home, ".pi/agent/auth.json"), "utf8").includes("MARKER-SECRET-REFRESH"), false, "the extra field is dropped");
    // a non-string key or a bad charset refuses the whole derive (fail closed)
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({ "ollama-cloud": { key: 42 } }));
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({ "ollama-cloud": { key: "has space" } }));
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix m2] the fd pattern: a FIFO cannot hang the start; a foreign owner is refused (via the seam)
test("T8fix m2: a FIFO as the token file (or the auth source) refuses fast - the fd read never hangs; a foreign owner is refused", async () => {
  root = tmpDir("hw-t8-m2-");
  try {
    const i = assetsIn();
    // a FIFO token file: O_NONBLOCK + fstat 'not a regular file' -> an EMPTY env file, no hang
    rmSync(i.creds.claudeTokenFile, { force: true });
    execFileSync("mkfifo", [i.creds.claudeTokenFile]);
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok && r.token === false);
    assert.equal(readFileSync(r.envFile, "utf8"), "");
    // a FIFO auth source: {ok:false}, nothing created
    rmSync(join(i.creds.piAgentFrom, "auth.json"), { force: true });
    execFileSync("mkfifo", [join(i.creds.piAgentFrom, "auth.json")]);
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    // a foreign owner (via the seam's readPrivate): refused
    rmSync(join(i.creds.piAgentFrom, "auth.json"), { force: true });
    writeFileSync(join(i.creds.piAgentFrom, "auth.json"), JSON.stringify({ "ollama-cloud": { key: "fake-ollama-0000" } }));
    const real = realFsAssets();
    const fake: FsAssets = {
      ...real,
      readPrivate: async (p, maxBytes, o) => {
        if (p === join(i.creds.piAgentFrom, "auth.json")) return { ok: false, reason: "foreign owner" };
        return real.readPrivate(p, maxBytes, o);
      },
    };
    assert.deepEqual(await ensureAgentHome(i, fake), { ok: false });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix m3] the .gitconfig signing values are validated before interpolation
test("T8fix m3: a newline (or a leading bracket, or a bad pub key) in the signing values refuses the whole derive", async () => {
  root = tmpDir("hw-t8-m3-");
  try {
    const good = { pubKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey0123456789abcdef", userName: "Agent Dev", userEmail: "agent@example.internal" };
    const bad: Array<Partial<typeof good>> = [
      { userName: "Agent\nDev" }, // a newline: .gitconfig injection
      { userEmail: "[user]\n  x = 1" }, // a leading bracket + newline
      { pubKey: "ssh-ed25519 AAAA\nHost evil\n  ProxyCommand x" }, // a multi-line pub key
      { pubKey: "/run/hw/agent/sess-a.pub" }, // a path, not a key line
    ];
    for (const over of bad) {
      const i = assetsIn({ signing: { ...good, ...over } as typeof good });
      const r = await ensureAgentHome(i, fs);
      assert.ok(!r.ok, `refused: ${JSON.stringify(over)}`);
      assert.ok(!existsSync(agentHomeDir(i.dataDir, i.name)), "nothing was created");
    }
    // the sshHosts trust boundary: a host that could inject .ssh/config refuses
    const i2 = assetsIn({ signing: good, sshHosts: [{ host: "evil\nHost x", port: 22 }] });
    assert.ok(!(await ensureAgentHome(i2, fs)).ok, "an injectable ssh host refuses");
    const i3 = assetsIn({ signing: good, sshHosts: [{ host: "git.example.internal", port: 2222 }] });
    const r3 = await ensureAgentHome(i3, fs);
    assert.ok(r3.ok);
    const cfg = readFileSync(join(r3.home, ".ssh/config"), "utf8");
    assert.ok(cfg.includes("Host git.example.internal") && cfg.includes("Port 2222"), "the owner's git host comes from the allow config's proto-ssh entries");
    assert.equal(cfg.includes("ssh.github.com"), false, "no hard-coded default when sshHosts is given");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix m4] the parent dirs get the ideas-dir rules (container-env holds the TOKEN)
test("T8fix m4: container-agents and container-env must be real 0700 uid-owned dirs (no symlink in the chain): anything else refuses", async () => {
  root = tmpDir("hw-t8-m4-");
  try {
    const i = assetsIn();
    // ok on the fresh layout
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    // container-agents planted as a symlink: refused
    rmSync(join(i.dataDir, "container-agents"), { recursive: true, force: true });
    symlinkSync(join(root, "decoy-agents"), join(i.dataDir, "container-agents"));
    mkdirSync(join(root, "decoy-agents"));
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    assert.deepEqual(readdirSync(join(root, "decoy-agents")), [], "the decoy stays empty");
    // container-env planted as a symlink: refused
    rmSync(join(i.dataDir, "container-agents"), { force: true });
    mkdirSync(join(i.dataDir, "container-agents"), { mode: 0o700 });
    rmSync(join(i.dataDir, "container-env"), { recursive: true, force: true });
    symlinkSync(join(root, "decoy-env"), join(i.dataDir, "container-env"));
    mkdirSync(join(root, "decoy-env"));
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    assert.deepEqual(readdirSync(join(root, "decoy-env")), [], "the decoy stays empty");
    // a wrong mode on container-env: refused
    rmSync(join(i.dataDir, "container-env"), { force: true });
    mkdirSync(join(i.dataDir, "container-env"), { mode: 0o755 });
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false });
    chmodSync(join(i.dataDir, "container-env"), 0o700);
    assert.ok((await ensureAgentHome(i, fs)).ok, "fixed mode: ok again");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix m5] removeAgentHome never swallows: a status, the audit, the podman-unshare fallback
test("T8fix m5: a failing removal returns 'failed', audits container_cleanup_failed and runs the podman unshare fallback with the validated path", async () => {
  root = tmpDir("hw-t8-m5-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    const unshareCalls: string[][] = [];
    const real = realFsAssets();
    const failing: FsAssets = {
      ...real,
      rm: async (p, o) => {
        if (p === r.home) throw new Error("EACCES: a foreign subuid entry"); // the nested-mountpoint trap
        await real.rm(p, o);
      },
    };
    const status = await removeAgentHome(i.dataDir, i.name, failing, {
      audit: (event, fields) => { audits.push({ event, fields }); },
      podmanUnshare: async (argv) => { unshareCalls.push(argv); },
    });
    assert.equal(status, "failed", "never a silent swallow");
    assert.ok(audits.some((a) => a.event === "container_cleanup_failed" && a.fields.name === i.name), "the audit row");
    assert.deepEqual(unshareCalls, [["rm", "-rf", r.home]], "the documented fallback, argv-array, the validated path");
    // the happy path: 'ok', no audit, no fallback
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    assert.equal(await removeAgentHome(i.dataDir, i.name, real, { audit: () => { throw new Error("no audit expected"); }, podmanUnshare: async () => { throw new Error("no fallback expected"); } }), "ok");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-compat] the EXACT tree of a fresh home: every managed path pinned, so a misplaced
// dir (bin/ or extensions/ at the home root, a dangling pi-node link) fails the row
test("T8-compat: the exact tree listing of a fresh home - bin and extensions under .pi/agent, .local/share/pi-node a real dir with current -> the mount", async () => {
  root = tmpDir("hw-t8-tree-");
  try {
    const i = assetsIn(); // both extensions, the token, no signing block, no sshHosts
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const listing = readdirSync(r.home, { recursive: true, withFileTypes: false } as never).map((e) => String(e)).sort();
    assert.deepEqual(listing, [
      ".claude",
      ".local",
      ".local/share",
      ".local/share/pi-node",
      ".local/share/pi-node/current",
      ".pi",
      ".pi/agent",
      ".pi/agent/auth.json",
      ".pi/agent/bin",
      ".pi/agent/bin/fd",
      ".pi/agent/bin/pi",
      ".pi/agent/bin/rg",
      ".pi/agent/claude-bridge.json",
      ".pi/agent/extensions",
      ".pi/agent/extensions/quota-guard",
      ".pi/agent/extensions/quota-guard/index.ts",
      ".pi/agent/extensions/usage-export",
      ".pi/agent/extensions/usage-export/index.ts",
      ".pi/agent/install",
      ".pi/agent/settings.json",
    ].sort(), "the exact managed tree: nothing at the home root, nothing misplaced");
    // the two in-container symlinks point at the fixed mounts
    assert.equal(readlinkSync(join(r.home, ".pi", "agent", "install")), "/opt/hw/pi-install");
    assert.equal(readlinkSync(join(r.home, ".local", "share", "pi-node", "current")), "/opt/hw/pi-node");
    assert.ok(!existsSync(join(r.home, "bin")), "the home-root bin/ of the pre-compat layout is GONE");
    assert.ok(!existsSync(join(r.home, "extensions")), "the home-root extensions/ is GONE");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix2 M1] a FIFO or a unix socket planted in the kept dirs must never wedge the
// refresh (a plain open on a writer-less FIFO blocks for ever AND pins a libuv
// threadpool thread - 4 of them hang every fs/crypto/dns call of the web UI)
test("[af1 A3-1] T8fix2 M1: a FIFO, a unix socket and a symlink in .claude and sessions/ are MOVED with the tree, never opened: the refresh finishes within 1 s and the kept content survives", { timeout: 10_000 }, async () => {
  root = tmpDir("hw-t8f2m1-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    // the legit kept content
    mkdirSync(join(r.home, ".pi/agent/sessions"), { recursive: true });
    writeFileSync(join(r.home, ".pi/agent/sessions/hist.jsonl"), '{"v":1}\n');
    writeFileSync(join(r.home, ".claude", "settings.json"), '{"x":1}');
    // the plants: FIFOs (no capability needed), a real unix socket file and a symlink to a decoy
    writeFileSync(join(root, "decoy-keep"), "DECOY-KEEP");
    symlinkSync(join(root, "decoy-keep"), join(r.home, ".claude", "link"));
    execFileSync("mkfifo", [join(r.home, ".claude", "x")]);
    execFileSync("mkfifo", [join(r.home, ".pi/agent/sessions", "x")]);
    const srv = createServer(() => {});
    await new Promise<void>((res) => srv.listen(join(r.home, ".claude", "sock"), () => res())); // keep it bound: Node's close unlinks the path
    try {
      const t0 = Date.now();
      const r2 = await ensureAgentHome(i, fs);
      assert.ok(r2.ok, "the refresh completes over the planted FIFOs/socket");
      assert.ok(Date.now() - t0 < 1000, "fast: nothing blocked");
      // the plants MOVED with the tree (rename, never opened), the legit content survived
      assert.equal(lstatSync(join(r2.home, ".claude/x")).isFIFO(), true, "the FIFO moved with the tree, never opened");
      assert.equal(lstatSync(join(r2.home, ".pi/agent/sessions/x")).isFIFO(), true, "the sessions FIFO moved with the tree");
      assert.equal(lstatSync(join(r2.home, ".claude/sock")).isSocket(), true, "the socket moved with the tree");
      assert.equal(lstatSync(join(r2.home, ".claude/link")).isSymbolicLink(), true, "the symlink moved, not followed");
      assert.equal(readlinkSync(join(r2.home, ".claude/link")), join(root, "decoy-keep"));
      assert.equal(readFileSync(join(r2.home, ".pi/agent/sessions/hist.jsonl"), "utf8"), '{"v":1}\n');
      assert.equal(readFileSync(join(r2.home, ".claude/settings.json"), "utf8"), '{"x":1}');
      // cleanup never follows the moved symlink either
      assert.equal(await removeAgentHome(i.dataDir, i.name, fs), "ok");
      assert.equal(readFileSync(join(root, "decoy-keep"), "utf8"), "DECOY-KEEP");
    } finally {
      await new Promise<void>((res) => srv.close(() => res()));
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix2 m1] the unshare fallback guards: an unvalidated name and a symlinked home
// never reach the podman unshare argv
test("T8fix2 m1: removeAgentHome refuses an unvalidated name outright, and a symlinked home never reaches the unshare argv", async () => {
  root = tmpDir("hw-t8f2m1b-");
  try {
    const unshare: string[][] = [];
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    const hooks = { audit: (event: string, fields: Record<string, string | number>) => { audits.push({ event, fields }); }, podmanUnshare: async (argv: string[]) => { unshare.push(argv); } };
    // '../..' would join-normalise to the dataDir's PARENT: never derived at all now
    assert.equal(await removeAgentHome(join(root, "dd"), "../..", fs, hooks), "failed", "an unvalidated name refuses outright: no path is ever derived");
    assert.equal(unshare.length, 0, "the unshare argv is never reached");
    assert.ok(!existsSync(join(root, "dd")), "nothing was created or touched outside");
    // a symlinked home with a failing rm: the audit fires, the fallback does NOT
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    rmSync(r.home, { recursive: true, force: true });
    symlinkSync(join(root, "decoy-home"), r.home); // a planted home symlink
    mkdirSync(join(root, "decoy-home"));
    const real = realFsAssets();
    const failing: FsAssets = {
      ...real,
      rm: async (p, o) => {
        if (p === r.home) throw new Error("EACCES"); // the rm fails on the symlink
        await real.rm(p, o);
      },
    };
    assert.equal(await removeAgentHome(i.dataDir, i.name, failing, hooks), "failed");
    assert.ok(audits.some((a) => a.event === "container_cleanup_failed"), "the audit fired");
    assert.equal(unshare.length, 0, "a symlinked home never reaches the unshare argv");
    assert.deepEqual(readdirSync(join(root, "decoy-home")), [], "the decoy is intact");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [T8-fix2 m2] a stuck aside (a subuid entry rm cannot remove) never bricks the session
test("T8fix2 m2: a stuck .old-<name>- aside is best-effort (audited + the unshare fallback) and the NEXT refresh still succeeds", async () => {
  root = tmpDir("hw-t8f2m2-");
  try {
    const i = assetsIn({ cleanup: { audit: undefined, podmanUnshare: undefined } });
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    const unshare: string[][] = [];
    i.cleanup = {
      audit: (event, fields) => { audits.push({ event, fields }); },
      podmanUnshare: async (argv) => { unshare.push(argv); },
    };
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    // the seam: every rm of an aside fails (a subuid entry), everything else works
    const real = realFsAssets();
    const stuck: FsAssets = {
      ...real,
      rm: async (p, o) => {
        if (p.includes(`.old-${i.name}-`)) throw new Error("EACCES: a foreign subuid entry"); // A3.3
        await real.rm(p, o);
      },
    };
    const r2 = await ensureAgentHome(i, stuck);
    assert.ok(r2.ok, "the swap SUCCEEDED: the aside removal is best-effort after it");
    assert.ok(audits.some((a) => a.event === "container_cleanup_failed" && a.fields.name === i.name), "the leftover aside is audited");
    assert.equal(unshare.length, 1, "the unshare fallback ran once, with the aside path");
    assert.ok(unshare[0][2].includes(`.old-${i.name}-`), "the argv targets the aside");
    // the NEXT refresh succeeds: the unique aside name never blocks the swap
    const r3 = await ensureAgentHome(i, stuck);
    assert.ok(r3.ok, "a stuck aside never bricks the session");
    assert.ok((await ensureAgentHome(i, fs)).ok, "and with the real fs the asides sweep away");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// the fs seam is injectable: the foreign-owner row above needs chown, everything else
// runs through realFsAssets - a fake seam variant pins the uid check itself.
test("T8: a fake fs seam with a foreign-uid stat refuses the token (the uid check runs through the seam)", async () => {
  root = tmpDir("hw-t8-seam-");
  try {
    const i = assetsIn();
    const real = realFsAssets();
    const fake: FsAssets = {
      ...real,
      readPrivate: async (p, maxBytes, o) => {
        if (p === i.creds.claudeTokenFile) return { ok: false, reason: "foreign owner" }; // the fd/fstat uid check, faked
        return real.readPrivate(p, maxBytes, o);
      },
    };
    const r = await ensureAgentHome(i, fake);
    assert.ok(r.ok && r.token === false);
    assert.equal(readFileSync(r.envFile, "utf8"), "");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// --- [lc40] T4: the team profile (settings packages, persona copy, the herdr-team symlink) ---

const mkPersonas = (agent: string): void => {
  mkdirSync(join(agent, "agents"), { recursive: true });
  chmodSync(join(agent, "agents"), 0o755); // [secrev m1] the source dir must not be group/world-writable: this env's umask 002 leaves a fresh mkdir 0775 (the owner's real dir is 0755)
  writeFileSync(join(agent, "agents", "backend-developer.md"), "backend-persona-src\n", { mode: 0o600 });
  writeFileSync(join(agent, "agents", "reviewer.md"), "reviewer-persona-src\n", { mode: 0o600 });
};

test("[lc40] T4: the SOLO home is unchanged by the profile split: no agents dir, no herdr-team symlink, packages = [bridge, ollama]", async () => {
  root = tmpDir("hw-t4-solo-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    assert.ok(!existsSync(join(r.home, ".pi", "agent", "agents")), "no personas for a solo home");
    assert.ok(!existsSync(join(r.home, ".pi", "agent", "bin", "herdr-team")), "no herdr-team symlink for a solo home");
    assert.deepEqual(JSON.parse(readFileSync(join(r.home, ".pi", "agent", "settings.json"), "utf8")).packages, ["/opt/hw/bridge/node_modules/pi-claude-bridge", "/opt/hw/bridge/node_modules/pi-ollama-cloud"], "the exact two solo strings");
    assert.equal(JSON.parse(readFileSync(join(r.home, ".pi", "agent", "settings.json"), "utf8")).radiusIntroShown, true, "[PI191] solo home: the Radius intro is marked shown");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[lc40] T4: the TEAM home - packages [bridge, ollama, intercom], the persona copy with every decoy skipped, the herdr-team symlink byte-exact, sessions/.claude kept", async () => {
  root = tmpDir("hw-t4-team-");
  try {
    const i = assetsIn({ team: true });
    mkPersonas(i.creds.piAgentFrom);
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const settings = JSON.parse(readFileSync(join(r.home, ".pi", "agent", "settings.json"), "utf8"));
    assert.deepEqual(settings.packages, ["/opt/hw/bridge/node_modules/pi-claude-bridge", "/opt/hw/bridge/node_modules/pi-ollama-cloud", "/opt/hw/bridge/node_modules/pi-intercom"], "intercom LAST");
    assert.equal(settings.radiusIntroShown, true, "[PI191] team home: the Radius intro is marked shown");
    assert.equal(readFileSync(join(r.home, ".pi", "agent", "agents", "backend-developer.md"), "utf8"), "backend-persona-src\n", "the persona is copied");
    assert.equal(readFileSync(join(r.home, ".pi", "agent", "agents", "reviewer.md"), "utf8"), "reviewer-persona-src\n");
    assert.equal(readlinkSync(join(r.home, ".pi", "agent", "bin", "herdr-team")), "/opt/hw/team/herdr-team-full.sh", "the byte-exact target");
    // a refresh drops an agent-edited persona (rebuilt from the source)
    writeFileSync(join(r.home, ".pi", "agent", "agents", "backend-developer.md"), "TAMPERED-BY-AGENT\n");
    mkdirSync(join(r.home, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(r.home, ".pi", "agent", "sessions", "hist.jsonl"), '{"v":1}\n');
    writeFileSync(join(r.home, ".claude", "settings.json"), '{"x":1}');
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "agents", "backend-developer.md"), "utf8"), "backend-persona-src\n", "rebuilt from the source");
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "sessions", "hist.jsonl"), "utf8"), '{"v":1}\n', "sessions kept");
    assert.equal(readFileSync(join(r2.home, ".claude", "settings.json"), "utf8"), '{"x":1}', ".claude kept");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[lc40] T4: the persona copy skips every decoy - name regex, a symlink, a FIFO, a group-writable file, a foreign-uid file, 65 KiB, the 33rd file", async () => {
  root = tmpDir("hw-t4-decoys-");
  try {
    const i = assetsIn({ team: true });
    const agents = join(i.creds.piAgentFrom, "agents");
    mkdirSync(agents, { recursive: true });
    chmodSync(agents, 0o755); // [secrev m1] a compliant source dir (the umask would leave it 0775)
    const ok = (n: string): void => writeFileSync(join(agents, n), `persona ${n}\n`, { mode: 0o600 });
    ok("a.md"); // 1 valid
    ok("B-2_3.x-y.md"); // the full charset
    // the decoys
    writeFileSync(join(agents, "-bad.md"), "x\n", { mode: 0o600 }); // does not start [A-Za-z0-9]
    writeFileSync(join(agents, "bad name.md"), "x\n", { mode: 0o600 }); // a space
    writeFileSync(join(agents, `${"a".repeat(42)}.md`), "x\n", { mode: 0o600 }); // a 42-char stem: the regex allows at most 1 + 40
    writeFileSync(join(agents, "notes.txt"), "x\n", { mode: 0o600 }); // not .md
    writeFileSync(join(agents, "link-target.md"), "link-target persona\n", { mode: 0o600 }); // the symlink's target: a VALID persona in its own right
    symlinkSync(join(agents, "link-target.md"), join(agents, "symlink.md")); // a symlink: skipped even though valid-shaped
    execFileSync("mkfifo", [join(agents, "fifo.md")]);
    writeFileSync(join(agents, "groupw.md"), "x\n", { mode: 0o600 });
    chmodSync(join(agents, "groupw.md"), 0o660); // group-writable (chmod: the umask would eat the write bits)
    writeFileSync(join(agents, "worldw.md"), "x\n", { mode: 0o600 });
    chmodSync(join(agents, "worldw.md"), 0o602); // world-writable
    writeFileSync(join(agents, "big.md"), "x".repeat(65 * 1024), { mode: 0o600 }); // 65 KiB
    writeFileSync(join(agents, "foreign.md"), "x\n", { mode: 0o600 });
    for (let n = 1; n <= 33; n++) ok(`z${String(n).padStart(3, "0")}.md`); // 33 more valid: the 33rd is skipped
    const foreignFs: FsAssets = { ...fs, lstat: async (p: string) => { const st = await fs.lstat(p); return p === join(agents, "foreign.md") ? { ...st, uid: 424242 } : st; } };
    const r = await ensureAgentHome(i, foreignFs);
    assert.ok(r.ok, "the team home builds over the decoys");
    const copied = readdirSync(join(r.home, ".pi", "agent", "agents")).sort();
    const expect = ["B-2_3.x-y.md", "a.md", "link-target.md", ...Array.from({ length: 29 }, (_, k) => `z${String(k + 1).padStart(3, "0")}.md`)].sort();
    assert.deepEqual(copied, expect, `exactly the valid personas, at most 32 (three singles + z001..z029 = 32): ${copied.join(",")}`);
    assert.ok(!copied.includes("z030.md") && !copied.includes("z033.md"), "the 33rd+ is skipped");
    for (const bad of ["-bad.md", "bad name.md", `${"a".repeat(42)}.md`, "notes.txt", "symlink.md", "fifo.md", "groupw.md", "worldw.md", "big.md", "foreign.md"]) {
      assert.ok(!copied.includes(bad), `${bad} is skipped`);
    }
    // a group-writable SOURCE file that was copied must not arrive group-writable in the home
    assert.equal(statSync(join(r.home, ".pi", "agent", "agents", "a.md")).mode & 0o022, 0, "no group/world write on the copies");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[lc40] T4: a TEAM home with zero valid personas fails closed (decision 6): a missing or symlinked agents/ source refuses, nothing is created", async () => {
  root = tmpDir("hw-t4-zero-");
  try {
    const i = assetsIn({ team: true });
    // missing agents/ dir
    assert.deepEqual(await ensureAgentHome(i, fs), { ok: false }, "a missing source = zero personas = refused");
    assert.ok(!existsSync(join(i.dataDir, "container-agents", i.name)), "nothing created");
    assert.ok(!existsSync(join(i.dataDir, "container-env", `${i.name}.env`)), "no env file either");
    // a symlinked agents/ dir = zero personas
    const i2 = assetsIn({ team: true });
    const real = join(i2.creds.piAgentFrom, "agents-real");
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, "x.md"), "x\n", { mode: 0o600 });
    symlinkSync(real, join(i2.creds.piAgentFrom, "agents"));
    assert.deepEqual(await ensureAgentHome(i2, fs), { ok: false }, "a symlinked source dir is zero personas (never followed)");
    assert.ok(!existsSync(join(i2.dataDir, "container-agents", i2.name)), "nothing created");
    // a decoy file INSIDE agents/ only: still zero valid personas
    const i3 = assetsIn({ team: true });
    const agents3 = join(i3.creds.piAgentFrom, "agents");
    mkdirSync(agents3, { recursive: true });
    chmodSync(agents3, 0o755);
    writeFileSync(join(agents3, "not-md.txt"), "x\n", { mode: 0o600 });
    assert.deepEqual(await ensureAgentHome(i3, fs), { ok: false }, "one decoy file = zero valid personas = refused");
    // and a solo home with NO agents dir at all still builds (the profile split)
    const i4 = assetsIn();
    const r4 = await ensureAgentHome(i4, fs);
    assert.ok(r4.ok, "solo: the agents dir is not even consulted");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// --- [lc40] secrev final m1: the persona copy is fd-based; the SOURCE DIR is checked ---

test("[secrev m1] a group/world-writable or foreign-uid <piAgentFrom>/agents dir = zero personas: {ok:false}, nothing created", async () => {
  root = tmpDir("hw-t4m1-dir-");
  try {
    const mk = (mode: number): AssetsIn => {
      const i = assetsIn({ team: true, name: `s-dirmode-${mode.toString(8)}` }); // distinct names: the control's artifacts must not trip the "nothing created" rows
      mkPersonas(i.creds.piAgentFrom);
      chmodSync(join(i.creds.piAgentFrom, "agents"), mode); // AFTER the mkdir: the umask would eat the bits on write
      return i;
    };
    // a healthy 0700 dir builds (the control)
    const okI = mk(0o700);
    const r0 = await ensureAgentHome(okI, fs);
    assert.ok(r0.ok, "the control: a 0700 agents dir builds");
    // group-writable and world-writable dirs refuse
    for (const mode of [0o770, 0o775, 0o702]) {
      const i = mk(mode);
      assert.deepEqual(await ensureAgentHome(i, fs), { ok: false }, `mode 0${mode.toString(8)}: refused`);
      assert.ok(!existsSync(join(i.dataDir, "container-agents", i.name)), "nothing created");
      assert.ok(!existsSync(join(i.dataDir, "container-env", `${i.name}.env`)), "no env file either");
    }
    // a foreign-uid dir (via the injected fs: the lstat answers another uid)
    const i2 = assetsIn({ team: true, name: "s-diruid" });
    mkPersonas(i2.creds.piAgentFrom);
    const agentsDir = join(i2.creds.piAgentFrom, "agents");
    const foreignFs: FsAssets = { ...fs, lstat: async (p: string) => { const st = await fs.lstat(p); return p === agentsDir ? { ...st, uid: 424242 } : st; } };
    assert.deepEqual(await ensureAgentHome(i2, foreignFs), { ok: false }, "a foreign-uid agents dir: refused");
    assert.ok(!existsSync(join(i2.dataDir, "container-agents", i2.name)), "nothing created");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[secrev m1] a persona SWAPPED for a symlink after the dirent scan is skipped (the fd-based read refuses): the target's bytes never land in the home", async () => {
  root = tmpDir("hw-t4m1-swap-");
  try {
    const i = assetsIn({ team: true });
    mkPersonas(i.creds.piAgentFrom);
    // the SECRET the swap would leak
    writeFileSync(join(root, "the-secret"), "TOP-SECRET-CONTENT\n", { mode: 0o600 });
    // the fs whose readPrivate refuses ONE file (the scan sees a healthy regular file, the
    // fd-based read catches the swap: O_NOFOLLOW sees a symlink / a foreign inode)
    const swapped = join(i.creds.piAgentFrom, "agents", "backend-developer.md");
    const swapFs: FsAssets = {
      ...fs,
      readPrivate: async (p: string, maxBytes: number, o?: { requireMode?: number }) =>
        p === swapped ? { ok: false as const, reason: "nofollow" } : fs.readPrivate(p, maxBytes, o),
    };
    const r = await ensureAgentHome(i, swapFs);
    assert.ok(r.ok, "the team home still builds (the swapped file is SKIPPED, not a wedge)");
    const copied = readdirSync(join(r.home, ".pi", "agent", "agents")).sort();
    assert.deepEqual(copied, ["reviewer.md"], "only the healthy persona is copied");
    // and the leak probe: the secret's bytes appear NOWHERE in the home
    for (const f of walk(r.home)) {
      assert.ok(!readFileSync(f, "utf8").includes("TOP-SECRET-CONTENT"), `${f} never carries the target's bytes`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// --- [af1 A3-1] the kept trees are MOVED (rename), never copied or read by the host ---

test("[af1 A3-1] a kept tree with 5000 small files survives a rebuild (no 4096-file limit)", { timeout: 30_000 }, async () => {
  root = tmpDir("hw-af1-count-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const sessions = join(r.home, ".pi", "agent", "sessions");
    mkdirSync(sessions, { recursive: true });
    for (let n = 0; n < 5000; n++) writeFileSync(join(sessions, `s${n}.jsonl`), `{"n":${n}}\n`);
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok, "over 4096 kept files must not fail the start");
    assert.equal(readdirSync(join(r2.home, ".pi", "agent", "sessions")).length, 5000);
    assert.equal(readFileSync(join(r2.home, ".pi", "agent", "sessions", "s4999.jsonl"), "utf8"), '{"n":4999}\n');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 A3-1] a kept tree over 64 MiB survives a rebuild by rename (no size limit, no copy)", { timeout: 30_000 }, async () => {
  root = tmpDir("hw-af1-big-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const big = join(r.home, ".claude", "big.bin");
    writeFileSync(big, "", { mode: 0o600 });
    truncateSync(big, 70 * 1024 * 1024); // sparse: 70 MiB, no real disk blocks
    writeFileSync(join(r.home, ".claude", "settings.json"), '{"x":1}');
    const ino = lstatSync(big).ino;
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    const keptBig = join(r2.home, ".claude", "big.bin");
    assert.ok(existsSync(keptBig), "the >64 MiB file is kept");
    assert.equal(statSync(keptBig).size, 70 * 1024 * 1024);
    assert.equal(lstatSync(keptBig).ino, ino, "moved by rename, not copied");
    assert.equal(readFileSync(join(r2.home, ".claude", "settings.json"), "utf8"), '{"x":1}');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 A3-1] a failed kept-tree move keeps the old home aside, audits a fixed reason with the name, never removes it, and still starts", async () => {
  root = tmpDir("hw-af1-movefail-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    mkdirSync(join(r.home, ".pi/agent/sessions"), { recursive: true });
    writeFileSync(join(r.home, ".pi/agent/sessions/a.jsonl"), "A");
    mkdirSync(join(r.home, ".claude"), { recursive: true });
    writeFileSync(join(r.home, ".claude", "b.json"), "B");
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    const unshare: string[][] = [];
    i.cleanup = {
      audit: (event, fields) => { audits.push({ event, fields }); },
      podmanUnshare: async (argv) => { unshare.push(argv); },
    };
    const real = realFsAssets();
    const failing: FsAssets = {
      ...real,
      rename: async (a, b) => {
        if (a.includes(`/.old-${i.name}-`) && a.endsWith(".claude")) throw new Error("EACCES: a foreign subuid dir");
        await real.rename(a, b);
      },
    };
    const r2 = await ensureAgentHome(i, failing);
    assert.ok(r2.ok, "a move failure still starts");
    assert.ok(audits.some((a) => a.event === "container_home_move_failed" && a.fields.name === i.name), "a fixed reason with the session name is audited");
    assert.equal(unshare.length, 0, "the kept aside is never handed to podman unshare for removal");
    const agentsDir = join(i.dataDir, "container-agents");
    const asides = readdirSync(agentsDir).filter((n) => n.startsWith(`.old-${i.name}-`));
    assert.equal(asides.length, 1, "the old home is kept aside");
    assert.equal(readFileSync(join(agentsDir, asides[0]!, ".claude", "b.json"), "utf8"), "B", "the un-moved tree is still in the aside");
    assert.equal(readFileSync(join(r2.home, ".pi/agent/sessions/a.jsonl"), "utf8"), "A", "the tree that did move is in the new home");
    // a later refresh with the real fs must NOT remove the kept aside
    const r3 = await ensureAgentHome(i, real);
    assert.ok(r3.ok);
    assert.ok(existsSync(join(agentsDir, asides[0]!, ".claude", "b.json")), "the kept aside survives later starts");
    assert.ok(!audits.some((a) => a.event === "container_cleanup_failed"), "no cleanup tried to delete the kept aside");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 P2-1] a failed home swap puts the aside back instead of leaving an empty home", async () => {
  root = tmpDir("hw-af1-swapfail-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    mkdirSync(join(r.home, ".pi/agent/sessions"), { recursive: true });
    writeFileSync(join(r.home, ".pi/agent/sessions/a.jsonl"), "A");
    writeFileSync(join(r.home, ".claude", "b.json"), "B");
    const real = realFsAssets();
    let failed = false;
    const broken: FsAssets = {
      ...real,
      rename: async (a, b) => {
        if (!failed && b === agentHomeDir(i.dataDir, i.name) && a.includes(`/.new-${i.name}`)) { failed = true; throw new Error("EIO"); }
        await real.rename(a, b);
      },
    };
    const r2 = await ensureAgentHome(i, broken);
    assert.equal(r2.ok, false, "the failed swap reports failure");
    const agentsDir = join(i.dataDir, "container-agents");
    assert.equal(existsSync(join(agentsDir, `.new-${i.name}`)), false, "the temp dir is removed");
    assert.equal(readdirSync(agentsDir).filter((n) => n.startsWith(`.old-${i.name}-`)).length, 0, "the aside was renamed back");
    assert.equal(readFileSync(join(r.home, ".pi/agent/sessions/a.jsonl"), "utf8"), "A", "the old home is home again");
    assert.equal(readFileSync(join(r.home, ".claude", "b.json"), "utf8"), "B");
    const r3 = await ensureAgentHome(i, real);
    assert.ok(r3.ok);
    assert.equal(readFileSync(join(r3.home, ".pi/agent/sessions/a.jsonl"), "utf8"), "A", "the next start keeps the history");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 P2-1] the start sweep audits a kept aside it skips (fixed reason + session name) and ignores another session's prefix", async () => {
  root = tmpDir("hw-af1-sweepaudit-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    i.cleanup = { audit: (event, fields) => { audits.push({ event, fields }); } };
    const agentsDir = join(i.dataDir, "container-agents");
    const aside = join(agentsDir, `.old-${i.name}-1234-abc9`);
    mkdirSync(join(aside, ".claude"), { recursive: true });
    writeFileSync(join(aside, ".claude", "keep"), "KEEP");
    const otherName = `${i.name}-b`;
    const otherAside = join(agentsDir, `.old-${otherName}-1234-abc9`);
    mkdirSync(join(otherAside, ".claude"), { recursive: true });
    writeFileSync(join(otherAside, ".claude", "keep"), "OTHER");
    const r2 = await ensureAgentHome(i, fs);
    assert.ok(r2.ok);
    assert.equal(audits.filter((a) => a.event === "container_home_move_failed" && a.fields.name === i.name).length, 1, "the kept aside is audited once with the name");
    assert.equal(audits.some((a) => a.fields.name === otherName), false, "another session's aside is not blamed on this session");
    assert.equal(readFileSync(join(aside, ".claude/keep"), "utf8"), "KEEP", "the kept aside is still there");
    assert.equal(readFileSync(join(otherAside, ".claude/keep"), "utf8"), "OTHER", "the other session's aside is untouched");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 P2-2] removeAgentHome removes this session's exact .old-<name>-* asides (no bare prefix, no-follow), never another session's", async () => {
  root = tmpDir("hw-af1-rmasides-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const agentsDir = join(i.dataDir, "container-agents");
    const mkAside = (n: string, text: string): string => {
      const p = join(agentsDir, n);
      mkdirSync(join(p, ".claude"), { recursive: true });
      writeFileSync(join(p, ".claude", "keep"), text);
      return p;
    };
    const own1 = mkAside(`.old-${i.name}-1234-abc9`, "1");
    const own2 = mkAside(`.old-${i.name}-99-0`, "2");
    const wrongUpper = mkAside(`.old-${i.name}-123-ABC`, "upper");
    const wrongShape = mkAside(`.old-${i.name}-x`, "short");
    const otherName = `${i.name}-b`;
    const otherAside = mkAside(`.old-${otherName}-1234-abc9`, "other");
    const decoy = join(root, "decoy-aside");
    mkdirSync(decoy);
    writeFileSync(join(decoy, "MARK"), "DECOY");
    const linkAside = join(agentsDir, `.old-${i.name}-555-def`);
    symlinkSync(decoy, linkAside);
    assert.equal(await removeAgentHome(i.dataDir, i.name, fs), "ok");
    assert.equal(existsSync(own1), false, "own aside 1 removed");
    assert.equal(existsSync(own2), false, "own aside 2 removed");
    assert.equal(existsSync(wrongUpper), true, "an aside not matching [0-9a-z]+ is left alone");
    assert.equal(existsSync(wrongShape), true, "a malformed aside is left alone");
    assert.equal(existsSync(otherAside), true, "session a-b's aside survives session a's Delete (no prefix match)");
    assert.equal(existsSync(linkAside), false, "the symlink aside is unlinked");
    assert.equal(readFileSync(join(decoy, "MARK"), "utf8"), "DECOY", "the symlink target is never followed");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1 P2-2] a failing aside removal returns 'failed', audits, and runs the unshare fallback only for a real aside dir", async () => {
  root = tmpDir("hw-af1-rmasidefail-");
  try {
    const i = assetsIn();
    const r = await ensureAgentHome(i, fs);
    assert.ok(r.ok);
    const agentsDir = join(i.dataDir, "container-agents");
    const aside = join(agentsDir, `.old-${i.name}-1234-abc9`);
    mkdirSync(join(aside, ".claude"), { recursive: true });
    writeFileSync(join(aside, ".claude", "keep"), "KEEP");
    const decoy = join(root, "decoy-aside2");
    mkdirSync(decoy);
    writeFileSync(join(decoy, "MARK"), "DECOY");
    const linkAside = join(agentsDir, `.old-${i.name}-555-def`);
    symlinkSync(decoy, linkAside);
    const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
    const unshare: string[][] = [];
    const real = realFsAssets();
    const failing: FsAssets = {
      ...real,
      rm: async (p, o) => {
        if (p === aside || p === linkAside) throw new Error("EACCES: foreign subuid entry");
        await real.rm(p, o);
      },
    };
    const status = await removeAgentHome(i.dataDir, i.name, failing, {
      audit: (event, fields) => { audits.push({ event, fields }); },
      podmanUnshare: async (argv) => { unshare.push(argv); },
    });
    assert.equal(status, "failed", "a leftover aside is never silent");
    assert.ok(audits.some((a) => a.event === "container_cleanup_failed" && a.fields.name === i.name), "audited");
    assert.deepEqual(unshare, [["rm", "-rf", aside]], "only the real aside dir reaches the unshare argv");
    assert.equal(readFileSync(join(decoy, "MARK"), "utf8"), "DECOY", "the symlink target is intact");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
