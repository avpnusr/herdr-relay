// Private files in the config dir (settings, the mode file, the container token/env): fd-based bounded reads and atomic
// 0600 writes, the same rules as settingsstore.ts. Reasons are fixed strings, never content.
import { closeSync, constants as fsConstants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export type ReadResult = { ok: true; text: string } | { ok: false; reason: "missing" | "not a regular file" | "too large" | "unreadable" | "foreign owner" | "wrong mode" };

export type ReadBufferResult = { ok: true; data: Buffer } | { ok: false; reason: "missing" | "not a regular file" | "too large" | "unreadable" | "foreign owner" | "wrong mode" };

export function readPrivateBuffer(file: string, maxBytes: number, o?: { requireUid?: number; requireMode?: number }): ReadBufferResult {
  // open ONCE with O_NOFOLLOW|O_NONBLOCK and read from THAT fd: what was checked is what is read
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "missing" };
    return { ok: false, reason: code === "ELOOP" ? "not a regular file" : "unreadable" }; // ELOOP = a symlink
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: "not a regular file" }; // FIFO, device, directory
    if (o?.requireUid !== undefined && st.uid !== o.requireUid) return { ok: false, reason: "foreign owner" }; // [T8-fix m2]
    if (o?.requireMode !== undefined && (st.mode & 0o777) !== o.requireMode) return { ok: false, reason: "wrong mode" }; // [T8-fix m2]
    if (st.size > maxBytes) return { ok: false, reason: "too large" };
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break; // the file shrank: use what is there
      off += n;
    }
    return { ok: true, data: buf.subarray(0, off) };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    try { closeSync(fd); } catch { /* never fatal */ }
  }
}

export function readPrivateFile(file: string, maxBytes: number, o?: { requireUid?: number; requireMode?: number }): ReadResult {
  const r = readPrivateBuffer(file, maxBytes, o);
  return r.ok ? { ok: true, text: r.data.toString("utf8") } : r;
}

/** Atomic 0600 write (mkdir -p 0700, random temp, wx, rename). Throws on failure; the temp is
 *  removed, but with `fsyncDir` the renamed file may already be in place. The directory is fsynced
 *  after the rename when `fsyncDir` is true (off by default; a revocation needs it). */
export function writePrivateFile(dir: string, base: string, text: string, o?: { fsyncDir?: boolean }): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a crash between write and rename can leave a temp: remove ours (lstat, never follow a symlink with the name)
  const stale = new RegExp(`^\\.${base.replace(/[^A-Za-z0-9]/g, "\\$&")}\\.[0-9a-f]+\\.tmp$`);
  try {
    for (const n of readdirSync(dir)) {
      if (!stale.test(n)) continue;
      try {
        if (lstatSync(join(dir, n)).isFile()) unlinkSync(join(dir, n));
      } catch { /* raced away */ }
    }
  } catch { /* unreadable dir: the write below reports it */ }
  const tmp = join(dir, `.${base}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      const buf = Buffer.from(text, "utf8");
      for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
      fsyncSync(fd); // a power loss must not leave a truncated file under the final name
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, base));
    if (o?.fsyncDir) {
      const dfd = openSync(dir, fsConstants.O_RDONLY);
      try { fsyncSync(dfd); } finally { closeSync(dfd); }
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* renamed or never created */ }
  }
}
