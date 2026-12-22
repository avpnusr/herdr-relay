// lc64 F1a: pure pi-session thread parser (you / assistant / intercom msg-in). HOSTILE file
// text: bad lines are skipped, never thrown; entries are built key by key, text stripped/capped.
import type { ThreadEntry, ThreadHome, ThreadMarkers, ThreadUsed } from "../shared/teamfeed.ts";
import { LINE_MAX, markerHome, markerUsed, THREAD_BLOCKS_MAX, THREAD_BUBBLE_MAX, THREAD_ENTRY_MAX } from "../shared/teamfeed.ts";
import { TIMELINE_MSG_ID_RE, TIMELINE_NAME_RE } from "../shared/timeline.ts";
import { cleanText } from "./threadclean.ts";
import { toolEntry } from "./threadtool.ts";

type Rec = Record<string, unknown>;

// own-property helpers: nested reads only follow OWN keys of plain objects (no __proto__ walk)
const asRec = (v: unknown): Rec | undefined => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  return Object.getPrototypeOf(v) === Object.prototype ? (v as Rec) : undefined;
};
const field = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

const capText = (cleaned: string, max: number): { text: string; truncated: boolean } | undefined => {
  if (cleaned.trim() === "") return undefined; // empty after the trim check is skipped; whitespace in the text stays
  if (cleaned.length <= max) return { text: cleaned, truncated: false };
  let t = cleaned.slice(0, max); // keep the START of a bubble
  if (/[\uD800-\uDBFF]$/.test(t)) t = t.slice(0, -1); // never leave a lone high surrogate at the cut
  return { text: t, truncated: true };
};

// the OUTER line timestamp only: an epoch-ms digits string or a <= 40 char parsable date string
const parseAt = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  if (/^\d{1,15}$/.test(v)) return Number(v);
  const ms = Date.parse(v);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
};

// one level deep, at most THREAD_BLOCKS_MAX blocks examined: only type:"text" string blocks
const textOfContent = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const pieces: string[] = [];
  const n = Math.min(content.length, THREAD_BLOCKS_MAX);
  for (let i = 0; i < n; i++) {
    const b = asRec(content[i]);
    if (b === undefined || field(b, "type") !== "text") continue;
    const t = field(b, "text");
    if (typeof t === "string") pieces.push(t);
  }
  return pieces.join("\n");
};

type ToolText = { name: string; gist?: string };

// assistant content: the same one-level walk and 256-block cap for text AND toolCalls
const assistantContent = (content: unknown): { text: string; tools: ToolText[] } => {
  if (typeof content === "string") return { text: content, tools: [] };
  if (!Array.isArray(content)) return { text: "", tools: [] };
  const pieces: string[] = [];
  const tools: ToolText[] = [];
  const n = Math.min(content.length, THREAD_BLOCKS_MAX);
  for (let i = 0; i < n; i++) {
    const b = content[i];
    const rec = asRec(b);
    if (rec !== undefined && field(rec, "type") === "text") {
      const t = field(rec, "text");
      if (typeof t === "string") pieces.push(t);
      continue;
    }
    const te = toolEntry(b);
    if (te !== undefined) tools.push(te);
  }
  return { text: pieces.join("\n"), tools };
};

