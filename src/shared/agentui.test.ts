// w114e39fb-b8c: the owner's Integrations messages (design 8.1-8.3, 9.1, 10, 11; A3, A8).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGENTS_AUDIT_FIELD_KEYS, AGENTS_AUDIT_MAX, AGENTS_NOTES, AGENTS_CHANGE_MAX_BYTES, AGENTS_CLIENT_MAX_BYTES,
  AGENTS_CLIENT_TYPES, AGENTS_FILES_MAX, AGENTS_GRANTS_MAX, AGENTS_INTEGRATIONS_MAX, AGENTS_PROXIES_MAX,
  AGENTS_RELEASES_MAX, AGENTS_REQUESTS_MAX, AGENTS_REVIEWERS_MAX, AGENTS_SERVER_MAX_BYTES, AGENTS_SESSIONS_MAX,
  AGENTS_CLIENTS_MAX, isRemoteRedirect,
  isAgentsClientType, parseAgentsChangeAnswer, parseAgentsChangeBody, parseAgentsClientMsg, parseAgentsServerMsg,
  type AgentsAuditFieldKey, type AgentsChange, type AgentsClientMsg, type AgentsRequestMsg, type AgentsRequestRow, type AgentsStateMsg,
} from "./agentui.ts";
import { AGENT_API_SCOPES, ASSIGNMENT_TEXT_MAX } from "./agentapi.ts";
import {
  AGENT_PORT_MAX, AGENT_PORT_MIN, AUDIT_EVENT_FIELDS, GRANTS_MAX_PER_INTEGRATION, INTEGRATIONS_MAX, PROXIES_MAX, RELEASES_MAX,
} from "../server/agentapi/store.ts";

const id = (p: string, n: number): string => `${p}_${String(n).padStart(22, "A")}`;
const INT = id("int", 1);
const REQ = id("req", 1);
const SES = id("ses", 1);
const ART = id("art", 1);
const OP = "0123456789abcdef";
const HEX = "a".repeat(64);
const TOKEN = `hrat_0123456789abcdef_${"A".repeat(43)}`;
const CLI = id("cli", 1);
const json = (v: unknown): string => JSON.stringify(v);
const bytes = (s: string): number => new TextEncoder().encode(s).length;

// --- ws client ----------------------------------------------------------------------------------
const CLIENT: AgentsClientMsg[] = [
  { t: "agents.sub" },
  { t: "agents.request", id: REQ },
  { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: HEX, closeApproval: true },
  { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: HEX, closeApproval: false, reviewer: "reviewer" },
  { t: "agents.reject", op: OP, id: REQ, rev: 1 },
  { t: "agents.resolve", op: OP, id: REQ, rev: 2, how: "running" },
  { t: "agents.resolve", op: OP, id: REQ, rev: 2, how: "again" },
  { t: "agents.resolve", op: OP, id: REQ, rev: 2, how: "close" },
  { t: "agents.stop", op: OP, id: REQ },
  { t: "agents.release", op: OP, id: REQ, rev: 3, files: [{ assignment: "0a1b2c3d", version: 1, index: 0, hash: HEX }] },
  { t: "agents.unrelease", op: OP, id: REQ, artifact: ART },
  { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [{ sid: SES, scopes: ["sessions:read"] }] },
  { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [] },
  { t: "agents.narrow", op: OP, integration: INT, rev: 1, limits: { open: 1, perDay: 5 }, expiresAt: 1000 },
  { t: "agents.revoke", op: OP, integration: INT },
  { t: "agents.delete", op: OP, integration: INT },
  { t: "agents.off", op: OP },
  { t: "agents.remote_off", op: OP },
  { t: "agents.client_remove", op: OP, client: CLI },
];

test("every client message round-trips; every client type has one", () => {
  for (const m of CLIENT) assert.deepEqual(parseAgentsClientMsg(json(m)), m, m.t);
  assert.deepEqual([...new Set(CLIENT.map((m) => m.t))].sort(), [...AGENTS_CLIENT_TYPES].sort());
  for (const t of AGENTS_CLIENT_TYPES) assert.ok(isAgentsClientType(t));
  assert.ok(!isAgentsClientType("agents.state") && !isAgentsClientType("__proto__") && !isAgentsClientType(1));
});

test("client: an extra or a missing field is refused", () => {
  const optional = new Set(["reviewer", "grants", "limits", "expiresAt"]);
  for (const m of CLIENT) {
    assert.equal(parseAgentsClientMsg(json({ ...m, extra: 1 })), undefined, `${m.t} extra`);
    for (const k of Object.keys(m).filter((k) => k !== "t" && !optional.has(k))) {
      const less: Record<string, unknown> = { ...m };
      delete less[k];
      assert.equal(parseAgentsClientMsg(json(less)), undefined, `${m.t} without ${k}`);
    }
  }
});

