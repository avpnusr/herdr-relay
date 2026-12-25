// CLI runner [lc43]: `backup` and `restore` tie T1-T5 together. All output goes through
// the injected CliIo; every string that came from the archive or a config passes through
// safeText; the passphrase is never printed. Returns 0 ok, 1 failure, 2 usage.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { loadConfig } from "../config.ts";
import { collectState } from "./collect.ts";
import { BackupError, LIMITS, openArchive, sealArchive } from "./format.ts";
import { readPassphrase, type TtyIn, type TtyOut } from "./passphrase.ts";
import { safeText } from "./paths.ts";
import { serviceRunning } from "./probe.ts";
import { applyPlan, planRestore, RestoreError } from "./restore.ts";

export interface CliIo { out(s: string): void; err(s: string): void }

export interface CliSeams { home?: string; tty?: { input: TtyIn; output: TtyOut }; probe?: typeof serviceRunning; uid?: number; now?: () => Date; link?: typeof linkSync; chmod?: typeof chmodSync }

const BACKUP_USAGE = "usage: main.ts backup <file> [--no-secrets] [--passphrase-file <path>] [--force]";
const RESTORE_USAGE = "usage: main.ts restore <file> [--passphrase-file <path>] [--force] [--dry-run] [--skip-service-check]";
const GENERAL_USAGE = "usage: main.ts [serve | init | rotate | backup | restore]";

interface Args { file: string; passFile?: string; noSecrets: boolean; force: boolean; dryRun: boolean; skipServiceCheck: boolean }

// Strict parser: exactly one positional, only the flags of the command, values required
// where one is needed. Anything else is a usage error (exit 2, nothing else happens).
const parseArgs = (command: "backup" | "restore", rest: string[]): Args | string => {
  const allowed = command === "backup"
    ? new Set(["--no-secrets", "--passphrase-file", "--force"])
    : new Set(["--passphrase-file", "--force", "--dry-run", "--skip-service-check"]);
  const args: Args = { file: "", noSecrets: false, force: false, dryRun: false, skipServiceCheck: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg : arg.slice(0, eq);
      if (!allowed.has(name)) return `unknown flag ${name}`;
      if (name === "--no-secrets") {
        if (eq !== -1) return `${name} takes no value`;
        args.noSecrets = true;
      } else if (name === "--force") {
        if (eq !== -1) return `${name} takes no value`;
        args.force = true;
      } else if (name === "--dry-run") {
        if (eq !== -1) return `${name} takes no value`;
        args.dryRun = true;
      } else if (name === "--skip-service-check") {
        if (eq !== -1) return `${name} takes no value`;
        args.skipServiceCheck = true;
      } else {
        const value = eq === -1 ? rest[++i] : arg.slice(eq + 1);
        if (value === undefined || value === "") return "--passphrase-file needs a value";
        args.passFile = value;
      }
      continue;
    }
    if (args.file !== "") return "more than one file given";
    args.file = arg;
  }
  if (args.file === "") return "no file given";
  return args;
};

