// [lc109 wire] the unit's REAL path: every repo-relative read (the unit fingerprint,
// status, adopt) follows the repo path baked into the installed unit (app/current on
// a release install), falling back to the checkout only when there is no unit yet.
import { join, resolve } from "node:path";
import { readReleaseInfo, releaseLayout, type ReleaseInfo } from "./release.ts";
import type { Ctx } from "./types.ts";

const mainScript = "/src/server/main.ts";

/** The node binary and repo path baked into an ExecStart line (quoted tokens accepted). */
export function unitPathsOf(unitText: string, home: string): { node?: string; repo?: string } {
  const m = /^ExecStart=(.*)$/m.exec(unitText);
  if (m === null) return {};
  const tokens = (m[1]!.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1"));
  const node = tokens[0];
  const script = tokens.slice(1).find((t) => t.endsWith(mainScript));
  if (script === undefined) return node !== undefined ? { node } : {};
  let repo = script.slice(0, -mainScript.length);
  if (repo.startsWith("%h")) repo = `${home}${repo.slice(2)}`;
  if (!repo.startsWith("/") || /[\u0000-\u001f\u007f]/.test(repo)) return node !== undefined ? { node } : {};
  return { ...(node !== undefined ? { node } : {}), repo: resolve(repo) };
}

/** The literal repo path the installed unit runs (app/current on a release). */
export async function installedUnitRepo(ctx: Pick<Ctx, "home" | "fs">): Promise<string | undefined> {
  const unit = await ctx.fs.readFile(join(ctx.home, ".config", "systemd", "user", "herdr-webui.service")).catch(() => undefined);
  if (unit === undefined) return undefined;
  return unitPathsOf(unit, ctx.home).repo;
}

export async function unitRepoOrCheckout(ctx: Pick<Ctx, "home" | "fs" | "repo">): Promise<string> {
  return (await installedUnitRepo(ctx)) ?? ctx.repo;
}

/** The release.json of the repo the unit runs, if that repo is a release. */
export async function unitReleaseInfo(ctx: Pick<Ctx, "home" | "fs">): Promise<ReleaseInfo | undefined> {
  const repo = await installedUnitRepo(ctx);
  if (repo === undefined) return undefined;
  return readReleaseInfo(ctx.fs, repo);
}

/** The current link's release.json (the deployed release). */
export async function currentReleaseInfo(ctx: Pick<Ctx, "home" | "fs" | "dataDir" | "repo">): Promise<ReleaseInfo | undefined> {
  const layout = releaseLayout(ctx);
  return readReleaseInfo(ctx.fs, layout.currentLink);
}
