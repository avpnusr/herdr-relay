// [w99197bf0-b3c] Rerun values: the setup question ids mapped to the values in the
// current config.json. Pure (no I/O, never throws): a corrupt config answers undefined
// so the caller shows the existing refusal text instead of opening a draft full of
// half values.
import { homedir } from "node:os";
import { validateConfig } from "../config.ts";
import type { SetupAnswers } from "../../shared/setup.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isLoopback = (h: string): boolean => h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);

/** Question id -> current config value (a partial SetupAnswers; only what config holds). */
export function wizardValues(config: unknown): SetupAnswers | undefined {
  if (!isObj(config)) return undefined;
  // validateConfig is pure with the injected exists=false; a throw = corrupt config.
  try { validateConfig(config, homedir(), () => false); } catch { return undefined; }
  const r = config;
  const out: SetupAnswers = {};
  if (typeof r.herdrBin === "string" && r.herdrBin !== "") out.herdrBin = r.herdrBin;
  if (typeof r.port === "number") out.port = r.port;
  if (typeof r.sessionPath === "string") {
    const dirs = r.sessionPath.split(":").filter((d) => d !== "");
    if (dirs.length > 0) out["core.sessionPath"] = dirs;
  }
  const origins = Array.isArray(r.allowedOrigins) ? r.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
  const url = origins.filter((o) => o.startsWith("https://")).at(-1);
  const host = typeof r.host === "string" && r.host !== "" ? r.host : undefined;
  const nonLoop = host !== undefined && !isLoopback(host);
  const other = url !== undefined && (r.allowExternalBind === true || nonLoop);
  if (url !== undefined) {
    out["access.mode"] = other ? "other-machine" : "same-host";
    out["origin.url"] = url;
    out["origin.proxy"] = other ? "other-machine" : "same-host";
    if (other && host !== undefined) out["origin.host"] = host;
    if (typeof r.pushSubject === "string" && r.pushSubject !== "") out["origin.pushSubject"] = r.pushSubject;
  } else {
    out["access.mode"] = "local";
  }
  if (typeof r.teamSetupDir === "string" && r.teamSetupDir !== "") out["team.enable"] = true;
  if (isObj(r.containers)) {
    const c = r.containers;
    if (typeof c.enabled === "boolean") out["containers.enable"] = c.enabled;
    if (Array.isArray(c.roots)) out["containers.roots"] = c.roots.filter((x): x is string => typeof x === "string");
    if (typeof c.image === "string" && c.image !== "") out["containers.image"] = c.image;
    // an enabled containers install always has the shared signing key (the plan refuses
    // without it), so the rerun draft starts with the box ticked
    if (c.enabled === true) out["containers.signing"] = true;
    if (Array.isArray(c.allow)) {
      const e = c.allow.find((x): x is Record<string, unknown> => isObj(x) && x.proto === "ssh" && typeof x.host === "string");
      if (e !== undefined) {
        out["containers.gitHost"] = e.host as string;
        if (Array.isArray(e.ports) && typeof e.ports[0] === "number") out["containers.gitHostPort"] = e.ports[0];
        if (e.allowPrivate === true) out["containers.gitHostPrivate"] = true;
      }
    }
  }
  if (typeof r.ollamaKeyFile === "string" && r.ollamaKeyFile !== "") {
    out["ollama.mode"] = "existing";
    out["ollama.path"] = r.ollamaKeyFile;
  }
  if (typeof r.claudeCredentialsFile === "string" && r.claudeCredentialsFile !== "") {
    out["claude.enable"] = true;
    out["claude.path"] = r.claudeCredentialsFile;
  }
  return out;
}
