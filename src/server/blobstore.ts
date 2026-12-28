// lc98-w5: the safe copy of handed-in files. One content-addressed store per session, <workDir>/<session>/blobs/<sha256>,
// written by the CLI (with the agent's own rights) and the server, read by the download route. Refusals are fixed words,
// never a path or a name. These rules stop accidents and careless hand-ins, not a hostile agent of the same user.
import { closeSync, constants as fsConst, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isSessionName } from "./ids.ts";
import { DELIVER_SHA_RE, isDeliverName, type DeliverFile } from "../shared/queueassign.ts";

export const BLOB_MAX_BYTES = 8 * 1024 * 1024;
export const SESSION_BLOBS_MAX_BYTES = 512 * 1024 * 1024;
export const REVISION_FILES_MAX = 20;

export type StoreRefusal = "bad_session" | "bad_dir" | "too_large" | "full" | "failed";
export type IngestRefusal = StoreRefusal | "missing" | "outside" | "dot_path" | "secret_name" | "bad_name" | "not_file" | "foreign_owner" | "hardlink" | "world_writable" | "changed";
export interface IngestOptions {
  /** The source file must belong to this user (default: the process user). */
  uid?: number;
  /** Test seam: before the source is opened, and after it was copied. */
  step?: (at: "open" | "copied") => void;
}

class Refused extends Error {
  readonly why: IngestRefusal;
  constructor(why: IngestRefusal) { super(why); this.why = why; }
}
const refuse = (why: IngestRefusal): never => { throw new Refused(why); };
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const whyOf = (e: unknown): IngestRefusal => (e instanceof Refused ? e.why : "failed");

const SECRET_NAME_RE = /\.(env|pem|key)$|^id_|^auth\.json$|^credentials|^secrets/i;

/** workDir/<session>/blobs, made if missing: every level our own, 0700, no symlink (the rule of workstore.ts). */
function blobsDir(workDir: string, session: string): string {
  if (!isSessionName(session)) refuse("bad_session");
  const uid = process.getuid?.() ?? 0;
  const root = resolve(workDir);
  const blobs = join(root, session, "blobs");
  for (const dir of [root, join(root, session), blobs]) {
    let ok = false;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(dir);
      ok = st.isDirectory() && st.uid === uid && (st.mode & 0o777) === 0o700 && realpathSync(dir) === dir;
    } catch { /* refused below */ }
    if (!ok) refuse("bad_dir");
  }
  return blobs;
}

/** Writes what `fill` hands over into a temp file, then renames it to its hash. Only our own temp is ever removed. */
function store(blobs: string, fill: (write: (chunk: Buffer) => void) => void): { sha: string; size: number } {
  const own = `.${randomBytes(8).toString("hex")}.tmp`;
  const tmp = join(blobs, own);
  const fd = openSync(tmp, "wx", 0o600);
  let done = false;
  try {
    const hash = createHash("sha256");
    let size = 0;
    fill((chunk) => {
      hash.update(chunk);
      size += chunk.length;
      for (let off = 0; off < chunk.length; ) off += writeSync(fd, chunk, off, chunk.length - off);
    });
    fsyncSync(fd);
    const sha = hash.digest("hex");
    const final = join(blobs, sha);
    let have = false;
    try {
      const st = lstatSync(final);
      have = st.isFile() && st.size === size;
    } catch { /* new */ }
    // shortcut: two writers at once can pass the limit by one file each; a lock if the limit must be exact
    if (!have) {
      let used = size;
      for (const name of readdirSync(blobs)) {
        if (name === own) continue;
        try {
          const st = lstatSync(join(blobs, name));
          if (st.isFile()) used += st.size;
        } catch { /* another writer's temp, renamed meanwhile */ }
      }
      if (used > SESSION_BLOBS_MAX_BYTES) refuse("full");
    }
    renameSync(tmp, final);
    done = true;
    return { sha, size };
  } finally {
    closeSync(fd);
    if (!done) try { unlinkSync(tmp); } catch { /* never fatal */ }
  }
}

