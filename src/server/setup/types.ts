// [lc41] The ONE vocabulary of the setup wizard (decision 1): every later task imports
// these types and nothing else defines them. Import rule: node:* + the allowlist only.
import * as fsp from "node:fs/promises";
import { relative, sep } from "node:path";
import type { Flags } from "./args.ts";

/** The feature catalogue (spec section 4; core first, the rest in spec order). */
export const FEATURE_IDS = ["core", "origin", "quota", "ideas", "ollama", "claude", "team", "containers"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

/** The step phases order the orchestrator: dirs -> build -> token -> features -> config -> unit -> start (decision 2). */
export type Phase = "dirs" | "build" | "token" | "features" | "config" | "unit" | "start";

/** The consent tokens of the risky features/answers (decision 8). */
export type ConsentToken = "containers" | "claude" | "signing-key" | "linger" | "lan-bind" | "ollama-create";

/** One extracted fact: the FIRST capture group of the regex is the value. */
export interface FactSpec { name: string; re: RegExp }

/** A config change: `set` writes top-level keys (or "containers.<key>" dotted), `append` appends-unique,
 *  `unset` removes managed keys (dotted allowed) - never a hand-written key. */
export interface ConfigPatch {
  set?: Record<string, unknown>;
  append?: Record<string, unknown[]>;
  unset?: string[];
}

/** One plan step (decision 2: a failing optional step is a warning; a failing step of a
 *  non-core feature drops that feature and its patches; a failing core step aborts). */
export type Step = { id: string; feature: FeatureId; phase: Phase; label: string; optional?: boolean } & (
  | { kind: "run"; argv: string[]; timeoutMs: number; network: boolean; env?: Record<string, string>; facts?: FactSpec[] }
  | { kind: "config"; patch: ConfigPatch }
  | { kind: "dir"; path: string; mode: number; allowExistingMode?: boolean }
  | { kind: "file"; path: string; mode: number; source: "pi-auth-ollama" }
  | { kind: "release" }
);

/** A per-piece content hash table: the hash of each input, null = adopted (reinstall once). */
export type Fingerprint = Record<string, string | null>;

/** An install detection: present (the marker exists) and markerOk (the marker matches this build). */
export interface Detected { present: boolean; markerOk: boolean; note?: string }

/** A check row: level block stops the run or feature, warn continues. */
export interface Check { id: string; ok: boolean; level: "block" | "warn"; text: string }

/** One question; `risk` is printed to stderr BEFORE the read; consent needs its token under --yes. */
export interface Question {
  id: string;
  text: string;
  risk?: string;
  kind: "confirm" | "text" | "choice";
  default: unknown;
  choices?: string[];
  consent?: ConsentToken;
  validate(v: unknown): string | undefined;
}

/** Answers keyed `<featureId>.<questionId>` (the --answers file and the prompts share the validators). */
export type Answers = Record<string, unknown>;

/** The feature descriptor (spec section 4); features are applied in `needs` order. */
export interface Feature {
  id: FeatureId;
  title: string;
  needs: FeatureId[];
  risk?: string;
  defaultOn(ctx: Ctx): boolean | Promise<boolean>;
  check(ctx: Ctx): Promise<Check[]>;
  questions(ctx: Ctx): Question[];
  plan(a: Answers, ctx: Ctx): Promise<Step[]>;
  detect(ctx: Ctx): Promise<Detected>;
  fingerprint(ctx: Ctx): Promise<Fingerprint>;
  verify?(ctx: Ctx): Promise<Check[]>;
  /** [secrev review 3, M1] the update's artifact re-run for an ALREADY-INSTALLED and
   *  still-configured feature: only the artifact steps, no answers needed; a feature
   *  with nothing to re-run (claude, ollama) omits it. An error is REPORTED, never
   *  swallowed. */
  reapply?(ctx: Ctx): Promise<Array<{ label: string; argv: readonly string[]; timeoutMs: number; network: boolean }> | { error: string } | { manual: string }>;
}

/** The wizard's own output: `out` for the user's stdout, `err` for everything else (the token rule). */
export interface Out { out(s: string): void; err(s: string): void; isTty: boolean }

/** The stat shape every fs seam answers (uid + mode: the trust rules need them). */
export interface SetupStat {
  dev: number;
  ino: number;
  mode: number;
  uid: number;
  size: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

/** The narrow fs seam (node:fs/promises shaped); realFs() is the real implementation. */
export interface SetupFs {
  lstat(p: string): Promise<SetupStat>;
  stat(p: string): Promise<SetupStat>;
  readFile(p: string): Promise<string>;
  readBytes(p: string, max: number): Promise<Buffer>;
  /** [secrev m12] The fd-based private read: O_NOFOLLOW|O_NONBLOCK, fstat must be a
   *  REGULAR file of the given uid (mode optionally exact), size <= max - a FIFO or a
   *  symlink swapped in REFUSES, never hangs. */
  fdRead(p: string, o: { uid: number; max: number; requireMode?: number }): Promise<{ ok: true; text: string; mode: number } | { ok: false; why: "missing" | "symlink" | "not_file" | "foreign" | "mode" | "large" }>;
  /** [secrev m2] fstat of an inherited fd (the lock check compares inodes). */
  fstatFd?(fd: number): Promise<{ ino: number; mode: number; uid: number }>;
  /** The open-create-excl write: O_CREAT|O_EXCL, the given mode, never overwrites. */
  writeNew(p: string, data: string | Buffer, mode: number): Promise<void>;
  rename(a: string, b: string): Promise<void>;
  /** [secrev m1] hard link(2): EEXIST when the target exists - the atomic
   *  never-overwrite write (rename would silently replace). */
  link(existing: string, newPath: string): Promise<void>;
  mkdir(p: string, mode?: number): Promise<void>;
  chmod(p: string, mode: number): Promise<void>;
  realpath(p: string): Promise<string>;
  /** Symlink helpers (optional for custom test seams; realFs and memFs implement them). */
  readlink?(p: string): Promise<string>;
  symlink?(target: string, p: string): Promise<void>;
  /** Copy a tree (skipping named top-level entries) - realFs uses fsp.cp; memFs clones its table. */
  copyTree?(src: string, dst: string, o?: { skip?: readonly string[] }): Promise<void>;
  readdir(p: string): Promise<string[]>;
  unlink(p: string): Promise<void>;
  rmdir(p: string): Promise<void>;
  /** The recursive remove (node:fs shape; a symlink at the path is unlinked, never followed). */
  rm(p: string, o?: { recursive?: boolean; force?: boolean; maxRetries?: number }): Promise<void>;
  fsyncPath(p: string): Promise<void>;
}

/** The real fs, shaped for the seam. */
export function realFs(): SetupFs {
  const of = (st: { dev: number; ino: number; mode: number; uid: number; size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): SetupStat => ({
    ...st,
    isFile: () => st.isFile(),
    isDirectory: () => st.isDirectory(),
    isSymbolicLink: () => st.isSymbolicLink(),
  });
  return {
    lstat: async (p) => of(await fsp.lstat(p)),
    stat: async (p) => of(await fsp.stat(p)),
    readFile: async (p) => fsp.readFile(p, "utf8"),
    fdRead: async (p, o) => {
      const fsSync = await import("node:fs") as typeof import("node:fs");
      let fd: number | undefined;
      try {
        fd = fsSync.openSync(p, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW | fsSync.constants.O_NONBLOCK);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "ENOENT") return { ok: false as const, why: "missing" as const };
        if (code === "ELOOP" || code === "EACCES") return { ok: false as const, why: "symlink" as const };
        return { ok: false as const, why: "missing" as const };
      }
      try {
        const st = fsSync.fstatSync(fd);
        if (!st.isFile()) return { ok: false as const, why: "not_file" as const };
        if (st.uid !== o.uid) return { ok: false as const, why: "foreign" as const };
        if (o.requireMode !== undefined && (st.mode & 0o777) !== o.requireMode) return { ok: false as const, why: "mode" as const };
        if (st.size > o.max) return { ok: false as const, why: "large" as const };
        const buf = Buffer.alloc(st.size);
        let off = 0;
        while (off < st.size) {
          const n = fsSync.readSync(fd, buf, off, st.size - off, null);
          if (n <= 0) break;
          off += n;
        }
        return { ok: true as const, text: buf.subarray(0, off).toString("utf8"), mode: st.mode };
      } finally {
        fsSync.closeSync(fd);
      }
    },
    fstatFd: async (fd) => {
      const fsSync = await import("node:fs") as typeof import("node:fs");
      const st = fsSync.fstatSync(fd);
      return { ino: st.ino, mode: st.mode, uid: st.uid };
    },
    readBytes: async (p, max) => {
      const fh = await fsp.open(p, "r");
      try {
        const st = await fh.stat();
        if (st.size > max) throw new Error("too large");
        return Buffer.from(await fh.readFile());
      } finally {
        await fh.close();
      }
    },
    writeNew: async (p, data, mode) => {
      const fh = await fsp.open(p, "wx", mode);
      try {
        const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
        let off = 0;
        while (off < buf.length) {
          const n = (await fh.write(buf, off)).bytesWritten;
          if (n <= 0) throw new Error("short write");
          off += n;
        }
      } finally {
        await fh.close();
      }
    },
    rename: async (a, b) => { await fsp.rename(a, b); },
    link: async (a, b) => { await fsp.link(a, b); },
    mkdir: async (p, mode) => { await fsp.mkdir(p, { recursive: true, ...(mode !== undefined ? { mode } : {}) }); },
    chmod: async (p, mode) => { await fsp.chmod(p, mode); },
    realpath: async (p) => fsp.realpath(p),
    readlink: async (p) => fsp.readlink(p),
    symlink: async (target, p) => { await fsp.symlink(target, p); },
    copyTree: async (src, dst, o) => {
      const skip = new Set(o?.skip ?? []);
      await fsp.cp(src, dst, {
        recursive: true,
        force: true,
        verbatimSymlinks: true,
        filter: (s) => {
          const rel = relative(src, s);
          if (rel === "") return true;
          const top = rel.split(sep)[0] ?? "";
          return !skip.has(top);
        },
      });
    },
    readdir: async (p) => (await fsp.readdir(p)) as string[],
    unlink: async (p) => { await fsp.unlink(p); },
    rmdir: async (p) => { await fsp.rmdir(p); },
    rm: async (p, o) => { await fsp.rm(p, o as never); },
    fsyncPath: async (p) => {
      const fh = await fsp.open(p, "r+");
      try { await fh.sync(); } finally { await fh.close(); }
    },
  };
}

/** One runner call (probe = read-only, apply = mutating; the dry run injects a throwing apply). */
export interface RunOpts {
  argv: readonly string[];
  timeoutMs: number;
  cwd?: string;
  env?: Record<string, string>;
  network?: boolean;
  facts?: readonly FactSpec[];
  scan?: readonly string[];
  onTick?(elapsedMs: number): void;
}

export interface RunResult {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  facts: Record<string, string>;
}

/** The runner seam (probe/apply are separate: a dry run applies nothing). */
export interface Runner {
  probe(o: RunOpts): Promise<RunResult>;
  apply(o: RunOpts): Promise<RunResult>;
}

/** The prompt seam (interactive or scripted; the risk text is printed BEFORE the read). */
export interface Prompt {
  interactive: boolean;
  ask(q: Question): Promise<unknown>;
}

/** [w99197bf0-b3a] One step progress event for `setup/job.json` (never raw command output). */
export interface StepProgressEvent {
  label: string;
  state: "pending" | "running" | "done" | "skipped" | "failed";
  why?: string;
}

/** Everything a handler runs with (the seam bag; later tasks fill the real one). */
export interface Ctx {
  home: string;
  repo: string;
  configDir: string;
  dataDir: string;
  uid: number;
  env: NodeJS.ProcessEnv;
  fs: SetupFs;
  runner: Runner;
  prompt: Prompt;
  bins: Record<string, string>;
  now(): number;
  fetch: typeof fetch;
  io: Out;
  flags: Flags;
  answers: Answers;
  consent: ReadonlySet<ConsentToken>;
  state: unknown;
  lockHeld: boolean;
  dryRun: boolean;
  /** [w99197bf0-b3a] optional hook the orchestrator calls around every step (progress file). */
  onStep?(e: StepProgressEvent): void | Promise<void>;
}
