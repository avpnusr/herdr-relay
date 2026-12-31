// w114e39fb-b3: access rules for the agent API (design 6.1, matrix 2; R21-R29, A20).
// [w114e39fb-b3f] callerActive/integrationAllows, required login fingerprint and continuity, owner fresh login.
// Pure decision over injected reads: default deny, owner explicit, client checks on every call.
import { AGENT_API_SCOPES, ARTIFACT_ID_RE, INTEGRATION_ID_RE, REQUEST_ID_RE, SESSION_ID_RE, type AgentScope } from "../../shared/agentapi.ts";
import type { AgentCredential, AgentIntegration, IntegrationsFile, StoredRequestRecord } from "./store.ts";
import type { ContinuityResult } from "./identity.ts";

export type PolicyDecision = "allow" | "not_found" | "scope" | "fresh_login";

export type PolicyAction =
  | "listSessions" | "createAssignment" | "getRequest" | "cancelRequest" | "listResults" | "downloadDeliverable"
  | "revokeCredential"
  | "approveRequest" | "rejectRequest" | "releaseAdd" | "releaseWithdraw"
  | "reviewRequest" | "reviewApprove" | "reviewChanges"
  | "createIntegration" | "widenIntegration" | "rotateIntegration" | "extendIntegration" | "raiseLimits"
  | "deleteIntegration" | "revokeIntegration" | "narrowIntegration"
  | "resolveRunning" | "resolveAgain" | "resolveClose"
  | "switchOff" | "switchOn" | "remoteSwitch" | "listenSettings" | "registerOAuthClient" | "continueAfterLogin"
  | "readAudit";

export type PolicyCaller =
  | { kind: "owner"; login: string; fresh: boolean }
  | { kind: "client"; integration: string; credential: string; via: "rest" | "mcp" };

export interface PolicyStore {
  integrations(): IntegrationsFile | undefined;
  credential(lookup: string): { integration: AgentIntegration; credential: AgentCredential } | undefined;
  request(id: string): StoredRequestRecord | undefined;
}

export interface PolicyObj {
  store?: PolicyStore;
  /** [b3f] current login fingerprint (64 hex), compared with integrations().loginFp; required for every client action. */
  loginFp?: string;
  /** [b3f] continuity answer for the target session/request/result; required for every such client action. */
  continuity?: ContinuityResult;
  sid?: string;
  requestId?: string;
  artifactId?: string;
  credential?: string;
}

const SESSION_ACTIONS: Record<string, AgentScope> = { listSessions: "sessions:read", createAssignment: "requests:create" };
const REQUEST_ACTIONS: Record<string, AgentScope> = {
  getRequest: "requests:read", cancelRequest: "requests:cancel", listResults: "results:read",
};
const RESULT_ACTION: Record<string, AgentScope> = { downloadDeliverable: "results:read" };
const OWNER_ACTIONS: ReadonlySet<string> = new Set<PolicyAction>([
  "approveRequest", "rejectRequest", "releaseAdd", "releaseWithdraw",
  "reviewRequest", "reviewApprove", "reviewChanges",
  "createIntegration", "widenIntegration", "rotateIntegration", "extendIntegration", "raiseLimits",
  "deleteIntegration", "revokeIntegration", "narrowIntegration",
  "resolveRunning", "resolveAgain", "resolveClose",
  "switchOff", "switchOn", "remoteSwitch", "listenSettings", "registerOAuthClient", "continueAfterLogin",
  "readAudit",
]);
/** [b3f] The left column of the design 8.2 table (turn on, create, widen/add grant, extend, rotate, raise limits,
 *  remote switch, register an OAuth client, continue after a login token change) plus the A3 port/proxy settings,
 *  which also need the login token. These owner actions need a caller with `fresh: true` (login token in the same request). */
export const NEEDS_LOGIN_TOKEN: ReadonlySet<string> = new Set<string>([
  "switchOn", "createIntegration", "widenIntegration", "extendIntegration", "rotateIntegration",
  "raiseLimits", "remoteSwitch", "listenSettings", "registerOAuthClient", "continueAfterLogin",
]);
const CLIENT_ACTIONS: ReadonlySet<string> = new Set<string>([
  ...Object.keys(SESSION_ACTIONS), ...Object.keys(REQUEST_ACTIONS), ...Object.keys(RESULT_ACTION), "revokeCredential",
]);
const ALL_ACTIONS: ReadonlySet<string> = new Set<string>([...CLIENT_ACTIONS, ...OWNER_ACTIONS]);
const SCOPES: ReadonlySet<string> = new Set<string>(AGENT_API_SCOPES);

