// tests create directories with the default mode: pin a restrictive umask so the
// walk checks (mode & 0o022) see plain 0755 directories regardless of the environment
process.umask(0o022);
// CLI runner tests [lc43]: everything through runBackupCli with temp homes, a temp
// passphrase file and an injected probe. No real home, no real config, no network.
import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBackupCli } from "./cli.ts";
import { openArchive, sealArchive, type Manifest, type Payload } from "./format.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-bcli-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const PW = "correct-horse-battery";
const CONFIG_DIR = (home: string): string => join(home, ".config", "herdr-webui");
const CONFIG_PATH = (home: string): string => join(CONFIG_DIR(home), "config.json");
const DATA_ROOT = (home: string): string => join(home, ".local", "share", "herdr-webui");

// A temp old home: minimal valid config plus token.hash, one key file, one ideas file, activity.
const makeHome = (o: { withKey?: boolean; extra?: Record<string, unknown> } = {}): string => {
  const home = tmp();
  mkdirSync(CONFIG_DIR(home), { recursive: true });
  const cfg: Record<string, unknown> = { host: "127.0.0.1", ...o.extra };
  if (o.withKey !== false) {
    const keyPath = join(home, "keys", "ollama.key");
    mkdirSync(dirname(keyPath), { recursive: true });
    writeFileSync(keyPath, "KEY-1");
    chmodSync(keyPath, 0o600);
    cfg.ollamaKeyFile = keyPath;
  }
  writeFileSync(CONFIG_PATH(home), JSON.stringify(cfg));
  writeFileSync(join(CONFIG_DIR(home), "token.hash"), "tok-hash-1");
  mkdirSync(join(DATA_ROOT(home), "ideas"), { recursive: true });
  mkdirSync(join(DATA_ROOT(home), "activity"), { recursive: true });
  writeFileSync(join(DATA_ROOT(home), "ideas", "alpha.jsonl"), "idea one\n");
  writeFileSync(join(DATA_ROOT(home), "activity", "events.jsonl"), "event one\n");
  return home;
};

const passFile = (dir: string, pw: string = PW): string => {
  const p = join(dir, "pw.txt");
  writeFileSync(p, `${pw}\n`);
  chmodSync(p, 0o600);
  return p;
};

const makeIo = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out: (s: string) => out.push(s), err: (s: string) => err.push(s), outText: () => out.join(""), errText: () => err.join(""), all: () => out.join("") + err.join("") };
};

const probeOff = async (): Promise<boolean> => false;

const craftPayload = (home: string, configObj: Record<string, unknown>): Payload => ({
  manifest: {
    version: 1,
    createdAt: "2026-12-12T10:00:00.000Z",
    withSecrets: true,
    tool: "herdr-webui-test",
    home,
    homeReal: home,
    configDir: join(home, ".config", "herdr-webui"),
    omitted: [],
  } satisfies Manifest,
  files: [{ name: "config/config.json", cls: "config", data: Buffer.from(JSON.stringify(configObj)) }],
});

test("backup then restore into a second temp home restores all files (round trip, --passphrase-file, path rewriting between the two homes)", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);

  const io1 = makeIo();
  const code1 = await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io1, { home: oldHome, probe: probeOff });
  assert.equal(code1, 0, io1.errText());
  assert.ok(io1.outText().includes(`Backup written: ${out}`));

  const io2 = makeIo();
  // the key target sits outside the config root: restore never creates it there, so the
  // 0600 file must already exist (then --force replaces it)
  const newKey = join(newHome, "keys", "ollama.key");
  mkdirSync(dirname(newKey), { recursive: true });
  writeFileSync(newKey, "OLD");
  chmodSync(newKey, 0o600);
  const code2 = await runBackupCli(["restore", out, "--passphrase-file", pw, "--force"], {}, io2, { home: newHome, probe: probeOff });
  assert.equal(code2, 0, io2.errText());

  const newConfig = CONFIG_PATH(newHome);
  assert.equal(readFileSync(join(CONFIG_DIR(newHome), "token.hash")).toString(), "tok-hash-1");
  assert.equal(readFileSync(join(DATA_ROOT(newHome), "ideas", "alpha.jsonl")).toString(), "idea one\n");
  assert.equal(readFileSync(join(newHome, "keys", "ollama.key")).toString(), "KEY-1");
  assert.equal(statSync(join(CONFIG_DIR(newHome), "token.hash")).mode & 0o777, 0o600);
  assert.equal(statSync(join(newHome, "keys", "ollama.key")).mode & 0o777, 0o600);
  const cfgText = readFileSync(newConfig).toString();
  assert.ok(cfgText.includes(newHome), "config points at the new home");
  assert.ok(!cfgText.includes(oldHome), "no old home left in the config");
});

