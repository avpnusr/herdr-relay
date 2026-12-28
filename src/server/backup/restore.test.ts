// tests create directories with the default mode: pin a restrictive umask so the
// walk checks (mode & 0o022) see plain 0755 directories regardless of the environment
process.umask(0o022);
import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { readPrivateBuffer } from "../privatefile.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BackupError, type Manifest, type Payload, type PayloadFile } from "./format.ts";
import { applyPlan, planRestore, RestoreError } from "./restore.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-restore-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const OLD_HOME = "/home/old";
const HEXBG = "0123456789abcdef";

const manifest = (over: Partial<Manifest> = {}): Manifest => ({
  version: 1,
  createdAt: "2026-12-12T10:00:00.000Z",
  withSecrets: true,
  tool: "herdr-webui-test",
  home: OLD_HOME,
  homeReal: OLD_HOME,
  configDir: `${OLD_HOME}/.config/herdr-webui`,
  omitted: [],
  ...over,
});

const payload = (files: [string, PayloadFile["cls"], Buffer | string][], over: Partial<Manifest> = {}): Payload => ({
  manifest: manifest(over),
  files: files.map(([name, cls, data]) => ({ name, cls, data: Buffer.isBuffer(data) ? data : Buffer.from(data) })),
});

// a valid config for any home: both key paths and one outside path
const configJson = (over: Record<string, unknown> = {}): string => JSON.stringify({
  herdrBin: `${OLD_HOME}/.local/bin/herdr`,
  claudeUsageFile: "/opt/hw/claude-usage.json",
  ollamaKeyFile: `${OLD_HOME}/keys/ollama.key`,
  radiusKeyFile: `${OLD_HOME}/keys/radius.key`,
  ...over,
});

const newInstall = (): { home: string; configDir: string } => {
  const home = tmp();
  return { home, configDir: join(home, ".config", "herdr-webui") };
};

const snap = (root: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      out.push(`${join(d, e.name)}${e.isSymbolicLink() ? " (link)" : ""}`);
      if (e.isDirectory()) walk(join(d, e.name));
    }
  };
  walk(root);
  return out.sort();
};

const relOf = (p: { writes: { rel: string }[] }): string[] => p.writes.map((w) => w.rel);

test("plans every allowlisted entry to the right target", () => {
  const { home, configDir } = newInstall();
  // key targets outside the config root must already exist (restore never creates them there)
  for (const k of [join(home, "keys", "ollama.key"), join(home, "keys", "radius.key")]) {
    mkdirSync(dirname(k), { recursive: true });
    writeFileSync(k, "OLD");
    chmodSync(k, 0o600);
  }
  const p = planRestore(payload([
    ["config/config.json", "config", configJson({ ollamaKeyFile: join(home, "keys", "ollama.key"), radiusKeyFile: join(home, "keys", "radius.key") })],
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
    ["config/vapid.json", "identity", "{}"],
    ["config/push.json", "identity", "{}"],
    ["data/ideas/alpha.jsonl", "data", "idea\n"],
    ["data/activity/events.jsonl", "data", "event\n"],
    [`data/backgrounds/${HEXBG}.jpg`, "data", "jpg"],
    ["key/ollamaKeyFile", "key", "OLKEY"],
    ["key/radiusKeyFile", "key", "RKEY"],
    ["keydir/sign.key", "key", "SIGN"],
  ]), { configDir, home, force: false });
  const target = (rel: string): string | undefined => p.writes.find((w) => w.rel === rel)?.target;
  assert.equal(target("config/config.json"), join(configDir, "config.json"));
  assert.equal(target("config/settings.json"), join(configDir, "settings.json"));
  assert.equal(target("config/token.hash"), join(configDir, "token.hash"));
  assert.equal(target("data/ideas/alpha.jsonl"), join(home, ".local", "share", "herdr-webui", "ideas", "alpha.jsonl"));
  assert.equal(target("data/activity/events.jsonl"), join(home, ".local", "share", "herdr-webui", "activity", "events.jsonl"));
  assert.equal(target(`data/backgrounds/${HEXBG}.jpg`), join(home, ".local", "share", "herdr-webui", "backgrounds", `${HEXBG}.jpg`));
  assert.equal(target("key/ollamaKeyFile"), join(home, "keys", "ollama.key"));
  assert.equal(target("key/radiusKeyFile"), join(home, "keys", "radius.key"));
  assert.equal(target("keydir/sign.key"), join(configDir, "container-keys", "sign.key"));
  const kind = (rel: string): string | undefined => p.writes.find((w) => w.rel === rel)?.kind;
  assert.equal(kind("key/ollamaKeyFile"), "key");
  assert.equal(kind("keydir/sign.key"), "key");
  assert.equal(kind("config/config.json"), "state");
  assert.deepEqual(p.stateRoots, { config: configDir, data: join(home, ".local", "share", "herdr-webui") });
  assert.equal(p.homeReal, home);
});

test("write order: key files, data, token.hash, push.json, vapid.json, settings.json, config.json last", () => {
  const { home, configDir } = newInstall();
  const existingKey = join(home, "keys", "ollama.key");
  mkdirSync(dirname(existingKey), { recursive: true });
  writeFileSync(existingKey, "OLD");
  chmodSync(existingKey, 0o600);
  const p = planRestore(payload([
    ["config/config.json", "config", configJson({ ollamaKeyFile: join(home, "keys", "ollama.key") })],
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
    ["config/vapid.json", "identity", "{}"],
    ["config/push.json", "identity", "{}"],
    ["data/activity/events.jsonl", "data", "event\n"],
    ["key/ollamaKeyFile", "key", "OLKEY"],
    ["keydir/sign.key", "key", "SIGN"],
  ]), { configDir, home, force: false });
  const order = (rel: string): number | undefined => p.writes.find((w) => w.rel === rel)?.order;
  assert.equal(order("key/ollamaKeyFile"), 10);
  assert.equal(order("keydir/sign.key"), 10);
  assert.equal(order("data/activity/events.jsonl"), 20);
  assert.equal(order("config/token.hash"), 30);
  assert.equal(order("config/push.json"), 31);
  assert.equal(order("config/vapid.json"), 32);
  assert.equal(order("config/settings.json"), 40);
  assert.equal(order("config/config.json"), 50);
  for (let i = 1; i < p.writes.length; i++) {
    assert.ok(p.writes[i - 1].order <= p.writes[i].order, "writes are sorted by order");
  }
});

