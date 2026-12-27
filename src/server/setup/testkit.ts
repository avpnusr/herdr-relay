// [lc41] The setup test kit: fakes shared by the setup tests (NOT a test file).
// fakeFs builds a virtual SetupFs tree from the resolver table's `setup` vocabulary
// (owner/mode entries without touching the real fs: the trust rules need foreign-uid
// and root-owned directories a test cannot create), plus the runner/prompt/fetch/clock
// fakes the later tasks inject.
import type { Answers, Question, Runner, RunOpts, RunResult, SetupFs, SetupStat } from "./types.ts";
import type { ConsentToken } from "./types.ts";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** One virtual tree entry. */
export interface FakeEntry { kind: "file" | "dir" | "symlink"; mode: number; uid: number; target?: string; content?: string }

/** The ENOENT error object (thrown by the fake seams). */
export const noentErr = (p: string): NodeJS.ErrnoException => {
  const e = new Error(`ENOENT: ${p}`) as NodeJS.ErrnoException;
  e.code = "ENOENT";
  return e;
};


/** The component-wise symlink resolution the real fs does: EVERY component is resolved
 *  (an nvm-style `current` symlink in the middle of a path works), relative targets
 *  resolve against the link's dir, `..` collapses. The walk is bounded (ELOOP). */
export function resolvePath(table: Map<string, FakeEntry> | Record<string, FakeEntry>, start: string): string {
  const get = (p: string): FakeEntry | undefined => table instanceof Map ? table.get(p) : table[p];
  const resolveOne = (linkPath: string, target: string): string => {
    if (target.startsWith("/")) return target;
    const parts = linkPath.split("/").slice(1, -1);
    const out: string[] = [];
    for (const seg of [...parts, ...target.split("/")]) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") out.pop();
      else out.push(seg);
    }
    return `/${out.join("/")}`;
  };
  let cur = "";
  for (const seg of start.split("/").filter((x) => x !== "")) {
    cur = `${cur}/${seg}`;
    for (let hops = 0; hops < 40; hops++) {
      const e = get(cur);
      if (e === undefined || e.kind !== "symlink" || e.target === undefined) break;
      cur = resolveOne(cur, e.target);
    }
  }
  return cur;
}


/** The fakes' fdRead: the table entry decides (a symlink refuses, a non-file refuses,
 *  the uid/mode/size rules as the seam documents). */
const fakeFdRead = (lookup: (p: string) => (FakeEntry & { content?: string }) | undefined, uid: number): SetupFs["fdRead"] =>
  async (p: string, o: { uid: number; max: number; requireMode?: number }) => {
    const e = lookup(p);
    if (e === undefined) return { ok: false as const, why: "missing" as const };
    if (e.kind === "symlink") return { ok: false as const, why: "symlink" as const };
    if (e.kind !== "file") return { ok: false as const, why: "not_file" as const };
    if (e.uid !== o.uid) return { ok: false as const, why: "foreign" as const };
    if (o.requireMode !== undefined && (e.mode & 0o777) !== o.requireMode) return { ok: false as const, why: "mode" as const };
    if ((e.content ?? "").length > o.max) return { ok: false as const, why: "large" as const };
    return { ok: true as const, text: e.content ?? "", mode: e.mode };
  };

const statOf = (e: FakeEntry, ino: number): SetupStat => ({
  dev: 1, ino, mode: e.mode, uid: e.uid, size: e.kind === "file" ? 1 : 64,
  isFile: () => e.kind === "file",
  isDirectory: () => e.kind === "dir",
  isSymbolicLink: () => e.kind === "symlink",
});

/** A virtual SetupFs over a path -> entry table. Unlisted ANCESTORS of table entries
 *  answer as clean root-owned 0755 directories (the world outside the fixture is
 *  trusted, like the real / and /usr); every other missing path throws ENOENT. */
