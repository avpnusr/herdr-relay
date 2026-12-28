// [lc41] T5: the team feature - the deploy-team-setup.sh copy into teamSetupDir. A git
// checkout OR a release with a valid release.json commit (P6/S10), jq and pi on the
// EFFECTIVE sessionPath (each missing = skipped with the exact tool); it also installs
// herdr's pi integration (P1); a missing/empty persona dir is explained (a note, never a
// silent pass). Plan = the script + the teamSetupDir
// config patch. Every git call of the WIZARD carries -c core.fsmonitor=false -c
// core.hooksPath=/dev/null (the deploy script's own git call is covered by the door
// test); the wizard itself makes no git call in T5 beyond the checkout check.
import { join } from "node:path";
import { TIMEOUTS } from "../runner.ts";
import { readReleaseInfo } from "../release.ts";
import { SOURCES, bakedFor } from "../sources.ts";
import { hashFiles } from "../fingerprint.ts";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";


export const feature: Feature = {
  id: "team",
  title: "start a team from the New dialog",
  needs: [],
  defaultOn: () => false,
  check: async (ctx: Ctx): Promise<Check[]> => {
    const { probeTool } = await import("../checks.ts");
    const out: Check[] = [];
    // [S10/P6] decide by <repo>/.git (never ask git); without .git a release is accepted
    // only when its release.json carries a 40-hex commit
    const dotGit = await ctx.fs.lstat(join(ctx.repo, ".git")).catch(() => undefined);
    if (dotGit !== undefined) {
      out.push({ id: "team.git-checkout", ok: true, level: "block", text: "the checkout is a git repository" });
    } else {
      const rel = await readReleaseInfo(ctx.fs, ctx.repo);
      if (rel !== undefined && typeof rel.commit === "string" && /^[0-9a-f]{40}$/.test(rel.commit)) {
        out.push({ id: "team.git-checkout", ok: true, level: "block", text: `a release of commit ${rel.commit.slice(0, 7)} (release.json)` });
      } else {
        out.push({ id: "team.git-checkout", ok: false, level: "block", text: "this is not a git checkout and has no valid release.json with a 40-hex commit: deploy-team-setup.sh installs via `git ls-files` from a checkout, or from a release's fixed file list" });
      }
    }
    // jq and pi on the EFFECTIVE sessionPath, each named exactly
    for (const tool of ["git", "jq", "pi"]) {
      const found = await probeTool(ctx as never, tool);
      out.push({ id: `team.${tool}`, ok: found.found, level: "block", text: found.found ? `${tool} found on the session path` : `${tool} was not found on the session path: the team scripts need it` });
    }
    // the persona dir note (never a silent pass)
    const agents = join(ctx.home, ".pi", "agent", "agents");
    const st = await ctx.fs.lstat(agents).catch(() => undefined);
    if (st === undefined || !st.isDirectory()) {
      out.push({ id: "team.personas", ok: true, level: "warn", text: "the persona directory (~/.pi/agent/agents) is missing: this step creates it and installs the ten bundled team personas" });
    } else {
      const names = await ctx.fs.readdir(agents).catch(() => [] as string[]);
      const md = names.filter((n) => n.endsWith(".md"));
      out.push({ id: "team.personas", ok: true, level: "warn", text: md.length > 0 ? `the persona directory holds ${md.length} persona files (this step adds the bundled ones that are absent and keeps yours)` : "the persona directory is empty: this step installs the ten bundled team personas" });
    }
    return out;
  },
  questions: (): Question[] => [],
  plan: async (_a, ctx: Ctx): Promise<Step[]> => {
    const herdr = ctx.bins.herdr;
    if (herdr === undefined || !herdr.startsWith("/")) throw new Error("herdr was not found in a trusted directory: the team feature also installs herdr's pi integration");
    return [
      // [w99197bf0-sec-r e2e] herdr refuses without ~/.pi/agent/extensions; pi does not create it
      { id: "team.pi-extensions", feature: "team", phase: "dirs", kind: "dir", label: "create the pi extensions folder", path: join(ctx.home, ".pi", "agent", "extensions"), mode: 0o700, allowExistingMode: true },
      {
        id: "team.deploy", feature: "team", phase: "features", kind: "run",
        label: "install the team scripts",
        argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "scripts", "deploy-team-setup.sh")],
        timeoutMs: TIMEOUTS.installer, network: false,
      },
      {
        id: "team.herdr-pi", feature: "team", phase: "features", kind: "run",
        label: "install herdr's pi integration",
        argv: [herdr, "integration", "install", "pi"],
        timeoutMs: TIMEOUTS.installer, network: false,
      },
      { id: "team.config", feature: "team", phase: "config", kind: "config", label: "point the config at the team setup dir", patch: { set: { teamSetupDir: join(ctx.home, ".local", "share", "herdr-team-setup") } } },
    ];
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    // [review 10] the CONFIG key alone is not the artifact: <teamSetupDir>/DEPLOYED_FROM
    // must exist (a deleted deploy dir reads 'missing artifact')
    try {
      const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
      const parsed = JSON.parse(raw) as { teamSetupDir?: unknown };
      if (typeof parsed.teamSetupDir !== "string") return { present: false, markerOk: false };
      const st = await ctx.fs.lstat(join(parsed.teamSetupDir, "DEPLOYED_FROM")).catch(() => undefined);
      const present = st !== undefined && st.isFile();
      return { present, markerOk: present };
    } catch {
      return { present: false, markerOk: false };
    }
  },
  // [secrev review 3, M1b] the update's artifact re-run: the deploy script, no answers
  reapply: async (ctx: Ctx) => [{ label: "re-run the team scripts install", argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "scripts", "deploy-team-setup.sh")], timeoutMs: 60_000, network: false }],

  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => ({
    sources: await hashFiles(ctx.fs, SOURCES.team.map((rel) => ({ rel, abs: join(ctx.repo, "team-setup", rel) })), bakedFor("team", ctx)),
  }),
  verify: async (): Promise<Check[]> => [],
};
