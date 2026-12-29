// The team service (start team spec, B4): the script's role catalogue with ONE cache (successes
// and failures, 60 s), single-flight, the trust chain re-checked before every run, and a global
// 3-per-hour budget. Nothing from the script (stdout, paths, argument lines) is ever logged.
import { spawn as nodeSpawn } from "node:child_process";
import { statSync } from "node:fs";
import type { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import { checkTeamTrust, gateTeam, TEAM_SCRIPT, type GateFail, type TrustFail, type TrustFs } from "./teamtrust.ts";
import { runScript, type Run } from "./teamrun.ts";
import { TEAM_MIN_MS, TEAM_POST_RUN_MS } from "../shared/team.ts"; // the ONE timing constants module (no lifecycle import: it imports us)
import { childEnv } from "./herdr/env.ts";
import { isPaneId, isSessionName } from "./ids.ts";
import { TEAM_MAX_ROLES, TEAM_MODEL_RE, validCatalogRoles, type TeamRole } from "../shared/team.ts";
import { startable, type ModelList } from "../shared/models.ts";
import type { ModelProbeReply } from "./modelprobe.ts";

export const TEAM_MODEL_LIST_MAX_AGE_MS = 5 * 60_000;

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

/** [lc51] The script's roles --json answer. undefined = refuse whole, else the (valid) roles plus
 * the OPTIONAL top-level lead default: the ONLY extra top key, exactly `{ model }` matching TEAM_MODEL_RE. */
export function parseRolesJson(stdout: string): { roles: CatalogRole[]; lead?: string } | undefined {
  let j: unknown;
  try {
    j = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return undefined;
  const top = j as Record<string, unknown>;
  const withLead = Object.keys(top).some((k) => k === "lead");
  if (Object.keys(top).length !== (withLead ? 2 : 1) || !Array.isArray(top.roles) || top.roles.length > TEAM_MAX_ROLES || top.roles.length < 1) return undefined; // an empty catalogue is a broken script, never a valid answer (the catalogue cap stays 16 = TEAM_MAX_ROLES)
  let leadOut: string | undefined;
  if (withLead) {
    const l = top.lead;
    if (typeof l !== "object" || l === null || Array.isArray(l)) return undefined;
    const lm = l as Record<string, unknown>;
    if (Object.keys(lm).length !== 1 || typeof lm.model !== "string" || !TEAM_MODEL_RE.test(lm.model)) return undefined; // exactly { model }
    leadOut = lm.model;
  }
  const out: CatalogRole[] = [];
  for (const e of top.roles) {
    if (typeof e !== "object" || e === null || Array.isArray(e)) return undefined;
    const r = e as Record<string, unknown>;
    const rkeys = Object.keys(r);
    if (rkeys.length !== 7 && rkeys.length !== 8) return undefined; // seven fields, or eight with optional access (B3)
    if (typeof r.persona !== "string" || !PERSONA_RE.test(r.persona)) return undefined;
    if (typeof r.tab !== "string" || !PERSONA_RE.test(r.tab)) return undefined;
    if (typeof r.thinking !== "string" || !THINKINGS.has(r.thinking)) return undefined;
    const hasAccess = rkeys.length === 8;
    if (hasAccess && r.access !== "read" && r.access !== "write") return undefined; // access outside the enum refuses whole
    // the shared four (key model lane available) via the browser validator
    const base = hasAccess
      ? { key: r.key, model: r.model, lane: r.lane, available: r.available, access: r.access }
      : { key: r.key, model: r.model, lane: r.lane, available: r.available };
    const four = validCatalogRoles([base]);
    if (four === undefined || four.length !== 1) return undefined;
    out.push({ ...four[0]!, persona: r.persona, thinking: r.thinking, tab: r.tab });
  }
  return leadOut === undefined ? { roles: out } : { roles: out, lead: leadOut };
}

/** The child environment: the childEnv allowlist plus PATH (the config's) and HERDR_BIN.
 *  [lc90-t13] Only the host `up` child gets exactly HERDR_SESSION and HERDR_PANE_ID (the
 *  lead's root pane); catalogue runs get no HERDR_* at all. */
export function teamEnv(env: NodeJS.ProcessEnv, cfg: Pick<Config, "sessionPath" | "herdrBin">, up?: { session: string; pane: string }): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...childEnv(env), PATH: cfg.sessionPath, HERDR_BIN: cfg.herdrBin };
  if (up !== undefined && isSessionName(up.session) && isPaneId(up.pane)) {
    out.HERDR_SESSION = up.session;
    out.HERDR_PANE_ID = up.pane;
  }
  return out;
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
  /** [lc51] the catalogue's lead default (cached with the catalogue); undefined for an old script or a dead catalogue. */
  leadModel(): Promise<string | undefined>;
  /** `strict` [lc130] (a default model is chosen): the role table default is no free pass, every model must be listed.
   *  `refs`: the model each picked role starts with (the launch check). */
  prepare(roles: readonly string[], models?: Record<string, string>, strict?: boolean):
    Promise<{ ok: true; roles: string[]; models?: Record<string, string>; lead?: string; refs?: Record<string, string> } | { ok: false; why: "off" | "roles" | "model" }>; // [lc51 t4b] lead resolved HERE once
  /** [lc90-t2] a solo start's model check, the team gate's own: startable in a list at most 5 min
   *  old. Absent or false = refuse. */
  modelListed?(model: string): Promise<boolean>;
  /** [lc130] pi's listed default as a ref, from a list at most 5 min old (whether it can start is modelListed's answer). */
  piDefault?(): Promise<string | undefined>;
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
  start(o: { name: string; dir: string; roles: readonly string[]; endsAt: number; models?: Record<string, string>; leadPane?: string; runner?: (o: { roles: readonly string[]; deadlineMs: number; models?: Record<string, string> }) => Promise<Run | undefined> }): Promise<Run | { late: true } | undefined>;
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
  /** [lc90-t2] the server-wide model probe (one createModelProbe); absent = no list. */
  models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply> };
}): TeamService {
  const now = d.now ?? Date.now;
  const env = d.env ?? process.env;
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const script = d.cfg.teamSetupDir !== undefined ? `${d.cfg.teamSetupDir}/${TEAM_SCRIPT}` : undefined;
  const pathDirs = (d.cfg.sessionPath ?? "").split(":").filter((x) => x !== "");

  // ONE cache for successes and failures (60 s), single-flight
  let cached: { at: number; roles: CatalogRole[] | null; lead?: string } | undefined;
  let flight: Promise<CatalogRole[] | null> | undefined;
  let lastAuditWhy: string | undefined;
  const unavailable = (why: string): void => {
    if (lastAuditWhy === why) return; // the audit line only when the reason changes
    lastAuditWhy = why;
    d.audit.log("team_unavailable", { why });
  };

  const trustWith = async (personaFiles: readonly string[], host = true, projectDir?: string): Promise<{ ok: true } | { ok: false; reason: GateFail }> => {
    if (!host) { // a container runner's script is not run on the host; keep the prep trust check
      const r = await checkTeamTrust({
        dir: d.cfg.teamSetupDir!, pathDirs, uid,
        ...(personaFiles.length > 0 ? { home: env.HOME, personaFiles } : {}),
        ...(d.fs !== undefined ? { fs: d.fs } : {}),
      });
      return r.ok ? r : { ok: false, reason: r.reason as TrustFail };
    }
    const g = await gateTeam({
      host: true, dir: d.cfg.teamSetupDir!, pathDirs, uid,
      ...(projectDir !== undefined ? { projectDir } : {}),
      ...(personaFiles.length > 0 ? { home: env.HOME, personaFiles } : {}),
      ...(d.fs !== undefined ? { fs: d.fs } : {}),
      ...(d.overlaps !== undefined ? { overlaps: (real: string) => d.overlaps!(real) === true } : {}),
    });
    return g.ok ? { ok: true } : { ok: false, reason: g.reason };
  };

  const run = (args: readonly string[], deadlineMs: number, keepStdout?: number, up?: { session: string; pane: string }): Run | undefined =>
    script === undefined ? undefined : runScript({
      script,
      args,
      env: teamEnv(env, d.cfg, up),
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
      let leadDefault: string | undefined;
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
              if (parsed === undefined) unavailable("parse");
              else {
                roles = parsed.roles;
                leadDefault = parsed.lead;
              }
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
      cached = { at: now(), roles, lead: leadDefault };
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

  /** [lc90-t2] the list a chosen model is checked against: at most 5 min old; undefined = none usable */
  const freshList = async (): Promise<ModelList | undefined> => {
    try {
      const r = await d.models?.get(false, TEAM_MODEL_LIST_MAX_AGE_MS);
      if (r?.state === "ok" && now() - r.at <= TEAM_MODEL_LIST_MAX_AGE_MS) return r.list;
    } catch { /* no list */ }
    return undefined;
  };

  return {
    enabled: () => script !== undefined,
    catalog,
    async leadModel() {
      await catalog(); // the lead default lives inside the catalogue cache; a dead catalogue is undefined
      return cached?.lead;
    },
    async prepare(roles, models, strict) {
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
      // [lc51] the model contract BEFORE the persona trust: an unknown model never starts a
      // [lc90-t2] value equals that role's (or the lead's) own catalogue default, or is
      // startable in the probed list (at most 5 min old, else the probe is asked again);
      // no list (or only an old one after a failed probe) = only the defaults pass.
      // Shape re-checked here: prepare is a trust boundary, the ws parse is not the only caller.
      let outModels: Record<string, string> | undefined;
      if (models !== undefined) {
        const leadDefault = cached?.lead;
        let list: ModelList | undefined;
        let asked = false;
        for (const [k, v] of Object.entries(models)) {
          const def = k === "lead" ? leadDefault : byKey.get(k)?.model;
          const shaped = typeof v === "string" && TEAM_MODEL_RE.test(v);
          let allowed = shaped && !strict && v === def;
          if (!allowed && shaped) {
            if (!asked) {
              asked = true;
              list = await freshList(); // no list: only the defaults pass
            }
            allowed = list !== undefined && startable(list, v);
          }
          if (!allowed || (k !== "lead" && !picked.includes(k))) return { ok: false, why: "model" };
          if (v !== def) (outModels = outModels ?? {})[k] = v;
        }
      }
      const personaFiles = picked.map((key) => personaFileOf(env.HOME ?? "", byKey.get(key)!.persona));
      const trust = await trustWith(personaFiles);
      if (!trust.ok) {
        unavailable(trust.reason);
        return { ok: false, why: "off" };
      }
      const out: { ok: true; roles: string[]; models?: Record<string, string>; lead?: string; refs: Record<string, string> } = {
        ok: true, roles: cat.filter((r) => picked.includes(r.key)).map((r) => r.key), // table order
        refs: Object.fromEntries(picked.map((key) => [key, models?.[key] ?? byKey.get(key)!.model])),
      };
      if (outModels !== undefined) out.models = outModels;
      // [lc51 t4b] the lead model is resolved HERE once: the request's override else the catalogue default
      const lead = models?.lead ?? cached?.lead;
      if (lead !== undefined) out.lead = lead;
      return out;
    },
    async modelListed(model) {
      const list = await freshList();
      return list !== undefined && startable(list, model);
    },
    async piDefault() {
      const d = (await freshList())?.default;
      return d === undefined || d.p === "unknown" || d.id === "unknown" ? undefined : `${d.p}/${d.id}`;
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
        const trust = await trustWith(personas, o.runner === undefined, o.dir);
        if (!trust.ok) { unavailable(trust.reason); return undefined; }
        // the child deadline is computed AFTER the prep (catalogue + trust): it can never
        // exceed the planned op end, and it KEEPS the post-run budget (kill+grace+refresh+
        // margin) so a script that runs to its deadline is killed before the op ceiling fires.
        // Below the minimum the run is refused with the LATE MARKER (F1): the caller reports
        // reason timeout for it, script_failed only for undefined (a trust refusal).
        const deadlineMs = o.endsAt - now() - TEAM_POST_RUN_MS;
        if (deadlineMs < TEAM_MIN_MS) return { late: true };
        // [lc40] T5] a container session hands the run to the exec runner (same prep, no host up)
        // [lc51] models ride as --model key=value pairs, roles order, lead last; start trusts
        // prepare's validation (like roles: the lifecycle's prepare already validated this)
        const overrides: string[] = [];
        if (o.models !== undefined) {
          for (const k of o.roles) if (Object.hasOwn(o.models, k)) overrides.push("--model", `${k}=${o.models[k]}`);
          if (Object.hasOwn(o.models, "lead")) overrides.push("--model", `lead=${o.models.lead}`);
        }
        if (o.runner !== undefined) {
          return o.runner({ roles: o.roles, deadlineMs, models: o.models });
        }
        return run(["up", "--session", o.name, "--dir", o.dir, "--roles", o.roles.join(","), ...overrides], deadlineMs, undefined, o.leadPane !== undefined ? { session: o.name, pane: o.leadPane } : undefined);
      };
      return make();
    },
  };
}
