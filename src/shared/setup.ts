// [w99197bf0-b1] Web first-run setup wizard: the shared contract of the three parts
// (service, engine, page). The gate HTTP bodies, the ws `setup.*` messages and answers,
// the draft/job/request files, the check/plan/provider views and the fixed installable
// table. Import-free (bundled for the browser like shared/containers.ts).
//
// Every parser is strict: exact keys (unknown keys refuse), closed enums, bounded arrays,
// bounded UTF-16 strings and a raw byte limit; `undefined` = refuse, no parser throws.
// Consent tokens, setup codes and login tokens have their own messages (and the draft
// refuses them: a draft stores choices and paths only).
// The server tables stay in src/server/setup/{types,args}.ts; setup.test.ts pins the
// duplicated FEATURE_IDS / CONSENT_TOKENS lists against them.

// --- bounds ---------------------------------------------------------------------------------

export const SETUP_VERSION = 1;

export const SETUP_HTTP_MAX_BYTES = 4 * 1024;
export const SETUP_DRAFT_MAX_BYTES = 64 * 1024;
export const SETUP_ANSWERS_MAX_BYTES = 64 * 1024;
export const SETUP_JOB_MAX_BYTES = 64 * 1024;
export const SETUP_REQUEST_MAX_BYTES = 64 * 1024;
export const SETUP_CLIENT_MAX_BYTES = 128 * 1024;
export const SETUP_SERVER_MAX_BYTES = 256 * 1024;
export const SETUP_STATE_MAX_BYTES = 64 * 1024;
export const SETUP_CHECK_MAX_BYTES = 128 * 1024;
export const SETUP_PLAN_MAX_BYTES = 256 * 1024;
export const SETUP_AUTH_MAX_BYTES = 32 * 1024;
export const SETUP_TEST_MAX_BYTES = 4 * 1024;
export const SETUP_JOB_ANSWER_MAX_BYTES = SETUP_JOB_MAX_BYTES + 4 * 1024;

export const SETUP_TEXT_MAX = 2000;
export const SETUP_LABEL_MAX = 200;
export const SETUP_NAME_MAX = 80;
export const SETUP_COMMAND_MAX = 2000;
export const SETUP_HREF_MAX = 500;
export const SETUP_PATH_MAX = 512;
export const SETUP_URL_MAX = 500;
export const SETUP_HOST_MAX = 253;
export const SETUP_LANE_MAX = 200;
export const SETUP_PERSONA_RE = /^[a-z][a-z0-9-]{0,39}$/;
export const SETUP_TAB_MAX = 40;

export const SETUP_STEP_MAX = 8;
export const SETUP_REV_MAX = 1_000_000_000;
export const SETUP_CHECK_ITEMS_MAX = 200;
export const SETUP_PLAN_STEPS_MAX = 200;
export const SETUP_PLAN_CONFIG_MAX = 200;
export const SETUP_PLAN_CONSENTS_MAX = 6;
export const SETUP_PLAN_DROPPED_MAX = 8;
export const SETUP_JOB_STEPS_MAX = 200;
export const SETUP_REPORT_ITEMS_MAX = 100;
export const SETUP_REPORT_FAILED_MAX = 50;
export const SETUP_PROVIDERS_MAX = 32;
export const SETUP_PROVIDER_MODELS_MAX = 64;
export const SETUP_AUTH_PROVIDERS_MAX = 32;
export const SETUP_PATHS_MAX = 32;
export const SETUP_ROLES_MAX = 16;
export const SETUP_MODELS_MAX = 17; // 16 roles + the lead
export const SETUP_CONSENTS_MAX = 6;
export const SETUP_FEATURES_MAX = 8;
export const SETUP_PERM_INDEX_MAX = 31;
export const SETUP_TEST_MS_MAX = 600_000; // the 60 s test call bound + margin
export const SETUP_CODE_INPUT_MAX = 64;
/** [w99197bf0-b3a] Max plain-text reason on setup.error (no raw command output). */
export const SETUP_ERROR_WHY_MAX = 200;

// --- closed sets and patterns ---------------------------------------------------------------

/** The eight wizard steps ("Step 3 of 8"). */
export const SETUP_STEPS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** [w99197bf0-b3a] The check item ids the page relies on (fixed names; the engine emits them). */
export const SETUP_CHECK_IDS = Object.freeze({
  pi: "pi",
  herdrIntegrationPi: "herdr-integration-pi",
  herdrVersion: "herdr-version",
  piIntercom: "pi-intercom",
  piClaudeBridge: "pi-claude-bridge",
  piOllamaCloud: "pi-ollama-cloud",
  systemd: "systemd",
  xdg: "xdg",
  homeDir: "home-dir",
  homePath: "home-path",
  configDir: "config-dir",
  dataDir: "data-dir",
} as const);
/** The step 1 checks that block Next (only systemd and HOME/XDG problems). */
export const SETUP_BLOCKING_CHECK_IDS = [
  SETUP_CHECK_IDS.systemd, SETUP_CHECK_IDS.xdg, SETUP_CHECK_IDS.homeDir, SETUP_CHECK_IDS.homePath,
  SETUP_CHECK_IDS.configDir, SETUP_CHECK_IDS.dataDir,
] as const;
/** [w99197bf0-b3a] The step numbers where a check is changed (1 system, 2 herdr/pi/port/folders, 3 network, 4 packages). */
export const SETUP_CHECK_STEPS = Object.freeze({ system: 1, herdr: 2, network: 3, packages: 4 } as const);

/** [w99197bf0-b3a] The optional plan scope: "herdr" = only herdr path and tool folders (step 2 "Save and check");
 *  "secure" = only cookieSecure:true (B5 step 8 "Finish securing" first small apply; logins are B4's job). */
export const SETUP_PLAN_SCOPES = ["herdr", "secure"] as const;
export type SetupPlanScope = (typeof SETUP_PLAN_SCOPES)[number];

/** The feature catalogue (equals FEATURE_IDS of src/server/setup/types.ts; pinned by test). */
export const SETUP_FEATURES = ["core", "origin", "quota", "ideas", "ollama", "claude", "team", "containers"] as const;
export type SetupFeatureId = (typeof SETUP_FEATURES)[number];

/** The consent tokens (equals CONSENT_TOKENS of src/server/setup/args.ts; pinned by test). */
export const SETUP_CONSENTS = ["containers", "claude", "signing-key", "linger", "lan-bind", "ollama-create"] as const;
export type SetupConsent = (typeof SETUP_CONSENTS)[number];

export const SETUP_ACCESS_MODES = ["local", "tailscale", "same-host", "other-machine"] as const;
export type SetupAccessMode = (typeof SETUP_ACCESS_MODES)[number];

/** The `origin.proxy` question values (parseAnswers schema). */
export const SETUP_ORIGIN_PROXIES = ["same-host", "other-machine"] as const;
export type SetupOriginProxy = (typeof SETUP_ORIGIN_PROXIES)[number];

export const SETUP_TEAM_PRESETS = ["small", "medium", "full", "pair", "custom"] as const; // [lc130-c] pair: lead + read-only reviewer
export type SetupTeamPreset = (typeof SETUP_TEAM_PRESETS)[number];

export const SETUP_TEAM_RUNS = ["host", "container"] as const;
export type SetupTeamRun = (typeof SETUP_TEAM_RUNS)[number];

export const SETUP_OLLAMA_MODES = ["existing", "create-from-pi"] as const;
export type SetupOllamaMode = (typeof SETUP_OLLAMA_MODES)[number];

/** Member/team thinking levels (members.ts MEMBER_THINKING). */
export const SETUP_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export type SetupThinking = (typeof SETUP_THINKING)[number];

/** The short fixed provider list (P0): built-ins use pi auth check; extensions come from models.list (P2). */
export const SETUP_BUILTIN_PROVIDERS = ["anthropic", "openai-codex", "openai"] as const;
export const SETUP_EXTENSION_PROVIDERS = ["claude-bridge", "ollama-cloud"] as const;

