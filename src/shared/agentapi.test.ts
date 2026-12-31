// w114e39fb-b1: public contract of the agent API: route table, schemas, validator, states,
// problem codes, limits and the server-side text check. Pure shared tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_API_ROUTES,
  AGENT_API_SCHEMAS,
  AGENT_API_SCOPES,
  ALLOW_HEADER,
  APPROVED_UNSENT_PER_SESSION_MAX,
  ARTIFACT_ID_SCHEMA,
  ASSIGNMENT_ACCEPTED_SCHEMA,
  ASSIGNMENT_REQUEST_SCHEMA,
  BLOB_FOLDER_NEAR_FULL_PERCENT,
  CACHE_CONTROL_HEADER,
  CANCELLATION_EFFECTS,
  CANCELLATION_SCHEMA,
  CANCELLATION_STOPPED,
  CANCEL_REQUEST_SCHEMA,
  CANCEL_STOP_PER_MINUTE,
  CORRELATION_HEADER,
  CURSOR_MAX,
  DELIVERABLE_MEDIA_TYPES,
  DELIVERABLE_RESPONSE_SCHEMA,
  DOWNLOADS_ALL_MAX,
  DOWNLOADS_CLIENT_MAX,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  IDEMPOTENCY_KEY_SCHEMA,
  IN_FLIGHT_ALL_MAX,
  IN_FLIGHT_CLIENT_MAX,
  NEW_REQUESTS_DAY_ALL,
  NEW_REQUESTS_DAY_CLIENT,
  NEW_REQUESTS_DAY_CLIENT_MAX,
  NEW_REQUESTS_DAY_CLIENT_MIN,
  OPEN_REQUESTS_ALL,
  OPEN_REQUESTS_CLIENT,
  OPEN_REQUESTS_CLIENT_MAX,
  OPEN_REQUESTS_CLIENT_MIN,
  POLL_AFTER_OPEN_SECONDS,
  POLL_AFTER_RELEASE_SECONDS,
  PROBLEM_CODES,
  PROBLEM_HEADERS,
  PROBLEM_SCHEMA,
  PROBLEM_STATUS,
  PROGRESS_SCHEMA,
  REQUEST_BODY_MAX_BYTES,
  REQUEST_BODY_READS_MAX,
  REQUEST_BODY_TIMEOUT_MS,
  REQUEST_ID_SCHEMA,
  REQUESTS_ALL_PER_MINUTE,
  REQUESTS_ALL_PER_SECOND,
  REQUESTS_CLIENT_PER_MINUTE,
  REQUESTS_CLIENT_PER_SECOND,
  REQUEST_STATES,
  REQUEST_STATE_TERMINAL,
  REQUEST_STATUS_SCHEMA,
  REQUIRED_ACTIONS,
  RESULT_SCHEMA,
  RESULTS_MAX,
  RETRY_AFTER_HEADER,
  SESSIONS_LIMIT_DEFAULT,
  SESSIONS_LIMIT_MAX,
  SESSIONS_LIMIT_MIN,
  SESSIONS_QUERY_SCHEMA,
  SESSIONS_RESPONSE_SCHEMA,
  SESSION_ID_SCHEMA,
  SESSION_ITEM_SCHEMA,
  TITLE_MAX,
  ASSIGNMENT_TEXT_MAX,
  VALIDATION_ERROR_CODES,
  VALIDATION_ERRORS_MAX,
  WORK_NEAR_FULL_PERCENT,
  WWW_AUTHENTICATE,
  WWW_AUTHENTICATE_HEADER,
  assertSchemaSubset,
  checkAssignmentText,
  isTerminalRequestState,
  normalizeAssignmentRequest,
  validateValue,
  type JsonSchema,
} from "./agentapi.ts";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const RID = "req_A2345678901234567890_-";
const SID = "ses_A2345678901234567890_-";
const AID = "art_A2345678901234567890_-";

const sessionsResponse = () => ({ items: [{ id: SID, name: "shop", readiness: "ready", actions: ["submit"] }], nextCursor: null });
const assignmentRequest = () => ({ title: "Check the guest checkout", brief: "Run the sample task.", priority: "normal", review: true });
const assignmentAccepted = () => ({ id: RID, state: "pending_approval", statusUrl: `/api/v1/requests/${RID}`, pollAfterSeconds: 30 });
const result = () => ({ artifactId: AID, name: "report.md", size: 12, mediaType: "text/plain; charset=utf-8", version: 1, releasedAt: "2026-12-31T10:00:00Z" });
const requestStatus = () => ({
  id: RID, sessionId: SID, state: "running", terminal: false,
  createdAt: "2026-12-31T10:00:00Z", updatedAt: "2026-12-31T10:20:00Z", expiresAt: null,
  assignment: { id: "w1a2b3c45" }, delivery: "typed", progress: { partsDone: 1, partsTotal: 3 },
  requiredAction: null, cancellation: null, results: [result()], pollAfterSeconds: POLL_AFTER_OPEN_SECONDS,
});
const problem = () => ({
  type: "https://example.test/Agent-API.md#invalid-content", title: "Invalid content", status: 422,
  detail: "The request contains characters that cannot be shown.", instance: `urn:uuid:${"0123abcd-0123-4abc-8abc-0123456789ab"}`,
  code: "invalid-content", errors: [{ pointer: "/brief", code: "hidden_character" }],
});