test("client: hostile and oversized values are refused", () => {
  const bad: unknown[] = [
    null, [], "agents.sub", { t: "agents.nope" }, { t: "constructor" },
    { t: "agents.request", id: "req_short" }, { t: "agents.request", id: INT },
    { t: "agents.approve", op: "x", id: REQ, rev: 1, digest: HEX, closeApproval: true },
    { t: "agents.approve", op: OP, id: REQ, rev: 0, digest: HEX, closeApproval: true },
    { t: "agents.approve", op: OP, id: REQ, rev: 1.5, digest: HEX, closeApproval: true },
    { t: "agents.approve", op: OP, id: REQ, rev: "1", digest: HEX, closeApproval: true },
    { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: "A".repeat(64), closeApproval: true },
    { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: HEX, closeApproval: "yes" },
    { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: HEX, closeApproval: true, reviewer: null },
    { t: "agents.approve", op: OP, id: REQ, rev: 1, digest: HEX, closeApproval: true, reviewer: "a b" },
    { t: "agents.resolve", op: OP, id: REQ, rev: 1, how: "final" },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: [] },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: [{ assignment: "0a1b2c3d", version: 0, index: 0, hash: HEX }] },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: [{ assignment: "w0a1b2c3d", version: 1, index: 0, hash: HEX }] },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: [{ assignment: "0a1b2c3d", version: 1, index: 0, hash: HEX, path: "/etc/passwd" }] },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: [0, 0].map(() => ({ assignment: "0a1b2c3d", version: 1, index: 0, hash: HEX })) },
    { t: "agents.release", op: OP, id: REQ, rev: 1, files: Array.from({ length: AGENTS_RELEASES_MAX + 1 }, (_, i) => ({ assignment: "0a1b2c3d", version: 1, index: i, hash: HEX })) },
    { t: "agents.unrelease", op: OP, id: REQ, artifact: REQ },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1 },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [{ sid: SES, scopes: [] }] },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [{ sid: SES, scopes: ["admin"] }] },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [{ sid: SES, scopes: ["sessions:read", "sessions:read"] }] },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: [0, 0].map(() => ({ sid: SES, scopes: ["sessions:read"] })) },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, grants: Array.from({ length: AGENTS_GRANTS_MAX + 1 }, (_, i) => ({ sid: id("ses", i), scopes: ["sessions:read"] })) },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, limits: { open: 11, perDay: 1 } },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, limits: { open: 1, perDay: 51 } },
    { t: "agents.narrow", op: OP, integration: INT, rev: 1, expiresAt: -1 },
    { t: "agents.client_remove", op: OP, client: INT }, { t: "agents.client_remove", op: OP, client: "cli_short" },
    { t: "agents.remote_off", op: "x" },
  ];
  for (const m of bad) assert.equal(parseAgentsClientMsg(json(m)), undefined, json(m));
  assert.equal(parseAgentsClientMsg("{"), undefined);
  assert.equal(parseAgentsClientMsg(`{"t":"agents.sub"}${" ".repeat(AGENTS_CLIENT_MAX_BYTES)}`), undefined);
  // the largest legal message fits
  const big = { t: "agents.release", op: OP, id: REQ, rev: Number.MAX_SAFE_INTEGER, files: Array.from({ length: AGENTS_RELEASES_MAX }, (_, i) => ({ assignment: "0a1b2c3d", version: Number.MAX_SAFE_INTEGER, index: i, hash: HEX })) };
  assert.ok(parseAgentsClientMsg(json(big)));
});

// --- ws server ----------------------------------------------------------------------------------
/** The longest legal text of `n` UTF-16 units / code points that costs the most bytes. */
const wide = (n: number): string => "\u{1F600}".repeat(Math.floor(n / 2)) + "a".repeat(n % 2);
const letters = (n: number): string => "\u{20000}".repeat(n); // 4 bytes, \p{L}: a legal title character
const name64 = (n: number): string => `s${String(n).padStart(63, "0")}`;

/** What the server really writes under each audit key. */
const SAMPLE: Record<AgentsAuditFieldKey, string | number> = {
  integration: INT, session: SES, request: REQ, artifact: ART, assignment: "0a1b2c3d", credential: OP, version: 2,
  action: "createAssignment", via: "rest", state: "pending_approval", reason: "fresh_login", peer: "loopback",
};
/** The longest legal value under each key. */
const LONGEST: Record<AgentsAuditFieldKey, string | number> = {
  ...SAMPLE, version: Number.MAX_SAFE_INTEGER, action: `a${"A".repeat(31)}`, via: "v".repeat(32), state: "s".repeat(32),
  reason: "r".repeat(32), peer: "p".repeat(32),
};