/** The setup code: 20 RFC 4648 base32 characters (100 bits), shown as four groups of five. */
export const SETUP_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const SETUP_CODE_LEN = 20;
export const SETUP_CODE_GROUP = 5;
export const SETUP_CODE_RE = /^[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}$/;
/** The login/claim token: base64url of 32 random bytes (same shape as newToken in auth.ts). */
export const SETUP_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** parseAnswers' PATH_RE: absolute, the installers' charset (no ":", ";", "$" or space). */
export const SETUP_PATH_RE = /^\/[A-Za-z0-9._/+-]*$/;
/** parseAnswers' URL_RE: https origin without a trailing slash. */
export const SETUP_HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9._-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._/-]*)?$/;
/** parseAnswers' origin.host rule (a host name or an address). */
export const SETUP_HOST_RE = /^[A-Za-z0-9.-]+$/;
/** parseAnswers' containers.image rule (containersconfig IMAGE_RE). */
export const SETUP_IMAGE_RE = /^[a-z0-9./:_@-]{1,128}$/;
/** TEAM_MODEL_RE of shared/team.ts. */
export const SETUP_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/;
/** THREAD_PROVIDER_RE of shared/teamfeed.ts. */
export const SETUP_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
/** A team role key (container team-run.sh roles). */
export const SETUP_ROLE_RE = /^[a-z][a-z0-9]{0,19}$/;
/** Check, step and plan step ids. */
export const SETUP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
/** A config key in the plan changes (top-level or dotted). */
export const SETUP_CONFIG_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const SETUP_HASH_RE = /^[0-9a-f]{64}$/;
export const SETUP_JOB_ID_RE = /^[0-9a-f]{8,32}$/;
/** Session names the wizard creates carry a random suffix; it reuses and deletes only these. */
export const SETUP_SIGNIN_SESSION_RE = /^setup-[0-9a-f]{8}$/;
export const SETUP_CHECK_SESSION_RE = /^setup-check-[0-9a-f]{8}$/;
/** A link in a check item: https only, bounded, no whitespace or control characters. */
export const SETUP_HREF_RE = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]*)?(?:[?#][A-Za-z0-9._~%!$&'()*+,;=:@/?-]*)?$/;
/** A program name shown as the sign-in program (e.g. claude). */
export const SETUP_PROGRAM_RE = /^[a-z][a-z0-9-]{0,31}$/;

// --- 1. the gate over HTTP -----------------------------------------------------------------

/** GET /api/setup in gate mode (the normal server answers 404). */
export interface SetupGateInfo { mode: "gate"; expired: boolean }
/** POST /api/setup/claim {code} -> {token} (nothing is written until confirm). */
export interface SetupClaimReq { code: string }
export interface SetupClaimRes { token: string }
/** POST /api/setup/confirm {code, token} -> 200 {"ok":true}. */
export interface SetupConfirmReq { code: string; token: string }
export interface SetupConfirmRes { ok: true }

/** Canonicalise what the user typed: optional ASCII spaces and dashes, uppercase, then regroup. */
export function normalizeSetupCode(raw: string): string | undefined {
  if (typeof raw !== "string" || raw.length > SETUP_CODE_INPUT_MAX) return undefined;
  const compact = raw.replace(/[\s-]/g, "").toUpperCase();
  if (compact.length !== SETUP_CODE_LEN) return undefined;
  for (const ch of compact) if (!SETUP_CODE_ALPHABET.includes(ch)) return undefined;
  const groups: string[] = [];
  for (let i = 0; i < compact.length; i += SETUP_CODE_GROUP) groups.push(compact.slice(i, i + SETUP_CODE_GROUP));
  return groups.join("-");
}

export const isSetupCode = (v: unknown): v is string => typeof v === "string" && SETUP_CODE_RE.test(v);

// --- 3. the draft and its answers ----------------------------------------------------------

/**
 * The draft is resumable progress: `rev` is the revision the client last saw (a save with
 * an old rev is refused; the service answers the new draft with rev + 1). `finished` is
 * present only as `true` (set by setup.finish). `rerun` marks a draft made by "Run setup
 * again" (never auto-opened by the page). `features` are the selected features.
 */
export interface SetupDraft {
  v: 1;
  rev: number;
  step: SetupStep;
  finished?: true;
  rerun?: true;
  features: SetupFeatureId[];
  answers: SetupAnswers;
}

/**
 * The draft answers: flat question-id keys, validated with the strict value rules of
 * parseAnswers (src/server/setup/args.ts). Choices and paths only - never a consent, a
 * setup code, a login token or a key. A draft may be partial (no cross-field requirements).
 */
/** [lc130-u3a] What the owner chose to do first on step 1. Only the open draft of a first run carries it: the page drops it before Finish (v0.6.x reads a draft with an unknown key as absent). */
export const SETUP_INTENTS = ["existing", "provider", "local", "monitor"] as const;
export type SetupIntent = (typeof SETUP_INTENTS)[number];

export type SetupAnswers = {
  "setup.intent"?: SetupIntent;
  herdrBin?: string;
  port?: number;
  workingDir?: string;
  "core.herdrVersionOk"?: boolean;
  "core.writeSessionPath"?: boolean;
  /** The chosen tool folders (each PATH_RE, no ":"; unique). */
  "core.sessionPath"?: string[];
  "core.enable"?: boolean;
  "core.linger"?: boolean;
  "access.mode"?: SetupAccessMode;
  "origin.url"?: string;
  "origin.proxy"?: SetupOriginProxy;
  "origin.host"?: string;
  "origin.pushSubject"?: string;
  defaultModel?: string;
  "team.enable"?: boolean;
  "team.preset"?: SetupTeamPreset;
  "team.roles"?: string[];
  /** role key or "lead" -> model ref. */
  "team.models"?: Record<string, string>;
  "team.run"?: SetupTeamRun;
  "team.replacePreset"?: boolean;
  "containers.enable"?: boolean;
  "containers.roots"?: string[];
  "containers.image"?: string;
  "containers.signing"?: boolean;
  "containers.gitHost"?: string;
  "containers.gitHostPort"?: number;
  "containers.gitHostPrivate"?: boolean;
  "ollama.mode"?: SetupOllamaMode;
  "ollama.path"?: string;
  "claude.enable"?: boolean;
  "claude.path"?: string;
};
export type SetupAnswerKey = keyof SetupAnswers;

export const SETUP_ANSWER_KEYS = [
  "setup.intent", "herdrBin", "port", "workingDir",
  "core.herdrVersionOk", "core.writeSessionPath", "core.sessionPath", "core.enable", "core.linger",
  "access.mode", "origin.url", "origin.proxy", "origin.host", "origin.pushSubject", "defaultModel",
  "team.enable", "team.preset", "team.roles", "team.models", "team.run", "team.replacePreset",
  "containers.enable", "containers.roots", "containers.image", "containers.signing",
  "containers.gitHost", "containers.gitHostPort", "containers.gitHostPrivate",
  "ollama.mode", "ollama.path", "claude.enable", "claude.path",
] as const satisfies readonly SetupAnswerKey[];

/** Key names that would suggest a stored consent or secret; refused inside answers even if a list ever grows. */
const SENSITIVE_KEY_RE = /consent|token|secret|password|api[-_]?key|credential|auth|cookie|(^|[._-])(?:key|code)(?:$|[._-])/i;

// --- 2. the ws protocol (setup.*) ----------------------------------------------------------

export const SETUP_CLIENT_TYPES = [
  "setup.get", "setup.save", "setup.check", "setup.plan", "setup.apply", "setup.fix",
  "setup.job", "setup.auth", "setup.test", "setup.finish", "setup.signin",
] as const;
export type SetupClientType = (typeof SETUP_CLIENT_TYPES)[number];
export const isSetupClientType = (t: string): boolean => (SETUP_CLIENT_TYPES as readonly string[]).includes(t);

/** Fixed fix ids. `confirm: true` is checked on every setup.fix; permissions use an index, never a path. */
export const SETUP_ENGINE_FIX_IDS = [
  "install-pi", "install-pi-intercom", "install-pi-claude-bridge", "install-pi-ollama-cloud",
  "herdr-integration-pi", "restore-config",
] as const;
export type SetupEngineFixId = (typeof SETUP_ENGINE_FIX_IDS)[number];
/** The client-facing fix ids: the engine fixes plus the service-side test session (step 8). */
export const SETUP_FIX_IDS = [
  "install-pi", "install-pi-intercom", "install-pi-claude-bridge", "install-pi-ollama-cloud",
  "herdr-integration-pi", "restore-config", "test-session",
] as const;
export type SetupFixId = (typeof SETUP_FIX_IDS)[number];

export type SetupClientMsg =
  /** `rerun`: the "Run setup again" link; only that creates a fresh draft from the current values. */
  | { t: "setup.get"; rerun?: true }
  | { t: "setup.save"; rev: number; step: SetupStep; features: SetupFeatureId[]; answers: SetupAnswers }
  | { t: "setup.check" }
  | { t: "setup.plan"; scope?: SetupPlanScope }
  | { t: "setup.apply"; plan: string; consent: SetupConsent[] }
  | { t: "setup.fix"; id: SetupFixId; confirm: true }
  | { t: "setup.fix"; id: "permissions"; index: number; confirm: true }
  | { t: "setup.job" }
  | { t: "setup.auth"; providers: string[] }
  | { t: "setup.test"; model: string; kind?: "reply" | "tools"; confirm: true }
  | { t: "setup.finish"; deleteSessions?: true }
  /** Start (or reuse) the wizard's own sign-in session and send `/login <provider>` there; answered by setup.state. */
  | { t: "setup.signin"; provider: string };

// --- 4. check items ------------------------------------------------------------------------

/** The five check states are never collapsed: ok / needs attention / not checked / could not check / optional. */
export const SETUP_CHECK_STATES = ["ok", "attention", "not_checked", "unknown", "optional"] as const;
export type SetupCheckState = (typeof SETUP_CHECK_STATES)[number];

export type SetupCheckFix =
  | { kind: "fix"; id: SetupFixId; confirm?: string }
  | { kind: "permissions"; index: number }
  | { kind: "command"; text: string }
  | { kind: "link"; href: string; label: string };

export interface SetupCheckItem {
  id: string;
  state: SetupCheckState;
  text: string;
  step?: SetupStep;
  fix?: SetupCheckFix;
}

export interface SetupCheckAnswer {
  t: "setup.check";
  items: SetupCheckItem[];
  /** [w99197bf0-b3a] The found/chosen tool folders (step 2); permissions fixes index into this list. */
  folders?: string[];
}

// --- 5. the plan view ----------------------------------------------------------------------

export interface SetupPlanStep {
  id: string;
  label: string;
  /** Exact command behind "Details" (never raw output). */
  command?: string;
  optional?: true;
  feature?: SetupFeatureId;
}
export interface SetupPlanConfigChange {
  key: string;
  /** null = the key was not set before; otherwise the display value. */
  old: string | null;
  new: string;
}
export interface SetupPlanConsent { token: SetupConsent; risk: string }
export interface SetupPlanDropped { feature: SetupFeatureId; reason: string }

export interface SetupPlan {
  /** sha256 (64 lowercase hex) over the canonical plan; setup.apply carries it back. */
  hash: string;
  restart: boolean;
  steps: SetupPlanStep[];
  config: SetupPlanConfigChange[];
  consents: SetupPlanConsent[];
  dropped: SetupPlanDropped[];
}

export interface SetupPlanAnswer { t: "setup.plan"; plan: SetupPlan }

// --- 6. the job file (setup/job.json) and its answer ---------------------------------------

export const SETUP_OPS = ["check", "plan", "apply", "fix"] as const;
export type SetupOp = (typeof SETUP_OPS)[number];
export const SETUP_JOB_STATES = ["running", "done", "failed", "rolled_back"] as const;
export type SetupJobState = (typeof SETUP_JOB_STATES)[number];
export const SETUP_JOB_STEP_STATES = ["pending", "running", "done", "skipped", "failed"] as const;
export type SetupJobStepState = (typeof SETUP_JOB_STEP_STATES)[number];

export interface SetupJobStep { label: string; state: SetupJobStepState; why?: string }
export interface SetupReportFailed { feature: SetupFeatureId; why: string; verify?: true }
/** The engine's report (renderReport shape). Never raw command output. */
export interface SetupReport {
  done: string[];
  warnings: string[];
  failed: SetupReportFailed[];
  manual: string[];
  secretsShown: 0 | 1;
}
export interface SetupJob {
  v: 1;
  id: string;
  op: SetupOp;
  /** [w99197bf0-b4] op "fix" only: which fix ran, so the page can name the row it was for. */
  fix?: SetupFixId | "permissions";
  /** [w99197bf0-sec-r P1-1] setup/rollback.json exists: "Restore the previous configuration" is offered. */
  restorable?: true;
  state: SetupJobState;
  steps: SetupJobStep[];
  startedAt: number;
  endedAt?: number;
  report: SetupReport;
}
export interface SetupJobAnswer {
  t: "setup.job";
  job: SetupJob | null;
  /** state === "running" but the unit is gone: the run was interrupted. */
  interrupted?: true;
  /** A configuration backup exists, so "Restore the previous configuration" is offered. */
  restore?: true;
}

// --- 7. provider rows, auth and test results, state and error answers ----------------------

export const SETUP_PROVIDER_KINDS = ["builtin", "extension", "endpoint", "custom"] as const;
export type SetupProviderKind = (typeof SETUP_PROVIDER_KINDS)[number];
/** Legacy row status (kept until the web moves to ProviderView.login/listed); extension, endpoint and
 *  custom rows never use the built-in "signed_in"/"not_signed_in" pair. */
export const SETUP_PROVIDER_STATUSES = [
  "signed_in", "not_signed_in", "could_not_check",
  "models_available", "no_models",
] as const;
export type SetupProviderStatus = (typeof SETUP_PROVIDER_STATUSES)[number];
export const SETUP_BUILTIN_STATUSES = ["signed_in", "not_signed_in", "could_not_check"] as const;
export const SETUP_EXTENSION_STATUSES = ["models_available", "no_models", "could_not_check"] as const;

export const SETUP_TEST_RESULTS = ["answered", "no_answer", "failed", "not_tested"] as const;
export type SetupTestResult = (typeof SETUP_TEST_RESULTS)[number];
/** A test that ran can only answer, time out or fail ("not_tested" is the row default). */
export const SETUP_TEST_RUN_RESULTS = ["answered", "no_answer", "failed"] as const;
export type SetupTestRunResult = (typeof SETUP_TEST_RUN_RESULTS)[number];

// [lc130-p1] fixed test result words and ProviderView fields (mirrored from shared/providers.ts:
// this file stays import-free for the fresh-clone setup CLI).
export const SETUP_TEST_WORDS = ["ok", "no_answer", "login", "model_missing", "offline", "no_tools", "failed", "rate_limited", "no_credit"] as const;
export type SetupTestWord = (typeof SETUP_TEST_WORDS)[number];
export const SETUP_TEST_KINDS = ["reply", "tools"] as const;
export type SetupTestKind = (typeof SETUP_TEST_KINDS)[number];
export const SETUP_PROVIDER_OWNERS = ["pi", "relay"] as const;
export const SETUP_PROVIDER_LOGINS = ["key", "subscription", "none", "unknown"] as const;
export const SETUP_ADDRESS_CLASSES = ["this_computer", "network", "public"] as const;
export interface SetupTestMark {
  model: string;
  word: SetupTestWord;
  at: number;
  ms?: number;
}

/** One role of the team catalogue (`herdr-team-full.sh roles --json`); step 5 shows standard model + availability. */
export interface SetupTeamRole {
  key: string;
  persona: string;
  model: string;
  thinking: SetupThinking;
  tab?: string;
  lane: string;
  available: boolean;
  access: "read" | "write";
}
export interface SetupTeamCatalog { roles: SetupTeamRole[]; leadModel: string }

export interface SetupProviderRow {
  id: string;
  name: string;
  kind: SetupProviderKind;
  status: SetupProviderStatus;
  /** For claude-bridge: the program to sign in with (claude), never a path. */
  signInProgram?: string;
  /** Model refs of this provider in the last models.list (bounded). */
  models: string[];
  test: SetupTestResult;
  testModel?: string;
  testMs?: number;
  /** [lc130-p1] ProviderView fields: always sent by the server; optional in the type while the old web
   *  fixtures still build legacy rows. */
  owner?: (typeof SETUP_PROVIDER_OWNERS)[number];
  login?: (typeof SETUP_PROVIDER_LOGINS)[number];
  listed?: number | null;
  reply?: SetupTestMark;
  tools?: SetupTestMark;
  address?: (typeof SETUP_ADDRESS_CLASSES)[number];
  /** A matching key exists only in Relay's environment (stripped from pi children): not visible to Relay. */
  envKey?: true;
  /** [lc130-s1b] The reply test runs without --no-extensions and loads the user's installed extensions. */
  loadsExtensions?: true;
  /** [lc130-b2] pi's models.json sets a baseUrl for this built-in provider (prompts and code go there, not the default address). */
  ownBaseUrl?: true;
}
export interface SetupAuthAnswer { t: "setup.auth"; providers: SetupProviderRow[]; problem?: "models_json" }

export interface SetupTestAnswer {
  t: "setup.test";
  model: string;
  result: SetupTestRunResult;
  /** [lc130-p1] fixed result word and the kind of test that produced it (legacy `result` stays until U2). */
  word?: SetupTestWord;
  kind?: SetupTestKind;
  /** Present when result === "answered" (legacy) or word === "ok". */
  ms?: number;
}

/** The names of the sessions this wizard created (random suffix; it deletes only these). */
export interface SetupSessions { signIn?: string; check?: string }

export interface SetupStateAnswer {
  t: "setup.state";
  /** null = no draft (an existing install never sees the wizard unasked). */
  draft: SetupDraft | null;
  /** Features recorded as installed (install.json). */
  installed: SetupFeatureId[];
  /** [r2 10] The real configured port (default 8787). */
  port?: number;
  sessions?: SetupSessions;
  /** The release's own team catalogue (step 5): roles, standard models, lead model. */
  teamCatalog?: SetupTeamCatalog;
  /** The effective working folder (the default included), for the first team's dialog. */
  workingDir?: string;
}

export const SETUP_ERROR_CODES = [
  "bad_request", "not_found", "busy", "rev", "changed", "consent", "confirm", "limit", "model", "failed",
] as const;
export type SetupErrorCode = (typeof SETUP_ERROR_CODES)[number];
export interface SetupErrorAnswer { t: "setup.error"; code: SetupErrorCode; ref?: SetupClientType; why?: string }

export type SetupServerMsg =
  | SetupStateAnswer
  | SetupCheckAnswer
  | SetupPlanAnswer
  | SetupJobAnswer
  | SetupAuthAnswer
  | SetupTestAnswer
  | SetupErrorAnswer;

// --- 8. the installable items (owner decision F1; S10) -------------------------------------

/**
 * The pinned installables shown in the confirm: one source of truth for the page (naming
 * package, version and source) and the server (the npm / pi install argv). The versions
 * live HERE rather than in a server-only table so the page and the command cannot drift.
 * Public registry forced, scripts off (as deploy/containers/bridge.sh).
 */
export const SETUP_INSTALLABLE_IDS = ["pi", "pi-intercom", "pi-claude-bridge", "pi-ollama-cloud"] as const;
export type SetupInstallableId = (typeof SETUP_INSTALLABLE_IDS)[number];
export interface SetupInstallable {
  id: SetupInstallableId;
  name: string;
  packageName: string;
  version: string;
  /** The exact npm source shown to the user and passed to npm / pi install. */
  source: string;
  install: "npm" | "pi";
  registry: string;
}
const NPM_PUBLIC = "https://registry.npmjs.org";
export const SETUP_INSTALLABLES: Readonly<Record<SetupInstallableId, SetupInstallable>> = Object.freeze({
  pi: Object.freeze({ id: "pi", name: "pi", packageName: "@earendil-works/pi-coding-agent", version: "1.12.0", source: "npm:@earendil-works/pi-coding-agent@1.12.0", install: "npm", registry: NPM_PUBLIC }),
  "pi-intercom": Object.freeze({ id: "pi-intercom", name: "pi-intercom", packageName: "pi-intercom", version: "0.19.0", source: "npm:pi-intercom@0.19.0", install: "pi", registry: NPM_PUBLIC }),
  "pi-claude-bridge": Object.freeze({ id: "pi-claude-bridge", name: "pi-claude-bridge", packageName: "pi-claude-bridge", version: "0.13.4", source: "npm:pi-claude-bridge@0.13.4", install: "pi", registry: NPM_PUBLIC }),
  "pi-ollama-cloud": Object.freeze({ id: "pi-ollama-cloud", name: "pi-ollama-cloud", packageName: "pi-ollama-cloud", version: "0.13.1", source: "npm:pi-ollama-cloud@0.13.1", install: "pi", registry: NPM_PUBLIC }),
});

// --- the engine request file (0600, strict v:1, in ~/.local/share/herdr-webui/setup/) ------

/**
 * What the service writes for one engine run. `apply` carries the answers it planned with
 * (kept in memory, not re-read from the draft), the plan hash and the ticked consents; the
 * engine plans again and refuses another hash. `fix` names a fixed id (or a permission index).
 */
export type SetupRequest =
  | { v: 1; op: "check"; features: SetupFeatureId[]; answers: SetupAnswers }
  | { v: 1; op: "plan"; features: SetupFeatureId[]; answers: SetupAnswers; scope?: SetupPlanScope }
  | { v: 1; op: "apply"; features: SetupFeatureId[]; answers: SetupAnswers; hash: string; consent: SetupConsent[]; scope?: SetupPlanScope }
  | { v: 1; op: "fix"; id: SetupEngineFixId; confirm: true }
  | { v: 1; op: "fix"; id: "permissions"; index: number; confirm: true };

// ============================================================================================
// strict validators (shared by the raw parsers below; undefined = refuse, never throw)
// ============================================================================================

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;

const isStr = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isIntIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).every((k) => keys.includes(k));

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

/** A dense JSON array of at most `max` items (no holes, no extra keys). */
const dense = (v: unknown, max: number): v is unknown[] => {
  if (!Array.isArray(v) || v.length > max || Object.keys(v).length !== v.length) return false;
  for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, String(i))) return false;
  return true;
};

