// The `containers` config validator ([lc35] T1): one strict nested object under
// config.json's `containers` key. Unknown keys fail like every other config key; every
// path is absolute, normalised and passes the mount charset; the allowlist grammar allows
// exact hosts and `*.suffix` wildcards (>= 2 labels in the SUFFIX, never over a
// user-hosting zone or a public suffix, never an IP, never punycode); `allow` REPLACES
// the O3 defaults when present. The validator touches NO disk at all ([T3-fix]: the
// `exists` seam is gone - the pre-flight owns existence); the derived default paths are
// charset-checked only when enabled (a home with a space must not make `containers:
// {enabled:false}` a config error).
import { resolve } from "node:path";
import { MOUNT_PATH_RE } from "./sessionmodes.ts";

export interface AllowEntry {
  host: string;
  ports: number[];
  allowPrivate: boolean;
  proto: "tls" | "ssh";
}

export interface ContainersConfig {
  enabled: boolean;
  podmanBin: string;
  podmanHome?: string;
  image: string;
  roots: string[];
  limits: { memory: string; cpus: number; pids: number };
  maxSessions: number;
  /** [lc40] T3] the TEAM container limits (default 8g / 4 CPUs / 4096 pids), chosen by begin when the entry has `team`. */
  teamLimits: { memory: string; cpus: number; pids: number };
  /** [lc40] T3] the team container cap, integer 0..16 (0 = no team containers); > maxSessions is accepted (the smaller binds). */
  maxTeamSessions: number;
  credentials: {
    piAgentFrom: string;
    piInstallDir: string;
    nodeDir: string;
    claudeCli?: string; // [A3] the claude CLI as an ABSOLUTE FILE (the single ELF), mounted ro at /opt/hw/claude/claude
    bridgeDir: string; // [A3] the bridge package tree (bridge.sh populates <bridgeDir>/node_modules), mounted ro at /opt/hw/bridge/node_modules
    claudeTokenFile: string;
    keyDir: string;
  };
  signingAgentDir: string;
  allow: AllowEntry[];
}

/** The O3 defaults: the four public hosts the owner opted into. The owner's Gitea host is added by the OWNER's config at runtime (never committed). */
const entry = (host: string, ports: number[] = [443], allowPrivate = false, proto: "tls" | "ssh" = "tls"): AllowEntry => ({ host, ports, allowPrivate, proto });
export const DEFAULT_ALLOW: readonly AllowEntry[] = Object.freeze([
  entry("api.anthropic.com"),
  entry("ollama.com"),
  entry("github.com"),
  entry("ssh.github.com", [443], false, "ssh"),
]);

/** Two-label public suffixes: `*.co.uk` would hand out every UK site, so a wildcard over one is refused. */
export const PUBLIC_SUFFIXES: readonly string[] = Object.freeze([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au",
  "co.jp", "ne.jp", "or.jp", "co.nz", "co.in", "co.za", "com.br", "com.cn", "com.mx", "com.tr",
]);

/** Wildcards never cover a user-hosting zone or a public suffix: an agent must not reach a host someone ELSE controls. */
export const USER_HOSTING_ZONES: readonly string[] = Object.freeze([
  "amazonaws.com", "cloudfront.net", "workers.dev", "pages.dev", "vercel.app", "github.io",
  "githubusercontent.com", "ngrok.io", "ngrok-free.app", "herokuapp.com", "netlify.app",
  "azurewebsites.net", "web.app", "firebaseapp.com",
  // [T1-fix] widened: more user-hosting zones, and the WRITE-CAPABLE code hosts (an EXACT
  // entry inside a zone stays allowed: the owner's explicit choice)
  "googleapis.com", "appspot.com", "cloudfunctions.net", "run.app", "blob.core.windows.net",
  "windows.net", "azureedge.net", "r2.dev", "fly.dev", "onrender.com", "deno.dev",
  "glitch.me", "replit.dev", "trycloudflare.com", "loca.lt", "ngrok.app",
  "digitaloceanspaces.com", "gitlab.io", "surge.sh", "supabase.co",
  "github.com", "gitlab.com", "npmjs.org", "npmjs.com",
]);

const IMAGE_RE = /^[a-z0-9./:_@-]{1,128}$/;
const MEMORY_RE = /^\d{1,5}[mg]$/;
const memoryMiB = (m: string): number => {
  const n = Number(m.slice(0, -1));
  return m.endsWith("g") ? n * 1024 : n;
};

