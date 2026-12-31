#!/usr/bin/env node
// w114e39fb-t1: write docs/openapi/agent-api-v1.json from the shared contract (design 5.6).
// The route table and plain JSON Schemas in src/shared/agentapi.ts are the only source;
// this file adds only the OpenAPI envelope, shared responses/headers/parameters, the
// operation rules and per-route problem code narrowing.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENT_API_ROUTES,
  AGENT_API_SCHEMAS,
  AGENT_API_VERSION,
  ALLOW_HEADER,
  ASSIGNMENT_TEXT_MAX,
  CACHE_CONTROL_HEADER,
  CORRELATION_HEADER,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_REPLAYED_HEADER,
  LOCATION_HEADER,
  MEDIA_PROBLEM_JSON,
  NO_STORE,
  POLL_AFTER_OPEN_SECONDS,
  POLL_AFTER_RELEASE_SECONDS,
  PRIORITY_DEFAULT,
  PROBLEM_HEADERS,
  PROBLEM_STATUS,
  RETRY_AFTER_HEADER,
  SESSIONS_LIMIT_DEFAULT,
  SESSIONS_LIMIT_MAX,
  SESSIONS_LIMIT_MIN,
  WWW_AUTHENTICATE,
  WWW_AUTHENTICATE_HEADER,
  type AgentRoute,
  type JsonSchema,
  type ProblemCode,
} from "../src/shared/agentapi.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const OPENAPI_DOCUMENT_PATH = join(HERE, "..", "docs", "openapi", "agent-api-v1.json");

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const componentName = (key: string): string => key.charAt(0).toUpperCase() + key.slice(1);
const unique = (values: readonly string[]): string[] => [...new Set(values)];

const SCHEMA_REFS = new Map<JsonSchema, string>();
for (const key of Object.keys(AGENT_API_SCHEMAS) as Array<keyof typeof AGENT_API_SCHEMAS>) {
  SCHEMA_REFS.set(AGENT_API_SCHEMAS[key], componentName(key));
}

const schemaComponentName = (schema: JsonSchema, where: string): string => {
  const name = SCHEMA_REFS.get(schema);
  if (name === undefined) throw new Error(`schema used by ${where} is not in AGENT_API_SCHEMAS`);
  return name;
};
const schemaRef = (schema: JsonSchema, where: string): { $ref: string } => ({
  $ref: `#/components/schemas/${schemaComponentName(schema, where)}`,
});

/** Copy a contract schema, replacing any nested schema that is itself a contract
 *  object with a $ref to its component. The nullable progress/cancellation copies in
 *  RequestStatus are not the Progress/Cancellation objects by identity and stay inline. */
const documentSchema = (schema: JsonSchema, top = true): JsonSchema => {
  if (!top) {
    const name = SCHEMA_REFS.get(schema);
    if (name !== undefined) return { $ref: `#/components/schemas/${name}` };
  }
  const out: Obj = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && isObj(value)) {
      const props: Obj = {};
      for (const [prop, propSchema] of Object.entries(value)) {
        if (isObj(propSchema)) props[prop] = documentSchema(propSchema as JsonSchema, false);
        else props[prop] = clone(propSchema);
      }
      out.properties = props;
    } else if (key === "items" && isObj(value)) {
      out.items = documentSchema(value as JsonSchema, false);
    } else {
      out[key] = clone(value);
    }
  }
  return out;
};

const ALL_DOCUMENT_SCHEMAS: Record<string, JsonSchema> = {};
for (const key of Object.keys(AGENT_API_SCHEMAS) as Array<keyof typeof AGENT_API_SCHEMAS>) {
  ALL_DOCUMENT_SCHEMAS[componentName(key)] = documentSchema(AGENT_API_SCHEMAS[key]);
}

const CONTENT_TYPE_HEADER = "Content-Type";
const CONTENT_LENGTH_HEADER = "Content-Length";
const CONTENT_DISPOSITION_HEADER = "Content-Disposition";
const X_CONTENT_TYPE_OPTIONS_HEADER = "X-Content-Type-Options";
const CONTENT_SECURITY_POLICY_HEADER = "Content-Security-Policy";