const writeOutput = (out: string, data: Buffer, force: boolean, link: typeof linkSync = linkSync, chmod: typeof chmodSync = chmodSync): void => {
  const dir = dirname(out);
  let dirSt;
  try { dirSt = statSync(dir); } catch { throw new BackupError("output directory not found"); }
  if (!dirSt.isDirectory()) throw new BackupError("output directory not found");
  const tmp = join(dir, `.${basename(out)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      for (let off = 0; off < data.length; ) off += writeSync(fd, data, off, data.length - off);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!force) {
      try {
        link(tmp, out); // fails when the name exists: the old file is never touched
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new BackupError("output exists, use --force");
        const code = (e as NodeJS.ErrnoException).code;
        // a stick or a network mount may refuse hard links: fall back to an exclusive copy
        if (code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS" || code === "EXDEV" || code === "EMLINK") {
          try {
            copyFileSync(tmp, out, constants.COPYFILE_EXCL);
          } catch (e2) {
            if ((e2 as NodeJS.ErrnoException).code === "EEXIST") throw new BackupError("output exists, use --force");
            throw new BackupError(`cannot write the output: ${(e2 as NodeJS.ErrnoException).code ?? "EIO"}`);
          }
          try {
            chmod(out, 0o600);
          } catch { /* FAT has no modes; the archive is encrypted */ }
        } else {
          throw new BackupError(`cannot write the output: ${code ?? "EIO"}`);
        }
      }
      unlinkSync(tmp);
    } else {
      let st;
      try { st = lstatSync(out); } catch { /* absent */ }
      if (st && (st.isSymbolicLink() || !st.isFile())) throw new BackupError("output is not a regular file");
      renameSync(tmp, out);
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* published or never created */ }
  }
};

const writeOutputGuarded = (out: string, data: Buffer, force: boolean, link: typeof linkSync, chmod: typeof chmodSync): void => {
  try {
    writeOutput(out, data, force, link, chmod);
  } catch (e) {
    if (e instanceof BackupError) throw e;
    // openSync EACCES/EROFS, writeSync/fsync ENOSPC, renameSync, chmod: one fixed error shape
    throw new BackupError(`cannot write the output: ${(e as NodeJS.ErrnoException).code ?? "EIO"}`);
  }
};

const runBackup = async (args: Args, env: NodeJS.ProcessEnv, io: CliIo, seams: CliSeams | undefined): Promise<number> => {
  const home = seams?.home ?? homedir();
  const defaultConfig = join(home, ".config", "herdr-webui", "config.json");
  const configPath = env.HERDR_WEBUI_CONFIG ?? defaultConfig;
  const uid = seams?.uid;
  let passphrase;
  try {
    passphrase = await readPassphrase({ file: args.passFile, confirm: true, minLength: 12, input: seams?.tty?.input, output: seams?.tty?.output, uid });
    const payload = collectState({ configPath, home, noSecrets: args.noSecrets, uid, now: seams?.now });
    const sealed = sealArchive(payload, passphrase);
    writeOutputGuarded(args.file, sealed, args.force, seams?.link ?? linkSync, seams?.chmod ?? chmodSync);
    const counts = { config: 0, data: 0, identity: 0, key: 0 };
    for (const f of payload.files) counts[f.cls]++;
    io.out(`Backup written: ${safeText(args.file)} (${sealed.length} bytes)`);
    io.out(`entries: config ${counts.config}, data ${counts.data}, identity ${counts.identity}, key ${counts.key}`);
    for (const f of payload.files) if (f.name.startsWith("keydir/")) io.out(`  ${safeText(f.name)}`);
    if (payload.manifest.omitted.length > 0) {
      io.out("Left out:");
      for (const o of payload.manifest.omitted) io.out(`  ${safeText(o.name)}: ${safeText(o.reason)}`);
    }
    if (payload.manifest.withSecrets) {
      io.out("The archive holds secrets (login token hash, VAPID private key, API key files). Keep it and its passphrase apart.");
    } else {
      io.out("Made with --no-secrets: no key or identity file is inside; the left-out list above is what you set up by hand.");
    }
    return 0;
  } finally {
    passphrase?.fill(0);
  }
};

const runRestore = async (args: Args, env: NodeJS.ProcessEnv, io: CliIo, seams: CliSeams | undefined): Promise<number> => {
  const home = seams?.home ?? homedir();
  const defaultConfig = join(home, ".config", "herdr-webui", "config.json");
  const configPath = env.HERDR_WEBUI_CONFIG ?? defaultConfig;
  const configDir = dirname(configPath);
  const uid = seams?.uid;

  // the service looks in its own config dir: a pinned HERDR_WEBUI_CONFIG elsewhere would
  // make the restore invisible to it
  if (!args.dryRun && env.HERDR_WEBUI_CONFIG !== undefined && resolve(env.HERDR_WEBUI_CONFIG) !== resolve(defaultConfig)) {
    throw new BackupError(`HERDR_WEBUI_CONFIG points elsewhere than the service's config (${defaultConfig}); the service would not find the restore. Unset it, or use --dry-run.`);
  }

  let bytes: Buffer;
  let st;
  try { st = lstatSync(args.file); } catch { throw new BackupError("backup file not found"); }
  if (st.isSymbolicLink() || !st.isFile()) throw new BackupError("not a backup file");
  if (st.size > LIMITS.file) throw new BackupError("backup file is too large");
  bytes = readFileSync(args.file);

  let passphrase;
  try {
    passphrase = await readPassphrase({ file: args.passFile, confirm: false, input: seams?.tty?.input, output: seams?.tty?.output, uid });
    const payload = openArchive(bytes, passphrase);
    const plan = planRestore(payload, { configDir, home, force: args.force, uid });

    if (!args.skipServiceCheck) {
      let port: number;
      let host: string | undefined;
      try {
        const cur = loadConfig(configPath, home);
        port = cur.port;
        host = cur.host;
      } catch {
        // no current config (fresh host): the plan's VALIDATED REWRITTEN config is the truth
        port = plan.listen.port;
        host = plan.listen.host;
      }
      const running = await (seams?.probe ?? serviceRunning)({ port, host });
      if (running) {
        throw new BackupError(`the service answers on port ${port}: stop it first (systemctl --user stop herdr-webui), or pass --skip-service-check.`);
      }
    }

    if (!args.force && plan.collisions.length > 0) {
      io.err("error: existing files, use --force:");
      for (const c of plan.collisions) io.err(`  ${safeText(c)}`);
      return 1;
    }

    const report = applyPlan(plan, { force: args.force, dryRun: args.dryRun, uid, now: seams?.now });

    io.out(`Restore from ${safeText(args.file)}`);
    if (args.dryRun) io.out("DRY RUN: nothing was written.");
    if (report.written.length > 0) {
      io.out(args.dryRun ? "Would write:" : "Written:");
      for (const w of report.written) io.out(`  ${safeText(w)}`);
    }
    if (plan.changes.length > 0) {
      io.out("Config rewritten for this home:");
      for (const c of plan.changes) io.out(`  ${c.key}: ${c.from} -> ${c.to}`);
    }
    if (plan.outside.length > 0) {
      io.out("Check these values, they are outside the old home:");
      for (const o of plan.outside) io.out(`  ${o.key}: ${o.value}`);
    }
    if (plan.refused.length > 0) {
      io.out("NOT restored:");
      for (const r of plan.refused) io.out(`  ${r}`);
    }
    if (plan.kept.length > 0) {
      io.out("Records this host keeps as they are:");
      for (const k of plan.kept) io.out(`  ${k}`);
    }
    if (plan.writes.some((w) => w.kind === "history" && w.rel.startsWith("data/queue/"))) {
      io.out("The queue log comes back as history only: nothing in it is delivered again. Assign open work again.");
    }
    if (plan.leftOut.length > 0) {
      io.out("Left out of the backup (set up by hand):");
      for (const l of plan.leftOut) io.out(`  ${l}`);
    }
    if (report.tightened.length > 0) {
      io.out(args.dryRun ? "Directories that would be tightened to 0700:" : "Directories tightened to 0700:");
      for (const t of report.tightened) io.out(`  ${safeText(t)}`);
    }
    if (report.preRestore.length > 0) {
      io.out(".pre-restore copies (they hold the OLD secrets, delete them when you have verified the new host):");
      for (const p of report.preRestore) io.out(`  ${safeText(p)}`);
    }
    for (const w of plan.warnings) io.out(w);
    if (plan.checkForHost.length > 0) {
      io.out("Check for the new host (copied from the source as is):");
      for (const c of plan.checkForHost) io.out(`  ${c}`);
    }
    io.out("Next steps:");
    io.out('1. The login token, the VAPID key and the push subscriptions are now the same on both machines: stop or disable the service on the old host (or run "rotate" on one of them), otherwise every alert is sent twice and both hosts accept the same token.');
    io.out('2. Set up the service (setup wizard or deploy/install.sh); run "node src/server/main.ts init" if no login was restored (config/token.hash is not among the written files).');
    io.out("3. Start the service.");
    io.out("4. If you use the quota guard, re-run deploy/quota-guard/install.sh and restart your pi sessions.");
    return 0;
  } finally {
    passphrase?.fill(0);
  }
};

