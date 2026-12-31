// tests create directories with the default mode: pin a restrictive umask so the
// walk checks (mode & 0o022) see plain 0755 directories regardless of the environment
process.umask(0o022);
import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openArchive, sealArchive } from "./format.ts";
import { collectState } from "./collect.ts";
import { STATE_FILE_BASES } from "./paths.ts";
import { BackupError } from "./format.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-collect-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const PASS = Buffer.from("recognisable-passphrase-abc123");
const BG = "0123456789abcdef";
const CONFIG_DIR = (home: string): string => join(home, ".config", "herdr-webui");
const DATA_ROOT = (home: string): string => join(home, ".local", "share", "herdr-webui");

// A temp home with a minimal valid config (everything defaulted) plus extra config keys.
const makeHome = (extra: Record<string, unknown> = {}): { home: string; configPath: string } => {
  const home = tmp();
  mkdirSync(CONFIG_DIR(home), { recursive: true });
  const configPath = join(CONFIG_DIR(home), "config.json");
  writeFileSync(configPath, JSON.stringify({ ...extra }));
  return { home, configPath };
};

// The data tree with one valid file per directory.
const writeData = (home: string): void => {
  const r = DATA_ROOT(home);
  mkdirSync(join(r, "ideas"), { recursive: true });
  mkdirSync(join(r, "activity"), { recursive: true });
  mkdirSync(join(r, "backgrounds"), { recursive: true });
  writeFileSync(join(r, "ideas", "alpha.jsonl"), "idea one\n");
  writeFileSync(join(r, "activity", "events.jsonl"), "event one\n");
  writeFileSync(join(r, "backgrounds", `${BG}.jpg`), Buffer.from([0xff, 0xd8, 0xff]));
};

const nameOf = (p: { files: { name: string }[] }): string[] => p.files.map((f) => f.name);
const dataOf = (p: { files: { name: string; data: Buffer }[] }, name: string): Buffer | undefined => p.files.find((f) => f.name === name)?.data;

test("collects config, settings, ideas, activity, backgrounds", () => {
  const { home, configPath } = makeHome();
  writeData(home);
  writeFileSync(join(CONFIG_DIR(home), "settings.json"), "{}");
  const p = collectState({ configPath, home, noSecrets: false });
  for (const n of ["config/config.json", "config/settings.json", "data/ideas/alpha.jsonl", "data/activity/events.jsonl", `data/backgrounds/${BG}.jpg`]) {
    assert.ok(nameOf(p).includes(n), n);
  }
  assert.equal(dataOf(p, "data/ideas/alpha.jsonl")?.toString(), "idea one\n");
  assert.equal(dataOf(p, "data/activity/events.jsonl")?.toString(), "event one\n");
  const cls = (n: string): string | undefined => p.files.find((f) => f.name === n)?.cls;
  assert.equal(cls("config/config.json"), "config");
  assert.equal(cls("config/settings.json"), "config");
  assert.equal(cls("data/ideas/alpha.jsonl"), "data");
  assert.equal(cls(`data/backgrounds/${BG}.jpg`), "data");
});

test("identity and key files are included by default, byte-equal; an absent push.json is listed in omitted as absent", () => {
  const { home, configPath } = makeHome();
  writeFileSync(join(CONFIG_DIR(home), "token.hash"), "tok");
  writeFileSync(join(CONFIG_DIR(home), "vapid.json"), '{"k":"v"}');
  const keyPath = join(home, "keys", "ollama.key");
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, "KEY-1");
  chmodSync(keyPath, 0o600);
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: keyPath }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(dataOf(p, "config/token.hash")?.toString(), "tok");
  assert.equal(dataOf(p, "config/vapid.json")?.toString(), '{"k":"v"}');
  assert.equal(dataOf(p, "key/ollamaKeyFile")?.equals(Buffer.from("KEY-1")), true);
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "config/push.json"), { name: "config/push.json", reason: "absent" });
});