test("a name outside the allowlist or with the wrong class throws; the printed name is JSON-quoted and cut at 80", () => {
  const { home, configDir } = newInstall();
  const longName = `data/ideas/${"a".repeat(90)}.jsonl`;
  assert.throws(
    () => planRestore(payload([["config/config.json", "config", "{}"], [longName, "data", "x"]]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError && err.message.includes(JSON.stringify(longName).slice(0, 80)) && !err.message.includes(`${longName}"`),
  );
  assert.throws(
    () => planRestore(payload([["config/config.json", "config", "{}"], ["config/config.json", "identity", "{}"]]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError,
  );
  assert.throws(
    () => planRestore(payload([["config/config.json", "config", "{}"], ["data/uploads/x", "data", "x"]]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError,
  );
});

test("a duplicate name throws", () => {
  const { home, configDir } = newInstall();
  assert.throws(
    () => planRestore(payload([
      ["config/config.json", "config", "{}"],
      ["data/activity/events.jsonl", "data", "a"],
      ["data/activity/events.jsonl", "data", "b"],
    ]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError && err.message.includes("duplicate entry"),
  );
});

test("no config/config.json throws", () => {
  const { home, configDir } = newInstall();
  assert.throws(
    () => planRestore(payload([["config/settings.json", "config", "{}"]]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError && err.message.includes("config/config.json"),
  );
});

test("different home: config rewritten, changes and outside listed, written config bytes are the rewritten JSON", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(payload([["config/config.json", "config", configJson()]]), { configDir, home, force: false });
  const write = p.writes.find((w) => w.rel === "config/config.json");
  assert.ok(write);
  const expected = JSON.stringify({
    herdrBin: join(home, ".local", "bin", "herdr"),
    claudeUsageFile: "/opt/hw/claude-usage.json",
    ollamaKeyFile: join(home, "keys", "ollama.key"),
    radiusKeyFile: join(home, "keys", "radius.key"),
  }, null, 2) + "\n";
  assert.equal(write.data.toString("utf8"), expected);
  const rewritten = JSON.parse(write.data.toString("utf8")) as Record<string, unknown>;
  assert.equal(rewritten.herdrBin, join(home, ".local", "bin", "herdr"));
  assert.equal(rewritten.ollamaKeyFile, join(home, "keys", "ollama.key"));
  assert.equal(rewritten.claudeUsageFile, "/opt/hw/claude-usage.json"); // untouched
  assert.deepEqual(p.changes, [
    { key: "herdrBin", from: `${OLD_HOME}/.local/bin/herdr`, to: join(home, ".local", "bin", "herdr") },
    { key: "ollamaKeyFile", from: `${OLD_HOME}/keys/ollama.key`, to: join(home, "keys", "ollama.key") },
    { key: "radiusKeyFile", from: `${OLD_HOME}/keys/radius.key`, to: join(home, "keys", "radius.key") },
  ]);
  assert.deepEqual(p.outside, [{ key: "claudeUsageFile", value: "/opt/hw/claude-usage.json" }]);
});

test("same home: config bytes are byte-identical and changes/outside are empty", () => {
  const { home, configDir } = newInstall();
  const bytes = configJson({ herdrBin: join(home, ".local", "bin", "herdr"), ollamaKeyFile: join(home, "keys", "ollama.key"), radiusKeyFile: join(home, "keys", "radius.key") });
  const p = planRestore(
    payload([["config/config.json", "config", bytes]], { home, homeReal: home }),
    { configDir, home, force: false },
  );
  const write = p.writes.find((w) => w.rel === "config/config.json");
  assert.ok(write);
  assert.ok(write.data.equals(Buffer.from(bytes)), "byte-for-byte as in the archive");
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.outside, []);
});

test("an invalid rewritten config throws naming the validator message", () => {
  const { home, configDir } = newInstall();
  assert.throws(
    () => planRestore(payload([["config/config.json", "config", '{"bogus":1}']]), { configDir, home, force: false }),
    (err: unknown) => err instanceof BackupError && err.message.startsWith("config.json is invalid after the home rewrite:") && err.message.includes("unknown key"),
  );
});

test("key/ollamaKeyFile with a .. path, a path outside the new home, a symlinked intermediate directory, or not set in config.json is refused and not written", () => {
  // a .. path (rewritten into the new home, then not normalised)
  {
    const { home, configDir } = newInstall();
    const p = planRestore(payload([["config/config.json", "config", configJson({ ollamaKeyFile: `${OLD_HOME}/x/../k` })], ["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.ok(p.refused.some((r) => r.startsWith("key/ollamaKeyFile: path is not normalised")), p.refused.join(" | "));
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
  // outside the new home
  {
    const { home, configDir } = newInstall();
    const p = planRestore(payload([["config/config.json", "config", configJson({ ollamaKeyFile: "/etc/herdr.key" })], ["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.ok(p.refused.some((r) => r.startsWith("key/ollamaKeyFile: outside the home")), p.refused.join(" | "));
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
  // a symlinked intermediate directory inside the new home
  {
    const { home, configDir } = newInstall();
    const other = tmp();
    writeFileSync(join(other, "k.key"), "THROUGH");
    symlinkSync(other, join(home, "linkdir"));
    const p = planRestore(payload([["config/config.json", "config", configJson({ ollamaKeyFile: join(home, "linkdir", "k.key") })], ["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.ok(p.refused.some((r) => r.startsWith("key/ollamaKeyFile: symlink in path")), p.refused.join(" | "));
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
    assert.equal(p.writes.some((w) => w.data.toString("latin1").includes("THROUGH")), false);
  }
  // not set in config.json
  {
    const { home, configDir } = newInstall();
    const p = planRestore(payload([["config/config.json", "config", "{}"], ["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: not set in config.json"]);
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
});

test("keydir group refused when keyDir equals configDir or the home", () => {
  for (const keyDir of [null, "home"] as const) {
    const { home, configDir } = newInstall();
    const cfg = keyDir === "home"
      ? configJson({ containers: { credentials: { keyDir: home } } })
      : configJson({ containers: { credentials: { keyDir: configDir } } });
    const p = planRestore(payload([["config/config.json", "config", cfg], ["keydir/sign.key", "key", "S"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["keydir/*: names a state directory"], keyDir ?? "configDir");
    assert.equal(relOf(p).includes("keydir/sign.key"), false);
  }
});

test("a key target equal to config.json's location is refused", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(payload([
    ["config/config.json", "config", configJson({ ollamaKeyFile: join(configDir, "config.json") })],
    ["key/ollamaKeyFile", "key", "K"],
  ]), { configDir, home, force: false });
  // config.json IS in the archive, so the collision check names it directly
  assert.deepEqual(p.refused, ["key/ollamaKeyFile: names another restored file"]);
  assert.ok(relOf(p).includes("config/config.json"), "config.json is still planned");
  assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
});

test("existing target without force is in collisions, with force the list is empty", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "settings.json"), "old");
  const files: [string, PayloadFile["cls"], string][] = [["config/config.json", "config", "{}"], ["config/settings.json", "config", "{}"]];
  const p1 = planRestore(payload(files), { configDir, home, force: false });
  assert.deepEqual(p1.collisions, [join(configDir, "settings.json")]);
  const p2 = planRestore(payload(files), { configDir, home, force: true });
  assert.deepEqual(p2.collisions, []);
});

test("leftOut mirrors manifest.omitted", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(
    payload([["config/config.json", "config", "{}"]], { omitted: [{ name: "config/push.json", reason: "absent" }, { name: "key/radiusKeyFile", reason: "left out by --no-secrets" }] }),
    { configDir, home, force: false },
  );
  assert.deepEqual(p.leftOut, ["config/push.json: absent", "key/radiusKeyFile: left out by --no-secrets"]);
});

test("checkForHost lists the present keys only", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(payload([["config/config.json", "config", JSON.stringify({ host: "127.0.0.1", allowedOrigins: ["http://localhost:8787"] })]]), { configDir, home, force: false });
  assert.deepEqual(p.checkForHost, ['host: "127.0.0.1"', 'allowedOrigins: ["http://localhost:8787"]']);
});

test("a symlinked data root throws, a symlinked config root is accepted", () => {
  {
    const home = tmp();
    const other = tmp();
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    symlinkSync(other, join(home, ".local", "share", "herdr-webui"));
    assert.throws(
      () => planRestore(payload([["config/config.json", "config", "{}"]]), { configDir: join(home, ".config", "herdr-webui"), home, force: false }),
      (err: unknown) => err instanceof BackupError && err.message === `data directory ${join(home, ".local", "share", "herdr-webui")} must not be a symlink`,
    );
  }
  {
    const home = tmp();
    const realCfg = tmp();
    mkdirSync(join(home, ".config"), { recursive: true });
    symlinkSync(realCfg, join(home, ".config", "herdr-webui")); // dotfiles-managed config root
    const p = planRestore(payload([
      ["config/config.json", "config", configJson({ ollamaKeyFile: join(home, ".config", "herdr-webui", "k.key") })],
      ["key/ollamaKeyFile", "key", "K"],
    ]), { configDir: join(home, ".config", "herdr-webui"), home, force: false });
    assert.equal(p.refused.length, 0);
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), true);
  }
});

test("a bare install payload (config.json + token.hash) plans cleanly", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(payload([["config/config.json", "config", "{}"], ["config/token.hash", "identity", "tok"]]), { configDir, home, force: false });
  assert.deepEqual(relOf(p), ["config/token.hash", "config/config.json"]); // sorted by order
  assert.deepEqual(p.refused, []);
  assert.deepEqual(p.collisions, []);
  assert.equal(p.writes.find((w) => w.rel === "config/token.hash")?.data.toString(), "tok");
});

test("the planner writes nothing (the temp tree is unchanged after planning)", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "settings.json"), "old");
  mkdirSync(join(home, ".local", "share", "herdr-webui"), { recursive: true });
  const before = snap(home);
  planRestore(payload([
    ["config/config.json", "config", configJson()],
    ["config/settings.json", "config", "{}"],
    ["data/activity/events.jsonl", "data", "event\n"],
    ["key/ollamaKeyFile", "key", "OLKEY"],
  ]), { configDir, home, force: false });
  assert.deepEqual(snap(home), before);
});

// ---------- T4b: applier + planner additions ----------

const NOW = (): Date => new Date(Date.UTC(2026, 11, 12, 10, 0, 0));
const STAMP = "20261212T100000Z";

// a same-home payload (config bytes verbatim) plus extra archive files
const sameHomePayload = (home: string, configDir: string, configObj: Record<string, unknown>, files: [string, PayloadFile["cls"], string][]): Payload =>
  payload(
    [["config/config.json", "config", JSON.stringify(configObj)], ...files],
    { home, homeReal: home, configDir },
  );

test("writes every file 0600 byte-equal and creates directories 0700", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(sameHomePayload(home, configDir, {
    ollamaKeyFile: join(configDir, "ollama.key"), // under the config root: restore may create it there
  }, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
    ["data/activity/events.jsonl", "data", "event\n"],
    ["key/ollamaKeyFile", "key", "OLKEY"],
    ["keydir/sign.key", "key", "SIGN"],
  ]), { configDir, home, force: false });
  const report = applyPlan(p, { dryRun: false, force: false, now: NOW });
  assert.deepEqual(report.preRestore, []);
  for (const w of p.writes) assert.equal(statSync(w.target).mode & 0o777, 0o600, w.rel);
  for (const d of [configDir, join(home, ".local", "share", "herdr-webui", "activity"), join(configDir, "container-keys")]) {
    assert.equal(statSync(d).mode & 0o777, 0o700, d);
  }
  const data = (rel: string): string | undefined => p.writes.find((w) => w.rel === rel)?.data.toString();
  const settingsRead = readPrivateBuffer(join(configDir, "settings.json"), 100);
  assert.ok(settingsRead.ok && settingsRead.data.equals(Buffer.from("{}")));
  assert.equal(data("key/ollamaKeyFile"), "OLKEY");
});

test("config.json is written last", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
    ["data/activity/events.jsonl", "data", "e\n"],
  ]), { configDir, home, force: false });
  const report = applyPlan(p, { dryRun: false, force: false, now: NOW });
  assert.equal(report.written.length, p.writes.length);
  assert.equal(report.written[report.written.length - 1], join(configDir, "config.json"));
});

test("dryRun writes nothing and lists what would be written", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["data/activity/events.jsonl", "data", "e\n"],
  ]), { configDir, home, force: false });
  const before = snap(home);
  const report = applyPlan(p, { force: false, dryRun: true, now: NOW });
  assert.deepEqual(report.written, p.writes.map((w) => w.target));
  assert.deepEqual(report.preRestore, []);
  assert.deepEqual(snap(home), before);
  // with force and an existing target the would-be copy is listed
  const { home: home2, configDir: configDir2 } = newInstall();
  mkdirSync(configDir2, { recursive: true });
  writeFileSync(join(configDir2, "settings.json"), "old");
  const p2 = planRestore(sameHomePayload(home2, configDir2, {}, [["config/settings.json", "config", "{}"]]), { configDir: configDir2, home: home2, force: false });
  const report2 = applyPlan(p2, { force: true, dryRun: true, now: NOW });
  assert.deepEqual(report2.preRestore, [`${join(configDir2, "settings.json")}.pre-restore-${STAMP}`]);
  assert.equal(readFileSync(join(configDir2, "settings.json"), "utf8"), "old");
});

test("without force an existing target stops BEFORE any write (nothing written)", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "settings.json"), "old");
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
  ]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: false, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === `existing files, use --force: config/settings.json`,
  );
  assert.equal(readFileSync(join(configDir, "settings.json"), "utf8"), "old");
  assert.equal(existsSync(join(configDir, "token.hash")), false);
});

test("with force each existing target is first copied to .pre-restore-<stamp> (0600), then replaced", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "settings.json"), "old");
  writeFileSync(join(configDir, "token.hash"), "oldtok");
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "newtok"],
  ]), { configDir, home, force: false });
  const report = applyPlan(p, { dryRun: false, force: true, now: NOW });
  assert.deepEqual(report.preRestore, [
    `${join(configDir, "token.hash")}.pre-restore-${STAMP}`,
    `${join(configDir, "settings.json")}.pre-restore-${STAMP}`,
  ]);
  for (const copy of report.preRestore) {
    assert.equal(statSync(copy).mode & 0o777, 0o600, copy);
  }
  assert.equal(readFileSync(`${join(configDir, "settings.json")}.pre-restore-${STAMP}`, "utf8"), "old");
  assert.equal(readFileSync(`${join(configDir, "token.hash")}.pre-restore-${STAMP}`, "utf8"), "oldtok");
  assert.equal(readFileSync(join(configDir, "token.hash"), "utf8"), "newtok");
});

