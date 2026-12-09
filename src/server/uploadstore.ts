// The upload store ([lc32] T3): content-addressed pictures for the reply dialog,
// `<16 hex>.(png|jpg)` under <home>/.local/share/herdr-webui/uploads, the
// ideas/backgrounds dir rules (ensureIdeasDir reused: 0700, uid, no symlink chain).
// ONE synchronous section: sweep (leftover temps > 10 min, files > 7 days), refresh the
// mtime of a re-upload through a read-only fd (a duplicate is never written), evict the
// oldest file older than 15 minutes when the 64-file cap binds (young files are NEVER
// evicted: a full store answers full instead), temp "wx" 0600, write loop, fsync, rename.
// No client text ever reaches a path: only a validated hex `v` and the sniffed type do.
// Fully synchronous: no async, no await, no promises.
import { closeSync, fstatSync, fsyncSync, futimesSync, lstatSync, openSync, readdirSync, renameSync, unlinkSync, writeSync, constants as fsConst } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { ensureIdeasDir, ideasDir } from "./ideasfile.ts";

export const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
export const UPLOAD_MAX_FILES = 64;
export const UPLOAD_GC_AGE_MS = 7 * 24 * 3600_000;
export const UPLOAD_KEEP_MS = 15 * 60_000; // a young file is never evicted
export const UPLOAD_TEMP_AGE_MS = 10 * 60_000;

/** The one derivation of the uploads dir: the ideas dir's parent, one canonicalisation. */
export const uploadsDir = (home: string): string => join(dirname(ideasDir(home)), "uploads");

export type UploadType = "png" | "jpg";

// The store's two age models. The SWEEPS (temps, the 7-day retention) use only the REAL age:
// a future-dated file is never swept - a backwards clock step (RTC ahead at boot, an NTP
// correction, a VM restore) must never delete a just-made upload. The 64-cap EVICTION is
// the only escape: a file dated more than 60 s ahead counts as OLD there (eligible, sorted
// first), so a skewed clock can never lock the cap - and below the cap nothing is lost.
const effAge = (now: number, mtimeMs: number): number => {
  const age = now - mtimeMs;
  return age < -60_000 ? Infinity : age;
};
const realAge = (now: number, mtimeMs: number): number => now - mtimeMs;

const V_RE = /^[0-9a-f]{16}$/;
const FILE_RE = /^[0-9a-f]{16}\.(png|jpg)$/; // the ONLY names ever touched or counted
const TEMP_RE = /^\.[0-9a-f]{16}\.[0-9a-f]+\.tmp$/;

export interface UploadStore {
  /** ONE synchronous section. The stored file's absolute path, or why it failed ("full": the cap holds only young files). */
  put(bytes: Buffer, v: string, type: UploadType): { ok: true; path: string } | { ok: false; why: "full" | "failed" };
}

export function createUploadStore(o: { home: string; now?: () => number }): UploadStore {
  const dir = uploadsDir(o.home);
  const now = o.now ?? Date.now;
  return {
    put(bytes: Buffer, v: string, type: UploadType): { ok: true; path: string } | { ok: false; why: "full" | "failed" } {
      if (!V_RE.test(v) || (type !== "png" && type !== "jpg")) return { ok: false, why: "failed" }; // checked before any path is built
      const path = join(dir, `${v}.${type}`);
      let tfd: number | undefined;
      let temp: string | undefined;
      try {
        if (ensureIdeasDir(dir) !== "ok") return { ok: false, why: "failed" };
        const t = now();
        let count = 0;
        const files: Array<{ name: string; mtimeMs: number }> = [];
        for (const name of readdirSync(dir)) {
          if (TEMP_RE.test(name)) {
            // leftover temps: swept when older than the grace window (lstat only, never followed)
            try {
              const st = lstatSync(join(dir, name));
              if (st.isFile() && realAge(t, st.mtimeMs) > UPLOAD_TEMP_AGE_MS) unlinkSync(join(dir, name)); // REAL age: a future-dated temp is never swept
            } catch { /* raced away: fine */ }
            continue;
          }
          if (!FILE_RE.test(name)) continue; // any other name is never touched and never counted
          try {
            const st = lstatSync(join(dir, name));
            if (!st.isFile()) continue; // a symlink, a FIFO, a directory: skipped, never followed
            if (realAge(t, st.mtimeMs) > UPLOAD_GC_AGE_MS) {
              unlinkSync(join(dir, name)); // past the retention window; a future-dated file is never swept
              continue;
            }
            files.push({ name, mtimeMs: st.mtimeMs }); // counted even when future-dated: the eviction is its only escape
            count++;
          } catch { /* raced away: keep counting nothing */ }
        }
        // an existing file for this v: refresh its mtime, never write a duplicate
        let st;
        try { st = lstatSync(path); } catch { st = undefined; }
        if (st !== undefined) {
          const fd = openSync(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK); // a symlink ELOOPs, a FIFO never blocks
          try {
            if (!fstatSync(fd).isFile()) return { ok: false, why: "failed" }; // the fd is checked, not the path
            futimesSync(fd, t / 1000, t / 1000); // explicit times need ownership only, never write permission
          } finally {
            closeSync(fd);
          }
          return { ok: true, path };
        }
        // the cap: count the evictable (old) files FIRST - deleting anything when eviction
        // cannot free the cap would lose data for nothing; a store full of young files answers
        // full without touching a single file
        if (count >= UPLOAD_MAX_FILES) {
          const eligible = files.filter((f) => effAge(t, f.mtimeMs) > UPLOAD_KEEP_MS);
          if (count - eligible.length >= UPLOAD_MAX_FILES) return { ok: false, why: "full" };
          eligible.sort((a, b) => effAge(t, b.mtimeMs) - effAge(t, a.mtimeMs) || (a.name < b.name ? -1 : 1)); // the OLDEST effective age first (a future-dated file is infinitely old), name as the tie-break
          const need = count - UPLOAD_MAX_FILES + 1; // evict exactly what frees the cap, no more
          for (let i = 0; i < need; i++) {
            try {
              unlinkSync(join(dir, eligible[i]!.name));
            } catch {
              return { ok: false, why: "failed" };
            }
            files.splice(files.indexOf(eligible[i]!), 1);
            count--;
          }
        }
        temp = join(dir, `.${v}.${randomBytes(6).toString("hex")}.tmp`); // an ASSIGNMENT: the outer catch must see it
        try {
          tfd = openSync(temp, "wx", 0o600);
          let off = 0;
          while (off < bytes.length) { // a short count that does not progress is a failure
            const n = writeSync(tfd, bytes.subarray(off));
            if (n <= 0) throw new Error("short write");
            off += n;
          }
          futimesSync(tfd, t / 1000, t / 1000); // stamp with the STORE's clock: the age model holds under any clock
          fsyncSync(tfd);
          closeSync(tfd);
          tfd = undefined;
          renameSync(temp, path);
        } catch {
          try { if (tfd !== undefined) closeSync(tfd); } catch { /* already closed */ }
          try { unlinkSync(temp); } catch { /* nothing to clean */ }
          return { ok: false, why: "failed" };
        }
        return { ok: true, path };
      } catch {
        try { if (tfd !== undefined) closeSync(tfd); } catch { /* already closed */ }
        try { if (temp !== undefined) unlinkSync(temp); } catch { /* nothing to clean */ }
        return { ok: false, why: "failed" };
      }
    },
  };
}

/** THE wiring: main.ts and http-fixture.ts both call it, so neither can forget `now`. */
export function uploadStoreFor(home: string, now?: () => number): UploadStore {
  return createUploadStore({ home, now });
}
