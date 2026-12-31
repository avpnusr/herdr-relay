// Backup collector [lc43]: reads the service state into a Payload for sealArchive.
// Every read goes through readPrivateBuffer (no symlink, regular file, owner, bounded);
// every existing path component below the home is lstat-checked (pathwalk); anything
// unsafe or absent is listed in `omitted` with a fixed reason, never fatal except where
// the brief requires a stop. Never touches the Claude credentials, the container token,
// install.json, session-backends.json, uploads or container-assets.
import { basename, dirname, join, resolve } from "node:path";
import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { validateConfig } from "../config.ts";
import { isSessionName } from "../ids.ts";
import { ideasDir } from "../ideasfile.ts";
import { readPrivateBuffer } from "../privatefile.ts";
import { segmentNames } from "../queuerotate.ts";
import { BackupError, type Payload, type PayloadFile } from "./format.ts";
import { isAllowedEntry, keyPathProblem, keyTargetProblem, STATE_FILE_BASES } from "./paths.ts";
import { componentProblem } from "./pathwalk.ts";

const CAPS = {
  config: 1024 * 1024,
  settings: 1024 * 1024,
  tokenHash: 4 * 1024,
  vapid: 64 * 1024,
  push: 1024 * 1024,
  ideas: 2 * 1024 * 1024 + 64 * 1024,
  activity: 4 * 1024 * 1024,
  backgrounds: 1024 * 1024,
  key: 4096,
  record: 16 * 1024 * 1024, // one queue log, segment or work log (their readers' own limit)
} as const;

// lc98-w7: all work records together. Logs only grow, and a backup that used to work must not start to fail
// on the format's limits (128 MiB and 2000 entries in all, 64 MiB packed).
const RECORDS_MAX = 32 * 1024 * 1024;
const RECORDS_COUNT_MAX = 1000;

// lc126: all pictures together (the store holds up to 131 files of 512 KiB = 65.5 MiB).
// Kept well under the 64 MiB archive limit, so pictures alone can never pass it.
const BACKGROUNDS_MAX = 40 * 1024 * 1024;
const BACKGROUNDS_OVER = "left out: the pictures are over their size limit";

const SECRET_OMITTED = "left out by --no-secrets";
const AGENT_API_OMITTED = "not backed up: set up assistants again after a restore";


const isDir = (p: string): boolean => {
  try { return statSync(p).isDirectory(); } catch { return false; }
};

// The location a path really names: the realpath of the parent (a symlinked config or
// home directory compares by its target) with the last component kept as-is. Falls
// back to resolve() when the parent does not exist.
const real = (p: string): string => {
  try { return join(realpathSync(dirname(p)), basename(p)); } catch { return resolve(p); }
};

// One read, mapped to the payload: ok -> a PayloadFile; "missing" -> omitted "absent";
// an existing-but-unsafe file -> omitted with the read's fixed reason.
type Budget = { max: number; used: number; over: string };

const readInto = (files: PayloadFile[], omitted: { name: string; reason: string }[], name: string, cls: PayloadFile["cls"], file: string, cap: number, uid: number, budget?: Budget): void => {
  const r = readPrivateBuffer(file, cap, { requireUid: uid });
  if (!r.ok) { omitted.push({ name, reason: r.reason === "missing" ? "absent" : r.reason }); return; }
  if (budget !== undefined && budget.used + r.data.length > budget.max) { omitted.push({ name, reason: budget.over }); return; }
  if (budget !== undefined) budget.used += r.data.length;
  files.push({ name, cls, data: r.data });
};

// Every allowlist-passing plain file of one data directory; a missing directory yields nothing,
// other names are silently ignored (they never reach files or omitted). Entries whose real
// location is in `skip` are never read and never listed.
const collectDir = (files: PayloadFile[], omitted: { name: string; reason: string }[], dir: string, prefix: string, cls: PayloadFile["cls"], cap: number, uid: number, skip: string[] = [], max?: number): void => {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const budget: Budget | undefined = max === undefined ? undefined : { max, used: 0, over: BACKGROUNDS_OVER };
  for (const e of entries) {
    const name = `${prefix}${e.name}`;
    if (name.includes(".pre-restore-")) continue; // a pre-restore copy of a key must never be archived
    if (!isAllowedEntry(name, cls)) continue;
    if (skip.includes(real(join(dir, e.name)))) continue;
    readInto(files, omitted, name, cls, join(dir, e.name), cap, uid, budget);
  }
};

