// [lc54 B1] The shared, hardened walk for pi session files, extracted from the usage
// scanner's walk (usagetoday.ts) with the constants as parameters — B3 migrates the
// scanner onto this module. Hardening rules are the conversation.ts ones: O_NOFOLLOW|
// O_NONBLOCK on open, lstat only (never a link), only the server uid, the real path
// inside the real root, caps say "incomplete", never throws, no path or error text out.
import { constants as fsConst } from "node:fs";
import * as fsp from "node:fs/promises";

export interface LstatInfo { isDir: boolean; isFile: boolean; isLink: boolean; mtimeMs: number; uid: number; dev: number; ino: number }
export interface FdInfo { size: number; uid: number; dev: number; ino: number }

/** fs access and the clock: injectable, so tests use temp dirs, fakes and counting proxies. */
export interface ReadSeams {
  readdir(dir: string): Promise<string[]>;
  lstat(path: string): Promise<LstatInfo>;
  open(path: string): Promise<number>; // hardened: O_NOFOLLOW|O_NONBLOCK (the TOCTOU guard)
  stat(fd: number): Promise<FdInfo>; // from the SAME fd, never a second lstat
  read(fd: number, buf: Buffer, position: number, length: number): Promise<{ bytes: number }>;
  close(fd: number): Promise<void>;
  realpath(path: string): Promise<string>;
  uid(): number;
  now(): number;
}

/** The real seams. Handles are per instance; a test that proxies one seam must reuse the instance. */
export const realReadSeams = (): ReadSeams => {
  const handles = new Map<number, fsp.FileHandle>();
  return {
    readdir: (dir: string) => fsp.readdir(dir),
    lstat: async (path: string) => {
      const st = await fsp.lstat(path);
      return { isDir: st.isDirectory(), isFile: st.isFile(), isLink: st.isSymbolicLink(), mtimeMs: st.mtimeMs, uid: st.uid, dev: st.dev, ino: st.ino };
    },
    open: (path: string) => fsp.open(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK).then((fh) => { handles.set(fh.fd, fh); return fh.fd; }),
    stat: async (fd: number) => {
      const st = await handles.get(fd)!.stat();
      return { size: st.size, uid: st.uid, dev: st.dev, ino: st.ino };
    },
    read: async (fd: number, buf: Buffer, position: number, length: number) => ({ bytes: (await handles.get(fd)!.read(buf, 0, length, position)).bytesRead }),
    close: (fd: number) => {
      const fh = handles.get(fd);
      handles.delete(fd);
      return fh === undefined ? Promise.resolve() : fh.close();
    },
    realpath: (path: string) => fsp.realpath(path),
    uid: () => (typeof process.getuid === "function" ? process.getuid() : -1),
    now: () => Date.now(),
  };
};

export interface WalkOpts { root: string; maxFileDepth: number; minMtimeMs: number; filesMax: number; entriesMax: number }
export interface WalkResult { files: { path: string; key: string }[]; partial: boolean }

/** The breadth-first hardened walk: regular .jsonl files of our uid inside the real root,
 * at most maxFileDepth deep, mtime >= minMtimeMs; the caps say "incomplete". Never throws. */
export async function walkJsonl(s: ReadSeams, o: WalkOpts): Promise<WalkResult> {
  const out: { path: string; key: string }[] = [];
  const partialOut = { partial: false };
  let entries = 0;
  const realRoot = await s.realpath(o.root).catch(() => null);
  if (realRoot === null) return { files: out, partial: false }; // a dead root realpath: empty, not partial (the scanner's rule)
  const inside = (real: string): boolean => real === realRoot || real.startsWith(realRoot + "/");
  const stack: { dir: string; depth: number }[] = [{ dir: o.root, depth: 0 }];
  while (stack.length > 0) {
    const next = stack.shift()!;
    const names = await s.readdir(next.dir).catch(() => {
      if (next.dir === o.root) partialOut.partial = true; // the root itself is unreadable: the walk ran blind, say "incomplete"
      return null;
    });
    if (names === null) continue; // an unreadable folder yields nothing, never a throw
    for (const name of names) {
      if (++entries > o.entriesMax) {
        partialOut.partial = true;
        return { files: out, partial: partialOut.partial };
      }
      const path = `${next.dir === "/" ? "" : next.dir}/${name}`;
      const st = await s.lstat(path).catch(() => null);
      if (st === null || st.isLink) continue; // a link is never followed, never traversed, never opened
      if (st.isFile && name.endsWith("_transcript.jsonl") && (next.dir === "subagent-artifacts" || next.dir.endsWith("/subagent-artifacts"))) continue; // [lc105] pi transcript: no session header
      if (st.isDir) {
        if (next.depth + 1 < o.maxFileDepth) stack.push({ dir: path, depth: next.depth + 1 });
        continue;
      }
      // a candidate: a regular .jsonl of ours, touched since minMtimeMs
      if (!st.isFile || !name.endsWith(".jsonl") || next.depth + 1 > o.maxFileDepth) continue;
      if (st.mtimeMs < o.minMtimeMs || st.uid !== s.uid()) continue;
      if (out.length >= o.filesMax) {
        partialOut.partial = true;
        continue;
      }
      if (inside(await s.realpath(path).catch(() => ""))) out.push({ path, key: `${st.dev}:${st.ino}` }); // the real path must stay inside the real root
    }
  }
  return { files: out, partial: partialOut.partial };
}

