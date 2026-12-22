// Pure pi-session renderer for the Conversation view [lc44]: strings in, string out, no
// fs, no sockets. The input is HOSTILE file text: every string from the file is stripped
// of controls (TAB and LF only survive), so the only ESC in the rendered result are the
// header SGR codes — sanitizeSgr/capAnsiTail are defence in depth on top.
import { capAnsiTail, sanitizeSgr } from "./ansisanitize.ts";

export type ConvRole = "you" | "assistant" | "tool" | "message";
export interface ConvEntry { at?: string; role: ConvRole; text: string }

// C0 (minus TAB \u0009 and LF \u000a), DEL and C1: copied from ws-handler's stripHistory
// on purpose (not imported: ws-handler is the transport layer)
export const STRIP = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const BLOCK_MAX = 16384; // chars per text block
const ARGS_MAX = 2048; // chars of a toolCall argument line
const TOOL_LINES = 40; // toolResult lines kept
const TOOL_CHARS = 2048; // toolResult chars kept
const LAST_TEXT_MAX = 4000; // UTF-16 units kept: the END of the last spoken text
export const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const strip = (s: string): string => s.replace(STRIP, "");

// cut to n chars without leaving a lone high surrogate (a pair split by the cut)
const cut = (s: string, n: number): string => {
  const t = s.slice(0, n);
  return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t;
};

// the ENTRY timestamp only, UTC "YYYY-MM-DD HH:MM:SS"; absent when not a parsable string
const formatAt = (ts: unknown): string | undefined => {
  if (typeof ts !== "string") return undefined;
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
};

const capBlock = (s: string): string => (s.length > BLOCK_MAX ? cut(s, BLOCK_MAX) + "\n[... shortened]" : s);

// one rendered line per kept block; thinking and unknown block types are omitted.
// cap=false skips the per-block cap: the tool path caps by LINES+chars, not per block.
const contentLines = (content: unknown, assistant: boolean, cap = true): string[] => {
  if (typeof content === "string") return [cap ? capBlock(strip(content)) : strip(content)];
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const b of content) {
    if (b === null || typeof b !== "object") continue;
    const block = b as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown };
    if (block.type === "text") {
      if (typeof block.text === "string") {
        const t = cap ? capBlock(strip(block.text)) : strip(block.text);
        if (t !== "") out.push(t);
      }
    } else if (block.type === "image") {
      out.push("[image]");
    } else if (assistant && block.type === "toolCall") {
      // a name must stay on one line
      const name = typeof block.name === "string" ? strip(block.name).replace(/[\t\n]/g, " ") : "?";
      // arguments is type-checked: undefined omits it, anything but an object skips the field
      if (block.arguments === undefined) {
        out.push(`-> ${name}`);
      } else if (block.arguments === null || typeof block.arguments !== "object") {
        out.push(`-> ${name}`);
      } else {
        let args: string;
        try { args = strip(JSON.stringify(block.arguments)); } catch { args = "[unreadable arguments]"; }
        if (args.length > ARGS_MAX) args = cut(args, ARGS_MAX) + "…";
        out.push(`-> ${name} ${args}`);
      }
    }
  }
  return out;
};

// toolResult: the REAL line count first (no per-block cap), then 2048 chars; a half-kept
// line counts as kept, so dropped counts lines lost to BOTH cuts
const shortenTool = (blocks: string[]): string => {
  const all = blocks.join("\n").split("\n");
  const kept = all.slice(0, TOOL_LINES).join("\n");
  const charsCut = kept.length > TOOL_CHARS;
  const out = charsCut ? cut(kept, TOOL_CHARS) : kept;
  const dropped = all.length - out.split("\n").length;
  if (dropped > 0) return `${out}\n[... ${dropped} more lines]`;
  if (charsCut) return `${out}\n[... shortened]`;
  return out;
};

