// [lc41] T5: the ideas feature - the herdr-ideas command + its pi skill. Plan = ONE bash
// step (deploy/ideas/install.sh); detect = the wrapper's marker line + the two marker
// files; fingerprint = the sources + the BAKED node/data paths.
import { join } from "node:path";
import { TIMEOUTS } from "../runner.ts";
import { SOURCES, bakedFor } from "../sources.ts";
import { hashFiles } from "../fingerprint.ts";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

const WRAPPER_MARKER = "# herdr-webui ideas wrapper";
const MARKER = ".herdr-webui-installed";

export const feature: Feature = {
  id: "ideas",
  title: "herdr-ideas command + pi skill",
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
      label: "install the herdr-ideas command + skill",
      argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "ideas", "install.sh")],
      timeoutMs: TIMEOUTS.installer, network: false,
      env: { HERDR_WEBUI_CONFIG: join(ctx.configDir, "config.json") },
    },
  ],
  detect: async (ctx: Ctx): Promise<Detected> => {
    const wrapper = join(ctx.home, ".local", "bin", "herdr-ideas");
    let wrapperOk = false;
    const wst = await ctx.fs.lstat(wrapper).catch(() => undefined);
    if (wst !== undefined && wst.isFile()) {
      const text = await ctx.fs.readFile(wrapper).catch(() => "");
      wrapperOk = text.includes(WRAPPER_MARKER);
    }
    // [live check B6] the installer writes ideas-cli/<marker> (deploy/ideas/install.sh);
    // `p` is only its stage directory - the old path never existed
    const prog = await ctx.fs.lstat(join(ctx.home, ".local", "share", "herdr-webui", "ideas-cli", MARKER)).then(() => true, () => false);
    const skill = await ctx.fs.lstat(join(ctx.home, ".pi", "agent", "skills", "herdr-ideas", MARKER)).then(() => true, () => false);
    return { present: wrapperOk && prog && skill, markerOk: wrapperOk && prog && skill };
  },
  // [secrev review 3, M1b] the update's artifact re-run: only the installer, no answers
  reapply: async (ctx: Ctx) => [{ label: "re-run the ideas installer", argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "ideas", "install.sh")], timeoutMs: 60_000, network: false }],

  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => ({
    sources: await hashFiles(ctx.fs, SOURCES.ideas.map((rel) => ({ rel, abs: join(ctx.repo, rel) })), bakedFor("ideas", ctx)),
  }),
  verify: async (): Promise<Check[]> => [],
};
