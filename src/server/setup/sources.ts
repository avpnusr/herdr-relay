// [lc41] T5: the ONE source-of-truth table for what each installer copies (decision 7).
// sources.contract.test.ts pins each table against the REAL scripts: quota/ideas against
// the bash `sources=(...)` arrays, team against what scripts/deploy-team-setup.sh
// installs (its git ls-files pathspec: herdr-team-full.sh herdr-team-small.sh lib templates specialists.json personas).
// The bakedFor() values ride into the fingerprints (decision 7): a changed node path,
// config path or data dir makes the piece stale even when the files are identical.
import { dirname } from "node:path";
import type { Ctx } from "./types.ts";

export interface Sources {
  /** the `sources=(...)` array of deploy/quota-guard/install.sh */
  quota: readonly string[];
  /** the `sources=(...)` array of deploy/ideas/install.sh (includes SKILL.md) */
  ideas: readonly string[];
  /** what scripts/deploy-team-setup.sh installs (herdr-team-*.sh + lib/ + templates/ + specialists.json + personas/) */
  team: readonly string[];
}

/** The exact pathspec of deploy-team-setup.sh's `git ls-files -- ...`: the two scripts,
 *  every file under lib/, every file under templates/, specialists.json and every file
 *  under personas/ (deploy-team-setup.sh installs exactly those; tests/ and docs/ are NOT installed). */
const teamSetupFiles = (): readonly string[] => [
  "herdr-team-full.sh",
  "herdr-team-small.sh",
  "lib/herdr-team-lib.sh",
  "specialists.json",
  "personas/architect.md",
  "personas/backend-developer.md",
  "personas/code-reviewer.md",
  "personas/debugger.md",
  "personas/devops-engineer.md",
  "personas/documentation-writer.md",
  "personas/explorer.md",
  "personas/frontend-developer.md",
  "personas/fullstack-developer.md",
  "personas/planner.md",
  "personas/researcher.md",
  "personas/security-reviewer.md",
  "personas/senior-developer.md",
  "personas/test-engineer.md",
  "personas/ui-ux-designer.md",
  "templates/coord/board.md",
  "templates/coord/project.md",
  "templates/lead.md",
  "templates/team.md",
];

export const SOURCES: Sources = {
  quota: [
    "src/shared/quotaguard.ts",
    "src/shared/usage.ts",
    "src/shared/budgets.ts",
    "deploy/lib/readbounded.ts",
    "deploy/quota-guard/quota-guard.ts",
    "deploy/pi-extension/usage-export.ts",
    "deploy/budget-guard/budget-guard.ts",
    "src/shared/modellink.ts",
    "deploy/model-switch/model-switch.ts",
    "src/shared/members.ts",
    "src/shared/team.ts",
    "src/shared/teampresets.ts",
    "src/shared/queue.ts",
    "src/shared/queueassign.ts",
    "deploy/team-member/member.ts",
    "deploy/team-member/paths.ts",
  ],
  ideas: [
    "src/shared/ideas.ts",
    "src/server/ideasfile.ts",
    "src/server/ids.ts",
    "deploy/ideas/herdr-ideas.ts",
    "deploy/ideas/SKILL.md",
    // the queue step: the ideas installer copies these and calls deploy/queue/install.sh as its last action
    "deploy/queue/install.sh",
    "deploy/queue/herdr-queue.ts",
    "deploy/queue/SKILL.md",
    "src/shared/queue.ts",
    "src/server/queuefile.ts",
    "src/server/assignfile.ts",
    "src/server/blobstore.ts",
    "src/shared/queueassign.ts",
    "src/shared/members.ts",
    "src/shared/team.ts",
    "src/shared/teampresets.ts",
    "src/shared/modellink.ts",
  ],
  team: teamSetupFiles(),
};

/** The BAKED values a fingerprint hashes alongside the sources (decision 7): the absolute
 *  paths the installer writes into its copies (the config/usage/settings files, the
 *  node binary it bakes into the wrapper) and the data dir - so a changed node or config
 *  key makes the piece stale even when every source byte is identical. */
export function bakedFor(feature: "quota" | "ideas" | "team", ctx: Pick<Ctx, "home" | "configDir" | "bins"> & { claudeUsageFile?: string }): Record<string, string> {
  if (feature === "quota") {
    // [lc42] like install.sh and main.ts: ollama-usage.json and radius-usage.json are SIBLINGS of the
    // configured claudeUsageFile (a custom directory moves all three), not a hardcoded ~/.cache path
    const claude = ctx.claudeUsageFile ?? `${ctx.home}/.cache/herdr-webui/claude-usage.json`;
    const dir = dirname(claude);
    return {
      config: `${ctx.configDir}/config.json`,
      claude,
      ollama: `${dir}/ollama-usage.json`,
      radius: `${dir}/radius-usage.json`,
      settings: `${ctx.configDir}/settings.json`,
      teams: `${ctx.home}/.local/share/herdr-webui/teams`, // [lc94] the role extension's baked records dir
      node: ctx.bins.node ?? process.execPath,
    };
  }
  if (feature === "ideas") {
    return {
      node: ctx.bins.node ?? process.execPath,
      data: `${ctx.home}/.local/share/herdr-webui/ideas`,
      queueData: `${ctx.home}/.local/share/herdr-webui/queue`, // the ideas installer also installs the queue command
    };
  }
  return { data: `${ctx.home}/.local/share/herdr-team-setup` };
}