/** [lc40] T3] The ONE shared limits validator (`limits` and `teamLimits`): a strict
 *  {memory, cpus, pids} object, unknown keys refused, a partial shape fills the passed
 *  defaults. Pure: no disk. */
const validLimits = (key: "limits" | "teamLimits", raw: unknown, defaults: { memory: string; cpus: number; pids: number }): { memory: string; cpus: number; pids: number } => {
  if (raw === undefined) return defaults;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) fail(key, "must be an object");
  const l = raw as Record<string, unknown>;
  for (const k of Object.keys(l)) if (!["memory", "cpus", "pids"].includes(k)) fail(`${key}.${k}`, "unknown key");
  const memory = l.memory ?? defaults.memory;
  if (typeof memory !== "string" || !MEMORY_RE.test(memory)) fail(`${key}.memory`, 'must be like "2g" or "512m" (^[0-9]{1,5}[mg]$)');
  if (memoryMiB(memory) < 64 || memoryMiB(memory) > 256 * 1024) fail(`${key}.memory`, "must be from 64m to 256g");
  const cpus = l.cpus ?? defaults.cpus;
  if (typeof cpus !== "number" || !Number.isFinite(cpus) || cpus < 0.5 || cpus > 64) fail(`${key}.cpus`, "must be a number from 0.5 to 64");
  const pids = l.pids ?? defaults.pids;
  if (typeof pids !== "number" || !Number.isSafeInteger(pids) || pids < 64 || pids > 32768) fail(`${key}.pids`, "must be an integer from 64 to 32768");
  return { memory, cpus, pids };
};

/** [lc40] T6-FIX 3] The RAM warning: `t = min(maxSessions, maxTeamSessions)` team
 *  containers at teamLimits.memory plus `(maxSessions - t)` solo containers at
 *  limits.memory (the smaller binds, decision 9) against the host RAM - a pure WARNING,
 *  never a refusal. Logged once at assembly (audit container_team_ram_warning, fixed
 *  fields: none). */
export function teamRamWarning(cfg: ContainersConfig, totalMemBytes: number): string | undefined {
  const t = Math.min(cfg.maxSessions, cfg.maxTeamSessions);
  const bytes = t * memoryMiB(cfg.teamLimits.memory) * 1024 * 1024 + (cfg.maxSessions - t) * memoryMiB(cfg.limits.memory) * 1024 * 1024;
  if (bytes <= totalMemBytes) return undefined;
  return "the configured container memory (team + solo limits at maxSessions) may exceed the host RAM";
}
const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const NUMERIC_LABEL_RE = /^(\d+|0x[0-9a-f]+)$/; // 127.1, 0177.0.0.1, 0x7f.1, 1.123456, x.0x7fffffff: a TLD always contains a letter
const EXACT_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function fail(key: string, why: string): never {
  throw new Error(`config: containers.${key} ${why}`);
}

/** A path that may reach a --mount: absolute, normalised, in the charset. */
/** A path that may reach a --mount: absolute, normalised, in the shared mount charset. */
function mountPath(key: string, v: unknown): string {
  if (typeof v !== "string") fail(key, "must be a string path");
  const p = v as string;
  if (!MOUNT_PATH_RE.test(p)) fail(key, "must be an absolute path in the mount charset (no spaces, no colons)");
  if (resolve(p) !== p) fail(key, "must be normalised (no ../, no trailing slash)");
  return p;
}

const inHostingZone = (suffix: string): boolean =>
  USER_HOSTING_ZONES.some((z) => suffix === z || suffix.endsWith(`.${z}`));

/** [T12-fix M3] validate ONE allow entry outside the config flow (the proxy's standalone
 *  main runs each config.json entry through this): undefined = refused, never a default. */
export function validateAllowEntry(v: unknown): AllowEntry | undefined {
  try {
    return validEntry("allow", v);
  } catch {
    return undefined;
  }
}