test("noSecrets leaves out token.hash, vapid.json, push.json, key/* and keydir/* and lists them in omitted", () => {
  const { home, configPath } = makeHome();
  writeFileSync(join(CONFIG_DIR(home), "token.hash"), "tok");
  writeFileSync(join(CONFIG_DIR(home), "vapid.json"), '{"k":"v"}');
  writeFileSync(join(CONFIG_DIR(home), "push.json"), '{"s":1}');
  const keyPath = join(home, "keys", "radius.key");
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, "R-KEY");
  mkdirSync(join(CONFIG_DIR(home), "container-keys"), { recursive: true });
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key"), "SIGN");
  writeFileSync(configPath, JSON.stringify({ radiusKeyFile: keyPath }));
  const p = collectState({ configPath, home, noSecrets: true });
  for (const n of ["config/token.hash", "config/vapid.json", "config/push.json", "key/radiusKeyFile"]) {
    assert.equal(nameOf(p).includes(n), false, `${n} must not be collected`);
    assert.ok(p.manifest.omitted.some((o) => o.name === n && o.reason === "left out by --no-secrets"), n);
  }
  // ONE keydir entry for the existing key directory
  assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
  assert.equal(p.manifest.omitted.filter((o) => o.name === "keydir/*" && o.reason === "left out by --no-secrets").length, 1);
  assert.equal(p.manifest.withSecrets, false);
});

test("a symlinked key file is omitted and listed, its target never read", () => {
  const { home, configPath } = makeHome();
  const realKey = join(home, "keys", "real.key");
  mkdirSync(dirname(realKey), { recursive: true });
  writeFileSync(realKey, "SECRET-KEY-CONTENT");
  const link = join(home, "keys", "link.key");
  symlinkSync(realKey, link);
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: link }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(nameOf(p).includes("key/ollamaKeyFile"), false);
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "key/ollamaKeyFile"), { name: "key/ollamaKeyFile", reason: "not a regular file" });
  for (const f of p.files) assert.ok(!f.data.toString("latin1").includes("SECRET-KEY-CONTENT"), "the symlink target was read");
});

test("a key file outside the home or with a .. path is omitted with copy it by hand", () => {
  const { home, configPath } = makeHome();
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: "/opt/secrets/ollama.key", radiusKeyFile: `${home}/x/../r.key` }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "key/ollamaKeyFile"), { name: "key/ollamaKeyFile", reason: "outside the home; copy it by hand" });
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "key/radiusKeyFile"), { name: "key/radiusKeyFile", reason: "path is not normalised; copy it by hand" });
  assert.equal(nameOf(p).some((n) => n.startsWith("key/")), false);
});

test("two keys naming one path stop with BackupError naming both keys", () => {
  const { home, configPath } = makeHome();
  const keyPath = join(home, "keys", "shared.key");
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, "K");
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: keyPath, radiusKeyFile: keyPath }));
  assert.throws(
    () => collectState({ configPath, home, noSecrets: false }),
    (err: unknown) => err instanceof BackupError && /ollamaKeyFile and radiusKeyFile name the same file/.test(err.message),
  );
});

test("a key path equal to an allowlisted state file stops with BackupError", () => {
  {
    const { home, configPath } = makeHome();
    writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(CONFIG_DIR(home), "token.hash") }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "ollamaKeyFile names a state file",
    );
  }
  {
    const { home, configPath } = makeHome();
    writeFileSync(configPath, JSON.stringify({ radiusKeyFile: join(DATA_ROOT(home), "activity", "events.jsonl") }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "radiusKeyFile names a state file",
    );
  }
});

test("a non-default container keyDir inside the home is collected as keydir/*, one outside the home is omitted as keydir/*", () => {
  {
    const { home, configPath } = makeHome();
    const keyDir = join(CONFIG_DIR(home), "mykeys");
    mkdirSync(keyDir, { recursive: true });
    writeFileSync(join(keyDir, "sign.key"), "SIGN1");
    writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.equal(dataOf(p, "keydir/sign.key")?.toString(), "SIGN1");
  }
  {
    const { home, configPath } = makeHome();
    const outside = join(tmp(), "outside-keys"); // the directory must EXIST so "copy it by hand" is a real case
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "sign.key"), "SIGN");
    writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: outside } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
    assert.deepEqual(p.manifest.omitted.find((o) => o.name === "keydir/*"), { name: "keydir/*", reason: "outside the home; copy it by hand" });
  }
});