// --- [lc54 B2] the shared incremental line reader ---------------------------------------------------

export interface ReadState { pos: number; skipping: boolean } // pos = byte offset of the first byte not yet consumed; a line start unless skipping
export interface ReadOpts { chunk: number; lineMax: number; maxBytes: number; onHead?: (head: string) => boolean } // onHead: true = head was enough, skip the line without counting it skipped
export interface ReadResult { state: ReadState; skipped: number; stopped: boolean; budgetHit: boolean; failed: boolean }

/** [lc105] the first bytes of a line enough to recognize pi's exact message-line shape. */
const HEAD_MAX = 256;
export interface PiMessageHead { role: string; ts: number | undefined }
const PI_MSG_HEAD_RE = /^\{"type":"message","id":"[^"\\\r\n]{1,128}","parentId":(?:null|"[^"\\\r\n]{1,128}"),"timestamp":"([^"\\\r\n]{1,40})","message":\{"role":"([A-Za-z]+)"/;
const headTs = (v: string): number | undefined => {
  const p = Date.parse(v);
  if (Number.isFinite(p)) return p;
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined;
};
export const piMessageHead = (head: string): PiMessageHead | undefined => {
  const m = PI_MSG_HEAD_RE.exec(head);
  if (m === null) return undefined;
  const role = m[2]!;
  if ((role === "user" || role === "toolResult") && head.length < HEAD_MAX) {
    // the whole short line is in the head: a truncated or duplicate-key line must not pass as pi's shape
    let r: unknown;
    try {
      r = JSON.parse(head);
    } catch {
      return undefined;
    }
    if (typeof r !== "object" || r === null || Array.isArray(r)) return undefined;
    const o = r as { type?: unknown; message?: { role?: unknown } };
    if (o.type !== "message" || o.message?.role !== role) return undefined;
  }
  return { role, ts: headTs(m[1]!) };
};

/** Reads [state.pos, size) chunk-wise, splitting on byte 0x0a; the undecoded remainder is carried in
 * BYTES between chunks (a multi-byte utf8 char split across a chunk boundary survives). An unterminated
 * tail waits for the next call unless it already exceeds lineMax (dropped, skipping = true). onLine
 * returning false stops with pos after that line. onHead is called with the first few hundred bytes of
 * every non-empty line but the first; true skips the line (no decode, no delivery, not counted skipped) even over
 * lineMax. Yields the event loop after every chunk. Never throws: a read error answers failed: true
 * with the last consumed state. */
