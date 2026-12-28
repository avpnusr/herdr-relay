// [lc41] The command-line vocabulary + the strict --answers schema (decision 9). The
// `why` of a refusal names the KEY, never the value; every unknown option/id/token is a
// usage error; --prev-commit/--pulled are DOOR-INTERNAL flags accepted on `update` only
// (the door execs the wizard with them; a user never types them).
import type { Answers, SetupFs } from "./types.ts";

export interface Flags {
  command: "install" | "update" | "status" | "adopt" | "web" | "wizard-check" | "wizard-plan" | "wizard-apply" | "wizard-fix";
  /** [w99197bf0-b3a] wizard-* only: the private request file (absolute path, 0600). */
  request?: string;
  /** [w99197bf0-b2] web only: bind 127.0.0.1 only / set the https origin. */
  webLocal?: boolean;
  webOrigin?: string;
  yes: boolean;
  features: ReadonlyArray<"core" | "origin" | "quota" | "ideas" | "ollama" | "claude" | "team" | "containers"> | undefined;
  noFeatures: boolean;
  acceptRisk: ReadonlyArray<"containers" | "claude" | "signing-key" | "linger" | "lan-bind" | "ollama-create">;
  /** [secrev o4] update-only: accept a rotated login token (the check stays loud, the
   *  flag refreshes the stored tokenFp and says so in the report). */
  acceptTokenChange?: boolean;
  /** [secrev P1] update-only: an EXPLICIT user act - re-pin the remote to the CURRENT
   *  remote.origin.url after checking it (a changed url alone never re-pins). */
  repinRemote?: boolean;
  answersFile?: string;
  dryRun: boolean;
  noStart: boolean;
  noRestart: boolean;
  pull: "ask" | "yes" | "no";
  force: boolean;
  tokenFile?: string;
  prevCommit?: string;
  pulled: boolean;
  help: boolean;
}

export type ParseResult = { ok: true; flags: Flags } | { ok: false; usage: string };

const COMMANDS = ["install", "update", "status", "adopt", "web", "wizard-check", "wizard-plan", "wizard-apply", "wizard-fix"] as const;
const WIZARD_COMMANDS = ["wizard-check", "wizard-plan", "wizard-apply", "wizard-fix"] as const;
const WIZARD_CMD_RE = /^\/[A-Za-z0-9._/+-]+$/;
export const CONSENT_TOKENS = ["containers", "claude", "signing-key", "linger", "lan-bind", "ollama-create"] as const;
const SHA_RE = /^[0-9a-f]{40}$/;
const ANSWERS_MAX = 64 * 1024;

const usageOf = (why: string): string => `usage error: ${why} (see --help)`;

const isOneOf = <T extends string>(list: readonly T[], v: string): v is T => (list as readonly string[]).includes(v);