test("container-claude-token, install.json, session-backends.json, uploads, container-assets and the Claude credentials file never appear", () => {
  const { home, configPath } = makeHome();
  writeFileSync(configPath, JSON.stringify({ claudeCredentialsFile: join(home, ".claude", ".credentials.json") }));
  writeFileSync(join(CONFIG_DIR(home), "container-claude-token"), "claude-secret");
  writeFileSync(join(CONFIG_DIR(home), "install.json"), "{}");
  mkdirSync(DATA_ROOT(home), { recursive: true });
  writeFileSync(join(DATA_ROOT(home), "session-backends.json"), "{}");
  mkdirSync(join(DATA_ROOT(home), "uploads"), { recursive: true });
  writeFileSync(join(DATA_ROOT(home), "uploads", "x.jsonl"), "upload");
  mkdirSync(join(DATA_ROOT(home), "container-assets"), { recursive: true });
  writeFileSync(join(DATA_ROOT(home), "container-assets", "a"), "asset");
  mkdirSync(join(home, ".cache", "herdr-webui"), { recursive: true });
  writeFileSync(join(home, ".cache", "herdr-webui", "claude-usage.json"), "{}");
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", ".credentials.json"), "{}");
  const p = collectState({ configPath, home, noSecrets: false });
  const forbidden = ["container-claude-token", "config/install.json", "data/session-backends.json", "uploads", "container-assets", "claude-usage.json", ".credentials.json"];
  for (const f of [...p.files.map((f) => f.name), ...p.manifest.omitted.map((o) => o.name)]) {
    for (const bad of forbidden) assert.ok(!f.includes(bad), `${f} mentions ${bad}`);
  }
});

test("an invalid config.json (unknown key) stops with BackupError", () => {
  const { home, configPath } = makeHome({ bogus: 1 });
  assert.throws(
    () => collectState({ configPath, home, noSecrets: false }),
    (err: unknown) => err instanceof BackupError && err.message.startsWith("config.json is invalid:"),
  );
});

test("a bare install (config.json + token.hash only) yields a valid payload that sealArchive/openArchive round-trip", () => {
  const { home, configPath } = makeHome();
  writeFileSync(join(CONFIG_DIR(home), "token.hash"), "tok");
  const p = collectState({ configPath, home, noSecrets: false });
  const back = openArchive(sealArchive(p, PASS), PASS);
  assert.deepEqual(back.files.map((f) => f.name).sort(), ["config/config.json", "config/token.hash"]);
  assert.equal(back.files.find((f) => f.name === "config/token.hash")?.data.toString(), "tok");
});

test("manifest holds home, homeReal (a symlinked temp home gives its realpath), configDir, withSecrets and now()", () => {
  const real = tmp();
  const home = join(tmp(), "linked-home");
  symlinkSync(real, home);
  mkdirSync(CONFIG_DIR(home), { recursive: true });
  const configPath = join(CONFIG_DIR(home), "config.json");
  writeFileSync(configPath, "{}");
  const p = collectState({ configPath, home, noSecrets: false, now: () => new Date(12345) });
  assert.equal(p.manifest.home, home);
  assert.equal(p.manifest.homeReal, real);
  assert.equal(p.manifest.configDir, dirname(configPath));
  assert.equal(p.manifest.withSecrets, true);
  assert.equal(p.manifest.createdAt, "1970-01-01T00:00:12.345Z");
  assert.equal(p.manifest.version, 1);
  assert.equal(p.manifest.tool, "herdr-webui backup 1");
  const q = collectState({ configPath, home, noSecrets: true });
  assert.equal(q.manifest.withSecrets, false);
});

test("files not matching the allowlist in the ideas and backgrounds directories are ignored", () => {
  const { home, configPath } = makeHome();
  const r = DATA_ROOT(home);
  mkdirSync(join(r, "ideas"), { recursive: true });
  mkdirSync(join(r, "backgrounds"), { recursive: true });
  writeFileSync(join(r, "ideas", "alpha.jsonl"), "idea one\n");
  writeFileSync(join(r, "ideas", "b.tmp"), "temp");
  writeFileSync(join(r, "ideas", "a..b.jsonl"), "dots");
  writeFileSync(join(r, "ideas", "-lead.jsonl"), "lead");
  writeFileSync(join(r, "backgrounds", "123456789abcde.jpg"), "15hex"); // 15 hex
  writeFileSync(join(r, "backgrounds", "zz.jpg"), "nothex");
  const p = collectState({ configPath, home, noSecrets: false });
  assert.ok(nameOf(p).includes("data/ideas/alpha.jsonl"));
  for (const bad of ["b.tmp", "a..b.jsonl", "-lead.jsonl", "123456789abcde.jpg", "zz.jpg"]) {
    assert.equal(nameOf(p).some((n) => n.includes(bad)), false, bad);
    assert.equal(p.manifest.omitted.some((o) => o.name.includes(bad)), false, `${bad} must be silently ignored`);
  }
});

