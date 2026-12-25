// Restore planner [lc43]: decides every target, rewrite and refusal WITHOUT touching the
// disk except reads (lstat/realpath). The applier (T4b) executes the plan in the same file.
import { chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, statSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { configWarnings, validateConfig } from "../config.ts";
import { readPrivateBuffer } from "../privatefile.ts";
import { segmentNames } from "../queuerotate.ts";
import { BackupError, type Payload, type PayloadFile } from "./format.ts";
import { isAllowedEntry, keyPathProblem, keyTargetProblem, rewriteConfig, safeText, type Change } from "./paths.ts";
import { componentProblem } from "./pathwalk.ts";

// rel = the archive entry name; "history" (queue and work logs) only ever creates a file, also with --force
export interface PlannedWrite { target: string; rel: string; data: Buffer; order: number; kind: "state" | "key" | "history" }

export interface Plan {
  writes: PlannedWrite[]; // sorted by order, then rel
  changes: Change[]; // the config rewrite, printed to the owner
  outside: { key: string; value: string }[]; // absolute values not under the old home ("check them")
  leftOut: string[]; // manifest.omitted as "<name>: <reason>"
  refused: string[]; // entries not restored, with a fixed reason (key problems, unreadable history)
  kept: string[]; // work records not written because the host's own file stays
  collisions: string[]; // existing targets (only filled when force is false)
  warnings: string[]; // configWarnings of the rewritten config
  checkForHost: string[]; // `key: <JSON value>` for host, allowExternalBind, cookieSecure, allowedOrigins, allowedHosts that are present
  stateRoots: { config: string; data: string };
  homeReal: string;
  listen: { port: number; host: string }; // port/host of the VALIDATED rewritten config
}

// the write order (spec "Roots, write order"): config.json always last
const ORDER: Record<string, number> = {
  "config/token.hash": 30,
  "config/push.json": 31,
  "config/vapid.json": 32,
  "config/settings.json": 40,
  "config/config.json": 50,
};

const STATE_FILE_BASES = ["config.json", "settings.json", "token.hash", "vapid.json", "push.json", "install.json", "session-backends.json", "container-claude-token"];

// An entry name from the archive is printed ONLY as quoted JSON, cut at 80 chars (safeText
// first: a cut must never split a control character back into the output).
const quote = (name: string): string => safeText(JSON.stringify(name)).slice(0, 80);

// The location a path really names (realpath of the parent, last component kept), for
// target-vs-target comparisons. Falls back to resolve() when the parent does not exist.
const real = (p: string): string => {
  try { return join(realpathSync(dirname(p)), basename(p)); } catch { return resolve(p); }
};

const RECORD_MAX = 16 * 1024 * 1024; // the readers' own limit
const QUEUE_REL = /^data\/queue\/(?:([^/]+)\.jsonl|archive\/([^/]+)\/([0-9]+)\.jsonl)$/;

/** Only whole lines: a log copied while it was written ends in a torn one. */
const wholeLines = (data: Buffer): Buffer => data.subarray(0, data.lastIndexOf(10) + 1);

/** lc98-w7 (Sable N2). A queue log from a backup has lost every `sent` and `done` since: written back as the
 *  live log it would be delivered again. So it and the old segments only ever become NEW archive segments. */
function planRecords(files: PayloadFile[], dataRoot: string, homeReal: string, uid: number): { writes: PlannedWrite[]; kept: string[]; refused: string[] } {
  const writes: PlannedWrite[] = [];
  const kept: string[] = [];
  const refused: string[] = [];
  const bySession = new Map<string, { f: PayloadFile; live: boolean; n: number }[]>();
  for (const f of files) {
    if (f.name.startsWith("data/work/")) {
      const target = join(dataRoot, f.name.slice("data/".length));
      let there = true;
      try { lstatSync(target); } catch { there = false; }
      const data = wholeLines(f.data);
      if (there) kept.push(`${f.name}: a work log is already there; it is kept and the one in the backup is not restored`);
      else if (data.length > 0) writes.push({ target, rel: f.name, data, order: 20, kind: "history" });
      continue;
    }
    const m = QUEUE_REL.exec(f.name);
    if (!m) continue;
    const session = (m[1] ?? m[2])!;
    let list = bySession.get(session);
    if (!list) bySession.set(session, (list = []));
    list.push({ f, live: m[1] !== undefined, n: Number(m[3] ?? 0) });
  }

  for (const [session, list] of bySession) {
    const folder = join(dataRoot, "queue", "archive", session);
    const held: Buffer[] = []; // what the history has once this plan is applied
    let last = 0;
    let unreadable = componentProblem(join(folder, "x"), homeReal, { uid }) !== undefined;
    const hold = (file: string): void => {
      const r = readPrivateBuffer(file, RECORD_MAX, { requireUid: uid });
      if (r.ok) held.push(r.data);
      else if (r.reason !== "missing") unreadable = true;
    };
    if (!unreadable) {
      let names: string[] = [];
      try { names = segmentNames(folder); } catch (e) { unreadable = (e as NodeJS.ErrnoException).code !== "ENOENT"; }
      for (const n of names) {
        last = Math.max(last, parseInt(n, 10));
        hold(join(folder, n));
      }
      hold(join(dataRoot, "queue", `${session}.jsonl`));
    }
    // old segments first, the backup's live log last: the history reads the newest number as the newest state
    for (const { f, live } of list.sort((a, b) => Number(a.live) - Number(b.live) || a.n - b.n)) {
      if (unreadable) {
        refused.push(`${f.name}: the queue history on this host cannot be read; not restored`);
        continue;
      }
      const data = wholeLines(f.data);
      if (data.length === 0) continue;
      // append-only logs: a file that BEGINS with these bytes already tells all of it
      if (held.some((h) => h.length >= data.length && h.subarray(0, data.length).equals(data))) {
        kept.push(`${f.name}: already there`);
        continue;
      }
      held.push(data);
      const target = join(folder, `${String(++last).padStart(6, "0")}.jsonl`);
      // segments before the live log also on disk, so a half-done restore repeated keeps the order
      writes.push({ target, rel: f.name, data, order: live ? 21 : 20, kind: "history" });
    }
  }
  return { writes, kept: kept.sort(), refused: refused.sort() };
}

export function planRestore(payload: Payload, o: { configDir: string; home: string; force: boolean; uid?: number }): Plan {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  let homeReal: string;
  try {
    homeReal = realpathSync(o.home);
  } catch {
    throw new BackupError("home not found");
  }
  const dataRoot = join(homeReal, ".local", "share", "herdr-webui");
  const rawHome = resolve(o.home);
  const mapHome = (p: string): string => (p.startsWith(`${rawHome}/`) ? `${homeReal}${p.slice(rawHome.length)}` : p);
  const stateRoots = { config: mapHome(o.configDir), data: dataRoot };
  // key targets under the config root (mapped and real form) stay legal despite dot components
  const keyAllowUnder = [stateRoots.config, real(o.configDir)];
  // the same allowUnder test as keyTargetProblem (".." = the parent of a root is outside)
  const underConfigRoot = (p: string): boolean =>
    keyAllowUnder.some((a) => {
      const r = relative(resolve(a), resolve(p));
      return r === "" || (r !== ".." && !r.startsWith("../") && !isAbsolute(r));
    });

  // the data root and every directory on the way to it must be real (the "x" makes the
  // walk include the data root itself); the config root may be a symlink
  const dataWalk = componentProblem(join(dataRoot, "x"), homeReal, { uid });
  if (dataWalk !== undefined) {
    throw new BackupError(dataWalk.startsWith("symlink") ? `data directory ${dataRoot} must not be a symlink` : `data directory ${dataRoot}: ${dataWalk}`);
  }

  // every entry must be allowlisted with its class, no duplicates, config.json required
  const seen = new Set<string>();
  let configEntry: PayloadFile | undefined;
  for (const f of payload.files) {
    if (!isAllowedEntry(f.name, f.cls)) throw new BackupError(`entry ${quote(f.name)} is not allowed`);
    if (seen.has(f.name)) throw new BackupError(`duplicate entry ${quote(f.name)}`);
    seen.add(f.name);
    if (f.name === "config/config.json") configEntry = f;
  }
  if (!configEntry) throw new BackupError("config/config.json is missing");

  // config rewrite: values under the source home move to the new home
  let raw: unknown;
  try {
    raw = JSON.parse(configEntry.data.toString("utf8"));
  } catch {
    throw new BackupError("config.json in the backup is not valid JSON");
  }
  const oldHomes = [...new Set([payload.manifest.home, payload.manifest.homeReal])];
  const newHome = resolve(o.home);
  const { config: rewritten, changes, outside } = rewriteConfig(raw as Record<string, unknown>, oldHomes, newHome);
  let cfg: ReturnType<typeof validateConfig>;
  try {
    cfg = validateConfig(rewritten, o.home);
  } catch (e) {
    throw new BackupError(`config.json is invalid after the home rewrite: ${(e as Error).message}`);
  }
  const warnings = configWarnings(cfg);
  const sameHome = oldHomes.every((h) => h === newHome || h === homeReal);
  const configBytes = sameHome ? configEntry.data : Buffer.from(`${JSON.stringify(rewritten, null, 2)}\n`, "utf8");
  // the homes do not differ: nothing to rewrite and nothing to check (the brief pins
  // changes AND outside to empty here, even for absolute values under no old home)
  const rewriteChanges = sameHome ? [] : changes;
  const rewriteOutside = sameHome ? [] : outside;

  const checkForHost: string[] = [];
  for (const k of ["host", "allowExternalBind", "cookieSecure", "allowedOrigins", "allowedHosts"]) {
    if (k in rewritten) checkForHost.push(`${k}: ${JSON.stringify((rewritten as Record<string, unknown>)[k])}`);
  }

  const writes: PlannedWrite[] = [];
  const refused: string[] = [];

  // state entries first: keys may not name any of them. config.json carries the rewritten
  // bytes (or the archive bytes verbatim when the homes do not differ).
  for (const f of payload.files) {
    if (f.name.startsWith("config/")) {
      const data = f.name === "config/config.json" ? configBytes : f.data;
      writes.push({ target: join(o.configDir, f.name.slice("config/".length)), rel: f.name, data, order: ORDER[f.name], kind: "state" });
    } else if (f.name.startsWith("data/") && !f.name.startsWith("data/queue/") && !f.name.startsWith("data/work/")) {
      writes.push({ target: join(dataRoot, f.name.slice("data/".length)), rel: f.name, data: f.data, order: 20, kind: "state" });
    }
  }


  // a key target path is mapped like in the collector (a raw symlinked-home form moves
  // under homeReal) and must pass both path checks
  // a crafted config must not make restore replace the Claude credentials (secrev)
  const claudeFiles = [cfg.claudeCredentialsFile, cfg.containers?.credentials.claudeTokenFile].filter((x): x is string => x !== undefined);
  // [lc68] a crafted config must not make restore replace the OpenAI auth file either
  const openaiFiles = [cfg.openaiAuthFile].filter((x): x is string => x !== undefined);
  const planKey = (rel: string, configuredPath: string | undefined, data: Buffer): void => {
    if (configuredPath === undefined) {
      refused.push(`${rel}: not set in config.json`);
      return;
    }
    if (data.length > 4096) {
      refused.push(`${rel}: too large`);
      return;
    }
    const mapped = mapHome(configuredPath);
    const problem = keyPathProblem(mapped, homeReal);
    if (problem) {
      refused.push(`${rel}: ${problem}`);
      return;
    }
    const walkProblem = componentProblem(mapped, homeReal, { uid, allowSymlink: stateRoots.config });
    if (walkProblem) {
      refused.push(`${rel}: ${walkProblem}`);
      return;
    }
    const tReal = real(mapped);
    if (claudeFiles.some((f) => tReal === real(mapHome(f)))) {
      refused.push(`${rel}: names a Claude credentials file`);
      return;
    }
    if (openaiFiles.some((f) => tReal === real(mapHome(f)))) {
      refused.push(`${rel}: names the OpenAI auth file`);
      return;
    }
    const deny = keyTargetProblem(mapped, homeReal, keyAllowUnder);
    if (deny) {
      refused.push(`${rel}: ${deny}`);
      return;
    }
    // a key file is never CREATED outside the config root: it must already exist (N1)
    if (!underConfigRoot(mapped)) {
      try { lstatSync(tReal); } catch {
        refused.push(`${rel}: outside the config root and absent; copy it by hand`);
        return;
      }
    }
    // a key must never land in the data root or on a state-file name in the config dir
    if (tReal === dataRoot || tReal.startsWith(`${dataRoot}/`)) {
      refused.push(`${rel}: names a state directory`);
      return;
    }
    for (const w of writes) {
      // state targets keep the raw home form; compare the mapped real locations
      if (real(mapHome(w.target)) === tReal) {
        refused.push(`${rel}: names another restored file`);
        return;
      }
    }
    for (const base of STATE_FILE_BASES) {
      if (real(mapHome(join(o.configDir, base))) === tReal) {
        refused.push(`${rel}: names a state file`);
        return;
      }
    }
    const cfgRoot = real(o.configDir);
    if (tReal.startsWith(`${cfgRoot}/`) && STATE_FILE_BASES.includes(basename(tReal))) {
      refused.push(`${rel}: names a state file`);
      return;
    }
    writes.push({ target: mapped, rel, data, order: 10, kind: "key" });
  };

  for (const f of payload.files) {
    if (f.name === "key/ollamaKeyFile") planKey(f.name, cfg.ollamaKeyFile, f.data);
    else if (f.name === "key/radiusKeyFile") planKey(f.name, cfg.radiusKeyFile, f.data);
  }

  // the whole keydir group stands or falls with the key directory
  const keyDirEntries = payload.files.filter((f) => f.name.startsWith("keydir/"));
  if (keyDirEntries.length > 0) {
    const keyDir = mapHome(cfg.containers?.credentials.keyDir ?? join(o.configDir, "container-keys"));
    const kd = real(keyDir);
    const cfgRoot = real(o.configDir);
    let cfgReal: string | undefined;
    try { cfgReal = realpathSync(o.configDir); } catch { /* absent config root */ }
    const namesStateDir = kd === cfgRoot || kd === dataRoot || cfgRoot.startsWith(`${kd}/`) || dataRoot.startsWith(`${kd}/`) || kd.startsWith(`${dataRoot}/`)
    || (cfgReal !== undefined && (kd === cfgReal || cfgReal.startsWith(`${kd}/`)));
    const dirProblem = keyPathProblem(keyDir, homeReal) ?? keyTargetProblem(keyDir, homeReal, keyAllowUnder)
      ?? componentProblem(join(keyDir, "x"), homeReal, { uid, allowSymlink: stateRoots.config });
    if (namesStateDir) {
      refused.push("keydir/*: names a state directory");
    } else if (dirProblem) {
      refused.push(`keydir/*: ${dirProblem}`);
    } else {
      // a keyDir outside the config root must exist: its files are never created there (N1);
      // a missing keyDir refuses the whole group
      let keyDirSt: Stats | undefined;
      try { keyDirSt = lstatSync(kd); } catch { /* absent */ }
      const groupAbsent = !underConfigRoot(keyDir) && !keyDirSt;
      if (groupAbsent) {
        refused.push("keydir/*: outside the config root and absent; copy it by hand");
      } else {
        for (const f of keyDirEntries) {
          const target = join(keyDir, f.name.slice("keydir/".length));
          if (f.data.length > 4096) {
            refused.push(`${f.name}: too large`);
            continue;
          }
          if (claudeFiles.some((cf) => real(target) === real(mapHome(cf)))) {
            refused.push(`${f.name}: names a Claude credentials file`);
            continue;
          }
          const deny = keyTargetProblem(target, homeReal, keyAllowUnder);
          if (deny) {
            refused.push(`${f.name}: ${deny}`);
            continue;
          }
          if (STATE_FILE_BASES.some((base) => real(mapHome(join(o.configDir, base))) === real(target))) {
            refused.push(`${f.name}: names a state file`);
            continue;
          }
          // outside the config root a keydir file is never created, only replaced (N1)
          if (!underConfigRoot(target)) {
            try { lstatSync(target); } catch {
              refused.push(`${f.name}: outside the config root and absent; copy it by hand`);
              continue;
            }
          }
          if (writes.some((w) => real(mapHome(w.target)) === real(target))) {
            refused.push(`${f.name}: names another restored file`);
            continue;
          }
          writes.push({ target, rel: f.name, data: f.data, order: 10, kind: "key" });
        }
      }
    }
  }

  const records = planRecords(payload.files, dataRoot, homeReal, uid);
  writes.push(...records.writes);
  refused.push(...records.refused);

  // existing targets (a symlink counts) are only listed when force is false
  const collisions: string[] = [];
  if (!o.force) {
    for (const w of writes) {
      try {
        lstatSync(w.target);
        collisions.push(w.target);
      } catch { /* absent */ }
    }
  }

  writes.sort((a, b) => a.order - b.order || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return {
    writes,
    changes: rewriteChanges.map((c) => ({ key: safeText(c.key), from: safeText(c.from), to: safeText(c.to) })),
    outside: rewriteOutside.map((x) => ({ key: safeText(x.key), value: safeText(x.value) })),
    leftOut: payload.manifest.omitted.map((x) => `${safeText(x.name)}: ${safeText(x.reason)}`),
    refused: refused.map(safeText),
    kept: records.kept.map(safeText),
    collisions,
    warnings: warnings.map(safeText),
    checkForHost: checkForHost.map(safeText),
    stateRoots,
    homeReal,
    listen: { port: cfg.port, host: cfg.host },
  };
}

// ---------- T4b: the applier ----------

export interface ApplyReport { written: string[]; preRestore: string[]; tightened: string[] } // absolute paths

export class RestoreError extends BackupError { report: ApplyReport; constructor(message: string, report: ApplyReport) { super(message); this.report = report; } }

export function applyPlan(plan: Plan, o: { force: boolean; dryRun: boolean; uid?: number; now?: () => Date; failAfter?: number }): ApplyReport {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const report: ApplyReport = { written: [], preRestore: [], tightened: [] };
  const markTightened = (dir: string): void => {
    if (!report.tightened.includes(dir)) report.tightened.push(dir);
  };

  // 0. without force, existing targets stop everything BEFORE any write (re-checked here,
  //    not trusted from the plan)
  if (!o.force) {
    const existing: string[] = [];
    for (const w of plan.writes) {
      try {
        lstatSync(w.target);
        existing.push(w.rel);
      } catch { /* absent */ }
    }
    if (existing.length > 0) throw new BackupError(`existing files, use --force: ${existing.join(", ")}`);
  }

  const stamp = (): string => (o.now?.() ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

  // state kind: walk from the state root down to the target's directory. The config root
  // itself may be a symlink (dotfiles-managed; only created when missing); the data root
  // may not. Every directory below the root: symlink, foreign owner or non-directory is a
  // refusal, missing is created 0700, an owned directory with group/other bits is tightened.
  const ensureStateChain = (root: string, dir: string, rel: string, rootMayBeSymlink: boolean): void => {
    let rootSt: Stats | undefined;
    try { rootSt = lstatSync(root); } catch { /* missing */ }
    if (rootSt) {
      if (rootSt.isSymbolicLink()) {
        if (!rootMayBeSymlink) throw new BackupError(`unsafe directory ${rel}`);
      } else if (!rootSt.isDirectory() || rootSt.uid !== uid) {
        throw new BackupError(`unsafe directory ${rel}`);
      } else if (rootSt.mode & 0o077) {
        if (!o.dryRun) chmodSync(root, 0o700);
        markTightened(root);
      }
    } else if (!o.dryRun) {
      mkdirSync(root, { recursive: true, mode: 0o700 }); // the parents above the root come into being with it
    }
    const relPath = relative(root, dir);
    if (relPath === "" || relPath === ".." || relPath.startsWith("../") || isAbsolute(relPath)) return;
    let cur = root;
    for (const part of relPath.split("/")) {
      cur = join(cur, part);
      let s: Stats | undefined;
      try { s = lstatSync(cur); } catch { if (!o.dryRun) mkdirSync(cur, { mode: 0o700 }); }
      if (s) {
        if (s.isSymbolicLink() || !s.isDirectory() || s.uid !== uid) throw new BackupError(`unsafe directory ${rel}`);
        if (s.mode & 0o077) {
          if (!o.dryRun) chmodSync(cur, 0o700);
          markTightened(cur);
        }
      }
    }
  };

  // key kind: the whole chain below the home is component-checked (the target, so the
  // final directory is covered), then missing directories are created 0700. Directories
  // outside the state roots are never chmod-ed.
  const ensureKeyChain = (target: string, rel: string): void => {
    const problem = componentProblem(target, plan.homeReal, { uid, allowSymlink: plan.stateRoots.config });
    if (problem) throw new BackupError(`${rel}: ${problem}`);
    const relPath = relative(plan.homeReal, dirname(target));
    if (relPath === "" || relPath === ".." || relPath.startsWith("../") || isAbsolute(relPath)) return;
    let cur = plan.homeReal;
    for (const part of relPath.split("/")) {
      cur = join(cur, part);
      try { lstatSync(cur); } catch { if (!o.dryRun) mkdirSync(cur, { mode: 0o700 }); }
    }
    // re-run the walk now that every component exists: catches a symlink (or other
    // hazard) planted between the pre-pass and the mkdir loop
    const after = componentProblem(target, plan.homeReal, { uid, allowSymlink: plan.stateRoots.config });
    if (after) throw new BackupError(`${rel}: ${after}`);
  };

  const preRestoreName = (target: string): string => `${target}.pre-restore-${stamp()}`;

  // CHECK-ONLY pre-pass: the same lstat rules the write loop applies, run over ALL planned
  // writes before the first mkdir/chmod/write. A failure here is a plain BackupError:
  // nothing has been written yet.
  for (const w of plan.writes) {
    if (w.kind !== "key") {
      const root = w.rel.startsWith("config/") ? plan.stateRoots.config : plan.stateRoots.data;
      const existing: string[] = [];
      try { lstatSync(root); existing.push(root); } catch { /* missing: created later */ }
      const relPath = relative(root, dirname(w.target));
      if (relPath !== "" && relPath !== ".." && !relPath.startsWith("../") && !isAbsolute(relPath)) {
        let cur = root;
        for (const part of relPath.split("/")) {
          cur = join(cur, part);
          try { lstatSync(cur); existing.push(cur); } catch { break; } // missing: created later
        }
      }
      for (const d of existing) {
        const s = lstatSync(d);
        if (s.isSymbolicLink()) {
          if (!(root === plan.stateRoots.config && d === root)) throw new BackupError(`unsafe directory ${w.rel}`);
        } else if (!s.isDirectory() || s.uid !== uid) {
          throw new BackupError(`unsafe directory ${w.rel}`);
        }
      }
    } else {
      const problem = componentProblem(w.target, plan.homeReal, { uid, allowSymlink: plan.stateRoots.config });
      if (problem) throw new BackupError(`${w.rel}: ${problem}`);
    }
    let targetSt: Stats | undefined;
    try { targetSt = lstatSync(w.target); } catch { /* absent */ }
    if (targetSt) {
      if (targetSt.isSymbolicLink() || !targetSt.isFile()) throw new BackupError(`target is not a regular file: ${w.rel}`);
      if (targetSt.uid !== uid) throw new BackupError(`target is not owned by the user: ${w.rel}`);
      if (w.kind === "key" && (targetSt.mode & 0o777) !== 0o600) throw new BackupError(`existing key file is not 0600: ${w.rel}`);
    }
  }

  for (const w of plan.writes) {
    try {
      // the test seam: after this many successful writes, stop with the report so far
      if (!o.dryRun && o.failAfter !== undefined && report.written.length >= o.failAfter) {
        throw new RestoreError("write failed", report);
      }
  
      if (w.kind !== "key") {
        const root = w.rel.startsWith("config/") ? plan.stateRoots.config : plan.stateRoots.data;
        ensureStateChain(root, dirname(w.target), w.rel, root === plan.stateRoots.config);
      } else {
        ensureKeyChain(w.target, w.rel);
      }
  
      // the target itself: symlinks and non-regular files are refused (also with force)
      let targetSt: Stats | undefined;
      try { targetSt = lstatSync(w.target); } catch { /* absent */ }
      if (targetSt) {
        if (w.kind === "history") throw new BackupError(`a record appeared meanwhile, run the restore again: ${w.rel}`);
        if (targetSt.isSymbolicLink() || !targetSt.isFile()) throw new BackupError(`target is not a regular file: ${w.rel}`);
        if (targetSt.uid !== uid) throw new BackupError(`target is not owned by the user: ${w.rel}`);
        if (w.kind === "key" && (targetSt.mode & 0o777) !== 0o600) throw new BackupError(`existing key file is not 0600: ${w.rel}`);
        // force: keep the ORIGINAL bytes in a stamped 0600 copy, never overwriting one
        const copy = preRestoreName(w.target);
        if (o.dryRun) {
          report.preRestore.push(copy);
        } else {
          const current = readPrivateBuffer(w.target, targetSt.size, { requireUid: uid });
          if (!current.ok) throw new RestoreError(`write failed: EIO for ${w.rel}`, report);
          let name = copy;
          for (let n = 2; ; n++) {
            let fd: number;
            try {
              fd = openSync(name, "wx", 0o600);
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === "EEXIST") {
                name = `${copy}-${n}`;
                continue;
              }
              throw new RestoreError(`write failed: ${(e as NodeJS.ErrnoException).code ?? "EIO"} for ${w.rel}`, report);
            }
            try {
              const buf = current.data;
              for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
            } finally {
              closeSync(fd);
            }
            break;
          }
          report.preRestore.push(name);
        }
      }
  
      if (o.dryRun) {
        report.written.push(w.target);
        continue;
      }
  
      // the write: temp file 0600 in the target's directory, fsync, rename (replaces a
      // link, never follows it); any failure removes the temp and reports what is done
      const dir = dirname(w.target);
      const tmp = join(dir, `.${basename(w.target)}.${randomBytes(6).toString("hex")}.tmp`);
      try {
        const fd = openSync(tmp, "wx", 0o600);
        try {
          const buf = w.data;
          for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        if (w.kind === "history") {
          linkSync(tmp, w.target); // fails if the name exists: history is never replaced
          unlinkSync(tmp);
        } else renameSync(tmp, w.target);
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* never created */ }
        throw new RestoreError(`write failed: ${(e as NodeJS.ErrnoException).code ?? "EIO"} for ${w.rel}`, report);
      }
      report.written.push(w.target);
    } catch (e) {
      if (e instanceof RestoreError) throw e;
      // the report with what is done so far is never lost, raw mkdir/chmod errors included
      throw new RestoreError(e instanceof BackupError ? e.message : `write failed: ${(e as NodeJS.ErrnoException).code ?? "EIO"} for ${w.rel}`, report);
    }
  }

  return report;
}