test("a second force run in the same second keeps the first copy (stamp bumps to -2)", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "token.hash"), "first");
  const p = planRestore(sameHomePayload(home, configDir, {}, [["config/token.hash", "identity", "second"]]), { configDir, home, force: false });
  applyPlan(p, { dryRun: false, force: true, now: NOW });
  applyPlan(p, { dryRun: false, force: true, now: NOW });
  assert.equal(readFileSync(`${join(configDir, "token.hash")}.pre-restore-${STAMP}`, "utf8"), "first");
  assert.equal(readFileSync(`${join(configDir, "token.hash")}.pre-restore-${STAMP}-2`, "utf8"), "second");
  assert.equal(readFileSync(join(configDir, "token.hash"), "utf8"), "second");
});

test("a symlink at a target is refused, also with force", () => {
  for (const force of [false, true]) {
    const { home, configDir } = newInstall();
    mkdirSync(configDir, { recursive: true });
    const other = tmp();
    writeFileSync(join(other, "elsewhere"), "X");
    symlinkSync(join(other, "elsewhere"), join(configDir, "settings.json"));
    const p = planRestore(sameHomePayload(home, configDir, {}, [["config/settings.json", "config", "{}"]]), { configDir, home, force: false });
    if (force) {
      assert.throws(
        () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
        (err: unknown) => err instanceof BackupError && err.message === "target is not a regular file: config/settings.json",
      );
      assert.equal(readFileSync(join(other, "elsewhere"), "utf8"), "X");
    } else {
      assert.throws(
        () => applyPlan(p, { dryRun: false, force: false, now: NOW }),
        (err: unknown) => err instanceof BackupError && err.message === `existing files, use --force: config/settings.json`,
      );
    }
  }
});