test("[w114e39fb-b1] limits of 5.2 and 5.5 are named constants with the design values", () => {
  assert.equal(SESSIONS_LIMIT_MIN, 1);
  assert.equal(SESSIONS_LIMIT_MAX, 50);
  assert.equal(SESSIONS_LIMIT_DEFAULT, 20);
  assert.equal(CURSOR_MAX, 512);
  assert.equal(TITLE_MAX, 80);
  assert.equal(ASSIGNMENT_TEXT_MAX, 32_000);
  assert.equal(IDEMPOTENCY_KEY_MIN, 1);
  assert.equal(IDEMPOTENCY_KEY_MAX, 128);
  assert.equal(RESULTS_MAX, 40);
  assert.equal(VALIDATION_ERRORS_MAX, 10);
  assert.equal(POLL_AFTER_OPEN_SECONDS, 30);
  assert.equal(POLL_AFTER_RELEASE_SECONDS, 300);
  assert.equal(REQUEST_BODY_MAX_BYTES, 200 * 1024);
  assert.equal(REQUEST_BODY_TIMEOUT_MS, 10_000);
  assert.equal(REQUEST_BODY_READS_MAX, 8);
  assert.equal(REQUESTS_CLIENT_PER_SECOND, 5);
  assert.equal(REQUESTS_CLIENT_PER_MINUTE, 60);
  assert.equal(REQUESTS_ALL_PER_SECOND, 20);
  assert.equal(REQUESTS_ALL_PER_MINUTE, 240);
  assert.equal(IN_FLIGHT_CLIENT_MAX, 4);
  assert.equal(IN_FLIGHT_ALL_MAX, 16);
  assert.equal(NEW_REQUESTS_DAY_CLIENT, 20);
  assert.equal(NEW_REQUESTS_DAY_CLIENT_MIN, 1);
  assert.equal(NEW_REQUESTS_DAY_CLIENT_MAX, 50);
  assert.equal(NEW_REQUESTS_DAY_ALL, 100);
  assert.equal(OPEN_REQUESTS_CLIENT, 3);
  assert.equal(OPEN_REQUESTS_CLIENT_MIN, 1);
  assert.equal(OPEN_REQUESTS_CLIENT_MAX, 10);
  assert.equal(OPEN_REQUESTS_ALL, 20);
  assert.equal(APPROVED_UNSENT_PER_SESSION_MAX, 5);
  assert.equal(DOWNLOADS_CLIENT_MAX, 2);
  assert.equal(DOWNLOADS_ALL_MAX, 4);
  assert.equal(WORK_NEAR_FULL_PERCENT, 80);
  assert.equal(BLOB_FOLDER_NEAR_FULL_PERCENT, 75);
  assert.equal(CANCEL_STOP_PER_MINUTE, 2);
  assert.deepEqual(AGENT_API_SCOPES, ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"]);
});

test("[w114e39fb-b1] public states and their terminal flags match design 4.1", () => {
  assert.deepEqual([...REQUEST_STATES], [
    "pending_approval", "queued", "running", "cancel_requested", "in_review",
    "needs_inspection", "completed", "cancelled", "rejected", "expired", "failed",
  ]);
  const terminal = ["completed", "cancelled", "rejected", "expired", "failed"];
  for (const s of REQUEST_STATES) assert.equal(REQUEST_STATE_TERMINAL[s], terminal.includes(s), s);
  for (const s of REQUEST_STATES) assert.equal(isTerminalRequestState(s), terminal.includes(s), s);
  assert.deepEqual([...REQUIRED_ACTIONS], ["owner_approval", "owner_decision", "owner_review", "owner_attention", "owner_release"]);
  assert.deepEqual([...CANCELLATION_EFFECTS], ["withdrawn", "dequeued", "stop_requested", "stop_not_delivered"]);
  assert.deepEqual([...CANCELLATION_STOPPED], ["confirmed", "reported", "no"]);
});

test("[w114e39fb-b1] problem codes and their statuses match design 5.4", () => {
  const want: Record<string, number> = {
    "bad-request": 400, "idempotency-key-required": 400,
    "invalid-credential": 401,
    "origin-not-allowed": 403, "secure-transport-required": 403, "insufficient-scope": 403,
    "not-found": 404, "method-not-allowed": 405,
    "idempotency-conflict": 409, "session-not-ready": 409, "already-finished": 409,
    "idempotency-key-expired": 410, "result-unavailable": 410,
    "length-required": 411, "too-large": 413, "unsupported-media-type": 415,
    "misdirected": 421, "invalid-content": 422,
    "rate-limited": 429, "backlog-full": 429,
    "internal": 500, "busy": 503,
  };
  assert.deepEqual({ ...PROBLEM_STATUS }, want);
  assert.deepEqual([...PROBLEM_CODES].sort(), Object.keys(want).sort());
  assert.equal(WWW_AUTHENTICATE, "Bearer");
  assert.equal(RETRY_AFTER_HEADER, "Retry-After");
  assert.equal(WWW_AUTHENTICATE_HEADER, "WWW-Authenticate");
  assert.equal(ALLOW_HEADER, "Allow");
  const common = [CACHE_CONTROL_HEADER, CORRELATION_HEADER];
  assert.deepEqual(PROBLEM_HEADERS["invalid-credential"], [...common, WWW_AUTHENTICATE_HEADER]);
  assert.deepEqual(PROBLEM_HEADERS["rate-limited"], [...common, RETRY_AFTER_HEADER]);
  assert.deepEqual(PROBLEM_HEADERS["backlog-full"], [...common, RETRY_AFTER_HEADER]);
  assert.deepEqual(PROBLEM_HEADERS["method-not-allowed"], [...common, ALLOW_HEADER]);
  for (const code of PROBLEM_CODES) {
    const headers = PROBLEM_HEADERS[code];
    assert.deepEqual(headers.slice(0, 2), common, `${code}: every error answer has the common headers`);
    const extra = headers.slice(2);
    if (PROBLEM_STATUS[code] === 401) assert.deepEqual(extra, [WWW_AUTHENTICATE_HEADER], code);
    // busy (503) says when to ask again, design A30
    else if (PROBLEM_STATUS[code] === 429 || code === "busy") assert.deepEqual(extra, [RETRY_AFTER_HEADER], code);
    else if (PROBLEM_STATUS[code] === 405) assert.deepEqual(extra, [ALLOW_HEADER], code);
    else assert.deepEqual(extra, [], code);
  }
});

const accepts = (schema: JsonSchema, value: unknown, label: string) => {
  assert.deepEqual(validateValue(schema, value), [], label);
};
const refuses = (schema: JsonSchema, value: unknown, label: string, code?: string, pointer?: string) => {
  const errors = validateValue(schema, value);
  assert.ok(errors.length > 0, `${label}: expected a refusal`);
  if (code !== undefined) assert.ok(errors.some((e) => e.code === code), `${label}: expected ${code}, got ${JSON.stringify(errors)}`);
  if (pointer !== undefined) assert.ok(errors.some((e) => e.pointer === pointer), `${label}: expected pointer ${pointer}, got ${JSON.stringify(errors)}`);
};
const extra = (o: object) => ({ ...o, extra: true });
const missing = (o: object, k: string) => { const c = clone(o) as Record<string, unknown>; delete c[k]; return c; };

test("[w114e39fb-b1] schemas: accept, refuse and unknown fields at every level", () => {
  // sessions query
  accepts(SESSIONS_QUERY_SCHEMA, {}, "query empty");
  accepts(SESSIONS_QUERY_SCHEMA, { limit: 1 }, "query min");
  accepts(SESSIONS_QUERY_SCHEMA, { limit: 50, cursor: "abc_DEF-123" }, "query max");
  refuses(SESSIONS_QUERY_SCHEMA, { limit: 0 }, "query limit 0", "below_minimum", "/limit");
  refuses(SESSIONS_QUERY_SCHEMA, { limit: 51 }, "query limit 51", "above_maximum", "/limit");
  refuses(SESSIONS_QUERY_SCHEMA, { limit: "20" }, "query limit string", "invalid_type", "/limit");
  refuses(SESSIONS_QUERY_SCHEMA, { cursor: "" }, "query empty cursor", "too_short", "/cursor");
  refuses(SESSIONS_QUERY_SCHEMA, { cursor: "x".repeat(513) }, "query long cursor", "too_long", "/cursor");
  refuses(SESSIONS_QUERY_SCHEMA, extra({}), "query unknown field", "unexpected_field", "");

  // session item and sessions response
  accepts(SESSION_ITEM_SCHEMA, sessionsResponse().items[0]!, "session item");
  accepts(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, name: "a.b" }, "session name single dot");
  accepts(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, name: "a." }, "session name trailing dot");
  accepts(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, name: "a".repeat(64) }, "session name 64");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, name: "a".repeat(65) }, "session name too long", "too_long", "/name");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, id: "bad" }, "session bad id", "invalid_pattern", "/id");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, name: "a..b" }, "session bad name", "invalid_pattern", "/name");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, readiness: "unknown" }, "session bad readiness", "invalid_enum", "/readiness");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, actions: ["delete"] }, "session bad action", "invalid_enum", "/actions/0");
  refuses(SESSION_ITEM_SCHEMA, { ...sessionsResponse().items[0]!, actions: ["submit", "submit"] }, "session action max items", "too_many_items", "/actions");
  refuses(SESSION_ITEM_SCHEMA, extra(sessionsResponse().items[0]!), "session item unknown field", "unexpected_field", "");
  accepts(SESSIONS_RESPONSE_SCHEMA, sessionsResponse(), "sessions response null cursor");
  accepts(SESSIONS_RESPONSE_SCHEMA, { items: [], nextCursor: "next" }, "sessions response empty");
  refuses(SESSIONS_RESPONSE_SCHEMA, missing(sessionsResponse(), "items"), "sessions missing items", "required", "/items");
  refuses(SESSIONS_RESPONSE_SCHEMA, { ...sessionsResponse(), nextCursor: 5 }, "sessions bad cursor", "invalid_type", "/nextCursor");
  refuses(SESSIONS_RESPONSE_SCHEMA, extra(sessionsResponse()), "sessions unknown top field", "unexpected_field", "");
  refuses(SESSIONS_RESPONSE_SCHEMA, { items: Array.from({ length: 51 }, () => sessionsResponse().items[0]), nextCursor: null }, "sessions too many", "too_many_items", "/items");

  // assignment request
  accepts(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "B" }, "assignment minimal");
  accepts(ASSIGNMENT_REQUEST_SCHEMA, { ...assignmentRequest(), expectedOutcome: "Works", priority: "low" }, "assignment full");
  accepts(ASSIGNMENT_REQUEST_SCHEMA, { title: "x".repeat(80), brief: "b" }, "assignment title 80");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "", brief: "b" }, "assignment empty title", "too_short", "/title");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "x".repeat(81), brief: "b" }, "assignment long title", "too_long", "/title");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "a<b", brief: "b" }, "assignment bad title char", "invalid_pattern", "/title");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "a\u3164b", brief: "b" }, "assignment title filler", "invalid_pattern", "/title");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "" }, "assignment empty brief", "too_short", "/brief");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "x".repeat(32_001) }, "assignment long brief", "too_long", "/brief");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "B", expectedOutcome: "" }, "assignment empty outcome", "too_short", "/expectedOutcome");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "B", priority: "high" }, "assignment bad priority", "invalid_enum", "/priority");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "A", brief: "B", review: "yes" }, "assignment bad review", "invalid_type", "/review");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, missing(assignmentRequest(), "title"), "assignment missing title", "required", "/title");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, missing(assignmentRequest(), "brief"), "assignment missing brief", "required", "/brief");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, extra(assignmentRequest()), "assignment unknown field", "unexpected_field", "");

  // assignment accepted response
  accepts(ASSIGNMENT_ACCEPTED_SCHEMA, assignmentAccepted(), "accepted pending");
  accepts(ASSIGNMENT_ACCEPTED_SCHEMA, { ...assignmentAccepted(), state: "completed", pollAfterSeconds: null }, "accepted terminal");
  refuses(ASSIGNMENT_ACCEPTED_SCHEMA, { ...assignmentAccepted(), id: "bad" }, "accepted bad id", "invalid_pattern", "/id");
  refuses(ASSIGNMENT_ACCEPTED_SCHEMA, { ...assignmentAccepted(), state: "done" }, "accepted bad state", "invalid_enum", "/state");
  refuses(ASSIGNMENT_ACCEPTED_SCHEMA, { ...assignmentAccepted(), statusUrl: "/wrong" }, "accepted bad url", "invalid_pattern", "/statusUrl");
  refuses(ASSIGNMENT_ACCEPTED_SCHEMA, { ...assignmentAccepted(), pollAfterSeconds: 45 }, "accepted bad poll", "invalid_enum", "/pollAfterSeconds");
  refuses(ASSIGNMENT_ACCEPTED_SCHEMA, extra(assignmentAccepted()), "accepted unknown field", "unexpected_field", "");

  // progress, cancellation, result and request status
  accepts(PROGRESS_SCHEMA, { partsDone: 0, partsTotal: 0 }, "progress");
  accepts(PROGRESS_SCHEMA, { partsDone: Number.MAX_SAFE_INTEGER, partsTotal: Number.MAX_SAFE_INTEGER }, "progress max");
  refuses(PROGRESS_SCHEMA, { partsDone: -1, partsTotal: 1 }, "progress negative", "below_minimum", "/partsDone");
  refuses(PROGRESS_SCHEMA, { partsDone: Number.MAX_SAFE_INTEGER + 1, partsTotal: 1 }, "progress above max");
  refuses(PROGRESS_SCHEMA, extra({ partsDone: 1, partsTotal: 1 }), "progress unknown field", "unexpected_field", "");
  accepts(CANCELLATION_SCHEMA, { effect: "withdrawn", stopped: "confirmed" }, "cancellation");
  accepts(CANCELLATION_SCHEMA, { effect: "stop_requested", stopped: "reported" }, "cancellation reported");
  accepts(CANCELLATION_SCHEMA, { effect: "stop_not_delivered", stopped: "no" }, "cancellation no");
  refuses(CANCELLATION_SCHEMA, { effect: "final", stopped: "confirmed" }, "cancellation bad effect", "invalid_enum", "/effect");
  refuses(CANCELLATION_SCHEMA, { effect: "withdrawn", stopped: true }, "cancellation boolean stopped", "invalid_type", "/stopped");
  refuses(CANCELLATION_SCHEMA, { effect: "withdrawn", stopped: "yes" }, "cancellation bad stopped", "invalid_enum", "/stopped");
  refuses(CANCELLATION_SCHEMA, extra({ effect: "withdrawn", stopped: "confirmed" }), "cancellation unknown field", "unexpected_field", "");
  accepts(RESULT_SCHEMA, result(), "result");
  accepts(RESULT_SCHEMA, { ...result(), name: "..." }, "result triple dot name");
  accepts(RESULT_SCHEMA, { ...result(), name: ".hidden" }, "result hidden dot name");
  refuses(RESULT_SCHEMA, { ...result(), artifactId: "bad" }, "result bad id", "invalid_pattern", "/artifactId");
  refuses(RESULT_SCHEMA, { ...result(), name: "." }, "result dot name", "invalid_pattern", "/name");
  refuses(RESULT_SCHEMA, { ...result(), name: ".." }, "result double dot name", "invalid_pattern", "/name");
  refuses(RESULT_SCHEMA, { ...result(), name: "a/b" }, "result slash name", "invalid_pattern", "/name");
  refuses(RESULT_SCHEMA, { ...result(), name: "a\\b" }, "result backslash name", "invalid_pattern", "/name");
  refuses(RESULT_SCHEMA, { ...result(), name: "../x" }, "result bad name", "invalid_pattern", "/name");
  refuses(RESULT_SCHEMA, { ...result(), size: -1 }, "result negative size", "below_minimum", "/size");
  refuses(RESULT_SCHEMA, { ...result(), mediaType: "not a type" }, "result bad media type", "invalid_pattern", "/mediaType");
  refuses(RESULT_SCHEMA, { ...result(), version: 0 }, "result bad version", "below_minimum", "/version");
  accepts(RESULT_SCHEMA, { ...result(), size: Number.MAX_SAFE_INTEGER, version: Number.MAX_SAFE_INTEGER }, "result max ints");
  refuses(RESULT_SCHEMA, { ...result(), size: Number.MAX_SAFE_INTEGER + 1 }, "result size above max");
  refuses(RESULT_SCHEMA, { ...result(), version: Number.MAX_SAFE_INTEGER + 1 }, "result version above max");
  refuses(RESULT_SCHEMA, { ...result(), releasedAt: "yesterday" }, "result bad timestamp", "invalid_pattern", "/releasedAt");
  refuses(RESULT_SCHEMA, extra(result()), "result unknown field", "unexpected_field", "");

  accepts(REQUEST_STATUS_SCHEMA, requestStatus(), "request status running");
  accepts(REQUEST_STATUS_SCHEMA, {
    ...requestStatus(), state: "pending_approval", terminal: false, expiresAt: "2026-12-31T12:00:00Z",
    assignment: null, delivery: null, progress: null, requiredAction: "owner_approval",
    cancellation: { effect: "withdrawn", stopped: "confirmed" }, results: [], pollAfterSeconds: POLL_AFTER_OPEN_SECONDS,
  }, "request status pending");
  accepts(REQUEST_STATUS_SCHEMA, { ...requestStatus(), state: "completed", terminal: true, assignment: null, delivery: null, requiredAction: "owner_release", pollAfterSeconds: POLL_AFTER_RELEASE_SECONDS }, "request status release");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), id: "bad" }, "status bad id", "invalid_pattern", "/id");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), sessionId: "bad" }, "status bad session", "invalid_pattern", "/sessionId");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), state: "done" }, "status bad state", "invalid_enum", "/state");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), terminal: "no" }, "status bad terminal", "invalid_type", "/terminal");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), createdAt: "now" }, "status bad time", "invalid_pattern", "/createdAt");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), expiresAt: "now" }, "status bad expiry", "invalid_pattern", "/expiresAt");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), assignment: { id: "xyz" } }, "status bad assignment", "invalid_pattern", "/assignment/id");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), assignment: { id: "0123abcd" } }, "status assignment without task prefix", "invalid_pattern", "/assignment/id");
  accepts(REQUEST_STATUS_SCHEMA, { ...requestStatus(), assignment: { id: "w00000000" } }, "status assignment task name");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), assignment: { id: "0123abcd", extra: true } }, "status assignment unknown field", "unexpected_field", "/assignment");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), delivery: "lost" }, "status bad delivery", "invalid_enum", "/delivery");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), progress: { partsDone: 1 } }, "status missing progress field", "required", "/progress/partsTotal");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), progress: { partsDone: 1, partsTotal: 3, extra: true } }, "status progress unknown field", "unexpected_field", "/progress");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), requiredAction: "approve" }, "status bad required action", "invalid_enum", "/requiredAction");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), cancellation: { effect: "dequeued" } }, "status missing cancellation field", "required", "/cancellation/stopped");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), cancellation: { effect: "withdrawn", stopped: "confirmed", extra: true } }, "status cancellation unknown field", "unexpected_field", "/cancellation");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), results: [{ ...result(), extra: 1 }] }, "status result unknown field", "unexpected_field", "/results/0");
  refuses(REQUEST_STATUS_SCHEMA, { ...requestStatus(), results: Array.from({ length: 41 }, result) }, "status too many results", "too_many_items", "/results");
  refuses(REQUEST_STATUS_SCHEMA, extra(requestStatus()), "status unknown top field", "unexpected_field", "");

  // cancel request body, idempotency header schema, download response and problem body
  accepts(CANCEL_REQUEST_SCHEMA, {}, "cancel empty object");
  refuses(CANCEL_REQUEST_SCHEMA, extra({}), "cancel unknown field", "unexpected_field", "");
  accepts(IDEMPOTENCY_KEY_SCHEMA, "!", "idempotency min");
  accepts(IDEMPOTENCY_KEY_SCHEMA, "a".repeat(128), "idempotency max");
  refuses(IDEMPOTENCY_KEY_SCHEMA, "", "idempotency empty", "too_short", "");
  refuses(IDEMPOTENCY_KEY_SCHEMA, "a b", "idempotency space", "invalid_pattern", "");
  refuses(IDEMPOTENCY_KEY_SCHEMA, "a\nb", "idempotency newline", "invalid_pattern", "");
  refuses(IDEMPOTENCY_KEY_SCHEMA, "a".repeat(129), "idempotency long", "too_long", "");
  accepts(DELIVERABLE_RESPONSE_SCHEMA, "bytes", "deliverable bytes");
  refuses(DELIVERABLE_RESPONSE_SCHEMA, { bytes: true }, "deliverable not string", "invalid_type", "");
  accepts(PROBLEM_SCHEMA, problem(), "problem with errors");
  const { errors: _noErrors, ...noErrorsProblem } = problem();
  accepts(PROBLEM_SCHEMA, { ...noErrorsProblem, code: "not-found", status: 404, type: "http://127.0.0.1/Agent-API.md#not-found" }, "problem without errors");
  refuses(PROBLEM_SCHEMA, { ...problem(), status: 200 }, "problem bad status", "below_minimum", "/status");
  refuses(PROBLEM_SCHEMA, { ...problem(), code: "unknown" }, "problem bad code", "invalid_enum", "/code");
  refuses(PROBLEM_SCHEMA, { ...problem(), instance: "abc" }, "problem bad instance", "invalid_pattern", "/instance");
  refuses(PROBLEM_SCHEMA, { ...problem(), type: "/relative" }, "problem relative type", "invalid_pattern", "/type");
  refuses(PROBLEM_SCHEMA, { ...problem(), errors: [{ pointer: "/brief", code: "wrong" }] }, "problem bad error code", "invalid_enum", "/errors/0/code");
  refuses(PROBLEM_SCHEMA, { ...problem(), errors: [{ pointer: "brief", code: "required" }] }, "problem bad pointer", "invalid_pattern", "/errors/0/pointer");
  refuses(PROBLEM_SCHEMA, { ...problem(), errors: [{ pointer: "/brief", code: "required", extra: 1 }] }, "problem error unknown field", "unexpected_field", "/errors/0");
  refuses(PROBLEM_SCHEMA, { ...problem(), errors: Array.from({ length: 11 }, () => ({ pointer: "/brief", code: "required" })) }, "problem too many errors", "too_many_items", "/errors");
  refuses(PROBLEM_SCHEMA, extra(problem()), "problem unknown top field", "unexpected_field", "");

  // F1: a client's field name is never echoed; the error points at the object and fits PROBLEM_SCHEMA
  const longKey = "k".repeat(300);
  const longErrors = validateValue(ASSIGNMENT_REQUEST_SCHEMA, { title: "T", brief: "B", [longKey]: 1 });
  assert.deepEqual(longErrors, [{ pointer: "", code: "unexpected_field" }]);
  assert.equal(JSON.stringify(longErrors).includes(longKey), false);
  const errorListSchema = (PROBLEM_SCHEMA.properties as Record<string, JsonSchema>).errors!;
  assert.deepEqual(validateValue(errorListSchema, longErrors), []);
  assert.deepEqual(validateValue(PROGRESS_SCHEMA, { partsDone: 1, partsTotal: 1, a: 1, b: 2 }), [{ pointer: "", code: "unexpected_field" }]);
  assert.deepEqual(
    validateValue(REQUEST_STATUS_SCHEMA, { ...requestStatus(), progress: { partsDone: 1, partsTotal: 1, a: 1, b: 2 } }),
    [{ pointer: "/progress", code: "unexpected_field" }],
  );

  // id schemas
  accepts(SESSION_ID_SCHEMA, SID, "session id");
  refuses(SESSION_ID_SCHEMA, RID, "session id prefix", "invalid_pattern", "");
  accepts(REQUEST_ID_SCHEMA, RID, "request id");
  refuses(REQUEST_ID_SCHEMA, SID, "request id prefix", "invalid_pattern", "");
  accepts(ARTIFACT_ID_SCHEMA, AID, "artifact id");
  refuses(ARTIFACT_ID_SCHEMA, SID, "artifact id prefix", "invalid_pattern", "");

  // every schema in the registry is a valid subset schema
  for (const [name, schema] of Object.entries(AGENT_API_SCHEMAS)) assert.doesNotThrow(() => assertSchemaSubset(schema), name);
});