function fullState(): AgentsStateMsg {
  return {
    t: "agents.state", on: true, paused: "login_changed", notice: "foreign_change", unsaved: true,
    listen: { port: AGENT_PORT_MAX, publicName: `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`, proxies: ["10.100.100.101", "10.100.100.102", "10.100.100.103", "fd00:1111:2222:3333:4444:5555:6666:7778"] },
    proxy: { address: "a".repeat(253), usable: false, why: "not_wireguard" },
    remote: {
      on: true, url: `https://${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}/mcp`, why: "files",
      clients: Array.from({ length: AGENTS_CLIENTS_MAX }, (_, i) => ({
        clientId: id("cli", i), integration: INT, label: "一".repeat(80), redirectUri: `https://a.example/${"p".repeat(494)}`, createdAt: 8_640_000_000_000_000,
      })),
    },
    limits: { openAll: 20, openNow: 20, perDayAll: 100, dayNow: 100 },
    integrations: Array.from({ length: AGENTS_INTEGRATIONS_MAX }, (_, i) => ({
      id: id("int", i), rev: 9, label: "一".repeat(80), createdAt: 1, expiresAt: 2, revokedAt: 3, previousTokenEndsAt: 4,
      lastUse: { at: 5, peer: "loopback" as const }, limits: { open: 10, perDay: 50 }, openNow: 10, dayNow: 50,
      grants: Array.from({ length: AGENTS_GRANTS_MAX }, (_, g) => ({ sid: id("ses", g), session: name64(g), scopes: [...AGENT_API_SCOPES], state: "not_ready" as const })),
    })),
    sessions: Array.from({ length: AGENTS_SESSIONS_MAX }, (_, i) => ({ name: name64(i), ready: false })),
    requests: Array.from({ length: AGENTS_REQUESTS_MAX }, (_, i) => ({
      id: id("req", i), rev: 9, integration: INT, label: "一".repeat(80), sid: SES, session: name64(1), title: letters(80),
      state: "pending_approval" as const, createdAt: 8_640_000_000_000_000, updatedAt: 8_640_000_000_000_000, expiresAt: 8_640_000_000_000_000,
      requiredAction: "owner_approval" as const, assignment: "0a1b2c3d", delivery: "unconfirmed" as const, released: AGENTS_RELEASES_MAX,
      note: "session_ended" as const,
    })),
    more: true,
    audit: Array.from({ length: AGENTS_AUDIT_MAX }, () => ({
      at: 8_640_000_000_000_000, event: "e".repeat(64), correlationId: "c".repeat(128),
      fields: LONGEST,
    })),
  };
}

const fileName = (): string => letters(120);
function fullRequest(): AgentsRequestMsg {
  return {
    t: "agents.request", id: REQ, rev: 9, integration: INT, label: "一".repeat(80), sid: SES, session: name64(1),
    state: "pending_approval", createdAt: 1, updatedAt: 2, expiresAt: 3, note: "switched_off",
    content: { title: letters(80), brief: "\u{1F600}".repeat(ASSIGNMENT_TEXT_MAX - 1), expectedOutcome: "x", priority: "normal", review: true },
    digest: HEX,
    reviewers: Array.from({ length: AGENTS_REVIEWERS_MAX }, (_, i) => ({ key: `r${String(i).padStart(40, "0")}`, name: wide(40), role: wide(40) })),
    actions: ["approve", "reject", "running", "again", "close", "stop", "release"],
    requiredAction: "owner_approval", assignment: "0a1b2c3d", delivery: "typed", progress: { partsDone: 1, partsTotal: 2 },
    cancel: { at: 1, by: "client", effect: "stop_not_delivered", stopped: "reported" },
    approval: { at: 1, closeApproval: true, reviewer: "reviewer" },
    files: Array.from({ length: AGENTS_FILES_MAX }, (_, i) => ({ assignment: "0a1b2c3d", version: 1, index: i, hash: HEX, name: fileName(), size: Number.MAX_SAFE_INTEGER })),
    releases: Array.from({ length: AGENTS_RELEASES_MAX }, (_, i) => ({
      artifactId: id("art", i), assignment: "0a1b2c3d", version: 1, index: i, name: fileName(), size: 1, hash: HEX,
      mediaType: "text/plain; charset=utf-8", releasedAt: 1, withdrawnAt: 2,
    })),
    more: true,
  };
}

const minimalRequest: AgentsRequestMsg = {
  t: "agents.request", id: REQ, rev: 1, integration: INT, label: "My assistant", sid: SES, session: "shop",
  state: "needs_inspection", createdAt: 1, updatedAt: 1, expiresAt: null, content: null, reviewers: [],
  actions: ["close"], requiredAction: null, delivery: null, files: [], releases: [],
};

test("server messages at every cap parse and fit the frame limit", () => {
  for (const m of [fullState(), fullRequest()]) {
    const raw = json(m);
    assert.ok(bytes(raw) <= AGENTS_SERVER_MAX_BYTES, `${m.t} ${bytes(raw)}`);
    assert.deepEqual(parseAgentsServerMsg(raw), m, m.t);
  }
  assert.ok(AGENTS_SERVER_MAX_BYTES <= 512 * 1024); // the work answers' cap (WORK_ANSWER_MAX_BYTES)
});

test("notes, unsaved and a deleted assistant (no label)", () => {
  assert.deepEqual(AGENTS_NOTES, ["relay_stopped", "queue_full", "waited", "switched_off", "login_changed", "session_ended", "not_started", "access_ended"]);
  const s = fullState();
  const { label: _l, ...row } = s.requests[0]!;
  const { label: _r, ...req } = minimalRequest;
  for (const note of AGENTS_NOTES) {
    for (const m of [{ ...s, requests: [{ ...row, note }] }, { ...req, note }]) assert.deepEqual(parseAgentsServerMsg(json(m)), m, note);
  }
  for (const m of [{ ...s, requests: [{ ...row, note: "because" }] }, { ...req, note: "" }, { ...s, unsaved: false }]) {
    assert.equal(parseAgentsServerMsg(json(m)), undefined);
  }
});

test("files come back newest version first", () => {
  const f = (version: number, index: number) => ({ assignment: "0a1b2c3d", version, index, hash: HEX, name: "a.txt", size: 1 });
  const m = { ...minimalRequest, files: [f(1, 0), f(3, 0), f(2, 0), f(3, 1)] };
  const got = parseAgentsServerMsg(json(m)) as AgentsRequestMsg;
  assert.deepEqual(got.files, [f(3, 0), f(3, 1), f(2, 0), f(1, 0)]);
});

