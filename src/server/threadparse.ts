// lc64 F1a: pure pi-session thread parser (you / assistant / intercom msg-in). HOSTILE file
// text: bad lines are skipped, never thrown; entries are built key by key, text stripped/capped.
import type { ThreadEntry, ThreadHome, ThreadMarkers, ThreadSwitch, ThreadUsed } from "../shared/teamfeed.ts";
import { LINE_MAX, markerHome, markerUsed, THREAD_BLOCKS_MAX, THREAD_BUBBLE_MAX, THREAD_ENTRY_MAX, THREAD_SWITCHES_MAX } from "../shared/teamfeed.ts";
import { TIMELINE_MSG_ID_RE, TIMELINE_NAME_RE } from "../shared/timeline.ts";
import { failWord } from "../shared/errorwords.ts";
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

// a timestamp: epoch-ms number (message.timestamp) or the outer line's epoch-ms digits string /
// a <= 40 char parsable date string
const parseAt = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : undefined;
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
        const isError = field(message, "stopReason") === "error"; // [lc89-s1]
        const why = isError ? failWord(field(message, "errorMessage")) : undefined; // [lc130-f4] one fixed word; the text itself is never kept
        const capped = capText(cleanText(assistant.text), THREAD_BUBBLE_MAX);
        if (capped !== undefined) {
          const entry: Extract<ThreadEntry, { k: "assistant" }> = capped.truncated
            ? { k: "assistant", at, text: capped.text, truncated: true }
            : { k: "assistant", at, text: capped.text };
          if (isError) entry.error = true;
          if (why !== undefined) entry.why = why;
          out.push(entry);
        } else if (isError) {
          out.push({ k: "assistant", at, text: "", error: true, ...(why !== undefined ? { why } : {}) }); // the reply ended in error and had no text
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

type MarkerEvent =
  | { kind: "assistant"; used: ThreadUsed | null; startedAt?: number; change?: { at: number; provider: string; model: string } }
  | { kind: "home"; home: ThreadHome | null; fallback?: { at: number; home: ThreadHome }; cleared?: true }
  | { kind: "model"; target: ThreadUsed | null; at?: number; change?: { at: number; provider: string; model: string } }
  | { kind: "switch"; pair: ThreadUsed | null }; // [lc90-t5a] herdr-model-switch custom entry (display only)

/** One parsed line for markers and switch history; hostile lines are skipped, never thrown. */
function markerEvent(line: string): MarkerEvent | undefined {
  try {
    if (typeof line !== "string" || line.length > LINE_MAX) return undefined;
    if (line.includes('"role":"toolResult"')) return undefined; // never JSON.parse a toolResult line
    const isMsg = line.includes('"type":"message"');
    const isHome = line.includes('"customType":"quota-guard-home"');
    const isModel = line.includes('"type":"model_change"');
    const isSwitch = line.includes('"customType":"herdr-model-switch"');
    if (!isMsg && !isHome && !isModel && !isSwitch) return undefined;
    const rec = asRec(JSON.parse(line));
    if (rec === undefined) return undefined;
    const type = field(rec, "type");
    if (type === "message" && isMsg) {
      const message = asRec(field(rec, "message"));
      if (message === undefined || field(message, "role") !== "assistant") return undefined;
      const valid = markerUsed({ provider: field(message, "provider"), model: field(message, "model") }) ?? null;
      const at = parseAt(field(rec, "timestamp"));
      const startedAt = parseAt(field(message, "timestamp")); // [lc90-t1] request start (epoch ms)
      const ev: MarkerEvent = { kind: "assistant", used: valid };
      if (valid !== null && at !== undefined) ev.change = { at, provider: valid.provider, model: valid.model };
      if (startedAt !== undefined) ev.startedAt = startedAt;
      return ev;
    }
    if (type === "custom" && isHome && field(rec, "customType") === "quota-guard-home") {
      const data = asRec(field(rec, "data"));
      const at = parseAt(field(rec, "timestamp"));
      if (data === undefined || at === undefined) return { kind: "home", home: null };
      if (Object.hasOwn(data, "cleared")) return data.cleared === true ? { kind: "home", home: null, cleared: true } : { kind: "home", home: null };
      const home = markerHome({ provider: field(data, "provider"), model: field(data, "modelId"), at }) ?? null;
      return home === null ? { kind: "home", home: null } : { kind: "home", home, fallback: { at, home } };
    }
    if (type === "model_change" && isModel) {
      const target = markerUsed({ provider: field(rec, "provider"), model: field(rec, "modelId") }) ?? null;
      if (target === null) return { kind: "model", target: null }; // [lc90-t5a] invalid marker CLEARS used
      const at = parseAt(field(rec, "timestamp"));
      return at === undefined
        ? { kind: "model", target }
        : { kind: "model", target, at, change: { at, provider: target.provider, model: target.model } };
    }
    if (type === "custom" && isSwitch && field(rec, "customType") === "herdr-model-switch") {
      return { kind: "switch", pair: markerUsed(field(rec, "data")) ?? null };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** What ONE session line says about the pane's model; null = an invalid or cleared marker (it clears the value),
 *  undefined = not a marker line. `changeAt`: the latest model_change so far; a reply whose request
 *  started before it is stale and says nothing (the same rule as parseMarkers). `prevUsed`: the current
 *  used value; a model_change for the same provider/model keeps it as it is. */
export function markerDelta(line: string, changeAt?: number, prevUsed?: unknown): { used: ThreadUsed | null; changeAt?: number } | { home: ThreadHome | null } | undefined {
  const ev = markerEvent(line);
  if (ev === undefined) return undefined;
  if (ev.kind === "assistant") return ev.startedAt !== undefined && changeAt !== undefined && ev.startedAt < changeAt ? undefined : { used: ev.used };
  if (ev.kind === "model") {
    if (ev.target === null) return { used: null };
    const prev = markerUsed(prevUsed);
    // [w8869-b3] re-applying the model already in used keeps its flag (or absence) and still moves changeAt
    const used: ThreadUsed = prev !== undefined && prev.provider === ev.target.provider && prev.model === ev.target.model
      ? prev
      : { provider: ev.target.provider, model: ev.target.model, set: true };
    return { used, ...(ev.at !== undefined ? { changeAt: ev.at } : {}) };
  }
  if (ev.kind === "home") return { home: ev.home };
  return undefined;
}

/** [lc74] display-only markers from the session tail: the LAST assistant message's provider/model
 *  and the LAST quota-guard-home custom entry. [lc89-s1] plus the newest 10 recorded model switches
 *  (model_change entries, assistant provider+model changes and quota-guard markers), oldest first.
 *  [lc89-f1] the first known model is the baseline; on a cut tail a first model_change stays a switch.
 *  Hostile lines are skipped, never thrown; an invalid LAST marker means the field is absent (never
 *  an older marker). Own properties only. */
export function parseMarkers(lines: string[], cut = false): ThreadMarkers {
  let used: ThreadUsed | null | undefined;
  let home: ThreadHome | null | undefined;
  const switches: ThreadSwitch[] = [];
  let switchesPartial = false;
  let lastModel: ThreadUsed | undefined; // the newest known target model (for change detection, never sent alone)
  let lastHome: ThreadUsed | undefined; // the newest valid quota-guard home (for direction "home")
  let pendingCleared = false;
  // [lc90-t5a] the immediately preceding event, to mark an owner switch
  let prevKind: MarkerEvent["kind"] | undefined;
  let prevTarget: ThreadUsed | undefined;
  let prevSwitch: ThreadSwitch | undefined;
  let lastChangeAt: number | undefined; // [lc90-t1] the latest model_change entry timestamp

  const pushSwitch = (sw: ThreadSwitch): void => {
    switches.push(sw);
    if (switches.length > THREAD_SWITCHES_MAX) {
      switches.shift(); // newest 10 kept
      switchesPartial = true;
    }
  };
  const noteChange = (c: { at: number; provider: string; model: string }, alwaysSwitch: boolean): void => {
    const target = { provider: c.provider, model: c.model };
    const different = lastModel === undefined || lastModel.provider !== target.provider || lastModel.model !== target.model;
    const baseline = lastModel === undefined && !alwaysSwitch && !pendingCleared; // first known model is the baseline
    if (different && !baseline) {
      let direction: "fallback" | "home" | undefined;
      if (pendingCleared && lastHome !== undefined && lastHome.provider === target.provider && lastHome.model === target.model) direction = "home";
      pushSwitch({ at: c.at, provider: target.provider, model: target.model, ...(direction !== undefined ? { direction } : {}) });
    }
    if (different) lastModel = target;
    pendingCleared = false;
  };

  for (const line of lines) {
    const ev = markerEvent(line);
    if (ev === undefined) continue;
    // [lc90-t1] a reply whose request started before the latest model_change is stale: ignored
    if (ev.kind === "assistant" && ev.startedAt !== undefined && lastChangeAt !== undefined && ev.startedAt < lastChangeAt) continue;
    const wasKind = prevKind;
    const wasTarget = prevTarget;
    const wasSwitch = prevSwitch;
    prevKind = ev.kind;
    prevTarget = undefined;
    prevSwitch = undefined;
    if (ev.kind === "assistant") {
      used = ev.used;
      if (ev.change !== undefined) noteChange(ev.change, false);
      continue;
    }
    if (ev.kind === "model") {
      if (ev.target === null) used = null; // an invalid last marker clears
      else if (used === null || used === undefined || used.provider !== ev.target.provider || used.model !== ev.target.model) {
        used = { provider: ev.target.provider, model: ev.target.model, set: true as const }; // [w8869] chosen, not confirmed until a reply
      } // [w8869-b3] a change for the model already in used keeps its flag (or absence)
      if (ev.at !== undefined) lastChangeAt = ev.at;
      const before = switches[switches.length - 1];
      if (ev.change !== undefined) noteChange(ev.change, cut || lastModel !== undefined); // a later model_change is a switch; a cut tail keeps its first
      const after = switches[switches.length - 1];
      if (ev.target !== null && after !== undefined && after !== before) {
        prevTarget = ev.target;
        prevSwitch = after;
      }
      continue;
    }
    if (ev.kind === "switch") {
      // only a model_change to exactly this pair directly before the entry makes it an owner switch
      if (ev.pair !== null && wasKind === "model" && wasTarget !== undefined && wasSwitch !== undefined
        && wasTarget.provider === ev.pair.provider && wasTarget.model === ev.pair.model
        && switches[switches.length - 1] === wasSwitch && wasSwitch.direction === undefined) {
        wasSwitch.direction = "owner";
      }
      continue;
    }
    home = ev.home;
    if (ev.fallback !== undefined) {
      const h = ev.fallback.home;
      lastHome = { provider: h.provider, model: h.model };
      pendingCleared = false;
      const newest = switches[switches.length - 1];
      if (newest !== undefined && newest.model === h.model && newest.provider !== h.provider && newest.direction !== "home") {
        if (newest.direction === undefined) newest.direction = "fallback";
        lastModel = { provider: newest.provider, model: newest.model };
      } else if (newest !== undefined && newest.provider === "radius" && newest.model === h.model && newest.direction === "fallback") {
        lastModel = { provider: "radius", model: h.model }; // repeated marker, no second switch
      } else {
        pushSwitch({ at: ev.fallback.at, provider: "radius", model: h.model, direction: "fallback" });
        lastModel = { provider: "radius", model: h.model };
      }
      continue;
    }
    if (ev.cleared === true) {
      pendingCleared = true;
      const newest = switches[switches.length - 1];
      if (lastHome !== undefined && newest !== undefined && newest.provider === lastHome.provider && newest.model === lastHome.model) {
        if (newest.direction === undefined) newest.direction = "home";
        pendingCleared = false;
      }
    }
  }

  const out: ThreadMarkers = {};
  if (used !== undefined && used !== null) out.used = used;
  if (home !== undefined && home !== null) out.home = home;
  if (switches.length > 0) out.switches = switches;
  if (switchesPartial) out.switchesPartial = true;
  return out;
}