test("[w114e39fb-b1] the text check refuses hidden-character classes of B2 on the server", () => {
  const classes: number[] = [0x200B, 0xFEFF, 0x115F, 0x3164, 0xFFA0, 0x2800, 0x200C, 0x200D, 0x1D159, 0x13441, 0x13442];
  for (let cp = 0x202a; cp <= 0x202e; cp++) classes.push(cp);
  for (let cp = 0x2060; cp <= 0x2069; cp++) classes.push(cp);
  for (let cp = 0xe0000; cp <= 0xe007f; cp++) classes.push(cp);
  for (const cp of classes) {
    const ch = String.fromCodePoint(cp);
    const r = checkAssignmentText({ title: "T", brief: `before${ch}after`, expectedOutcome: "E" });
    assert.equal(r.ok, false, `U+${cp.toString(16)} must be refused`);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer: "/brief", code: "hidden_character" }], `U+${cp.toString(16)}`);
  }
  for (const cp of [0x1D159, 0x13441, 0x13442]) {
    const r = checkAssignmentText({ title: "T" + String.fromCodePoint(cp), brief: "b", expectedOutcome: "E" });
    assert.equal(r.ok, false, `title U+${cp.toString(16)} must be refused`);
  }
});

test("[w114e39fb-b1] text check: controls, lone CR, lone surrogates, closing tags, CRLF to LF, pointers and no value leak", () => {
  // allowed text
  assert.deepEqual(checkAssignmentText({ title: "T", brief: "one\ttwo\nthree" }), { ok: true, value: { title: "T", brief: "one\ttwo\nthree", expectedOutcome: "" } });
  // CRLF becomes LF, every line-ending pair
  assert.deepEqual(checkAssignmentText({ title: "T", brief: "one\r\ntwo\r\n", expectedOutcome: "a\r\nb" }), { ok: true, value: { title: "T", brief: "one\ntwo\n", expectedOutcome: "a\nb" } });
  // F2: the title is checked with isTitle after the scan; CRLF still becomes LF first
  assert.deepEqual(checkAssignmentText({ title: "a\r\nb", brief: "x", expectedOutcome: "y" }), { ok: false, errors: [{ pointer: "/title", code: "invalid_pattern" }] });
  for (const title of ["a\nb", "a\tb", "a<b"]) {
    const r = checkAssignmentText({ title, brief: "x", expectedOutcome: "y" });
    assert.deepEqual(r, { ok: false, errors: [{ pointer: "/title", code: "invalid_pattern" }] }, JSON.stringify(title));
  }
  const longTitle = checkAssignmentText({ title: "x".repeat(TITLE_MAX + 1), brief: "x", expectedOutcome: "y" });
  assert.deepEqual(longTitle, { ok: false, errors: [{ pointer: "/title", code: "too_long" }] });

  const bad: Array<[string, number, string, string]> = [
    ["nul", 0x00, "/brief", "control_character"],
    ["bell", 0x07, "/brief", "control_character"],
    ["del", 0x7f, "/brief", "control_character"],
    ["c1", 0x85, "/brief", "control_character"],
    ["cr", 0x0d, "/brief", "control_character"],
    ["line sep", 0x2028, "/brief", "hidden_character"],
    ["para sep", 0x2029, "/brief", "hidden_character"],
  ];
  for (const [name, cp, pointer, code] of bad) {
    const r = checkAssignmentText({ title: "T", brief: `secret-${name}${String.fromCodePoint(cp)}tail`, expectedOutcome: "E" });
    assert.equal(r.ok, false, name);
    if (!r.ok) {
      assert.deepEqual(r.errors, [{ pointer, code }], name);
      assert.equal(JSON.stringify(r).includes(`secret-${name}`), false, `${name}: value must not appear`);
    }
  }
  for (const s of ["\uD800", "x\uDC00y", "\uD83Dx"]) {
    const r = checkAssignmentText({ title: s, brief: "b", expectedOutcome: "e" });
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer: "/title", code: "invalid_unicode" }]);
  }
  for (const s of ["call </addendum> now", "x </TEAM_ROSTER> y"]) {
    const r = checkAssignmentText({ title: "T", brief: "b", expectedOutcome: s });
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer: "/expectedOutcome", code: "reserved_tag" }]);
  }
  // every field gets its own pointer
  for (const [field, pointer] of [["title", "/title"], ["brief", "/brief"], ["expectedOutcome", "/expectedOutcome"]] as const) {
    const input = { title: "T", brief: "B", expectedOutcome: "E", [field]: "x\u200By" };
    const r = checkAssignmentText(input);
    assert.equal(r.ok, false, field);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer, code: "hidden_character" }], field);
  }
  // repeated lone CR is still refused: only CRLF pairs become LF
  const r = checkAssignmentText({ title: "T", brief: "a\r\r\nb", expectedOutcome: "E" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.deepEqual(r.errors, [{ pointer: "/brief", code: "control_character" }]);
});