const HEX8_RE = /^[0-9a-f]{8}$/u;
const HEX16_RE = /^[0-9a-f]{16}$/u;
const HEX64_RE = /^[0-9a-f]{64}$/u;
const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Shared file checks: switch on, valid/current login fingerprint, clock. */
function fileActive(ints: IntegrationsFile | null | undefined, loginFp: unknown, now: unknown): ints is IntegrationsFile {
  if (ints === null || typeof ints !== "object" || ints.on !== true) return false;
  if (!isSafeInt(now)) return false;
  if (typeof loginFp !== "string" || !HEX64_RE.test(loginFp)) return false;
  if (ints.loginFp !== loginFp) return false;
  return true;
}

/** [b3f] Is this client caller still valid? Switch, login fingerprint, remote switch for MCP, credential and
 *  integration (revoked/expired); no grants or scopes. For the 401 at the REST/MCP edge. Fails closed on any throw. */
export function callerActive(
  store: PolicyStore | null | undefined,
  caller: PolicyCaller | null | undefined,
  loginFp: string | undefined,
  now: number,
): boolean {
  if (!isSafeInt(now)) return false;
  if (caller === null || typeof caller !== "object" || caller.kind !== "client") return false;
  if (caller.via !== "rest" && caller.via !== "mcp") return false;
  if (typeof caller.integration !== "string" || !INTEGRATION_ID_RE.test(caller.integration)) return false;
  if (typeof caller.credential !== "string" || !HEX16_RE.test(caller.credential)) return false;
  if (store === null || typeof store !== "object") return false;
  if (typeof store.integrations !== "function" || typeof store.credential !== "function") return false;
  try {
    const ints = store.integrations();
    if (!fileActive(ints, loginFp, now)) return false;
    if (caller.via === "mcp" && ints.remote !== true) return false;
    if (!Array.isArray(ints.integrations)) return false;
    const found = store.credential(caller.credential);
    if (found === undefined || found === null) return false;
    const { integration, credential } = found;
    if (integration.id !== caller.integration || credential.lookup !== caller.credential) return false;
    if (!ints.integrations.some((i) => i.id === integration.id)) return false;
    if (integration.revokedAt !== null || credential.revokedAt !== null) return false;
    if (!isSafeInt(integration.expiresAt) || !isSafeInt(credential.expiresAt)) return false;
    if (now >= integration.expiresAt || now >= credential.expiresAt) return false;
    return true;
  } catch {
    return false;
  }
}

function sessionDecision(
  ints: IntegrationsFile,
  integration: AgentIntegration,
  sid: unknown,
  scope: unknown,
  continuity: unknown,
  now: number,
  allowNotReady: boolean,
): PolicyDecision {
  if (typeof sid !== "string" || !SESSION_ID_RE.test(sid)) return "not_found";
  if (typeof scope !== "string" || !SCOPES.has(scope)) return "not_found";
  if (continuity !== "same" && !(allowNotReady && continuity === "not_ready")) return "not_found";
  if (integration.revokedAt !== null) return "not_found";
  if (!isSafeInt(now) || !isSafeInt(integration.expiresAt) || now >= integration.expiresAt) return "not_found";
  if (!Array.isArray(ints.sessions) || !Array.isArray(integration.grants)) return "not_found";
  const session = ints.sessions.find((s) => s.sid === sid);
  if (session === undefined || session.endedAt !== null) return "not_found";
  const grant = integration.grants.find((g) => g.sid === sid);
  if (grant === undefined) return "not_found";
  return grant.scopes.includes(scope as AgentScope) ? "allow" : "scope";
}

/** [b3f] Shared dispatch-gate check: switch, login fingerprint, active integration, session, grant and scope.
 *  No credential is read (dispatch is approved work; a rotated credential does not stop it). Continuity must be
 *  "same"; the synchronous gate calls continuityNow first. */