export async function runBackupCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo, seams?: CliSeams): Promise<number> {
  try {
    const command = argv[0];
    if (command !== "backup" && command !== "restore") {
      io.err(GENERAL_USAGE);
      return 2;
    }
    const parsed = parseArgs(command, argv.slice(1));
    if (typeof parsed === "string") {
      io.err(command === "backup" ? BACKUP_USAGE : RESTORE_USAGE);
      return 2;
    }
    return command === "backup" ? await runBackup(parsed, env, io, seams) : await runRestore(parsed, env, io, seams);
  } catch (e) {
    if (e instanceof RestoreError) {
      io.err(`error: ${safeText(e.message)}`);
      if (e.report.written.length > 0) {
        io.err("written so far:");
        for (const w of e.report.written) io.err(`  ${safeText(w)}`);
      }
      if (e.report.preRestore.length > 0) {
        io.err(".pre-restore copies:");
        for (const p of e.report.preRestore) io.err(`  ${safeText(p)}`);
      }
      io.err("Nothing was rolled back. Fix the cause and run the same command again with --force; it is safe to repeat.");
      return 1;
    }
    if (e instanceof BackupError) {
      io.err(`error: ${safeText(e.message)}`);
      return 1;
    }
    io.err("error: unexpected failure");
    return 1;
  }
}