export function parseArgs(argv: readonly string[]): ParseResult {
  let command: Flags["command"] | undefined;
  let yes = false;
  let features: Flags["features"] | undefined;
  let noFeatures = false;
  let acceptRisk: Flags["acceptRisk"] = [];
  let acceptTokenChange: boolean | undefined;
  let repinRemote: boolean | undefined;
  let answersFile: string | undefined;
  let dryRun = false;
  let noStart = false;
  let noRestart = false;
  let pull: Flags["pull"] = "ask";
  let pullYes = false;
  let pullNo = false;
  let force = false;
  let tokenFile: string | undefined;
  let prevCommit: string | undefined;
  let pulled = false;
  let webLocal = false;
  let webOrigin: string | undefined;
  let request: string | undefined;
  let help = false;
  const seen = new Set<string>();
  const take = (i: number, name: string): string | undefined => {
    const v = argv[i];
    if (v === undefined) return undefined;
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) {
      if (command !== undefined) return { ok: false, usage: usageOf(`unexpected argument "${a}"`) };
      if (!isOneOf(COMMANDS, a)) return { ok: false, usage: usageOf(`unknown command "${a}" (install|update|status|adopt|web)`) };
      command = a;
      continue;
    }
    // [review 8] --accept-risk is documented REPEATABLE: the lists merge; every other
    // flag stays single
    if (seen.has(a) && a !== "--help" && a !== "--accept-risk") return { ok: false, usage: usageOf(`repeated flag ${a}`) };
    seen.add(a);
    switch (a) {
      case "--help": help = true; break;
      case "--local": webLocal = true; break;
      case "--yes": yes = true; break;
      case "--no-features": noFeatures = true; break;
      case "--dry-run": dryRun = true; break;
      case "--no-start": noStart = true; break;
      case "--no-restart": noRestart = true; break;
      case "--pull": pull = "yes"; pullYes = true; break;
      case "--no-pull": pull = "no"; pullNo = true; break;
      case "--force": force = true; break;
      case "--accept-token-change":
        acceptTokenChange = true;
        break;
      case "--repin-remote":
        repinRemote = true;
        break;
      case "--pulled": // door-internal: the door already ran the pull phase
        pulled = true;
        break;
      case "--features":
      case "--accept-risk":
      case "--answers":
      case "--token-file":
      case "--prev-commit":
      case "--origin":
      case "--request": {
        const v = take(i + 1, a);
        if (v === undefined) return { ok: false, usage: usageOf(`${a} needs a value`) };
        i += 1;
        if (a === "--features") {
          const list = v.split(",").filter((x) => x !== "");
          if (list.length === 0) return { ok: false, usage: usageOf("--features needs at least one feature id") };
          for (const f of list) if (!isOneOf(FEATURE_IDS, f)) return { ok: false, usage: usageOf(`unknown feature id "${f}"`) };
          features = list as typeof features;
        } else if (a === "--accept-risk") {
          const list = v.split(",").filter((x) => x !== "");
          for (const t of list) if (!isOneOf(CONSENT_TOKENS, t)) return { ok: false, usage: usageOf(`unknown consent token "${t}"`) };
          acceptRisk = [...acceptRisk, ...list] as Flags["acceptRisk"];
        } else if (a === "--answers") {
          answersFile = v;
        } else if (a === "--origin") {
          if (!/^https:\/\/[A-Za-z0-9._-]+(?::[0-9]{1,5})?$/.test(v)) return { ok: false, usage: usageOf("--origin must be an https:// origin without a trailing slash or path") };
          webOrigin = v;
        } else if (a === "--request") {
          if (!WIZARD_CMD_RE.test(v)) return { ok: false, usage: usageOf("--request must be an ABSOLUTE path") };
          request = v;
        } else if (a === "--token-file") {
          if (!v.startsWith("/")) return { ok: false, usage: usageOf("--token-file must be an ABSOLUTE path") };
          tokenFile = v;
        } else {
          if (v !== "none" && !SHA_RE.test(v)) return { ok: false, usage: usageOf("--prev-commit must be a 40-hex sha or \"none\"") };
          prevCommit = v;
        }
        break;
      }
      default:
        return { ok: false, usage: usageOf(`unknown option ${a}`) };
    }
  }
  const cmd: Flags["command"] = command ?? "install";
  // [review 8] the update-only flags are checked AFTER the loop: a flag BEFORE the
  // command word is refused exactly like one after it
  if (cmd !== "update") {
    if (pullYes || pullNo) return { ok: false, usage: usageOf("--pull/--no-pull exist on update only") };
    if (force) return { ok: false, usage: usageOf("--force exists on update only") };
    if (repinRemote) return { ok: false, usage: usageOf("--repin-remote exists on update only") };
    if (acceptTokenChange) return { ok: false, usage: usageOf("--accept-token-change exists on update only") };
    if (pulled) return { ok: false, usage: usageOf("--pulled exists on update only") };
    if (prevCommit !== undefined) return { ok: false, usage: usageOf("--prev-commit exists on update only (door-internal)") };
  }
  if (cmd === "update") {
    if (features !== undefined) return { ok: false, usage: usageOf("--features is not valid on update (the installed set is updated)") };
    if (noFeatures) return { ok: false, usage: usageOf("--no-features is not valid on update") };
  } else if (cmd !== "web") {
    if (features !== undefined && noFeatures) return { ok: false, usage: usageOf("--features and --no-features are mutually exclusive") };
    if (yes && features === undefined && !noFeatures) return { ok: false, usage: usageOf("--yes needs --features <ids> or --no-features (which features?)") };
  }
  if (pullYes && pullNo) return { ok: false, usage: usageOf("--pull and --no-pull are mutually exclusive") };
  if (cmd !== "web") {
    if (webLocal) return { ok: false, usage: usageOf("--local exists on web only") };
    if (webOrigin !== undefined) return { ok: false, usage: usageOf("--origin exists on web only") };
  } else {
    if (webLocal && webOrigin !== undefined) return { ok: false, usage: usageOf("--local and --origin are mutually exclusive") };
    if (yes || features !== undefined || noFeatures || dryRun || noStart || noRestart || pullYes || pullNo || force || acceptTokenChange || repinRemote || pulled || prevCommit !== undefined || answersFile !== undefined || tokenFile !== undefined || acceptRisk.length > 0) {
      return { ok: false, usage: usageOf("web takes only --local or --origin (see --help)") };
    }
  }
  if (tokenFile !== undefined && !yes) return { ok: false, usage: usageOf("--token-file needs --yes (the token is never printed on a TTY-less run otherwise)") };
  if (isOneOf(WIZARD_COMMANDS, cmd)) {
    if (request === undefined) return { ok: false, usage: usageOf(`${cmd} needs --request <file>`) };
    if (yes || features !== undefined || noFeatures || acceptRisk.length > 0 || acceptTokenChange || repinRemote || answersFile !== undefined || dryRun || noStart || noRestart || pullYes || pullNo || force || tokenFile !== undefined || prevCommit !== undefined || pulled || webLocal || webOrigin !== undefined) {
      return { ok: false, usage: usageOf(`${cmd} takes only --request <file>`) };
    }
  } else if (request !== undefined) {
    return { ok: false, usage: usageOf("--request exists on wizard-* only") };
  }
  return { ok: true, flags: { command: cmd, yes, features, noFeatures, acceptRisk, ...(acceptTokenChange ? { acceptTokenChange } : {}), ...(repinRemote ? { repinRemote } : {}), ...(answersFile !== undefined ? { answersFile } : {}), dryRun, noStart, noRestart, pull, force, ...(tokenFile !== undefined ? { tokenFile } : {}), ...(prevCommit !== undefined ? { prevCommit } : {}), pulled, help, ...(webLocal ? { webLocal } : {}), ...(webOrigin !== undefined ? { webOrigin } : {}), ...(request !== undefined ? { request } : {}) } };
}

