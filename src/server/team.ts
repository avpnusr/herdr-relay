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

export interface TeamService {
  enabled(): boolean;
  catalog(): Promise<CatalogRole[] | null>;
  prepare(roles: readonly string[]): Promise<{ ok: true; roles: string[] } | { ok: false; why: "off" | "roles" }>;
  /** The start budget: 3 per hour per login AND 6 per hour overall; nothing consumed on a refusal. */
  take(fp: string): boolean;
  /** 'too late after prep': the marker is DISTINCT from undefined (a trust/refusal never reports timeout). */
  start(o: { name: string; dir: string; roles: readonly string[]; endsAt: number }): Promise<Run | { late: true } | undefined>;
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
    const takenPer = new Map<string, number[]>();
    let global: number[] = [];
    return {
      takeLogin(fp: string): boolean {
        const t = now();
        const prune = (a: number[]): number[] => a.filter((x) => t - x < 3_600_000);
        const per = prune(takenPer.get(fp) ?? []);
        const all = prune(global);
        if (per.length >= TEAM_STARTS_PER_HOUR || all.length >= TEAM_STARTS_OVERALL) { takenPer.set(fp, per); global = all; return false; }
        per.push(t);
        all.push(t);
        takenPer.set(fp, per);
        global = all;
        return true;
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
      const personaFiles = picked.map((key) => `${env.HOME ?? ""}/.pi/agent/agents/${byKey.get(key)!.persona}.md`);
      const trust = await trustWith(personaFiles);
      if (!trust.ok) {
        unavailable(trust.reason);
        return { ok: false, why: "off" };
      }
      return { ok: true, roles: cat.filter((r) => picked.includes(r.key)).map((r) => r.key) }; // table order
    },
    take: (fp: string) => perLoginBudget.takeLogin(fp),
    async start(o) {
      const make = async (): Promise<Run | { late: true } | undefined> => {
        if (script === undefined) return undefined;
        // the persona files are the CATALOGUE's persona names (backend-developer.md), never the
        // role keys (M1): a wrong file would pass a hostile check and fail a healthy team
        const cat = await catalog(); // a null catalogue already logged its own team_unavailable
        if (cat === null) return undefined;
        const byKey = new Map(cat.map((r) => [r.key, r]));
        const personas: string[] = [];
        for (const k of o.roles) {
          const r = byKey.get(k);
          if (r === undefined) return undefined; // the lifecycle's prepare already validated this
          personas.push(`${env.HOME ?? ""}/.pi/agent/agents/${r.persona}.md`);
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
        return run(["up", "--session", o.name, "--dir", o.dir, "--roles", o.roles.join(",")], deadlineMs);
      };
      return make();
    },
  };
}
