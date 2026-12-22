// The config file (~/.config/herdr-webui/config.json): strictly validated, unknown keys are errors.
import { existsSync, readFileSync } from "node:fs";
import { validateContainers, type ContainersConfig } from "./containersconfig.ts";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export interface Config {
  port: number;
  host: string;
  allowExternalBind: boolean;
  allowedOrigins: string[];
  allowedHosts: string[];
  herdrBin: string;
  cookieSecure: boolean;
  sessionNamePrefix: string;
  /** [lc30-fix] Session-name PREFIXES that never produce alerts (the e2e throwaway sessions). [] watches everything. */
  alertIgnoreSessions: string[];
  /** Session-name PREFIXES left out of the session list the browser gets (the e2e throwaway sessions). [] lists everything; lookups by name are unaffected. */
  hideSessions: string[];
  /** [lc35] The container-sessions config; absent = the feature is off (everything else unchanged). */
  containers?: ContainersConfig;
  sessionPath: string;
  systemdRunBin: string;
  systemctlBin: string;
  ollamaKeyFile?: string; // SPIKE usage meters: unset = the Ollama meter stays unconfigured, no network
  claudeUsageFile: string; // SPIKE usage meters: the pi extension's cache file the server reads
  claudeCredentialsFile?: string; // [lc38] the Claude OAuth credentials file the poller reads; unset = the poll is off
  radiusKeyFile?: string; // [lc42] the Radius API key file (the key ONLY) the radius poller reads; unset = the radius poll is off
  openaiAuthFile?: string; // [lc68] the pi auth.json the OpenAI poller reads ONLY the openai-codex entry of; unset = the OpenAI poll is off
  pushSubject?: string; // push spec: VAPID sub claim, https: or mailto:; default = the first https: origin
  teamSetupDir?: string; // start team spec: the herdr-team-setup checkout; absent = the feature is off
  teamAgentCap: number; // start team spec: running agents counted with the new team and its lead; 0 = the resource guard is off
}

const KEYS = ["port", "host", "allowExternalBind", "allowedOrigins", "allowedHosts", "herdrBin", "cookieSecure",
  "sessionNamePrefix", "alertIgnoreSessions", "hideSessions", "containers", "sessionPath", "systemdRunBin", "systemctlBin", "ollamaKeyFile", "claudeUsageFile", "claudeCredentialsFile", "radiusKeyFile", "openaiAuthFile", "pushSubject",
  "teamSetupDir", "teamAgentCap"];
const SESSION_PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const HOST_RE = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::\d{1,5})?$/;
// VAPID sub (RFC 8292): an https: URL without credentials, or a mailto: address (push spec)
const MAILTO_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const validPushSubject = (s: string): boolean => {
  if (s.length > 256) return false;
  if (s.startsWith("mailto:")) return MAILTO_RE.test(s.slice(7));
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
};
const isLoopback = (h: string) => h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);

function fail(key: string, why: string): never {
  throw new Error(`config: ${key} ${why}`);
}

function stringList(raw: Record<string, unknown>, key: string, ok: (s: string) => boolean, why: string): string[] | undefined {
  const v = raw[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 100 || !v.every((s) => typeof s === "string" && ok(s))) fail(key, why);
  return v as string[];
}

function validHost(s: string): boolean {
  return HOST_RE.test(s) && Number(/:(\d+)$/.exec(s)?.[1] ?? 1) <= 65535;
}

function validOrigin(s: string): boolean {
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && u.origin === s;
  } catch { return false; }
}

/** Default sessionPath for web-started sessions: the app's PATH plus ~/.linuxbrew/bin when it exists (lifecycle spec). Non-absolute entries are dropped and the result is capped at 2048 so an odd PATH can never fail startup on a key the user never set. */
export function defaultSessionPath(home: string, exists: (p: string) => boolean = (p) => existsSync(p)): string {
  const parts = (process.env.PATH ?? "").split(":").filter((d) => d !== "" && isAbsolute(d));
  const brew = join(home, ".linuxbrew", "bin");
  if (exists(brew) && !parts.includes(brew)) parts.push(brew);
  let out = parts.join(":");
  while (out.length > 2048 && parts.length > 1) {
    parts.pop(); // least important: the end of the list
    out = parts.join(":");
  }
  return out.slice(0, 2048); // a single monster entry: never break startup over it
}

