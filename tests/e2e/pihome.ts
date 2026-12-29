// Existing Pi home fixture for lc130 e2e: seeds a TEMP HOME's `.pi/agent` tree with synthetic sentinel credentials,
// unrelated settings, models.json, personas and extension/package folders, and offers snapshots/diff/restore for
// rollback assertions. Never touches the real ~/.pi and refuses a home outside os.tmpdir().
import { createHash } from "node:crypto";
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { SENTINELS } from "./sentinels.ts";

export interface PiHomeOptions {
  /** Temp HOME under os.tmpdir(); omitted creates a new temp home owned by this fixture. */
  home?: string;
  /** Replace the default auth.json content (synthetic sentinels only). */
  auth?: Record<string, unknown>;
  /** Replace the default settings.json content. */
  settings?: Record<string, unknown>;
  /** Replace the default models.json content. */
  models?: Record<string, unknown>;
  /** Additional/override persona files under .pi/agent/agents/ */
  agents?: Record<string, string>;
  /** Additional/override extension files under .pi/agent/extensions/ (relative path -> text). */
  extensions?: Record<string, string>;
  /** Additional/override npm package folders under .pi/agent/npm/node_modules/<name>/package.json. */
  packages?: Record<string, Record<string, unknown>>;
  /** Optional Pi session files under .pi/agent/sessions/ (relative path -> JSONL text). */
  sessions?: Record<string, string>;
  /** Seed auth/settings/models/default agents/extensions/packages (default true). */
  seedDefaults?: boolean;
}

export interface PiHomeSnapshot {
  readonly id: string;
  readonly files: Record<string, { sha256: string; mode: number }>;
  readonly dirs: Record<string, { mode: number }>;
  readonly symlinks: Record<string, string>;
}

export interface PiHomeDiff {
  readonly same: boolean;
  readonly added: string[];
  readonly removed: string[];
  readonly changed: string[];
  readonly modeChanged: string[];
  readonly linksChanged: string[];
  readonly dirsChanged: string[];
}

export interface PiHome {
  readonly home: string;
  readonly piDir: string;
  readonly agentDir: string;
  readonly initial: PiHomeSnapshot;
  snapshot(): PiHomeSnapshot;
  /** Restore the .pi tree to `snap` (default: the initial snapshot). */
  restore(snap?: PiHomeSnapshot): void;
  diff(a: PiHomeSnapshot, b: PiHomeSnapshot): PiHomeDiff;
  /** read/write paths relative to HOME (e.g. ".pi/agent/settings.json") */
  read(rel: string): string;
  write(rel: string, text: string, mode?: number): string;
  cleanup(): void;
}

const DEFAULT_SETTINGS = (): Record<string, unknown> => ({
  theme: "dark",
  defaultProvider: "anthropic",
  defaultModel: "claude-sonnet-5-5",
  retry: { enabled: false },
  packages: ["npm:pi-claude-bridge", "npm:pi-ollama-cloud"],
  pihomeFixture: { keep: true, note: "unrelated settings that Relay must not touch" },
});

const DEFAULT_MODELS = (): Record<string, unknown> => ({
  providers: {
    "local-fixture": {
      baseUrl: "http://127.0.0.1:9/v1",
      api: "openai-completions",
      apiKey: SENTINELS.localKey,
      models: [{ id: "fixture-model:1", name: "Fixture Model" }],
    },
  },
});

const DEFAULT_AUTH = (): Record<string, unknown> => ({
  anthropic: { type: "oauth", access: SENTINELS.authAccess, refresh: SENTINELS.authRefresh, expires: 4_102_444_800_000 },
  openai: { type: "api_key", key: SENTINELS.apiKey },
  "openai-codex": {
    type: "oauth", access: SENTINELS.codexAccess, refresh: SENTINELS.codexRefresh,
    accountId: "fixture-account", expires: 4_102_444_800_000,
  },
  "ollama-cloud": { type: "api_key", key: SENTINELS.ollamaKey },
});

const DEFAULT_AGENTS = (): Record<string, string> => ({
  "backend.md": "# backend\nExisting persona seeded by tests/e2e/pihome.ts.\n",
  "code-reviewer.md": "# code-reviewer\nExisting persona seeded by tests/e2e/pihome.ts.\n",
});

const DEFAULT_EXTENSIONS = (): Record<string, string> => ({
  "existing-extension.ts": "export default function existingExtension() { /* fixture */ }\n",
});