test("a keyDir that is or contains a state root stops with BackupError", () => {
  const variants: [string, (home: string) => Record<string, unknown>][] = [
    ["equalConfigDir", (home) => ({ containers: { credentials: { keyDir: CONFIG_DIR(home) } } })], // keyDir = configDir
    ["ancestor", (home) => ({ containers: { credentials: { keyDir: home } } })], // ancestor of both roots
    ["insideDataRoot", (home) => ({ containers: { credentials: { keyDir: join(DATA_ROOT(home), "sub", "keys") } } })], // inside dataRoot
  ];
  for (const [label, build] of variants) {
    const { home, configPath } = makeHome();
    writeFileSync(configPath, JSON.stringify(build(home)));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "containers.credentials.keyDir names a state directory",
      label,
    );
  }
});

test("a claudeTokenFile inside the keyDir is never collected as keydir/*", () => {
  const { home, configPath } = makeHome();
  const keyDir = join(home, "kd"); // outside configDir, inside home
  mkdirSync(keyDir, { recursive: true });
  writeFileSync(join(keyDir, "container-claude-token"), "CLAUDE-TOKEN");
  writeFileSync(join(keyDir, "ok.key"), "K");
  writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir, claudeTokenFile: join(keyDir, "container-claude-token") } } }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.ok(nameOf(p).includes("keydir/ok.key"), "the plain key file is collected");
  assert.equal(nameOf(p).includes("keydir/container-claude-token"), false);
  assert.equal(p.manifest.omitted.some((o) => o.name === "keydir/container-claude-token"), false);
  for (const f of p.files) assert.ok(!f.data.toString("latin1").includes("CLAUDE-TOKEN"), "the token was read");
});

test("a key under a symlinked directory inside the home is omitted and its target never read", () => {
  const { home, configPath } = makeHome();
  const realDir = tmp();
  writeFileSync(join(realDir, "k.key"), "THROUGH-LINK");
  symlinkSync(realDir, join(home, "linkdir"));
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(home, "linkdir", "k.key") }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(nameOf(p).includes("key/ollamaKeyFile"), false);
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "key/ollamaKeyFile"), { name: "key/ollamaKeyFile", reason: "symlink in path; copy it by hand" });
  for (const f of p.files) assert.ok(!f.data.toString("latin1").includes("THROUGH-LINK"), "the target was read through the symlink");
});

test("a key naming the Claude credentials or token file stops with BackupError", () => {
  {
    const { home, configPath } = makeHome();
    const cred = join(home, ".claude", ".credentials.json");
    mkdirSync(dirname(cred), { recursive: true });
    writeFileSync(cred, "{}");
    writeFileSync(configPath, JSON.stringify({ claudeCredentialsFile: cred, ollamaKeyFile: cred }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "ollamaKeyFile names a state file",
    );
  }
  {
    const { home, configPath } = makeHome();
    const token = join(home, "tok");
    writeFileSync(token, "T");
    writeFileSync(configPath, JSON.stringify({ radiusKeyFile: token, containers: { credentials: { claudeTokenFile: token } } }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "radiusKeyFile names a state file",
    );
  }
});

test("[lc68] openaiAuthFile: a key naming it is refused; it is never collected or listed as keydir/*", () => {
  {
    const { home, configPath } = makeHome();
    const keys = join(home, "keys");
    mkdirSync(keys, { recursive: true });
    const auth = join(keys, "auth.json");
    writeFileSync(auth, JSON.stringify({ "openai-codex": { access: "CANARY-ACCESS" } }));
    chmodSync(auth, 0o600);
    // textually distinct so validateConfig accepts it; the collector compares real paths
    symlinkSync("keys", join(home, "link"));
    writeFileSync(configPath, JSON.stringify({ openaiAuthFile: auth, ollamaKeyFile: join(home, "link", "auth.json") }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "ollamaKeyFile names a state file",
    );
  }
  {
    const { home, configPath } = makeHome();
    const keyDir = join(home, "kd");
    mkdirSync(keyDir, { recursive: true });
    const auth = join(keyDir, "auth.json");
    writeFileSync(auth, JSON.stringify({ "openai-codex": { access: "CANARY-ACCESS" } }));
    writeFileSync(join(keyDir, "ok.key"), "K");
    writeFileSync(configPath, JSON.stringify({ openaiAuthFile: auth, containers: { credentials: { keyDir } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.ok(nameOf(p).includes("keydir/ok.key"), "the plain key file is collected");
    assert.equal(nameOf(p).includes("keydir/auth.json"), false, "the OpenAI auth file is never collected");
    assert.equal(p.manifest.omitted.some((o) => o.name === "keydir/auth.json"), false);
    for (const f of p.files) assert.ok(!f.data.toString("latin1").includes("CANARY-ACCESS"), "the auth file was read");
    const names = [...nameOf(p), ...p.manifest.omitted.map((o) => o.name)];
    assert.equal(names.some((n) => n.includes("openaiAuthFile") || n.includes("auth.json")), false, "no entry derived from openaiAuthFile");
  }
});

test("a key naming a state file through a symlinked config dir throws", () => {
  const home = tmp();
  const realCfg = tmp();
  mkdirSync(join(home, ".config"), { recursive: true });
  symlinkSync(realCfg, join(home, ".config", "herdr-webui")); // the dotfiles-managed config root
  writeFileSync(join(realCfg, "token.hash"), "tok");
  const configPath = join(home, ".config", "herdr-webui", "config.json");
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(realCfg, "token.hash") }));
  assert.throws(
    () => collectState({ configPath, home, noSecrets: false }),
    (err: unknown) => err instanceof BackupError && err.message === "ollamaKeyFile names a state file",
  );
});

test("a key named by its raw symlinked-home form is collected, and the raw default keyDir too", () => {
  const real = tmp();
  const home = join(tmp(), "link-home");
  symlinkSync(real, home);
  mkdirSync(CONFIG_DIR(home), { recursive: true });
  const configPath = join(CONFIG_DIR(home), "config.json");
  const keyPath = join(home, "keys", "k.key");
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, "RAWKEY");
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: keyPath }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(dataOf(p, "key/ollamaKeyFile")?.toString(), "RAWKEY");
  mkdirSync(join(CONFIG_DIR(home), "container-keys"), { recursive: true });
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key"), "SIGN");
  const q = collectState({ configPath, home, noSecrets: false });
  assert.equal(dataOf(q, "keydir/sign.key")?.toString(), "SIGN");
});

test("an absent keyDir (inside or outside the home) yields nothing and no omitted entry", () => {
  {
    const { home, configPath } = makeHome();
    writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: join(home, "nope-keys") } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
    assert.equal(p.manifest.omitted.some((o) => o.name.startsWith("keydir")), false);
  }
  {
    const { home, configPath } = makeHome();
    writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: "/opt/hw-nope-keys" } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
    assert.equal(p.manifest.omitted.some((o) => o.name.startsWith("keydir")), false);
  }
});