export function validateConfig(raw: unknown, home: string = homedir(), exists: (p: string) => boolean = (p) => existsSync(p)): Config {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("config: must be a JSON object");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!KEYS.includes(k)) throw new Error(`config: unknown key "${k}"`);

  const get = (k: string, fallback: unknown) => (r[k] === undefined ? fallback : r[k]); // null is a wrong value, not "unset"
  const port = get("port", 8787);
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) fail("port", "must be an integer from 1 to 65535");
  const host = get("host", "127.0.0.1");
  if (typeof host !== "string" || !host || /\s/.test(host)) fail("host", "must be a host name or address");
  const allowExternalBind = get("allowExternalBind", false);
  if (typeof allowExternalBind !== "boolean") fail("allowExternalBind", "must be true or false");
  if (!isLoopback(host as string) && !allowExternalBind) fail("host", `"${host}" is not a loopback address: set allowExternalBind: true to listen there (put TLS in front)`);
  const herdrBin = get("herdrBin", join(home, ".local", "bin", "herdr"));
  if (typeof herdrBin !== "string" || !isAbsolute(herdrBin)) fail("herdrBin", "must be an absolute path");
  const cookieSecure = get("cookieSecure", true);
  if (typeof cookieSecure !== "boolean") fail("cookieSecure", "must be true or false");
  const sessionNamePrefix = get("sessionNamePrefix", "");
  if (typeof sessionNamePrefix !== "string" || (sessionNamePrefix !== "" && !SESSION_PREFIX_RE.test(sessionNamePrefix))) {
    fail("sessionNamePrefix", "must be empty or match ^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$");
  }
  const hideSessions = get("hideSessions", ["webui-test-"]);
  if (!Array.isArray(hideSessions) || hideSessions.length > 20
    || !hideSessions.every((x) => typeof x === "string" && SESSION_PREFIX_RE.test(x) && x.length > 0)) {
    fail("hideSessions", "must be a list of session-name prefixes (each matching ^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$), at most 20 entries; [] lists every session");
  }
  const alertIgnoreSessions = get("alertIgnoreSessions", ["webui-test-"]);
  if (!Array.isArray(alertIgnoreSessions) || alertIgnoreSessions.length > 20
    || !alertIgnoreSessions.every((x) => typeof x === "string" && SESSION_PREFIX_RE.test(x) && x.length > 0)) {
    fail("alertIgnoreSessions", "must be a list of session-name prefixes (each matching ^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$), at most 20 entries; [] watches everything");
  }
  const containers = validateContainers(r.containers, home); // absent -> undefined; throws like the other keys; no disk access
  const sessionPath = get("sessionPath", defaultSessionPath(home, exists));
  if (typeof sessionPath !== "string" || sessionPath.length === 0 || sessionPath.length > 2048
    || sessionPath.split(":").some((d) => !isAbsolute(d))) {
    fail("sessionPath", "must be absolute directories joined by colons, at most 2048 chars");
  }
  const systemdRunBin = get("systemdRunBin", "/usr/bin/systemd-run");
  if (typeof systemdRunBin !== "string" || !isAbsolute(systemdRunBin)) fail("systemdRunBin", "must be an absolute path");
  const systemctlBin = get("systemctlBin", "/usr/bin/systemctl");
  if (typeof systemctlBin !== "string" || !isAbsolute(systemctlBin)) fail("systemctlBin", "must be an absolute path");
  const ollamaKeyFile = get("ollamaKeyFile", undefined);
  if (ollamaKeyFile !== undefined && (typeof ollamaKeyFile !== "string" || !isAbsolute(ollamaKeyFile))) fail("ollamaKeyFile", "must be an absolute path");
  const claudeUsageFile = get("claudeUsageFile", join(home, ".cache", "herdr-webui", "claude-usage.json"));
  if (typeof claudeUsageFile !== "string" || !isAbsolute(claudeUsageFile)) fail("claudeUsageFile", "must be an absolute path");
  const claudeCredentialsFile = get("claudeCredentialsFile", undefined);
  if (claudeCredentialsFile !== undefined && (typeof claudeCredentialsFile !== "string" || !isAbsolute(claudeCredentialsFile))) fail("claudeCredentialsFile", "must be an absolute path");
  const radiusKeyFile = get("radiusKeyFile", undefined);
  if (radiusKeyFile !== undefined && (typeof radiusKeyFile !== "string" || !isAbsolute(radiusKeyFile))) fail("radiusKeyFile", "must be an absolute path");
  const openaiAuthFile = get("openaiAuthFile", undefined);
  if (openaiAuthFile !== undefined) {
    if (typeof openaiAuthFile !== "string" || !isAbsolute(openaiAuthFile)) fail("openaiAuthFile", "must be an absolute path");
    if (resolve(openaiAuthFile) !== openaiAuthFile) fail("openaiAuthFile", "must be a normalised path");
    // [lc68-fx1 F1] never a key path: the auth file would be sent whole as a Bearer to ollama/radius
    if ([ollamaKeyFile, radiusKeyFile, claudeCredentialsFile].some((p) => typeof p === "string" && resolve(p) === openaiAuthFile)) {
      fail("openaiAuthFile", "names the OpenAI auth file");
    }
  }
  const pushSubject = get("pushSubject", undefined);
  const teamSetupDir = get("teamSetupDir", undefined);
  if (teamSetupDir !== undefined) {
    if (typeof teamSetupDir !== "string" || teamSetupDir.length === 0 || teamSetupDir.length > 1024 || !teamSetupDir.startsWith("/")
      || /[\u0000-\u001f\u007f]/.test(teamSetupDir) || resolve(teamSetupDir) !== teamSetupDir) {
      fail("teamSetupDir", "must be an absolute, normalised path");
    }
  }
  const teamAgentCap = get("teamAgentCap", 30);
  if (typeof teamAgentCap !== "number" || !Number.isSafeInteger(teamAgentCap) || teamAgentCap < 0 || teamAgentCap > 200) {
    fail("teamAgentCap", "must be an integer from 0 to 200");
  }
  if (pushSubject !== undefined && (typeof pushSubject !== "string" || !validPushSubject(pushSubject))) {
    fail("pushSubject", "must be an https:// URL or a mailto: address");
  }

  return {
    port, host: host as string, allowExternalBind,
    allowedOrigins: stringList(r, "allowedOrigins", validOrigin, "must be a list of origins like https://hw.example.org (no path, no trailing slash)") ?? [],
    allowedHosts: stringList(r, "allowedHosts", validHost, "must be a list of host[:port] values") ?? [],
    herdrBin, cookieSecure, sessionNamePrefix, alertIgnoreSessions, hideSessions: hideSessions as string[], ...(containers !== undefined ? { containers } : {}), sessionPath, systemdRunBin, systemctlBin,
    ollamaKeyFile: ollamaKeyFile as string | undefined, claudeUsageFile: claudeUsageFile as string,
    claudeCredentialsFile: claudeCredentialsFile as string | undefined,
    radiusKeyFile: radiusKeyFile as string | undefined,
    openaiAuthFile: openaiAuthFile as string | undefined,
    pushSubject: pushSubject as string | undefined,
    teamSetupDir: teamSetupDir as string | undefined, teamAgentCap,
  };
}

