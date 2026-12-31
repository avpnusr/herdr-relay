// w114e39fb-b3: access rules for the agent API (design 6.1, matrix 2; R21-R29, A20).
// [w114e39fb-b3f] callerActive, integrationAllows, required login fingerprint and continuity, owner fresh login.
// The full matrix in one place: owner, client, local agent and anonymous; every cell; default deny.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  callerActive, decide, integrationAllows, NEEDS_LOGIN_TOKEN,
  type PolicyCaller, type PolicyObj, type PolicyStore,
} from "./policy.ts";
import { SESSION_ID_RE, type AgentScope } from "../../shared/agentapi.ts";
import type { IntegrationsFile, RequestRelease, StoredRequestRecord } from "./store.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const LOGIN_FP = "d".repeat(64);

const SID_FULL = "ses_A2345678901234567890_-";
const SID_LIMITED = "ses_B2345678901234567890_-";
const SID_NOSCOPE = "ses_C2345678901234567890_-";
const SID_ENDED = "ses_D2345678901234567890_-";
const SID_UNGRANTED = "ses_E2345678901234567890_-";
const SID_MISSING = "ses_Z2345678901234567890_-";

const INT_A = "int_A2345678901234567890_-";
const INT_B = "int_B2345678901234567890_-";
const LOOK_A = "a".repeat(16);
const LOOK_B = "b".repeat(16);
const LOOK_NEW = "1".repeat(16);

const REQ_OWN = "req_A2345678901234567890_-";
const REQ_FOREIGN = "req_B2345678901234567890_-";
const REQ_ENDED = "req_C2345678901234567890_-";
const REQ_UNGRANTED = "req_D2345678901234567890_-";
const REQ_LIMITED = "req_E2345678901234567890_-";
const REQ_MISSING = "req_F2345678901234567890_-";

const REL_OPEN = "art_A2345678901234567890_-";
const REL_WITHDRAWN = "art_B2345678901234567890_-";
const REL_FOREIGN = "art_C2345678901234567890_-";
const REL_LIMITED = "art_D2345678901234567890_-";
const REL_MISSING = "art_E2345678901234567890_-";

const ALL_SCOPES = ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"] as const;
const SHA = "c".repeat(64);

const cred = (lookup: string, over: Record<string, unknown> = {}) => ({
  lookup, sha256: SHA, createdAt: NOW - 1000, expiresAt: NOW + DAY, revokedAt: null, ...over,
});
const grant = (sid: string, scopes: readonly AgentScope[]) => ({ sid, scopes: [...scopes], at: NOW - 1000 });
const session = (sid: string, name: string, over: Record<string, unknown> = {}) => ({
  sid, name, dir: "/home/shop", ino: "123", birthNs: "1700000000000000000", endedAt: null, ...over,
});
const integration = (id: string, label: string, lookup: string, grants: ReturnType<typeof grant>[], over: Record<string, unknown> = {}) => ({
  id, label, createdAt: NOW - 1000, expiresAt: NOW + 90 * DAY, revokedAt: null, rev: 1,
  credentials: [cred(lookup)], grants, limits: { open: 3, perDay: 20 }, ...over,
});

const baseIntegrations = (): IntegrationsFile => ({
  v: 1, on: true, remote: false, loginFp: LOGIN_FP, listen: { port: 8788, proxies: [] },
  sessions: [
    session(SID_FULL, "full"),
    session(SID_LIMITED, "limited"),
    session(SID_NOSCOPE, "noscope"),
    session(SID_ENDED, "ended", { endedAt: NOW - 10 }),
    session(SID_UNGRANTED, "ungranted"),
  ],
  integrations: [
    integration(INT_A, "Assistant A", LOOK_A, [
      grant(SID_FULL, ALL_SCOPES),
      grant(SID_LIMITED, ["sessions:read"]),
      grant(SID_NOSCOPE, ["requests:read"]),
      grant(SID_ENDED, ALL_SCOPES),
    ]),
    integration(INT_B, "Assistant B", LOOK_B, [grant(SID_FULL, ALL_SCOPES)]),
  ],
});