test("server messages in their smallest form round-trip", () => {
  const empty: AgentsStateMsg = {
    t: "agents.state", on: false, proxy: { usable: true }, limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 },
    integrations: [], sessions: [], requests: [], audit: [],
  };
  const results = [
    { t: "agents.result", ok: true, op: OP },
    { t: "agents.result", ok: false, op: OP, code: "changed" },
    { t: "agents.result", ok: false, code: "not_found", id: REQ },
    { t: "agents.result", ok: false, code: "failed" },
  ];
  for (const m of [empty, minimalRequest, ...results]) assert.deepEqual(parseAgentsServerMsg(json(m)), m, json(m));
});

test("server: lists over their cap are refused", () => {
  const s = fullState();
  const over = <T>(a: T[]): T[] => [...a, a[0]!];
  const states: unknown[] = [
    { ...s, integrations: over(s.integrations) },
    { ...s, sessions: over(s.sessions) },
    { ...s, requests: over(s.requests) },
    { ...s, audit: over(s.audit) },
    { ...s, listen: { ...s.listen, proxies: over(s.listen!.proxies) } },
    { ...s, integrations: [{ ...s.integrations[0], grants: over(s.integrations[0]!.grants) }] },
  ];
  const r = fullRequest();
  const requests: unknown[] = [
    { ...r, reviewers: over(r.reviewers) },
    { ...r, files: over(r.files) },
    { ...r, releases: over(r.releases) },
  ];
  for (const m of [...states, ...requests]) assert.equal(parseAgentsServerMsg(json(m)), undefined);
  assert.equal(parseAgentsServerMsg(json(minimalRequest) + " ".repeat(AGENTS_SERVER_MAX_BYTES)), undefined);
});

/** Every plain object in a value, with a setter for a changed copy of the whole value. */
function* objects(v: unknown, rebuild: (x: unknown) => unknown = (x) => x): Generator<[Record<string, unknown>, (x: unknown) => unknown]> {
  if (Array.isArray(v)) {
    if (v.length > 0) yield* objects(v[0], (x) => rebuild([x, ...v.slice(1)]));
  } else if (typeof v === "object" && v !== null) {
    yield [v as Record<string, unknown>, rebuild];
    for (const [k, child] of Object.entries(v)) yield* objects(child, (x) => rebuild({ ...v, [k]: x }));
  }
}

test("server: no object at any depth takes an unknown field (so none can carry a token)", () => {
  let seen = 0;
  for (const m of [fullState(), fullRequest(), { t: "agents.result", ok: true, op: OP }]) {
    for (const [o, rebuild] of objects(m)) {
      for (const k of ["token", "clientToken", "loginToken", "sha256", "extra"]) {
        assert.equal(parseAgentsServerMsg(json(rebuild({ ...o, [k]: TOKEN }))), undefined, `${m.t} ${Object.keys(o).join()} +${k}`);
        seen++;
      }
    }
  }
  assert.ok(seen > 50);
});

/** Replace every string leaf, one at a time. */
function* strings(v: unknown, rebuild: (x: unknown) => unknown = (x) => x): Generator<[string, (x: string) => unknown]> {
  if (typeof v === "string") yield [v, rebuild];
  else if (Array.isArray(v)) { if (v.length > 0) yield* strings(v[0], (x) => rebuild([x, ...v.slice(1)])); }
  else if (typeof v === "object" && v !== null) {
    for (const [k, child] of Object.entries(v)) yield* strings(child, (x) => rebuild({ ...v, [k]: x }));
  }
}

test("server: a token in any string field is refused or removed", () => {
  let seen = 0;
  for (const m of [fullState(), fullRequest(), { t: "agents.result", ok: false, op: OP, code: "failed", id: REQ }]) {
    for (const [old, rebuild] of strings(m)) {
      for (const hostile of [TOKEN, `x ${TOKEN} y`]) {
        const got = parseAgentsServerMsg(json(rebuild(hostile)));
        assert.ok(got === undefined || !json(got).includes("hrat_"), `${m.t}: field with ${old.slice(0, 20)}`);
        seen++;
      }
    }
  }
  assert.ok(seen > 80);
  // the bare prefix in free text is not a token: a brief may talk about it
  const ok = { ...fullRequest(), content: { ...fullRequest().content!, brief: "Explain the hrat_ prefix" } };
  assert.ok(parseAgentsServerMsg(json(ok)));
});