test("a symlinked config.json is refused before validation happens", () => {
  const { home, configPath } = makeHome();
  rmSync(configPath);
  const evil = tmp();
  writeFileSync(join(evil, "cfg.json"), '{"bogus":1}'); // invalid content behind the symlink
  symlinkSync(join(evil, "cfg.json"), configPath);
  assert.throws(
    () => collectState({ configPath, home, noSecrets: false }),
    (err: unknown) => err instanceof BackupError && err.message.includes("not a regular file"),
  );
});

test("config bytes are archived verbatim", () => {
  const content = JSON.stringify({ port: 8787 });
  const { home, configPath } = makeHome();
  rmSync(configPath);
  writeFileSync(configPath, content);
  const p = collectState({ configPath, home, noSecrets: false });
  assert.ok(dataOf(p, "config/config.json")?.equals(Buffer.from(content)));
});

test("a symlinked keyDir inside the home is omitted as keydir/* and its files never read", () => {
  const { home, configPath } = makeHome();
  const realDir = tmp();
  writeFileSync(join(realDir, "sign.key"), "SIGN");
  symlinkSync(realDir, join(home, "keylink"));
  writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: join(home, "keylink") } } }));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
  assert.deepEqual(p.manifest.omitted.find((o) => o.name === "keydir/*"), { name: "keydir/*", reason: "symlink in path; copy it by hand" });
  for (const f of p.files) assert.ok(!f.data.toString("latin1").includes("SIGN"), "the keyDir target was read through the symlink");
});

test("a missing home is a BackupError", () => {
  const { configPath } = makeHome();
  assert.throws(
    () => collectState({ configPath, home: join(configPath, "does", "not", "exist"), noSecrets: false }),
    (err: unknown) => err instanceof BackupError && err.message === "home not found",
  );
});

// ---------- T4fix ----------