const DEFAULT_PACKAGES = (): Record<string, Record<string, unknown>> => ({
  "pi-claude-bridge": { name: "pi-claude-bridge", version: "0.13.2" },
  "pi-ollama-cloud": { name: "pi-ollama-cloud", version: "0.2.0" },
});

type StoredFile = { mode: number; bytes: Buffer };
type Stored = { files: Map<string, StoredFile>; dirs: Map<string, number>; symlinks: Map<string, string> };

function guardTemp(home: string): string {
  const realHome = resolve(userInfo().homedir);
  const r = resolve(home);
  if (r === realHome || !r.startsWith(resolve(tmpdir()) + sep)) {
    throw new Error("pihome: home must be a temp directory under os.tmpdir(), never the real home");
  }
  return r;
}

function safeRel(home: string, rel: string): string {
  if (typeof rel !== "string" || rel === "" || rel.startsWith("/") || rel.includes("\0")) throw new Error("pihome: path must be relative to HOME");
  const p = resolve(home, rel);
  if (p !== home && !p.startsWith(home + sep)) throw new Error("pihome: path escapes HOME");
  return p;
}

function safeRm(path: string): void {
  let st;
  try { st = lstatSync(path); } catch { return; }
  if (st.isSymbolicLink()) rmSync(path, { force: true });
  else rmSync(path, { recursive: true, force: true });
}

function walk(root: string, rel: string, acc: Stored): void {
  const abs = rel === "" ? root : join(root, rel);
  let st;
  try { st = lstatSync(abs); } catch { return; }
  if (st.isSymbolicLink()) {
    acc.symlinks.set(rel, readlinkSync(abs));
    return;
  }
  if (st.isDirectory()) {
    acc.dirs.set(rel, st.mode & 0o777);
    for (const name of readdirSync(abs).sort()) walk(root, rel === "" ? name : `${rel}/${name}`, acc);
  } else if (st.isFile()) {
    acc.files.set(rel, { mode: st.mode & 0o777, bytes: readFileSync(abs) });
  }
}

