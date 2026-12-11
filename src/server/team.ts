// The team service (start team spec, B4): the script's role catalogue with ONE cache (successes
// and failures, 60 s), single-flight, the trust chain re-checked before every run, and a global
// 3-per-hour budget. Nothing from the script (stdout, paths, argument lines) is ever logged.
import { spawn as nodeSpawn } from "node:child_process";
import { statSync } from "node:fs";
import type { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import { checkTeamTrust, TEAM_SCRIPT, type TrustFail, type TrustFs } from "./teamtrust.ts";
import { runScript, type Run } from "./teamrun.ts";
import { TEAM_MIN_MS, TEAM_POST_RUN_MS } from "../shared/team.ts"; // the ONE timing constants module (no lifecycle import: it imports us)
import { childEnv } from "./herdr/env.ts";
import { validCatalogRoles, type TeamRole } from "../shared/team.ts";

export interface CatalogRole extends TeamRole { persona: string; thinking: string; tab: string }

export const TEAM_CATALOG_TTL_MS = 60_000;
export const TEAM_CATALOG_DEADLINE_MS = 20_000;
export const TEAM_STARTS_PER_HOUR = 3;
export const TEAM_STARTS_OVERALL = 6;

const PERSONA_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const THINKINGS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

/** [lc40] T4] The ONE derivation of a persona file's path (<home>/.pi/agent/agents/<persona>.md):
 *  used by prepare and start, and cross-checked against the default config's piAgentFrom
 *  (decision 7: the catalogue's persona dir IS piAgentFrom + "/agents", pinned by a unit
 *  test, never a runtime refusal - the e2e uses a temp piAgentFrom). */
export const personaFileOf = (home: string, persona: string): string => `${home}/.pi/agent/agents/${persona}.md`;

/** Parse the script's roles --json answer: anything off rejects the WHOLE answer. */
export function parseRolesJson(stdout: string): CatalogRole[] | undefined {
  let j: unknown;
  try {
    j = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return undefined;
  const top = j as Record<string, unknown>;
  if (Object.keys(top).length !== 1 || !Array.isArray(top.roles) || top.roles.length > 16 || top.roles.length < 1) return undefined; // an empty catalogue is a broken script, never a valid answer
  const out: CatalogRole[] = [];
  for (const e of top.roles) {
    if (typeof e !== "object" || e === null || Array.isArray(e)) return undefined;
    const r = e as Record<string, unknown>;
    if (Object.keys(r).length !== 7) return undefined; // exactly the seven fields
    if (typeof r.persona !== "string" || !PERSONA_RE.test(r.persona)) return undefined;
    if (typeof r.tab !== "string" || !PERSONA_RE.test(r.tab)) return undefined;
    if (typeof r.thinking !== "string" || !THINKINGS.has(r.thinking)) return undefined;
    // the shared four (key model lane available) via the browser validator
    const four = validCatalogRoles([{ key: r.key, model: r.model, lane: r.lane, available: r.available }]);
    if (four === undefined || four.length !== 1) return undefined;
    out.push({ ...four[0]!, persona: r.persona, thinking: r.thinking, tab: r.tab });
  }
  return out;
}

/** The child environment: the childEnv allowlist plus PATH (the config's) and HERDR_BIN. */
export function teamEnv(env: NodeJS.ProcessEnv, cfg: Pick<Config, "sessionPath" | "herdrBin">): NodeJS.ProcessEnv {
  return { ...childEnv(env), PATH: cfg.sessionPath, HERDR_BIN: cfg.herdrBin };
}

/** [secrev m4] the take TOKEN: refund removes exactly THIS entry (by identity) once
 *  from the login list and the global list; a second refund, a forged object and a token
 *  already pruned by the 1 h window are all no-ops. */
export interface TakeToken {
  fp: string;
  at: number;
  id: number;
}

export interface TeamService {
  enabled(): boolean;
  catalog(): Promise<CatalogRole[] | null>;
  prepare(roles: readonly string[]): Promise<{ ok: true; roles: string[] } | { ok: false; why: "off" | "roles" }>;
  /** [secrev m4] the start budget: 3 per hour per login AND 6 per hour overall; nothing
   *  consumed on a refusal. Returns a TOKEN on success, undefined when refused. */
  take(fp: string): TakeToken | undefined;
  /** [secrev m4] undoes exactly THAT take (once, by identity); a no-op for an unknown,
   *  forged or already-refunded/pruned token. */
  refund(token: TakeToken): void;
  /** 'too late after prep': the marker is DISTINCT from undefined (a trust/refusal never reports timeout).
   *  [lc40] T5] `runner`: a CONTAINER session's exec runner - with it the prep (catalogue,
   *  persona trust, the late marker, the deadline arithmetic) runs the same and the run
   *  itself is the runner's; the host `up` spawn is never made. */
  start(o: { name: string; dir: string; roles: readonly string[]; endsAt: number; runner?: (o: { roles: readonly string[]; deadlineMs: number }) => Promise<Run | undefined> }): Promise<Run | { late: true } | undefined>;
}

// a PATH lookup without exec: pi and jq must be findable, else the catalogue is null
const hasTool = (name: string, pathValue: string | undefined): boolean => {
  if (typeof pathValue !== "string") return false;
  for (const dirEntry of pathValue.split(":")) {
    if (dirEntry === "") continue;
    const candidate = `${dirEntry.replace(/\/+$/, "")}/${name}`;
    try {
      if (statSync(candidate).isFile()) return true; // a plain stat, never an exec
    } catch { /* not there */ }
  }
  return false;
};

export function createTeamService(d: {
  cfg: Pick<Config, "teamSetupDir" | "sessionPath" | "herdrBin">;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  audit: Audit;
  uid?: number;
  fs?: TrustFs;
  spawn?: typeof nodeSpawn;
  /** [lc40] T6-FIX 6] the host-overlap predicate (the runtime's overlapsDir: defence in
   *  depth - a HOST run on an overlapping dir answers undefined, like the lifecycle's
   *  own refusal). */
  overlaps?: (dir: string) => boolean;
}): TeamService {
  const now = d.now ?? Date.now;
  const env = d.env ?? process.env;
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const script = d.cfg.teamSetupDir !== undefined ? `${d.cfg.teamSetupDir}/${TEAM_SCRIPT}` : undefined;
  const pathDirs = (d.cfg.sessionPath ?? "").split(":").filter((x) => x !== "");

  // ONE cache for successes and failures (60 s), single-flight
  let cached: { at: number; roles: CatalogRole[] | null } | undefined;
  let flight: Promise<CatalogRole[] | null> | undefined;
  let lastAuditWhy: string | undefined;
  const unavailable = (why: string): void => {
    if (lastAuditWhy === why) return; // the audit line only when the reason changes
    lastAuditWhy = why;
    d.audit.log("team_unavailable", { why });
  };

  const trustWith = async (personaFiles: readonly string[]): Promise<{ ok: true } | { ok: false; reason: TrustFail }> =>
    checkTeamTrust({
      dir: d.cfg.teamSetupDir!, pathDirs, uid,
      ...(personaFiles.length > 0 ? { home: env.HOME, personaFiles } : {}),
      ...(d.fs !== undefined ? { fs: d.fs } : {}),
    });

  const run = (args: readonly string[], deadlineMs: number, keepStdout?: number): Run | undefined =>
    script === undefined ? undefined : runScript({
      script,
      args,
      env: teamEnv(env, d.cfg),
      deadlineMs,
      ...(keepStdout !== undefined ? { keepStdout } : {}),
      ...(d.spawn !== undefined ? { spawn: d.spawn } : {}),
    });

  const catalog = async (): Promise<CatalogRole[] | null> => {
    if (script === undefined) return null;
    if (cached !== undefined && now() - cached.at < TEAM_CATALOG_TTL_MS) return cached.roles;
    if (flight !== undefined) return flight;
    flight = (async () => {
      const why = (): string | null => {
        if (!hasTool("pi", d.cfg.sessionPath) || !hasTool("jq", d.cfg.sessionPath)) return "tools";
        return null;
      };
      let roles: CatalogRole[] | null = null;
      const missingTool = why();
      if (missingTool !== null) {
        unavailable(missingTool);
      } else {
        const trust = await trustWith([]);
        if (!trust.ok) {
          unavailable(trust.reason);
        } else {
          const r = run(["roles", "--json"], TEAM_CATALOG_DEADLINE_MS, 65536);
          if (r !== undefined) {
            const res = await r.result;
            if (res.code === 0 && !res.truncated && res.stdout !== "") {
              const parsed = parseRolesJson(res.stdout);
              if (parsed !== undefined) roles = parsed;
              else unavailable("parse");
            } else if (res.code === 0) {
              unavailable("parse"); // truncated or empty: the answer cannot be trusted as a whole
            } else {
              unavailable("exec");
            }
          } else {
            unavailable("exec");
          }
        }
      }
      cached = { at: now(), roles };
      return roles;
    })();
    try {
      return await flight;
    } finally {
      flight = undefined;
    }
  };

  const perLoginBudget = (() => { // 3 per hour per login (browserFp), 6 overall: Amendment resource guard
    const takenPer = new Map<string, TakeToken[]>();
    let global: TakeToken[] = [];
    let nextId = 0;
    return {
      takeLogin(fp: string): TakeToken | undefined {
        const t = now();
        const prune = (a: TakeToken[]): TakeToken[] => a.filter((x) => t - x.at < 3_600_000);
        const per = prune(takenPer.get(fp) ?? []);
        const all = prune(global);
        if (per.length >= TEAM_STARTS_PER_HOUR || all.length >= TEAM_STARTS_OVERALL) { takenPer.set(fp, per); global = all; return undefined; }
        const tok: TakeToken = { fp, at: t, id: ++nextId }; // the ONE entry object, in both lists
        per.push(tok);
        all.push(tok);
        takenPer.set(fp, per);
        global = all;
        return tok;
      },
      // [secrev m4] by IDENTITY: the stored entry IS the token; an unknown, forged,
      // refunded-again or window-pruned token is simply not in the lists any more
      refundLogin(tok: TakeToken): void {
        const per = takenPer.get(tok.fp);
        if (per !== undefined) {
          const i = per.indexOf(tok);
          if (i !== -1) per.splice(i, 1);
        }
        const gi = global.indexOf(tok);
        if (gi !== -1) global.splice(gi, 1);
      },
    };
  })();

  return {
    enabled: () => script !== undefined,
    catalog,
    async prepare(roles) {
      const cat = await catalog();
      if (cat === null) return { ok: false, why: "off" };
      const byKey = new Map(cat.map((r) => [r.key, r]));
      const picked: string[] = [];
      for (const key of roles) {
        const r = byKey.get(key);
        if (r === undefined || !r.available || picked.includes(key)) return { ok: false, why: "roles" };
        picked.push(key);
      }
      if (picked.length === 0) return { ok: false, why: "roles" };
      const personaFiles = picked.map((key) => personaFileOf(env.HOME ?? "", byKey.get(key)!.persona));
      const trust = await trustWith(personaFiles);
      if (!trust.ok) {
        unavailable(trust.reason);
        return { ok: false, why: "off" };
      }
      return { ok: true, roles: cat.filter((r) => picked.includes(r.key)).map((r) => r.key) }; // table order
    },
    take: (fp: string) => perLoginBudget.takeLogin(fp),
    refund: (token: TakeToken) => perLoginBudget.refundLogin(token),
    async start(o) {
      const make = async (): Promise<Run | { late: true } | undefined> => {
        if (script === undefined) return undefined;
        // [lc40] T6-FIX 6] defence in depth: a HOST run (no runner) on a dir the runtime's
        //  overlapsDir predicate refuses answers undefined (the lifecycle's refusal is primary)
        if (o.runner === undefined && d.overlaps !== undefined && d.overlaps(o.dir)) return undefined;
        // the persona files are the CATALOGUE's persona names (backend-developer.md), never the
        // role keys (M1): a wrong file would pass a hostile check and fail a healthy team
        const cat = await catalog(); // a null catalogue already logged its own team_unavailable
        if (cat === null) return undefined;
        const byKey = new Map(cat.map((r) => [r.key, r]));
        const personas: string[] = [];
        for (const k of o.roles) {
          const r = byKey.get(k);
          if (r === undefined) return undefined; // the lifecycle's prepare already validated this
          personas.push(personaFileOf(env.HOME ?? "", r.persona));
        }
        const trust = await trustWith(personas);
        if (!trust.ok) { unavailable(trust.reason); return undefined; }
        // the child deadline is computed AFTER the prep (catalogue + trust): it can never
        // exceed the planned op end, and it KEEPS the post-run budget (kill+grace+refresh+
        // margin) so a script that runs to its deadline is killed before the op ceiling fires.
        // Below the minimum the run is refused with the LATE MARKER (F1): the caller reports
        // reason timeout for it, script_failed only for undefined (a trust refusal).
        const deadlineMs = o.endsAt - now() - TEAM_POST_RUN_MS;
        if (deadlineMs < TEAM_MIN_MS) return { late: true };
        // [lc40] T5] a container session hands the run to the exec runner (same prep, no host up)
        if (o.runner !== undefined) return o.runner({ roles: o.roles, deadlineMs });
        return run(["up", "--session", o.name, "--dir", o.dir, "--roles", o.roles.join(",")], deadlineMs);
      };
      return make();
    },
  };
}