test("backup refuses an existing output without --force and never clobbers it", async () => {
  const home = makeHome();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  writeFileSync(out, "ORIGINAL");
  const pw = passFile(archiveDir);
  const io = makeIo();
  const code = await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io, { home, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("output exists, use --force"));
  assert.equal(readFileSync(out).toString(), "ORIGINAL");
});

test("backup --force replaces an existing regular output but refuses a symlink or directory as output", async () => {
  const home = makeHome();
  const archiveDir = tmp();
  const pw = passFile(archiveDir);
  const out = join(archiveDir, "backup.hwbak");
  writeFileSync(out, "OLD");
  const io = makeIo();
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw, "--force"], {}, io, { home, probe: probeOff }), 0);
  assert.equal(readFileSync(out).subarray(0, 6).toString(), "HWBAK1");

  const target = join(archiveDir, "target.txt");
  writeFileSync(target, "TARGET");
  const link = join(archiveDir, "link.hwbak");
  symlinkSync(target, link);
  const io2 = makeIo();
  assert.equal(await runBackupCli(["backup", link, "--passphrase-file", pw, "--force"], {}, io2, { home, probe: probeOff }), 1);
  assert.ok(io2.errText().includes("output is not a regular file"));
  assert.equal(readFileSync(target).toString(), "TARGET");

  const dir = join(archiveDir, "dir.hwbak");
  mkdirSync(dir);
  const io3 = makeIo();
  assert.equal(await runBackupCli(["backup", dir, "--passphrase-file", pw, "--force"], {}, io3, { home, probe: probeOff }), 1);
  assert.ok(io3.errText().includes("output is not a regular file"));
});

test("--no-secrets archive contains no secret entry and the summary lists what was left out", async () => {
  const home = makeHome();
  mkdirSync(join(CONFIG_DIR(home), "container-keys"), { recursive: true });
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key"), "SIGN");
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  const io = makeIo();
  const code = await runBackupCli(["backup", out, "--no-secrets", "--passphrase-file", pw], {}, io, { home, probe: probeOff });
  assert.equal(code, 0, io.errText());
  assert.ok(io.outText().includes("Made with --no-secrets"));
  assert.ok(io.outText().includes("config/token.hash: left out by --no-secrets"));
  assert.ok(io.outText().includes("keydir/*: left out by --no-secrets"));
  const payload = openArchive(readFileSync(out), Buffer.from(PW));
  assert.equal(payload.manifest.withSecrets, false);
  for (const f of payload.files) {
    assert.ok(!f.name.startsWith("key/") && !f.name.startsWith("keydir/"), `${f.name} must not be in a --no-secrets archive`);
    assert.ok(f.name !== "config/token.hash" && f.name !== "config/vapid.json" && f.name !== "config/push.json", f.name);
  }
});

test("backup passphrase shorter than 12 characters is refused", async () => {
  const home = makeHome();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir, "short");
  const io = makeIo();
  const code = await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io, { home, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("at least 12"));
  assert.ok(!existsSync(out));
});