test("[w114e39fb-b1] text check: missing/wrong types, blank text, combined 32,000 character limit and code points", () => {
  const missing: Array<[object, string]> = [
    [{ brief: "b" }, "/title"],
    [{ title: "T" }, "/brief"],
  ];
  for (const [input, pointer] of missing) {
    const r = checkAssignmentText(input);
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer, code: "required" }]);
  }
  for (const [input, pointer] of [
    [{ title: 5, brief: "b" }, "/title"],
    [{ title: "T", brief: null }, "/brief"],
    [{ title: "T", brief: "b", expectedOutcome: 5 }, "/expectedOutcome"],
    [5, ""],
  ] as const) {
    const r = checkAssignmentText(input);
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer, code: "invalid_type" }]);
  }
  for (const [input, pointer] of [
    [{ title: "   ", brief: "b" }, "/title"],
    [{ title: "T", brief: " \t\n" }, "/brief"],
    [{ title: "T", brief: "b", expectedOutcome: "  " }, "/expectedOutcome"],
  ] as const) {
    const r = checkAssignmentText(input);
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.errors, [{ pointer, code: "too_short" }]);
  }

  const max = checkAssignmentText({ title: "T", brief: "b", expectedOutcome: "x".repeat(ASSIGNMENT_TEXT_MAX - 1) });
  assert.equal(max.ok, true, "brief plus expectedOutcome may be exactly 32,000 characters");
  const over = checkAssignmentText({ title: "T", brief: "b", expectedOutcome: "x".repeat(ASSIGNMENT_TEXT_MAX) });
  assert.equal(over.ok, false);
  if (!over.ok) assert.deepEqual(over.errors, [{ pointer: "/expectedOutcome", code: "too_long" }]);

  // JSON Schema length and the combined limit count Unicode code points (one emoji = one character)
  const emoji = "\u{1F600}";
  const pointMax = checkAssignmentText({ title: "T", brief: emoji.repeat(ASSIGNMENT_TEXT_MAX) });
  assert.equal(pointMax.ok, true);
  const pointOver = checkAssignmentText({ title: "T", brief: emoji.repeat(ASSIGNMENT_TEXT_MAX), expectedOutcome: "x" });
  assert.equal(pointOver.ok, false);
  if (!pointOver.ok) assert.deepEqual(pointOver.errors, [{ pointer: "/expectedOutcome", code: "too_long" }]);
  accepts(ASSIGNMENT_REQUEST_SCHEMA, { title: "T", brief: emoji.repeat(ASSIGNMENT_TEXT_MAX) }, "emoji brief at schema maxLength");
  refuses(ASSIGNMENT_REQUEST_SCHEMA, { title: "T", brief: emoji.repeat(ASSIGNMENT_TEXT_MAX + 1) }, "emoji brief over schema maxLength", "too_long", "/brief");
});