test("server: hostile values are refused", () => {
  const s = fullState();
  const r = fullRequest();
  const row = s.requests[0]!;
  const bad: unknown[] = [
    { ...s, on: "yes" }, { ...s, paused: "tired" }, { ...s, notice: "x" }, { ...s, more: false },
    { ...s, limits: { ...s.limits, openNow: -1 } },
    { ...s, listen: { port: 80, proxies: [] } },
    { ...s, proxy: undefined }, { ...s, proxy: { usable: false } }, { ...s, proxy: { usable: true, why: "loopback" } },
    { ...s, proxy: { usable: false, why: "no" } }, { ...s, proxy: { usable: true, address: "a b" } }, { ...s, proxy: { usable: true, address: "a".repeat(254) } },
    { ...s, integrations: [{ ...s.integrations[0], label: "a‮b" }] },
    { ...s, integrations: [s.integrations[0], s.integrations[0]] },
    { ...s, sessions: [{ name: "../x", ready: true }] },
    { ...s, requests: [{ ...row, state: "done" }] },
    { ...s, requests: [{ ...row, released: AGENTS_RELEASES_MAX + 1 }] },
    { ...s, audit: [{ ...s.audit[0], fields: { token: "x" } }] },
    { ...r, digest: undefined }, // "approve" is offered without a digest
    { ...r, actions: ["reject"] }, // a digest without "approve"
    { ...r, content: null },
    { ...r, state: "queued" },
    { ...r, actions: ["approve", "approve"] },
    { ...r, actions: ["delete"] },
    { ...r, releases: [{ ...r.releases[0], mediaType: "text/html\r\n" }] },
    { t: "agents.result", ok: true }, { t: "agents.result", ok: true, op: OP, code: "failed" },
    { t: "agents.result", ok: false, op: OP }, { t: "agents.result", ok: false, op: OP, code: "nope" },
    { t: "agents.sub" },
  ];
  for (const m of bad) assert.equal(parseAgentsServerMsg(json(m)), undefined, json(m).slice(0, 200));
});

// --- client text never costs the owner the whole message (sec P1) --------------------------------
const stateOf = (v: unknown): AgentsStateMsg => parseAgentsServerMsg(json(v)) as AgentsStateMsg;
const requestOf = (v: unknown): AgentsRequestMsg => parseAgentsServerMsg(json(v)) as AgentsRequestMsg;

test("a bad row title is left out, the rest of the state stays", () => {
  const s = fullState();
  const { title: _t, ...bare } = s.requests[0]!;
  // a token; an unassigned code point (what a newer letter is to an older browser); markup; not a string
  for (const title of [TOKEN, "a\u0378", "<img src=x>", "a\nb", "", 5, null]) {
    const got = stateOf({ ...s, requests: [{ ...bare, title }, s.requests[1]] });
    assert.deepEqual(got?.requests, [bare, s.requests[1]], String(title));
    assert.equal(got.integrations.length, s.integrations.length);
  }
});

test("bad content becomes null and takes approve and the digest with it", () => {
  const r = fullRequest();
  const { digest: _d, ...rest } = r;
  const c = r.content!;
  const bad: unknown[] = [
    { ...c, brief: "a\u202eb" }, { ...c, brief: `x ${TOKEN}` }, { ...c, brief: "a".repeat(ASSIGNMENT_TEXT_MAX + 1) },
    { ...c, brief: "a\u0378" }, { ...c, title: "a\nb" }, { ...c, priority: "high" }, { ...c, expectedOutcome: 1 },
    { ...c, review: undefined }, "text", [],
  ];
  for (const content of bad) {
    const got = requestOf({ ...r, content });
    assert.deepEqual(got, { ...rest, content: null, actions: r.actions.filter((a) => a !== "approve") }, json(content).slice(0, 80));
  }
});

test("a file with a bad name is dropped and more is set", () => {
  const f = { assignment: "0a1b2c3d", version: 1, index: 0, hash: HEX, name: "a.txt", size: 1 };
  const rel = { artifactId: ART, assignment: "0a1b2c3d", version: 1, index: 0, name: "a.txt", size: 1, mediaType: "text/plain", hash: HEX, releasedAt: 1 };
  for (const name of ["../etc/passwd", TOKEN, "a\nb", "", 7]) {
    const files = requestOf({ ...minimalRequest, files: [{ ...f, index: 1, name }, f] });
    assert.deepEqual(files, { ...minimalRequest, files: [f], more: true }, `file ${String(name)}`);
    const releases = requestOf({ ...minimalRequest, releases: [{ ...rel, artifactId: id("art", 2), name }, rel] });
    assert.deepEqual(releases, { ...minimalRequest, releases: [rel], more: true }, `release ${String(name)}`);
  }
});

test("a bad audit row is dropped; each key takes only its own kind of value", () => {
  const s = fullState();
  const good = { at: 1, event: "denial", correlationId: "c-1", fields: SAMPLE };
  const rows = (row: unknown) => stateOf({ ...s, audit: [row, good] })?.audit;
  assert.deepEqual(stateOf({ ...s, audit: [good] }).audit, [good]);
  const hostile: Record<string, unknown[]> = {
    integration: [SES, "shop"], session: [INT, "shop"], request: [INT], artifact: [REQ], assignment: [REQ, "0a1b2c3"],
    credential: ["0123", TOKEN, "A".repeat(43)], version: ["2", 0, 1.5],
    action: ["Delete", "a b", "a".repeat(33)], via: ["A login token here", 1], state: ["a\nb", "x".repeat(33)],
    reason: ["x".repeat(43), null, true, "Failed: ENOENT /home/x"], peer: ["10.0.0.1"],
  };
  assert.deepEqual(Object.keys(hostile).sort(), [...AGENTS_AUDIT_FIELD_KEYS].sort());
  for (const [key, values] of Object.entries(hostile)) {
    for (const value of values) assert.deepEqual(rows({ ...good, fields: { [key]: value } }), [good], `${key}=${String(value)}`);
  }
  for (const row of [null, "row", { ...good, at: -1 }, { ...good, event: "No" }, { ...good, correlationId: "a b" }, { at: 1 }]) {
    assert.deepEqual(rows(row), [good], json(row));
  }
});