// lone UTF-16 surrogates (older browsers have no String.prototype.isWellFormed)
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// C0 except LF/CR/TAB, DEL, C1, and bidi controls: never in a displayed or copied text
const BAD_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/;

/** Bounded free text: well-formed, no bad controls/bidi, non-empty unless allowEmpty. */
const wireText = (v: unknown, max: number, allowEmpty = false): string | undefined => {
  if (typeof v !== "string" || v.length > max || LONE_SURROGATE.test(v) || BAD_TEXT.test(v)) return undefined;
  if (!allowEmpty && v.trim().length === 0) return undefined;
  return v;
};

const httpUrl = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > SETUP_URL_MAX || !SETUP_HTTPS_URL_RE.test(v) || v.endsWith("/")) return undefined;
  return v;
};
const hostName = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > SETUP_HOST_MAX || !SETUP_HOST_RE.test(v)) return undefined;
  return v;
};
const pathValue = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > SETUP_PATH_MAX || !SETUP_PATH_RE.test(v)) return undefined;
  return v;
};
const modelValue = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > 101 || !SETUP_MODEL_RE.test(v)) return undefined;
  return v;
};
const providerId = (v: unknown): string | undefined => {
  if (typeof v !== "string" || !SETUP_PROVIDER_RE.test(v)) return undefined;
  return v;
};
const hashValue = (v: unknown): string | undefined => {
  if (typeof v !== "string" || !SETUP_HASH_RE.test(v)) return undefined;
  return v;
};

