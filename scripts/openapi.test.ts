// w114e39fb-t1: the generated OpenAPI 3.1 document stays equal to the contract, valid
// against the official 3.1 schema, and the contract validator agrees with ajv.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import Ajv2020 from "ajv/dist/2020.js";
import { tmpDir } from "../src/server/testtmp.ts";
import {
  AGENT_API_ROUTES,
  AGENT_API_SCHEMAS,
  AGENT_API_VERSION,
  ASSIGNMENT_TEXT_MAX,
  CACHE_CONTROL_HEADER,
  CORRELATION_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  POLL_AFTER_OPEN_SECONDS,
  POLL_AFTER_RELEASE_SECONDS,
  PRIORITY_DEFAULT,
  PROBLEM_HEADERS,
  PROBLEM_STATUS,
  RETRY_AFTER_HEADER,
  SESSIONS_LIMIT_DEFAULT,
  SESSIONS_LIMIT_MAX,
  SESSIONS_LIMIT_MIN,
  WWW_AUTHENTICATE_HEADER,
  assertSchemaSubset,
  validateValue,
  type JsonSchema,
  type ProblemCode,
} from "../src/shared/agentapi.ts";
import {
  OPENAPI_DOCUMENT_PATH,
  buildOpenApiDocument,
  renderOpenApiDocument,
  writeOpenApiDocument,
} from "./openapi.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "openapi-3.1-schema.json");
const RID = "req_A2345678901234567890_-";
const SID = "ses_A2345678901234567890_-";
const AID = "art_A2345678901234567890_-";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const componentName = (key: string): string => key.charAt(0).toUpperCase() + key.slice(1);
const schemaRefFor = (schema: JsonSchema): { $ref: string } => {
  for (const [key, value] of Object.entries(AGENT_API_SCHEMAS)) {
    if (value === schema) return { $ref: `#/components/schemas/${componentName(key)}` };
  }
  assert.fail("route schema is not in AGENT_API_SCHEMAS");
};
const resolveSchemaRefs = (doc: { components: { schemas: Record<string, JsonSchema> } }, node: unknown, seen: string[] = []): unknown => {
  if (Array.isArray(node)) return node.map((value) => resolveSchemaRefs(doc, value, seen));
  if (!isObj(node)) return node;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/components/schemas/")) {
    const name = node.$ref.slice("#/components/schemas/".length);
    if (seen.includes(name)) assert.fail(`cyclic schema ref: ${node.$ref}`);
    const target = doc.components.schemas[name];
    if (target === undefined) assert.fail(`unresolved schema ref: ${node.$ref}`);
    const resolved = resolveSchemaRefs(doc, target, [...seen, name]);
    const siblings = Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => key !== "$ref")
        .map(([key, value]) => [key, resolveSchemaRefs(doc, value, seen)]),
    );
    if (Object.keys(siblings).length === 0) return resolved;
    return { ...(isObj(resolved) ? resolved : {}), ...siblings };
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, resolveSchemaRefs(doc, value, seen)]));
};
const preview = (v: unknown): string => {
  const text = JSON.stringify(v) ?? String(v);
  return text.length > 160 ? `${text.slice(0, 160)}...` : text;
};
const cpLength = (s: string): number => [...s].length;

const sessionItem = (): Record<string, unknown> => ({ id: SID, name: "shop", readiness: "ready", actions: ["submit"] });
const result = (): Record<string, unknown> => ({
  artifactId: AID, name: "report.md", size: 12, mediaType: "text/plain; charset=utf-8", version: 1, releasedAt: "2026-12-31T10:00:00Z",
});
const requestStatus = (): Record<string, unknown> => ({
  id: RID, sessionId: SID, state: "running", terminal: false,
  createdAt: "2026-12-31T10:00:00Z", updatedAt: "2026-12-31T10:20:00Z", expiresAt: null,
  assignment: { id: "w1a2b3c45" }, delivery: "typed", progress: { partsDone: 1, partsTotal: 3 },
  requiredAction: null, cancellation: null, results: [result()], pollAfterSeconds: 30,
});
const problem = (): Record<string, unknown> => ({
  type: "https://example.test/Agent-API.md#bad-request", title: "Bad request", status: 400,
  detail: "The request could not be read.", instance: "urn:uuid:0123abcd-0123-4abc-8abc-0123456789ab",
  code: "bad-request", errors: [{ pointer: "/brief", code: "hidden_character" }],
});

// (a) regeneration is deterministic and byte-identical to the checked-in document.
test("[w114e39fb-t1] regenerates docs/openapi/agent-api-v1.json byte for byte", () => {
  const rendered = renderOpenApiDocument();
  assert.equal(renderOpenApiDocument(), rendered, "rendering twice gives the same bytes");
  const out = join(tmpDir("hw-openapi-"), "agent-api-v1.json");
  writeOpenApiDocument(out);
  assert.deepEqual(readFileSync(out), readFileSync(OPENAPI_DOCUMENT_PATH), "written bytes equal docs/openapi/agent-api-v1.json (run: node scripts/openapi.ts)");
  assert.equal(readFileSync(OPENAPI_DOCUMENT_PATH, "utf8"), rendered, "the checked-in document is the rendered document (run: node scripts/openapi.ts)");
});