export function fakeFs(table: Record<string, FakeEntry>, uid: number): SetupFs {
  const ancestors = new Set<string>();
  for (const p of Object.keys(table)) {
    for (let d = p, prev = ""; (d = d.slice(0, d.lastIndexOf("/"))) !== "" && d !== prev; prev = d) {
      if (d === "") break;
      ancestors.add(d === "/" ? "/" : d);
    }
  }
  ancestors.add("/");
  const lookup = (p: string): FakeEntry | undefined => {
    const e = table[p];
    if (e !== undefined) return e;
    if (ancestors.has(p)) return { kind: "dir", mode: 0o755, uid: 0 };
    return undefined;
  };
  let ino = 1;
  return {
    lstat: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined) throw noentErr(p); return statOf(e, ino++); },
    stat: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined) throw noentErr(p); return statOf(e, ino++); },
    readFile: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined || e.kind !== "file") throw noentErr(p); return e.content ?? ""; },
    readBytes: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined || e.kind !== "file") throw noentErr(p); return Buffer.from(e.content ?? ""); },
    writeNew: async () => { throw new Error("fakeFs is read-only"); },
    rename: async () => { throw new Error("fakeFs is read-only"); },
    link: async () => { throw new Error("fakeFs is read-only"); },
    mkdir: async () => { throw new Error("fakeFs is read-only"); },
    chmod: async () => { throw new Error("fakeFs is read-only"); },
    realpath: async (p: string): Promise<string> => resolvePath(table, p),
    readdir: async (p: string) => {
      const e = lookup(p);
      if (e === undefined || e.kind !== "dir") noentErr(p);
      const kids = new Set<string>();
      for (const k of Object.keys(table)) if (k.startsWith(`${p === "/" ? "" : p}/`)) kids.add(k.slice(p === "/" ? 1 : p.length + 1).split("/")[0]!);
      return [...kids];
    },
    unlink: async () => { throw new Error("fakeFs is read-only"); },
    rmdir: async () => { throw new Error("fakeFs is read-only"); },
    rm: async () => { throw new Error("fakeFs is read-only"); },
    fdRead: fakeFdRead(lookup, uid),
    // the fake fstatFd answers the RESOLVED target of /proc/self/fd/<n> (the lock rows)
    fstatFd: async (fd: number) => {
      const target = resolvePath(table, `/proc/self/fd/${fd}`);
      const e = lookup(target);
      if (e === undefined) throw new Error(`EBADF: ${fd}`);
      const st = statOf(e, 1);
      return { ino: st.ino, mode: st.mode, uid: st.uid };
    },
    fsyncPath: async () => { /* fakeFs holds nothing on disk */ },
  };
}

/** The scripted runner: records every RunOpts and answers from a script. */
export interface RecordedRun { mode: "probe" | "apply"; opts: RunOpts }
export function fakeRunner(script: (r: RecordedRun) => Partial<RunResult> | Promise<Partial<RunResult>> = () => ({ code: 0 })): { runner: Runner; runs: RecordedRun[] } {
  const runs: RecordedRun[] = [];
  const answer = async (mode: "probe" | "apply", opts: RunOpts): Promise<RunResult> => {
    const r: RecordedRun = { mode, opts };
    runs.push(r);
    const out = await script(r);
    return { code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {}, ...out };
  };
  return { runner: { probe: (o) => answer("probe", o), apply: (o) => answer("apply", o) }, runs };
}

/** The scripted prompt: answers from a map, records every question. */
export interface AskedQuestion { q: Question; answer: unknown }
export function fakePrompt(answers: Answers = {}, o: { interactive?: boolean } = {}): { ask(q: Question): Promise<unknown>; asked: AskedQuestion[]; stderr: string[] } {
  const asked: AskedQuestion[] = [];
  const stderr: string[] = [];
  return {
    asked,
    ask: async (q: Question) => {
      asked.push({ q, answer: undefined });
      if (q.risk !== undefined) stderr.push(q.risk);
      const a = answers[q.id] ?? q.default;
      const bad = q.validate(a);
      if (bad !== undefined) throw new Error(`invalid answer: ${bad}`);
      return a;
    },
    ...{},
    stderr,
    interactive: o.interactive ?? true,
  } as never;
}

/** The scripted fetch: answers from a url -> response map. */
export function fakeFetch(responses: Record<string, { status: number; body: string }>, o: { failUrls?: ReadonlySet<string> } = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const hit = responses[url];
    if (hit !== undefined) return new Response(hit.body, { status: hit.status });
    if (o.failUrls?.has(url)) throw new Error("network down");
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
}