/** One allowlist entry: an exact host or `*.suffix`; the wildcard suffix needs >= 2 labels. */
const validEntry = (key: string, v: unknown): AllowEntry => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(key, "must be a list of {host, ports?, allowPrivate?, proto?}");
  const r = v as Record<string, unknown>;
  const known = new Set(["host", "ports", "allowPrivate", "proto"]);
  for (const k of Object.keys(r)) if (!known.has(k)) fail(`${key}.${k}`, "unknown key");
  const host = r.host;
  if (typeof host !== "string") fail(`${key}.host`, "must be a string");
  const hostStr = host as string;
  let exact = false;
  if (IP_RE.test(hostStr)) fail(`${key}.host`, "must be a host name, never an IP literal");
  const labels = hostStr.split(".");
  if (labels[labels.length - 1]!.match(NUMERIC_LABEL_RE)) fail(`${key}.host`, "must be a host name, never an IP form (a TLD always contains a letter)");
  if (labels.some((l) => l.startsWith("-") || l.endsWith("-"))) fail(`${key}.host`, "a label may not start or end with a dash");
  if (labels.some((l) => l.length > 63)) fail(`${key}.host`, "a label is at most 63 chars");
  if (hostStr.length > 253) fail(`${key}.host`, "is at most 253 chars");
  if (hostStr.startsWith("*.")) {
    const suffix = hostStr.slice(2);
    if (!EXACT_HOST_RE.test(suffix) || suffix.split(".").length < 2) fail(`${key}.host`, "a wildcard needs >= 2 labels in the suffix");
    if (inHostingZone(suffix)) fail(`${key}.host`, "a wildcard may not cover a user-hosting zone or a public suffix");
    if (PUBLIC_SUFFIXES.includes(suffix)) fail(`${key}.host`, "a wildcard may not cover a public suffix");
  } else {
    if (!EXACT_HOST_RE.test(hostStr)) fail(`${key}.host`, "must be a lowercase host name with at least one dot, or *.suffix");
    exact = true;
  }
  if (hostStr.split(".").some((l) => l.startsWith("xn--"))) fail(`${key}.host`, "punycode/IDN is not accepted");
  let ports: number[] = [443];
  if (r.ports !== undefined) {
    const given = r.ports;
    if (!Array.isArray(given)) fail(`${key}.ports`, "must be a list of integers 1..65535");
    if (given.length === 0 || given.length > 16 || !given.every((p) => typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 65535)) {
      fail(`${key}.ports`, "must be a list of 1..16 integers 1..65535");
    }
    ports = [...new Set(given.map((p) => p as number))]; // deduped
  }
  let allowPrivate = false;
  if (r.allowPrivate !== undefined) {
    const givenPriv = r.allowPrivate;
    if (typeof givenPriv !== "boolean") fail(`${key}.allowPrivate`, "must be true or false");
    if (!exact) fail(`${key}.allowPrivate`, "is only allowed on an exact host");
    if (r.ports === undefined) fail(`${key}.allowPrivate`, "needs explicit ports");
    allowPrivate = givenPriv;
  }
  let proto: "tls" | "ssh" = "tls";
  if (r.proto !== undefined) {
    if (r.proto !== "tls" && r.proto !== "ssh") fail(`${key}.proto`, "must be tls or ssh");
    proto = r.proto;
  }
  if (proto === "ssh" && r.ports === undefined) fail(`${key}.ports`, "proto ssh needs explicit ports");
  return { host: hostStr, ports, allowPrivate, proto };
};