/** The VAPID sub claim (push spec): the explicit pushSubject, or the first https: origin — never an email by default (the sub goes to Apple/Google). */
export function resolvePushSubject(cfg: Pick<Config, "pushSubject" | "allowedOrigins">): string | undefined {
  return cfg.pushSubject ?? cfg.allowedOrigins.find((o) => o.startsWith("https:"));
}

export function loadConfig(path: string, home?: string, exists?: (p: string) => boolean): Config {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { throw new Error(`config file ${path} cannot be read (create it in ~/.config/herdr-webui/)`); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error(`config file ${path} is not valid JSON`); } // the parser's message would quote the content
  return validateConfig(raw, home, exists);
}

/** Where the service itself listens, as it appears in a Host header: the loopback names and the configured bind address (not a wildcard). */
function ownNames(cfg: Config): string[] {
  const bracket = (h: string) => (h.includes(":") && !h.startsWith("[") ? `[${h}]` : h);
  const configured = cfg.host === "0.0.0.0" || cfg.host === "::" ? [] : [bracket(cfg.host)];
  return [...new Set(["127.0.0.1", "localhost", "[::1]", ...configured])];
}

/** What the HTTP layer accepts in Host and Origin headers: loopback and the bind address on our port, plus what the user configured (a reverse proxy's name). */
export function accessLists(cfg: Config): { allowedHosts: string[]; allowedOrigins: string[] } {
  const fromOrigins = cfg.allowedOrigins.map((o) => new URL(o).host);
  const own = ownNames(cfg);
  return {
    allowedHosts: [...new Set([...own.map((h) => `${h}:${cfg.port}`), ...cfg.allowedHosts, ...fromOrigins])],
    allowedOrigins: [...new Set([...own.map((h) => `http://${h}:${cfg.port}`), ...cfg.allowedOrigins])],
  };
}

/** Combinations that work but leave the login cookie without TLS: printed at startup, never an error. */
export function configWarnings(cfg: Config): string[] {
  if (cfg.cookieSecure) return [];
  const plainRemote = cfg.allowedOrigins.filter((o) => o.startsWith("http://") && !isLoopback(new URL(o).hostname.replace(/^\[|\]$/g, "")));
  const out: string[] = [];
  if (cfg.allowExternalBind) out.push(`cookieSecure is false while the service listens on ${cfg.host}: the login cookie travels without TLS`);
  if (plainRemote.length) out.push(`cookieSecure is false and allowedOrigins has plain http:// origins (${plainRemote.join(", ")}): the login cookie travels without TLS`);
  return out;
}
