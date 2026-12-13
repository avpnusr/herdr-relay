// [lc41] T4: the feature registry + the topological order. T4 registers core and
// origin; the later tasks add theirs by importing their modules here. orderFor walks
// the `needs` graph (deps first, auto-included), ties resolved in the spec order
// core, origin, quota, ideas, ollama, claude, team, containers; `core` is always
// first; an unknown feature or a dependency with no registered Feature throws.
import { FEATURE_IDS, type Ctx, type Feature, type FeatureId } from "./types.ts";
import * as core from "./features/core.ts";
import * as origin from "./features/origin.ts";
import * as quota from "./features/quota.ts";
import * as ideas from "./features/ideas.ts";
import * as ollama from "./features/ollama.ts";
import * as claude from "./features/claude.ts";
import * as team from "./features/team.ts";
import * as containers from "./features/containers.ts";

// Partial until every feature module exists: T4 registers core + origin, T5 the rest;
// orderFor (and everything that walks FEATURES) treats a missing entry as "not
// registered" and throws - selecting an unregistered feature is a usage error.
export const FEATURES: Partial<Record<FeatureId, Feature>> = {
  core: core.feature,
  origin: origin.feature,
  quota: quota.feature,
  ideas: ideas.feature,
  ollama: ollama.feature,
  claude: claude.feature,
  team: team.feature,
  containers: containers.feature,
};

/** The topologically ordered selection: deps first, core first, ties in spec order. */
export function orderFor(selected: readonly FeatureId[]): FeatureId[] {
  for (const id of selected) if (!(FEATURE_IDS as readonly string[]).includes(id)) throw new Error(`unknown feature: ${id}`);
  const inSet = new Set(selected);
  const out: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  const visit = (id: FeatureId, stack: readonly FeatureId[]): void => {
    if (seen.has(id)) return;
    if (stack.includes(id)) throw new Error(`feature cycle: ${[...stack, id].join(" -> ")}`);
    const f = FEATURES[id];
    if (f === undefined) throw new Error(`unknown feature: ${id}`);
    for (const dep of f.needs) {
      if (FEATURES[dep] === undefined) throw new Error(`feature ${id} needs ${dep}, which is not registered`);
      visit(dep, [...stack, id]);
    }
    seen.add(id);
    inSet.add(id); // a needed dep is auto-included
    out.push(id);
  };
  // deps-first over the SELECTION in spec order; core is FIRST among the selected (it
  // is not force-added: a feature whose deps are met plans alone - the install handler
  // decides what is fresh, and a dep is auto-included by the visit itself)
  for (const id of FEATURE_IDS) if (inSet.has(id)) visit(id, []);
  // anything selected but not yet emitted (visited only as a dep): emitted above already
  return out;
}
