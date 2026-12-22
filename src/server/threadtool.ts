// lc64 F1b: closed tool whitelist for assistant toolCall blocks. Only a gist is kept:
// read/edit/write -> arguments.path, bash -> first 120 units of arguments.command; every
// other tool -> name only. The decision is a switch, never a table lookup by the tool name.
import { TIMELINE_NAME_RE } from "../shared/timeline.ts";
import { cleanText } from "./threadclean.ts";

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec | undefined => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  return Object.getPrototypeOf(v) === Object.prototype ? (v as Rec) : undefined;
};
const field = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

const PATH_GIST_MAX = 160;
const BASH_GIST_MAX = 120;

const clamp = (s: string, n: number): string => {
  if (s.length <= n) return s;
  let t = s.slice(0, n);
  if (/[\uD800-\uDBFF]$/.test(t)) t = t.slice(0, -1); // never leave a lone high surrogate at the cut
  return t;
};

const gistOf = (raw: unknown, bash: boolean, max: number): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const cleaned = cleanText(raw);
  const oneLine = bash ? cleaned.replace(/[\r\n\t]+/g, " ") : cleaned.replace(/[\r\n]+/g, " ");
  if (oneLine.trim() === "") return undefined;
  return clamp(oneLine, max);
};

export function toolEntry(block: unknown): { name: string; gist?: string } | undefined {
  const b = asRec(block);
  if (b === undefined || field(b, "type") !== "toolCall") return undefined;
  const name = field(b, "name");
  if (typeof name !== "string" || !TIMELINE_NAME_RE.test(name)) return undefined;
  if (name === "intercom") return undefined; // the sent marker is the truth, never an unpaired call
  const args = asRec(field(b, "arguments"));
  switch (name) {
    case "read":
    case "edit":
    case "write": {
      if (args !== undefined) {
        const g = gistOf(field(args, "path"), false, PATH_GIST_MAX);
        if (g !== undefined) return { name, gist: g };
      }
      return { name };
    }
    case "bash": {
      if (args !== undefined) {
        const g = gistOf(field(args, "command"), true, BASH_GIST_MAX);
        if (g !== undefined) return { name, gist: g };
      }
      return { name };
    }
    default:
      return { name };
  }
}