// FEATURE_IDS lives in types.ts; the arg parser needs the ids for its messages
import { FEATURE_IDS } from "./types.ts";

// --- the strict --answers schema (decision 9) --------------------------------------------------------

const bad = (why: string): { ok: false; why: string } => ({ ok: false, why });

/** [secrev n2] The ONE mapping from the --answers schema keys to the QUESTION ids the
 *  features ask. Every schema key that corresponds to a question is listed here; the
 *  contract row iterates the schema and asserts each key reaches a question. */
export const ANSWER_KEYS: Readonly<Record<string, string>> = Object.freeze({
  herdrBin: "herdrBin",
  port: "port",
  enable: "core.enable",
  start: "core.enable",
  linger: "core.linger",
  sessionPath: "core.writeSessionPath",
  signing: "containers.signing",
  "origin.url": "origin.url",
  "origin.proxy": "origin.proxy",
  "origin.host": "origin.host",
  "origin.pushSubject": "origin.pushSubject",
  "ollama.mode": "ollama.mode",
  "ollama.path": "ollama.path",
  "claude.enable": "claude.enable",
  "claude.path": "claude.path",
  "containers.enable": "containers.enable",
  "containers.roots": "containers.roots",
  "containers.image": "containers.image",
  "containers.signing": "containers.signing",
  "containers.gitHost": "containers.gitHost",
  "containers.gitHostPort": "containers.gitHostPort",
  "containers.gitHostPrivate": "containers.gitHostPrivate",
});

const PATH_RE = /^\/[A-Za-z0-9._/+-]*$/; // absolute, the installers' charset
const URL_RE = /^https:\/\/[A-Za-z0-9._-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._/-]*)?$/;

const checkKeys = (o: Record<string, unknown>, allowed: readonly string[], where: string): string | undefined => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) return `${where}.${k}`;
  return undefined;
};

const strOrU = (v: unknown): v is string | undefined => v === undefined || typeof v === "string";