const headerObject = (name: string, required: boolean, allow?: string): Obj => {
  switch (name) {
    case CACHE_CONTROL_HEADER:
      return { description: "Always no-store.", required, schema: { type: "string", enum: [NO_STORE] } };
    case CORRELATION_HEADER:
      return { description: "Correlation id made by Relay; a client-supplied id is never copied.", required, schema: { type: "string", minLength: 1 } };
    case ALLOW_HEADER:
      if (allow === undefined || allow === "") throw new Error("Allow header needs the methods allowed on the path");
      return { description: "HTTP methods allowed on this path.", required, schema: { type: "string", enum: [allow] } };
    case WWW_AUTHENTICATE_HEADER:
      return { description: "Bearer challenge.", required, schema: { type: "string", enum: [WWW_AUTHENTICATE] } };
    case RETRY_AFTER_HEADER:
      return { description: "Delay before retrying, in seconds.", required, schema: { type: "integer", minimum: 0 } };
    case LOCATION_HEADER:
      return { description: "URL of the request status resource.", required, schema: { type: "string", minLength: 1 } };
    case IDEMPOTENCY_REPLAYED_HEADER:
      return { description: "Present and true only when the same key and content were sent before.", required, schema: { type: "string", enum: ["true"] } };
    case CONTENT_LENGTH_HEADER:
      return { description: "Byte length of the file.", required, schema: { type: "integer", minimum: 0 } };
    case CONTENT_DISPOSITION_HEADER:
      return { description: "Always attachment, with safe filename parameters.", required, schema: { type: "string", pattern: "^attachment(?:;|$)" } };
    case X_CONTENT_TYPE_OPTIONS_HEADER:
      return { description: "Always nosniff.", required, schema: { type: "string", enum: ["nosniff"] } };
    case CONTENT_SECURITY_POLICY_HEADER:
      return { description: "Always default-src 'none'; sandbox.", required, schema: { type: "string", enum: ["default-src 'none'; sandbox"] } };
    default:
      throw new Error(`unsupported response header: ${name}`);
  }
};

const headerComponentKey = (name: string, required: boolean, allow?: string): string => {
  switch (name) {
    case CACHE_CONTROL_HEADER: return "CacheControl";
    case CORRELATION_HEADER: return "RelayCorrelationId";
    case ALLOW_HEADER: {
      if (allow === undefined || allow === "") throw new Error("Allow header needs the methods allowed on the path");
      const tag = allow.split(/[^A-Za-z0-9]+/).filter(Boolean).map(componentName).join("");
      return `Allow${tag}`;
    }
    case WWW_AUTHENTICATE_HEADER: return "WwwAuthenticate";
    case RETRY_AFTER_HEADER: return required ? "RetryAfter" : "RetryAfterOptional";
    case LOCATION_HEADER: return "Location";
    case IDEMPOTENCY_REPLAYED_HEADER: return "IdempotencyReplayed";
    case CONTENT_LENGTH_HEADER: return "ContentLength";
    case CONTENT_DISPOSITION_HEADER: return "ContentDisposition";
    case X_CONTENT_TYPE_OPTIONS_HEADER: return "XContentTypeOptions";
    case CONTENT_SECURITY_POLICY_HEADER: return "ContentSecurityPolicy";
    default: throw new Error(`unsupported response header: ${name}`);
  }
};

type Components = {
  responses: Record<string, Obj>;
  headers: Record<string, Obj>;
  parameters: Record<string, Obj>;
};

const headersFor = (components: Components, names: readonly string[], requiredFor: (name: string) => boolean, allow?: string): Obj => {
  const out: Obj = {};
  for (const name of unique(names)) {
    if (name === CONTENT_TYPE_HEADER) continue; // OpenAPI ignores Content-Type in response headers
    const required = requiredFor(name);
    const key = headerComponentKey(name, required, allow);
    if (components.headers[key] === undefined) components.headers[key] = headerObject(name, required, allow);
    out[name] = { $ref: `#/components/headers/${key}` };
  }
  return out;
};

const PARAMETER_DESCRIPTIONS: Record<string, string> = {
  LimitQuery: `Maximum number of sessions to return (${SESSIONS_LIMIT_MIN} to ${SESSIONS_LIMIT_MAX}, default ${SESSIONS_LIMIT_DEFAULT}).`,
  CursorQuery: "Opaque page cursor returned as nextCursor by a previous call.",
  SessionIdPath: "Session id from a previous session list.",
  RequestIdPath: "Request id returned when a request was created.",
  ArtifactIdPath: "Released artifact id from the request status.",
  IdempotencyKeyHeader: `1 to ${IDEMPOTENCY_KEY_MAX} visible ASCII characters; repeating the same key with the same content returns the original request.`,
};

const parameterRef = (components: Components, key: string, make: () => Obj): { $ref: string } => {
  if (components.parameters[key] === undefined) {
    const description = PARAMETER_DESCRIPTIONS[key];
    const parameter = make();
    if (description !== undefined) parameter.description = description;
    components.parameters[key] = parameter;
  }
  return { $ref: `#/components/parameters/${key}` };
};