test("backup lists every keydir entry name in the summary", async () => {
  const home = makeHome();
  mkdirSync(join(CONFIG_DIR(home), "container-keys"), { recursive: true });
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "sign.key"), "SIGN");
  writeFileSync(join(CONFIG_DIR(home), "container-keys", "rotate.key"), "ROT");
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  const io = makeIo();
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io, { home, probe: probeOff }), 0);
  assert.ok(io.outText().includes("keydir/sign.key"));
  assert.ok(io.outText().includes("keydir/rotate.key"));
});

test("restore refuses while the probe says running, and --skip-service-check overrides", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: async () => true });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("the service answers on port"));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));

  const io2 = makeIo();
  const code2 = await runBackupCli(["restore", out, "--passphrase-file", pw, "--skip-service-check"], {}, io2, { home: newHome, probe: async () => true });
  assert.equal(code2, 0, io2.errText());
  assert.ok(existsSync(CONFIG_PATH(newHome)));
});

test("restore refuses when HERDR_WEBUI_CONFIG points elsewhere, but not with --dry-run", async () => {
  const oldHome = makeHome({ withKey: false });
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const elsewhere = join(tmp(), "elsewhere", "config.json");
  const env = { HERDR_WEBUI_CONFIG: elsewhere };
  const io = makeIo();
  const code = await runBackupCli(["restore", out], env, io, { home: newHome, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("points elsewhere"));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));

  const io2 = makeIo();
  const code2 = await runBackupCli(["restore", out, "--dry-run", "--passphrase-file", pw], env, io2, { home: newHome, probe: probeOff });
  assert.equal(code2, 0, io2.errText());
  assert.ok(io2.outText().includes("DRY RUN: nothing was written."));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));
});

test("wrong passphrase prints only the fixed text, exit 1, nothing written", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const wrong = passFile(archiveDir, "a-totally-different-passphrase");
  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", wrong], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 1);
  assert.equal(io.errText(), "error: wrong passphrase or damaged file");
  assert.ok(!io.all().includes(PW));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));
});

test("a damaged file prints the same fixed text", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  writeFileSync(out, Buffer.from("this is not a backup file at all, just noise"));
  const pw = passFile(archiveDir);
  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("wrong passphrase or damaged file"));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));
});

test("restore without --force lists collisions and writes nothing; with --force the .pre-restore copies are listed with the delete note", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  mkdirSync(CONFIG_DIR(newHome), { recursive: true });
  writeFileSync(join(CONFIG_DIR(newHome), "token.hash"), "OLD");
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.all().includes("existing files, use --force:"));
  assert.ok(io.all().includes(join(CONFIG_DIR(newHome), "token.hash")));
  assert.equal(readFileSync(join(CONFIG_DIR(newHome), "token.hash")).toString(), "OLD");
  assert.ok(!existsSync(CONFIG_PATH(newHome)));

  const io2 = makeIo();
  const code2 = await runBackupCli(["restore", out, "--passphrase-file", pw, "--force"], {}, io2, { home: newHome, probe: probeOff });
  assert.equal(code2, 0, io2.errText());
  assert.ok(io2.outText().includes(".pre-restore copies"));
  assert.ok(io2.outText().includes("delete them when you have verified the new host"));
  const copies = readdirSync(CONFIG_DIR(newHome)).filter((n) => n.startsWith("token.hash.pre-restore-"));
  assert.equal(copies.length, 1);
  assert.equal(readFileSync(join(CONFIG_DIR(newHome), copies[0])).toString(), "OLD");
});

test("--dry-run writes nothing and says so", async () => {
  const oldHome = makeHome({ withKey: false });
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--dry-run", "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 0, io.errText());
  assert.ok(io.outText().includes("DRY RUN: nothing was written."));
  assert.ok(io.outText().includes("Would write:"));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));
  assert.ok(!existsSync(join(newHome, ".local")));
});

