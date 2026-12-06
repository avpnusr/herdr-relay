// The team suggestion rules (start-team spec): a PURE function from the owner's three answers and the script's role catalogue to a proposal with a reason per role. It is a proposal, never a
// fact: every role stays changeable in the dialog. Browser-safe: no node: imports, no DOM. Only roles that are in the catalogue AND available are ever picked.
export type Job = "new" | "feature" | "fix" | "cleanup" | "review";
export type Touch = "backend" | "ui" | "data" | "security" | "deploy";
export type Length = "hours" | "days" | "several";
export interface Answers { job: Job; touches: readonly Touch[]; length: Length }
export interface Pick { key: string; reason: string }
/** `picks` are in CATALOGUE order. */
export interface Suggestion { picks: Pick[]; label: string }

/** The small team of the command line (a "Small" label for exactly these four, in any order). */
export const SMALL_TEAM = ["explorer", "backend", "tests", "reviewer"] as const;

const AREAS: readonly Touch[] = ["backend", "ui", "data", "deploy"]; // `security` is a flag, not an area

/** One role's reason, or undefined when the rules do not pick it. `frontendPicked` is the frontend decision AFTER the availability filter. */
type Rule = (a: Answers, t: ReadonlySet<Touch>, frontendPicked: boolean) => string | undefined;

const RULES: Record<string, Rule> = {
  explorer: (a) => (a.job !== "new" ? "existing code to map" : undefined),
  planner: (a) => ((a.job === "new" || a.job === "feature" || a.job === "cleanup") && a.length !== "hours" ? "work that lasts more than hours needs a plan" : undefined),
  architect: (a, t) => {
    if (a.job === "new") return "a new project: design decisions are hard to undo";
    if (a.length === "several") return "several days: design decisions are hard to undo";
    if (AREAS.filter((x) => t.has(x)).length >= 3) return "three areas touched: design decisions are hard to undo";
    return undefined;
  },
  frontend: (_a, t) => (t.has("ui") ? "UI work" : undefined),
  backend: (a, t, frontendPicked) => {
    if (t.has("backend")) return "touches backend";
    if (t.has("data")) return "touches data";
    if (t.has("deploy")) return "touches deploy";
    return !frontendPicked && a.job !== "review" ? "someone has to build it" : undefined;
  },
  tests: (a) => (a.job !== "review" ? "every change needs tests" : undefined),
  reviewer: (a) => (a.job === "fix" && a.length === "hours" ? undefined : "a second pair of eyes"),
  secrev: (a, t) => {
    if (t.has("security")) return "security-sensitive";
    return a.job === "new" && t.has("deploy") ? "a new project that deploys: a security-minded read-only review" : undefined;
  },
  debugger: (a) => (a.job === "fix" && a.length !== "hours" ? "root cause of failures" : undefined),
};

/** A review keeps only these (secrev needs the security flag, architect needs several days); everything else is overridden away. */
const REVIEW_KEEPS = (key: string, a: Answers, t: ReadonlySet<Touch>): boolean =>
  key === "explorer" || key === "reviewer" || (key === "secrev" && t.has("security")) || (key === "architect" && a.length === "several");

/** `Solo` (no picks), `Small` (exactly the four of SMALL_TEAM), `Full` (all nine of a nine-role catalogue), else `Custom (N workers)`. */
export function sizeLabel(keys: readonly string[], catalog: readonly { key: string }[]): string {
  if (keys.length === 0) return "Solo";
  const set = new Set(keys);
  if (set.size === SMALL_TEAM.length && SMALL_TEAM.every((k) => set.has(k))) return "Small";
  if (catalog.length === 9 && set.size === 9 && catalog.every((c) => set.has(c.key))) return "Full";
  return `Custom (${keys.length} ${keys.length === 1 ? "worker" : "workers"})`;
}

export function suggestTeam(a: Answers, catalog: readonly { key: string; available: boolean }[]): Suggestion {
  const t = new Set<Touch>(a.touches); // any order, duplicates ignored
  const usable = catalog.filter((c) => c.available);
  const frontendPicked = usable.some((c) => c.key === "frontend") && RULES.frontend(a, t, false) !== undefined;
  const picks: Pick[] = [];
  for (const c of usable) {
    if (!Object.hasOwn(RULES, c.key)) continue; // a catalogue role the rules do not know is never suggested (the owner can still tick it)
    if (a.job === "review" && !REVIEW_KEEPS(c.key, a, t)) continue;
    const reason = RULES[c.key](a, t, frontendPicked);
    if (reason !== undefined) picks.push({ key: c.key, reason });
  }
  return { picks, label: sizeLabel(picks.map((p) => p.key), catalog) };
}