// (b) the document is a valid OpenAPI 3.1 document.
test("[w114e39fb-t1] the document validates against the OpenAPI 3.1 schema with ajv", () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
  const defs = fixture.$defs as Record<string, Record<string, unknown>>;
  assert.equal(defs.schema?.$dynamicAnchor, "meta");
  assert.equal(JSON.stringify(fixture).split('"$dynamicAnchor":"meta"').length - 1, 1, "one dynamic anchor: meta");
  assert.equal(JSON.stringify(fixture).split('"$dynamicRef":"#meta"').length - 1 > 0, true, "all dynamic refs point at #meta");
  // Ajv 8.21.0 does not resolve a $dynamicRef target that was never evaluated, so #meta would
  // fall back to the enclosing schema. The root already requires type object, so evaluating
  // $defs/schema first with a redundant allOf accepts exactly the fixture's documents.
  const schema = { ...fixture, allOf: [{ $ref: "#/$defs/schema" }] };
  const ajv = new Ajv2020({ strict: false, allErrors: true, dynamicRef: true });
  const validate = ajv.compile(schema);
  const doc = JSON.parse(readFileSync(OPENAPI_DOCUMENT_PATH, "utf8"));
  assert.equal(validate(doc), true, ajv.errorsText(validate.errors));
  assert.equal(doc.openapi, "3.1.0");
  assert.equal(doc.info.version, AGENT_API_VERSION);
  const invalid = clone(doc) as Record<string, unknown>;
  delete invalid.info;
  assert.equal(validate(invalid), false, "the validator is not vacuous");
  const invalidParameter = clone(doc) as { components: { parameters: { LimitQuery: { schema: unknown } } } };
  invalidParameter.components.parameters.LimitQuery.schema = "not a schema";
  assert.equal(validate(invalidParameter), false, "the validator checks schemas inside parameters");
  const invalidResponse = clone(doc) as { paths: Record<string, { get: { responses: Record<string, Record<string, unknown>> } }> };
  invalidResponse.paths["/api/v1/sessions"]!.get.responses["200"]!.unexpected = true;
  assert.equal(validate(invalidResponse), false, "the validator checks responses inside operations");
  const docComponents = doc.components as {
    headers: Record<string, { schema?: unknown }>;
    parameters: Record<string, { schema?: unknown }>;
  };
  const schemaAjv = new Ajv2020({ strict: false, allErrors: true, dynamicRef: true });
  for (const [name, header] of Object.entries(docComponents.headers)) {
    assert.ok(isObj(header.schema), `${name}: header has a schema`);
    assert.doesNotThrow(() => schemaAjv.compile(clone(header.schema) as JsonSchema), `${name}: ajv compiles the header schema`);
  }
  for (const [name, parameter] of Object.entries(docComponents.parameters)) {
    if (isObj(parameter.schema) && typeof parameter.schema.$ref === "string") continue;
    assert.ok(isObj(parameter.schema), `${name}: parameter has an inline schema`);
    assert.doesNotThrow(() => schemaAjv.compile(clone(parameter.schema) as JsonSchema), `${name}: ajv compiles the parameter schema`);
  }
});