function takeSnapshot(root: string, id: string, stored: Stored): PiHomeSnapshot {
  const files: Record<string, { sha256: string; mode: number }> = {};
  for (const [rel, f] of [...stored.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    files[rel] = { sha256: createHash("sha256").update(f.bytes).digest("hex"), mode: f.mode };
  }
  const dirs: Record<string, { mode: number }> = {};
  for (const [rel, mode] of [...stored.dirs.entries()].sort(([a], [b]) => a.localeCompare(b))) dirs[rel] = { mode };
  const symlinks: Record<string, string> = {};
  for (const [rel, to] of [...stored.symlinks.entries()].sort(([a], [b]) => a.localeCompare(b))) symlinks[rel] = to;
  void root;
  return { id, files, dirs, symlinks };
}

export function createPiHome(opts: PiHomeOptions = {}): PiHome {
  const owned = opts.home === undefined;
  const home = owned ? guardTemp(mkdtempSync(join(tmpdir(), "hw-pihome-"))) : guardTemp(opts.home!);
  let stHome;
  try { stHome = lstatSync(home); } catch { /* create below */ }
  if (stHome !== undefined && (!stHome.isDirectory() || stHome.isSymbolicLink())) throw new Error("pihome: home must be a plain temp directory, not a symlink");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const piDir = join(home, ".pi");
  const agentDir = join(piDir, "agent");
  const dirsToMake = [piDir, agentDir, join(agentDir, "agents"), join(agentDir, "extensions"), join(agentDir, "npm", "node_modules")];
  for (const d of dirsToMake) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }

  const put = (relFromHome: string, text: string, mode = 0o600) => {
    const p = safeRel(home, relFromHome);
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    writeFileSync(p, text, { mode });
    chmodSync(p, mode);
  };
  const putJson = (relFromHome: string, value: unknown) => put(relFromHome, JSON.stringify(value, null, 2) + "\n");
  if (opts.seedDefaults !== false) {
    putJson(".pi/agent/settings.json", opts.settings ?? DEFAULT_SETTINGS());
    putJson(".pi/agent/models.json", opts.models ?? DEFAULT_MODELS());
    putJson(".pi/agent/auth.json", opts.auth ?? DEFAULT_AUTH());
    for (const [name, text] of Object.entries({ ...DEFAULT_AGENTS(), ...(opts.agents ?? {}) })) put(`.pi/agent/agents/${name}`, text, 0o600);
    for (const [rel, text] of Object.entries({ ...DEFAULT_EXTENSIONS(), ...(opts.extensions ?? {}) })) put(`.pi/agent/extensions/${rel}`, text, 0o600);
    for (const [name, pkg] of Object.entries({ ...DEFAULT_PACKAGES(), ...(opts.packages ?? {}) })) putJson(`.pi/agent/npm/node_modules/${name}/package.json`, pkg);
  } else {
    if (opts.settings !== undefined) putJson(".pi/agent/settings.json", opts.settings);
    if (opts.models !== undefined) putJson(".pi/agent/models.json", opts.models);
    if (opts.auth !== undefined) putJson(".pi/agent/auth.json", opts.auth);
    for (const [name, text] of Object.entries(opts.agents ?? {})) put(`.pi/agent/agents/${name}`, text, 0o600);
    for (const [rel, text] of Object.entries(opts.extensions ?? {})) put(`.pi/agent/extensions/${rel}`, text, 0o600);
    for (const [name, pkg] of Object.entries(opts.packages ?? {})) putJson(`.pi/agent/npm/node_modules/${name}/package.json`, pkg);
  }
  for (const [rel, text] of Object.entries(opts.sessions ?? {})) put(`.pi/agent/sessions/${rel}`, text, 0o600);

  const store = new Map<string, Stored>();
  let seq = 0;
  const readStored = (): Stored => {
    const s: Stored = { files: new Map(), dirs: new Map(), symlinks: new Map() };
    walk(piDir, "", s);
    return s;
  };
  const doSnapshot = (): PiHomeSnapshot => {
    const stored = readStored();
    const snap = takeSnapshot(piDir, `snap-${++seq}`, stored);
    store.set(snap.id, stored);
    return snap;
  };
  const initial = doSnapshot();

  const obj: PiHome = {
    home, piDir, agentDir, initial,
    snapshot: doSnapshot,
    restore(snap = initial) {
      const stored = store.get(snap.id);
      if (stored === undefined) throw new Error("pihome: unknown snapshot (only snapshots taken by this fixture can be restored)");
      safeRm(piDir);
      const dirs = [...stored.dirs.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (const [rel, mode] of dirs) {
        const p = rel === "" ? piDir : join(piDir, rel);
        mkdirSync(p, { recursive: true, mode: 0o700 });
      }
      for (const [rel, mode] of [...dirs].reverse()) {
        const p = rel === "" ? piDir : join(piDir, rel);
        try { chmodSync(p, mode); } catch { /* best effort for nested modes */ }
      }
      for (const [rel, mode] of dirs.reverse()) void rel, void mode;
      for (const [rel, f] of stored.files) {
        const p = join(piDir, rel);
        mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
        writeFileSync(p, f.bytes, { mode: f.mode });
        chmodSync(p, f.mode);
      }
      for (const [rel, to] of stored.symlinks) {
        const p = join(piDir, rel);
        mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
        symlinkSync(to, p);
      }
    },
    diff(a, b) {
      const added: string[] = [], removed: string[] = [], changed: string[] = [], modeChanged: string[] = [], linksChanged: string[] = [], dirsChanged: string[] = [];
      const paths = new Set([...Object.keys(a.files), ...Object.keys(b.files)]);
      for (const p of [...paths].sort()) {
        const fa = a.files[p], fb = b.files[p];
        if (fa === undefined) added.push(p);
        else if (fb === undefined) removed.push(p);
        else {
          if (fa.sha256 !== fb.sha256) changed.push(p);
          if (fa.mode !== fb.mode) modeChanged.push(p);
        }
      }
      const linkPaths = new Set([...Object.keys(a.symlinks), ...Object.keys(b.symlinks)]);
      for (const p of [...linkPaths].sort()) if (a.symlinks[p] !== b.symlinks[p]) linksChanged.push(p);
      const dirPaths = new Set([...Object.keys(a.dirs), ...Object.keys(b.dirs)]);
      for (const p of [...dirPaths].sort()) {
        const da = a.dirs[p], db = b.dirs[p];
        if (da === undefined || db === undefined || da.mode !== db.mode) dirsChanged.push(p);
      }
      const same = added.length === 0 && removed.length === 0 && changed.length === 0 && modeChanged.length === 0 && linksChanged.length === 0 && dirsChanged.length === 0;
      return { same, added, removed, changed, modeChanged, linksChanged, dirsChanged };
    },
    read(rel) { return readFileSync(safeRel(home, rel), "utf8"); },
    write(rel, text, mode = 0o600) {
      const p = safeRel(home, rel);
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      writeFileSync(p, text, { mode });
      chmodSync(p, mode);
      return p;
    },
    cleanup() {
      if (owned) safeRm(home);
      else safeRm(piDir);
      store.clear();
    },
  };
  return obj;
}
