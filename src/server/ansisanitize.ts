// SGR-only ANSI sanitizer (scroll-history spike, but the input is hostile pane output):
// a single-pass state machine that keeps ONLY well-formed SGR sequences (ESC [ <digits ; :> m,
// bounded params) plus LF and TAB, and drops EVERYTHING else whole - OSC (52 clipboard, 8
// hyperlinks), DCS/APC/PM/SOS, every non-SGR CSI, bare ESC, C1, NUL/BEL/BS/other C0, DEL.
// Because sequences are consumed in one linear pass and dropped parts are never re-emitted, an
// escape cannot be smuggled through by splitting a sequence around a dropped one; an
// over-long or unterminated sequence drops only itself (to its terminator or the input end),
// never the history printed after it.
import { Buffer } from "node:buffer";

export const ANSI_HISTORY_MAX_BYTES = 768 * 1024; // colour codes are bytes: the ansi tail cap

const ESC = 0x1b;
const BEL = 0x07;
const LF = 0x0a;
const TAB = 0x09;
const MAX_PARAMS = 32; // SGR separator count bound (only ; and : count)
const MAX_PARAM_DIGITS = 8; // SGR digit-run bound

/**
 * Keep only text, LF, TAB and well-formed SGR. Never throws; the output is safe to render
 * in a terminal (no cursor movement, no modes, no clipboard writes, no links).
 */
export function sanitizeSgr(text: string): string {
  const n = text.length;
  let out = "";
  let i = 0;
  const append = (s: string): void => { if (out === "") out = s; else out += s; };
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === LF || code === TAB) {
      append(text[i]!);
      i += 1;
      continue;
    }
    // C0 (minus LF/TAB/ESC), DEL and C1: dropped one char at a time (nothing can start from them)
    if (code !== ESC && (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f))) {
      i += 1;
      continue;
    }
    if (code !== ESC) {
      append(text[i]!);
      i += 1;
      continue;
    }
    // ESC: the next byte decides the sequence; every branch consumes the sequence WHOLE
    const next = i + 1 < n ? text.charCodeAt(i + 1) : -1;
    if (next === 0x5b) {
      // CSI: scan the parameter bytes up to a final byte 0x40-0x7e. The scan is LINEAR
      // (no length bound: hostile output must not be able to hide the rest of the history).
      // Only digits, ; and : may appear in a KEPT SGR; < = > ? poison it (the sequence is
      // still consumed whole, so no '?25m' text leaks) and the digit/param bounds poison it.
      let j = i + 2;
      let params = 0;
      let digits = 0;
      let ok = true;
      let done = false;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c >= 0x30 && c <= 0x39) {
          digits += 1;
          if (digits > MAX_PARAM_DIGITS) ok = false;
          j += 1;
          continue;
        }
        if (c === 0x3b || c === 0x3a) { // ; or :
          params += 1;
          digits = 0;
          if (params > MAX_PARAMS) ok = false;
          j += 1;
          continue;
        }
        if (c >= 0x3c && c <= 0x3f) { // < = > ? : private/DECRQM-style prefixes, never a kept SGR
          ok = false;
          j += 1;
          continue;
        }
        if (c >= 0x40 && c <= 0x7e) {
          if (ok && c === 0x6d) append(text.slice(i, j + 1)); // SGR: the only keeper
          i = j + 1; // the sequence ends here either way
          done = true;
          break;
        }
        // any other char (an ESC aborting, a space): drop the sequence so far and
        // rescan from this char - the dropped prefix is gone, so fragments cannot re-form
        i = j;
        done = true;
        break;
      }
      if (!done) i = n; // unterminated: drop to the end of the input
      continue;
    }
    if (next === 0x5d || next === 0x50 || next === 0x5f || next === 0x5e || next === 0x58) {
      // OSC ] / DCS P / APC _ / PM ^ / SOS X: consume until BEL or ST (ESC \), LINEAR with
      // no length bound; only an input that ends without a terminator drops to the end
      let j = i + 2;
      let end = -1;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c === BEL) { end = j + 1; break; }
        if (c === ESC && j + 1 < n && text.charCodeAt(j + 1) === 0x5c) { end = j + 2; break; }
        j += 1;
      }
      i = end >= 0 ? end : n; // unterminated: drop the whole rest
      continue;
    }
    // a bare ESC (or ESC + anything else): drop the ESC alone, rescan the next char as text
    i += 1;
  }
  return out;
}

/** The ansi tail cap: the last 768 KiB, cut at a LINE start when one exists there. */
export function capAnsiTail(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= ANSI_HISTORY_MAX_BYTES) return { text, truncated: false };
  const buf = Buffer.from(text, "utf8");
  let start = buf.length - ANSI_HISTORY_MAX_BYTES;
  const nl = buf.indexOf(LF, start);
  if (nl >= 0) start = nl + 1; // the first line start at/after the byte cut
  else while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1; // no line: stay on a codepoint boundary
  return { text: buf.subarray(start).toString("utf8"), truncated: true };
}