// Header and route-table invariants: every answer carries the common headers, 405 has Allow,
// 401 has WWW-Authenticate, 429 has Retry-After, and every documented code is route-specific.
test("[w114e39fb-t1] every answer and problem response carries the contract headers", () => {
  type HeaderShape = { required?: boolean; schema?: JsonSchema };
  type ParameterShape = { name?: string; in?: string; required?: boolean; description?: string; schema?: JsonSchema };
  type ResponseShape = { $ref?: string; headers?: Record<string, unknown>; content?: Record<string, { schema?: unknown }>; description?: string };
  const doc = buildOpenApiDocument() as unknown as {
    info: { description?: string };
    servers: unknown[];
    security: unknown[];
    paths: Record<string, Record<string, Record<string, unknown>>>;
    components: {
      schemas: Record<string, JsonSchema>;
      responses: Record<string, ResponseShape>;
      headers: Record<string, HeaderShape>;
      parameters: Record<string, ParameterShape>;
      securitySchemes: Record<string, { type?: string; scheme?: string; description?: string }>;
    };
  };
  const baseNames = Object.keys(AGENT_API_SCHEMAS).map(componentName).sort();
  for (const name of Object.keys(doc.components.schemas)) {
    assert.ok(baseNames.includes(name), `${name}: component schema comes from the contract`);
  }
  assert.ok("Problem" in doc.components.schemas, "the shared Problem schema is present");
  assert.ok("SessionItem" in doc.components.schemas && "Result" in doc.components.schemas, "the item schemas are present");
  assert.equal("DeliverableResponse" in doc.components.schemas, false, "unused binary schema is omitted");
  for (const unused of ["SessionsQuery", "Progress", "Cancellation"]) {
    assert.equal(unused in doc.components.schemas, false, `${unused}: unreferenced schema is omitted`);
  }
  const contractByName = new Map<string, JsonSchema>();
  for (const [key, schema] of Object.entries(AGENT_API_SCHEMAS)) contractByName.set(componentName(key), schema);
  for (const [name, schema] of Object.entries(doc.components.schemas)) {
    const contractSchema = contractByName.get(name);
    assert.ok(contractSchema !== undefined, `${name}: contract schema exists`);
    assert.deepEqual(
      resolveSchemaRefs(doc, schema),
      clone(contractSchema),
      `${name}: document component schema equals the contract schema after resolving refs`,
    );
  }
  assert.deepEqual(doc.security, [{ bearerAuth: [] }], "every operation uses bearerAuth");
  assert.equal(doc.components.securitySchemes.bearerAuth?.type, "http", "bearerAuth is HTTP bearer");
  assert.equal(doc.components.securitySchemes.bearerAuth?.scheme, "bearer", "bearerAuth scheme");
  assert.match(String(doc.components.securitySchemes.bearerAuth?.description ?? ""), /bearer/i, "bearerAuth description");
  const infoDescription = String(doc.info.description ?? "");
  for (const rule of ["Authorization: Bearer", "Origin", "405", "404", "problem+json", "no-store", "Idempotency-Key", "cancel has no Idempotency-Key", "409 idempotency-conflict", "pollAfterSeconds"]) {
    assert.ok(infoDescription.includes(rule), `info.description states ${rule}`);
  }
  const resolveHeader = (entry: unknown, where: string): HeaderShape => {
    if (isObj(entry) && typeof entry.$ref === "string" && entry.$ref.startsWith("#/components/headers/")) {
      const found = doc.components.headers[entry.$ref.slice("#/components/headers/".length)];
      if (found !== undefined) return found;
    }
    assert.fail(`${where}: header is not a resolvable components/headers reference`);
  };
  const resolveParameter = (entry: unknown, where: string): ParameterShape => {
    if (isObj(entry) && typeof entry.$ref === "string" && entry.$ref.startsWith("#/components/parameters/")) {
      const found = doc.components.parameters[entry.$ref.slice("#/components/parameters/".length)];
      if (found !== undefined) return found;
    }
    assert.fail(`${where}: parameter is not a resolvable components/parameters reference`);
  };
  const resolveResponse = (entry: unknown, where: string): ResponseShape => {
    if (isObj(entry) && typeof entry.$ref === "string" && entry.$ref.startsWith("#/components/responses/")) {
      const found = doc.components.responses[entry.$ref.slice("#/components/responses/".length)];
      if (found !== undefined) return found;
    }
    if (isObj(entry)) return entry as ResponseShape;
    assert.fail(`${where}: response is neither inline nor a resolvable components/responses reference`);
  };
  const ajv = new Ajv2020({ strict: false, allErrors: true, dynamicRef: true });
  const problemValidators = new Map<string, ReturnType<typeof ajv.compile>>();
  const methods = new Map<string, string[]>();
  for (const r of AGENT_API_ROUTES) methods.set(r.path, [...(methods.get(r.path) ?? []), r.method]);
  assert.deepEqual(Object.keys(doc.paths).sort(), [...new Set(AGENT_API_ROUTES.map((r) => r.path))].sort());

  for (const route of AGENT_API_ROUTES) {
    const item = doc.paths[route.path]!;
    assert.deepEqual(Object.keys(item), [route.method.toLowerCase()], `${route.operationId}: one method per path in the table`);
    const op = item[route.method.toLowerCase()]!;
    assert.equal(op.operationId, route.operationId);
    const params = ((op.parameters as unknown[] | undefined) ?? []).map((p) => resolveParameter(p, `${route.operationId} parameter`));
    assert.deepEqual(
      params.filter((p) => p.in === "path").map((p) => ({ name: p.name, in: p.in, required: p.required, schema: p.schema })),
      route.pathParams.map((p) => ({ name: p.name, in: "path", required: true, schema: schemaRefFor(p.schema) })),
      `${route.operationId}: path parameters match the route table`,
    );
    assert.deepEqual(
      params.filter((p) => p.in === "header").map((p) => ({ name: p.name, in: p.in, required: p.required, schema: p.schema })),
      route.requiredHeaders.map((h) => ({ name: h.name, in: "header", required: true, schema: schemaRefFor(h.schema) })),
      `${route.operationId}: header parameters match the route table`,
    );
    const queryProps = route.querySchema === undefined
      ? {}
      : ((route.querySchema.properties as Record<string, JsonSchema> | undefined) ?? {});
    const queryRequired = route.querySchema === undefined
      ? []
      : ((route.querySchema.required as string[] | undefined) ?? []);
    assert.deepEqual(
      params.filter((p) => p.in === "query").map((p) => ({ name: p.name, in: p.in, required: p.required, schema: p.schema })),
      Object.entries(queryProps).map(([name, schema]) => ({
        name,
        in: "query",
        required: queryRequired.includes(name),
        schema: name === "limit" ? { ...clone(schema), default: SESSIONS_LIMIT_DEFAULT } : clone(schema),
      })),
      `${route.operationId}: query parameters match the route table`,
    );
    for (const p of params) {
      assert.ok(String(p.description ?? "").length > 0, `${route.operationId}: ${p.in} ${p.name} has a description`);
      if (p.name === "limit") {
        assert.ok(String(p.description).includes(`${SESSIONS_LIMIT_MIN} to ${SESSIONS_LIMIT_MAX}`), `${route.operationId}: limit description bounds`);
        assert.ok(String(p.description).includes(`default ${SESSIONS_LIMIT_DEFAULT}`), `${route.operationId}: limit description default`);
      }
      if (p.name === "Idempotency-Key") {
        assert.ok(String(p.description).includes("visible ASCII characters"), `${route.operationId}: idempotency key description`);
      }
    }
    const description = String(op.description ?? "");
    assert.ok(description.includes(`Required scope: ${route.scope}.`), `${route.operationId}: description states its scope`);
    switch (route.operationId) {
      case "listSessions":
        assert.ok(description.includes(`${SESSIONS_LIMIT_MIN} to ${SESSIONS_LIMIT_MAX}`), "listSessions description states limit bounds");
        assert.ok(description.includes(`defaults to ${SESSIONS_LIMIT_DEFAULT}`), "listSessions description states the limit default");
        break;
      case "createAssignment":
        assert.ok(description.includes(String(ASSIGNMENT_TEXT_MAX)), "createAssignment description states the text limit");
        assert.ok(description.includes("CRLF becomes LF") && description.includes("hidden") && description.includes("control"), "createAssignment description states text normalization and hidden character rules");
        assert.ok(description.includes(`defaults to ${PRIORITY_DEFAULT}`), "createAssignment description states the priority default");
        assert.ok(description.includes("Idempotency-Key") && description.includes("idempotency-conflict"), "createAssignment description states idempotency rules");
        break;
      case "getRequest":
        assert.ok(description.includes(String(POLL_AFTER_OPEN_SECONDS)) && description.includes(String(POLL_AFTER_RELEASE_SECONDS)), "getRequest description states poll delays");
        assert.ok(description.includes("owner_release") && description.includes("owner has not released a result yet"), "getRequest description states the release poll rule");
        assert.ok(description.includes("null means stop polling"), "getRequest description states the poll end rule");
        assert.ok(description.includes("also when the owner closed the assignment"), "getRequest description explains stopped no when the owner closed it");
        break;
      case "downloadDeliverable":
        assert.ok(description.includes("attachment") && description.includes("nosniff") && description.includes("sandbox"), "downloadDeliverable description states the response safety headers");
        break;
      case "cancelRequest":
        assert.ok(description.includes("already-finished") && description.includes("stopped"), "cancelRequest description states its outcomes");
        assert.ok(description.includes("also when the owner closed the assignment"), "cancelRequest description explains stopped no when the owner closed it");
        break;
    }
    const requestBody = op.requestBody as { required?: boolean; description?: string; content?: Record<string, { schema?: unknown }> } | undefined;
    if (route.body === undefined) {
      assert.equal(requestBody, undefined, `${route.operationId}: no request body`);
    } else {
      if (!isObj(requestBody)) assert.fail(`${route.operationId}: requestBody is missing`);
      assert.equal(requestBody.required, route.body.required, `${route.operationId}: requestBody required`);
      assert.deepEqual(Object.keys(requestBody.content ?? {}), [route.body.mediaType], `${route.operationId}: requestBody media type`);
      assert.deepEqual(requestBody.content?.[route.body.mediaType]?.schema, schemaRefFor(route.body.schema), `${route.operationId}: requestBody schema`);
      assert.ok(String(requestBody.description ?? "").includes(`${route.body.maxBytes} bytes`), `${route.operationId}: requestBody size`);
      if (route.body.allowEmpty === true) assert.ok(String(requestBody.description ?? "").includes("Empty body or {}"), `${route.operationId}: empty body allowed`);
    }
    const responses = op.responses as Record<string, ResponseShape>;
    const successStatuses = route.success.map((s) => String(s.status));
    const problemStatuses = [...new Set(route.problems.map((c) => String(PROBLEM_STATUS[c])))];
    assert.deepEqual(Object.keys(responses).sort(), [...new Set([...successStatuses, ...problemStatuses])].sort(), `${route.operationId}: documented statuses`);
    const allowed = [...new Set(methods.get(route.path) ?? [])].sort().join(", ");

    for (const [status, entry] of Object.entries(responses)) {
      const response = resolveResponse(entry, `${route.operationId} ${status}`);
      const headers: Record<string, HeaderShape> = {};
      for (const [name, headerEntry] of Object.entries(response.headers ?? {})) {
        headers[name] = resolveHeader(headerEntry, `${route.operationId} ${status} ${name}`);
      }
      assert.ok(CACHE_CONTROL_HEADER in headers, `${route.operationId} ${status}: Cache-Control`);
      assert.ok(CORRELATION_HEADER in headers, `${route.operationId} ${status}: Relay-Correlation-Id`);
      assert.equal(headers[CACHE_CONTROL_HEADER]!.required, true, `${route.operationId} ${status}: Cache-Control required`);
      assert.equal(headers[CORRELATION_HEADER]!.required, true, `${route.operationId} ${status}: Relay-Correlation-Id required`);
      if (successStatuses.includes(status)) {
        const spec = route.success.find((s) => String(s.status) === status);
        if (spec === undefined) assert.fail(`${route.operationId} ${status}: success status from the route table`);
        const mediaTypes = typeof spec.mediaType === "string" ? [spec.mediaType] : [...spec.mediaType];
        assert.deepEqual(
          Object.keys(response.content ?? {}).sort(),
          [...mediaTypes].sort(),
          `${route.operationId} ${status}: success media types match the route table`,
        );
        for (const mediaType of mediaTypes) {
          if (spec.binary === true) {
            assert.deepEqual(response.content?.[mediaType], {}, `${route.operationId} ${status} ${mediaType}: binary body has no schema`);
          } else {
            assert.deepEqual(response.content?.[mediaType], { schema: schemaRefFor(spec.schema) }, `${route.operationId} ${status} ${mediaType}: success schema`);
          }
        }
        const expectedHeaders = [...new Set([CACHE_CONTROL_HEADER, CORRELATION_HEADER, ...spec.headers])]
          .filter((name) => name !== "Content-Type")
          .sort();
        assert.deepEqual(Object.keys(headers).sort(), expectedHeaders, `${route.operationId} ${status}: success headers`);
        assert.equal("Content-Type" in headers, false, `${route.operationId} ${status}: Content-Type is represented by content, not a header`);
        const optionalHeaders = new Set([RETRY_AFTER_HEADER, IDEMPOTENCY_REPLAYED_HEADER]);
        for (const name of expectedHeaders) {
          assert.equal(headers[name]!.required, !optionalHeaders.has(name), `${route.operationId} ${status}: ${name} required`);
        }
        continue;
      }
      const codes = route.problems.filter((c) => String(PROBLEM_STATUS[c]) === status);
      assert.ok(codes.length > 0, `${route.operationId} ${status}: came from the route table`);
      for (const code of codes) for (const h of PROBLEM_HEADERS[code]) assert.ok(h in headers, `${route.operationId} ${status}: ${h} for ${code}`);
      if (codes.includes("method-not-allowed")) {
        assert.ok("Allow" in headers, `${route.operationId} 405: Allow`);
        assert.deepEqual(headers["Allow"]!.schema, { type: "string", enum: [allowed] }, `${route.operationId} 405: Allow value`);
        assert.equal(headers["Allow"]!.required, true, `${route.operationId} 405: Allow required`);
      }
      const problemSchema = response.content?.["application/problem+json"]?.schema;
      if (!isObj(problemSchema) || !Array.isArray(problemSchema.allOf) || problemSchema.allOf.length !== 2) {
        assert.fail(`${route.operationId} ${status}: problem schema is a narrowed allOf`);
      }
      assert.deepEqual(problemSchema.allOf[0], { $ref: "#/components/schemas/Problem" }, `${route.operationId} ${status}: shared Problem ref`);
      const narrow = problemSchema.allOf[1];
      if (!isObj(narrow) || !isObj(narrow.properties)) assert.fail(`${route.operationId} ${status}: narrowing properties`);
      const narrowProps = narrow.properties as Record<string, { const?: unknown; enum?: unknown[] }>;
      assert.deepEqual(narrowProps.code?.enum, [...codes].sort(), `${route.operationId} ${status}: documented codes`);
      assert.equal(narrowProps.status?.const, Number(status), `${route.operationId} ${status}: body status`);
      const problemKey = JSON.stringify(problemSchema);
      let validateProblem = problemValidators.get(problemKey);
      if (validateProblem === undefined) {
        validateProblem = ajv.compile({ ...problemSchema, components: doc.components });
        problemValidators.set(problemKey, validateProblem);
      }
      const sample = {
        type: "https://example.test/Agent-API.md#problem", title: "Problem", status: Number(status),
        detail: "The request could not be handled.", instance: "urn:uuid:0123abcd-0123-4abc-8abc-0123456789ab",
        code: codes[0]!,
      };
      assert.equal(validateProblem(sample), true, `${route.operationId} ${status}: problem sample matches the inline schema`);
      assert.equal(validateProblem({ ...sample, code: "not-a-documented-code" }), false, `${route.operationId} ${status}: other code refused`);
      assert.equal(validateProblem({ ...sample, status: Number(status) + 1 }), false, `${route.operationId} ${status}: other status refused`);
      if (codes.includes("invalid-credential")) {
        assert.equal(headers[WWW_AUTHENTICATE_HEADER]!.required, true, `${route.operationId} ${status}: WWW-Authenticate required`);
      }
      if (codes.includes("rate-limited") || codes.includes("backlog-full") || codes.includes("busy")) {
        assert.equal(headers[RETRY_AFTER_HEADER]!.required, true, `${route.operationId} ${status}: Retry-After required`);
      }
    }
    assert.ok(successStatuses.length > 0, route.operationId);
    assert.ok(problemStatuses.length > 0, route.operationId);
  }

  const checkRefs = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((v, i) => checkRefs(v, `${path}/${i}`));
      return;
    }
    if (!isObj(node)) return;
    if (typeof node.$ref === "string") {
      assert.ok(node.$ref.startsWith("#/"), `${path}: local ref ${node.$ref}`);
      let cur: unknown = doc;
      for (const raw of node.$ref.slice(2).split("/")) {
        const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
        assert.ok(isObj(cur) && key in cur, `${path}: unresolved $ref ${node.$ref}`);
        cur = (cur as Record<string, unknown>)[key];
      }
    }
    for (const [k, v] of Object.entries(node)) checkRefs(v, `${path}/${k}`);
  };
  checkRefs(doc, "#");
  const serialized = renderOpenApiDocument();
  for (const name of Object.keys(doc.components.schemas)) {
    assert.ok(serialized.includes(`"$ref": "#/components/schemas/${name}"`), `${name}: component schema is referenced`);
  }
  for (const name of Object.keys(doc.components.responses)) {
    const count = serialized.split(`"$ref": "#/components/responses/${name}"`).length - 1;
    assert.ok(count >= 2, `${name}: shared response is referenced by at least two operations`);
  }
});