const tryJson = (raw: string, maxBytes: number): { ok: true; v: unknown } | { ok: false } => {
  if (typeof raw !== "string" || byteLen(raw) > maxBytes) return { ok: false };
  try {
    return { ok: true, v: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
};

// --- draft / answers ------------------------------------------------------------------------

const parseFeatureList = (v: unknown): SetupFeatureId[] | undefined => {
  if (!dense(v, SETUP_FEATURES_MAX)) return undefined;
  const seen = new Set<string>();
  const out: SetupFeatureId[] = [];
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!oneOf(SETUP_FEATURES, x) || seen.has(x)) return undefined;
    seen.add(x);
    out.push(x);
  }
  return out;
};

const parsePathList = (v: unknown, min: number): string[] | undefined => {
  if (!dense(v, SETUP_PATHS_MAX) || v.length < min) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const p = pathValue(v[i]);
    if (p === undefined || seen.has(p)) return undefined;
    seen.add(p);
    out.push(p);
  }
  return out;
};

const parseRoleList = (v: unknown): string[] | undefined => {
  if (!dense(v, SETUP_ROLES_MAX) || v.length < 1) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const r = v[i];
    if (!isStr(r) || !SETUP_ROLE_RE.test(r) || seen.has(r)) return undefined;
    seen.add(r);
    out.push(r);
  }
  return out;
};

const parseTeamModels = (v: unknown): Record<string, string> | undefined => {
  if (!isPlain(v)) return undefined;
  const keys = Object.keys(v);
  if (keys.length > SETUP_MODELS_MAX) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (k !== "lead" && !SETUP_ROLE_RE.test(k)) return undefined;
    const m = modelValue(v[k]);
    if (m === undefined) return undefined;
    out[k] = m;
  }
  return out;
};

/** Strict value rules for the flat DraftAnswers (the parseAnswers schema rules, per value). */
export function validSetupAnswers(value: unknown): SetupAnswers | undefined {
  if (!isPlain(value)) return undefined;
  const keys = Object.keys(value);
  for (const k of keys) {
    if (!(SETUP_ANSWER_KEYS as readonly string[]).includes(k)) return undefined;
    if (SENSITIVE_KEY_RE.test(k)) return undefined;
  }
  const out: SetupAnswers = {};
  for (const k of keys) {
    const v = value[k];
    switch (k) {
      case "setup.intent": if (!oneOf(SETUP_INTENTS, v)) return undefined; out["setup.intent"] = v; break;
      case "herdrBin": { const p = pathValue(v); if (p === undefined) return undefined; out.herdrBin = p; break; }
      case "port": if (!isIntIn(v, 1, 65535)) return undefined; out.port = v; break;
      case "workingDir": { const p = pathValue(v); if (p === undefined) return undefined; out.workingDir = p; break; }
      case "core.herdrVersionOk": if (!isBool(v)) return undefined; out["core.herdrVersionOk"] = v; break;
      case "core.writeSessionPath": if (!isBool(v)) return undefined; out["core.writeSessionPath"] = v; break;
      case "core.sessionPath": { const p = parsePathList(v, 0); if (p === undefined) return undefined; out["core.sessionPath"] = p; break; }
      case "core.enable": if (!isBool(v)) return undefined; out["core.enable"] = v; break;
      case "core.linger": if (!isBool(v)) return undefined; out["core.linger"] = v; break;
      case "access.mode": if (!oneOf(SETUP_ACCESS_MODES, v)) return undefined; out["access.mode"] = v; break;
      case "origin.url": { const u = httpUrl(v); if (u === undefined) return undefined; out["origin.url"] = u; break; }
      case "origin.proxy": if (!oneOf(SETUP_ORIGIN_PROXIES, v)) return undefined; out["origin.proxy"] = v; break;
      case "origin.host": { const h = hostName(v); if (h === undefined) return undefined; out["origin.host"] = h; break; }
      case "origin.pushSubject": { const t = wireText(v, SETUP_TEXT_MAX, true); if (t === undefined) return undefined; out["origin.pushSubject"] = t; break; }
      case "defaultModel": { const m = modelValue(v); if (m === undefined) return undefined; out.defaultModel = m; break; }
      case "team.enable": if (!isBool(v)) return undefined; out["team.enable"] = v; break;
      case "team.preset": if (!oneOf(SETUP_TEAM_PRESETS, v)) return undefined; out["team.preset"] = v; break;
      case "team.roles": { const r = parseRoleList(v); if (r === undefined) return undefined; out["team.roles"] = r; break; }
      case "team.models": { const m = parseTeamModels(v); if (m === undefined) return undefined; out["team.models"] = m; break; }
      case "team.run": if (!oneOf(SETUP_TEAM_RUNS, v)) return undefined; out["team.run"] = v; break;
      case "team.replacePreset": if (!isBool(v)) return undefined; out["team.replacePreset"] = v; break;
      case "containers.enable": if (!isBool(v)) return undefined; out["containers.enable"] = v; break;
      case "containers.roots": { const r = parsePathList(v, 1); if (r === undefined) return undefined; out["containers.roots"] = r; break; }
      case "containers.image":
        if (!isStr(v) || !SETUP_IMAGE_RE.test(v)) return undefined;
        out["containers.image"] = v; break;
      case "containers.signing": if (!isBool(v)) return undefined; out["containers.signing"] = v; break;
      case "containers.gitHost": { const h = hostName(v); if (h === undefined) return undefined; out["containers.gitHost"] = h; break; }
      case "containers.gitHostPort": if (!isIntIn(v, 1, 65535)) return undefined; out["containers.gitHostPort"] = v; break;
      case "containers.gitHostPrivate": if (!isBool(v)) return undefined; out["containers.gitHostPrivate"] = v; break;
      case "ollama.mode": if (!oneOf(SETUP_OLLAMA_MODES, v)) return undefined; out["ollama.mode"] = v; break;
      case "ollama.path": { const p = pathValue(v); if (p === undefined) return undefined; out["ollama.path"] = p; break; }
      case "claude.enable": if (!isBool(v)) return undefined; out["claude.enable"] = v; break;
      case "claude.path": { const p = pathValue(v); if (p === undefined) return undefined; out["claude.path"] = p; break; }
      default: return undefined;
    }
  }
  return out;
}