export function parseEntries(lines: string[]): ConvEntry[] {
  const entries: ConvEntry[] = [];
  for (const line of lines) {
    try { // the WHOLE per-line body: no reachable throw can escape (spec section 3)
      const obj: unknown = JSON.parse(line);
      if (obj === null || typeof obj !== "object" || Array.isArray(obj)) continue;
      const rec = obj as { type?: unknown; timestamp?: unknown; message?: unknown; display?: unknown; content?: unknown };
      const at = formatAt(rec.timestamp);
      if (rec.type === "message") {
        if (rec.message === null || typeof rec.message !== "object") continue;
        const msg = rec.message as { role?: unknown; content?: unknown };
        const role = msg.role === "user" ? "you" : msg.role === "assistant" ? "assistant" : msg.role === "toolResult" ? "tool" : undefined;
        if (role === undefined) continue;
        // tool: no per-block cap — the char cut in shortenTool must see the real line count
        const lines2 = role === "tool" ? shortenTool(contentLines(msg.content, false, false)) : contentLines(msg.content, role === "assistant").join("\n");
        if (lines2 === "") continue;
        entries.push({ ...(at !== undefined ? { at } : {}), role, text: lines2 });
      } else if (rec.type === "custom_message") {
        if (rec.display !== true) continue; // strictly true: customType is never trusted
        const text = contentLines(rec.content, false).join("\n");
        if (text === "") continue;
        entries.push({ ...(at !== undefined ? { at } : {}), role: "message", text });
      }
    } catch { continue; }
  }
  return entries;
}

const ROLE_COLOUR: Record<ConvRole, number> = { you: 32, assistant: 36, tool: 33, message: 35 };

export function renderEntries(entries: ConvEntry[]): string {
  let out = "";
  for (const e of entries) {
    // the header is built ONLY from these constants and the formatted timestamp
    const head = e.at !== undefined ? `[${e.at}] ${e.role}` : e.role;
    out += `\x1b[1;${ROLE_COLOUR[e.role]}m${head}\x1b[0m\n${e.text}\n\n`;
  }
  return out;
}

export function renderConversation(lines: string[]): { text: string; truncated: boolean } {
  return capAnsiTail(sanitizeSgr(renderEntries(parseEntries(lines))));
}

// epoch ms from a line timestamp; absent when not a finite parsable string
const parseMs = (ts: unknown): number | undefined => {
  if (typeof ts !== "string") return undefined;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : undefined;
};

// cut to the last n UTF-16 units without starting on a lone low surrogate
const cutTail = (s: string, n: number): { text: string; truncated: boolean } => {
  if (s.length <= n) return { text: s, truncated: false };
  let t = s.slice(s.length - n);
  if (/^[\udc00-\udfff]/.test(t)) t = t.slice(1);
  return { text: t, truncated: true };
};

export function lastSpokenText(lines: string[]): { text: string; at?: number; truncated: boolean } | undefined {
  let candidate: { text: string; at?: number } | undefined;
  let pendingReset = false; // a custom_message resets lazily: an idle session stores a noWake note WITHOUT starting a turn, so only the next assistant message proves a new turn
  for (const line of lines) {
    try {
      const obj: unknown = JSON.parse(line);
      if (obj === null || typeof obj !== "object" || Array.isArray(obj)) continue;
      const rec = obj as { type?: unknown; timestamp?: unknown; message?: unknown };
      if (rec.type === "custom_message") { pendingReset = true; continue; }
      if (rec.type !== "message") continue;
      if (rec.message === null || typeof rec.message !== "object") continue;
      const msg = rec.message as { role?: unknown; content?: unknown; stopReason?: unknown };
      if (msg.role === "user") { candidate = undefined; pendingReset = false; continue; }
      if (msg.role !== "assistant") continue;
      if (pendingReset) { candidate = undefined; pendingReset = false; } // the first assistant message after a custom_message, whatever it holds
      let raw = "";
      if (typeof msg.content === "string") {
        raw = msg.content;
      } else if (Array.isArray(msg.content)) {
        const parts: string[] = [];
        for (const b of msg.content) {
          if (b === null || typeof b !== "object") continue;
          const block = b as { type?: unknown; text?: unknown };
          if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
        }
        raw = parts.join("\n");
      }
      const cleaned = strip(raw).replace(BIDI, "");
      if (cleaned.trim() !== "") {
        const at = parseMs(rec.timestamp);
        candidate = { text: cleaned.trimEnd(), ...(at !== undefined ? { at } : {}) };
      } else if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        candidate = undefined;
      }
    } catch { continue; }
  }
  if (candidate === undefined) return undefined;
  const { text, truncated } = cutTail(candidate.text, LAST_TEXT_MAX);
  return { text, ...(candidate.at !== undefined ? { at: candidate.at } : {}), truncated };
}