const allowedMethodsByPath = (): Map<string, string> => {
  const methods = new Map<string, string[]>();
  for (const route of AGENT_API_ROUTES) {
    const list = methods.get(route.path) ?? [];
    if (!list.includes(route.method)) list.push(route.method);
    methods.set(route.path, list);
  }
  return new Map([...methods].map(([path, list]) => [path, [...list].sort().join(", ")]));
};

// One Problem schema in components, narrowed inline at each response (design 5.6).
const problemResponseSchema = (status: number, codes: readonly ProblemCode[]): Obj => ({
  allOf: [
    { $ref: "#/components/schemas/Problem" },
    {
      properties: {
        status: { const: status },
        code: { enum: [...codes] },
      },
    },
  ],
});

const problemResponseName = (status: number, codes: readonly ProblemCode[], allow: string | undefined): string => {
  const methodTag = codes.includes("method-not-allowed") && allow !== undefined
    ? `-${allow.replace(/[^A-Za-z0-9]+/g, "")}`
    : "";
  return `Problem${status}-${codes.join("-")}${methodTag}`;
};

const SUMMARIES: Record<AgentRoute["operationId"], string> = {
  listSessions: "List authorized sessions",
  createAssignment: "Submit an assignment request",
  getRequest: "Get request status",
  downloadDeliverable: "Download a released deliverable",
  cancelRequest: "Cancel a request",
};

const DESCRIPTIONS: Record<AgentRoute["operationId"], string> = {
  listSessions:
    `List sessions the client is authorized to see, readiness and permitted actions only. `
    + `limit is ${SESSIONS_LIMIT_MIN} to ${SESSIONS_LIMIT_MAX} and defaults to ${SESSIONS_LIMIT_DEFAULT}; pass the returned nextCursor as cursor for the next page. `
    + `A container or teamless session cannot be granted, so it never appears.`,
  createAssignment:
    `Submit a brief for a session's lead. brief and expectedOutcome together are at most ${ASSIGNMENT_TEXT_MAX} characters; CRLF becomes LF and hidden or control characters (zero-width, bidi, tag and filler) are refused. `
    + `priority defaults to ${PRIORITY_DEFAULT}; review is a wish and the owner picks the reviewer. `
    + `A full Relay token in the text is refused with code contains_token; a bare hrat_ prefix is plain text. `
    + `The request waits for the owner's approval before anything reaches an agent; follow statusUrl and poll after pollAfterSeconds. `
    + `Repeating the same Idempotency-Key with the same content returns the original request (Idempotency-Replayed: true); different content is 409 idempotency-conflict and must not be retried with that key.`,
  getRequest:
    `Return safe status for one request: state, terminal flag, the assignment id when created, delivery, progress, the required human action, cancellation and released result references. `
    + `Poll after pollAfterSeconds: ${POLL_AFTER_OPEN_SECONDS} while open; ${POLL_AFTER_RELEASE_SECONDS} when completed and nothing is released (requiredAction is owner_release while the owner has not released a result yet, or null when there is no file to release); pollAfterSeconds null means stop polling. `
    + `A missing, foreign or deleted request gives the same 404. `
    + `assignment.id is information only and is never accepted as input. `
    + `cancellation.stopped is confirmed (withdrawn or dequeued), reported (the agent closed it after a Stop) or no: Relay has no confirmation that the work stopped, also when the owner closed the assignment.`,
  downloadDeliverable:
    `Download a released deliverable for one request as raw bytes. `
    + `The bytes are always sent as Content-Disposition: attachment with the type computed from the bytes, X-Content-Type-Options: nosniff and Content-Security-Policy: default-src 'none'; sandbox. `
    + `Only an authorized, explicitly released version belonging to this request is served; a missing or damaged blob is 410 result-unavailable. `
    + `A missing, foreign or deleted object gives the same 404.`,
  cancelRequest:
    `Withdraw a pending request or ask to stop a running one; the body is empty or {}. `
    + `The answer reports cancellation: effect is withdrawn, dequeued, stop_requested or stop_not_delivered; stopped is confirmed when withdrawn or dequeued, reported when the agent closed it after a Stop, and no otherwise: Relay has no confirmation that the work stopped, also when the owner closed the assignment. `
    + `A process the agent started may keep running. `
    + `A request that already finished gives 409 already-finished; cancelling an already cancelled request returns the recorded answer. `
    + `A missing, foreign or deleted request gives the same 404.`,
};