/** The checks of design 3.5 and S1, then the copy. `path` is as the caller typed it (relative to the cwd). */
export function ingestFile(workDir: string, session: string, projectDir: string, path: string, o: IngestOptions = {}): { ok: true; file: DeliverFile } | { ok: false; why: IngestRefusal } {
  let fd: number | undefined;
  try {
    const blobs = blobsDir(workDir, session);
    const typed = resolve(path);
    let project: string;
    let real: string;
    try {
      project = realpathSync(projectDir);
      real = join(realpathSync(dirname(typed)), basename(typed));
    } catch {
      return { ok: false, why: "missing" };
    }
    // every rule about the place looks at the REAL path below the real project dir (S1)
    const rel = relative(project, real);
    if (rel === "" || rel === ".." || rel.startsWith("../")) refuse("outside");
    const parts = rel.split("/");
    const reports = parts.length > 2 && parts[0] === ".herdr-team" && parts[1] === "reports";
    if (parts.slice(reports ? 2 : 0).some((p) => p.startsWith("."))) refuse("dot_path");
    const name = basename(real);
    if (SECRET_NAME_RE.test(name)) refuse("secret_name");
    if (!isDeliverName(name)) refuse("bad_name");

    o.step?.("open");
    try {
      fd = openSync(real, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      const code = codeOf(e);
      refuse(code === "ENOENT" ? "missing" : code === "ELOOP" || code === "ENXIO" ? "not_file" : "failed");
    }
    // O_NOFOLLOW guards only the last part: ask the kernel which file is really open (no /proc = refused)
    if (readlinkSync(`/proc/self/fd/${fd}`) !== real) refuse("outside");
    const before = fstatSync(fd!);
    if (!before.isFile()) refuse("not_file");
    if (before.uid !== (o.uid ?? process.getuid?.() ?? 0)) refuse("foreign_owner");
    if (before.nlink !== 1) refuse("hardlink");
    if ((before.mode & 0o002) !== 0) refuse("world_writable");
    if (before.size > BLOB_MAX_BYTES) refuse("too_large");

    const { sha, size } = store(blobs, (write) => {
      const chunk = Buffer.alloc(64 * 1024);
      let at = 0;
      for (;;) {
        const n = readSync(fd!, chunk, 0, chunk.length, at);
        if (n <= 0) break;
        at += n;
        if (at > before.size) refuse("changed"); // it grew: never read on
        write(chunk.subarray(0, n));
      }
      o.step?.("copied");
      const after = fstatSync(fd!);
      if (at !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) refuse("changed");
    });
    return { ok: true, file: { name, sha, size } };
  } catch (e) {
    return { ok: false, why: whyOf(e) };
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* never fatal */ }
  }
}

/** One hand-in: at most 20 files, no two with one name (S1). Nothing is to be recorded unless all of them are ok. */
export function ingestFiles(workDir: string, session: string, projectDir: string, paths: readonly string[]): { ok: true; files: DeliverFile[] } | { ok: false; why: IngestRefusal | "too_many" | "same_name"; index?: number } {
  if (paths.length > REVISION_FILES_MAX) return { ok: false, why: "too_many" };
  if (new Set(paths.map((p) => basename(resolve(p)))).size !== paths.length) return { ok: false, why: "same_name" };
  const files: DeliverFile[] = [];
  for (const [index, path] of paths.entries()) {
    const r = ingestFile(workDir, session, projectDir, path);
    if (!r.ok) return { ok: false, why: r.why, index };
    files.push(r.file);
  }
  return { ok: true, files };
}

/** The same store for bytes the server already holds. */
export function putBytes(workDir: string, session: string, buf: Buffer): { ok: true; sha: string; size: number } | { ok: false; why: StoreRefusal } {
  try {
    const blobs = blobsDir(workDir, session);
    if (buf.length > BLOB_MAX_BYTES) refuse("too_large");
    return { ok: true, ...store(blobs, (write) => write(buf)) };
  } catch (e) {
    return { ok: false, why: whyOf(e) as StoreRefusal };
  }
}

/** The first `max` bytes of a blob of `size` bytes: enough to say what kind of file it is, not to hand it out
 *  (nothing is proven). undefined = not there, not ours or not that size. */
export function readBlobHead(workDir: string, session: string, sha: string, size: number, max: number): Buffer | undefined {
  if (!isSessionName(session) || !DELIVER_SHA_RE.test(sha)) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(join(workDir, session, "blobs", sha), fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== (process.getuid?.() ?? 0) || st.size !== size) return undefined;
    const data = Buffer.alloc(Math.min(size, max));
    let off = 0;
    for (let n = 1; off < data.length && n > 0; off += n) n = readSync(fd, data, off, data.length - off, off);
    return off === data.length ? data : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* never fatal */ }
  }
}

/** Reads one blob and proves it is what its name says. Reads only, creates nothing. */
export function readBlob(workDir: string, session: string, sha: string): { ok: true; data: Buffer } | { ok: false; why: "missing" | "damaged" } {
  if (!isSessionName(session) || !DELIVER_SHA_RE.test(sha)) return { ok: false, why: "missing" };
  let fd: number | undefined;
  try {
    fd = openSync(join(workDir, session, "blobs", sha), fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== (process.getuid?.() ?? 0) || st.size > BLOB_MAX_BYTES) return { ok: false, why: "damaged" };
    const data = Buffer.alloc(st.size);
    let off = 0;
    for (let n = 1; off < st.size && n > 0; off += n) n = readSync(fd, data, off, st.size - off, off);
    if (off !== st.size || createHash("sha256").update(data).digest("hex") !== sha) return { ok: false, why: "damaged" };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, why: codeOf(e) === "ENOENT" ? "missing" : "damaged" };
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* never fatal */ }
  }
}