test("a key under a dotfiles-symlinked config root is collected (allowSymlink must use the real home form)", () => {
  const real = tmp();
  const home = join(tmp(), "link-home");
  symlinkSync(real, home);
  const dotfiles = join(real, "dotfiles", "hw");
  mkdirSync(dotfiles, { recursive: true });
  mkdirSync(join(real, ".config"), { recursive: true }); // the walk must REACH the symlink
  const configDir = join(home, ".config", "herdr-webui");
  symlinkSync(dotfiles, configDir);
  const configPath = join(configDir, "config.json");
  const keyPath = join(configDir, "ollama.key");
  writeFileSync(keyPath, "DOTKEY");
  chmodSync(keyPath, 0o600);
  writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: keyPath }));
  mkdirSync(join(configDir, "container-keys"));
  writeFileSync(join(configDir, "container-keys", "sign.key"), "SIGN");
  chmodSync(join(configDir, "container-keys", "sign.key"), 0o600);
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(dataOf(p, "key/ollamaKeyFile")?.toString(), "DOTKEY");
  assert.equal(dataOf(p, "keydir/sign.key")?.toString(), "SIGN");
  assert.equal(p.manifest.omitted.some((o) => o.reason.includes("symlink")), false, JSON.stringify(p.manifest.omitted));
});

test("key targets in hidden and login locations are omitted; the keyDir too", () => {
  { // a dotfile directly in the home
    const { home, configPath } = makeHome();
    writeFileSync(join(home, ".zshenv"), "export X=1");
    writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(home, ".zshenv") }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.ok(p.manifest.omitted.some((o) => o.name === "key/ollamaKeyFile" && o.reason === "names a hidden or login-time path; copy it by hand"), JSON.stringify(p.manifest.omitted));
    assert.equal(nameOf(p).some((n) => n.startsWith("key/")), false);
  }
  { // under .ssh
    const { home, configPath } = makeHome();
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(home, ".ssh", "authorized_keys") }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.ok(p.manifest.omitted.some((o) => o.name === "key/ollamaKeyFile" && o.reason === "names a hidden or login-time path; copy it by hand"));
  }
  { // the keyDir itself is a hidden directory outside the config root
    const { home, configPath } = makeHome();
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh", "id.key"), "K");
    chmodSync(join(home, ".ssh", "id.key"), 0o600);
    writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: join(home, ".ssh") } } }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.ok(p.manifest.omitted.some((o) => o.name === "keydir/*" && o.reason === "names a hidden or login-time path; copy it by hand"), JSON.stringify(p.manifest.omitted));
    assert.equal(nameOf(p).some((n) => n.startsWith("keydir/")), false);
  }
  { // hidden paths outside the config root: key files and keyDir are omitted
    const { home, configPath } = makeHome();
    for (const target of [
      join(home, ".pi", "agent", "extensions", "x.ts"),
      join(home, ".config", "git", "config"),
      join(home, ".secrets", "ollama.key"),
    ]) {
      writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: target }));
      const p = collectState({ configPath, home, noSecrets: false });
      assert.ok(p.manifest.omitted.some((o) => o.name === "key/ollamaKeyFile" && o.reason === "names a hidden or login-time path; copy it by hand"), target);
    }
  }
  { // under the config root a hidden path stays collectable
    const { home, configPath } = makeHome();
    const keyPath = join(CONFIG_DIR(home), "ollama.key");
    writeFileSync(keyPath, "K");
    chmodSync(keyPath, 0o600);
    writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: keyPath }));
    const p = collectState({ configPath, home, noSecrets: false });
    assert.equal(dataOf(p, "key/ollamaKeyFile")?.toString(), "K", JSON.stringify(p.manifest.omitted));
  }
});

test("a key target on container-claude-token is a state file even without a containers section", () => {
  const { home, configPath } = makeHome();
  for (const state of ["container-claude-token", "sessions.json"]) {
    writeFileSync(configPath, JSON.stringify({ ollamaKeyFile: join(CONFIG_DIR(home), state) }));
    assert.throws(
      () => collectState({ configPath, home, noSecrets: false }),
      (err: unknown) => err instanceof BackupError && err.message === "ollamaKeyFile names a state file",
      `${state} is a state file`,
    );
  }
});

test("a keyDir equal to the config root's realpath is a state directory", () => {
  const { home, configPath } = makeHome();
  const dotfiles = join(home, "dotfiles", "hw");
  mkdirSync(dotfiles, { recursive: true });
  rmSync(CONFIG_DIR(home), { recursive: true, force: true });
  symlinkSync(dotfiles, CONFIG_DIR(home));
  writeFileSync(configPath, JSON.stringify({ containers: { credentials: { keyDir: join(home, "dotfiles", "hw") } } }));
  assert.throws(
    () => collectState({ configPath, home, noSecrets: false }),
    (err: unknown) => err instanceof BackupError && err.message === "containers.credentials.keyDir names a state directory",
  );
});