const release = (artifactId: string, over: Record<string, unknown> = {}): RequestRelease => ({
  artifactId, assignment: "0123abcd", version: 1, index: 0, sha256: SHA, name: "report.md", size: 12,
  mediaType: "text/markdown; charset=utf-8", releasedAt: NOW - 500, ...over,
} as RequestRelease);
const request = (id: string, over: Record<string, unknown> = {}): StoredRequestRecord => ({
  v: 1, id, rev: 1, integration: INT_A, sid: SID_FULL, createdAt: NOW - 1000, expiresAt: NOW + 72 * 3_600_000,
  closedAt: NOW - 10, key: "e".repeat(64), payload: SHA, phase: "closed", outcome: "completed", approval: null,
  dispatchAt: null, delivery: null, cancel: null, releases: [release(REL_OPEN), release(REL_WITHDRAWN, { withdrawnAt: NOW - 1 })],
  ...over,
} as StoredRequestRecord);

const baseRequests = (): Record<string, StoredRequestRecord> => ({
  [REQ_OWN]: request(REQ_OWN),
  [REQ_FOREIGN]: request(REQ_FOREIGN, { integration: INT_B, releases: [release(REL_FOREIGN)] }),
  [REQ_ENDED]: request(REQ_ENDED, { sid: SID_ENDED }),
  [REQ_UNGRANTED]: request(REQ_UNGRANTED, { sid: SID_UNGRANTED }),
  [REQ_LIMITED]: request(REQ_LIMITED, { sid: SID_LIMITED, releases: [release(REL_LIMITED)] }),
});

/** A fresh state and a store view; mutations to the returned state are read on every decide() call. */
const mk = (o: { integ?: IntegrationsFile; requests?: Record<string, StoredRequestRecord>; off?: boolean; remote?: boolean } = {}) => {
  const integ = o.integ ?? baseIntegrations();
  if (o.remote !== undefined) integ.remote = o.remote;
  const requests = o.requests ?? baseRequests();
  const store: PolicyStore = {
    integrations: () => (o.off === true ? undefined : integ),
    credential: (lookup) => {
      for (const i of integ.integrations) {
        const c = i.credentials.find((x) => x.lookup === lookup);
        if (c !== undefined) return { integration: i, credential: c };
      }
      return undefined;
    },
    request: (id) => requests[id],
  };
  return { integ, requests, store };
};

const OWNER_PLAIN: PolicyCaller = { kind: "owner", login: "0123abcd", fresh: false };
const OWNER_FRESH: PolicyCaller = { kind: "owner", login: "0123abcd", fresh: true };
const CLIENT_A: PolicyCaller = { kind: "client", integration: INT_A, credential: LOOK_A, via: "rest" };
const CLIENT_B: PolicyCaller = { kind: "client", integration: INT_B, credential: LOOK_B, via: "mcp" };

const OWNER_ONLY = [
  "approveRequest", "rejectRequest", "releaseAdd", "releaseWithdraw",
  "reviewRequest", "reviewApprove", "reviewChanges", "createIntegration", "widenIntegration",
  "rotateIntegration", "extendIntegration", "raiseLimits", "deleteIntegration", "revokeIntegration",
  "narrowIntegration", "resolveRunning", "resolveAgain", "resolveClose", "remoteSwitch", "listenSettings",
  "registerOAuthClient", "continueAfterLogin", "switchOff", "switchOn", "readAudit",
] as const;
const NEEDS_LOGIN = [
  "switchOn", "createIntegration", "widenIntegration", "extendIntegration", "rotateIntegration",
  "raiseLimits", "remoteSwitch", "listenSettings", "registerOAuthClient", "continueAfterLogin",
] as const;
const CLIENT_ACTIONS = ["listSessions", "createAssignment", "getRequest", "cancelRequest", "listResults", "downloadDeliverable", "revokeCredential"] as const;
const KNOWN = [...CLIENT_ACTIONS, ...OWNER_ONLY];
const UNKNOWN = [
  "unattendedIntegration", "editRequest", // [b3f] dropped owner actions
  "pane.prompt", "settings.put", "team.remove", "ideas.add", "mission.create", "files.write", "providers.set",
  "sessions.create", "terminal.keys", "none", "", "constructor", "__proto__",
];