test("removing does not launder: unknown fields, bad ids and over-long lists still refuse the message", () => {
  const s = fullState();
  const r = fullRequest();
  const f = { assignment: "0a1b2c3d", version: 1, index: 0, hash: HEX, name: "../x", size: 1 };
  const bad: unknown[] = [
    { ...minimalRequest, files: [{ ...f, path: "/etc/passwd" }] }, { ...minimalRequest, files: [{ ...f, hash: "x" }] },
    { ...minimalRequest, files: Array.from({ length: AGENTS_FILES_MAX + 1 }, (_, i) => ({ ...f, index: i })) },
    { ...minimalRequest, files: [f], more: false },
    { ...r, content: { ...r.content, priority: "high", extra: 1 } },
    { ...r, content: { ...r.content, priority: "high" }, digest: "x", actions: "approve" },
    { ...s, requests: [{ ...s.requests[0], title: TOKEN, id: INT }] },
    { ...s, audit: [{ ...s.audit[0], at: -1, extra: 1 }] }, { ...s, audit: [{ ...s.audit[0], fields: { token: "x" } }] },
    { ...s, audit: Array.from({ length: AGENTS_AUDIT_MAX + 1 }, () => ({})) },
  ];
  for (const m of bad) assert.equal(parseAgentsServerMsg(json(m)), undefined, json(m).slice(0, 200));
});

test("the caps and audit fields cover what the store keeps", () => {
  assert.equal(AGENTS_INTEGRATIONS_MAX, INTEGRATIONS_MAX);
  assert.equal(AGENTS_GRANTS_MAX, GRANTS_MAX_PER_INTEGRATION);
  assert.equal(AGENTS_PROXIES_MAX, PROXIES_MAX);
  assert.equal(AGENTS_RELEASES_MAX, RELEASES_MAX);
  for (const [event, fields] of Object.entries(AUDIT_EVENT_FIELDS)) {
    for (const f of fields) assert.ok((AGENTS_AUDIT_FIELD_KEYS as readonly string[]).includes(f), `${event}.${f}`);
    const row = { at: 1, event, correlationId: "01890000-aaaa-7000-8000-000000000000", fields: Object.fromEntries(fields.map((f) => [f, SAMPLE[f as AgentsAuditFieldKey]])) };
    assert.deepEqual(stateOf({ ...fullState(), audit: [row] })?.audit, [row], event);
  }
});

// --- POST /api/agents/change ---------------------------------------------------------------------
const GRANT = { session: "shop", scopes: ["sessions:read", "requests:create"] };
const CHANGES: AgentsChange[] = [
  { kind: "on" },
  { kind: "create", label: "My assistant", days: 90, grants: [GRANT as never] },
  { kind: "create", label: "My assistant", days: 1, grants: [], limits: { open: 3, perDay: 20 } },
  { kind: "widen", integration: INT, rev: 1, grants: [GRANT as never] },
  { kind: "extend", integration: INT, rev: 1, days: 365 },
  { kind: "rotate", integration: INT, rev: 1, overlapHours: 0 },
  { kind: "rotate", integration: INT, rev: 1, overlapHours: 24, days: 30 },
  { kind: "limits", integration: INT, rev: 1, open: 10, perDay: 50 },
  { kind: "listen", port: AGENT_PORT_MIN, proxies: [] },
  { kind: "listen", port: 8790, publicName: "relay.example.net", proxies: [] },
  { kind: "listen", port: 8790, publicName: "relay.example.net", proxies: ["10.0.0.2", "fd00::2"] },
  { kind: "continue" },
  { kind: "remote_on" },
  { kind: "client_add", integration: INT, rev: 1, label: "My laptop", redirectUri: "http://127.0.0.1:8765/callback" },
  { kind: "client_add", integration: INT, rev: 1, label: "Web", redirectUri: "https://app.example/cb?x=1" },
];
const body = (change: unknown, loginToken: unknown = "login-SENTINEL-w114"): string => json({ loginToken, change });

