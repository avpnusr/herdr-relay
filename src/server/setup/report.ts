// [lc41] T2: the report shape and the exit-code mapping. A failed core feature maps to
// 1 (refused/core failed); any other failed feature maps to 3 (partial); otherwise the
// caller's base code. `secretsShown` is 0/1 - never a value.
import type { FeatureId } from "./types.ts";

export interface Report {
  done: string[];
  warnings: string[];
  failed: Array<{ feature: FeatureId; why: string; /** [live check] a failed verification AFTER a successful apply */ verify?: boolean }>;
  manual: string[];
  secretsShown: 0 | 1;
}

export function renderReport(r: Report): string {
  const parts: string[] = [];
  if (r.done.length > 0) parts.push(`Done:\n${r.done.map((d) => `  - ${d}`).join("\n")}`);
  if (r.warnings.length > 0) parts.push(`Warnings:\n${r.warnings.map((w) => `  - ${w}`).join("\n")}`);
  if (r.failed.length > 0) parts.push(`Failed:\n${r.failed.map((f) => `  - ${f.feature}: ${f.why}`).join("\n")}`);
  if (r.manual.length > 0) parts.push(`Manual steps:\n${r.manual.map((m) => `  - ${m}`).join("\n")}`);
  return parts.join("\n\n");
}

/** The exit code for a finished run: a failed core feature wins (1), then any other
 *  failure (3), else the caller's base (0 for a clean run). */
export function exitFor(r: Report, base: number): number {
  // [live check] a core failure DURING the apply stays 1; a failed VERIFICATION after a
  // successful apply is 3 (applied, verification failed)
  if (r.failed.some((f) => f.feature === "core" && f.verify !== true)) return 1;
  if (r.failed.length > 0) return 3;
  return base;
}