test("a symlinked intermediate directory below a state root is refused", () => {
  const { home, configDir } = newInstall();
  const dr = join(home, ".local", "share", "herdr-webui");
  mkdirSync(dr, { recursive: true });
  const other = tmp();
  symlinkSync(other, join(dr, "ideas"));
  const p = planRestore(sameHomePayload(home, configDir, {}, [["data/ideas/alpha.jsonl", "data", "x"]]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === "unsafe directory data/ideas/alpha.jsonl",
  );
});

test("a key file target that exists but is not a regular 0600 file is refused, also with force", () => {
  const { home, configDir } = newInstall();
  const keyTarget = join(home, "keys", "ollama.key");
  mkdirSync(dirname(keyTarget), { recursive: true });
  writeFileSync(keyTarget, "loose");
  chmodSync(keyTarget, 0o644);
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: keyTarget }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: false, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === `existing files, use --force: key/ollamaKeyFile`,
  );
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === "existing key file is not 0600: key/ollamaKeyFile",
  );
  assert.equal(readFileSync(keyTarget, "utf8"), "loose");
});

test("an existing 0755 directory below a state root is tightened to 0700 and listed; a 0755 directory outside the state roots is untouched", () => {
  const { home, configDir } = newInstall();
  const ideas = join(home, ".local", "share", "herdr-webui", "ideas");
  mkdirSync(ideas, { recursive: true });
  chmodSync(ideas, 0o755);
  const keys = join(home, "keys");
  mkdirSync(keys, { recursive: true });
  chmodSync(keys, 0o755);
  const keyTarget = join(keys, "ollama.key");
  writeFileSync(keyTarget, "OLD");
  chmodSync(keyTarget, 0o600); // outside the config root the key must already exist
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: keyTarget }, [
    ["data/ideas/alpha.jsonl", "data", "x"],
    ["key/ollamaKeyFile", "key", "K"],
  ]), { configDir, home, force: false });
  // the existing key target needs --force; the tightening behaviour is unaffected by it
  const report = applyPlan(p, { dryRun: false, force: true, now: NOW });
  assert.ok(report.tightened.includes(ideas), report.tightened.join(" | "));
  assert.equal(statSync(ideas).mode & 0o777, 0o700);
  assert.equal(report.tightened.includes(keys), false);
  assert.equal(statSync(keys).mode & 0o777, 0o755);
});

test("failAfter: config.json is not written and the RestoreError report lists the written files and the pre-restore copies", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), "orig");
  writeFileSync(join(configDir, "settings.json"), "oldsettings");
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
  ]), { configDir, home, force: false });
  // 3 writes: token.hash, settings.json, config.json (last)
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW, failAfter: 2 }),
    (err: unknown) => {
      assert.ok(err instanceof RestoreError);
      assert.equal(err.message, "write failed");
      assert.equal(err.report.written.length, 2);
      assert.equal(err.report.written.includes(join(configDir, "config.json")), false);
      assert.deepEqual(err.report.preRestore, [`${join(configDir, "settings.json")}.pre-restore-${STAMP}`]);
      return true;
    },
  );
  assert.equal(readFileSync(join(configDir, "config.json"), "utf8"), "orig");
});

test("an fs error mid-write is wrapped as RestoreError with the errno code and no file content", () => {
  const { home, configDir } = newInstall();
  const ro = join(home, "rodir");
  mkdirSync(ro, { recursive: true });
  const keyTarget = join(ro, "k.key");
  writeFileSync(keyTarget, "OLD");
  chmodSync(keyTarget, 0o600); // outside the config root the key must already exist
  chmodSync(ro, 0o500); // owner r-x: the temp open must fail with EACCES
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: keyTarget }, [
    ["key/ollamaKeyFile", "key", "SECRET-KEY-DATA"],
  ]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => {
      assert.ok(err instanceof RestoreError);
      assert.equal(err.message, "write failed: EACCES for key/ollamaKeyFile");
      assert.ok(!err.message.includes("SECRET-KEY-DATA"));
      return true;
    },
  );
  chmodSync(ro, 0o700); // let the cleanup remove the tree
});