const parseDraftValue = (v: unknown): SetupDraft | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["v", "rev", "step", "finished", "rerun", "features", "answers"])) return undefined;
  if (v.v !== SETUP_VERSION) return undefined;
  if (!isIntIn(v.rev, 0, SETUP_REV_MAX)) return undefined;
  if (!isIntIn(v.step, 1, SETUP_STEP_MAX)) return undefined;
  if (own(v, "finished") && v.finished !== true) return undefined;
  if (own(v, "rerun") && v.rerun !== true) return undefined;
  if (!own(v, "features") || !own(v, "answers")) return undefined;
  const features = parseFeatureList(v.features);
  if (features === undefined) return undefined;
  const answers = validSetupAnswers(v.answers);
  if (answers === undefined) return undefined;
  if (byteLen(JSON.stringify(answers)) > SETUP_ANSWERS_MAX_BYTES) return undefined;
  const out: SetupDraft = { v: SETUP_VERSION, rev: v.rev, step: v.step as SetupStep, features, answers };
  if (v.finished === true) out.finished = true;
  if (v.rerun === true) out.rerun = true;
  return out;
};

/** Strict parser for setup/draft.json (64 KiB). */
export function parseSetupDraft(raw: string): SetupDraft | undefined {
  const j = tryJson(raw, SETUP_DRAFT_MAX_BYTES);
  return j.ok ? parseDraftValue(j.v) : undefined;
}

// --- check items ----------------------------------------------------------------------------

const parseCheckFix = (v: unknown): SetupCheckFix | undefined => {
  if (!isPlain(v) || !isStr(v.kind)) return undefined;
  switch (v.kind) {
    case "fix": {
      if (!onlyKeys(v, ["kind", "id", "confirm"])) return undefined;
      if (!oneOf(SETUP_FIX_IDS, v.id)) return undefined;
      const out: SetupCheckFix = { kind: "fix", id: v.id };
      if (own(v, "confirm")) { const c = wireText(v.confirm, SETUP_TEXT_MAX); if (c === undefined) return undefined; out.confirm = c; }
      return out;
    }
    case "permissions":
      if (!onlyKeys(v, ["kind", "index"]) || !isIntIn(v.index, 0, SETUP_PERM_INDEX_MAX)) return undefined;
      return { kind: "permissions", index: v.index };
    case "command": {
      if (!onlyKeys(v, ["kind", "text"])) return undefined;
      const t = wireText(v.text, SETUP_COMMAND_MAX);
      return t === undefined ? undefined : { kind: "command", text: t };
    }
    case "link": {
      if (!onlyKeys(v, ["kind", "href", "label"])) return undefined;
      if (!isStr(v.href) || v.href.length > SETUP_HREF_MAX || !SETUP_HREF_RE.test(v.href)) return undefined;
      const label = wireText(v.label, SETUP_LABEL_MAX);
      return label === undefined ? undefined : { kind: "link", href: v.href, label };
    }
    default:
      return undefined;
  }
};

const parseCheckItem = (v: unknown): SetupCheckItem | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["id", "state", "text", "step", "fix"])) return undefined;
  if (!isStr(v.id) || !SETUP_ID_RE.test(v.id)) return undefined;
  if (!oneOf(SETUP_CHECK_STATES, v.state)) return undefined;
  const text = wireText(v.text, SETUP_TEXT_MAX);
  if (text === undefined) return undefined;
  const out: SetupCheckItem = { id: v.id, state: v.state, text };
  if (own(v, "step")) {
    if (!isIntIn(v.step, 1, SETUP_STEP_MAX)) return undefined;
    out.step = v.step as SetupStep;
  }
  if (own(v, "fix")) {
    const fix = parseCheckFix(v.fix);
    if (fix === undefined) return undefined;
    out.fix = fix;
  }
  return out;
};

const parseCheckAnswerValue = (v: unknown): SetupCheckAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "items", "folders"]) || v.t !== "setup.check") return undefined;
  const raw = v.items;
  if (!dense(raw, SETUP_CHECK_ITEMS_MAX)) return undefined;
  const items: SetupCheckItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = parseCheckItem(raw[i]);
    if (it === undefined) return undefined;
    items.push(it);
  }
  const out: SetupCheckAnswer = { t: "setup.check", items };
  if (own(v, "folders")) {
    const folders = parsePathList(v.folders, 0);
    if (folders === undefined) return undefined;
    out.folders = folders;
  }
  return out;
};

/** Strict parser for the setup.check answer. */
export function parseSetupCheckAnswer(raw: string): SetupCheckAnswer | undefined {
  const j = tryJson(raw, SETUP_CHECK_MAX_BYTES);
  return j.ok ? parseCheckAnswerValue(j.v) : undefined;
}

// --- plan view ------------------------------------------------------------------------------

const parsePlanStep = (v: unknown): SetupPlanStep | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["id", "label", "command", "optional", "feature"])) return undefined;
  if (!isStr(v.id) || !SETUP_ID_RE.test(v.id)) return undefined;
  const label = wireText(v.label, SETUP_LABEL_MAX);
  if (label === undefined) return undefined;
  const out: SetupPlanStep = { id: v.id, label };
  if (own(v, "command")) { const c = wireText(v.command, SETUP_COMMAND_MAX); if (c === undefined) return undefined; out.command = c; }
  if (own(v, "optional")) { if (v.optional !== true) return undefined; out.optional = true; }
  if (own(v, "feature")) { if (!oneOf(SETUP_FEATURES, v.feature)) return undefined; out.feature = v.feature; }
  return out;
};

const parsePlanConfigChange = (v: unknown): SetupPlanConfigChange | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["key", "old", "new"])) return undefined;
  if (!isStr(v.key) || !SETUP_CONFIG_KEY_RE.test(v.key)) return undefined;
  if (!own(v, "old") || !own(v, "new")) return undefined;
  let old: string | null;
  if (v.old === null) old = null;
  else { const t = wireText(v.old, SETUP_TEXT_MAX, true); if (t === undefined) return undefined; old = t; }
  const next = wireText(v.new, SETUP_TEXT_MAX, true);
  if (next === undefined) return undefined;
  return { key: v.key, old, new: next };
};

const parsePlanConsent = (v: unknown): SetupPlanConsent | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["token", "risk"])) return undefined;
  if (!oneOf(SETUP_CONSENTS, v.token)) return undefined;
  const risk = wireText(v.risk, SETUP_TEXT_MAX);
  return risk === undefined ? undefined : { token: v.token, risk };
};

const parsePlanDropped = (v: unknown): SetupPlanDropped | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["feature", "reason"])) return undefined;
  if (!oneOf(SETUP_FEATURES, v.feature)) return undefined;
  const reason = wireText(v.reason, SETUP_TEXT_MAX);
  return reason === undefined ? undefined : { feature: v.feature, reason };
};

const parsePlanValue = (v: unknown): SetupPlan | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["hash", "restart", "steps", "config", "consents", "dropped"])) return undefined;
  const hash = hashValue(v.hash);
  if (hash === undefined || !isBool(v.restart)) return undefined;
  if (!dense(v.steps, SETUP_PLAN_STEPS_MAX) || !dense(v.config, SETUP_PLAN_CONFIG_MAX)
    || !dense(v.consents, SETUP_PLAN_CONSENTS_MAX) || !dense(v.dropped, SETUP_PLAN_DROPPED_MAX)) return undefined;
  const steps: SetupPlanStep[] = [];
  const stepIds = new Set<string>();
  for (let i = 0; i < v.steps.length; i++) {
    const s = parsePlanStep(v.steps[i]);
    if (s === undefined || stepIds.has(s.id)) return undefined;
    stepIds.add(s.id);
    steps.push(s);
  }
  const config: SetupPlanConfigChange[] = [];
  const configKeys = new Set<string>();
  for (let i = 0; i < v.config.length; i++) {
    const c = parsePlanConfigChange(v.config[i]);
    if (c === undefined || configKeys.has(c.key)) return undefined;
    configKeys.add(c.key);
    config.push(c);
  }
  const consents: SetupPlanConsent[] = [];
  const tokens = new Set<string>();
  for (let i = 0; i < v.consents.length; i++) {
    const c = parsePlanConsent(v.consents[i]);
    if (c === undefined || tokens.has(c.token)) return undefined;
    tokens.add(c.token);
    consents.push(c);
  }
  const dropped: SetupPlanDropped[] = [];
  const droppedFeatures = new Set<string>();
  for (let i = 0; i < v.dropped.length; i++) {
    const d = parsePlanDropped(v.dropped[i]);
    if (d === undefined || droppedFeatures.has(d.feature)) return undefined;
    droppedFeatures.add(d.feature);
    dropped.push(d);
  }
  return { hash, restart: v.restart, steps, config, consents, dropped };
};