export function parseAnswers(text: string): { ok: true; answers: Answers } | { ok: false; why: string } {
  if (text.length > ANSWERS_MAX) return bad("answers: over 64 KiB");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad("answers: not valid JSON"); }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("answers: not an object");
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return bad("answers.v: must be 1");
  const unknown = checkKeys(r, ["v", "herdrBin", "port", "enable", "start", "linger", "sessionPath", "signing", "origin", "ollama", "claude", "containers"], "answers");
  if (unknown !== undefined) return bad(`${unknown}: unknown key`);
  const out: Answers = {};
  if (r.herdrBin !== undefined) {
    if (typeof r.herdrBin !== "string" || !PATH_RE.test(r.herdrBin)) return bad("answers.herdrBin: must be an absolute path in the installers' charset");
    out.herdrBin = r.herdrBin;
  }
  if (r.port !== undefined) {
    if (typeof r.port !== "number" || !Number.isSafeInteger(r.port) || r.port < 1 || r.port > 65535) return bad("answers.port: must be an integer 1..65535");
    out.port = r.port;
  }
  if (r.signing !== undefined) {
    if (typeof r.signing !== "boolean") return bad("answers.signing: must be true or false");
    out["containers.signing"] = r.signing;
  }
  for (const k of ["enable", "start", "linger", "sessionPath"] as const) {
    if (r[k] !== undefined) {
      if (typeof r[k] !== "boolean") return bad(`answers.${k}: must be true or false`);
      // [secrev o2] EVERYTHING goes through ANSWER_KEYS: the schema short forms map to
      // the REAL question ids (sessionPath -> core.writeSessionPath, start -> core.enable)
      out[ANSWER_KEYS[k]] = r[k];
    }
  }
  if (r.origin !== undefined) {
    if (typeof r.origin !== "object" || r.origin === null || Array.isArray(r.origin)) return bad("answers.origin: must be an object");
    const o = r.origin as Record<string, unknown>;
    const u = checkKeys(o, ["url", "proxy", "host", "pushSubject"], "answers.origin");
    if (u !== undefined) return bad(`${u}: unknown key`);
    if (typeof o.url !== "string" || !URL_RE.test(o.url) || o.url.endsWith("/")) return bad("answers.origin.url: must be an https:// origin without a trailing slash");
    if (o.proxy !== "same-host" && o.proxy !== "other-machine") return bad("answers.origin.proxy: must be \"same-host\" or \"other-machine\"");
    if (!strOrU(o.host) || (o.host !== undefined && !/^[A-Za-z0-9.-]+$/.test(o.host))) return bad("answers.origin.host: must be a host name");
    if (!strOrU(o.pushSubject)) return bad("answers.origin.pushSubject: must be a string");
    out.origin = o;
    // [secrev n2] the grouped schema object is flattened onto the QUESTION ids through
    // the ONE mapping table (the questions are flat; the schema is grouped)
    out["origin.url"] = o.url;
    out["origin.proxy"] = o.proxy;
    if (o.host !== undefined) out["origin.host"] = o.host;
    if (o.pushSubject !== undefined) out["origin.pushSubject"] = o.pushSubject;
  }
  if (r.ollama !== undefined) {
    if (typeof r.ollama !== "object" || r.ollama === null || Array.isArray(r.ollama)) return bad("answers.ollama: must be an object");
    const o = r.ollama as Record<string, unknown>;
    const u = checkKeys(o, ["mode", "path"], "answers.ollama");
    if (u !== undefined) return bad(`${u}: unknown key`);
    if (o.mode !== "existing" && o.mode !== "create-from-pi") return bad("answers.ollama.mode: must be \"existing\" or \"create-from-pi\"");
    if (!strOrU(o.path) || (o.path !== undefined && !PATH_RE.test(o.path))) return bad("answers.ollama.path: must be an absolute path");
    if (o.mode === "existing" && o.path === undefined) return bad("answers.ollama.path: required for mode \"existing\"");
    out.ollama = o;
    out["ollama.mode"] = o.mode;
    if (o.path !== undefined) out["ollama.path"] = o.path;
  }
  if (r.claude !== undefined) {
    if (typeof r.claude !== "object" || r.claude === null || Array.isArray(r.claude)) return bad("answers.claude: must be an object");
    const o = r.claude as Record<string, unknown>;
    const u = checkKeys(o, ["path"], "answers.claude");
    if (u !== undefined) return bad(`${u}: unknown key`);
    if (typeof o.path !== "string" || !PATH_RE.test(o.path)) return bad("answers.claude.path: must be an absolute path");
    out.claude = o;
    out["claude.path"] = o.path;
    // [wizard bug 3] the presence of the schema object ARMS the confirm under --yes
    // (selection + token = consent); a scripted run can also answer claude.enable itself
    out["claude.enable"] = true;
  }
  if (r.containers !== undefined) {
    if (typeof r.containers !== "object" || r.containers === null || Array.isArray(r.containers)) return bad("answers.containers: must be an object");
    const o = r.containers as Record<string, unknown>;
    const u = checkKeys(o, ["roots", "image", "gitHost"], "answers.containers");
    if (u !== undefined) return bad(`${u}: unknown key`);
    if (!Array.isArray(o.roots) || o.roots.some((x) => typeof x !== "string" || !PATH_RE.test(x)) || o.roots.length === 0) return bad("answers.containers.roots: must be a non-empty list of absolute paths");
    if (o.gitHost !== undefined) {
      if (typeof o.gitHost !== "object" || o.gitHost === null || Array.isArray(o.gitHost)) return bad("answers.containers.gitHost: must be an object");
      const g = o.gitHost as Record<string, unknown>;
      const gu = checkKeys(g, ["host", "port", "allowPrivate"], "answers.containers.gitHost");
      if (gu !== undefined) return bad(`${gu}: unknown key`);
      if (typeof g.host !== "string" || !/^[A-Za-z0-9.-]+$/.test(g.host)) return bad("answers.containers.gitHost.host: must be a host name");
      if (g.port !== undefined && (typeof g.port !== "number" || !Number.isSafeInteger(g.port) || g.port < 1 || g.port > 65535)) return bad("answers.containers.gitHost.port: must be an integer 1..65535");
      if (g.allowPrivate !== undefined && typeof g.allowPrivate !== "boolean") return bad("answers.containers.gitHost.allowPrivate: must be true or false");
    }
    out.containers = o;
    out["containers.roots"] = o.roots;
    out["containers.enable"] = true; // [wizard bug 3] the object's presence arms the confirm
    // [live check B7] the image tag, validated like containersconfig's IMAGE_RE
    if (o.image !== undefined) {
      if (typeof o.image !== "string" || !/^[a-z0-9./:_@-]{1,128}$/.test(o.image)) return bad("answers.containers.image: must match ^[a-z0-9./:_@-]{1,128}$");
      out["containers.image"] = o.image;
    }
    if (o.gitHost !== undefined) {
      const gh = o.gitHost as { host: string; port?: number; allowPrivate?: boolean };
      out["containers.gitHost"] = gh.host;
      if (gh.port !== undefined) out["containers.gitHostPort"] = gh.port;
      if (gh.allowPrivate !== undefined) out["containers.gitHostPrivate"] = gh.allowPrivate;
    }
  }
  return { ok: true, answers: out };
}

/** Reads the --answers FILE: a regular file of our uid, <= 64 KiB, then parseAnswers.
 *  A symlink, a foreign-uid file, a directory or a missing file refuses. */
export async function readAnswersFile(fs: SetupFs, path: string, uid: number): Promise<{ ok: true; answers: Answers } | { ok: false; why: string }> {
  // [secrev m12] the fd-based read (O_NOFOLLOW|O_NONBLOCK + fstat): a FIFO swapped in
  // refuses instead of hanging, a symlink refuses, a foreign-uid file refuses
  const rd = await fs.fdRead(path, { uid, max: ANSWERS_MAX }).catch(() => undefined);
  if (rd === undefined) return bad("answers file: unreadable");
  if (!rd.ok) {
    if (rd.why === "missing") return bad("answers file: not found");
    return bad(`answers file: ${rd.why === "symlink" ? "not a regular file" : rd.why === "foreign" ? "not owned by this user" : rd.why === "large" ? "over 64 KiB" : "not a regular file"}`);
  }
  return parseAnswers(rd.text);
}
