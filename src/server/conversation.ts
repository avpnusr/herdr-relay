// Guarded tail reader for the Conversation view [lc44]: the path comes from a HOSTILE
// pane process. Every rule below must hold before one byte is read; any failure is
// {ok:false} — never a reason, never the path. Fd-based like privatefile.ts: open once
// with O_NOFOLLOW|O_NONBLOCK, fstat the SAME fd, read only from that fd.
import { Buffer } from "node:buffer";
import { constants, lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { lastSpokenText, renderConversation } from "./conversation-render.ts";
import { readNewLines, type ReadSeams } from "./pisessionread.ts";

export type ConversationResult =
  | { ok: true; text: string; truncated: boolean; version: string; cached: boolean }
  | { ok: false }; // never a reason, never the path

export const LAST_TAIL_BYTES = 1024 * 1024;

export type LastMessageResult =
  | { ok: true; text: string; at?: number; truncated: boolean }
  | { ok: false }; // never a reason, never the path

export interface ConversationReader {
  read(path: string, root: string): Promise<ConversationResult>;
  lastMessage(path: string, root: string): Promise<LastMessageResult>;
}

export type TailResult =
  | { ok: true; unchanged: true; key: string }
  | { ok: true; unchanged?: undefined; lines: string[]; cut: boolean; key: string }
  | { ok: false }; // never a reason, never the path

export interface ScanState { dev: number; ino: number; pos: number; skipping: boolean }
export interface ReadFromOpts {
  first: number; // first/reset read starts at max(0, size - first)
  chunk: number; // readNewLines chunk size
  budget: number; // readNewLines maxBytes for THIS call
  lineMax: number; // lines longer than this are skipped by readNewLines
  onLine: (line: string) => void; // called per complete line, in order
  wrapSeam?: (s: Pick<ReadSeams, "read">) => Pick<ReadSeams, "read">; // TEST hook: lets a test count or fake reads
}
export type ReadFromResult =
  | { ok: true; state: ScanState; reset: boolean; budgetHit: boolean; failed: boolean; skipped: number }
  | { ok: false }; // never a reason, never the path

export interface ThreadReader {
  /** the last `bytes` of the file cut at a line start; `prevKey` equal to the current key answers {unchanged} BEFORE any read */
  tail(path: string, root: string, bytes: number, prevKey?: string): Promise<TailResult>;
  /** incremental read [state.pos, size) through readNewLines; returns the new state (reset rules, budget, lineMax) */
  readFrom(path: string, root: string, state: ScanState | undefined, o: ReadFromOpts): Promise<ReadFromResult>;
}

const MAX_PATH = 4096;
const TAIL_BYTES = 8 * 1024 * 1024;
const CACHE_MAX = 8;

// strictly inside by path components — never startsWith ("/root2" starts with "/root")
const inside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

export function createConversationReader(o?: { uid?: number; home?: string }): ConversationReader & ThreadReader {
  // no getuid (not Linux): ownership can never be checked, so fail closed
  const uid = o?.uid ?? process.getuid?.();
  const home = o?.home ?? homedir();
  // instance-local LRU of rendered results (no module state), oldest entry evicted first
  const cache = new Map<string, { key: string; text: string; truncated: boolean; version: string }>();

  // the last `bytes` of the file, cut to a line start; `cut` = the window dropped the head
  const readTail = async (fh: FileHandle, size: number, bytes: number): Promise<{ data: Buffer; cut: boolean }> => {
    const start = Math.max(0, size - bytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = await fh.read(buf, off, len - off, start + off);
      if (n.bytesRead <= 0) break; // the file shrank: use what is there
      off += n.bytesRead;
    }
    let data = buf.subarray(0, off);
    if (start > 0) {
      const nl = data.indexOf(0x0a); // drop the partial first line, if any
      data = nl === -1 ? Buffer.alloc(0) : data.subarray(nl + 1);
    }
    return { data, cut: start > 0 };
  };

  // every guard before one byte is read; `fn` runs only on the verified fd, inside try/finally
  const withGuardedFile = async <T>(
    path: string,
    root: string,
    fn: (fh: FileHandle, st: Stats, real: string) => Promise<T>,
  ): Promise<T | { ok: false }> => {
    try {
      if (uid === undefined) return { ok: false };
      // 1. the raw path shape (a hostile string)
      if (typeof path !== "string" || path.length < 1 || path.length > MAX_PATH) return { ok: false };
      if (path.includes("\0") || !path.startsWith("/") || !path.endsWith(".jsonl")) return { ok: false };
      // 2. the root: a real, own, private directory strictly inside the real home
      const realHome = await realpath(home);
      const realRoot = await realpath(root);
      const rst = await lstat(realRoot);
      if (!rst.isDirectory() || rst.uid !== uid || (rst.mode & 0o002) !== 0) return { ok: false };
      if (!inside(realHome, realRoot)) return { ok: false };
      // 3a. lexical containment BEFORE realpath: a hostile path (e.g. on a hung mount)
      // must never be resolved, so refuse on the name alone first
      const lexical = resolve(path);
      if (!inside(root, lexical) && !inside(realRoot, lexical)) return { ok: false };
      // 3. the file: real path inside the real root (again .jsonl, on the REAL name)
      const real = await realpath(path);
      if (!real.endsWith(".jsonl")) return { ok: false };
      if (!inside(realRoot, real)) return { ok: false };
      // 4. open once, fstat the SAME fd (a symlink target here fails at open: O_NOFOLLOW)
      const fh = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        // C1: the fd may point somewhere else than `real` if the directory was swapped
        // between realpath and open; re-check where it REALLY points (Linux only, /proc)
        const via = await realpath(`/proc/self/fd/${fh.fd}`);
        if (!via.endsWith(".jsonl") || !inside(realRoot, via)) return { ok: false };
        const st = await fh.stat();
        if (!st.isFile() || st.uid !== uid || (st.mode & 0o002) !== 0 || st.nlink !== 1 || st.size < 1) return { ok: false };
        return await fn(fh, st, real);
      } finally {
        await fh.close();
      }
    } catch {
      return { ok: false };
    }
  };

  return {
    async read(path: string, root: string): Promise<ConversationResult> {
      return withGuardedFile(path, root, async (fh, st, real) => {
        // 5. the cache key binds the rendered text to this exact file state
        const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
        const hit = cache.get(real);
        if (hit !== undefined && hit.key === key) {
          cache.delete(real);
          cache.set(real, hit); // re-insert: a hit is the most recently used
          return { ok: true, text: hit.text, truncated: hit.truncated, version: hit.version, cached: true };
        }
        // 6. the tail: at most the last 8 MiB, cut to a line start
        const { data, cut } = await readTail(fh, st.size, TAIL_BYTES);
        const lines = data.toString("utf8").split("\n").filter((l) => l !== "");
        // 7-8. render (never throws per line) and a hex-only version for the protocol
        const r = renderConversation(lines);
        const truncated = r.truncated || cut;
        const version = createHash("sha256").update(key).digest("hex").slice(0, 32);
        // 9. store and return (evict the oldest first)
        cache.delete(real);
        cache.set(real, { key, text: r.text, truncated, version });
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        return { ok: true, text: r.text, truncated, version, cached: false };
      });
    },
    async lastMessage(path: string, root: string): Promise<LastMessageResult> {
      return withGuardedFile(path, root, async (fh, st) => {
        const { data } = await readTail(fh, st.size, LAST_TAIL_BYTES);
        const lines = data.toString("utf8").split("\n").filter((l) => l !== "");
        const last = lastSpokenText(lines);
        if (last === undefined) return { ok: false };
        return { ok: true, text: last.text, ...(last.at !== undefined ? { at: last.at } : {}), truncated: last.truncated };
      });
    },
    async tail(path: string, root: string, bytes: number, prevKey?: string): Promise<TailResult> {
      if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1 || bytes > 64 * 1024 * 1024) return { ok: false };
      return withGuardedFile(path, root, async (fh, st) => {
        const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
        if (prevKey !== undefined && prevKey === key) return { ok: true, unchanged: true, key };
        const { data, cut } = await readTail(fh, st.size, bytes);
        const lines = data.toString("utf8").split("\n").filter((l) => l !== "");
        return { ok: true, lines, cut, key };
      });
    },
    async readFrom(path: string, root: string, state: ScanState | undefined, o: ReadFromOpts): Promise<ReadFromResult> {
      if (o === null || typeof o !== "object") return { ok: false };
      const validOpts =
        typeof o.first === "number" && Number.isInteger(o.first) && o.first >= 1 && o.first <= 256 * 1024 * 1024 &&
        typeof o.chunk === "number" && Number.isInteger(o.chunk) && o.chunk >= 1 && o.chunk <= 4 * 1024 * 1024 &&
        typeof o.lineMax === "number" && Number.isInteger(o.lineMax) && o.lineMax >= 1 && o.lineMax <= 8 * 1024 * 1024 &&
        typeof o.budget === "number" && (o.budget === Infinity || (Number.isInteger(o.budget) && o.budget >= 1)) &&
        typeof o.onLine === "function";
      if (!validOpts) return { ok: false };
      return withGuardedFile(path, root, async (fh, st) => {
        const size = st.size, dev = st.dev, ino = st.ino;
        let reset = state === undefined || state.dev !== dev || state.ino !== ino || size < state.pos;
        if (!reset && state !== undefined && state.pos > 0 && !state.skipping && size > state.pos) {
          // catches a truncate-and-regrow of the SAME inode: pos must sit just after a LF
          let prev = -1;
          try {
            const one = Buffer.alloc(1);
            const r = await fh.read(one, 0, 1, state.pos - 1);
            if (r.bytesRead === 1) prev = one[0]!;
          } catch {
            prev = -1; // a read failure counts as "not LF"
          }
          if (prev !== 0x0a) reset = true;
        }
        let cur: { pos: number; skipping: boolean };
        if (reset) {
          const start = Math.max(0, size - o.first);
          cur = { pos: start, skipping: start > 0 }; // the partial first line of a mid-file start is dropped
        } else {
          cur = { pos: state!.pos, skipping: state!.skipping };
        }
        if (!reset && size === cur.pos) {
          return { ok: true, state: { dev, ino, pos: cur.pos, skipping: cur.skipping }, reset: false, budgetHit: false, failed: false, skipped: 0 };
        }
        const baseSeam: Pick<ReadSeams, "read"> = {
          read: async (_fd, buf, position, length) => {
            const r = await fh.read(buf, 0, length, position);
            return { bytes: r.bytesRead };
          },
        };
        const seam = o.wrapSeam !== undefined ? o.wrapSeam(baseSeam) : baseSeam;
        const res = await readNewLines(seam, fh.fd, size, cur, { chunk: o.chunk, lineMax: o.lineMax, maxBytes: o.budget }, (line) => { o.onLine(line); });
        return { ok: true, state: { dev, ino, pos: res.state.pos, skipping: res.state.skipping }, reset, budgetHit: res.budgetHit, failed: res.failed, skipped: res.skipped };
      });
    },
  };
}
