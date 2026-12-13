// Guarded tail reader for the Conversation view [lc44]: the path comes from a HOSTILE
// pane process. Every rule below must hold before one byte is read; any failure is
// {ok:false} — never a reason, never the path. Fd-based like privatefile.ts: open once
// with O_NOFOLLOW|O_NONBLOCK, fstat the SAME fd, read only from that fd.
import { Buffer } from "node:buffer";
import { constants, lstat, open, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { renderConversation } from "./conversation-render.ts";

export type ConversationResult =
  | { ok: true; text: string; truncated: boolean; version: string; cached: boolean }
  | { ok: false }; // never a reason, never the path

export interface ConversationReader { read(path: string, root: string): Promise<ConversationResult> }

const MAX_PATH = 4096;
const TAIL_BYTES = 8 * 1024 * 1024;
const CACHE_MAX = 8;

// strictly inside by path components — never startsWith ("/root2" starts with "/root")
const inside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

export function createConversationReader(o?: { uid?: number; home?: string }): ConversationReader {
  // no getuid (not Linux): ownership can never be checked, so fail closed
  const uid = o?.uid ?? process.getuid?.();
  const home = o?.home ?? homedir();
  // instance-local LRU of rendered results (no module state), oldest entry evicted first
  const cache = new Map<string, { key: string; text: string; truncated: boolean; version: string }>();

  return {
    async read(path: string, root: string): Promise<ConversationResult> {
      try {
        if (uid === undefined) return { ok: false };
        // 1. the raw path shape (a hostile string)
        if (typeof path !== "string" || path.length < 1 || path.length > MAX_PATH) return { ok: false };
        if (path.includes("\0") || !path.startsWith("/") || !path.endsWith(".jsonl")) return { ok: false };
        // 2. the root: a real, own, private directory strictly inside the real home
        const realHome = await realpath(home);
        const realRoot = await realpath(root);
        const rst = await lstat(realRoot);
        if (!rst.isDirectory() || rst.uid !== uid || (rst.mode & 0o022) !== 0) return { ok: false };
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
          if (!st.isFile() || st.uid !== uid || (st.mode & 0o022) !== 0 || st.nlink !== 1 || st.size < 1) return { ok: false };
          // 5. the cache key binds the rendered text to this exact file state
          const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
          const hit = cache.get(real);
          if (hit !== undefined && hit.key === key) {
            cache.delete(real);
            cache.set(real, hit); // re-insert: a hit is the most recently used
            return { ok: true, text: hit.text, truncated: hit.truncated, version: hit.version, cached: true };
          }
          // 6. the tail: at most the last 8 MiB, cut to a line start
          const start = Math.max(0, st.size - TAIL_BYTES);
          const len = st.size - start;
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
          const lines = data.toString("utf8").split("\n").filter((l) => l !== "");
          // 7-8. render (never throws per line) and a hex-only version for the protocol
          const r = renderConversation(lines);
          const truncated = r.truncated || start > 0;
          const version = createHash("sha256").update(key).digest("hex").slice(0, 32);
          // 9. store and return (evict the oldest first)
          cache.delete(real);
          cache.set(real, { key, text: r.text, truncated, version });
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
          return { ok: true, text: r.text, truncated, version, cached: false };
        } finally {
          await fh.close();
        }
      } catch {
        return { ok: false };
      }
    },
  };
}
