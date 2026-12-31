// w114e39fb-b1: public contract of the agent API (design 5.1-5.6). Pure, browser-safe:
// route table, plain JSON Schemas, the small schema-subset validator, states, problem
// codes and limits. The text scanner is reused from members.ts because installed
// programs copy that file (deploy/*/install.sh); this module is not in that closure.
import { scanRoleText, type RoleTextWhy } from "./members.ts";
import { isTitle } from "./queueassign.ts";

export const AGENT_API_VERSION = "v1";
export const AGENT_API_BASE = "/api/v1";
export const SESSION_ID_PATTERN = "^ses_[A-Za-z0-9_-]{22}$";
export const REQUEST_ID_PATTERN = "^req_[A-Za-z0-9_-]{22}$";
export const ARTIFACT_ID_PATTERN = "^art_[A-Za-z0-9_-]{22}$";
export const INTEGRATION_ID_PATTERN = "^int_[A-Za-z0-9_-]{22}$";
export const SESSION_ID_RE = new RegExp(SESSION_ID_PATTERN, "u");
export const REQUEST_ID_RE = new RegExp(REQUEST_ID_PATTERN, "u");
export const ARTIFACT_ID_RE = new RegExp(ARTIFACT_ID_PATTERN, "u");
export const INTEGRATION_ID_RE = new RegExp(INTEGRATION_ID_PATTERN, "u");

export const AGENT_API_SCOPES = ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"] as const;
export type AgentScope = (typeof AGENT_API_SCOPES)[number];

// Design 4.1 public states and their terminal flag.
export const REQUEST_STATE_TERMINAL = {
  pending_approval: false,
  queued: false,
  running: false,
  cancel_requested: false,
  in_review: false,
  needs_inspection: false,
  completed: true,
  cancelled: true,
  rejected: true,
  expired: true,
  failed: true,
} as const;
export type RequestState = keyof typeof REQUEST_STATE_TERMINAL;
export const REQUEST_STATES = Object.keys(REQUEST_STATE_TERMINAL) as RequestState[];
export const TERMINAL_REQUEST_STATES = REQUEST_STATES.filter((s) => REQUEST_STATE_TERMINAL[s]);
export const isTerminalRequestState = (state: RequestState): boolean => REQUEST_STATE_TERMINAL[state];

export const REQUIRED_ACTIONS = ["owner_approval", "owner_decision", "owner_review", "owner_attention", "owner_release"] as const;
export const CANCELLATION_EFFECTS = ["withdrawn", "dequeued", "stop_requested", "stop_not_delivered"] as const;
export const CANCELLATION_STOPPED = ["confirmed", "reported", "no"] as const;
export const SESSION_READINESS = ["ready", "not_ready"] as const;
export const SESSION_ACTIONS = ["submit"] as const;
export const PRIORITIES = ["normal", "low"] as const;
export const PRIORITY_DEFAULT = "normal" as const;
export const DELIVERY_VALUES = ["typed", "unconfirmed"] as const;

export const RETRY_AFTER_HEADER = "Retry-After";
export const WWW_AUTHENTICATE_HEADER = "WWW-Authenticate";
export const ALLOW_HEADER = "Allow";
export const CORRELATION_HEADER = "Relay-Correlation-Id";
export const CACHE_CONTROL_HEADER = "Cache-Control";

// Design 5.4 problem codes with their HTTP status.
export const PROBLEM_STATUS = {
  "bad-request": 400,
  "idempotency-key-required": 400,
  "invalid-credential": 401,
  "origin-not-allowed": 403,
  "secure-transport-required": 403,
  "insufficient-scope": 403,
  "not-found": 404,
  "method-not-allowed": 405,
  "idempotency-conflict": 409,
  "session-not-ready": 409,
  "already-finished": 409,
  "idempotency-key-expired": 410,
  "result-unavailable": 410,
  "length-required": 411,
  "too-large": 413,
  "unsupported-media-type": 415,
  "misdirected": 421,
  "invalid-content": 422,
  "rate-limited": 429,
  "backlog-full": 429,
  "internal": 500,
  "busy": 503,
} as const;
export type ProblemCode = keyof typeof PROBLEM_STATUS;
export const PROBLEM_CODES = Object.keys(PROBLEM_STATUS) as ProblemCode[];