test("a bare-install payload restores cleanly (plan + apply) into a temp home", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(payload([["config/config.json", "config", "{}"], ["config/token.hash", "identity", "tok"]], { home, homeReal: home }), { configDir, home, force: false });
  const report = applyPlan(p, { dryRun: false, force: false, now: NOW });
  assert.equal(report.written.length, 2);
  assert.equal(readFileSync(join(configDir, "token.hash"), "utf8"), "tok");
  assert.equal(existsSync(join(configDir, "config.json")), true);
});

test("a symlinked config root is allowed (state written through it)", () => {
  const home = tmp();
  const realCfg = tmp();
  mkdirSync(join(home, ".config"), { recursive: true });
  symlinkSync(realCfg, join(home, ".config", "herdr-webui"));
  const configDir = join(home, ".config", "herdr-webui");
  const p = planRestore(sameHomePayload(home, configDir, {}, [["config/token.hash", "identity", "tok"]]), { configDir, home, force: false });
  const report = applyPlan(p, { dryRun: false, force: false, now: NOW });
  // config.json itself is always planned and comes last
  assert.deepEqual(report.written, [join(configDir, "token.hash"), join(configDir, "config.json")]);
  assert.equal(readFileSync(join(realCfg, "token.hash"), "utf8"), "tok");
  assert.equal(existsSync(join(realCfg, "config.json")), true);
});

test("planner: a key target equal to claudeCredentialsFile or claudeTokenFile is refused", () => {
  {
    const { home, configDir } = newInstall();
    const cred = join(home, ".claude", ".credentials.json");
    const p = planRestore(sameHomePayload(home, configDir, { claudeCredentialsFile: cred, ollamaKeyFile: cred }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a Claude credentials file"]);
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
  {
    const { home, configDir } = newInstall();
    const token = join(configDir, "container-claude-token");
    const p = planRestore(sameHomePayload(home, configDir, { containers: { credentials: { claudeTokenFile: token } }, radiusKeyFile: token }, [["key/radiusKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/radiusKeyFile: names a Claude credentials file"]);
  }
  // a crafted keydir entry: the token file placed inside the key directory
  {
    const { home, configDir } = newInstall();
    const token = join(configDir, "container-keys", "container-claude-token");
    const p = planRestore(sameHomePayload(home, configDir, { containers: { credentials: { claudeTokenFile: token } } }, [["keydir/container-claude-token", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["keydir/container-claude-token: names a Claude credentials file"]);
  }
});

test("[lc68] planner: a key target equal to openaiAuthFile is refused with the OpenAI auth file message", () => {
  const { home, configDir } = newInstall();
  const keys = join(home, "keys");
  mkdirSync(keys, { recursive: true });
  const auth = join(keys, "auth.json");
  writeFileSync(auth, "SECRET");
  chmodSync(auth, 0o600);
  // the config root is an allowed symlink (like a dotfiles-managed config dir): the key
  // path is textually distinct so validateConfig accepts it, but names the same real file
  mkdirSync(dirname(configDir), { recursive: true });
  symlinkSync("keys", join(home, "link"));
  symlinkSync(join(home, "link"), configDir);
  const p = planRestore(sameHomePayload(home, configDir, { openaiAuthFile: auth, radiusKeyFile: join(configDir, "auth.json") }, [["key/radiusKeyFile", "key", "K"]]), { configDir, home, force: false });
  assert.deepEqual(p.refused, ["key/radiusKeyFile: names the OpenAI auth file"]);
  assert.equal(relOf(p).includes("key/radiusKeyFile"), false);
});

test("planner: a key target inside the data root or named like a state file in the config dir is refused, <configDir>/radius.key is planned", () => {
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(home, ".local", "share", "herdr-webui", "k.key") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a hidden or login-time path"], p.refused.join(" | "));
  }
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(configDir, "token.hash") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a state file"]);
  }
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { radiusKeyFile: join(configDir, "radius.key") }, [["key/radiusKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, []);
    assert.equal(relOf(p).includes("key/radiusKeyFile"), true);
  }
});

test("pre-check pass: with --force a symlinked config.json target stops before ANY write (nothing written, no copy)", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "token.hash"), "oldtok");
  const elsewhere = join(tmp(), "elsewhere-cfg");
  writeFileSync(elsewhere, "X");
  symlinkSync(elsewhere, join(configDir, "config.json"));
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "newtok"],
  ]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === "target is not a regular file: config/config.json",
  );
  assert.equal(readFileSync(join(configDir, "token.hash"), "utf8"), "oldtok", "nothing was written");
  assert.equal(existsSync(join(configDir, "settings.json")), false);
  assert.equal(readdirSync(configDir).filter((n) => n.includes(".pre-restore-")).length, 0, "no .pre-restore copy");
});

test("a failure after earlier writes keeps the report: RestoreError lists the written files and the copies", () => {
  const { home, configDir } = newInstall();
  mkdirSync(configDir, { recursive: true });
  chmodSync(configDir, 0o500); // data/ideas is written first (order 20); the config write then fails
  const p = planRestore(sameHomePayload(home, configDir, {}, [
    ["config/settings.json", "config", "{}"],
    ["config/token.hash", "identity", "tok"],
    ["data/ideas/alpha.jsonl", "data", "x"],
  ]), { configDir, home, force: false });
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => {
      assert.ok(err instanceof RestoreError, `got ${String(err)}`);
      assert.ok(err.message.includes("config/token.hash"), err.message);
      assert.ok(err.report.written.some((w) => w.includes(join("herdr-webui", "ideas", "alpha.jsonl"))), err.report.written.join(" | "));
      return true;
    },
  );
  chmodSync(configDir, 0o700); // let the cleanup remove the tree
});

test("dry-run creates no directories and tightens nothing, but still lists what would be tightened", () => {
  {
    const { home, configDir } = newInstall();
    const keyTarget = join(home, "keys", "deep", "ollama.key");
    mkdirSync(dirname(keyTarget), { recursive: true });
    writeFileSync(keyTarget, "OLD");
    chmodSync(keyTarget, 0o600); // outside the config root the key must already exist
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: keyTarget }, [
      ["key/ollamaKeyFile", "key", "K"],
      ["data/ideas/alpha.jsonl", "data", "x"],
    ]), { configDir, home, force: false });
    const before = snap(home);
    const report = applyPlan(p, { force: true, dryRun: true, now: NOW });
    assert.deepEqual(snap(home), before, "dry-run must not create directories");
    assert.equal(report.tightened.length, 0);
  }
  {
    const { home, configDir } = newInstall();
    const ideas = join(home, ".local", "share", "herdr-webui", "ideas");
    mkdirSync(ideas, { recursive: true });
    chmodSync(ideas, 0o755);
    const p = planRestore(sameHomePayload(home, configDir, {}, [["data/ideas/alpha.jsonl", "data", "x"]]), { configDir, home, force: false });
    const report = applyPlan(p, { force: false, dryRun: true, now: NOW });
    assert.equal(statSync(ideas).mode & 0o777, 0o755, "dry-run must not chmod");
    assert.ok(report.tightened.includes(ideas), report.tightened.join(" | "));
  }
});