const parsePlanAnswerValue = (v: unknown): SetupPlanAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "plan"]) || v.t !== "setup.plan") return undefined;
  const plan = parsePlanValue(v.plan);
  return plan === undefined ? undefined : { t: "setup.plan", plan };
};

/** Strict parser for the setup.plan answer (256 KiB). */
export function parseSetupPlanAnswer(raw: string): SetupPlanAnswer | undefined {
  const j = tryJson(raw, SETUP_PLAN_MAX_BYTES);
  return j.ok ? parsePlanAnswerValue(j.v) : undefined;
}

// --- job file and answer -------------------------------------------------------------------

const parseTextList = (v: unknown, max: number): string[] | undefined => {
  if (!dense(v, max)) return undefined;
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const t = wireText(v[i], SETUP_TEXT_MAX);
    if (t === undefined) return undefined;
    out.push(t);
  }
  return out;
};

const parseReport = (v: unknown): SetupReport | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["done", "warnings", "failed", "manual", "secretsShown"])) return undefined;
  const done = parseTextList(v.done, SETUP_REPORT_ITEMS_MAX);
  const warnings = parseTextList(v.warnings, SETUP_REPORT_ITEMS_MAX);
  const manual = parseTextList(v.manual, SETUP_REPORT_ITEMS_MAX);
  if (done === undefined || warnings === undefined || manual === undefined) return undefined;
  const rawFailed = v.failed;
  if (!dense(rawFailed, SETUP_REPORT_FAILED_MAX)) return undefined;
  const failed: SetupReportFailed[] = [];
  for (let i = 0; i < rawFailed.length; i++) {
    const f = rawFailed[i];
    if (!isPlain(f) || !onlyKeys(f, ["feature", "why", "verify"])) return undefined;
    if (!oneOf(SETUP_FEATURES, f.feature)) return undefined;
    const why = wireText(f.why, SETUP_TEXT_MAX);
    if (why === undefined) return undefined;
    if (own(f, "verify") && f.verify !== true) return undefined;
    failed.push({ feature: f.feature, why, ...(f.verify === true ? { verify: true as const } : {}) });
  }
  if (v.secretsShown !== 0 && v.secretsShown !== 1) return undefined;
  return { done, warnings, failed, manual, secretsShown: v.secretsShown === 1 ? 1 : 0 };
};

const parseJobStep = (v: unknown): SetupJobStep | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["label", "state", "why"])) return undefined;
  const label = wireText(v.label, SETUP_LABEL_MAX);
  if (label === undefined || !oneOf(SETUP_JOB_STEP_STATES, v.state)) return undefined;
  const out: SetupJobStep = { label, state: v.state };
  if (own(v, "why")) { const why = wireText(v.why, SETUP_TEXT_MAX); if (why === undefined) return undefined; out.why = why; }
  return out;
};

const parseJobValue = (v: unknown): SetupJob | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["v", "id", "op", "fix", "restorable", "state", "steps", "startedAt", "endedAt", "report"])) return undefined;
  if (v.v !== SETUP_VERSION) return undefined;
  if (!isStr(v.id) || !SETUP_JOB_ID_RE.test(v.id)) return undefined;
  if (!oneOf(SETUP_OPS, v.op) || !oneOf(SETUP_JOB_STATES, v.state)) return undefined;
  let fix: SetupJob["fix"];
  if (own(v, "fix")) {
    if (v.op !== "fix" || !(v.fix === "permissions" || oneOf(SETUP_FIX_IDS, v.fix))) return undefined;
    fix = v.fix;
  }
  if (own(v, "restorable") && v.restorable !== true) return undefined;
  if (!isIntIn(v.startedAt, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  let endedAt: number | undefined;
  if (v.state === "running") {
    if (own(v, "endedAt")) return undefined;
  } else {
    if (!own(v, "endedAt") || !isIntIn(v.endedAt, v.startedAt, Number.MAX_SAFE_INTEGER)) return undefined;
    endedAt = v.endedAt;
  }
  const rawSteps = v.steps;
  if (!dense(rawSteps, SETUP_JOB_STEPS_MAX)) return undefined;
  const steps: SetupJobStep[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const s = parseJobStep(rawSteps[i]);
    if (s === undefined) return undefined;
    steps.push(s);
  }
  const report = parseReport(v.report);
  if (report === undefined) return undefined;
  return {
    v: SETUP_VERSION, id: v.id, op: v.op, ...(fix !== undefined ? { fix } : {}), ...(v.restorable === true ? { restorable: true as const } : {}), state: v.state, steps,
    startedAt: v.startedAt, ...(endedAt !== undefined ? { endedAt } : {}), report,
  };
};

/** Strict parser for setup/job.json (64 KiB). No raw output: unknown keys refuse. */
export function parseSetupJob(raw: string): SetupJob | undefined {
  const j = tryJson(raw, SETUP_JOB_MAX_BYTES);
  return j.ok ? parseJobValue(j.v) : undefined;
}

const parseJobAnswerValue = (v: unknown): SetupJobAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "job", "interrupted", "restore"]) || v.t !== "setup.job") return undefined;
  if (!own(v, "job")) return undefined;
  let job: SetupJob | null;
  if (v.job === null) job = null;
  else { const parsed = parseJobValue(v.job); if (parsed === undefined) return undefined; job = parsed; }
  if (own(v, "interrupted") && v.interrupted !== true) return undefined;
  if (own(v, "restore") && v.restore !== true) return undefined;
  const out: SetupJobAnswer = { t: "setup.job", job };
  if (v.interrupted === true) out.interrupted = true;
  if (v.restore === true) out.restore = true;
  return out;
};

/** Strict parser for the setup.job answer (job + 4 KiB). */
export function parseSetupJobAnswer(raw: string): SetupJobAnswer | undefined {
  const j = tryJson(raw, SETUP_JOB_ANSWER_MAX_BYTES);
  return j.ok ? parseJobAnswerValue(j.v) : undefined;
}

// --- provider rows and test answer ---------------------------------------------------------

const parseTeamRole = (v: unknown): SetupTeamRole | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["key", "persona", "model", "thinking", "tab", "lane", "available", "access"])) return undefined;
  if (!isStr(v.key) || !SETUP_ROLE_RE.test(v.key) || v.key === "lead") return undefined;
  if (!isStr(v.persona) || !SETUP_PERSONA_RE.test(v.persona)) return undefined;
  const model = modelValue(v.model);
  if (model === undefined || !oneOf(SETUP_THINKING, v.thinking)) return undefined;
  const lane = wireText(v.lane, SETUP_LANE_MAX);
  if (lane === undefined || !isBool(v.available)) return undefined;
  if (v.access !== "read" && v.access !== "write") return undefined;
  const out: SetupTeamRole = { key: v.key, persona: v.persona, model, thinking: v.thinking, lane, available: v.available, access: v.access };
  if (own(v, "tab")) { const tab = wireText(v.tab, SETUP_TAB_MAX); if (tab === undefined) return undefined; out.tab = tab; }
  return out;
};

const parseTeamCatalog = (v: unknown): SetupTeamCatalog | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["roles", "leadModel"])) return undefined;
  const raw = v.roles;
  if (!dense(raw, SETUP_ROLES_MAX)) return undefined;
  const roles: SetupTeamRole[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const r = parseTeamRole(raw[i]);
    if (r === undefined || seen.has(r.key)) return undefined;
    seen.add(r.key);
    roles.push(r);
  }
  const leadModel = modelValue(v.leadModel);
  if (leadModel === undefined) return undefined;
  return { roles, leadModel };
};