// Design 5.1/5.4, review 2: every error answer carries the two common headers;
// 401, 429 and 405 add their required headers.
export const PROBLEM_COMMON_HEADERS = [CACHE_CONTROL_HEADER, CORRELATION_HEADER] as const;
const PROBLEM_EXTRA_HEADERS: Partial<Record<ProblemCode, readonly string[]>> = {
  "invalid-credential": [WWW_AUTHENTICATE_HEADER],
  "rate-limited": [RETRY_AFTER_HEADER],
  "backlog-full": [RETRY_AFTER_HEADER],
  busy: [RETRY_AFTER_HEADER],
  "method-not-allowed": [ALLOW_HEADER],
};
export const PROBLEM_HEADERS: Readonly<Record<ProblemCode, readonly string[]>> = Object.fromEntries(
  PROBLEM_CODES.map((code) => [code, [...PROBLEM_COMMON_HEADERS, ...(PROBLEM_EXTRA_HEADERS[code] ?? [])]]),
) as unknown as Record<ProblemCode, readonly string[]>;

// Design 5.2 and 5.5 limits as named constants.
export const SESSIONS_LIMIT_MIN = 1;
export const SESSIONS_LIMIT_MAX = 50;
export const SESSIONS_LIMIT_DEFAULT = 20;
export const CURSOR_MAX = 512;
export const TITLE_MAX = 80;
export const ASSIGNMENT_TEXT_MAX = 32_000;
export const IDEMPOTENCY_KEY_MIN = 1;
export const IDEMPOTENCY_KEY_MAX = 128;
export const RESULTS_MAX = 40;
export const VALIDATION_ERRORS_MAX = 10;
export const POLL_AFTER_OPEN_SECONDS = 30;
export const POLL_AFTER_RELEASE_SECONDS = 300;
export const REQUEST_BODY_MAX_BYTES = 200 * 1024;
export const REQUEST_BODY_TIMEOUT_MS = 10_000;
export const REQUEST_BODY_READS_MAX = 8;
export const REQUESTS_CLIENT_PER_SECOND = 5;
export const REQUESTS_CLIENT_PER_MINUTE = 60;
export const REQUESTS_ALL_PER_SECOND = 20;
export const REQUESTS_ALL_PER_MINUTE = 240;
export const IN_FLIGHT_CLIENT_MAX = 4;
export const IN_FLIGHT_ALL_MAX = 16;
export const NEW_REQUESTS_DAY_CLIENT = 20;
export const NEW_REQUESTS_DAY_CLIENT_MIN = 1;
export const NEW_REQUESTS_DAY_CLIENT_MAX = 50;
export const NEW_REQUESTS_DAY_ALL = 100;
export const OPEN_REQUESTS_CLIENT = 3;
export const OPEN_REQUESTS_CLIENT_MIN = 1;
export const OPEN_REQUESTS_CLIENT_MAX = 10;
export const OPEN_REQUESTS_ALL = 20;
/** Fixed Retry-After for an all-clients limit (A32), so one client cannot read another's activity. */
export const ALL_CLIENTS_RETRY_AFTER_SECONDS = 3600;
/** 5 of the lead's 20 open places (`ASSIGN_OPEN_PER_WORKER` in queueassign.ts). */
export const APPROVED_UNSENT_PER_SESSION_MAX = 5;
export const DOWNLOADS_CLIENT_MAX = 2;
export const DOWNLOADS_ALL_MAX = 4;
export const WORK_NEAR_FULL_PERCENT = 80;
export const BLOB_FOLDER_NEAR_FULL_PERCENT = 75;
export const CANCEL_STOP_PER_MINUTE = 2;

export const AUTHORIZATION_HEADER = "Authorization";
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_REPLAYED_HEADER = "Idempotency-Replayed";
export const LOCATION_HEADER = "Location";
export const NO_STORE = "no-store";
export const WWW_AUTHENTICATE = "Bearer";
export const MEDIA_JSON = "application/json";
export const MEDIA_PROBLEM_JSON = "application/problem+json";
export const MEDIA_OCTET_STREAM = "application/octet-stream";
/** The seven types `typeOf` in src/server/artifacthttp.ts can send for a deliverable. */
export const DELIVERABLE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain; charset=utf-8",
  MEDIA_OCTET_STREAM,
] as const;

export const IDEMPOTENCY_KEY_RE = /^[!-~]{1,128}$/; // 1..128 visible ASCII characters
export const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export const TIMESTAMP_PATTERN = TIMESTAMP_RE.source;
export const JSON_POINTER_RE = /^(?:\/(?:[^~/]|~[01])*)*$/;
export const JSON_POINTER_PATTERN = JSON_POINTER_RE.source;
export const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:; charset=utf-8)?$/;
export const MEDIA_TYPE_PATTERN = MEDIA_TYPE_RE.source;
export const DELIVER_NAME_PATTERN = "^(?:\\.*[^./\\\\\\p{Cc}\\p{Cf}\\u2028\\u2029](?:\\.*[^./\\\\\\p{Cc}\\p{Cf}\\u2028\\u2029])*\\.*|\\.{3,})$";
export const SESSION_NAME_PATTERN = "^[A-Za-z0-9](?:\\.?[A-Za-z0-9_-])*\\.?$";
export const API_TITLE_PATTERN = "^(?:[^\\P{L}\\u115F\\u1160\\u3164\\uFFA0]|[^\\P{N}\\u115F\\u1160\\u3164\\uFFA0]|[ .,:;'()\\/+_&!?%#@-]){1,80}$";
export const PROBLEM_TYPE_PATTERN = "^https?://[^\\s#]+#[^\\s]+$";
export const INSTANCE_PATTERN = "^urn:uuid:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
export const ASSIGNMENT_ID_PATTERN = "^w[0-9a-f]{8}$";
export const STATUS_URL_PATTERN = "^/api/v1/requests/req_[A-Za-z0-9_-]{22}$";