export function parseThread(lines: string[]): ThreadEntry[] {
  const out: ThreadEntry[] = [];
  for (const line of lines) {
    try { // the WHOLE per-line body: a throw skips that line, never the run
      if (typeof line !== "string" || line.length > LINE_MAX) continue;
      // the pre-skip saves the parse of the biggest lines (a quote inside a JSON string is escaped)
      if (line.includes('"role":"toolResult"')) continue;
      if (!line.includes('"type":"message"') && !line.includes('"customType":"intercom_message"') && !line.includes('"customType":"intercom_sent"')) continue;
      const rec = asRec(JSON.parse(line));
      if (rec === undefined) continue;
      const at = parseAt(field(rec, "timestamp"));
      if (at === undefined) continue; // outer timestamp only; no valid outer timestamp -> skip
      const type = field(rec, "type");

      if (type === "message") {
        const message = asRec(field(rec, "message"));
        if (message === undefined) continue;
        const role = field(message, "role");
        if (role !== "user" && role !== "assistant") continue;
        if (role === "user") {
          const capped = capText(cleanText(textOfContent(field(message, "content"))), THREAD_BUBBLE_MAX);
          if (capped === undefined) continue;
          out.push(capped.truncated
            ? { k: "you", at, text: capped.text, truncated: true }
            : { k: "you", at, text: capped.text });
          continue;
        }
        const assistant = assistantContent(field(message, "content"));
        const capped = capText(cleanText(assistant.text), THREAD_BUBBLE_MAX);
        if (capped !== undefined) {
          out.push(capped.truncated
            ? { k: "assistant", at, text: capped.text, truncated: true }
            : { k: "assistant", at, text: capped.text });
        }
        for (const te of assistant.tools) {
          out.push(te.gist !== undefined
            ? { k: "tool", at, name: te.name, gist: te.gist }
            : { k: "tool", at, name: te.name });
        }
        continue;
      }

      if (type === "custom" && field(rec, "customType") === "intercom_sent") {
        const data = asRec(field(rec, "data"));
        if (data === undefined) continue;
        const id = field(data, "messageId");
        if (typeof id !== "string" || !TIMELINE_MSG_ID_RE.test(id)) continue;
        const toRaw = field(data, "to");
        const to = typeof toRaw === "string" && TIMELINE_NAME_RE.test(toRaw) ? toRaw : "unknown";
        const message = asRec(field(data, "message"));
        if (message === undefined) continue;
        const rawText = field(message, "text");
        if (typeof rawText !== "string") continue;
        const capped = capText(cleanText(rawText), THREAD_ENTRY_MAX);
        if (capped === undefined) continue;
        out.push(capped.truncated
          ? { k: "msg-out", at, id, to, text: capped.text, truncated: true }
          : { k: "msg-out", at, id, to, text: capped.text });
        continue;
      }

      if (type !== "custom_message") continue;
      if (field(rec, "customType") !== "intercom_message" || field(rec, "display") !== true) continue;
      const details = asRec(field(rec, "details"));
      if (details === undefined) continue;
      const message = asRec(field(details, "message"));
      if (message === undefined) continue;
      const fromObj = asRec(field(details, "from"));
      const fromRaw = fromObj !== undefined ? field(fromObj, "name") : undefined;
      const from = typeof fromRaw === "string" && TIMELINE_NAME_RE.test(fromRaw) ? fromRaw : "unknown";
      const id = field(message, "id");
      if (typeof id !== "string" || !TIMELINE_MSG_ID_RE.test(id)) continue;
      const content = asRec(field(message, "content"));
      if (content === undefined) continue;
      const rawText = field(content, "text");
      if (typeof rawText !== "string") continue;
      const capped = capText(cleanText(rawText), THREAD_ENTRY_MAX);
      if (capped === undefined) continue;
      out.push(capped.truncated
        ? { k: "msg-in", at, id, from, text: capped.text, truncated: true }
        : { k: "msg-in", at, id, from, text: capped.text });
    } catch {
      continue;
    }
  }
  return out;
}

/** What ONE session line says about the pane's model; null = an invalid or cleared marker (it clears the value),
 *  undefined = not a marker line. */
export function markerDelta(line: string): { used: ThreadUsed | null } | { home: ThreadHome | null } | undefined {
  try {
    if (typeof line !== "string" || line.length > LINE_MAX) return undefined;
    if (line.includes('"role":"toolResult"')) return undefined; // never JSON.parse a toolResult line
    const isMsg = line.includes('"type":"message"');
    const isHome = line.includes('"customType":"quota-guard-home"');
    if (!isMsg && !isHome) return undefined;
    const rec = asRec(JSON.parse(line));
    if (rec === undefined) return undefined;
    const type = field(rec, "type");
    if (type === "message" && isMsg) {
      const message = asRec(field(rec, "message"));
      if (message === undefined || field(message, "role") !== "assistant") return undefined;
      return { used: markerUsed({ provider: field(message, "provider"), model: field(message, "model") }) ?? null };
    }
    if (type === "custom" && isHome && field(rec, "customType") === "quota-guard-home") {
      const data = asRec(field(rec, "data"));
      const at = parseAt(field(rec, "timestamp"));
      if (data === undefined || Object.hasOwn(data, "cleared") || at === undefined) return { home: null };
      return { home: markerHome({ provider: field(data, "provider"), model: field(data, "modelId"), at }) ?? null };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** [lc74] display-only markers from the session tail: the LAST assistant message's provider/model
 *  and the LAST quota-guard-home custom entry. Hostile lines are skipped, never thrown; an invalid
 *  LAST marker means the field is absent (never an older marker). Own properties only. */
export function parseMarkers(lines: string[]): ThreadMarkers {
  const last = {};
  for (const line of lines) Object.assign(last, markerDelta(line));
  return Object.fromEntries(Object.entries(last).filter(([, v]) => v !== null));
}