test("the data root walk gates all data collection", () => {
  const { home, configPath } = makeHome();
  mkdirSync(dirname(DATA_ROOT(home)), { recursive: true });
  writeFileSync(DATA_ROOT(home), "not a directory");
  const p = collectState({ configPath, home, noSecrets: false });
  assert.ok(p.manifest.omitted.some((o) => o.name === "data/*" && o.reason === "not a directory in path; copy it by hand"), JSON.stringify(p.manifest.omitted));
  assert.equal(nameOf(p).some((n) => n.startsWith("data/")), false);
});

test("a symlinked data subdirectory is omitted as data/<sub>/* and never read", () => {
  const { home, configPath } = makeHome();
  const r = DATA_ROOT(home);
  mkdirSync(join(r, "ideas"), { recursive: true });
  writeFileSync(join(r, "ideas", "alpha.jsonl"), "idea one\n");
  const elsewhere = tmp();
  mkdirSync(join(elsewhere, "evil"), { recursive: true });
  writeFileSync(join(elsewhere, "evil", "stolen.jsonl"), "secret\n");
  rmSync(join(r, "ideas"), { recursive: true, force: true });
  symlinkSync(join(elsewhere, "evil"), join(r, "ideas"));
  mkdirSync(join(r, "activity"), { recursive: true });
  const p = collectState({ configPath, home, noSecrets: false });
  assert.ok(p.manifest.omitted.some((o) => o.name === "data/ideas/*" && o.reason === "symlink in path; copy it by hand"), JSON.stringify(p.manifest.omitted));
  assert.equal(nameOf(p).some((n) => n.startsWith("data/ideas/")), false);
  assert.equal(nameOf(p).some((n) => n.includes("stolen")), false);
});

test(".pre-restore- copies in the keyDir are never collected", () => {
  const { home, configPath } = makeHome();
  mkdirSync(join(CONFIG_DIR(home), "container-keys"), { recursive: true });
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key"), "SIGN");
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key.pre-restore-20260101T000000Z"), "OLDKEY");
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(dataOf(p, "keydir/sign.key")?.toString(), "SIGN");
  assert.equal(nameOf(p).some((n) => n.includes(".pre-restore-")), false, nameOf(p).join(" | "));
  assert.equal(p.manifest.omitted.some((o) => o.name.includes(".pre-restore-")), false);
});

// ---------- lc98-w7: the work records ----------