test("the passphrase never appears in io output", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  const io1 = makeIo();
  const code1 = (await runBackupCli(["backup", out, "--passphrase-file", pw, "--force"], {}, io1, { home: oldHome, probe: probeOff }));
  assert.equal(code1, 0);
  const io2 = makeIo();
  const code2 = (await runBackupCli(["restore", out, "--passphrase-file", pw, "--force"], {}, io2, { home: newHome, probe: probeOff }));
  assert.equal(code2, 0);
  assert.ok(!io1.all().includes(PW));
  assert.ok(!io2.all().includes(PW));
});

test("restore output contains the written files, the rewritten lines, the left-out list, check-for-new-host keys and the next steps (stop the old host, init)", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 0, io.errText());
  const t = io.outText();
  assert.ok(t.includes("Written:"));
  assert.ok(t.includes(join(CONFIG_DIR(newHome), "token.hash")));
  assert.ok(t.includes("Config rewritten for this home:"));
  assert.ok(t.includes("ollamaKeyFile:"));
  assert.ok(t.includes(newHome));
  assert.ok(t.includes("Left out of the backup (set up by hand):"));
  assert.ok(t.includes("config/push.json: absent"));
  assert.ok(t.includes("Check for the new host (copied from the source as is):"));
  assert.ok(t.includes('host: "127.0.0.1"'));
  assert.ok(t.includes("Next steps:"));
  assert.ok(t.includes("stop or disable the service on the old host"));
  assert.ok(t.includes("init"));
});

test("archive-derived text with ESC and U+202E in a config value never reaches io raw", async () => {
  const evil = "/tmp/\u001b[31m\u202Eevil";
  const oldHome = makeHome({ withKey: false, extra: { sessionPath: `/tmp/ok:${evil}` } });
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 0, io.errText());
  assert.ok(io.all().includes("Check these values, they are outside the old home:"));
  assert.ok(!io.all().includes("\u001b"), "ESC reached the output raw");
  assert.ok(!io.all().includes("\u202E"), "U+202E reached the output raw");
});

test("usage errors exit 2: no file, two files, unknown flag, --dry-run on backup, --no-secrets on restore, --passphrase-file without value", async () => {
  const archiveDir = tmp();
  const a = join(archiveDir, "a.hwbak");
  const b = join(archiveDir, "b.hwbak");
  const cases: string[][] = [
    ["backup"],
    ["backup", a, b],
    ["backup", a, "--bogus"],
    ["backup", a, "--dry-run"],
    ["restore", a, "--no-secrets"],
    ["backup", a, "--passphrase-file"],
    ["frobnicate"],
    // boolean flags never take a value
    ["backup", a, "--force=x"],
    ["restore", a, "--dry-run=1"],
    // anything dash-leading that is not a known flag is a usage error
    ["restore", a, "-h"],
    ["backup", "-x"],
    ["backup", a, "--"],
  ];
  for (const argv of cases) {
    const io = makeIo();
    const code = await runBackupCli(argv, {}, io, { home: tmp(), probe: probeOff });
    assert.equal(code, 2, `argv ${JSON.stringify(argv)}: ${io.errText()}`);
    assert.ok(io.errText().includes("usage"), JSON.stringify(argv));
    assert.equal(io.outText(), "", JSON.stringify(argv));
  }
  // a file whose name starts with "-" must be given as ./-name: the dash form is usage,
  // the ./ form reaches the file handling (exit 1: not found)
  const ioDash = makeIo();
  assert.equal(await runBackupCli(["backup", "-weird"], {}, ioDash, { home: tmp(), probe: probeOff }), 2);
  const ioDot = makeIo();
  assert.equal(await runBackupCli(["backup", "./-weird"], {}, ioDot, { home: tmp(), probe: probeOff }), 1);
  assert.ok(!ioDot.errText().includes("usage"));
});