const INFO_DESCRIPTION =
  `REST v1 for an authorized agent to submit work to Relay, follow it and retrieve released results. `
  + `Use Authorization: Bearer only; any Origin header is refused and OPTIONS and HEAD return 405. `
  + `POST bodies must be application/json with a declared length; unknown fields are refused at every level. `
  + `Missing, foreign, ungranted, ended and deleted objects give the same 404. `
  + `Every answer carries Cache-Control: no-store and a Relay-Correlation-Id made by Relay; errors are RFC 9457 application/problem+json with a fixed code and never echo input. `
  + `A new request waits for the owner's approval; poll after pollAfterSeconds. Retry a timed-out, lost, 5xx or 429 submission with the same Idempotency-Key; a cancel has no Idempotency-Key and can simply be repeated. `
  + `A 409 idempotency-conflict means the first request with that key stands: do not send the task again under another key; repeat the exact original content to get it.`;

const STATUS_TEXT: Record<number, string> = { 200: "OK", 202: "Accepted" };

const successHeaderRequired = (name: string): boolean =>
  name === CACHE_CONTROL_HEADER
  || name === CORRELATION_HEADER
  || name === LOCATION_HEADER
  || name === CONTENT_LENGTH_HEADER
  || name === CONTENT_DISPOSITION_HEADER
  || name === X_CONTENT_TYPE_OPTIONS_HEADER
  || name === CONTENT_SECURITY_POLICY_HEADER;

type ProblemOccurrence = {
  status: number;
  responses: Obj;
  signature: string;
  name: string;
  response: Obj;
};

const buildPaths = (components: Components): Obj => {
  const paths: Obj = {};
  const allowByPath = allowedMethodsByPath();
  const problemOccurrences: ProblemOccurrence[] = [];
  for (const route of AGENT_API_ROUTES) {
    const parameters: Obj[] = [];
    for (const param of route.pathParams) {
      const schemaName = schemaComponentName(param.schema, `${route.operationId} path parameter ${param.name}`);
      parameters.push(parameterRef(components, `${schemaName}Path`, () => ({
        name: param.name,
        in: "path",
        required: true,
        schema: schemaRef(param.schema, `${route.operationId} path parameter ${param.name}`),
      })));
    }
    if (route.querySchema !== undefined) {
      const props = (route.querySchema.properties as Record<string, JsonSchema> | undefined) ?? {};
      const required = new Set((route.querySchema.required as string[] | undefined) ?? []);
      for (const [name, schema] of Object.entries(props)) {
        const propertySchema: JsonSchema = name === "limit"
          ? { ...clone(schema), default: SESSIONS_LIMIT_DEFAULT }
          : clone(schema);
        parameters.push(parameterRef(components, `${componentName(name)}Query`, () => ({
          name,
          in: "query",
          required: required.has(name),
          schema: propertySchema,
        })));
      }
    }
    for (const header of route.requiredHeaders) {
      const schemaName = schemaComponentName(header.schema, `${route.operationId} header ${header.name}`);
      parameters.push(parameterRef(components, `${schemaName}Header`, () => ({
        name: header.name,
        in: "header",
        required: true,
        schema: schemaRef(header.schema, `${route.operationId} header ${header.name}`),
      })));
    }

    const requestBody = route.body === undefined ? undefined : {
      description: `${route.body.allowEmpty ? "Empty body or {}." : "JSON request body."} Maximum size: ${route.body.maxBytes} bytes.`,
      required: route.body.required,
      content: {
        [route.body.mediaType]: {
          schema: schemaRef(route.body.schema, `${route.operationId} request body`),
        },
      },
    };

    const responses: Obj = {};
    const responseByStatus = new Map<number, Obj>();
    for (const success of route.success) {
      if (responseByStatus.has(success.status)) throw new Error(`${route.operationId}: duplicate response status ${success.status}`);
      const mediaTypes = typeof success.mediaType === "string" ? [success.mediaType] : [...success.mediaType];
      const content: Obj = {};
      for (const mediaType of mediaTypes) {
        content[mediaType] = success.binary === true ? {} : {
          schema: schemaRef(success.schema, `${route.operationId} success ${success.status}`),
        };
      }
      responseByStatus.set(success.status, {
        description: STATUS_TEXT[success.status] ?? `Status ${success.status}`,
        headers: headersFor(components, unique([CACHE_CONTROL_HEADER, CORRELATION_HEADER, ...success.headers]), successHeaderRequired),
        content,
      });
    }

    const allow = allowByPath.get(route.path);
    const problemGroups = new Map<number, ProblemCode[]>();
    for (const code of route.problems) {
      const status = PROBLEM_STATUS[code];
      const list = problemGroups.get(status) ?? [];
      if (!list.includes(code)) list.push(code);
      problemGroups.set(status, list);
    }
    for (const [status, rawCodes] of [...problemGroups].sort((a, b) => a[0] - b[0])) {
      if (responseByStatus.has(status)) throw new Error(`${route.operationId}: problem status ${status} collides with a success status`);
      const codes = [...rawCodes].sort();
      const extraHeaders: string[] = [];
      for (const code of codes) for (const h of PROBLEM_HEADERS[code]) extraHeaders.push(h);
      const response: Obj = {
        description: `RFC 9457 problem: ${codes.join(", ")}.`,
        headers: headersFor(components, unique(extraHeaders), () => true, allow),
        content: {
          [MEDIA_PROBLEM_JSON]: {
            schema: problemResponseSchema(status, codes),
          },
        },
      };
      responseByStatus.set(status, response);
      problemOccurrences.push({
        status,
        responses,
        signature: JSON.stringify(response),
        name: problemResponseName(status, codes, allow),
        response,
      });
    }
    for (const status of [...responseByStatus.keys()].sort((a, b) => a - b)) {
      responses[String(status)] = responseByStatus.get(status)!;
    }

    const operation: Obj = {
      operationId: route.operationId,
      summary: SUMMARIES[route.operationId],
      description: `Required scope: ${route.scope}. ${route.description ?? DESCRIPTIONS[route.operationId]}`,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(requestBody !== undefined ? { requestBody } : {}),
      responses,
    };
    const item = (paths[route.path] as Obj | undefined) ?? {};
    const method = route.method.toLowerCase();
    if (method in item) throw new Error(`duplicate route ${route.method} ${route.path}`);
    item[method] = operation;
    paths[route.path] = item;
  }

  // Share identical problem answers under components.responses and reference them.
  const groups = new Map<string, { name: string; response: Obj; items: ProblemOccurrence[] }>();
  for (const occurrence of problemOccurrences) {
    const group = groups.get(occurrence.signature);
    if (group === undefined) groups.set(occurrence.signature, { name: occurrence.name, response: occurrence.response, items: [occurrence] });
    else group.items.push(occurrence);
  }
  for (const group of groups.values()) {
    if (group.items.length < 2) continue;
    const existing = components.responses[group.name];
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(group.response)) {
      throw new Error(`response component name collision: ${group.name}`);
    }
    components.responses[group.name] = group.response;
    for (const occurrence of group.items) occurrence.responses[String(occurrence.status)] = { $ref: `#/components/responses/${group.name}` };
  }
  return paths;
};