const obj = (store: PolicyStore, over: Partial<PolicyObj> = {}): PolicyObj => ({
  store, loginFp: LOGIN_FP, continuity: "same", ...over,
});

const baseFor = (action: string): Partial<PolicyObj> => {
  switch (action) {
    case "listSessions": case "createAssignment": return { sid: SID_FULL };
    case "getRequest": case "cancelRequest": case "listResults": return { requestId: REQ_OWN };
    case "downloadDeliverable": return { requestId: REQ_OWN, artifactId: REL_OPEN };
    case "revokeCredential": return { credential: LOOK_A };
    default: return {};
  }
};

test("[w114e39fb-b3] owner is allowed every API action and nothing else; [b3f] fresh-login actions need fresh", () => {
  for (const action of KNOWN) {
    const needs = (NEEDS_LOGIN as readonly string[]).includes(action);
    assert.equal(decide(OWNER_PLAIN, action, obj(mk().store), NOW), needs ? "fresh_login" : "allow", `owner plain ${action}`);
    assert.equal(decide(OWNER_FRESH, action, obj(mk().store), NOW), "allow", `owner fresh ${action}`);
  }
  for (const action of UNKNOWN) {
    assert.equal(decide(OWNER_PLAIN, action, obj(mk().store), NOW), "not_found", `owner unknown ${action}`);
    assert.equal(decide(OWNER_FRESH, action, obj(mk().store), NOW), "not_found", `owner fresh unknown ${action}`);
  }
  for (const login of ["0123ABCD", "0123abc", "zzzzzzzz", "", undefined]) {
    assert.equal(decide({ kind: "owner", login, fresh: true } as never, "listSessions", obj(mk().store, { sid: SID_FULL }), NOW), "not_found", `bad owner login ${String(login)}`);
  }
});

test("[w114e39fb-b3f] NEEDS_LOGIN_TOKEN is exactly the 8.2 left column plus the A3 port/proxy settings", () => {
  assert.deepEqual([...NEEDS_LOGIN_TOKEN].sort(), [...NEEDS_LOGIN].sort());
  assert.equal(SESSION_ID_RE.test(SID_MISSING), true, "fixture sid is well formed");
  for (const action of NEEDS_LOGIN) {
    assert.equal(decide(OWNER_PLAIN, action, obj(mk().store), NOW), "fresh_login", `${action} without fresh login`);
    assert.equal(decide(OWNER_FRESH, action, obj(mk().store), NOW), "allow", `${action} with fresh login`);
    assert.equal(decide(CLIENT_A, action, obj(mk().store, baseFor(action)), NOW), "not_found", `${action} is never a client action`);
  }
  assert.equal(OWNER_ONLY.includes("unattendedIntegration" as never), false);
  assert.equal(OWNER_ONLY.includes("editRequest" as never), false);
});

test("[w114e39fb-b3] local agent, anonymous and malformed callers are denied everything", () => {
  const s = mk().store;
  const o = obj(s, { sid: SID_FULL, requestId: REQ_OWN, artifactId: REL_OPEN, credential: LOOK_A });
  const callers: unknown[] = [
    undefined, null, {}, { kind: "local" }, { kind: "agent" }, { kind: "pi" },
    { kind: "client" }, { kind: "client", integration: INT_A }, { kind: "client", integration: INT_A, credential: LOOK_A, via: "bogus" },
    { kind: "client", integration: INT_A, credential: "not-a-lookup", via: "rest" },
    { kind: "owner" },
  ];
  for (const caller of callers) {
    for (const action of KNOWN) {
      assert.equal(decide(caller as never, action, o, NOW), "not_found", `${String(caller && (caller as { kind?: string }).kind)} ${action}`);
    }
  }
});