test("a <home>/..x directory for a key path is walked (dot-dot prefix is not dot-dot)", () => {
  const { home, configDir } = newInstall();
  const keyTarget = join(home, "..x", "ollama.key");
  mkdirSync(dirname(keyTarget), { recursive: true });
  writeFileSync(keyTarget, "OLD");
  chmodSync(keyTarget, 0o600); // outside the config root the key must already exist
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: keyTarget }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
  assert.deepEqual(p.refused, [], p.refused.join(" | "));
  const report = applyPlan(p, { dryRun: false, force: true, now: NOW });
  assert.equal(report.written.length, 2, report.written.join(" | "));
  assert.equal(readFileSync(join(home, "..x", "ollama.key"), "utf8"), "K");
});

test("the Claude-file refusal works across home forms (raw config path, symlinked home)", () => {
  const R = tmp();
  const L = join(tmp(), "home-link");
  symlinkSync(R, L);
  const configDir = join(L, ".config", "herdr-webui");
  // the credentials file does NOT exist: the real() fallback keeps the raw form, so only
  // a mapped comparison sees the collision
  const p = planRestore(payload(
    [["config/config.json", "config", JSON.stringify({ claudeCredentialsFile: join(L, ".claude", ".credentials.json"), ollamaKeyFile: join(R, ".claude", ".credentials.json") })], ["key/ollamaKeyFile", "key", "K"]],
    { home: L, homeReal: R, configDir },
  ), { configDir, home: L, force: false });
  assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a Claude credentials file"], p.refused.join(" | "));
  assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
});

// ---------- T4fix ----------

test("a key under a dotfiles-symlinked config root is planned (allowSymlink must use the real home form)", () => {
  const R = tmp();
  const L = join(tmp(), "home-link");
  symlinkSync(R, L);
  const dotfiles = join(R, "dotfiles", "hw");
  mkdirSync(dotfiles, { recursive: true });
  mkdirSync(join(R, ".config"), { recursive: true }); // the walk must REACH the symlink
  const configDir = join(L, ".config", "herdr-webui");
  symlinkSync(dotfiles, configDir);
  const p = planRestore(sameHomePayload(L, configDir, { ollamaKeyFile: join(configDir, "ollama.key") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home: L, force: false });
  assert.deepEqual(p.refused, []);
  assert.ok(relOf(p).includes("key/ollamaKeyFile"), relOf(p).join(" | "));
});

test("planner: hidden or login locations are refused for keys and the keyDir", () => {
  for (const sub of [".zshenv", ".ssh/authorized_keys", ".config/fish/conf.d/x.fish"]) {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(home, sub) }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a hidden or login-time path"], sub);
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { containers: { credentials: { keyDir: join(home, ".ssh") } } }, [["keydir/id.key", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["keydir/*: names a hidden or login-time path"], p.refused.join(" | "));
    assert.equal(relOf(p).some((r) => r.startsWith("keydir/")), false);
  }
});

test("planner: key targets with any hidden component outside the config root are refused; config-root and plain paths are allowed", () => {
  {
    const { home, configDir } = newInstall();
    for (const target of [
      join(home, ".pi", "agent", "extensions", "x.ts"),
      join(home, ".claude", "settings.json"),
      join(home, ".config", "git", "config"),
      join(home, ".local", "share", "applications", "x.desktop"),
      join(home, ".secrets", "ollama.key"),
    ]) {
      const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: target }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
      assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a hidden or login-time path"], target);
      assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
    }
  }
  {
    const { home, configDir } = newInstall();
    const existingKey = join(home, "keys", "ollama.key");
    mkdirSync(dirname(existingKey), { recursive: true });
    writeFileSync(existingKey, "OLD");
    chmodSync(existingKey, 0o600); // outside the config root the key must already exist
    const p = planRestore(sameHomePayload(home, configDir, {
      ollamaKeyFile: join(configDir, "ollama.key"),
      radiusKeyFile: existingKey,
      containers: { credentials: { keyDir: join(configDir, "container-keys") } },
    }, [
      ["key/ollamaKeyFile", "key", "K1"],
      ["key/radiusKeyFile", "key", "K2"],
      ["keydir/a.key", "key", "K3"],
    ]), { configDir, home, force: false });
    assert.deepEqual(p.refused, [], p.refused.join(" | "));
    assert.ok(relOf(p).includes("key/ollamaKeyFile"));
    assert.ok(relOf(p).includes("key/radiusKeyFile"));
    assert.ok(relOf(p).includes("keydir/a.key"));
  }
});

test("planner: a key target on a config state file is refused even when the file is not in the archive", () => {
  const { home, configDir } = newInstall();
  for (const state of ["push.json", "sessions.json"]) {
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(configDir, state) }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: names a state file"], `${state}: ${p.refused.join(" | ")}`);
  }
});

test("planner: a key or keydir entry larger than 4096 bytes is refused", () => {
  const { home, configDir } = newInstall();
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(home, "keys", "ollama.key") }, [
    ["key/ollamaKeyFile", "key", "K".repeat(4097)],
    ["keydir/big.key", "key", "K".repeat(4097)],
  ]), { configDir, home, force: false });
  assert.ok(p.refused.includes("key/ollamaKeyFile: too large"), p.refused.join(" | "));
  assert.ok(p.refused.includes("keydir/big.key: too large"), p.refused.join(" | "));
});

test("plan text from the archive or the config is sanitised (ESC, U+2028, U+202E, U+2066 never raw)", () => {
  const { home, configDir } = newInstall();
  const oldHome = join(home, "old-home");
  const planned = planRestore(payload(
    [["config/config.json", "config", configJson({
      ollamaKeyFile: `${oldHome}/k\u2066.key`,
      claudeUsageFile: "/opt/hw/u\u202eage.json",
      host: "h\u001b\u202ex",
      allowExternalBind: true,
    })]],
    { home: oldHome, homeReal: oldHome, configDir, omitted: [{ name: "na\u001bme", reason: "absent" }] },
  ), { configDir, home, force: false });
  const joined = [
    planned.leftOut.join("|"),
    planned.changes.map((c) => `${c.key}${c.from}${c.to}`).join("|"),
    planned.outside.map((o) => `${o.key}${o.value}`).join("|"),
    planned.refused.join("|"),
    planned.warnings.join("|"),
    planned.checkForHost.join("|"),
  ].join("|");
  assert.equal(joined.includes("\u001b"), false, JSON.stringify(joined));
  assert.equal(joined.includes("\u202e"), false);
  assert.equal(joined.includes("\u2066"), false);
  assert.equal(joined.includes("\u2028"), false);
  assert.ok(planned.checkForHost.some((s) => s.startsWith("host: ") && s.includes("?")), planned.checkForHost.join(" | "));
  assert.ok(planned.changes.some((c) => c.key === "ollamaKeyFile" && c.from.includes("?")), JSON.stringify(planned.changes));
  assert.ok(planned.outside.some((o) => o.value.includes("?")), JSON.stringify(planned.outside));
});