test("[w114e39fb-b1f] assignment request is normalised before the schema counts CRLF as one character", () => {
  const input = { ...assignmentRequest(), brief: "x".repeat(31_300) + "\r\n".repeat(600) };
  assert.equal(input.brief.length, 32_500);
  assert.ok(validateValue(ASSIGNMENT_REQUEST_SCHEMA, input).some((e) => e.code === "too_long" && e.pointer === "/brief"), "raw schema sees CRLF as two");
  const normalized = normalizeAssignmentRequest(input) as typeof input;
  assert.equal(normalized.brief.length, 31_900);
  assert.deepEqual(validateValue(ASSIGNMENT_REQUEST_SCHEMA, normalized), []);
  assert.equal(checkAssignmentText(normalized).ok, true);
  assert.equal(input.brief.includes("\r\n"), true, "input is not mutated");
  // combined brief plus expectedOutcome limit after normalisation
  const combined = { title: "T", brief: "x".repeat(30_800) + "\r\n".repeat(600), expectedOutcome: "y".repeat(600) };
  const n = normalizeAssignmentRequest(combined) as typeof combined;
  assert.equal(n.brief.length, 31_400);
  assert.equal(checkAssignmentText(n).ok, true);
  const over = normalizeAssignmentRequest({ ...combined, expectedOutcome: "y".repeat(601) }) as typeof combined;
  assert.deepEqual(checkAssignmentText(over), { ok: false, errors: [{ pointer: "/expectedOutcome", code: "too_long" }] });
  // unknown fields survive normalisation, non-objects are unchanged, CRLF in title is normalised too
  const withExtra = normalizeAssignmentRequest({ ...assignmentRequest(), extra: 1 }) as Record<string, unknown>;
  assert.equal(withExtra.extra, 1);
  assert.equal(normalizeAssignmentRequest("x"), "x");
  assert.equal(normalizeAssignmentRequest(null), null);
  assert.deepEqual(normalizeAssignmentRequest({ title: "a\r\nb", brief: "c\r\nd" }), { title: "a\nb", brief: "c\nd" });
});