const TEST_MARK_KEYS = ["model", "word", "at", "ms"] as const;
const parseTestMark = (v: unknown): SetupTestMark | undefined => {
  if (!isPlain(v) || !onlyKeys(v, [...TEST_MARK_KEYS])) return undefined;
  const model = modelValue(v.model);
  if (model === undefined || !oneOf(SETUP_TEST_WORDS, v.word)) return undefined;
  if (!isIntIn(v.at, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  if (own(v, "ms") && !isIntIn(v.ms, 0, SETUP_TEST_MS_MAX)) return undefined;
  return { model, word: v.word as SetupTestWord, at: v.at as number, ...(own(v, "ms") ? { ms: v.ms as number } : {}) };
};
const parseProviderRow = (v: unknown): SetupProviderRow | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["id", "name", "kind", "status", "signInProgram", "models", "test", "testModel", "testMs", "owner", "login", "listed", "reply", "tools", "address", "envKey", "loadsExtensions", "ownBaseUrl"])) return undefined;
  const id = providerId(v.id);
  if (id === undefined) return undefined;
  const name = wireText(v.name, SETUP_NAME_MAX);
  if (name === undefined || !oneOf(SETUP_PROVIDER_KINDS, v.kind) || !oneOf(SETUP_PROVIDER_STATUSES, v.status)) return undefined;
  if (v.kind === "builtin" && !(SETUP_BUILTIN_STATUSES as readonly string[]).includes(v.status)) return undefined;
  if (v.kind !== "builtin" && !(SETUP_EXTENSION_STATUSES as readonly string[]).includes(v.status)) return undefined;
  const rawModels = v.models;
  if (!dense(rawModels, SETUP_PROVIDER_MODELS_MAX)) return undefined;
  const models: string[] = [];
  const seenModels = new Set<string>();
  for (let i = 0; i < rawModels.length; i++) {
    const m = modelValue(rawModels[i]);
    if (m === undefined || seenModels.has(m)) return undefined;
    seenModels.add(m);
    models.push(m);
  }
  if (!oneOf(SETUP_TEST_RESULTS, v.test)) return undefined;
  const out: SetupProviderRow = { id, name, kind: v.kind, status: v.status, models, test: v.test };
  if (own(v, "signInProgram")) {
    if (!isStr(v.signInProgram) || !SETUP_PROGRAM_RE.test(v.signInProgram)) return undefined;
    out.signInProgram = v.signInProgram;
  }
  if (own(v, "testModel")) { const m = modelValue(v.testModel); if (m === undefined) return undefined; out.testModel = m; }
  if (own(v, "testMs")) {
    if (v.test !== "answered" || !isIntIn(v.testMs, 0, SETUP_TEST_MS_MAX)) return undefined;
    out.testMs = v.testMs;
  }
  if (own(v, "owner")) { if (!oneOf(SETUP_PROVIDER_OWNERS, v.owner)) return undefined; out.owner = v.owner; }
  if (own(v, "login")) { if (!oneOf(SETUP_PROVIDER_LOGINS, v.login)) return undefined; out.login = v.login; }
  if (own(v, "listed")) {
    if (v.listed !== null && !isIntIn(v.listed, 0, 2000)) return undefined;
    out.listed = v.listed as number | null;
  }
  if (own(v, "reply")) { const m = parseTestMark(v.reply); if (m === undefined) return undefined; out.reply = m; }
  if (own(v, "tools")) { const m = parseTestMark(v.tools); if (m === undefined) return undefined; out.tools = m; }
  if (own(v, "address")) { if (!oneOf(SETUP_ADDRESS_CLASSES, v.address)) return undefined; out.address = v.address; }
  if (own(v, "envKey")) { if (v.envKey !== true) return undefined; out.envKey = true; }
  if (own(v, "loadsExtensions")) { if (v.loadsExtensions !== true) return undefined; out.loadsExtensions = true; }
  if (own(v, "ownBaseUrl")) { if (v.ownBaseUrl !== true) return undefined; out.ownBaseUrl = true; }
  return out;
};

const parseAuthAnswerValue = (v: unknown): SetupAuthAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "providers", "problem"]) || v.t !== "setup.auth") return undefined;
  if (own(v, "problem") && v.problem !== "models_json") return undefined;
  const raw = v.providers;
  if (!dense(raw, SETUP_PROVIDERS_MAX)) return undefined;
  const providers: SetupProviderRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const row = parseProviderRow(raw[i]);
    if (row === undefined || seen.has(row.id)) return undefined;
    seen.add(row.id);
    providers.push(row);
  }
  return { t: "setup.auth", providers, ...(own(v, "problem") ? { problem: "models_json" as const } : {}) };
};

/** Strict parser for the setup.auth answer (32 KiB). */
export function parseSetupAuthAnswer(raw: string): SetupAuthAnswer | undefined {
  const j = tryJson(raw, SETUP_AUTH_MAX_BYTES);
  return j.ok ? parseAuthAnswerValue(j.v) : undefined;
}

const parseTestAnswerValue = (v: unknown): SetupTestAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "model", "result", "word", "kind", "ms"]) || v.t !== "setup.test") return undefined;
  const model = modelValue(v.model);
  if (model === undefined || !oneOf(SETUP_TEST_RUN_RESULTS, v.result)) return undefined;
  if (own(v, "word") && !oneOf(SETUP_TEST_WORDS, v.word)) return undefined;
  if (own(v, "kind") && !oneOf(SETUP_TEST_KINDS, v.kind)) return undefined;
  const word = own(v, "word") ? v.word as SetupTestWord : undefined;
  if (v.result === "answered") {
    if (!own(v, "ms") || !isIntIn(v.ms, 0, SETUP_TEST_MS_MAX)) return undefined;
    return { t: "setup.test", model, result: "answered", ...(word !== undefined ? { word } : {}), ...(own(v, "kind") ? { kind: v.kind as SetupTestKind } : {}), ms: v.ms as number };
  }
  if (own(v, "ms")) return undefined;
  return { t: "setup.test", model, result: v.result, ...(word !== undefined ? { word } : {}), ...(own(v, "kind") ? { kind: v.kind as SetupTestKind } : {}) };
};

/** Strict parser for the setup.test answer (4 KiB). */
export function parseSetupTestAnswer(raw: string): SetupTestAnswer | undefined {
  const j = tryJson(raw, SETUP_TEST_MAX_BYTES);
  return j.ok ? parseTestAnswerValue(j.v) : undefined;
}

// --- state and error answers ---------------------------------------------------------------

const parseSessions = (v: unknown): SetupSessions | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["signIn", "check"])) return undefined;
  const out: SetupSessions = {};
  if (own(v, "signIn")) { if (!isStr(v.signIn) || !SETUP_SIGNIN_SESSION_RE.test(v.signIn)) return undefined; out.signIn = v.signIn; }
  if (own(v, "check")) { if (!isStr(v.check) || !SETUP_CHECK_SESSION_RE.test(v.check)) return undefined; out.check = v.check; }
  if (out.signIn === undefined && out.check === undefined) return undefined;
  return out;
};

const parseStateAnswerValue = (v: unknown): SetupStateAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "draft", "installed", "port", "sessions", "teamCatalog", "workingDir"]) || v.t !== "setup.state") return undefined;
  if (!own(v, "draft") || !own(v, "installed")) return undefined;
  let draft: SetupDraft | null;
  if (v.draft === null) draft = null;
  else { const d = parseDraftValue(v.draft); if (d === undefined) return undefined; draft = d; }
  const installed = parseFeatureList(v.installed);
  if (installed === undefined) return undefined;
  const out: SetupStateAnswer = { t: "setup.state", draft, installed };
  if (own(v, "port")) {
    if (!isIntIn(v.port, 1, 65535)) return undefined;
    out.port = v.port;
  }
  if (own(v, "sessions")) {
    const s = parseSessions(v.sessions);
    if (s === undefined) return undefined;
    out.sessions = s;
  }
  if (own(v, "teamCatalog")) {
    const c = parseTeamCatalog(v.teamCatalog);
    if (c === undefined) return undefined;
    out.teamCatalog = c;
  }
  if (own(v, "workingDir")) {
    const dir = pathValue(v.workingDir);
    if (dir === undefined) return undefined;
    out.workingDir = dir;
  }
  return out;
};

/** Strict parser for the setup.state answer (64 KiB). */
export function parseSetupStateAnswer(raw: string): SetupStateAnswer | undefined {
  const j = tryJson(raw, SETUP_STATE_MAX_BYTES);
  return j.ok ? parseStateAnswerValue(j.v) : undefined;
}

const parseErrorAnswerValue = (v: unknown): SetupErrorAnswer | undefined => {
  if (!isPlain(v) || !onlyKeys(v, ["t", "code", "ref", "why"]) || v.t !== "setup.error") return undefined;
  if (!oneOf(SETUP_ERROR_CODES, v.code)) return undefined;
  const out: SetupErrorAnswer = { t: "setup.error", code: v.code };
  if (own(v, "ref")) {
    if (!oneOf(SETUP_CLIENT_TYPES, v.ref)) return undefined;
    out.ref = v.ref;
  }
  if (own(v, "why")) {
    const why = wireText(v.why, SETUP_ERROR_WHY_MAX);
    if (why === undefined) return undefined;
    out.why = why;
  }
  return out;
};

/** Strict parser for the setup.error answer (4 KiB). */
export function parseSetupErrorAnswer(raw: string): SetupErrorAnswer | undefined {
  const j = tryJson(raw, SETUP_TEST_MAX_BYTES);
  return j.ok ? parseErrorAnswerValue(j.v) : undefined;
}

// --- the setup.* protocol parsers (registered in protocol.ts) -----------------------------