test("every change body round-trips; extra, missing, oversized and hostile values are refused", () => {
  for (const c of CHANGES) assert.deepEqual(parseAgentsChangeBody(body(c)), { loginToken: "login-SENTINEL-w114", change: c }, json(c));
  const optional = new Set(["limits", "days", "publicName"]);
  for (const c of CHANGES) {
    assert.equal(parseAgentsChangeBody(body({ ...c, extra: 1 })), undefined, c.kind);
    for (const k of Object.keys(c)) {
      if (optional.has(k) && !(k === "days" && (c.kind === "create" || c.kind === "extend"))) continue;
      const less: Record<string, unknown> = { ...c };
      delete less[k];
      assert.equal(parseAgentsChangeBody(body(less)), undefined, `${c.kind} without ${k}`);
    }
  }
  const listen = { kind: "listen", port: 8790, publicName: "relay.example.net", proxies: ["10.0.0.2"] };
  const create = { kind: "create", label: "x", days: 1, grants: [GRANT] };
  const bad: unknown[] = [
    { kind: "off" }, { kind: "remote", on: true }, { kind: "remote_off" }, { kind: "client_remove", client: CLI },
    { kind: "client_add", integration: INT, rev: 1, label: " x", redirectUri: "https://a.example/cb" },
    { kind: "client_add", integration: INT, rev: 1, label: "x", redirectUri: "http://a.example/cb" },
    { ...create, label: "" }, { ...create, label: " x" }, { ...create, label: "a".repeat(81) }, { ...create, label: "a\nb" }, { ...create, label: TOKEN },
    { ...create, days: 0 }, { ...create, days: 366 }, { ...create, days: 1.5 },
    { ...create, grants: [{ session: "../x", scopes: ["sessions:read"] }] },
    { ...create, grants: [{ sid: SES, scopes: ["sessions:read"] }] },
    { ...create, grants: [GRANT, GRANT] },
    { ...create, grants: Array.from({ length: 6 }, (_, i) => ({ session: `s${i}`, scopes: ["sessions:read"] })) },
    { kind: "widen", integration: INT, rev: 1, grants: [] },
    { kind: "rotate", integration: INT, rev: 1, overlapHours: 2 },
    { kind: "limits", integration: INT, rev: 1, open: 0, perDay: 1 },
    { ...listen, port: 80 }, { ...listen, port: AGENT_PORT_MAX + 1 },
    { ...listen, publicName: "localhost" }, { ...listen, publicName: "127.0.0.1" }, { ...listen, publicName: "a/b" }, { ...listen, publicName: undefined },
    { ...listen, address: "10.0.0.1" }, // the address is config.json `host`, never set here
    { ...listen, proxies: ["0.0.0.0"] }, { ...listen, proxies: ["::"] }, { ...listen, proxies: ["10.0.0.01"] },
    { ...listen, proxies: ["host"] }, { ...listen, proxies: ["fe80::1%eth0"] },
    { ...listen, proxies: ["10.0.0.0/24"] }, { ...listen, proxies: ["10.0.0.2", "10.0.0.2"] }, { ...listen, proxies: ["1:2"] },
    { ...listen, proxies: [1, 2, 3, 4, 5].map((n) => `10.0.0.${n}`) },
  ];
  for (const c of bad) assert.equal(parseAgentsChangeBody(body(c)), undefined, json(c));
  for (const t of ["", "a".repeat(513), "a\nb", 1, null]) assert.equal(parseAgentsChangeBody(body({ kind: "on" }, t)), undefined, String(t));
  assert.equal(parseAgentsChangeBody(json({ loginToken: "x", change: { kind: "on" }, more: 1 })), undefined);
  assert.equal(parseAgentsChangeBody(json({ change: { kind: "on" } })), undefined);
  assert.equal(parseAgentsChangeBody(body({ kind: "on" }) + " ".repeat(AGENTS_CHANGE_MAX_BYTES)), undefined);
  // the largest legal body fits
  const largest = { kind: "create", label: "一".repeat(80), days: 365, limits: { open: 10, perDay: 50 }, grants: Array.from({ length: 5 }, (_, i) => ({ session: name64(i), scopes: [...AGENT_API_SCOPES] })) };
  assert.ok(parseAgentsChangeBody(body(largest, "一".repeat(512))));
});

test("IPv6 proxy addresses come back in the form Node reports; `::` is refused in any spelling", () => {
  const listen = (proxies: string[]) => ({ kind: "listen", port: 8790, publicName: "relay.example.net", proxies });
  for (const spelled of ["FD00::2", "fd00:0::2", "fd00:0000:0000:0000:0000:0000:0000:0002"]) {
    assert.deepEqual(parseAgentsChangeBody(body(listen([spelled])))?.change, listen(["fd00::2"]), spelled);
    assert.deepEqual(stateOf({ ...fullState(), listen: { port: 8790, publicName: "relay.example.net", proxies: [spelled] } })?.listen?.proxies, ["fd00::2"]);
  }
  for (const bad of [["::"], ["0::"], ["::0"], ["0:0:0:0:0:0:0:0"], ["::ffff:10.0.0.2"], ["::FFFF:a00:2"], ["fe80::2"], ["febf::1"], ["fd00::2", "FD00:0::2"]]) {
    assert.equal(parseAgentsChangeBody(body(listen(bad))), undefined, bad.join());
  }
});

test("a label holding the login token is refused", () => {
  const token = "L0gin_SENTINEL-w114".padEnd(43, "x");
  const create = (label: string) => body({ kind: "create", label, days: 1, grants: [] }, token);
  for (const label of [token, `my ${token}`, `${token} 2`]) assert.equal(parseAgentsChangeBody(create(label)), undefined, label);
  assert.ok(parseAgentsChangeBody(create(token.slice(0, -1))));
});

// --- [w114e39fb-m2] remote assistants -------------------------------------------------------------
test("[w114e39fb-m2] a redirect is exact https, or http to this computer's loopback; no tricks", () => {
  for (const ok of ["https://a.example/cb", "https://a.example:8443/cb?x=1", "http://127.0.0.1/cb", "http://127.0.0.1:8765/callback", "http://localhost:1/cb", "http://[::1]:1/cb"]) {
    assert.equal(isRemoteRedirect(ok), true, ok);
  }
  for (const bad of [
    "http://a.example/cb", "http://127.0.0.2/cb", "http://127.0.0.1.evil.example/cb", "http://localhost.evil.example/cb", "https://u:p@a.example/cb",
    "http://user@127.0.0.1/cb", "https://a.example/cb#x", "https://a.example/*", "https:/a.example/cb", "ftp://a.example/cb", "cursor://x/cb",
    "https://a.example/c b", "https://a.example/c\\d", "https://a.example/\u202e", `https://a.example/${TOKEN}`, `https://a.example/${"p".repeat(500)}`, "", 5, null,
  ]) assert.equal(isRemoteRedirect(bad), false, String(bad));
});