test("same-home restore with a symlinked home keeps the archive config bytes verbatim", () => {
  const R = tmp();
  const L = join(tmp(), "home-link");
  symlinkSync(R, L);
  const configDir = join(L, ".config", "herdr-webui");
  // the server wrote the config with the canonicalised home; the restore runs on the symlink form
  const bytes = JSON.stringify({ ollamaKeyFile: join(R, "keys", "k.key") });
  const p = planRestore(payload([["config/config.json", "config", bytes]], { home: L, homeReal: R, configDir }), { configDir, home: L, force: false });
  const cfg = p.writes.find((w) => w.rel === "config/config.json");
  assert.ok(cfg?.data.equals(Buffer.from(bytes)), "config bytes verbatim");
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.outside, []);
});

test("a key target equal to config.json's location is caught across home forms (symlinked home, absent config root)", () => {
  const R = tmp();
  const L = join(tmp(), "home-link");
  symlinkSync(R, L);
  const configDir = join(L, ".config", "herdr-webui"); // does not exist anywhere
  const p = planRestore(sameHomePayload(L, configDir, { ollamaKeyFile: join(configDir, "config.json") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home: L, force: false });
  assert.equal(p.refused.length, 1, p.refused.join(" | "));
  assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
});

test("a keyDir equal to the config root's realpath is refused (state directory via the symlink)", () => {
  const R = tmp();
  const L = join(tmp(), "home-link");
  symlinkSync(R, L);
  const dotfiles = join(R, "dotfiles", "hw");
  mkdirSync(dotfiles, { recursive: true });
  const configDir = join(L, ".config", "herdr-webui");
  mkdirSync(join(L, ".config"), { recursive: true });
  symlinkSync(dotfiles, configDir);
  const p = planRestore(sameHomePayload(L, configDir, { containers: { credentials: { keyDir: join(R, "dotfiles", "hw") } } }, [["keydir/sign.key", "key", "K"]]), { configDir, home: L, force: false });
  assert.deepEqual(p.refused, ["keydir/*: names a state directory"], p.refused.join(" | "));
  assert.equal(relOf(p).some((r) => r.startsWith("keydir/")), false);
});

test("a key or keydir target outside the config root is never CREATED: absent is refused, an existing 0600 file is planned", () => {
  // absent key target outside the config root
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(home, "keys", "ollama.key") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["key/ollamaKeyFile: outside the config root and absent; copy it by hand"], p.refused.join(" | "));
    assert.equal(relOf(p).includes("key/ollamaKeyFile"), false);
  }
  // present as a 0600 file outside the config root: planned
  {
    const { home, configDir } = newInstall();
    const t = join(home, "keys", "ollama.key");
    mkdirSync(dirname(t), { recursive: true });
    writeFileSync(t, "OLD");
    chmodSync(t, 0o600);
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: t }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, [], p.refused.join(" | "));
    assert.ok(relOf(p).includes("key/ollamaKeyFile"));
  }
  // absent under the config root is planned (restore may create it there)
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(configDir, "ollama.key") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, [], p.refused.join(" | "));
    assert.ok(relOf(p).includes("key/ollamaKeyFile"));
  }
  // keydir outside the config root: the present file is planned, the absent one refused
  {
    const { home, configDir } = newInstall();
    const kd = join(home, "kd");
    mkdirSync(kd, { recursive: true });
    writeFileSync(join(kd, "sign.key"), "S");
    chmodSync(join(kd, "sign.key"), 0o600);
    const p = planRestore(sameHomePayload(home, configDir, { containers: { credentials: { keyDir: kd } } }, [
      ["keydir/sign.key", "key", "S"],
      ["keydir/absent.key", "key", "A"],
    ]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["keydir/absent.key: outside the config root and absent; copy it by hand"], p.refused.join(" | "));
    assert.ok(relOf(p).includes("keydir/sign.key"));
    assert.equal(relOf(p).includes("keydir/absent.key"), false);
  }
  // a missing keyDir outside the config root refuses the whole group
  {
    const { home, configDir } = newInstall();
    const p = planRestore(sameHomePayload(home, configDir, { containers: { credentials: { keyDir: join(home, "missing-kd") } } }, [["keydir/sign.key", "key", "S"]]), { configDir, home, force: false });
    assert.deepEqual(p.refused, ["keydir/*: outside the config root and absent; copy it by hand"], p.refused.join(" | "));
    assert.equal(relOf(p).some((r) => r.startsWith("keydir/")), false);
  }
});

test("a symlink directory planted after planning is refused with the entry name in the pre-pass (key chain check names the entry)", () => {
  const { home, configDir } = newInstall();
  const keyDir = join(home, "keys");
  mkdirSync(keyDir, { recursive: true });
  writeFileSync(join(keyDir, "ollama.key"), "OLD");
  chmodSync(join(keyDir, "ollama.key"), 0o600);
  const p = planRestore(sameHomePayload(home, configDir, { ollamaKeyFile: join(keyDir, "ollama.key") }, [["key/ollamaKeyFile", "key", "K"]]), { configDir, home, force: false });
  assert.deepEqual(p.refused, [], p.refused.join(" | "));
  const other = tmp();
  writeFileSync(join(other, "through.key"), "THROUGH");
  rmSync(keyDir, { recursive: true });
  symlinkSync(other, keyDir);
  assert.throws(
    () => applyPlan(p, { dryRun: false, force: true, now: NOW }),
    (err: unknown) => err instanceof BackupError && err.message === "key/ollamaKeyFile: symlink in path; copy it by hand",
  );
  assert.equal(readFileSync(join(other, "through.key"), "utf8"), "THROUGH");
});

// ---------- lc98-w7: the work records (Sable N2) ----------

const recordsPayload = (records: Record<string, string>): Payload =>
  payload([["config/config.json", "config", "{}"], ...Object.entries(records).map(([n, d]): [string, "data", string] => [n, "data", d])]);
const dataDir = (home: string): string => join(home, ".local", "share", "herdr-webui");
const read = (home: string, rel: string): string | undefined => {
  try { return readFileSync(join(dataDir(home), rel), "utf8"); } catch { return undefined; }
};
const seed = (home: string, rel: string, text: string): void => {
  const file = join(dataDir(home), rel);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600 });
};
const restore = (i: { home: string; configDir: string }, records: Record<string, string>, force = false) => {
  const plan = planRestore(recordsPayload(records), { ...i, force });
  // config.json is not the subject here: it collides on a second run
  plan.writes = plan.writes.filter((w) => w.rel !== "config/config.json");
  plan.collisions = plan.collisions.filter((c) => !c.endsWith("config.json"));
  return { plan, report: applyPlan(plan, { force, dryRun: false }) };
};
const recordFiles = (home: string): Record<string, string> => Object.fromEntries(["queue", "work"].flatMap((top) =>
  snap(join(dataDir(home), top)).filter((f) => f.endsWith(".jsonl")).map((f) => [f.slice(dataDir(home).length + 1), readFileSync(f, "utf8")])));