/** Validate the `containers` object. undefined when the key is absent; throws like the other config keys. */
export function validateContainers(raw: unknown, home: string): ContainersConfig | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("config: containers must be an object");
  const r = raw as Record<string, unknown>;
  const known = new Set(["enabled", "podmanBin", "podmanHome", "image", "roots", "limits", "teamLimits", "maxSessions", "maxTeamSessions", "credentials", "signingAgentDir", "allow"]);
  for (const k of Object.keys(r)) if (!known.has(k)) fail(k, "unknown key");

  const enabled = r.enabled ?? false;
  if (typeof enabled !== "boolean") fail("enabled", "must be true or false");

  const podmanBin = mountPath("podmanBin", r.podmanBin ?? "/usr/bin/podman");
  let podmanHome: string | undefined;
  if (r.podmanHome !== undefined) podmanHome = mountPath("podmanHome", r.podmanHome);

  const image = r.image ?? "localhost/herdr-webui-agent";
  if (typeof image !== "string" || !IMAGE_RE.test(image)) fail("image", "must match ^[a-z0-9./:_@-]{1,128}$");

  let roots: string[] = [];
  if (r.roots !== undefined) {
    if (!Array.isArray(r.roots) || r.roots.length > 10) fail("roots", "must be a list of at most 10 absolute paths");
    roots = r.roots.map((x) => {
      const p = mountPath("roots", x);
      // path boundary, both directions: /home is refused when home is /home/u and vice versa
      if (p === home || home.startsWith(`${p}/`)) fail("roots", `may not equal or contain ${home}`); // equals or CONTAINS; a root INSIDE home (e.g. /home/u/dev) is legitimate
      return p;
    });
  }

  const limits = validLimits("limits", r.limits, { memory: "2g", cpus: 2, pids: 4096 });

  const maxSessions = r.maxSessions ?? 2;
  if (typeof maxSessions !== "number" || !Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 16) fail("maxSessions", "must be an integer from 1 to 16");

  // [lc40] T3] the TEAM limits (one shared validator) and the team container cap
  const teamLimits = validLimits("teamLimits", r.teamLimits, { memory: "8g", cpus: 4, pids: 4096 });
  const maxTeamSessions = r.maxTeamSessions ?? 1;
  if (typeof maxTeamSessions !== "number" || !Number.isSafeInteger(maxTeamSessions) || maxTeamSessions < 0 || maxTeamSessions > 16) fail("maxTeamSessions", "must be an integer from 0 to 16"); // 0 = no team containers; > maxSessions accepted (the smaller binds)

  const credsRaw = r.credentials ?? {};
  if (typeof credsRaw !== "object" || credsRaw === null || Array.isArray(credsRaw)) fail("credentials", "must be an object");
  const cr = credsRaw as Record<string, unknown>;
  for (const k of Object.keys(cr)) if (!["piAgentFrom", "piInstallDir", "nodeDir", "claudeCli", "bridgeDir", "claudeTokenFile", "keyDir"].includes(k)) fail(`credentials.${k}`, "unknown key");
  // the derived defaults are charset-checked only when the feature is ON: a home with a
  // space or an odd shape must not turn `{enabled:false}` into a config error
  const checkCreds = enabled || r.credentials !== undefined || r.signingAgentDir !== undefined;
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  const credentials: ContainersConfig["credentials"] = {
    piAgentFrom: str(cr.piAgentFrom) ?? `${home}/.pi/agent`,
    piInstallDir: str(cr.piInstallDir) ?? `${home}/.pi/agent/install`,
    nodeDir: str(cr.nodeDir) ?? `${home}/.local/share/pi-node`,
    bridgeDir: str(cr.bridgeDir) ?? `${home}/.local/share/herdr-webui/container-assets/bridge`, // validated below under checkCreds
    claudeTokenFile: str(cr.claudeTokenFile) ?? `${home}/.config/herdr-webui/container-claude-token`,
    keyDir: str(cr.keyDir) ?? `${home}/.config/herdr-webui/container-keys`,
  };
  if (checkCreds) {
    credentials.piAgentFrom = mountPath("credentials.piAgentFrom", credentials.piAgentFrom);
    credentials.piInstallDir = mountPath("credentials.piInstallDir", credentials.piInstallDir);
    credentials.nodeDir = mountPath("credentials.nodeDir", credentials.nodeDir);
    credentials.bridgeDir = mountPath("credentials.bridgeDir", credentials.bridgeDir);
    credentials.claudeTokenFile = mountPath("credentials.claudeTokenFile", credentials.claudeTokenFile);
    credentials.keyDir = mountPath("credentials.keyDir", credentials.keyDir);
  }
  if (cr.claudeCli !== undefined) credentials.claudeCli = mountPath("credentials.claudeCli", cr.claudeCli); // an absolute FILE path: the single ELF

  const signingAgentDir = checkCreds
    ? mountPath("signingAgentDir", str(r.signingAgentDir) ?? `${home}/.local/share/herdr-webui/signing-agent`)
    : (str(r.signingAgentDir) ?? `${home}/.local/share/herdr-webui/signing-agent`);

  let allow: AllowEntry[] = DEFAULT_ALLOW.map((e) => ({ ...e, ports: [...e.ports] }));
  if (r.allow !== undefined) {
    if (!Array.isArray(r.allow) || r.allow.length > 64) fail("allow", "must be a list of at most 64 entries (it REPLACES the defaults)");
    allow = r.allow.map((e, i) => validEntry(`allow[${i}]`, e));
  }

  return { enabled, podmanBin, ...(podmanHome !== undefined ? { podmanHome } : {}), image, roots, limits, teamLimits, maxSessions, maxTeamSessions, credentials, signingAgentDir, allow };
}