export function integrationAllows(
  store: PolicyStore | null | undefined,
  integrationId: string,
  sid: string,
  scope: AgentScope,
  loginFp: string | undefined,
  continuity: ContinuityResult | undefined,
  now: number,
): boolean {
  if (typeof integrationId !== "string" || !INTEGRATION_ID_RE.test(integrationId)) return false;
  if (typeof sid !== "string" || !SESSION_ID_RE.test(sid)) return false;
  if (typeof scope !== "string" || !SCOPES.has(scope)) return false;
  if (!isSafeInt(now)) return false;
  if (store === null || typeof store !== "object" || typeof store.integrations !== "function") return false;
  try {
    const ints = store.integrations();
    if (!fileActive(ints, loginFp, now) || !Array.isArray(ints.integrations)) return false;
    const integration = ints.integrations.find((i) => i.id === integrationId);
    if (integration === undefined) return false;
    return sessionDecision(ints, integration, sid, scope, continuity, now, false) === "allow";
  } catch {
    return false;
  }
}

export function decide(
  caller: PolicyCaller | null | undefined,
  action: string,
  object: PolicyObj | null | undefined,
  now: number,
): PolicyDecision {
  if (caller === null || typeof caller !== "object") return "not_found";
  if (typeof action !== "string" || !ALL_ACTIONS.has(action)) return "not_found";
  if (caller.kind === "owner") {
    if (typeof caller.login !== "string" || !HEX8_RE.test(caller.login)) return "not_found";
    if (NEEDS_LOGIN_TOKEN.has(action)) return caller.fresh === true ? "allow" : "fresh_login";
    return "allow";
  }
  if (caller.kind !== "client") return "not_found";
  if (!CLIENT_ACTIONS.has(action)) return "not_found";
  if (!isSafeInt(now)) return "not_found";
  if (object === null || typeof object !== "object" || Array.isArray(object)) return "not_found";
  const store = object.store;
  if (store === undefined || typeof store.integrations !== "function" || typeof store.credential !== "function" || typeof store.request !== "function") {
    return "not_found";
  }
  if (!callerActive(store, caller, object.loginFp, now)) return "not_found";
  try {
    if (action === "revokeCredential") {
      if (object.credential !== undefined && object.credential !== caller.credential) return "not_found";
      return "allow";
    }
    const ints = store.integrations();
    if (ints === undefined || ints === null || typeof ints !== "object" || !Array.isArray(ints.integrations)) return "not_found";
    const integration = ints.integrations.find((i) => i.id === caller.integration);
    if (integration === undefined) return "not_found";
    const scope = SESSION_ACTIONS[action];
    if (scope !== undefined) {
      return sessionDecision(ints, integration, object.sid, scope, object.continuity, now, action === "listSessions");
    }
    const reqScope = REQUEST_ACTIONS[action];
    if (reqScope !== undefined) {
      return requestAccess(ints, integration, store, object.requestId, reqScope, object.continuity, now);
    }
    const resultScope = RESULT_ACTION[action];
    if (resultScope !== undefined) {
      return resultAccess(ints, integration, store, object.requestId, object.artifactId, resultScope, object.continuity, now);
    }
    return "not_found";
  } catch {
    return "not_found";
  }
}

function requestAccess(
  ints: IntegrationsFile, integration: AgentIntegration, store: PolicyStore,
  requestId: unknown, scope: AgentScope, continuity: unknown, now: number,
): PolicyDecision {
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return "not_found";
  const req = store.request(requestId);
  if (req === undefined || req === null || req.integration !== integration.id) return "not_found";
  return sessionDecision(ints, integration, req.sid, scope, continuity, now, false);
}

function resultAccess(
  ints: IntegrationsFile, integration: AgentIntegration, store: PolicyStore,
  requestId: unknown, artifactId: unknown, scope: AgentScope, continuity: unknown, now: number,
): PolicyDecision {
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return "not_found";
  if (typeof artifactId !== "string" || !ARTIFACT_ID_RE.test(artifactId)) return "not_found";
  const req = store.request(requestId);
  if (req === undefined || req === null || req.integration !== integration.id) return "not_found";
  if (typeof req.sid !== "string" || !SESSION_ID_RE.test(req.sid)) return "not_found";
  const rel = req.releases.find((r) => r.artifactId === artifactId && r.withdrawnAt === undefined);
  if (rel === undefined) return "not_found";
  return sessionDecision(ints, integration, req.sid, scope, continuity, now, false);
}