test("[w114e39fb-b1] validator: unknown keyword throws and only the subset is accepted", () => {
  for (const schema of [
    { type: "string", format: "email" },
    { type: "object", anyOf: [] },
    { type: "array", uniqueItems: true },
    { type: "object", additionalProperties: true },
    { type: "object", properties: { a: { type: "string", default: "x" } } },
  ]) {
    assert.throws(() => assertSchemaSubset(schema), /unsupported|additionalProperties|invalid|keyword/i);
    assert.throws(() => validateValue(schema as JsonSchema, "x"), /unsupported|additionalProperties|invalid|keyword/i);
  }
  assert.throws(() => assertSchemaSubset({ type: "file" }));
  assert.throws(() => assertSchemaSubset({ type: "string", pattern: "(" }));
  assert.throws(() => assertSchemaSubset({ type: "string", minLength: -1 }));
  assert.throws(() => assertSchemaSubset(null));
  assert.throws(() => assertSchemaSubset([]));
});

test("[w114e39fb-b1] validator: errors use JSON pointers, fixed codes and at most ten", () => {
  const s: JsonSchema = {
    type: "object", additionalProperties: false, required: ["a", "b"],
    properties: {
      a: { type: "integer", minimum: 1, maximum: 5 },
      b: { type: "string", minLength: 2, maxLength: 3, pattern: "^[a-z]+$" },
      c: { type: ["string", "null"] },
      d: { type: "array", maxItems: 2, items: { type: "object", additionalProperties: false, required: ["x"], properties: { x: { type: "string" }, "a/b~c": { type: "number" } } } },
      e: { type: "string", enum: ["x", "y"] },
    },
  };
  assert.deepEqual(validateValue(s, { a: 1, b: "ab" }), []);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", c: null }), []);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", c: "ok" }), []);
  assert.deepEqual(validateValue(s, {}), [{ pointer: "/a", code: "required" }, { pointer: "/b", code: "required" }]);
  assert.deepEqual(validateValue(s, { a: 0, b: "ab" }), [{ pointer: "/a", code: "below_minimum" }]);
  assert.deepEqual(validateValue(s, { a: 6, b: "ab" }), [{ pointer: "/a", code: "above_maximum" }]);
  assert.deepEqual(validateValue(s, { a: 1.5, b: "ab" }), [{ pointer: "/a", code: "invalid_type" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "a" }), [{ pointer: "/b", code: "too_short" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "abcd" }), [{ pointer: "/b", code: "too_long" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "AB" }), [{ pointer: "/b", code: "invalid_pattern" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", c: 5 }), [{ pointer: "/c", code: "invalid_type" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", e: "z" }), [{ pointer: "/e", code: "invalid_enum" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", d: [{ x: "ok" }, { x: "ok" }, { x: "ok" }] }), [{ pointer: "/d", code: "too_many_items" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", d: [{ x: 5 }] }), [{ pointer: "/d/0/x", code: "invalid_type" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", d: [{ x: "ok", "a/b~c": 1, extra: true }] }), [{ pointer: "/d/0", code: "unexpected_field" }]);
  assert.deepEqual(validateValue(s, { a: 1, b: "ab", extra: true }), [{ pointer: "", code: "unexpected_field" }]);

  // pointer escaping and the ten-error cap
  const esc: JsonSchema = { type: "object", additionalProperties: false, required: ["a/b~c"], properties: { "a/b~c": { type: "string" } } };
  assert.deepEqual(validateValue(esc, {}), [{ pointer: "/a~1b~0c", code: "required" }]);
  const many: unknown = {};
  for (let i = 0; i < 20; i++) (many as Record<string, unknown>)[`k${i}`] = "x";
  const big: JsonSchema = {
    type: "object", additionalProperties: false,
    properties: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, { type: "number" }])),
  };
  assert.equal(validateValue(big, many).length, VALIDATION_ERRORS_MAX);
  assert.equal(validateValue(big, many, 3).length, 3);
  for (const e of validateValue(s, { a: 0, b: "!", extra: 1 })) {
    assert.deepEqual(Object.keys(e).sort(), ["code", "pointer"]);
    assert.ok((VALIDATION_ERROR_CODES as readonly string[]).includes(e.code));
  }
});