test("[w114e39fb-b3] every matrix cell for discovery and submission", () => {
  const { store } = mk();
  for (const action of ["listSessions", "createAssignment"]) {
    // Allowed only with an active session, a grant carrying the scope, and all checks active.
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_FULL }), NOW), "allow", `${action} full`);
    // A grant without the scope: listSessions is allowed on SID_LIMITED, createAssignment is "scope".
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_LIMITED }), NOW), action === "listSessions" ? "allow" : "scope", `${action} limited`);
    // A visible session with a different scope only is still "scope".
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_NOSCOPE }), NOW), "scope", `${action} noscope`);
    // Ungranted, ended, missing and malformed sids are "not_found" (never "scope").
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_UNGRANTED }), NOW), "not_found", `${action} ungranted`);
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_ENDED }), NOW), "not_found", `${action} ended`);
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_MISSING }), NOW), "not_found", `${action} well-formed missing`);
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: "ses_missing" }), NOW), "not_found", `${action} malformed missing`);
    assert.equal(decide(CLIENT_A, action, obj(store, {}), NOW), "not_found", `${action} no sid`);
    // Another client's integration cannot use A's grant.
    assert.equal(decide(CLIENT_B, action, obj(mk({ remote: true }).store, { sid: SID_UNGRANTED }), NOW), "not_found", `${action} foreign client`);
  }
});

test("[w114e39fb-b3] every matrix cell for request status, cancellation, listing and download", () => {
  const { store } = mk();
  for (const action of ["getRequest", "cancelRequest", "listResults"]) {
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_OWN }), NOW), "allow", `${action} own`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_LIMITED }), NOW), "scope", `${action} scope missing`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_FOREIGN }), NOW), "not_found", `${action} foreign`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_ENDED }), NOW), "not_found", `${action} ended`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_UNGRANTED }), NOW), "not_found", `${action} ungranted`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_MISSING }), NOW), "not_found", `${action} missing`);
    assert.equal(decide(CLIENT_A, action, obj(store, { requestId: "req_bad" }), NOW), "not_found", `${action} bad id`);
    assert.equal(decide(CLIENT_A, action, obj(store, {}), NOW), "not_found", `${action} no id`);
    assert.equal(decide(CLIENT_B, action, obj(mk({ remote: true }).store, { requestId: REQ_OWN }), NOW), "not_found", `${action} other client`);
  }

  const dl = (o: Partial<PolicyObj>) => decide(CLIENT_A, "downloadDeliverable", obj(store, o), NOW);
  assert.equal(dl({ requestId: REQ_OWN, artifactId: REL_OPEN }), "allow", "released own result");
  assert.equal(dl({ requestId: REQ_OWN, artifactId: REL_WITHDRAWN }), "not_found", "withdrawn result");
  assert.equal(dl({ requestId: REQ_OWN, artifactId: REL_FOREIGN }), "not_found", "artifact of another request");
  assert.equal(dl({ requestId: REQ_OWN, artifactId: REL_MISSING }), "not_found", "artifact not released");
  assert.equal(dl({ requestId: REQ_OWN, artifactId: "art_bad" }), "not_found", "malformed artifact");
  assert.equal(dl({ requestId: REQ_OWN }), "not_found", "missing artifact id");
  assert.equal(dl({ requestId: REQ_FOREIGN, artifactId: REL_FOREIGN }), "not_found", "foreign request");
  assert.equal(dl({ requestId: REQ_ENDED, artifactId: REL_OPEN }), "not_found", "ended session");
  assert.equal(dl({ requestId: REQ_UNGRANTED, artifactId: REL_OPEN }), "not_found", "ungranted session");
  assert.equal(dl({ requestId: REQ_LIMITED, artifactId: REL_LIMITED }), "scope", "visible released result without scope");
  assert.equal(decide(CLIENT_B, "downloadDeliverable", obj(mk({ remote: true }).store, { requestId: REQ_FOREIGN, artifactId: REL_FOREIGN }), NOW), "allow", "own client result over MCP with remote on");
});