export async function readNewLines(s: Pick<ReadSeams, "read">, fd: number, size: number, state: ReadState, o: ReadOpts, onLine: (line: string, first: boolean) => boolean | void): Promise<ReadResult> {

  const buf = Buffer.allocUnsafe(o.chunk);
  let pos = state.pos;
  let tail: Buffer = Buffer.alloc(0); // P1-1 rule: bookkeeping in BYTES, never byteLength of decoded text
  let skipping = state.skipping; // the line is being discarded (counted once if oversized, or handled by onHead)
  let skipped = 0;
  let first = pos === 0; // `first` is only ever the line that starts at byte offset 0
  let stopped = false;
  let budgetHit = false;
  let failed = false;
  let lineCount = 0;
  let consumed = pos; // the last consumed line boundary (what state.pos may safely become)
  let headDone = false; // onHead already answered false for the current line (across chunks of this call)
  const callHead = (b: Buffer, start: number, avail: number): boolean => {
    if (o.onHead === undefined || first || headDone) return false;
    headDone = true;
    try { return o.onHead(b.toString("latin1", start, start + Math.min(avail, HEAD_MAX))) === true; } catch { return false; }
  };
  try {
    while (pos < size) {
      const len = Math.min(o.chunk, size - pos);
      const r = await s.read(fd, buf, pos, len);
      if (r.bytes <= 0) break; // a short/0 read ends the loop
      const readStart = pos;
      pos += r.bytes;
      let base = readStart;
      let carry: Buffer;
      if (tail.length === 0) carry = buf.subarray(0, r.bytes);
      else { carry = Buffer.concat([tail, buf.subarray(0, r.bytes)]); base -= tail.length; }
      tail = Buffer.alloc(0);
      if (skipping) {
        const nl = carry.indexOf(0x0a);
        if (nl < 0) {
          carry = carry.subarray(carry.length);
          consumed = pos; // discarded bytes are consumed
        } else {
          // normal reading resumes at the byte after that newline; the discarded line was counted/headed when skipping began
          carry = carry.subarray(nl + 1);
          base += nl + 1;
          skipping = false;
          headDone = false;
          first = false;
        }
      }
      if (carry.length > 0 && !skipping) {
        let cursor = 0;
        while (cursor < carry.length) {
          const nl = carry.indexOf(0x0a, cursor);
          if (nl < 0) {
            const remLen = carry.length - cursor;
            if (first) {
              if (remLen > o.lineMax) {
                skipping = true;
                skipped++;
                first = false; // if this run began the file, the "first line" was the dropped one
                headDone = false;
                break;
              }
              tail = Buffer.from(carry.subarray(cursor));
            } else {
              if (!headDone && o.onHead !== undefined && remLen >= HEAD_MAX) {
                if (callHead(carry, cursor, remLen)) {
                  skipping = true;
                  headDone = false;
                  break; // head was all that was needed: not counted skipped, discard the rest
                }
              }
              if (remLen > o.lineMax) {
                if (o.onHead !== undefined && !headDone && remLen < HEAD_MAX) {
                  tail = Buffer.from(carry.subarray(cursor)); // give onHead its few hundred bytes before deciding
                } else {
                  skipping = true;
                  skipped++;
                  headDone = false;
                  break;
                }
              } else {
                tail = Buffer.from(carry.subarray(cursor));
              }
            }
            break;
          }
          const rawLen = nl - cursor;
          if (++lineCount % 50_000 === 0) await new Promise<void>((r2) => setImmediate(r2)); // tiny, empty and head-handled lines must not block the loop
          const isFirst = first;
          if (isFirst) first = false;
          if (rawLen > 0) {
            let handled = false;
            if (!isFirst && o.onHead !== undefined && !headDone) handled = callHead(carry, cursor, rawLen);
            headDone = false;
            if (!handled) {
              if (rawLen > o.lineMax) {
                skipped++; // counted, never delivered
              } else {
                const line = carry.toString("utf8", cursor, nl); // 0x0a is never inside a multi-byte utf8 sequence
                let verdict: boolean | void;
                try {
                  verdict = onLine(line, isFirst);
                } catch {
                  skipped++; // a throwing callback: this line is skipped, the neighbours continue (B7)
                  verdict = undefined;
                }
                if (verdict === false) {
                  stopped = true;
                  const stopPos = base + nl + 1; // pos sits just after THIS line
                  return { state: { pos: stopPos, skipping: false }, skipped, stopped, budgetHit, failed };
                }
              }
            }
          } else {
            headDone = false; // empty lines: no delivery, no count
          }
          cursor = nl + 1;
        }
      }
      // the budget stops the call at the last consumed line boundary: a live tail is not carried
      // over (ReadState is pos+skipping), the next call simply re-reads it (at most lineMax bytes).
      // Only when this call made progress: a budget smaller than one line must still finish that line.
      consumed = skipping ? pos : pos - tail.length;
      const budgetReached = pos - state.pos >= o.maxBytes;
      if (pos >= size || (budgetReached && (tail.length === 0 || skipping || consumed > state.pos))) {
        if (budgetReached && pos < size) budgetHit = true; // pos === size is the honest end, not a budget stop (B7.7a)
        break;
      }
      await new Promise<void>((r2) => setImmediate(r2)); // the event loop must breathe (spec P1-6)
    }
  } catch {
    failed = true; // the caller treats this as partial: state stays at the last consumed boundary
  }
  if (!failed && pos >= size && !skipping && tail.length > o.lineMax && !first && o.onHead !== undefined && !headDone) {
    if (callHead(tail, 0, tail.length)) {
      skipping = true;
      headDone = false;
      tail = Buffer.alloc(0);
    } else {
      skipping = true;
      skipped++;
      headDone = false;
      tail = Buffer.alloc(0);
    }
  }
  if (!failed) consumed = skipping ? pos : pos - tail.length;
  return { state: { pos: consumed, skipping }, skipped, stopped, budgetHit, failed };
}