test("an unexpected exception prints no stack", async () => {
  const oldHome = makeHome();
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, {
    home: newHome,
    probe: async () => { throw new Error("boom-secret"); },
  });
  assert.equal(code, 1);
  assert.equal(io.errText(), "error: unexpected failure");
  assert.ok(!io.all().includes("boom"));
  assert.ok(!existsSync(CONFIG_PATH(newHome)));
});

test("spawn: main.ts backup without a file exits 2 with usage on stderr and does not listen", () => {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const home = tmp();
  const r = spawnSync(process.execPath, [join(repoRoot, "src", "server", "main.ts"), "backup"], {
    cwd: repoRoot,
    env: { ...process.env, HOME: home, HERDR_WEBUI_CONFIG: join(home, "cfg.json") },
    timeout: 15000,
    encoding: "utf8",
  });
  assert.equal(r.status, 2, `stderr: ${r.stderr}`);
  assert.ok(r.stderr.includes("usage"));
  assert.equal(r.error, undefined);
});

test("backup falls back to copy when the output location refuses hard links (EPERM), keeps EEXIST behaviour and maps other errors", async () => {
  const home = makeHome();
  const archiveDir = tmp();
  const pw = passFile(archiveDir);
  const eperm = (): void => { const e = new Error("no links") as NodeJS.ErrnoException; e.code = "EPERM"; throw e; };
  const out = join(archiveDir, "backup.hwbak");
  const io = makeIo();
  const code = await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io, { home, probe: probeOff, link: eperm });
  assert.equal(code, 0, io.errText());
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(openArchive(readFileSync(out), Buffer.from(PW)).manifest.withSecrets, true);
  assert.equal(readdirSync(archiveDir).filter((n) => n.endsWith(".tmp")).length, 0, "temp removed");

  // EEXIST (from link or the copy) keeps the output untouched
  const out2 = join(archiveDir, "exists.hwbak");
  writeFileSync(out2, "ORIGINAL");
  const io2 = makeIo();
  const code2 = await runBackupCli(["backup", out2, "--passphrase-file", pw], {}, io2, { home, probe: probeOff, link: eperm });
  assert.equal(code2, 1);
  assert.ok(io2.errText().includes("output exists, use --force"));
  assert.equal(readFileSync(out2).toString(), "ORIGINAL");
  assert.equal(readdirSync(archiveDir).filter((n) => n.endsWith(".tmp")).length, 0, "temp removed");

  // every other error becomes a fixed BackupError with the errno code
  const enospc = (): void => { const e = new Error("full") as NodeJS.ErrnoException; e.code = "ENOSPC"; throw e; };
  const io3 = makeIo();
  const code3 = await runBackupCli(["backup", join(archiveDir, "full.hwbak"), "--passphrase-file", pw], {}, io3, { home, probe: probeOff, link: enospc });
  assert.equal(code3, 1);
  assert.ok(io3.errText().includes("cannot write the output: ENOSPC"));
  assert.equal(existsSync(join(archiveDir, "full.hwbak")), false);
  assert.equal(readdirSync(archiveDir).filter((n) => n.endsWith(".tmp")).length, 0, "temp removed");
});

test("restore on a fresh host probes the port from the plan's rewritten config (no unexpected failure)", async () => {
  const oldHome = makeHome({ withKey: false, extra: { port: 8123 } });
  writeFileSync(CONFIG_PATH(oldHome), JSON.stringify({ port: 8123, containers: { roots: [join(oldHome, "workspaces")] } }));
  // the new home sits INSIDE the old config's container root: the RAW config fails
  // validateConfig against it, only the rewritten one validates
  const newHome = join(oldHome, "workspaces", "newhost");
  mkdirSync(newHome, { recursive: true }); // restore requires an existing home
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  let seenPort = 0;
  const probe = async (o: { port: number }): Promise<boolean> => { seenPort = o.port; return false; };
  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe });
  assert.equal(code, 0, io.errText());
  assert.equal(seenPort, 8123);
  assert.ok(!io.errText().includes("unexpected failure"), io.errText());
  assert.ok(existsSync(CONFIG_PATH(newHome)));
});