test("[w114e39fb-b3] client never gets owner actions; its own token may be revoked", () => {
  const { store } = mk();
  for (const action of OWNER_ONLY) {
    assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_FULL, requestId: REQ_OWN }), NOW), "not_found", `client ${action}`);
  }
  assert.equal(decide(CLIENT_A, "revokeCredential", obj(store, { credential: LOOK_A }), NOW), "allow", "revoke own token");
  assert.equal(decide(CLIENT_A, "revokeCredential", obj(store), NOW), "allow", "revoke own token by default");
  assert.equal(decide(CLIENT_A, "revokeCredential", obj(store, { credential: LOOK_B }), NOW), "not_found", "revoke another token");
  assert.equal(decide(CLIENT_B, "revokeCredential", obj(store, { credential: LOOK_A }), NOW), "not_found", "other client cannot revoke A's");
  assert.equal(decide(CLIENT_A, "revokeCredential", obj(store, { continuity: undefined }), NOW), "allow", "no continuity answer needed to revoke a credential");
});

test("[w114e39fb-b3f] every client action requires a matching current login fingerprint", () => {
  const { store } = mk();
  for (const action of CLIENT_ACTIONS) {
    const base = baseFor(action);
    assert.equal(decide(CLIENT_A, action, obj(store, { ...base, loginFp: undefined }), NOW), "not_found", `${action} missing loginFp`);
    assert.equal(decide(CLIENT_A, action, obj(store, { ...base, loginFp: "e".repeat(64) }), NOW), "not_found", `${action} mismatched loginFp`);
    assert.equal(decide(CLIENT_A, action, obj(store, { ...base, loginFp: "short" }), NOW), "not_found", `${action} malformed loginFp`);
    assert.equal(decide(CLIENT_A, action, obj(store, base), NOW), "allow", `${action} matching loginFp`);
  }
});

test("[w114e39fb-b3f] every session, request and result action requires continuity same (listSessions may receive not_ready)", () => {
  const { store } = mk();
  const cont = ["undefined", "not_ready", "ended", "weird"] as const;
  const cv = (k: (typeof cont)[number]) => k === "undefined" ? undefined : (k === "weird" ? "weird" : k) as never;

  for (const k of cont) {
    const c = cv(k);
    assert.equal(decide(CLIENT_A, "createAssignment", obj(store, { sid: SID_FULL, continuity: c }), NOW), "not_found", `createAssignment ${k}`);
    for (const action of ["getRequest", "cancelRequest", "listResults"]) {
      assert.equal(decide(CLIENT_A, action, obj(store, { requestId: REQ_OWN, continuity: c }), NOW), "not_found", `${action} ${k}`);
    }
    assert.equal(decide(CLIENT_A, "downloadDeliverable", obj(store, { requestId: REQ_OWN, artifactId: REL_OPEN, continuity: c }), NOW), "not_found", `download ${k}`);
  }
  // listSessions: missing and ended are not_found; not_ready is accepted for a granted session and still checks scope.
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL, continuity: undefined }), NOW), "not_found", "listSessions missing continuity");
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL, continuity: "ended" }), NOW), "not_found", "listSessions ended continuity");
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL, continuity: "not_ready" }), NOW), "allow", "listSessions not_ready with scope");
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_NOSCOPE, continuity: "not_ready" }), NOW), "scope", "listSessions not_ready without scope");
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_UNGRANTED, continuity: "not_ready" }), NOW), "not_found", "listSessions not_ready ungranted");
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL, continuity: "weird" as never }), NOW), "not_found", "listSessions odd continuity");
  // same still works normally.
  assert.equal(decide(CLIENT_A, "createAssignment", obj(store, { sid: SID_FULL, continuity: "same" }), NOW), "allow");
  assert.equal(decide(CLIENT_A, "getRequest", obj(store, { requestId: REQ_OWN, continuity: "same" }), NOW), "allow");
  assert.equal(decide(CLIENT_A, "downloadDeliverable", obj(store, { requestId: REQ_OWN, artifactId: REL_OPEN, continuity: "same" }), NOW), "allow");
});