test("[w114e39fb-b1] route table has the five routes, scopes, bodies, successes and problem codes", () => {
  assert.deepEqual(AGENT_API_ROUTES.map((r) => `${r.method} ${r.path}`), [
    "GET /api/v1/sessions",
    "POST /api/v1/sessions/{id}/assignments",
    "GET /api/v1/requests/{id}",
    "GET /api/v1/requests/{id}/deliverables/{artifactId}",
    "POST /api/v1/requests/{id}/cancel",
  ]);
  assert.deepEqual(AGENT_API_ROUTES.map((r) => r.scope), ["sessions:read", "requests:create", "requests:read", "results:read", "requests:cancel"]);
  const byId = Object.fromEntries(AGENT_API_ROUTES.map((r) => [r.operationId, r] as const));

  const list = byId.listSessions!;
  assert.deepEqual(list.success.map((s) => s.status), [200]);
  assert.equal(list.success[0]!.schema, SESSIONS_RESPONSE_SCHEMA);
  assert.equal(list.querySchema, SESSIONS_QUERY_SCHEMA);
  assert.equal(list.body, undefined);

  const submit = byId.createAssignment!;
  assert.deepEqual(submit.requiredHeaders.map((h) => h.name), ["Idempotency-Key"]);
  assert.equal(submit.requiredHeaders[0]!.schema, IDEMPOTENCY_KEY_SCHEMA);
  assert.equal(submit.body?.schema, ASSIGNMENT_REQUEST_SCHEMA);
  assert.equal(submit.body?.maxBytes, 200 * 1024);
  assert.deepEqual(submit.success.map((s) => s.status), [202]);
  assert.equal(submit.success[0]!.schema, ASSIGNMENT_ACCEPTED_SCHEMA);
  assert.ok(submit.problems.includes("idempotency-conflict"));
  assert.ok(submit.problems.includes("idempotency-key-expired"));
  assert.ok(submit.problems.includes("backlog-full"));
  assert.ok(submit.problems.includes("session-not-ready"));

  const status = byId.getRequest!;
  assert.equal(status.success[0]!.schema, REQUEST_STATUS_SCHEMA);
  assert.deepEqual(status.pathParams.map((p) => p.name), ["id"]);

  const download = byId.downloadDeliverable!;
  assert.equal(download.success[0]!.schema, DELIVERABLE_RESPONSE_SCHEMA);
  assert.equal(download.success[0]!.binary, true);
  assert.deepEqual(download.success[0]!.mediaType, DELIVERABLE_MEDIA_TYPES);
  assert.deepEqual([...DELIVERABLE_MEDIA_TYPES], [
    "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf",
    "text/plain; charset=utf-8", "application/octet-stream",
  ]);
  assert.deepEqual(download.pathParams.map((p) => p.name), ["id", "artifactId"]);
  assert.ok(download.problems.includes("result-unavailable"));

  const cancel = byId.cancelRequest!;
  assert.equal(cancel.body?.allowEmpty, true);
  assert.equal(cancel.body?.schema, CANCEL_REQUEST_SCHEMA);
  assert.deepEqual(cancel.success.map((s) => s.status), [200, 202]);
  assert.equal(cancel.success[0]!.schema, REQUEST_STATUS_SCHEMA);
  assert.equal(cancel.success[1]!.schema, REQUEST_STATUS_SCHEMA);
  assert.ok(cancel.problems.includes("already-finished"));

  for (const route of AGENT_API_ROUTES) {
    assert.ok(AGENT_API_SCOPES.includes(route.scope), route.operationId);
    for (const p of route.pathParams) assert.doesNotThrow(() => assertSchemaSubset(p.schema), `${route.operationId}.${p.name}`);
    const query = route.querySchema;
    if (query !== undefined) assert.doesNotThrow(() => assertSchemaSubset(query));
    for (const h of route.requiredHeaders) assert.doesNotThrow(() => assertSchemaSubset(h.schema));
    const body = route.body;
    if (body !== undefined) assert.doesNotThrow(() => assertSchemaSubset(body.schema));
    for (const s of route.success) assert.doesNotThrow(() => assertSchemaSubset(s.schema));
    for (const code of route.problems) assert.ok(code in PROBLEM_STATUS, `${route.operationId}: ${code}`);
  }
});


test("[w114e39fb-b6af] text check refuses a full Relay token in title, brief or expectedOutcome; a bare hrat_ stays allowed", () => {
  const token = `hrat_${"a".repeat(16)}_${"B".repeat(43)}`;
  for (const [field, pointer] of [["title", "/title"], ["brief", "/brief"], ["expectedOutcome", "/expectedOutcome"]] as const) {
    const input = { title: "T", brief: "b", expectedOutcome: "E", [field]: `before ${token} after` };
    const r = checkAssignmentText(input);
    assert.equal(r.ok, false, field);
    if (!r.ok) {
      assert.deepEqual(r.errors, [{ pointer, code: "contains_token" }], field);
      assert.equal(JSON.stringify(r).includes(token), false, `${field}: the token value must not appear`);
    }
  }
  // a bare mention of the prefix, or a partial token, is still plain text
  for (const text of ["mention hrat_ only", `hrat_${"a".repeat(16)}_short`, `hrat_${"g".repeat(16)}_${"B".repeat(43)}`]) {
    const r = checkAssignmentText({ title: "T", brief: text, expectedOutcome: "E" });
    assert.equal(r.ok, true, text);
  }
  assert.ok((VALIDATION_ERROR_CODES as readonly string[]).includes("contains_token"));
});