// --- the schema subset (design 5.6) ---------------------------------------------------------
export type JsonSchema = { readonly [keyword: string]: unknown };
export const VALIDATION_ERROR_CODES = [
  "required",
  "unexpected_field",
  "invalid_type",
  "invalid_enum",
  "too_short",
  "too_long",
  "invalid_pattern",
  "below_minimum",
  "above_maximum",
  "too_many_items",
  "control_character",
  "hidden_character",
  "invalid_unicode",
  "reserved_tag",
  "contains_token",
] as const;
export type ValidationErrorCode = (typeof VALIDATION_ERROR_CODES)[number];
export interface AgentValidationError { readonly pointer: string; readonly code: ValidationErrorCode }

const SCHEMA_KEYWORDS = new Set([
  "type", "properties", "items", "required", "additionalProperties", "enum",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "maxItems",
]);
const JSON_TYPES = new Set(["null", "boolean", "object", "array", "string", "number", "integer"]);
const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isInt = (v: unknown, min: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min;
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const validType = (t: unknown): boolean =>
  typeof t === "string" ? JSON_TYPES.has(t)
    : Array.isArray(t) && t.length > 0 && t.every((x) => typeof x === "string" && JSON_TYPES.has(x)) && new Set(t).size === t.length;

/** Throws when a schema uses anything outside the design 5.6 subset. Exported so tests and
 *  the OpenAPI generator can check their own schemas with the same rule. */
export function assertSchemaSubset(schema: unknown, seen: Set<unknown> = new Set()): void {
  if (!plain(schema)) throw new Error("schema must be a plain object");
  if (seen.has(schema)) throw new Error("schema contains a cycle");
  seen.add(schema);
  try {
    for (const key of Object.keys(schema)) {
      if (!SCHEMA_KEYWORDS.has(key)) throw new Error(`unsupported schema keyword: ${key}`);
    }
    if (hasOwn(schema, "type") && !validType(schema.type)) throw new Error("invalid schema type");
    if (hasOwn(schema, "additionalProperties") && schema.additionalProperties !== false) {
      throw new Error("additionalProperties must be false");
    }
    if (hasOwn(schema, "properties")) {
      if (!plain(schema.properties)) throw new Error("properties must be a plain object");
      for (const k of Object.keys(schema.properties)) assertSchemaSubset(schema.properties[k], seen);
    }
    if (hasOwn(schema, "items")) assertSchemaSubset(schema.items, seen);
    if (hasOwn(schema, "required")) {
      const r = schema.required;
      if (!Array.isArray(r) || !r.every((x) => typeof x === "string") || new Set(r).size !== r.length) {
        throw new Error("required must be an array of unique strings");
      }
    }
    if (hasOwn(schema, "enum")) {
      const e = schema.enum;
      if (!Array.isArray(e) || e.length === 0) throw new Error("enum must be a non-empty array");
      if (!e.every((x) => x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean")) {
        throw new Error("enum must contain JSON primitive values");
      }
    }
    for (const k of ["minLength", "maxLength", "maxItems"] as const) {
      if (hasOwn(schema, k) && !isInt(schema[k], 0)) throw new Error(`${k} must be a non-negative integer`);
    }
    if (hasOwn(schema, "minLength") && hasOwn(schema, "maxLength") && (schema.minLength as number) > (schema.maxLength as number)) {
      throw new Error("minLength exceeds maxLength");
    }
    for (const k of ["minimum", "maximum"] as const) {
      if (hasOwn(schema, k) && !isFiniteNumber(schema[k])) throw new Error(`${k} must be a finite number`);
    }
    if (hasOwn(schema, "minimum") && hasOwn(schema, "maximum") && (schema.minimum as number) > (schema.maximum as number)) {
      throw new Error("minimum exceeds maximum");
    }
    if (hasOwn(schema, "pattern")) {
      if (typeof schema.pattern !== "string") throw new Error("pattern must be a string");
      try { new RegExp(schema.pattern, "u"); } catch { throw new Error("invalid schema pattern"); }
    }
  } finally {
    seen.delete(schema);
  }
}

const FULL_TOKEN_RE = /hrat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}/;
const matchesType = (value: unknown, type: string): boolean => {
  switch (type) {
    case "null": return value === null;
    case "boolean": return typeof value === "boolean";
    case "object": return plain(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isSafeInteger(value);
    default: return false;
  }
};
const cpLength = (s: string): number => { let n = 0; for (const _ of s) n++; return n; };
const escapePointer = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

/** Validate a JSON value against the schema subset; returns at most `maxErrors` errors. */
export function validateValue(schema: JsonSchema, value: unknown, maxErrors = VALIDATION_ERRORS_MAX): AgentValidationError[] {
  assertSchemaSubset(schema);
  const errors: AgentValidationError[] = [];
  const cap = Number.isSafeInteger(maxErrors) && maxErrors >= 0 ? maxErrors : VALIDATION_ERRORS_MAX;
  const add = (pointer: string, code: ValidationErrorCode): void => { if (errors.length < cap) errors.push({ pointer, code }); };
  const walk = (s: JsonSchema, v: unknown, pointer: string): void => {
    if (errors.length >= cap) return;
    const type = s.type;
    if (type !== undefined) {
      const ok = typeof type === "string" ? matchesType(v, type) : (type as string[]).some((t) => matchesType(v, t));
      if (!ok) { add(pointer, "invalid_type"); return; }
    }
    if (s.enum !== undefined && !(s.enum as unknown[]).some((x) => Object.is(x, v))) add(pointer, "invalid_enum");
    if (typeof v === "string") {
      const n = cpLength(v);
      if (s.minLength !== undefined && n < (s.minLength as number)) add(pointer, "too_short");
      if (s.maxLength !== undefined && n > (s.maxLength as number)) add(pointer, "too_long");
      if (s.pattern !== undefined) {
        if (!new RegExp(s.pattern as string, "u").test(v)) add(pointer, "invalid_pattern");
      }
    }
    if (typeof v === "number") {
      if (s.minimum !== undefined && v < (s.minimum as number)) add(pointer, "below_minimum");
      if (s.maximum !== undefined && v > (s.maximum as number)) add(pointer, "above_maximum");
    }
    if (Array.isArray(v)) {
      if (s.maxItems !== undefined && v.length > (s.maxItems as number)) add(pointer, "too_many_items");
      if (s.items !== undefined) {
        for (let i = 0; i < v.length && errors.length < cap; i++) walk(s.items as JsonSchema, v[i], `${pointer}/${i}`);
      }
    }
    if (plain(v)) {
      const required = (s.required as string[] | undefined) ?? [];
      for (const k of required) {
        if (errors.length >= cap) return;
        if (!hasOwn(v, k)) add(`${pointer}/${escapePointer(k)}`, "required");
      }
      const props = (s.properties as Record<string, JsonSchema> | undefined) ?? {};
      let extraReported = false;
      for (const k of Object.keys(v)) {
        if (errors.length >= cap) return;
        if (hasOwn(props, k)) { walk(props[k]!, v[k], `${pointer}/${escapePointer(k)}`); continue; }
        if (s.additionalProperties === false && !extraReported) {
          add(pointer, "unexpected_field");
          extraReported = true;
        }
      }
    }
  };
  walk(schema, value, "");
  return errors;
}

// --- schemas ----------------------------------------------------------------
const nullable = (type: string): JsonSchema["type"] => [type, "null"];
const timestamp = (): JsonSchema => ({ type: "string", pattern: TIMESTAMP_PATTERN });
const problemType = (): JsonSchema => ({ type: "string", minLength: 1, maxLength: 512, pattern: PROBLEM_TYPE_PATTERN });

export const SESSION_ID_SCHEMA: JsonSchema = { type: "string", pattern: SESSION_ID_PATTERN };
export const REQUEST_ID_SCHEMA: JsonSchema = { type: "string", pattern: REQUEST_ID_PATTERN };
export const ARTIFACT_ID_SCHEMA: JsonSchema = { type: "string", pattern: ARTIFACT_ID_PATTERN };
export const IDEMPOTENCY_KEY_SCHEMA: JsonSchema = {
  type: "string", minLength: IDEMPOTENCY_KEY_MIN, maxLength: IDEMPOTENCY_KEY_MAX, pattern: IDEMPOTENCY_KEY_RE.source,
};
export const SESSIONS_QUERY_SCHEMA: JsonSchema = {
  type: "object", required: [], additionalProperties: false,
  properties: {
    limit: { type: "integer", minimum: SESSIONS_LIMIT_MIN, maximum: SESSIONS_LIMIT_MAX },
    cursor: { type: "string", minLength: 1, maxLength: CURSOR_MAX },
  },
};
export const SESSION_ITEM_SCHEMA: JsonSchema = {
  type: "object", required: ["id", "name", "readiness", "actions"], additionalProperties: false,
  properties: {
    id: SESSION_ID_SCHEMA,
    name: { type: "string", minLength: 1, maxLength: 64, pattern: SESSION_NAME_PATTERN },
    readiness: { type: "string", enum: [...SESSION_READINESS] },
    actions: { type: "array", maxItems: 1, items: { type: "string", enum: [...SESSION_ACTIONS] } },
  },
};
export const SESSIONS_RESPONSE_SCHEMA: JsonSchema = {
  type: "object", required: ["items", "nextCursor"], additionalProperties: false,
  properties: {
    items: { type: "array", maxItems: SESSIONS_LIMIT_MAX, items: SESSION_ITEM_SCHEMA },
    nextCursor: { type: nullable("string"), minLength: 1, maxLength: CURSOR_MAX },
  },
};
export const ASSIGNMENT_REQUEST_SCHEMA: JsonSchema = {
  type: "object", required: ["title", "brief"], additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: TITLE_MAX, pattern: API_TITLE_PATTERN },
    brief: { type: "string", minLength: 1, maxLength: ASSIGNMENT_TEXT_MAX },
    expectedOutcome: { type: "string", minLength: 1, maxLength: ASSIGNMENT_TEXT_MAX },
    priority: { type: "string", enum: [...PRIORITIES] },
    review: { type: "boolean" },
  },
};
export const ASSIGNMENT_ACCEPTED_SCHEMA: JsonSchema = {
  type: "object", required: ["id", "state", "statusUrl", "pollAfterSeconds"], additionalProperties: false,
  properties: {
    id: REQUEST_ID_SCHEMA,
    state: { type: "string", enum: [...REQUEST_STATES] },
    statusUrl: { type: "string", minLength: 1, maxLength: 128, pattern: STATUS_URL_PATTERN },
    pollAfterSeconds: { type: nullable("integer"), minimum: 0, enum: [POLL_AFTER_OPEN_SECONDS, POLL_AFTER_RELEASE_SECONDS, null] },
  },
};
export const PROGRESS_SCHEMA: JsonSchema = {
  type: "object", required: ["partsDone", "partsTotal"], additionalProperties: false,
  properties: {
    partsDone: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    partsTotal: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
};
export const CANCELLATION_SCHEMA: JsonSchema = {
  type: "object", required: ["effect", "stopped"], additionalProperties: false,
  properties: {
    effect: { type: "string", enum: [...CANCELLATION_EFFECTS] },
    stopped: { type: "string", enum: [...CANCELLATION_STOPPED] },
  },
};
export const RESULT_SCHEMA: JsonSchema = {
  type: "object", required: ["artifactId", "name", "size", "mediaType", "version", "releasedAt"], additionalProperties: false,
  properties: {
    artifactId: ARTIFACT_ID_SCHEMA,
    name: { type: "string", minLength: 1, maxLength: 120, pattern: DELIVER_NAME_PATTERN },
    size: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    mediaType: { type: "string", minLength: 1, maxLength: 100, pattern: MEDIA_TYPE_PATTERN },
    version: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    releasedAt: timestamp(),
  },
};
export const REQUEST_STATUS_SCHEMA: JsonSchema = {
  type: "object",
  required: [
    "id", "sessionId", "state", "terminal", "createdAt", "updatedAt", "expiresAt",
    "assignment", "delivery", "progress", "requiredAction", "cancellation", "results", "pollAfterSeconds",
  ],
  additionalProperties: false,
  properties: {
    id: REQUEST_ID_SCHEMA,
    sessionId: SESSION_ID_SCHEMA,
    state: { type: "string", enum: [...REQUEST_STATES] },
    terminal: { type: "boolean" },
    createdAt: timestamp(),
    updatedAt: timestamp(),
    expiresAt: { type: nullable("string"), minLength: 1, maxLength: 32, pattern: TIMESTAMP_PATTERN },
    assignment: {
      type: nullable("object"), required: ["id"], additionalProperties: false,
      properties: { id: { type: "string", minLength: 1, maxLength: 64, pattern: ASSIGNMENT_ID_PATTERN } },
    },
    delivery: { type: nullable("string"), enum: [...DELIVERY_VALUES, null] },
    progress: {
      type: nullable("object"), required: ["partsDone", "partsTotal"], additionalProperties: false,
      properties: PROGRESS_SCHEMA.properties,
    },
    requiredAction: { type: nullable("string"), enum: [...REQUIRED_ACTIONS, null] },
    cancellation: {
      type: nullable("object"), required: ["effect", "stopped"], additionalProperties: false,
      properties: CANCELLATION_SCHEMA.properties,
    },
    results: { type: "array", maxItems: RESULTS_MAX, items: RESULT_SCHEMA },
    pollAfterSeconds: { type: nullable("integer"), minimum: 0, enum: [POLL_AFTER_OPEN_SECONDS, POLL_AFTER_RELEASE_SECONDS, null] },
  },
};
export const CANCEL_REQUEST_SCHEMA: JsonSchema = {
  type: "object", required: [], additionalProperties: false, properties: {},
};
export const DELIVERABLE_RESPONSE_SCHEMA: JsonSchema = { type: "string" };
export const PROBLEM_SCHEMA: JsonSchema = {
  type: "object", required: ["type", "title", "status", "detail", "instance", "code"], additionalProperties: false,
  properties: {
    type: problemType(),
    title: { type: "string", minLength: 1, maxLength: 200 },
    status: { type: "integer", minimum: 400, maximum: 599 },
    detail: { type: "string", minLength: 1, maxLength: 1000 },
    instance: { type: "string", minLength: 1, maxLength: 64, pattern: INSTANCE_PATTERN },
    code: { type: "string", enum: [...PROBLEM_CODES] },
    errors: {
      type: "array", maxItems: VALIDATION_ERRORS_MAX,
      items: {
        type: "object", required: ["pointer", "code"], additionalProperties: false,
        properties: {
          pointer: { type: "string", maxLength: 256, pattern: JSON_POINTER_PATTERN },
          code: { type: "string", enum: [...VALIDATION_ERROR_CODES] },
        },
      },
    },
  },
};

export const AGENT_API_SCHEMAS = {
  sessionId: SESSION_ID_SCHEMA,
  requestId: REQUEST_ID_SCHEMA,
  artifactId: ARTIFACT_ID_SCHEMA,
  idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  sessionsQuery: SESSIONS_QUERY_SCHEMA,
  sessionItem: SESSION_ITEM_SCHEMA,
  sessionsResponse: SESSIONS_RESPONSE_SCHEMA,
  assignmentRequest: ASSIGNMENT_REQUEST_SCHEMA,
  assignmentAccepted: ASSIGNMENT_ACCEPTED_SCHEMA,
  progress: PROGRESS_SCHEMA,
  cancellation: CANCELLATION_SCHEMA,
  result: RESULT_SCHEMA,
  requestStatus: REQUEST_STATUS_SCHEMA,
  cancelRequest: CANCEL_REQUEST_SCHEMA,
  deliverableResponse: DELIVERABLE_RESPONSE_SCHEMA,
  problem: PROBLEM_SCHEMA,
} as const;

// --- route table ------------------------------------------------------------
export type AgentMethod = "GET" | "POST";
export interface AgentPathParam { readonly name: string; readonly schema: JsonSchema }
export interface AgentHeaderParam { readonly name: string; readonly schema: JsonSchema }
export interface AgentBodySpec {
  readonly required: boolean;
  readonly allowEmpty?: true;
  readonly mediaType: typeof MEDIA_JSON;
  readonly maxBytes: number;
  readonly schema: JsonSchema;
}
export interface AgentSuccessSpec {
  readonly status: number;
  /** One media type, or a list of alternatives for the same status (download deliverables). */
  readonly mediaType: string | readonly string[];
  readonly schema: JsonSchema;
  readonly binary?: true;
  readonly headers: readonly string[];
}
export interface AgentRoute {
  readonly operationId: "listSessions" | "createAssignment" | "getRequest" | "downloadDeliverable" | "cancelRequest";
  readonly method: AgentMethod;
  readonly path: string;
  readonly scope: AgentScope;
  readonly pathParams: readonly AgentPathParam[];
  readonly querySchema?: JsonSchema;
  readonly requiredHeaders: readonly AgentHeaderParam[];
  readonly body?: AgentBodySpec;
  readonly success: readonly AgentSuccessSpec[];
  readonly problems: readonly ProblemCode[];
  /** Route text that belongs to the contract; scripts/openapi.ts renders it into the description. */
  readonly description?: string;
}

const COMMON_JSON_HEADERS = [CACHE_CONTROL_HEADER, CORRELATION_HEADER] as const;
const COMMON_PROBLEMS: readonly ProblemCode[] = [
  "bad-request", "invalid-credential", "origin-not-allowed", "secure-transport-required",
  "insufficient-scope", "method-not-allowed", "misdirected", "rate-limited", "internal", "busy",
];
const BODY_PROBLEMS: readonly ProblemCode[] = [
  "length-required", "too-large", "unsupported-media-type", "invalid-content",
];
const WITH = (base: readonly ProblemCode[], extra: readonly ProblemCode[]): readonly ProblemCode[] => [...base, ...extra];

export const AGENT_API_ROUTES: readonly AgentRoute[] = [
  {
    operationId: "listSessions",
    method: "GET",
    path: `${AGENT_API_BASE}/sessions`,
    scope: "sessions:read",
    pathParams: [],
    querySchema: SESSIONS_QUERY_SCHEMA,
    requiredHeaders: [],
    success: [{ status: 200, mediaType: MEDIA_JSON, schema: SESSIONS_RESPONSE_SCHEMA, headers: COMMON_JSON_HEADERS }],
    problems: COMMON_PROBLEMS,
    description:
      `List sessions the client is authorized to see, readiness and permitted actions only. `
      + `limit is ${SESSIONS_LIMIT_MIN} to ${SESSIONS_LIMIT_MAX} and defaults to ${SESSIONS_LIMIT_DEFAULT}; pass the returned nextCursor as cursor for the next page. `
      + `A grant without sessions:read leaves its session out; 403 insufficient-scope is returned only when no session is left and one was left out for that reason, and no grants gives an empty list. `
      + `A cursor is bound to the integration that received it. `
      + `A container or teamless session cannot be granted, so it never appears.`,
  },
  {
    operationId: "createAssignment",
    method: "POST",
    path: `${AGENT_API_BASE}/sessions/{id}/assignments`,
    scope: "requests:create",
    pathParams: [{ name: "id", schema: SESSION_ID_SCHEMA }],
    requiredHeaders: [{ name: IDEMPOTENCY_KEY_HEADER, schema: IDEMPOTENCY_KEY_SCHEMA }],
    body: { required: true, mediaType: MEDIA_JSON, maxBytes: REQUEST_BODY_MAX_BYTES, schema: ASSIGNMENT_REQUEST_SCHEMA },
    success: [{
      status: 202, mediaType: MEDIA_JSON, schema: ASSIGNMENT_ACCEPTED_SCHEMA,
      headers: [...COMMON_JSON_HEADERS, LOCATION_HEADER, RETRY_AFTER_HEADER, IDEMPOTENCY_REPLAYED_HEADER],
    }],
    problems: WITH(COMMON_PROBLEMS, [
      "idempotency-key-required", "not-found", "idempotency-conflict", "session-not-ready",
      "idempotency-key-expired", "backlog-full", ...BODY_PROBLEMS,
    ]),
  },
  {
    operationId: "getRequest",
    method: "GET",
    path: `${AGENT_API_BASE}/requests/{id}`,
    scope: "requests:read",
    pathParams: [{ name: "id", schema: REQUEST_ID_SCHEMA }],
    requiredHeaders: [],
    success: [{ status: 200, mediaType: MEDIA_JSON, schema: REQUEST_STATUS_SCHEMA, headers: COMMON_JSON_HEADERS }],
    problems: WITH(COMMON_PROBLEMS, ["not-found"]),
  },
  {
    operationId: "downloadDeliverable",
    method: "GET",
    path: `${AGENT_API_BASE}/requests/{id}/deliverables/{artifactId}`,
    scope: "results:read",
    pathParams: [{ name: "id", schema: REQUEST_ID_SCHEMA }, { name: "artifactId", schema: ARTIFACT_ID_SCHEMA }],
    requiredHeaders: [],
    success: [{
      status: 200, mediaType: DELIVERABLE_MEDIA_TYPES, schema: DELIVERABLE_RESPONSE_SCHEMA, binary: true,
      headers: [
        ...COMMON_JSON_HEADERS, "Content-Type", "Content-Length", "Content-Disposition",
        "X-Content-Type-Options", "Content-Security-Policy",
      ],
    }],
    problems: WITH(COMMON_PROBLEMS, ["not-found", "result-unavailable"]),
  },
  {
    operationId: "cancelRequest",
    method: "POST",
    path: `${AGENT_API_BASE}/requests/{id}/cancel`,
    scope: "requests:cancel",
    pathParams: [{ name: "id", schema: REQUEST_ID_SCHEMA }],
    requiredHeaders: [],
    body: { required: false, allowEmpty: true, mediaType: MEDIA_JSON, maxBytes: REQUEST_BODY_MAX_BYTES, schema: CANCEL_REQUEST_SCHEMA },
    success: [
      { status: 200, mediaType: MEDIA_JSON, schema: REQUEST_STATUS_SCHEMA, headers: COMMON_JSON_HEADERS },
      { status: 202, mediaType: MEDIA_JSON, schema: REQUEST_STATUS_SCHEMA, headers: [...COMMON_JSON_HEADERS, RETRY_AFTER_HEADER] },
    ],
    problems: WITH(COMMON_PROBLEMS, ["not-found", "already-finished", ...BODY_PROBLEMS]),
  },
];

// --- server-side text check (design 5.2) -------------------------------------
const ROLE_WHY_CODE: Record<RoleTextWhy, ValidationErrorCode> = {
  type: "invalid_type",
  empty: "too_short",
  long: "too_long",
  line_ends: "control_character",
  control: "control_character",
  invisible: "hidden_character",
  surrogate: "invalid_unicode",
  tag: "reserved_tag",
};
export interface NormalizedAssignmentText {
  readonly title: string;
  readonly brief: string;
  readonly expectedOutcome: string;
}
export type AssignmentTextCheck =
  | { readonly ok: true; readonly value: NormalizedAssignmentText }
  | { readonly ok: false; readonly errors: readonly AgentValidationError[] };

/** Normalise assignment text fields (CRLF -> LF) before `validateValue(ASSIGNMENT_REQUEST_SCHEMA, ...)`.
 *  B7 calls this on the parsed body before the schema runs, so maxLength and the combined 32,000
 *  character limit count after CRLF became one LF; unknown fields survive so the schema still
 *  refuses them, and the input object is never mutated. */
export function normalizeAssignmentRequest(input: unknown): unknown {
  if (!plain(input)) return input;
  const out: Record<string, unknown> = { ...input };
  for (const key of ["title", "brief", "expectedOutcome"] as const) {
    const v = out[key];
    if (typeof v === "string") out[key] = v.replace(/\r\n/g, "\n");
  }
  return out;
}

/** Check title, brief and expectedOutcome: CRLF becomes LF, then the shared role-text scan
 *  refuses controls, hidden/bidi/tag/filler characters, lone surrogates and closing section
 *  tags, and the title is checked with isTitle. Limits are counted in Unicode code points after
 *  normalization (B7 normalises with normalizeAssignmentRequest before the schema too). Errors
 *  carry only a pointer and a fixed code, never the value. */
export function checkAssignmentText(input: unknown): AssignmentTextCheck {
  if (!plain(input)) return { ok: false, errors: [{ pointer: "", code: "invalid_type" }] };
  const errors: AgentValidationError[] = [];
  const read = (key: "title" | "brief" | "expectedOutcome", pointer: string, required: boolean): string | undefined => {
    const present = hasOwn(input, key) && input[key] !== undefined;
    if (!present) {
      if (required) errors.push({ pointer, code: "required" });
      return undefined;
    }
    const raw = input[key];
    if (typeof raw !== "string") {
      errors.push({ pointer, code: "invalid_type" });
      return undefined;
    }
    const normalized = raw.replace(/\r\n/g, "\n");
    if (normalized.trim() === "") {
      errors.push({ pointer, code: "too_short" });
      return undefined;
    }
    const scan = scanRoleText(normalized);
    if (!scan.ok) {
      errors.push({ pointer, code: ROLE_WHY_CODE[scan.why] });
      return undefined;
    }
    // A full Relay token must never be copied into a brief the owner reads; a bare half stays text.
    if (FULL_TOKEN_RE.test(normalized)) {
      errors.push({ pointer, code: "contains_token" });
      return undefined;
    }
    if (key === "title" && !isTitle(normalized)) {
      errors.push({ pointer, code: cpLength(normalized) > TITLE_MAX ? "too_long" : "invalid_pattern" });
      return undefined;
    }
    return normalized;
  };
  const title = read("title", "/title", true);
  const brief = read("brief", "/brief", true);
  const outcomePresent = hasOwn(input, "expectedOutcome") && input.expectedOutcome !== undefined;
  const expectedOutcome = read("expectedOutcome", "/expectedOutcome", false);
  if (errors.length > 0 || title === undefined || brief === undefined) return { ok: false, errors };
  const outcome = expectedOutcome ?? "";
  if (cpLength(brief) + cpLength(outcome) > ASSIGNMENT_TEXT_MAX) {
    return { ok: false, errors: [{ pointer: outcomePresent ? "/expectedOutcome" : "/brief", code: "too_long" }] };
  }
  return { ok: true, value: { title, brief, expectedOutcome: outcome } };
}

// Every schema in the contract is checked when this module loads: a schema outside the
// design 5.6 subset throws here, not on the first request.
for (const schema of Object.values(AGENT_API_SCHEMAS)) assertSchemaSubset(schema);
for (const route of AGENT_API_ROUTES) {
  for (const p of route.pathParams) assertSchemaSubset(p.schema);
  if (route.querySchema !== undefined) assertSchemaSubset(route.querySchema);
  for (const h of route.requiredHeaders) assertSchemaSubset(h.schema);
  if (route.body !== undefined) assertSchemaSubset(route.body.schema);
  for (const s of route.success) assertSchemaSubset(s.schema);
}