/** The names in a data folder, or [] when it is absent; an unsafe folder is listed in `omitted`. */
const listDir = (omitted: { name: string; reason: string }[], dir: string, label: string, homeReal: string, uid: number): Dirent[] => {
  const problem = componentProblem(join(dir, "x"), homeReal, { uid });
  if (problem) {
    omitted.push({ name: label, reason: problem });
    return [];
  }
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
};

/** lc98-w7: queue logs, queue archive and work logs. Handed-in files (work/<session>/blobs) stay behind.
 *  The live logs are read BEFORE the archive: a rotation in between then only repeats lines. */
const collectRecords = (files: PayloadFile[], omitted: { name: string; reason: string }[], dataRoot: string, homeReal: string, uid: number, max: number): void => {
  let total = 0;
  let count = 0;
  const overBudget = "left out: the work records are over their size limit";
  const take = (name: string, file: string): boolean => {
    const r = readPrivateBuffer(file, CAPS.record, { requireUid: uid });
    if (!r.ok) {
      if (r.reason !== "missing") omitted.push({ name, reason: r.reason });
      return true;
    }
    if (total + r.data.length > max || count >= RECORDS_COUNT_MAX) return false;
    total += r.data.length;
    count++;
    files.push({ name, cls: "data", data: r.data });
    return true;
  };

  const queue = join(dataRoot, "queue");
  const work = join(dataRoot, "work");
  for (const e of listDir(omitted, work, "data/work/*", homeReal, uid)) {
    if (!isSessionName(e.name)) continue;
    const dir = join(work, e.name);
    if (listDir(omitted, dir, `data/work/${e.name}/*`, homeReal, uid).some((x) => x.name === "blobs")
      && listDir(omitted, join(dir, "blobs"), `data/work/${e.name}/blobs/*`, homeReal, uid).length > 0) {
      omitted.push({ name: `data/work/${e.name}/blobs/*`, reason: "handed-in files are not backed up" });
    }
    if (componentProblem(join(dir, "x"), homeReal, { uid })) continue; // listed above
    const name = `data/work/${e.name}/log.jsonl`;
    if (!take(name, join(dir, "log.jsonl"))) omitted.push({ name, reason: overBudget });
  }

  for (const e of listDir(omitted, queue, "data/queue/*", homeReal, uid)) {
    if (!e.name.endsWith(".jsonl") || !isSessionName(e.name.slice(0, -".jsonl".length))) continue;
    const name = `data/queue/${e.name}`;
    if (!take(name, join(queue, e.name))) omitted.push({ name, reason: overBudget });
  }

  // newest segments first, over all sessions; what does not fit is counted per session
  const segments: { session: string; name: string; age: number }[] = [];
  const archive = join(queue, "archive");
  for (const e of listDir(omitted, archive, "data/queue/archive/*", homeReal, uid)) {
    if (!isSessionName(e.name)) continue;
    const folder = join(archive, e.name);
    if (listDir(omitted, folder, `data/queue/archive/${e.name}/*`, homeReal, uid).length === 0) continue;
    segmentNames(folder).reverse().forEach((n, age) => segments.push({ session: e.name, name: n, age }));
  }
  const left = new Map<string, number>();
  for (const s of segments.sort((a, b) => a.age - b.age)) {
    // once one segment of a session is out, all older ones are: no holes in the history
    if (left.has(s.session) || !take(`data/queue/archive/${s.session}/${s.name}`, join(archive, s.session, s.name))) {
      left.set(s.session, (left.get(s.session) ?? 0) + 1);
    }
  }
  for (const [session, n] of left) {
    omitted.push({ name: `data/queue/archive/${session}/*`, reason: `${n} older segments left out: the work records are over their size limit` });
  }
};