const selectReferencedSchemas = (paths: Obj, components: Components): Record<string, JsonSchema> => {
  const used = new Set<string>();
  const scan = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const value of node) scan(value);
      return;
    }
    if (!isObj(node)) return;
    if (typeof node.$ref === "string" && node.$ref.startsWith("#/components/schemas/")) {
      const name = node.$ref.slice("#/components/schemas/".length);
      if (!used.has(name)) {
        const schema = ALL_DOCUMENT_SCHEMAS[name];
        if (schema === undefined) throw new Error(`referenced schema is not in AGENT_API_SCHEMAS: ${name}`);
        used.add(name);
        scan(schema);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref") continue;
      scan(value);
    }
  };
  scan(paths);
  scan(components.responses);
  scan(components.headers);
  scan(components.parameters);
  const schemas: Record<string, JsonSchema> = {};
  for (const key of Object.keys(AGENT_API_SCHEMAS) as Array<keyof typeof AGENT_API_SCHEMAS>) {
    const name = componentName(key);
    if (used.has(name)) schemas[name] = ALL_DOCUMENT_SCHEMAS[name]!;
  }
  return schemas;
};

export function buildOpenApiDocument(): Obj {
  const components: Components = { responses: {}, headers: {}, parameters: {} };
  const paths = buildPaths(components);
  const schemas = selectReferencedSchemas(paths, components);
  return {
    openapi: "3.1.0",
    info: {
      title: "Herdr Relay Agent API",
      version: AGENT_API_VERSION,
      description: INFO_DESCRIPTION,
    },
    servers: [{
      url: "https://{host}",
      description: "Your Relay address. HTTPS only.",
      variables: { host: { default: "relay.example" } },
    }],
    paths,
    components: {
      schemas,
      responses: components.responses,
      headers: components.headers,
      parameters: components.parameters,
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Relay bearer token; send it only in the Authorization header.",
        },
      },
    },
    security: [{ bearerAuth: [] }],
  };
}

export function renderOpenApiDocument(): string {
  return `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
}

export function writeOpenApiDocument(outPath = OPENAPI_DOCUMENT_PATH): string {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, renderOpenApiDocument(), "utf8");
  return outPath;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeOpenApiDocument();
}