test("archive-derived error text is sanitised (ESC, CSI, U+009B, U+202E never raw)", async () => {
  const newHome = tmp();
  const archiveDir = tmp();
  const out = join(archiveDir, "evil.hwbak");
  const pw = passFile(archiveDir);
  const evil = craftPayload("/home/old", { "ev\u001b]0;x\u009bil": 1, "bogus\u202e": 2 });
  writeFileSync(out, sealArchive(evil, Buffer.from(PW)));
  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 1);
  assert.ok(io.errText().includes("config.json is invalid after the home rewrite"), io.errText());
  assert.ok(!io.all().includes("\u001b"), "ESC reached the output raw");
  assert.ok(!io.all().includes("\u009b"), "U+009B reached the output raw");
  assert.ok(!io.all().includes("\u202e"), "U+202E reached the output raw");
});

test("dry-run lists directories that would be tightened under that label", async () => {
  const oldHome = makeHome({ withKey: false });
  const newHome = tmp();
  const ideas = join(DATA_ROOT(newHome), "ideas");
  mkdirSync(ideas, { recursive: true });
  chmodSync(ideas, 0o755);
  const archiveDir = tmp();
  const out = join(archiveDir, "backup.hwbak");
  const pw = passFile(archiveDir);
  assert.equal(await runBackupCli(["backup", out, "--passphrase-file", pw], {}, makeIo(), { home: oldHome, probe: probeOff }), 0);

  const io = makeIo();
  const code = await runBackupCli(["restore", out, "--dry-run", "--passphrase-file", pw], {}, io, { home: newHome, probe: probeOff });
  assert.equal(code, 0, io.errText());
  assert.ok(io.outText().includes("Directories that would be tightened to 0700:"), io.outText());
  assert.ok(io.outText().includes(ideas));
  assert.equal(statSync(ideas).mode & 0o777, 0o755, "dry-run must not chmod");
});

test("a chmod failure after the copy fallback is best-effort (FAT); any other fs error becomes 'cannot write the output: <errno>'", async () => {
  const home = makeHome();
  const archiveDir = tmp();
  const pw = passFile(archiveDir);
  const epermLink = (): void => { const e = new Error("no links") as NodeJS.ErrnoException; e.code = "EPERM"; throw e; };
  const epermChmod = (): void => { const e = new Error("FAT") as NodeJS.ErrnoException; e.code = "EPERM"; throw e; };
  const out = join(archiveDir, "fat.hwbak");
  const io = makeIo();
  const code = await runBackupCli(["backup", out, "--passphrase-file", pw], {}, io, { home, probe: probeOff, link: epermLink, chmod: epermChmod });
  assert.equal(code, 0, io.errText());
  assert.ok(existsSync(out), "the archive must exist despite the chmod failure");
  assert.equal(statSync(out).mode & 0o777, 0o600, "the copy already carries 0600 from the temp file");
  assert.equal(readdirSync(archiveDir).filter((n) => n.endsWith(".tmp")).length, 0, "temp removed");

  // an unwritable output directory: the temp open fails EACCES -> fixed text, exit 1
  const ro = join(archiveDir, "ro");
  mkdirSync(ro);
  chmodSync(ro, 0o500);
  const io2 = makeIo();
  const code2 = await runBackupCli(["backup", join(ro, "x.hwbak"), "--passphrase-file", pw], {}, io2, { home, probe: probeOff });
  assert.equal(code2, 1);
  assert.ok(io2.errText().includes("cannot write the output: EACCES"), io2.errText());
  assert.equal(existsSync(join(ro, "x.hwbak")), false);
  assert.equal(readdirSync(archiveDir).filter((n) => n.endsWith(".tmp")).length, 0, "temp removed");
  chmodSync(ro, 0o700); // let the cleanup remove the tree
});
