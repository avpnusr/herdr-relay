// The background file store (terminal backgrounds spec rev 2 + amendments A1, T3):
// content-addressed files <16 hex>.jpg under <home>/.local/share/herdr-webui/backgrounds.
// The directory rules are the ideas store's (ensureIdeasDir is reused, not copied): 0700,
// uid, no symlink anywhere. Every path is built only from a v that matches BG_V_RE; no
// client-controlled name ever reaches the disk. put is ONE synchronous section (no await):
// ensure dir, GC, existing-file check, count, temp "wx" 0600, fsync, rename. Only node:fs
// sync calls; nothing here decodes pixels.
import { closeSync, fstatSync, fsyncSync, futimesSync, lstatSync, openSync, readSync, readdirSync, renameSync, unlinkSync, writeSync, constants as fsConst } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { BG_V_RE, bgReferenced, type Backgrounds } from "../shared/background.ts";
import type { SessionIcons } from "../shared/sessionicons.ts";
import type { Owner } from "../shared/owner.ts";
import { JPEG_MAX_BYTES } from "./jpegstrip.ts";
import { ensureIdeasDir, ideasDir } from "./ideasfile.ts";

export const BG_MAX_FILES = 131; // 130 x 512 KiB + 1 owner avatar = 65 MiB: 66 backgrounds + 64 session icons + the avatar, the whole store's worst case
export const BG_GC_AGE_MS = 10 * 60_000; // a fresh upload not yet referenced is younger

/** The one derivation of the backgrounds dir: the ideas dir's parent, so both stores share one canonical home. */
export const backgroundsDir = (home: string): string => join(dirname(ideasDir(home)), "backgrounds");

export interface BackgroundStore {
  /** ONE synchronous section (no await): ensure dir, GC, existing-file check, count, temp "wx" 0600, fsync, rename. */
  put(stripped: Buffer, v: string): "ok" | "full" | "failed";
  /** O_NOFOLLOW + O_NONBLOCK, fstat isFile, size <= 512 KiB; undefined for a bad v, a missing file, a symlink, a non-regular file. */
  read(v: string): Buffer | undefined;
}

/** The ONE wiring both main.ts and http-fixture.ts use: the GC reads the LIVE settings value, so a wrong closure would delete the owner's in-use pictures. */
export function backgroundStoreFor(settings: { get(): { backgrounds: Backgrounds; owner: Owner; sessionIcons: SessionIcons } }, home: string, now?: () => number): BackgroundStore {
  return createBackgroundStore({
    home,
    now,
    referenced: () => {
      const s = settings.get();
      const out = new Set(bgReferenced(s.backgrounds));
      if (s.owner.avatar !== "") out.add(s.owner.avatar); // [lc90-t3] the owner's avatar survives the GC
      for (const v of Object.values(s.sessionIcons)) out.add(v); // [lc126] session icons survive the GC
      return out;
    },
  });
}

const FILE_RE = /^([0-9a-f]{16})\.jpg$/;
const TEMP_RE = /^\.[0-9a-f]{16}\.[0-9a-f]+\.tmp$/;

export function createBackgroundStore(o: { home: string; now?: () => number; referenced(): ReadonlySet<string> }): BackgroundStore {
  const dir = backgroundsDir(o.home);
  const now = o.now ?? Date.now;

  return {
    put(stripped: Buffer, v: string): "ok" | "full" | "failed" {
      if (!BG_V_RE.test(v)) return "failed"; // the v is checked before any path is built
      try {
        if (ensureIdeasDir(dir) !== "ok") return "failed"; // 0700, uid, no symlink chain: the ideas rules
        const t = now();
        const referenced = o.referenced();
        let count = 0;
        for (const name of readdirSync(dir)) {
          const m = FILE_RE.exec(name);
          if (m === null) {
            // leftover temps: swept when older than the grace window (lstat only, never followed)
            if (TEMP_RE.test(name)) {
              try {
                const st = lstatSync(join(dir, name));
                if (st.isFile() && t - st.mtimeMs > BG_GC_AGE_MS) unlinkSync(join(dir, name));
              } catch { /* raced away: fine */ }
            }
            continue; // any other name (notes.txt, x.jpg) is never touched and never counted
          }
          const fileV = m[1]!;
          if (referenced.has(fileV)) {
            count++;
            continue;
          }
          try {
            const st = lstatSync(join(dir, name));
            if (t - st.mtimeMs > BG_GC_AGE_MS) {
              unlinkSync(join(dir, name)); // an orphan past the grace window
              continue;
            }
          } catch { /* raced away: keep counting it */ }
          count++;
        }
        const path = join(dir, `${v}.jpg`);
        let st;
        try { st = lstatSync(path); } catch { /* not there yet */ }
        if (st !== undefined) {
          if (!st.isFile()) return "failed"; // a symlink, a FIFO: never followed, never replaced
          const fd = openSync(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK); // O_NONBLOCK like read(): a FIFO swap cannot block the event loop
          try {
            if (!fstatSync(fd).isFile()) return "failed"; // the fd is checked, not the path: no TOCTOU
            futimesSync(fd, t / 1000, t / 1000); // explicit times need ownership only, never write access
          } finally { closeSync(fd); } // the grace window covers every upload
          return "ok"; // content-addressed: the same v means the same bytes; a no-op rename
        }
        if (count >= BG_MAX_FILES) return "full";
        const temp = join(dir, `.${v}.${randomBytes(6).toString("hex")}.tmp`);
        let tfd: number | undefined;
        try {
          tfd = openSync(temp, "wx", 0o600);
          let off = 0;
          while (off < stripped.length) { // a short count that does not progress is a failure
            const n = writeSync(tfd, stripped.subarray(off));
            if (n <= 0) throw new Error("short write");
            off += n;
          }
          fsyncSync(tfd);
          closeSync(tfd);
          tfd = undefined;
          renameSync(temp, path);
          return "ok";
        } catch {
          try { if (tfd !== undefined) closeSync(tfd); } catch { /* already closed */ }
          try { unlinkSync(temp); } catch { /* nothing to clean */ }
          return "failed";
        }
      } catch {
        return "failed";
      }
    },
    read(v: string): Buffer | undefined {
      if (!BG_V_RE.test(v)) return undefined;
      let fd: number | undefined;
      try {
        try {
          fd = openSync(join(dir, `${v}.jpg`), fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
        } catch {
          return undefined; // missing, or a symlink (ELOOP)
        }
        const st = fstatSync(fd); // the fd is checked, not the path: no TOCTOU
        if (!st.isFile() || st.size > JPEG_MAX_BYTES) {
          closeSync(fd);
          return undefined; // a FIFO, a directory, a device, an oversize plant
        }
        const buf = Buffer.alloc(st.size);
        let read = 0;
        while (read < st.size) {
          const n = readSync(fd, buf, read, st.size - read, read);
          if (n <= 0) break;
          read += n;
        }
        closeSync(fd);
        fd = undefined;
        return buf.subarray(0, read);
      } catch {
        return undefined;
      } finally {
        if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
      }
    },
  };
}