// (c) the contract validator and ajv must agree on the table and generated cases for every schema.
const PATTERN_SAMPLES = [
  "Check the guest checkout", "/brief", "key-1", "2026-12-31T10:00:00Z", "report.md", "shop",
  "text/plain; charset=utf-8", SID, RID, AID, "w1a2b3c45", `/api/v1/requests/${RID}`,
  "https://example.test/Agent-API.md#bad-request",
  "urn:uuid:0123abcd-0123-4abc-8abc-0123456789ab",
];

const matchesType = (v: unknown, t: string): boolean => {
  switch (t) {
    case "null": return v === null;
    case "boolean": return typeof v === "boolean";
    case "object": return isObj(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isSafeInteger(v);
    default: return false;
  }
};
const typesOf = (s: JsonSchema): string[] => {
  if (typeof s.type === "string") return [s.type];
  if (Array.isArray(s.type)) return s.type.filter((x): x is string => typeof x === "string");
  return ["object", "array", "string", "number", "integer", "boolean", "null"];
};
const propsOf = (s: JsonSchema): Record<string, JsonSchema> => isObj(s.properties) ? s.properties as Record<string, JsonSchema> : {};
const requiredOf = (s: JsonSchema): string[] => Array.isArray(s.required) ? s.required.filter((x): x is string => typeof x === "string") : [];

const sampleString = (s: JsonSchema): string => {
  const pattern = typeof s.pattern === "string" ? s.pattern : undefined;
  const min = typeof s.minLength === "number" ? s.minLength : 0;
  const max = typeof s.maxLength === "number" ? s.maxLength : Number.POSITIVE_INFINITY;
  if (pattern !== undefined) {
    const re = new RegExp(pattern, "u");
    const hit = PATTERN_SAMPLES.find((c) => re.test(c) && cpLength(c) >= min && cpLength(c) <= max);
    if (hit !== undefined) return hit;
    throw new Error(`no valid sample for pattern ${pattern}`);
  }
  if (max === 0) return "";
  return "a".repeat(Math.max(1, min));
};

const validFor = (schema: JsonSchema, type: string): unknown[] => {
  if (Array.isArray(schema.enum)) {
    const hit = (schema.enum as unknown[]).find((v) => matchesType(v, type));
    if (hit !== undefined || type === "null") {
      if (hit !== undefined) return [hit];
      if ((schema.enum as unknown[]).includes(null)) return [null];
    }
    return [];
  }
  switch (type) {
    case "null": return [null];
    case "boolean": return [true, false];
    case "string": return [sampleString(schema)];
    case "integer": {
      const min = typeof schema.minimum === "number" ? schema.minimum : 0;
      const max = typeof schema.maximum === "number" ? schema.maximum : Number.POSITIVE_INFINITY;
      let n = Math.ceil(min);
      if (n > max) n = Math.floor(max);
      return [n];
    }
    case "number": {
      const min = typeof schema.minimum === "number" ? schema.minimum : 0;
      const max = typeof schema.maximum === "number" ? schema.maximum : Number.POSITIVE_INFINITY;
      return [Math.min(min, max)];
    }
    case "array": {
      const itemSchema = isObj(schema.items) ? schema.items as JsonSchema : undefined;
      const maxItems = typeof schema.maxItems === "number" ? schema.maxItems : Number.POSITIVE_INFINITY;
      const out: unknown[] = [[]];
      if (itemSchema !== undefined && maxItems >= 1) out.push([validSamples(itemSchema)[0]]);
      return out;
    }
    case "object": {
      const props = propsOf(schema);
      const required = requiredOf(schema);
      const full: Record<string, unknown> = {};
      const minimal: Record<string, unknown> = {};
      for (const [name, propSchema] of Object.entries(props)) {
        const v = validSamples(propSchema)[0];
        full[name] = v;
        if (required.includes(name)) minimal[name] = v;
      }
      const same = JSON.stringify(full) === JSON.stringify(minimal);
      return same ? [full] : [full, minimal];
    }
    default: return [];
  }
};

function validSamples(schema: JsonSchema): unknown[] {
  const out: unknown[] = [];
  for (const type of typesOf(schema)) {
    for (const value of validFor(schema, type)) {
      const key = JSON.stringify(value);
      if (!out.some((x) => JSON.stringify(x) === key)) out.push(value);
    }
  }
  return out;
}

function* mutations(schema: JsonSchema, value: unknown, depth = 0): Generator<unknown> {
  if (depth > 4) return;
  for (const wrong of [null, true, false, 0, 1.5, "", "!", [], {}]) yield wrong;
  if (Array.isArray(schema.enum)) {
    if (typeof value === "string") yield `${value}__invalid`;
    else if (typeof value === "number") yield value + 1;
    else if (typeof value === "boolean") yield !value;
  }
  if (typeof value === "string") {
    const min = typeof schema.minLength === "number" ? schema.minLength : undefined;
    const max = typeof schema.maxLength === "number" ? schema.maxLength : undefined;
    if (min !== undefined && min > 0) yield "a".repeat(min - 1);
    if (max !== undefined) {
      yield "a".repeat(max + 1);
      if (max <= 2000) yield "😀".repeat(max + 1);
      if (max <= 32_000) yield "😀".repeat(max);
    }
    yield "a<b";
    yield "a\nb";
    yield "a\u200Bb";
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number") yield schema.minimum - 1;
    if (typeof schema.maximum === "number") yield schema.maximum + 1;
    if (typesOf(schema).includes("integer")) yield value + 0.5;
  }
  if (Array.isArray(value)) {
    const itemSchema = isObj(schema.items) ? schema.items as JsonSchema : undefined;
    const maxItems = typeof schema.maxItems === "number" ? schema.maxItems : undefined;
    if (itemSchema !== undefined && maxItems !== undefined) {
      const item = validSamples(itemSchema)[0];
      yield Array.from({ length: maxItems + 1 }, () => item);
    }
    if (itemSchema !== undefined && value.length > 0) {
      for (const m of mutations(itemSchema, value[0], depth + 1)) yield [m, ...value.slice(1)];
    }
    yield [];
    if (value.length > 0) yield value.slice(1);
    if (itemSchema !== undefined) yield [...value, validSamples(itemSchema)[0]];
  }
  if (isObj(value)) {
    const props = propsOf(schema);
    for (const k of Object.keys(value)) {
      const copy: Record<string, unknown> = { ...value };
      delete copy[k];
      yield copy;
      const propSchema = props[k];
      if (propSchema !== undefined) {
        for (const m of mutations(propSchema, value[k], depth + 1)) yield { ...value, [k]: m };
      }
    }
    for (const [k, propSchema] of Object.entries(props)) {
      if (!(k in value)) yield { ...value, [k]: validSamples(propSchema)[0] };
    }
    yield { ...value, extra: true };
  }
}

function generatedCases(schema: JsonSchema): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  const add = (v: unknown): void => {
    const key = JSON.stringify(v);
    if (key === undefined || seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };
  for (const value of validSamples(schema)) {
    add(value);
    for (const m of mutations(schema, value)) {
      add(m);
      if (out.length >= 1000) return out;
    }
  }
  return out;
}

test("[w114e39fb-t1] the validator and ajv agree on a table and generated cases for every schema", () => {
  const schemas: Record<string, JsonSchema> = {};
  for (const [key, schema] of Object.entries(AGENT_API_SCHEMAS)) schemas[componentName(key)] = schema;
  const baseComponents = Object.keys(schemas);
  const table: Array<{ name: string; value: unknown; valid: boolean }> = [
    { name: "SessionId", value: SID, valid: true },
    { name: "SessionId", value: RID, valid: false },
    { name: "RequestId", value: RID, valid: true },
    { name: "RequestId", value: "bad", valid: false },
    { name: "ArtifactId", value: AID, valid: true },
    { name: "ArtifactId", value: SID, valid: false },
    { name: "IdempotencyKey", value: "key-1", valid: true },
    { name: "IdempotencyKey", value: "a b", valid: false },
    { name: "IdempotencyKey", value: "x".repeat(129), valid: false },
    { name: "SessionsQuery", value: { limit: 20, cursor: "next" }, valid: true },
    { name: "SessionsQuery", value: { limit: 0 }, valid: false },
    { name: "SessionsQuery", value: { limit: 51 }, valid: false },
    { name: "SessionsQuery", value: { limit: 20, extra: true }, valid: false },
    { name: "SessionItem", value: sessionItem(), valid: true },
    { name: "SessionItem", value: { ...sessionItem(), name: "a..b" }, valid: false },
    { name: "SessionItem", value: { ...sessionItem(), readiness: "unknown" }, valid: false },
    { name: "SessionsResponse", value: { items: [], nextCursor: null }, valid: true },
    { name: "SessionsResponse", value: { items: Array.from({ length: 51 }, sessionItem), nextCursor: null }, valid: false },
    { name: "SessionsResponse", value: { items: [], nextCursor: 0 }, valid: false },
    { name: "AssignmentRequest", value: { title: "A", brief: "B" }, valid: true },
    { name: "AssignmentRequest", value: { title: "A", brief: "😀".repeat(32_000) }, valid: true },
    { name: "AssignmentRequest", value: { title: "A", brief: "😀".repeat(32_001) }, valid: false },
    { name: "AssignmentRequest", value: { title: "A", brief: "B", extra: true }, valid: false },
    { name: "AssignmentAccepted", value: { id: RID, state: "pending_approval", statusUrl: `/api/v1/requests/${RID}`, pollAfterSeconds: 30 }, valid: true },
    { name: "AssignmentAccepted", value: { id: RID, state: "pending_approval", statusUrl: `/api/v1/requests/${RID}`, pollAfterSeconds: 45 }, valid: false },
    { name: "Progress", value: { partsDone: 0, partsTotal: 0 }, valid: true },
    { name: "Progress", value: { partsDone: -1, partsTotal: 0 }, valid: false },
    { name: "Cancellation", value: { effect: "withdrawn", stopped: "confirmed" }, valid: true },
    { name: "Cancellation", value: { effect: "final", stopped: "confirmed" }, valid: false },
    { name: "Result", value: result(), valid: true },
    { name: "Result", value: { ...result(), size: -1 }, valid: false },
    { name: "RequestStatus", value: requestStatus(), valid: true },
    { name: "RequestStatus", value: { ...requestStatus(), delivery: "lost" }, valid: false },
    { name: "RequestStatus", value: { ...requestStatus(), progress: { partsDone: 1 } }, valid: false },
    { name: "RequestStatus", value: { ...requestStatus(), results: Array.from({ length: 41 }, result) }, valid: false },
    { name: "CancelRequest", value: {}, valid: true },
    { name: "CancelRequest", value: { extra: true }, valid: false },
    { name: "DeliverableResponse", value: "bytes", valid: true },
    { name: "DeliverableResponse", value: { bytes: true }, valid: false },
    { name: "Problem", value: problem(), valid: true },
    { name: "Problem", value: { ...problem(), status: 200 }, valid: false },
    { name: "Problem", value: { ...problem(), code: "unknown" }, valid: false },
  ];
  const tableByName = new Map<string, Array<{ value: unknown; valid: boolean }>>();
  for (const row of table) {
    const list = tableByName.get(row.name) ?? [];
    list.push({ value: row.value, valid: row.valid });
    tableByName.set(row.name, list);
  }
  for (const name of baseComponents) {
    assert.ok(schemas[name] !== undefined, `contract has schema ${name}`);
    const rows = tableByName.get(name) ?? [];
    assert.ok(rows.some((r) => r.valid), `table has a valid case for ${name}`);
    assert.ok(rows.some((r) => !r.valid), `table has an invalid case for ${name}`);
  }

  const ajv = new Ajv2020({ strict: false, allErrors: true, dynamicRef: true });
  for (const [name, schema] of Object.entries(schemas)) {
    assert.doesNotThrow(() => assertSchemaSubset(schema), `${name} stays inside the validator subset`);
    assert.doesNotThrow(() => assertSchemaSubset(clone(schema)), `${name} cloned copy`);
    const validateAjv = ajv.compile(clone(schema));
    for (const row of tableByName.get(name) ?? []) {
      const errors = validateValue(schema, row.value);
      const ours = errors.length === 0;
      const theirs = Boolean(validateAjv(row.value));
      assert.equal(ours, row.valid, `${name} table ${preview(row.value)}: validator expected ${row.valid}, errors ${JSON.stringify(errors)}`);
      assert.equal(theirs, row.valid, `${name} table ${preview(row.value)}: ajv expected ${row.valid}`);
      assert.equal(ours, theirs, `${name} table ${preview(row.value)}: validator and ajv disagree`);
    }
    const cases = generatedCases(schema);
    assert.ok(cases.length >= 2, `${name} has generated cases`);
    for (const [i, value] of cases.entries()) {
      const errors = validateValue(schema, value);
      const ours = errors.length === 0;
      const theirs = Boolean(validateAjv(value));
      assert.equal(
        ours, theirs,
        `${name} generated case ${i} (${preview(value)}): validator=${ours} ajv=${theirs} (validator errors: ${JSON.stringify(errors).slice(0, 240)})`,
      );
    }
  }
});

test("[w114e39fb-t1] the public document holds no home path or stray absolute URL", () => {
  const text = readFileSync(OPENAPI_DOCUMENT_PATH, "utf8");
  const doc = JSON.parse(text) as { servers?: unknown };
  assert.equal(text.includes("/home/"), false, "no home path");
  assert.equal(text.includes("/Users/"), false, "no user path");
  assert.equal(text.includes(homedir()), false, "no current home path");
  assert.deepEqual(doc.servers, [{
    url: "https://{host}",
    description: "Your Relay address. HTTPS only.",
    variables: { host: { default: "relay.example" } },
  }], "the one server entry has a placeholder host");
  const withoutServers = JSON.stringify({ ...doc, servers: [] });
  assert.equal(/https?:\/\/|wss?:\/\//.test(withoutServers), false, "the servers entry is the only absolute address");
});

test("[w114e39fb-t1] no document pattern contains lookahead", () => {
  const doc = JSON.parse(readFileSync(OPENAPI_DOCUMENT_PATH, "utf8")) as unknown;
  const patterns: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const value of node) walk(value);
      return;
    }
    if (!isObj(node)) return;
    if (typeof node.pattern === "string") patterns.push(node.pattern);
    for (const value of Object.values(node)) walk(value);
  };
  walk(doc);
  assert.ok(patterns.length >= 3, "the document has patterns to check");
  for (const pattern of patterns) {
    for (const construct of ["(?=", "(?!", "(?<"]) {
      assert.equal(pattern.includes(construct), false, `pattern uses lookaround ${construct}: ${pattern}`);
    }
  }
});