/** Strict parser for the setup.* client messages. raw must be <= 128 KiB. undefined = refuse. */
export function parseSetupClientMsg(raw: string): SetupClientMsg | undefined {
  const j = tryJson(raw, SETUP_CLIENT_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !isStr(j.v.t)) return undefined;
  const m = j.v;
  switch (m.t) {
    case "setup.get":
      if (!onlyKeys(m, ["t", "rerun"]) || (own(m, "rerun") && m.rerun !== true)) return undefined;
      return { t: "setup.get", ...(m.rerun === true ? { rerun: true as const } : {}) };
    case "setup.check":
      return onlyKeys(m, ["t"]) ? { t: "setup.check" } : undefined;
    case "setup.plan": {
      if (!onlyKeys(m, ["t", "scope"])) return undefined;
      if (!own(m, "scope")) return { t: "setup.plan" };
      return oneOf(SETUP_PLAN_SCOPES, m.scope) ? { t: "setup.plan", scope: m.scope } : undefined;
    }
    case "setup.job":
      return onlyKeys(m, ["t"]) ? { t: "setup.job" } : undefined;
    case "setup.save": {
      if (!onlyKeys(m, ["t", "rev", "step", "features", "answers"])) return undefined;
      if (!isIntIn(m.rev, 0, SETUP_REV_MAX) || !isIntIn(m.step, 1, SETUP_STEP_MAX)) return undefined;
      const features = parseFeatureList(m.features);
      if (features === undefined) return undefined;
      const answers = validSetupAnswers(m.answers);
      if (answers === undefined) return undefined;
      if (byteLen(JSON.stringify(answers)) > SETUP_ANSWERS_MAX_BYTES) return undefined;
      return { t: "setup.save", rev: m.rev, step: m.step as SetupStep, features, answers };
    }
    case "setup.apply": {
      if (!onlyKeys(m, ["t", "plan", "consent"])) return undefined;
      const plan = hashValue(m.plan);
      if (plan === undefined) return undefined;
      const consent = parseConsentList(m.consent);
      if (consent === undefined) return undefined;
      return { t: "setup.apply", plan, consent };
    }
    case "setup.fix": {
      if (!isStr(m.id) || m.confirm !== true) return undefined;
      if (m.id === "permissions") {
        if (!onlyKeys(m, ["t", "id", "index", "confirm"]) || !isIntIn(m.index, 0, SETUP_PERM_INDEX_MAX)) return undefined;
        return { t: "setup.fix", id: "permissions", index: m.index, confirm: true };
      }
      if (!oneOf(SETUP_FIX_IDS, m.id) || !onlyKeys(m, ["t", "id", "confirm"])) return undefined;
      return { t: "setup.fix", id: m.id, confirm: true };
    }
    case "setup.auth": {
      if (!onlyKeys(m, ["t", "providers"])) return undefined;
      const rawProviders = m.providers;
      if (!dense(rawProviders, SETUP_AUTH_PROVIDERS_MAX)) return undefined;
      const providers: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < rawProviders.length; i++) {
        const p = providerId(rawProviders[i]);
        if (p === undefined || seen.has(p)) return undefined;
        seen.add(p);
        providers.push(p);
      }
      return { t: "setup.auth", providers };
    }
    case "setup.test": {
      if (!onlyKeys(m, ["t", "model", "confirm", "kind"]) || m.confirm !== true) return undefined;
      const model = modelValue(m.model);
      if (model === undefined) return undefined;
      if (own(m, "kind") && !oneOf(SETUP_TEST_KINDS, m.kind)) return undefined;
      return { t: "setup.test", model, confirm: true, ...(own(m, "kind") ? { kind: m.kind as SetupTestKind } : {}) };
    }
    case "setup.signin": {
      const provider = providerId(m.provider);
      if (provider === undefined || !onlyKeys(m, ["t", "provider"])) return undefined;
      return { t: "setup.signin", provider };
    }
    case "setup.finish": {
      if (!onlyKeys(m, ["t", "deleteSessions"])) return undefined;
      if (own(m, "deleteSessions") && m.deleteSessions !== true) return undefined;
      return m.deleteSessions === true ? { t: "setup.finish", deleteSessions: true } : { t: "setup.finish" };
    }
    default:
      return undefined;
  }
}

const parseConsentList = (v: unknown): SetupConsent[] | undefined => {
  if (!dense(v, SETUP_CONSENTS_MAX)) return undefined;
  const seen = new Set<string>();
  const out: SetupConsent[] = [];
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!oneOf(SETUP_CONSENTS, x) || seen.has(x)) return undefined;
    seen.add(x);
    out.push(x);
  }
  return out;
};

/** Strict parser for every setup.* server answer and push. raw must be <= 256 KiB. */
export function parseSetupServerMsg(raw: string): SetupServerMsg | undefined {
  const j = tryJson(raw, SETUP_SERVER_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !isStr(j.v.t)) return undefined;
  switch (j.v.t) {
    case "setup.state": return parseStateAnswerValue(j.v);
    case "setup.check": return parseCheckAnswerValue(j.v);
    case "setup.plan": return parsePlanAnswerValue(j.v);
    case "setup.job": return parseJobAnswerValue(j.v);
    case "setup.auth": return parseAuthAnswerValue(j.v);
    case "setup.test": return parseTestAnswerValue(j.v);
    case "setup.error": return parseErrorAnswerValue(j.v);
    default: return undefined;
  }
}

// --- the gate raw parsers ------------------------------------------------------------------

/** Strict parser for GET /api/setup (gate mode): 4 KiB. */
export function parseSetupGateInfo(raw: string): SetupGateInfo | undefined {
  const j = tryJson(raw, SETUP_HTTP_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !onlyKeys(j.v, ["mode", "expired"])) return undefined;
  if (j.v.mode !== "gate" || !isBool(j.v.expired)) return undefined;
  return { mode: "gate", expired: j.v.expired };
}

/** Strict parser for POST /api/setup/claim: 4 KiB, canonical code. */
export function parseSetupClaimReq(raw: string): SetupClaimReq | undefined {
  const j = tryJson(raw, SETUP_HTTP_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !onlyKeys(j.v, ["code"]) || !isSetupCode(j.v.code)) return undefined;
  return { code: j.v.code };
}

/** Strict parser for the claim answer (4 KiB). */
export function parseSetupClaimRes(raw: string): SetupClaimRes | undefined {
  const j = tryJson(raw, SETUP_HTTP_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !onlyKeys(j.v, ["token"])) return undefined;
  if (!isStr(j.v.token) || !SETUP_TOKEN_RE.test(j.v.token)) return undefined;
  return { token: j.v.token };
}

/** Strict parser for POST /api/setup/confirm: 4 KiB, canonical code and token. */
export function parseSetupConfirmReq(raw: string): SetupConfirmReq | undefined {
  const j = tryJson(raw, SETUP_HTTP_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !onlyKeys(j.v, ["code", "token"])) return undefined;
  if (!isSetupCode(j.v.code) || !isStr(j.v.token) || !SETUP_TOKEN_RE.test(j.v.token)) return undefined;
  return { code: j.v.code, token: j.v.token };
}

/** Strict parser for the confirm answer (4 KiB). */
export function parseSetupConfirmRes(raw: string): SetupConfirmRes | undefined {
  const j = tryJson(raw, SETUP_HTTP_MAX_BYTES);
  if (!j.ok || !isPlain(j.v) || !onlyKeys(j.v, ["ok"]) || j.v.ok !== true) return undefined;
  return { ok: true };
}

// --- the engine request file ---------------------------------------------------------------

/** Strict parser for the engine request file (64 KiB; 0600 on disk). undefined = refuse. */
export function parseSetupRequest(raw: string): SetupRequest | undefined {
  const j = tryJson(raw, SETUP_REQUEST_MAX_BYTES);
  if (!j.ok || !isPlain(j.v)) return undefined;
  const m = j.v;
  if (m.v !== SETUP_VERSION || !isStr(m.op)) return undefined;
  if (m.op === "check") {
    if (!onlyKeys(m, ["v", "op", "features", "answers"])) return undefined;
    const features = parseFeatureList(m.features);
    const answers = validSetupAnswers(m.answers);
    if (features === undefined || answers === undefined) return undefined;
    if (byteLen(JSON.stringify(answers)) > SETUP_ANSWERS_MAX_BYTES) return undefined;
    return { v: SETUP_VERSION, op: "check", features, answers };
  }
  if (m.op === "plan") {
    if (!onlyKeys(m, ["v", "op", "features", "answers", "scope"])) return undefined;
    const features = parseFeatureList(m.features);
    const answers = validSetupAnswers(m.answers);
    if (features === undefined || answers === undefined) return undefined;
    if (own(m, "scope") && !oneOf(SETUP_PLAN_SCOPES, m.scope)) return undefined;
    if (byteLen(JSON.stringify(answers)) > SETUP_ANSWERS_MAX_BYTES) return undefined;
    return { v: SETUP_VERSION, op: "plan", features, answers, ...(own(m, "scope") ? { scope: m.scope as SetupPlanScope } : {}) };
  }
  if (m.op === "apply") {
    if (!onlyKeys(m, ["v", "op", "features", "answers", "hash", "consent", "scope"])) return undefined;
    const features = parseFeatureList(m.features);
    const answers = validSetupAnswers(m.answers);
    const hash = hashValue(m.hash);
    const consent = parseConsentList(m.consent);
    if (features === undefined || answers === undefined || hash === undefined || consent === undefined) return undefined;
    if (own(m, "scope") && !oneOf(SETUP_PLAN_SCOPES, m.scope)) return undefined;
    if (byteLen(JSON.stringify(answers)) > SETUP_ANSWERS_MAX_BYTES) return undefined;
    return { v: SETUP_VERSION, op: "apply", features, answers, hash, consent, ...(own(m, "scope") ? { scope: m.scope as SetupPlanScope } : {}) };
  }
  if (m.op === "fix") {
    if (!isStr(m.id) || m.confirm !== true) return undefined;
    if (m.id === "permissions") {
      if (!onlyKeys(m, ["v", "op", "id", "index", "confirm"]) || !isIntIn(m.index, 0, SETUP_PERM_INDEX_MAX)) return undefined;
      return { v: SETUP_VERSION, op: "fix", id: "permissions", index: m.index, confirm: true };
    }
    if (!oneOf(SETUP_ENGINE_FIX_IDS, m.id) || !onlyKeys(m, ["v", "op", "id", "confirm"])) return undefined;
    return { v: SETUP_VERSION, op: "fix", id: m.id, confirm: true };
  }
  return undefined;
}