/** The fake clock + timer seams (the later tasks poll with them). */
export function fakeClock(startMs = 1_000_000): { now(): number; advance(ms: number): void; setTimer(fn: () => void, ms: number): unknown; clearTimer(h: unknown): void; fire(ms: number): void } {
  let t = startMs;
  type H = { fn: () => void; ms: number; at: number; cleared: boolean; fired: boolean };
  const pending = new Set<H>();
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
      for (const h of [...pending]) if (!h.cleared && !h.fired && h.at <= t) { h.fired = true; h.fn(); }
    },
    setTimer: (fn: () => void, ms: number): unknown => { const h: H = { fn, ms, at: t + ms, cleared: false, fired: false }; pending.add(h); return h; },
    clearTimer: (h: unknown): void => { (h as H).cleared = true; },
    fire: (ms: number): void => { for (const h of [...pending]) if (!h.cleared && !h.fired && h.ms === ms) { h.fired = true; h.fn(); } },
  };
}

/** A no-op consent set builder. */
export const consentOf = (tokens: readonly ConsentToken[]): ReadonlySet<ConsentToken> => new Set(tokens);

// --- the import closure (the imports.test rows + the copied-tree spawns) ---------------------------

const specifiersOf = (file: string): string[] => {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+"([^"]+)"/g)) out.push(m[1]!);
  for (const m of src.matchAll(/from\s+'([^']+)'/g)) out.push(m[1]!);
  for (const m of src.matchAll(/import\(\s*"([^"]+)"\s*\)/g)) out.push(m[1]!);
  return out;
};

/** The FULL static import closure of an entry (repo-relative paths, forward slashes):
 *  every non-node: specifier reachable from it, recursively - setup files, the allowlist
 *  files and their chains. Never touches node_modules (the source is plain TS). */
export function importClosure(entryRel: string): string[] {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const out = new Set<string>();
  const queue = [join(repo, entryRel)];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const rel = relative(repo, file).split(sep).join("/");
    if (rel === "" || out.has(rel)) continue;
    out.add(rel);
    for (const spec of specifiersOf(file)) {
      if (spec.startsWith("node:")) continue;
      queue.push(resolve(dirname(file), spec));
    }
  }
  return [...out].sort();
}

/** Copies the full import closure of an entry into dest, preserving the repo layout
 *  (no node_modules: this is the fresh-clone shape the cli.ts rows spawn against). */
export function copyClosure(entryRel: string, dest: string): void {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  for (const rel of importClosure(entryRel)) {
    const target = join(dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repo, rel), target);
  }
}

/** The kernel-shaped path canonicalisation for lstat-style lookups: every component
 *  EXCEPT the leaf is resolved through symlinks (the leaf itself is never followed). */
const atResolved = (table: Map<string, FakeEntry & { content?: string }> | Record<string, FakeEntry & { content?: string }>, p: string): string => {
  const i = p.lastIndexOf("/");
  if (i <= 0) return p;
  return `${resolvePath(table, p.slice(0, i))}/${p.slice(i + 1)}`;
};

/** A MUTABLE in-memory SetupFs (the config/state rows need writes AND uid/mode control
 *  a real fs cannot give without root: foreign-uid files, 0600-mode checks, EEXIST). */
