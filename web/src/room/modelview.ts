// The model chip of a card [lc67 D3a]: a short name and the full id. Only an id that matches the Claude pattern EXACTLY gets a provider (for its mark); every other id is
// text only, never guessed (a `claude-bridge/...` prefixed id is such an id). Control and bidi characters never reach the screen. Pure, never throws.
// The minor version and the major are 1-2 digits: `claude-sonnet-4-20250514` is "Sonnet 4" (the date is not a minor), `claude-sonnet-20250514` is not a Claude id.
export interface ModelChip { provider?: "claude"; short: string; full: string }

const CLAUDE_RE = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/;
const HIDDEN = /[\p{C}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const SHORT_MAX = 24;
const FULL_MAX = 80;

const cut = (s: string, n: number): string => s.slice(0, n).replace(/[\ud800-\udbff]$/, ""); // never half of a surrogate pair

/** The family and version of a Claude id, or undefined for anything else. */
export function claudeModel(id: unknown): { family: string; version: string } | undefined {
  if (typeof id !== "string") return undefined;
  const m = CLAUDE_RE.exec(id);
  return m === null ? undefined : { family: m[1]!, version: m[3] === undefined ? m[2]! : `${m[2]}.${m[3]}` };
}

export function modelChip(id: string): ModelChip {
  const c = claudeModel(id);
  if (c !== undefined) return { provider: "claude", short: `${c.family[0]!.toUpperCase()}${c.family.slice(1)} ${c.version}`, full: id };
  if (typeof id !== "string") return { short: "Model", full: "Model" };
  const clean = id.replace(HIDDEN, "");
  const segment = clean.split("/").filter((s) => s !== "").pop();
  return { short: segment === undefined ? "Model" : cut(segment, SHORT_MAX), full: cut(clean, FULL_MAX) || "Model" };
}