test("[w114e39fb-b3f] remote MCP needs the remote switch; REST does not", () => {
  const off = mk();
  const on = mk({ remote: true });
  const ownB = (store: PolicyStore) => obj(store, { requestId: REQ_FOREIGN, artifactId: REL_FOREIGN });
  assert.equal(decide(CLIENT_B, "downloadDeliverable", ownB(off.store), NOW), "not_found", "mcp remote off");
  assert.equal(decide(CLIENT_B, "listSessions", obj(off.store, { sid: SID_FULL }), NOW), "not_found", "mcp list remote off");
  assert.equal(decide(CLIENT_B, "downloadDeliverable", ownB(on.store), NOW), "allow", "mcp remote on");
  assert.equal(decide(CLIENT_B, "listSessions", obj(on.store, { sid: SID_FULL }), NOW), "allow", "mcp list remote on");
  assert.equal(decide(CLIENT_A, "downloadDeliverable", obj(off.store, { requestId: REQ_OWN, artifactId: REL_OPEN }), NOW), "allow", "rest ignores remote off");
  assert.equal(callerActive(off.store, CLIENT_B, LOGIN_FP, NOW), false, "callerActive mcp remote off");
  assert.equal(callerActive(on.store, CLIENT_B, LOGIN_FP, NOW), true, "callerActive mcp remote on");
});

test("[w114e39fb-b3f] callerActive checks switch, login fingerprint, remote, credential and integration for the 401", () => {
  const { store } = mk();
  assert.equal(callerActive(store, CLIENT_A, LOGIN_FP, NOW), true, "active caller");
  assert.equal(callerActive(store, CLIENT_A, undefined, NOW), false, "missing loginFp");
  assert.equal(callerActive(store, CLIENT_A, "e".repeat(64), NOW), false, "mismatched loginFp");
  assert.equal(callerActive(store, CLIENT_A, "short", NOW), false, "malformed loginFp");
  for (const now of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(callerActive(store, CLIENT_A, LOGIN_FP, now), false, `clock ${now}`);
  }
  for (const caller of [
    undefined, null, {}, { kind: "owner", login: "0123abcd", fresh: true },
    { kind: "client", integration: INT_A, credential: LOOK_A, via: "bogus" },
    { ...CLIENT_A, credential: "bad" },
  ]) {
    assert.equal(callerActive(store, caller as never, LOGIN_FP, NOW), false, `bad caller ${JSON.stringify(caller)}`);
  }
  assert.equal(callerActive(undefined, CLIENT_A, LOGIN_FP, NOW), false, "no store");
  assert.equal(callerActive(null, CLIENT_A, LOGIN_FP, NOW), false, "null store");
  assert.equal(callerActive({ integrations: () => { throw new Error("boom"); }, credential: () => undefined, request: () => undefined }, CLIENT_A, LOGIN_FP, NOW), false, "throwing store");

  // Expired integration with a valid credential still fails the 401 check, and every action is not_found.
  const expiredInt = baseIntegrations();
  expiredInt.integrations[0]!.expiresAt = NOW;
  const expired = mk({ integ: expiredInt });
  assert.equal(callerActive(expired.store, CLIENT_A, LOGIN_FP, NOW), false, "expired integration");
  for (const action of CLIENT_ACTIONS) {
    assert.equal(decide(CLIENT_A, action, obj(expired.store, baseFor(action)), NOW), "not_found", `expired integration ${action}`);
  }

  // Rotated credential: old lookup gone, new lookup works on the same active integration.
  const rotated = baseIntegrations();
  rotated.integrations[0]!.credentials = [cred(LOOK_NEW)];
  const rot = mk({ integ: rotated });
  assert.equal(callerActive(rot.store, CLIENT_A, LOGIN_FP, NOW), false, "old credential after rotation");
  assert.equal(decide(CLIENT_A, "listSessions", obj(rot.store, { sid: SID_FULL }), NOW), "not_found");
  const rotatedCaller = { ...CLIENT_A, credential: LOOK_NEW } as PolicyCaller;
  assert.equal(callerActive(rot.store, rotatedCaller, LOGIN_FP, NOW), true, "new credential after rotation");
  assert.equal(decide(rotatedCaller, "listSessions", obj(rot.store, { sid: SID_FULL }), NOW), "allow");

  // Integration without grants: caller is active, but no session action is allowed.
  const noGrants = baseIntegrations();
  noGrants.integrations[0]!.grants = [];
  const ng = mk({ integ: noGrants });
  assert.equal(callerActive(ng.store, CLIENT_A, LOGIN_FP, NOW), true, "active caller needs no grants");
  assert.equal(decide(CLIENT_A, "listSessions", obj(ng.store, { sid: SID_FULL }), NOW), "not_found");
  assert.equal(integrationAllows(ng.store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), false);
});