export function memFs(entries: Record<string, FakeEntry>, uid: number): SetupFs & { dump(): Record<string, FakeEntry> } {
  const table = new Map<string, FakeEntry & { content?: string }>(Object.entries(entries));
  const ancestors = new Set<string>("/");
  const refresh = (): void => {
    ancestors.clear();
    ancestors.add("/");
    for (const p of table.keys()) {
      let d = p;
      for (;;) {
        const i = d.lastIndexOf("/");
        if (i <= 0) break;
        d = d.slice(0, i);
        ancestors.add(d);
      }
    }
  };
  refresh();
  const lookup = (p: string): (FakeEntry & { content?: string }) | undefined => {
    const e = table.get(p);
    if (e !== undefined) return e;
    if (ancestors.has(p)) return { kind: "dir", mode: 0o755, uid: 0 };
    return undefined;
  };
  const statOf = (e: FakeEntry, ino: number): SetupStat => ({
    dev: 1, ino, mode: e.mode, uid: e.uid, size: e.kind === "file" ? (e.content ?? "").length : 64,
    isFile: () => e.kind === "file",
    isDirectory: () => e.kind === "dir",
    isSymbolicLink: () => e.kind === "symlink",
  });
  let ino = 1;
  const noentErr2 = noentErr;
  const eexistErr = (p: string): NodeJS.ErrnoException => { const e = new Error(`EEXIST: ${p}`) as NodeJS.ErrnoException; e.code = "EEXIST"; return e; };
  return {
    dump: () => Object.fromEntries(table),
    lstat: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined) throw noentErr2(p); return statOf(e, ino++); },
    stat: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined) throw noentErr2(p); return statOf(e, ino++); },
    readFile: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined || e.kind !== "file") throw noentErr2(p); return e.content ?? ""; },
    readBytes: async (p: string) => { const e = lookup(atResolved(table, p)); if (e === undefined || e.kind !== "file") throw noentErr2(p); return Buffer.from(e.content ?? ""); },
    writeNew: async (p: string, data: string | Buffer, mode: number) => {
      const e = lookup(p);
      if (e !== undefined) throw eexistErr(p);
      table.set(p, { kind: "file", mode, uid, content: typeof data === "string" ? data : data.toString("utf8") });
      refresh();
    },
    link: async (a: string, b: string) => {
      if (table.get(b) !== undefined) throw eexistErr(b);
      const e = table.get(a);
      if (e === undefined || e.kind !== "file") throw noentErr2(a);
      table.set(b, { ...e });
      refresh();
    },
    rename: async (a: string, b: string) => {
      const e = table.get(a);
      if (e === undefined) throw noentErr2(a);
      // a DIRECTORY rename moves the whole subtree (the fs semantic)
      const moved: Array<[string, FakeEntry & { content?: string }]> = [];
      for (const [k, v] of table) {
        if (k === a || k.startsWith(`${a}/`)) moved.push([k === a ? b : `${b}${k.slice(a.length)}`, v]);
      }
      for (const k of [...table.keys()]) if (k === a || k.startsWith(`${a}/`)) table.delete(k);
      for (const [k, v] of moved) table.set(k, v);
      refresh();
    },
    mkdir: async (p: string, mode?: number) => {
      // RECURSIVE semantics (matching realFs().mkdir): an existing dir is a no-op, missing parents are created
      if (table.has(p)) {
        if (table.get(p)!.kind === "dir") return;
        throw eexistErr(p);
      }
      const segs = p.slice(1).split("/");
      let cur = "";
      for (const seg of segs) {
        cur = `${cur}/${seg}`;
        if (!table.has(cur)) table.set(cur, { kind: "dir", mode: mode ?? 0o755, uid });
        else if (table.get(cur)!.kind !== "dir") throw eexistErr(cur);
      }
      refresh();
    },
    chmod: async (p: string, mode: number) => { const e = table.get(p); if (e === undefined) throw noentErr2(p); e.mode = mode; },
    realpath: async (p: string): Promise<string> => resolvePath(table, p),
    readlink: async (p: string) => {
      const e = table.get(p);
      if (e === undefined || e.kind !== "symlink") throw noentErr2(p);
      return e.target ?? "";
    },
    symlink: async (target: string, p: string) => {
      if (table.has(p)) throw eexistErr(p);
      const i = p.lastIndexOf("/");
      if (i > 0) { const par = table.get(p.slice(0, i)); if (par === undefined || par.kind !== "dir") throw noentErr2(p); }
      table.set(p, { kind: "symlink", mode: 0o777, uid, target });
      refresh();
    },
    copyTree: async (src: string, dst: string, o?: { skip?: readonly string[] }) => {
      const skip = new Set(o?.skip ?? []);
      const srcE = table.get(src);
      if (srcE === undefined || srcE.kind !== "dir") throw noentErr2(src);
      const prefix = `${src}/`;
      const items = [...table.entries()].filter(([k]) => k.startsWith(prefix));
      table.set(dst, { kind: "dir", mode: srcE.mode, uid });
      for (const [k, v] of items) {
        const rel = k.slice(prefix.length);
        const top = rel.split("/")[0] ?? "";
        if (skip.has(top)) continue;
        const nk = `${dst}/${rel}`;
        if (v.kind === "dir") table.set(nk, { kind: "dir", mode: v.mode, uid });
        else if (v.kind === "symlink") table.set(nk, { kind: "symlink", mode: v.mode, uid, target: v.target });
        else table.set(nk, { kind: "file", mode: v.mode, uid, content: v.content ?? "" });
      }
      refresh();
    },
    readdir: async (p: string) => {
      const e = lookup(p);
      if (e === undefined || e.kind !== "dir") throw noentErr2(p);
      const kids = new Set<string>();
      for (const k of table.keys()) if (k.startsWith(`${p === "/" ? "" : p}/`)) kids.add(k.slice(p === "/" ? 1 : p.length + 1).split("/")[0]!);
      return [...kids];
    },
    unlink: async (p: string) => { if (!table.delete(p)) throw noentErr2(p); refresh(); },
    rm: async (p: string, o?: { force?: boolean }) => {
      if (!table.has(p)) { if (o?.force === true) return; throw noentErr2(p); }
      for (const k of [...table.keys()]) if (k === p || k.startsWith(`${p}/`)) table.delete(k);
      refresh();
    },
    rmdir: async (p: string) => {
      if (![...table.keys()].some((k) => k.startsWith(`${p}/`))) { if (!table.delete(p)) throw noentErr2(p); refresh(); } else throw eexistErr(p);
    },
    fdRead: fakeFdRead(lookup, uid),
    fstatFd: async (fd: number) => {
      const target = resolvePath(table, `/proc/self/fd/${fd}`);
      const e = lookup(target);
      if (e === undefined) throw new Error(`EBADF: ${fd}`);
      const st = statOf(e, 2);
      return { ino: st.ino, mode: st.mode, uid: st.uid };
    },
    fsyncPath: async () => { /* memory holds nothing */ },
  };
}

