// [lc41] T5: the ideas feature - the herdr-ideas + herdr-queue commands + their pi skills. Plan = ONE bash
// step (deploy/ideas/install.sh, which calls deploy/queue/install.sh); detect = the two wrappers' marker
// lines + the four marker files; fingerprint = the sources + the BAKED node/data paths.
import { join } from "node:path";
import { TIMEOUTS } from "../runner.ts";
import { SOURCES, bakedFor } from "../sources.ts";
import { hashFiles } from "../fingerprint.ts";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

const WRAPPER_MARKER = "# herdr-webui ideas wrapper";
const QUEUE_WRAPPER_MARKER = "# herdr-webui queue wrapper";
const MARKER = ".herdr-webui-installed";

export const feature: Feature = {
  id: "ideas",
  title: "herdr-ideas + herdr-queue commands + pi skills",
  needs: [],
  defaultOn: () => false,
  check: async (ctx: Ctx): Promise<Check[]> => {
    const { probeTool } = await import("../checks.ts");
    const pi = await probeTool(ctx as never, "pi");
    return [{ id: "ideas.pi", ok: pi.found, level: "block", text: pi.found ? "pi found on the session path" : "pi was not found on the session path: the skill is a pi skill - install pi first" }];
  },
  questions: (): Question[] => [],
  plan: async (_a, ctx: Ctx): Promise<Step[]> => [
    {
      id: "ideas.install", feature: "ideas", phase: "features", kind: "run",
      label: "install the herdr-ideas + herdr-queue commands + skills",
      argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "ideas", "install.sh")],
      timeoutMs: TIMEOUTS.installer, network: false,
      env: { HERDR_WEBUI_CONFIG: join(ctx.configDir, "config.json") },
    },
  ],
  detect: async (ctx: Ctx): Promise<Detected> => {
    // the installer writes both commands' markers (deploy/ideas/install.sh + deploy/queue/install.sh);
    // ALL of them are required: an old ideas-only install must re-run to get the queue (the quota-guard lesson)
    const hasMarkerLine = async (wrapper: string, line: string): Promise<boolean> => {
      const st = await ctx.fs.lstat(wrapper).catch(() => undefined);
      if (st === undefined || !st.isFile()) return false;
      const text = await ctx.fs.readFile(wrapper).catch(() => "");
      return text.includes(line);
    };
    const ideasWrapper = await hasMarkerLine(join(ctx.home, ".local", "bin", "herdr-ideas"), WRAPPER_MARKER);
    const queueWrapper = await hasMarkerLine(join(ctx.home, ".local", "bin", "herdr-queue"), QUEUE_WRAPPER_MARKER);
    // [live check B6] `p` is only the stage directory - the old path never existed
    const share = join(ctx.home, ".local", "share", "herdr-webui");
    const prog = await ctx.fs.lstat(join(share, "ideas-cli", MARKER)).then(() => true, () => false);
    const queueProg = await ctx.fs.lstat(join(share, "queue-cli", MARKER)).then(() => true, () => false);
    const skills = join(ctx.home, ".pi", "agent", "skills");
    const skill = await ctx.fs.lstat(join(skills, "herdr-ideas", MARKER)).then(() => true, () => false);
    const queueSkill = await ctx.fs.lstat(join(skills, "herdr-queue", MARKER)).then(() => true, () => false);
    const all = ideasWrapper && queueWrapper && prog && queueProg && skill && queueSkill;
    return { present: all, markerOk: all };
  },
  // [secrev review 3, M1b] the update's artifact re-run: only the installer, no answers
  reapply: async (ctx: Ctx) => [{ label: "re-run the ideas + queue installer", argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "ideas", "install.sh")], timeoutMs: 60_000, network: false }],

  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => ({
    sources: await hashFiles(ctx.fs, SOURCES.ideas.map((rel) => ({ rel, abs: join(ctx.repo, rel) })), bakedFor("ideas", ctx)),
  }),
  verify: async (): Promise<Check[]> => [],
};