export function collectState(o: { configPath: string; home: string; noSecrets: boolean; uid?: number; now?: () => Date; recordsMax?: number; backgroundsMax?: number }): Payload {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  let homeReal: string;
  try {
    homeReal = realpathSync(o.home);
  } catch {
    throw new BackupError("home not found");
  }
  const configDir = dirname(o.configPath);
  const dataRoot = dirname(ideasDir(o.home)); // ideasDir canonicalises the home exactly like the stores
  const files: PayloadFile[] = [];
  const omitted: { name: string; reason: string }[] = [];

  // config.json is read ONCE and validated from that same buffer (a symlinked or foreign
  // config is refused here, before any validation work)
  const cfgRead = readPrivateBuffer(o.configPath, CAPS.config, { requireUid: uid });
  if (!cfgRead.ok) throw new BackupError(`config/config.json is not readable: ${cfgRead.reason}`);
  let raw: unknown;
  try {
    raw = JSON.parse(cfgRead.data.toString("utf8"));
  } catch {
    throw new BackupError("config.json is invalid: not valid JSON");
  }
  let cfg: ReturnType<typeof validateConfig>;
  try {
    cfg = validateConfig(raw, o.home);
  } catch (e) {
    throw new BackupError(`config.json is invalid: ${(e as Error).message}`);
  }
  files.push({ name: "config/config.json", cls: "config", data: cfgRead.data });

  readInto(files, omitted, "config/settings.json", "config", join(configDir, "settings.json"), CAPS.settings, uid);

  for (const [name, base, cap] of [
    ["config/token.hash", "token.hash", CAPS.tokenHash],
    ["config/vapid.json", "vapid.json", CAPS.vapid],
    ["config/push.json", "push.json", CAPS.push],
  ] as const) {
    if (o.noSecrets) {
      omitted.push({ name, reason: SECRET_OMITTED });
      continue;
    }
    readInto(files, omitted, name, "identity", join(configDir, base), cap, uid);
  }

  // [w114e39fb-b10] agent API (design 2.5): access for assistants is set up again, never carried over
  for (const [name, path] of [
    ["config/integrations.json", join(configDir, "integrations.json")],
    ["config/agent-oauth.json", join(configDir, "agent-oauth.json")],
    ["data/agent-api/*", join(dataRoot, "agent-api")],
  ] as const) {
    if (existsSync(path)) omitted.push({ name, reason: AGENT_API_OMITTED });
  }

  // the whole data tree stands or falls with the data root walk (the "x" includes the root)
  const dataWalkProblem = componentProblem(join(dataRoot, "x"), homeReal, { uid });
  if (dataWalkProblem) {
    omitted.push({ name: "data/*", reason: dataWalkProblem });
  } else {
    const ideasDirPath = join(dataRoot, "ideas");
    const ideasProblem = componentProblem(join(ideasDirPath, "x"), homeReal, { uid });
    if (ideasProblem) omitted.push({ name: "data/ideas/*", reason: ideasProblem });
    else collectDir(files, omitted, ideasDirPath, "data/ideas/", "data", CAPS.ideas, uid);
    const bgDir = join(dataRoot, "backgrounds");
    const bgProblem = componentProblem(join(bgDir, "x"), homeReal, { uid });
    if (bgProblem) omitted.push({ name: "data/backgrounds/*", reason: bgProblem });
    else collectDir(files, omitted, bgDir, "data/backgrounds/", "data", CAPS.backgrounds, uid, [], o.backgroundsMax ?? BACKGROUNDS_MAX);
    const activityDir = join(dataRoot, "activity");
    const activityProblem = componentProblem(join(activityDir, "x"), homeReal, { uid });
    if (activityProblem) omitted.push({ name: "data/activity/*", reason: activityProblem });
    else readInto(files, omitted, "data/activity/events.jsonl", "data", join(activityDir, "events.jsonl"), CAPS.activity, uid);
    collectRecords(files, omitted, dataRoot, homeReal, uid, o.recordsMax ?? RECORDS_MAX);
  }

  // key files: the two configured paths plus the container key directory. A path given in
  // the raw (symlinked-home) form is mapped to the same location under homeReal and that
  // mapped path is used for every check and the read.
  const rawHome = resolve(o.home);
  const mapHome = (p: string): string => (p.startsWith(`${rawHome}/`) ? `${homeReal}${p.slice(rawHome.length)}` : p);
  // the config root in its mapped and its real form: key paths under it stay collectable
  const keyAllowUnder = [mapHome(configDir), real(configDir)];
  const configured: { key: string; path: string }[] = [];
  if (cfg.ollamaKeyFile !== undefined) configured.push({ key: "ollamaKeyFile", path: mapHome(cfg.ollamaKeyFile) });
  if (cfg.radiusKeyFile !== undefined) configured.push({ key: "radiusKeyFile", path: mapHome(cfg.radiusKeyFile) });
  const keyDirPath = mapHome(cfg.containers?.credentials.keyDir ?? join(configDir, "container-keys"));

  // the keyDir must never be, contain or sit inside a state root (the default
  // <configDir>/container-keys stays legal)
  const kd = real(keyDirPath);
  const cfgRoot = real(configDir);
  let cfgReal: string | undefined;
  try { cfgReal = realpathSync(configDir); } catch { /* absent config root */ }
  if (kd === cfgRoot || kd === dataRoot || cfgRoot.startsWith(`${kd}/`) || dataRoot.startsWith(`${kd}/`) || kd.startsWith(`${dataRoot}/`)
    || (cfgReal !== undefined && (kd === cfgReal || cfgReal.startsWith(`${kd}/`)))) {
    throw new BackupError("containers.credentials.keyDir names a state directory");
  }

  // collisions first: two keys on one path, or a key naming a state file (by its real
  // location, so a symlinked config dir cannot hide the collision), stop the backup
  for (let i = 0; i < configured.length; i++) {
    for (let j = i + 1; j < configured.length; j++) {
      if (real(configured[i].path) === real(configured[j].path)) {
        throw new BackupError(`${configured[i].key} and ${configured[j].key} name the same file`);
      }
    }
  }
  const neverKeys: string[] = [
    ...STATE_FILE_BASES.map((s) => mapHome(join(configDir, s))),
    ...(cfg.claudeCredentialsFile !== undefined ? [mapHome(cfg.claudeCredentialsFile)] : []),
    ...(cfg.containers?.credentials.claudeTokenFile !== undefined ? [mapHome(cfg.containers.credentials.claudeTokenFile)] : []),
    ...(cfg.openaiAuthFile !== undefined ? [mapHome(cfg.openaiAuthFile)] : []), // [lc68] never collected, never a key target
  ];
  for (const c of configured) {
    const p = real(c.path);
    for (const s of neverKeys) {
      if (p === real(s)) throw new BackupError(`${c.key} names a state file`);
    }
    if (p === dataRoot || p.startsWith(`${dataRoot}/`)) throw new BackupError(`${c.key} names a state file`);
  }

  if (o.noSecrets) {
    for (const c of configured) omitted.push({ name: `key/${c.key}`, reason: SECRET_OMITTED });
    if (isDir(keyDirPath)) omitted.push({ name: "keydir/*", reason: SECRET_OMITTED });
  } else {
    for (const c of configured) {
      const problem = keyPathProblem(c.path, homeReal) ?? keyTargetProblem(c.path, homeReal, keyAllowUnder);
      if (problem) {
        omitted.push({ name: `key/${c.key}`, reason: `${problem}; copy it by hand` });
        continue;
      }
      const walkProblem = componentProblem(c.path, homeReal, { uid, allowSymlink: mapHome(configDir) });
      if (walkProblem) {
        omitted.push({ name: `key/${c.key}`, reason: walkProblem });
        continue;
      }
      readInto(files, omitted, `key/${c.key}`, "key", c.path, CAPS.key, uid);
    }
    // an absent key directory yields nothing at all (also outside the home)
    if (isDir(keyDirPath)) {
      const dirProblem = keyPathProblem(keyDirPath, homeReal) ?? keyTargetProblem(keyDirPath, homeReal, keyAllowUnder);
      if (dirProblem) {
        omitted.push({ name: "keydir/*", reason: `${dirProblem}; copy it by hand` });
      } else {
        const walkProblem = componentProblem(join(keyDirPath, "x"), homeReal, { uid, allowSymlink: mapHome(configDir) });
        if (walkProblem) {
          omitted.push({ name: "keydir/*", reason: walkProblem });
        } else {
          const skip = [cfg.claudeCredentialsFile, cfg.containers?.credentials.claudeTokenFile, cfg.openaiAuthFile]
            .filter((x): x is string => x !== undefined)
            .map((x) => real(mapHome(x)));
          collectDir(files, omitted, keyDirPath, "keydir/", "key", CAPS.key, uid, skip);
        }
      }
    }
  }

  return {
    manifest: {
      version: 1,
      createdAt: (o.now?.() ?? new Date()).toISOString(),
      withSecrets: !o.noSecrets,
      tool: "herdr-webui backup 1",
      home: o.home,
      homeReal,
      configDir,
      omitted,
    },
    files,
  };
}