test("[w114e39fb-b3f] integrationAllows checks switch, login fingerprint, integration, session, grant, scope and continuity without a credential", () => {
  const { store } = mk();
  assert.equal(integrationAllows(store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), true, "active integration and grant");

  // No credential is asked: a rotated/revoked/expired credential list does not matter to the dispatch gate.
  const noCred = baseIntegrations();
  noCred.integrations[0]!.credentials = [];
  assert.equal(integrationAllows(mk({ integ: noCred }).store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), true, "credentials empty");
  const deadCreds = baseIntegrations();
  deadCreds.integrations[0]!.credentials = [cred(LOOK_A, { revokedAt: NOW - 1, expiresAt: NOW - 2 })];
  assert.equal(integrationAllows(mk({ integ: deadCreds }).store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), true, "credentials revoked and expired");

  const falseCases: { label: string; run: () => boolean }[] = [];
  {
    const off = mk({ off: true }).store;
    falseCases.push({ label: "store off", run: () => integrationAllows(off, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) });
  }
  {
    const i = baseIntegrations(); i.on = false;
    const s = mk({ integ: i }).store;
    falseCases.push({ label: "switch off", run: () => integrationAllows(s, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) });
  }
  falseCases.push(
    { label: "missing loginFp", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", undefined as never, "same", NOW) },
    { label: "mismatched loginFp", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", "e".repeat(64), "same", NOW) },
    { label: "bad integration id", run: () => integrationAllows(store, "bad-id", SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "unknown integration", run: () => integrationAllows(store, "int_Z2345678901234567890_-", SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "bad sid", run: () => integrationAllows(store, INT_A, "ses_bad", "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "well-formed unknown sid", run: () => integrationAllows(store, INT_A, SID_MISSING, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "ended session", run: () => integrationAllows(store, INT_A, SID_ENDED, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "ungranted session", run: () => integrationAllows(store, INT_A, SID_UNGRANTED, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "scope missing", run: () => integrationAllows(store, INT_A, SID_LIMITED, "requests:create", LOGIN_FP, "same", NOW) },
    { label: "missing continuity", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, undefined, NOW) },
    { label: "not_ready continuity", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "not_ready", NOW) },
    { label: "ended continuity", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "ended", NOW) },
    { label: "bad clock", run: () => integrationAllows(store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NaN) },
    { label: "no store", run: () => integrationAllows(undefined, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "throwing store", run: () => integrationAllows({ integrations: () => { throw new Error("boom"); }, credential: () => undefined, request: () => undefined }, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW) },
    { label: "bad scope", run: () => integrationAllows(store, INT_A, SID_FULL, "bad:scope" as AgentScope, LOGIN_FP, "same", NOW) },
  );
  for (const c of falseCases) assert.equal(c.run(), false, c.label);

  const revoked = baseIntegrations(); revoked.integrations[0]!.revokedAt = NOW - 1;
  assert.equal(integrationAllows(mk({ integ: revoked }).store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), false, "revoked integration");
  const expired = baseIntegrations(); expired.integrations[0]!.expiresAt = NOW;
  assert.equal(integrationAllows(mk({ integ: expired }).store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), false, "expired integration");

  // Every call reads the store again.
  const live = mk();
  assert.equal(integrationAllows(live.store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), true);
  live.integ.integrations[0]!.grants = live.integ.integrations[0]!.grants.filter((g) => g.sid !== SID_FULL);
  assert.equal(integrationAllows(live.store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), false, "grant removed");
  live.integ.integrations[0]!.grants.push(grant(SID_FULL, ["sessions:read"]));
  assert.equal(integrationAllows(live.store, INT_A, SID_FULL, "sessions:read", LOGIN_FP, "same", NOW), true, "grant restored");
});

test("[w114e39fb-b3] switch off, revoked or expired integration and credentials, and a changed lookup deny", () => {
  const off = mk({ off: true });
  const o = obj(off.store, { sid: SID_FULL, requestId: REQ_OWN, artifactId: REL_OPEN });
  for (const action of CLIENT_ACTIONS) {
    assert.equal(decide(CLIENT_A, action, o, NOW), "not_found", `off store ${action}`);
  }
  const noSwitch = mk({ integ: { ...baseIntegrations(), on: false } });
  for (const action of CLIENT_ACTIONS) {
    assert.equal(decide(CLIENT_A, action, obj(noSwitch.store, { sid: SID_FULL, requestId: REQ_OWN, artifactId: REL_OPEN }), NOW), "not_found", `switch off ${action}`);
  }

  for (const bad of [
    { label: "integration revoked", mutate: (i: IntegrationsFile) => { i.integrations[0]!.revokedAt = NOW - 1; } },
    { label: "integration expires now", mutate: (i: IntegrationsFile) => { i.integrations[0]!.expiresAt = NOW; } },
    { label: "credential revoked", mutate: (i: IntegrationsFile) => { i.integrations[0]!.credentials[0]!.revokedAt = NOW - 1; } },
    { label: "credential expires now", mutate: (i: IntegrationsFile) => { i.integrations[0]!.credentials[0]!.expiresAt = NOW; } },
  ]) {
    const integ = baseIntegrations();
    bad.mutate(integ);
    const { store } = mk({ integ });
    for (const action of CLIENT_ACTIONS) {
      assert.equal(callerActive(store, CLIENT_A, LOGIN_FP, NOW), false, `${bad.label} callerActive`);
      assert.equal(decide(CLIENT_A, action, obj(store, { sid: SID_FULL, requestId: REQ_OWN, artifactId: REL_OPEN }), NOW), "not_found", `${bad.label} ${action}`);
    }
  }

  // A lookup that belongs to integration B cannot be used with caller integration A, and a lookup with no credential denies.
  const { store } = mk();
  assert.equal(decide({ ...CLIENT_A, credential: LOOK_B }, "listSessions", obj(store, { sid: SID_FULL }), NOW), "not_found", "lookup of another integration");
  assert.equal(decide({ ...CLIENT_A, credential: "f".repeat(16) }, "listSessions", obj(store, { sid: SID_FULL }), NOW), "not_found", "unknown lookup");
  // Owner is not an integration client and does not need the switch.
  assert.equal(decide(OWNER_PLAIN, "listSessions", obj(mk({ off: true }).store, { sid: SID_FULL }), NOW), "allow");
});

test("[w114e39fb-b3] each call reads the store again (no carried decision)", () => {
  const { integ, store } = mk();
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL }), NOW), "allow");
  integ.integrations[0]!.grants = integ.integrations[0]!.grants.filter((g) => g.sid !== SID_FULL);
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL }), NOW), "not_found", "grant removed");
  integ.integrations[0]!.grants.push(grant(SID_FULL, ["sessions:read"]));
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL }), NOW), "allow", "grant restored");
  assert.equal(decide(CLIENT_A, "createAssignment", obj(store, { sid: SID_FULL }), NOW), "scope", "scope narrowed");
  integ.on = false;
  assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL }), NOW), "not_found", "switch turned off");
});

test("[w114e39fb-b3] bad clock and missing store deny clients without throwing", () => {
  const { store } = mk();
  for (const now of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(decide(CLIENT_A, "listSessions", obj(store, { sid: SID_FULL }), now), "not_found", `clock ${now}`);
  }
  assert.equal(decide(CLIENT_A, "listSessions", { loginFp: LOGIN_FP, continuity: "same", sid: SID_FULL }, NOW), "not_found", "no object");
  assert.equal(decide(CLIENT_A, "listSessions", null, NOW), "not_found", "null object");
  assert.equal(decide(CLIENT_A, "listSessions", { store: { integrations: () => { throw new Error("boom"); } } } as never, NOW), "not_found", "throwing store");
});