test("[w114e39fb-m2] the state's remote block is strict", () => {
  const s = fullState();
  const remote = s.remote!;
  const one = remote.clients[0]!;
  for (const good of [
    { on: false, clients: [] }, { on: true, why: "no_public_name", clients: [] }, { on: false, url: "https://relay.example.net/mcp", clients: [one] },
    { on: false, why: "files", clients: [] }, { on: true, clients: [{ ...one, signIns: 2, lastSignInAt: 5 }] }, { on: true, clients: [{ ...one, signIns: 0 }] },
  ]) assert.deepEqual(stateOf({ ...s, remote: good }).remote, good, json(good));
  for (const bad of [
    { on: true }, { clients: [] }, { on: true, clients: [], secret: 1 }, { on: true, clients: [], why: "because" },
    { on: false, clients: [], why: "no_public_name" }, { on: true, clients: [], url: "http://relay.example.net/mcp" },
    { on: true, clients: [{ ...one, signIns: -1 }] }, { on: true, clients: [{ ...one, lastSignInAt: "x" }] },
    { on: true, clients: [], url: "https://relay.example.net/other" }, { on: true, clients: [], url: "https://u@relay.example.net/mcp" },
    { on: true, clients: [one, one] }, { on: true, clients: Array.from({ length: AGENTS_CLIENTS_MAX + 1 }, (_, i) => ({ ...one, clientId: id("cli", i) })) },
    { on: true, clients: [{ ...one, clientId: INT }] }, { on: true, clients: [{ ...one, redirectUri: "http://a.example" }] },
    { on: true, clients: [{ ...one, label: TOKEN }] }, { on: true, clients: [{ ...one, token: "x" }] },
  ]) assert.equal(parseAgentsServerMsg(json({ ...s, remote: bad })), undefined, json(bad).slice(0, 200));
});

test("[w114e39fb-m2] the login token pasted into a client's label or redirect is refused", () => {
  const token = "L0gin_SENTINEL-w114".padEnd(43, "x");
  const add = (label: string, redirectUri: string) => body({ kind: "client_add", integration: INT, rev: 1, label, redirectUri }, token);
  assert.equal(parseAgentsChangeBody(add(`my ${token}`, "https://a.example/cb")), undefined);
  assert.equal(parseAgentsChangeBody(add("x", `https://a.example/cb?t=${token}`)), undefined);
  assert.ok(parseAgentsChangeBody(add("x", "https://a.example/cb")));
});

test("the change answer alone carries the client token", () => {
  const good = [
    { ok: true },
    { ok: true, integration: INT },
    { ok: true, integration: INT, clientToken: TOKEN, expiresAt: 5 },
    { ok: false, reason: "bad_token" },
    { ok: false, reason: "rate_limited" },
    { ok: true, integration: INT, clientId: CLI },
    { ok: false, reason: "no_public_name" },
  ];
  for (const a of good) assert.deepEqual(parseAgentsChangeAnswer(json(a)), a, json(a));
  const bad: unknown[] = [
    { ok: true, clientToken: TOKEN }, { ok: true, integration: INT, clientToken: TOKEN }, { ok: true, integration: INT, expiresAt: 5 },
    { ok: true, integration: INT, clientToken: "hrat_x", expiresAt: 5 },
    { ok: true, reason: "failed" }, { ok: false }, { ok: false, reason: "nope" }, { ok: false, reason: "failed", clientToken: TOKEN },
    { ok: true, loginToken: "x" }, { ok: 1 },
    { ok: true, clientId: CLI }, { ok: true, integration: INT, clientId: INT },
  ];
  for (const a of bad) assert.equal(parseAgentsChangeAnswer(json(a)), undefined, json(a));
  assert.equal(parseAgentsServerMsg(json({ t: "agents.result", ok: true, op: OP, clientToken: TOKEN })), undefined);
});

test("[w114e39fb-b8af] a request row can carry workUnread: true", () => {
  const r = (fullState().requests[0] ?? minimalRequest) as AgentsRequestRow;
  const marked = { ...r, workUnread: true as const };
  const got = parseAgentsServerMsg(json({ ...fullState(), requests: [marked] }));
  assert.ok(got !== undefined && got.t === "agents.state");
  assert.equal(got.requests[0]!.workUnread, true);
  assert.equal(parseAgentsServerMsg(json({ ...fullState(), requests: [{ ...r, workUnread: false }] })), undefined);
});

test("[w114e39fb-b12] a redirect address is ASCII only", () => {
  assert.equal(isRemoteRedirect("https://xn--pple-43d.example/cb"), true);
  for (const bad of ["https://аpple.example/cb", "https://a.example/café", "http://localhost/ｃb"]) assert.equal(isRemoteRedirect(bad), false, bad);
});