/** A full recording Ctx for the orchestrator/feature/install rows. */
export interface CtxLog { out: string[]; err: string[]; asked: Array<{ id: string; answer: unknown; question?: unknown }>; runs: RecordedRun[] }
export function mkCtx(o: {
  entries?: Record<string, FakeEntry>;
  runner?: (r: RecordedRun) => Partial<import("./types.ts").RunResult> | Promise<Partial<import("./types.ts").RunResult>>;
  answers?: import("./types.ts").Answers;
  consent?: readonly import("./types.ts").ConsentToken[];
  flags?: Partial<import("./args.ts").Flags>;
  io?: { isTty?: boolean };
  now?: () => number;
  interactive?: boolean;
  repo?: string;
} = {}): { ctx: import("./types.ts").Ctx; log: CtxLog; fs: ReturnType<typeof memFs> } {
  const out: string[] = [];
  const err: string[] = [];
  const asked: Array<{ id: string; answer: unknown }> = [];
  const log: CtxLog = { out, err, asked, runs: [] };
  const io: import("./types.ts").Out = { out: (s) => void out.push(s), err: (s) => void err.push(s), isTty: o.io?.isTty ?? false };
  // the fs is built below; the (faked) build step re-plants the staging tree through it
  // exactly like the real `npm run build` would - WRAPPED AROUND the caller's script so
  // a custom runner still models the build (the release build step of [lc109]
  // removes the staging first; a runner that creates nothing would break every swap)
  let fsRef: ReturnType<typeof memFs> | undefined;
  const userScript = o.runner ?? (() => ({ code: 0 }));
  const { runner, runs } = fakeRunner(async (r) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    const out = await userScript(r);
    const resolved = out;
    if (argv.includes("build")) {
      // re-plant ONLY when the (faked) build succeeded - a failing build leaves the
      // staging dir cleared (the row: the live tree untouched, nothing swapped)
      const code = resolved !== undefined ? (resolved as { code?: number }).code : undefined;
      if (code === undefined || code === 0) {
        const cwd = r.opts.cwd;
        const target = cwd !== undefined && cwd !== "/home/u/dev/herdr-webui" ? `${cwd}/dist/web` : "/home/u/dev/herdr-webui/dist/web.next";
        await fsRef?.rm(target, { recursive: true, force: true }).catch(() => {});
        await fsRef?.mkdir(target, 0o755).catch(() => {});
        await fsRef?.mkdir(`${target}/assets`, 0o755).catch(() => {});
        await fsRef?.writeNew(`${target}/assets/index-hwrun.js`, "JS-BYTES", 0o644).catch(() => {});
        await fsRef?.writeNew(`${target}/index.html`, "<html>built<script type=\"module\" src=\"/assets/index-hwrun.js\"></script></html>", 0o644).catch(() => {});
      }
    }
    return resolved !== undefined ? (resolved as Record<string, unknown>) : out;
  });
  log.runs = runs;
  const prompt: import("./types.ts").Prompt = {
    interactive: o.interactive ?? false,
    ask: async (q) => {
      if (q.risk !== undefined) err.push(q.risk);
      asked.push({ id: q.id, answer: undefined });
      const a = o.answers?.[q.id] !== undefined ? o.answers[q.id] : q.default;
      const bad = q.validate(a);
      if (bad !== undefined) throw new Error(`mkCtx: invalid scripted answer for ${q.id}: ${bad}`);
      asked[asked.length - 1]!.answer = a;
      return a;
    },
  };
  const flags: import("./args.ts").Flags = {
    command: "install", yes: false, features: undefined, noFeatures: false, acceptRisk: [],
    dryRun: false, noStart: false, noRestart: false, pull: "ask", force: false, pulled: false, help: false,
    ...(o.flags ?? {}),
  };
  const fs = memFs({
    "/home/u": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: 1000 },
    "/home/u/.local": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/.local/share": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/.local/share/herdr-webui": { kind: "dir", mode: 0o700, uid: 1000 },
    "/home/u/dev/herdr-webui": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/dev/herdr-webui/deploy": { kind: "dir", mode: 0o755, uid: 1000 },
    // the legacy staged build the (fake) build produced earlier - clearStaging removes it
    "/home/u/dev/herdr-webui/dist": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/dev/herdr-webui/dist/web.next": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/dev/herdr-webui/dist/web.next/assets/index-hwrun.js": { kind: "file", mode: 0o644, uid: 1000, content: "JS-BYTES" },
    "/home/u/dev/herdr-webui/dist/web.next/index.html": { kind: "file", mode: 0o644, uid: 1000, content: "<html>built<script type=\"module\" src=\"/assets/index-hwrun.js\"></script></html>" },
    "/home/u/dev/herdr-webui/package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "{\"name\":\"x\",\"lockfileVersion\":3,\"packages\":{\"\":{\"name\":\"x\",\"version\":\"1.0.0\"},\"node_modules/dep\":{\"version\":\"1.0.0\"}}}\n" },
    "/home/u/dev/herdr-webui/node_modules": { kind: "dir", mode: 0o755, uid: 1000 },
    "/home/u/dev/herdr-webui/node_modules/.package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "{\"name\":\"x\",\"version\":\"1.0.0\",\"lockfileVersion\":3,\"packages\":{\"\":{\"name\":\"x\",\"version\":\"1.0.0\"},\"node_modules/dep\":{\"version\":\"1.0.0\"}}}\n" },
    // the resolved binaries exist on the default sessionPath so the probes find them
    "/usr/bin": { kind: "dir", mode: 0o755, uid: 0 },
    "/bin": { kind: "dir", mode: 0o755, uid: 0 },
    "/usr/bin/herdr": { kind: "file", mode: 0o755, uid: 1000 },
    "/usr/bin/npm": { kind: "file", mode: 0o755, uid: 0 },
    "/usr/bin/node": { kind: "file", mode: 0o755, uid: 0 },
    "/usr/bin/systemctl": { kind: "file", mode: 0o755, uid: 0 },
    "/usr/bin/loginctl": { kind: "file", mode: 0o755, uid: 0 },
    "/bin/bash": { kind: "file", mode: 0o755, uid: 0 },
    ...(o.entries ?? {}),
  }, 1000);
  fsRef = fs;
  const ctx: import("./types.ts").Ctx = {
    home: "/home/u",
    repo: o.repo ?? "/home/u/dev/herdr-webui",
    configDir: "/home/u/.config/herdr-webui",
    dataDir: "/home/u/.local/share/herdr-webui",
    uid: 1000,
    env: { PATH: "/usr/bin:/bin", HOME: "/home/u", XDG_RUNTIME_DIR: "/run/user/1000" },
    fs,
    runner,
    prompt,
    bins: { node: "/usr/bin/node", npm: "/usr/bin/npm", bash: "/bin/bash", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl", herdr: "/usr/bin/herdr" },
    now: o.now ?? (() => 1_000_000),
    fetch: (async () => { throw new Error("no fetch in these rows"); }) as typeof fetch,
    io,
    flags,
    answers: o.answers ?? {},
    consent: new Set(o.consent ?? []),
    state: {},
    lockHeld: true,
    dryRun: flags.dryRun,
  };
  return { ctx, log, fs };
}