test("records into an empty home: segments in order, then the live log as the next segment, never as the live log", () => {
  const i = newInstall();
  const { plan } = restore(i, {
    "data/queue/shop.jsonl": "live\ntorn",
    "data/queue/archive/shop/000007.jsonl": "seven\n",
    "data/queue/archive/shop/000003.jsonl": "three\n",
    "data/work/shop/log.jsonl": "work\ntorn",
  });
  assert.deepEqual(recordFiles(i.home), {
    "queue/archive/shop/000001.jsonl": "three\n",
    "queue/archive/shop/000002.jsonl": "seven\n",
    "queue/archive/shop/000003.jsonl": "live\n",
    "work/shop/log.jsonl": "work\n",
  });
  assert.equal(existsSync(join(dataDir(i.home), "queue", "shop.jsonl")), false);
  assert.deepEqual(plan.kept, []);
  for (const rel of ["queue", "queue/archive", "queue/archive/shop", "work", "work/shop"]) assert.equal(statSync(join(dataDir(i.home), rel)).mode & 0o777, 0o700, rel);
  for (const rel of ["queue/archive/shop/000001.jsonl", "work/shop/log.jsonl"]) assert.equal(statSync(join(dataDir(i.home), rel)).mode & 0o777, 0o600, rel);
});

test("records over existing ones: nothing is overwritten, also with force; new history takes the next free number", () => {
  const i = newInstall();
  seed(i.home, "queue/shop.jsonl", "host live\n");
  seed(i.home, "queue/archive/shop/000001.jsonl", "host one\n");
  seed(i.home, "queue/archive/shop/000004.jsonl", "host four\n");
  seed(i.home, "work/shop/log.jsonl", "host work\n");
  const { plan, report } = restore(i, {
    "data/queue/shop.jsonl": "backup live\n",
    "data/queue/archive/shop/000001.jsonl": "backup one\n",
    "data/work/shop/log.jsonl": "backup work\n",
  }, true);
  assert.deepEqual(recordFiles(i.home), {
    "queue/shop.jsonl": "host live\n",
    "queue/archive/shop/000001.jsonl": "host one\n",
    "queue/archive/shop/000004.jsonl": "host four\n",
    "queue/archive/shop/000005.jsonl": "backup one\n",
    "queue/archive/shop/000006.jsonl": "backup live\n",
    "work/shop/log.jsonl": "host work\n",
  });
  assert.deepEqual(plan.kept, ["data/work/shop/log.jsonl: a work log is already there; it is kept and the one in the backup is not restored"]);
  assert.deepEqual(report.preRestore.filter((p) => p.includes(".jsonl")), []);
});

test("records the host already holds are not added again: same host later, or a second run", () => {
  const i = newInstall();
  // after the backup the log was rotated (the old live file is segment 2) and both logs grew
  seed(i.home, "queue/archive/shop/000001.jsonl", "one\n");
  seed(i.home, "queue/archive/shop/000002.jsonl", "a\nb\nc\n");
  seed(i.home, "queue/shop.jsonl", "carry\n");
  seed(i.home, "queue/archive/docs/000001.jsonl", "kept\n");
  seed(i.home, "queue/docs.jsonl", "d\ne\n");
  seed(i.home, "work/shop/log.jsonl", "w\nx\n");
  const before = recordFiles(i.home);
  const backup = {
    "data/queue/archive/shop/000001.jsonl": "one\n",
    "data/queue/shop.jsonl": "a\nb\n",
    "data/queue/docs.jsonl": "d\n",
    "data/work/shop/log.jsonl": "w\n",
  };
  const { plan } = restore(i, backup);
  assert.deepEqual(recordFiles(i.home), before);
  assert.deepEqual(plan.kept.filter((k) => !k.includes("work log")), [
    "data/queue/archive/shop/000001.jsonl: already there",
    "data/queue/docs.jsonl: already there",
    "data/queue/shop.jsonl: already there",
  ]);
  assert.deepEqual(plan.collisions.filter((c) => c.includes(".jsonl")), []);

  const fresh = newInstall();
  restore(fresh, backup);
  const once = recordFiles(fresh.home);
  restore(fresh, backup);
  assert.deepEqual(recordFiles(fresh.home), once);
});

test("records: a live log copied in the middle of a rotation is restored once; an empty one not at all", () => {
  const i = newInstall();
  restore(i, { "data/queue/archive/shop/000001.jsonl": "a\nb\n", "data/queue/shop.jsonl": "a\nb\n", "data/queue/docs.jsonl": "torn", "data/work/docs/log.jsonl": "" });
  assert.deepEqual(recordFiles(i.home), { "queue/archive/shop/000001.jsonl": "a\nb\n" });
});

test("records: a file that appears between plan and apply is not replaced, and a second run adds after it", () => {
  const i = newInstall();
  const plan = planRestore(recordsPayload({ "data/queue/shop.jsonl": "backup\n" }), { ...i, force: false });
  seed(i.home, "queue/archive/shop/000001.jsonl", "late\n");
  plan.writes = plan.writes.filter((w) => w.rel !== "config/config.json");
  assert.throws(() => applyPlan(plan, { force: true, dryRun: false }), RestoreError);
  assert.equal(read(i.home, "queue/archive/shop/000001.jsonl"), "late\n");
  restore(i, { "data/queue/shop.jsonl": "backup\n" });
  assert.equal(read(i.home, "queue/archive/shop/000002.jsonl"), "backup\n");
});

test("records: history that cannot be read or is a symlink refuses that session's queue records, nothing else", () => {
  const i = newInstall();
  const other = tmp();
  mkdirSync(join(dataDir(i.home), "queue", "archive"), { recursive: true, mode: 0o700 });
  symlinkSync(other, join(dataDir(i.home), "queue", "archive", "shop"));
  symlinkSync(join(other, "x"), join(dataDir(i.home), "queue", "docs.jsonl"));
  const { plan } = restore(i, { "data/queue/shop.jsonl": "s\n", "data/queue/docs.jsonl": "d\n", "data/queue/web.jsonl": "w\n" });
  assert.deepEqual(recordFiles(i.home), { "queue/archive/web/000001.jsonl": "w\n" });
  assert.deepEqual(readdirSync(other), []);
  assert.equal(plan.refused.length, 2);
  assert.ok(plan.refused.every((r) => /^data\/queue\/(docs|shop)\.jsonl: the queue history on this host cannot be read/.test(r)), plan.refused.join("\n"));
});
