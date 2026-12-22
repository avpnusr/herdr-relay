// lc65 A1: thin mapper over parseThread: session lines -> activity ticks, every text dropped.
import { parseThread } from "./threadparse.ts";
import { LINE_MAX } from "../shared/teamfeed.ts";

export type TickKind = "tool" | "reply" | "prompt" | "msg-in" | "msg-out";
export interface Tick { at: number; kind: TickKind; name?: string } // NO text or gist field, ever

/** cheap line prefilter (no JSON parse): tick markers only, no toolResult, capped at LINE_MAX */
export function isTickLine(line: string): boolean {
  if (typeof line !== "string" || line.length > LINE_MAX) return false;
  if (line.includes('"role":"toolResult"')) return false;
  return line.includes('"type":"message"') || line.includes('"customType":"intercom_');
}

/** parseThread(lines) mapped to ticks; order preserved, no text and no id ever */
export function ticksOf(lines: string[]): Tick[] {
  const out: Tick[] = [];
  for (const e of parseThread(lines)) {
    switch (e.k) {
      case "you":
        out.push({ at: e.at, kind: "prompt" });
        break;
      case "assistant":
        out.push({ at: e.at, kind: "reply" });
        break;
      case "tool":
        out.push({ at: e.at, kind: "tool", name: e.name });
        break;
      case "msg-in":
        out.push({ at: e.at, kind: "msg-in" });
        break;
      case "msg-out":
        out.push({ at: e.at, kind: "msg-out" });
        break;
    }
  }
  return out;
}
