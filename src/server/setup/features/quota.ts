// [lc41] T5: the quota feature - the quota guard + the usage exporter as pi extensions.
// Plan = ONE bash step (deploy/quota-guard/install.sh through the resolved bash, cwd =
// the repo, the installer timeout, HERDR_WEBUI_CONFIG in the env); the installer's own
// refusal of an unowned dir is a FEATURE failure (exit 3, the others continue) - the
// orchestrator's non-core failure model already does that. Default: yes only when
// ~/.pi/agent exists. Fingerprint: the sources table + the BAKED values (the config,
// claude-usage, ollama-usage and settings paths, the absolute node path) - a changed
// node or config key makes the piece stale.
import { join } from "node:path";
import { TIMEOUTS } from "../runner.ts";
import { SOURCES, bakedFor } from "../sources.ts";
import { hashFiles } from "../fingerprint.ts";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

const MARKER = ".herdr-webui-installed";

export const feature: Feature = {
  id: "quota",
  title: "quota guard + usage exporter + budget guard (pi extensions)",
  needs: [],
  defaultOn: async (ctx: Ctx): Promise<boolean> => ctx.fs.lstat(join(ctx.home, ".pi", "agent")).then(() => true, () => false),
  check: async (ctx: Ctx): Promise<Check[]> => {
    // pi must be findable on the effective sessionPath (the installer's PATH rule)
    const { probeTool } = await import("../checks.ts");
    const pi = await probeTool(ctx as never, "pi");
    return [{ id: "quota.pi", ok: pi.found, level: "block", text: pi.found ? "pi found on the session path" : "pi was not found on the session path: the quota guard is a pi extension - install pi first" }];
  },
  questions: (): Question[] => [],
  plan: async (_a, ctx: Ctx): Promise<Step[]> => [
    {
      id: "quota.install", feature: "quota", phase: "features", kind: "run",
      label: "install the quota guard + usage exporter",
      argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "quota-guard", "install.sh")],
      timeoutMs: TIMEOUTS.installer, network: false,
      env: { HERDR_WEBUI_CONFIG: join(ctx.configDir, "config.json") },
    },
  ],
  detect: async (ctx: Ctx): Promise<Detected> => {
    const ext = join(ctx.home, ".pi", "agent", "extensions");
    const qg = await ctx.fs.lstat(join(ext, "quota-guard", MARKER)).then(() => true, () => false);
    const ue = await ctx.fs.lstat(join(ext, "usage-export", MARKER)).then(() => true, () => false);
    const bg = await ctx.fs.lstat(join(ext, "budget-guard", MARKER)).then(() => true, () => false); // [lc55] the third stage: an install that predates it is re-run
    // [lc90-t4] the model-switch marker is NOT required: update never re-runs a feature with a missing marker
    // (update.ts M1a), so an older install must stay "present" and read as stale through the changed SOURCES
    return { present: qg && ue && bg, markerOk: qg && ue && bg };
  },
  // [secrev review 3, M1b] the update's artifact re-run: only the installer, no answers
  reapply: async (ctx: Ctx) => [{ label: "re-run the quota-guard installer", argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "quota-guard", "install.sh")], timeoutMs: 60_000, network: false }],

  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => {
    // [review 12] the CONFIGURED usage path is baked into the installer (deploy/quota-guard/install.sh
    // reads claudeUsageFile from the config) - the fingerprint must see it too: changing
    // that key makes quota stale
    let claudeUsageFile: string | undefined;
    try {
      const cfg = JSON.parse(await ctx.fs.readFile(join(ctx.configDir, "config.json"))) as { claudeUsageFile?: unknown };
      if (typeof cfg.claudeUsageFile === "string") claudeUsageFile = cfg.claudeUsageFile;
    } catch { /* no config: the baked default */ }
    return {
    sources: await hashFiles(ctx.fs, SOURCES.quota.map((rel) => ({ rel, abs: join(ctx.repo, rel) })), bakedFor("quota", { ...ctx, ...(claudeUsageFile !== undefined ? { claudeUsageFile } : {}) })),
    };
  },
  verify: async (): Promise<Check[]> => [],
};