const put = (home: string, rel: string, data: string | Buffer): string => {
  const file = join(DATA_ROOT(home), rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
};
const records = (p: { files: { name: string }[] }): string[] => nameOf(p).filter((n) => n.startsWith("data/queue/") || n.startsWith("data/work/")).sort();

test("collects the queue log, the queue archive and the work log of every session; handed-in files are listed as left out", () => {
  const { home, configPath } = makeHome();
  put(home, "queue/shop.jsonl", "live\n");
  put(home, "queue/archive/shop/000001.jsonl", "one\n");
  put(home, "queue/archive/shop/000002.jsonl", "two\n");
  put(home, "queue/archive/docs/000001.jsonl", "docs one\n"); // no live log: still collected
  put(home, "work/shop/log.jsonl", "work\n");
  put(home, `work/shop/blobs/${"a".repeat(64)}`, "handed in");
  put(home, "queue/.shop.rotate.tmp", "temp");
  put(home, "queue/archive/shop/notes.txt", "other");
  const p = collectState({ configPath, home, noSecrets: false });
  assert.deepEqual(records(p), [
    "data/queue/archive/docs/000001.jsonl", "data/queue/archive/shop/000001.jsonl", "data/queue/archive/shop/000002.jsonl",
    "data/queue/shop.jsonl", "data/work/shop/log.jsonl",
  ]);
  assert.equal(dataOf(p, "data/queue/shop.jsonl")?.toString(), "live\n");
  assert.equal(dataOf(p, "data/work/shop/log.jsonl")?.toString(), "work\n");
  assert.ok(p.files.every((f) => !f.name.startsWith("data/") || f.cls === "data"));
  assert.deepEqual(p.manifest.omitted.filter((o) => o.name.startsWith("data/work")), [{ name: "data/work/shop/blobs/*", reason: "handed-in files are not backed up" }]);
  // and it seals: the format accepts the names
  assert.deepEqual(records(openArchive(sealArchive(p, PASS), PASS)), records(p));
});

test("work records: a symlinked folder or file is left out, never followed", () => {
  const { home, configPath } = makeHome();
  const other = tmp();
  writeFileSync(join(other, "shop.jsonl"), "elsewhere\n");
  writeFileSync(join(other, "log.jsonl"), "elsewhere\n");
  mkdirSync(join(DATA_ROOT(home), "queue"), { recursive: true });
  symlinkSync(join(other, "shop.jsonl"), join(DATA_ROOT(home), "queue", "shop.jsonl"));
  symlinkSync(other, join(DATA_ROOT(home), "queue", "archive"));
  mkdirSync(join(DATA_ROOT(home), "work"), { recursive: true });
  symlinkSync(other, join(DATA_ROOT(home), "work", "shop"));
  const p = collectState({ configPath, home, noSecrets: false });
  assert.deepEqual(records(p), []);
  const left = p.manifest.omitted.map((o) => o.name);
  for (const n of ["data/queue/shop.jsonl", "data/queue/archive/*", "data/work/shop/*"]) assert.ok(left.includes(n), `${n} in ${left.join(" ")}`);
});

test("work records have a size budget: live and work logs first, then the newest segments; the rest is listed", () => {
  const { home, configPath } = makeHome();
  const mib = Buffer.alloc(1024 * 1024, "x");
  // segment 4 is too big for what is left; 3 would fit, but a history with a hole is not taken
  for (let n = 1; n <= 6; n++) put(home, `queue/archive/shop/00000${n}.jsonl`, n === 4 ? Buffer.concat([mib, mib]) : mib);
  put(home, "queue/shop.jsonl", mib);
  put(home, "work/shop/log.jsonl", mib);
  const p = collectState({ configPath, home, noSecrets: false, recordsMax: 5 * mib.length });
  assert.deepEqual(records(p), ["data/queue/archive/shop/000005.jsonl", "data/queue/archive/shop/000006.jsonl", "data/queue/shop.jsonl", "data/work/shop/log.jsonl"]);
  assert.deepEqual(p.manifest.omitted.filter((o) => o.name.startsWith("data/queue")), [
    { name: "data/queue/archive/shop/*", reason: "4 older segments left out: the work records are over their size limit" },
  ]);
});

test("lc126: the picture store has a size budget: the first pictures are taken, the rest are listed and nothing throws", () => {
  const { home, configPath } = makeHome();
  const kb = Buffer.alloc(1024, "p");
  const names = Array.from({ length: 4 }, (_, i) => `data/backgrounds/${i.toString(16).padStart(16, "0")}.jpg`);
  for (const n of names) put(home, n.slice("data/".length), kb);
  const p = collectState({ configPath, home, noSecrets: false, backgroundsMax: 2 * 1024 });
  const taken = names.filter((n) => nameOf(p).includes(n));
  assert.equal(taken.length, 2, "two 1 KiB pictures fit the 2 KiB budget");
  for (const n of taken) assert.equal(dataOf(p, n)?.length, 1024);
  const left = p.manifest.omitted.filter((o) => o.name.startsWith("data/backgrounds/"));
  assert.equal(left.length, 2, "the other two are listed");
  for (const o of left) assert.deepEqual(o, { name: o.name, reason: "left out: the pictures are over their size limit" });
  assert.deepEqual([...taken, ...left.map((o) => o.name)].sort(), [...names].sort(), "every picture is either taken or listed");
});

test("[w114e39fb-b10] the agent API's files are never carried: listed as left out when they exist", () => {
  const { home, configPath } = makeHome();
  assert.deepEqual(collectState({ configPath, home, noSecrets: false }).manifest.omitted.filter((o) => /integrations|agent/.test(o.name)), []);
  writeFileSync(join(CONFIG_DIR(home), "integrations.json"), "sentinel-w114");
  writeFileSync(join(CONFIG_DIR(home), "agent-oauth.json"), "sentinel-w114");
  mkdirSync(join(DATA_ROOT(home), "agent-api"), { recursive: true });
  writeFileSync(join(DATA_ROOT(home), "agent-api", "audit.jsonl"), "sentinel-w114");
  for (const noSecrets of [false, true]) {
    const p = collectState({ configPath, home, noSecrets });
    assert.deepEqual(p.manifest.omitted.filter((o) => /integrations|agent/.test(o.name)).map((o) => o.name),
      ["config/integrations.json", "config/agent-oauth.json", "data/agent-api/*"]);
    assert.ok(!p.files.some((f) => f.data.includes("sentinel-w114")));
  }
  for (const base of ["integrations.json", "agent-oauth.json"]) assert.ok(STATE_FILE_BASES.includes(base), base);
});
