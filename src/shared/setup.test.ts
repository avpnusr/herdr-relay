// [w99197bf0-b1] The strict parsers of the setup wizard contract: every limit, every
// unknown key and every wrong type is proven to refuse. No parser ever throws.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SETUP_ANSWER_KEYS, SETUP_ANSWERS_MAX_BYTES, SETUP_AUTH_MAX_BYTES, SETUP_CHECK_ITEMS_MAX, SETUP_CHECK_MAX_BYTES, SETUP_CLIENT_MAX_BYTES,
  SETUP_BLOCKING_CHECK_IDS, SETUP_CHECK_IDS, SETUP_CHECK_STEPS, SETUP_CONSENTS, SETUP_CONSENTS_MAX, SETUP_DRAFT_MAX_BYTES, SETUP_ENGINE_FIX_IDS, SETUP_FEATURES, SETUP_FIX_IDS,
  SETUP_HTTP_MAX_BYTES, SETUP_INSTALLABLES, SETUP_INSTALLABLE_IDS, SETUP_JOB_ANSWER_MAX_BYTES, SETUP_JOB_MAX_BYTES, SETUP_JOB_STEPS_MAX,
  SETUP_BUILTIN_PROVIDERS, SETUP_EXTENSION_PROVIDERS, SETUP_MODELS_MAX, SETUP_PATHS_MAX, SETUP_PLAN_CONFIG_MAX, SETUP_PLAN_DROPPED_MAX, SETUP_PLAN_MAX_BYTES,
  SETUP_PLAN_STEPS_MAX, SETUP_PROVIDERS_MAX, SETUP_PROVIDER_MODELS_MAX, SETUP_REQUEST_MAX_BYTES, SETUP_ROLES_MAX,
  SETUP_SERVER_MAX_BYTES, SETUP_STATE_MAX_BYTES, SETUP_TEAM_PRESETS, SETUP_TEST_MAX_BYTES, SETUP_TEXT_MAX, SETUP_VERSION,
  isSetupClientType, normalizeSetupCode, parseSetupAuthAnswer, parseSetupCheckAnswer, parseSetupClaimReq,
  parseSetupClaimRes, parseSetupClientMsg, parseSetupConfirmReq, parseSetupConfirmRes, parseSetupDraft,
  parseSetupErrorAnswer, parseSetupGateInfo, parseSetupJob, parseSetupJobAnswer, parseSetupPlanAnswer,
  parseSetupRequest, parseSetupServerMsg, parseSetupStateAnswer, parseSetupTestAnswer, validSetupAnswers,
  type SetupAnswers, type SetupCheckItem, type SetupClientMsg, type SetupDraft, type SetupJob, type SetupPlan,
  type SetupProviderRow, type SetupRequest, type SetupServerMsg, type SetupTeamCatalog,
} from "./setup.ts";

const CODE = "ABCDE-FGHIJ-KLMNO-PQRST";
const TOKEN = "a".repeat(43);
const HASH = "ab".repeat(32);
const MODEL = "anthropic/claude-opus-4-6";
const JOB_ID = "0123abcd";
const SIGNOUT = "setup-0123abcd";
const CHECKOUT = "setup-check-0123abcd";

type ProviderViewOver = Partial<SetupProviderRow> & Record<string, unknown>;
const parse = (raw: unknown): unknown => parseSetupClientMsg(JSON.stringify(raw));
const badClient = (raw: unknown): void => assert.equal(parse(raw), undefined, `setup client must refuse ${JSON.stringify(raw).slice(0, 120)}`);
const answer = (raw: unknown): unknown => parseSetupServerMsg(JSON.stringify(raw));
const badAnswer = (raw: unknown): void => assert.equal(answer(raw), undefined, `setup answer must refuse ${JSON.stringify(raw).slice(0, 120)}`);

const draft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 1, rev: 3, step: 2, features: ["core", "origin", "team"], answers: { herdrBin: "/home/u/.local/bin/herdr", port: 8787 }, ...over,
});

const fullAnswers = (): SetupAnswers => ({
  herdrBin: "/home/u/.local/bin/herdr",
  port: 8787,
  workingDir: "/home/u/projects",
  "core.herdrVersionOk": true,
  "core.writeSessionPath": true,
  "core.sessionPath": ["/home/u/.local/bin", "/home/u/.npm-global/bin"],
  "core.enable": true,
  "core.linger": false,
  "access.mode": "tailscale",
  "origin.url": "https://box.tail1234.ts.net",
  "origin.host": "100.64.0.10",
  "origin.pushSubject": "mailto:owner@example.org",
  defaultModel: MODEL,
  "team.enable": true,
  "team.preset": "small",
  "team.roles": ["explorer", "builder", "tests", "reviewer"],
  "team.models": { lead: MODEL, builder: "ollama-cloud/deepseek-v4.1-flash:1214" },
  "team.run": "host",
  "team.replacePreset": false,
  "containers.enable": true,
  "containers.roots": ["/home/u/containers"],
  "containers.image": "localhost/herdr-webui:1",
  "containers.signing": true,
  "containers.gitHost": "git.example.org",
  "containers.gitHostPort": 2222,
  "containers.gitHostPrivate": true,
  "ollama.mode": "existing",
  "ollama.path": "/home/u/.ollama/usage.json",
  "claude.enable": true,
  "claude.path": "/home/u/.claude/.credentials.json",
});

const plan = (over: Record<string, unknown> = {}): SetupPlan => ({
  hash: HASH,
  restart: false,
  steps: [
    { id: "core.config", label: "write config.json", feature: "core" },
    { id: "core.npm", label: "install the dependencies", command: "npm ci --ignore-scripts", optional: true, feature: "core" },
  ],
  config: [
    { key: "herdrBin", old: "/usr/bin/herdr", new: "/home/u/.local/bin/herdr" },
    { key: "cookieSecure", old: null, new: "false" },
  ],
  consents: [{ token: "containers", risk: "container sessions run agent code in a sandbox" }],
  dropped: [{ feature: "claude", reason: "the credentials file is not 0600" }],
  ...over,
});

const job = (over: Record<string, unknown> = {}): SetupJob => ({
  v: SETUP_VERSION,
  id: JOB_ID,
  op: "apply",
  state: "done",
  startedAt: 1000,
  endedAt: 1100,
  steps: [{ label: "write config.json", state: "done" }, { label: "restart the service", state: "skipped", why: "no change" }],
  report: { done: ["write config.json"], warnings: ["jq is missing"], failed: [{ feature: "claude", why: "not 0600" }], manual: [], secretsShown: 0 },
  ...over,
});

const runningJob = (over: Record<string, unknown> = {}): SetupJob => {
  const j: Record<string, unknown> = { ...job(), state: "running", ...over };
  delete j.endedAt;
  return j as unknown as SetupJob;
};

const provider = (over: Record<string, unknown> = {}): SetupProviderRow => ({
  id: "anthropic",
  name: "Anthropic",
  kind: "builtin",
  status: "signed_in",
  models: [MODEL],
  test: "not_tested",
  ...over,
});

// --- 1. gate over HTTP ----------------------------------------------------------------------

test("gate: info, claim and confirm bodies round-trip strictly", () => {
  assert.deepEqual(parseSetupGateInfo(JSON.stringify({ mode: "gate", expired: false })), { mode: "gate", expired: false });
  assert.deepEqual(parseSetupGateInfo(JSON.stringify({ mode: "gate", expired: true })), { mode: "gate", expired: true });
  assert.deepEqual(parseSetupClaimReq(JSON.stringify({ code: CODE })), { code: CODE });
  assert.deepEqual(parseSetupClaimRes(JSON.stringify({ token: TOKEN })), { token: TOKEN });
  assert.deepEqual(parseSetupConfirmReq(JSON.stringify({ code: CODE, token: TOKEN })), { code: CODE, token: TOKEN });
  assert.deepEqual(parseSetupConfirmRes(JSON.stringify({ ok: true })), { ok: true });
});

test("gate: code and token shapes; normalizeSetupCode canonicalises typed input only", () => {
  for (const bad of [
    JSON.stringify({ mode: "setup", expired: false }), JSON.stringify({ mode: "gate", expired: 0 }),
    JSON.stringify({ mode: "gate", expired: false, x: 1 }), "not json", "null", "[]",
  ]) assert.equal(parseSetupGateInfo(bad), undefined, bad);
  for (const bad of [
    { code: "abcde-fghij-klmno-pqrst" }, { code: "ABCDE-FGHIJ-KLMNO-PQRST " }, { code: "ABCDEFGHIJKLMNOPQRST" },
    { code: "ABCDE-FGHIJ-KLMNO-PQRS0" }, { code: 5 }, { code: CODE, extra: true }, {},
  ]) assert.equal(parseSetupClaimReq(JSON.stringify(bad)), undefined, JSON.stringify(bad));
  for (const bad of [{ token: "a".repeat(42) }, { token: "a".repeat(44) }, { token: "a".repeat(42) + "!" }, { token: TOKEN, x: 1 }])
    assert.equal(parseSetupClaimRes(JSON.stringify(bad)), undefined, JSON.stringify(bad));
  for (const bad of [{ code: CODE }, { code: "nope", token: TOKEN }, { code: CODE, token: "short" }, { code: CODE, token: TOKEN, x: 1 }])
    assert.equal(parseSetupConfirmReq(JSON.stringify(bad)), undefined, JSON.stringify(bad));
  for (const bad of [{ ok: false }, { ok: 1 }, { ok: true, x: 1 }]) assert.equal(parseSetupConfirmRes(JSON.stringify(bad)), undefined);

  assert.equal(normalizeSetupCode("abcde-fghij-klmno-pqrst"), CODE);
  assert.equal(normalizeSetupCode(" abcde fghij klmno pqrst "), CODE);
  assert.equal(normalizeSetupCode("ABCDE-FGHIJ-KLMNO-PQRST"), CODE);
  for (const bad of ["ABCDE-FGHIJ-KLMNO-PQRS0", "ABCDE-FGHIJ-KLMNO", "ABCDE-FGHIJ-KLMNO-PQRSTX", "ABCDE_FGHIJ_KLMNO_PQRST", "ABCDE-FGHIJ-KLMNO-PQRS$", "x".repeat(65)])
    assert.equal(normalizeSetupCode(bad), undefined, bad);
});

test("gate: oversize bodies (4 KiB) and padding are refused", () => {
  const big = JSON.stringify({ code: CODE }) + " ".repeat(SETUP_HTTP_MAX_BYTES);
  assert.equal(parseSetupClaimReq(big), undefined, "claim body over 4 KiB");
  assert.equal(parseSetupConfirmReq(big), undefined, "confirm body over 4 KiB");
  assert.equal(parseSetupGateInfo(big), undefined, "gate info over 4 KiB");
  assert.equal(parseSetupClaimRes(" ".repeat(SETUP_HTTP_MAX_BYTES) + JSON.stringify({ token: TOKEN })), undefined, "claim answer over 4 KiB");
  assert.equal(parseSetupConfirmRes(" ".repeat(SETUP_HTTP_MAX_BYTES) + JSON.stringify({ ok: true })), undefined, "confirm answer over 4 KiB");
});

// --- 2. ws client messages ------------------------------------------------------------------

test("client messages: every setup.* round-trips through parseSetupClientMsg", () => {
  const rows: SetupClientMsg[] = [
    { t: "setup.get" },
    { t: "setup.save", rev: 3, step: 2, features: ["core", "team"], answers: { herdrBin: "/home/u/bin/herdr", port: 8787 } },
    { t: "setup.check" },
    { t: "setup.plan" },
    { t: "setup.apply", plan: HASH, consent: ["containers", "signing-key"] },
    { t: "setup.fix", id: "install-pi", confirm: true },
    { t: "setup.fix", id: "permissions", index: 0, confirm: true },
    { t: "setup.job" },
    { t: "setup.auth", providers: ["anthropic", "claude-bridge", "ollama-cloud"] },
    { t: "setup.test", model: MODEL, confirm: true },
    { t: "setup.test", model: MODEL, kind: "tools", confirm: true },
    { t: "setup.finish" },
    { t: "setup.finish", deleteSessions: true },
    { t: "setup.signin", provider: "anthropic" },
  ];
  for (const m of rows) {
    assert.ok(isSetupClientType(m.t), `${m.t} is a setup client type`);
    assert.deepEqual(parse(m), m, JSON.stringify(m));
  }
  assert.equal(isSetupClientType("setup.nope"), false);
  assert.equal(isSetupClientType("list.sub"), false);
});

test("client messages: unknown keys, wrong types and the confirm rule refuse", () => {
  badClient(null);
  badClient([]);
  badClient({});
  badClient({ t: "setup.get", x: 1 });
  for (const t of ["setup.check", "setup.plan", "setup.job"]) badClient({ t, extra: true });
  badClient({ t: "setup.save", rev: "3", step: 2, features: [], answers: {} });
  badClient({ t: "setup.save", rev: -1, step: 2, features: [], answers: {} });
  badClient({ t: "setup.save", rev: 1.5, step: 2, features: [], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 0, features: [], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 9, features: [], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 2, features: ["core", "core"], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 2, features: ["nope"], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 2, features: ["core", "origin", "quota", "ideas", "ollama", "claude", "team", "containers", "core"], answers: {} });
  badClient({ t: "setup.save", rev: 1, step: 2, features: [], answers: [] });
  badClient({ t: "setup.save", rev: 1, step: 2, features: [], answers: { consent: true } });
  badClient({ t: "setup.save", rev: 1, step: 2, features: [], answers: {}, extra: 1 });
  badClient({ t: "setup.apply", plan: HASH, consent: ["containers", "containers"] });
  badClient({ t: "setup.apply", plan: "abc", consent: [] });
  badClient({ t: "setup.apply", plan: HASH, consent: ["nope"] });
  badClient({ t: "setup.apply", plan: HASH });
  badClient({ t: "setup.apply", plan: HASH, consent: [], x: 1 });
  badClient({ t: "setup.fix", id: "install-pi" });
  badClient({ t: "setup.fix", id: "install-pi", confirm: false });
  badClient({ t: "setup.fix", id: "install-pi", confirm: "yes" });
  badClient({ t: "setup.fix", id: "install-pi", confirm: true, index: 0 });
  badClient({ t: "setup.fix", id: "permissions", confirm: true });
  badClient({ t: "setup.fix", id: "permissions", index: -1, confirm: true });
  badClient({ t: "setup.fix", id: "permissions", index: 32, confirm: true });
  badClient({ t: "setup.fix", id: "permissions", index: 0, confirm: true, path: "/home/u/bin" });
  badClient({ t: "setup.fix", id: "nope", confirm: true });
  badClient({ t: "setup.fix", id: "permissions", index: "0", confirm: true });
  badClient({ t: "setup.test", model: MODEL });
  badClient({ t: "setup.test", model: MODEL, confirm: false });
  badClient({ t: "setup.test", model: "bad model", confirm: true });
  badClient({ t: "setup.test", model: MODEL, confirm: true, extra: 1 });
  badClient({ t: "setup.test", model: MODEL, confirm: true, kind: "other" });
  badClient({ t: "setup.test", model: MODEL, confirm: true, kind: null });
  badClient({ t: "setup.auth", providers: ["anthropic", "anthropic"] });
  badClient({ t: "setup.auth", providers: ["bad provider"] });
  badClient({ t: "setup.auth", providers: Array.from({ length: 33 }, (_, i) => `p${i}`) });
  badClient({ t: "setup.auth" });
  badClient({ t: "setup.auth", providers: [], extra: 1 });
  badClient({ t: "setup.finish", deleteSessions: false });
  badClient({ t: "setup.signin" });
  badClient({ t: "setup.signin", provider: "bad provider" });
  badClient({ t: "setup.signin", provider: "anthropic", session: "mine" });
  badClient({ t: "setup.finish", deleteSessions: 1 });
  badClient({ t: "setup.finish", x: 1 });
});

test("client messages: oversize input (128 KiB) is refused", () => {
  const raw = JSON.stringify({ t: "setup.get" }) + " ".repeat(SETUP_CLIENT_MAX_BYTES);
  assert.equal(parseSetupClientMsg(raw), undefined, "setup.get padded over 128 KiB");
  const save = JSON.stringify({ t: "setup.save", rev: 1, step: 2, features: [], answers: {} }) + " ".repeat(SETUP_CLIENT_MAX_BYTES);
  assert.equal(parseSetupClientMsg(save), undefined, "setup.save padded over 128 KiB");
  // at the size the message still parses (the limit is on the raw bytes, not the field count)
  const at = JSON.stringify({ t: "setup.get" }) + " ".repeat(SETUP_CLIENT_MAX_BYTES - Buffer.byteLength(JSON.stringify({ t: "setup.get" })));
  assert.deepEqual(parseSetupClientMsg(at), { t: "setup.get" });
});

// --- 3. draft and answers -------------------------------------------------------------------

test("draft: round-trip with every answer key and its strict value rule", () => {
  const d: SetupDraft = { v: 1, rev: 7, step: 8, finished: true, features: ["core", "origin", "quota", "ideas", "ollama", "claude", "team", "containers"], answers: fullAnswers() };
  assert.deepEqual(parseSetupDraft(JSON.stringify(d)), d);
  const partial: SetupDraft = { v: 1, rev: 0, step: 1, features: [], answers: {} };
  assert.deepEqual(parseSetupDraft(JSON.stringify(partial)), partial);
  assert.ok(SETUP_ANSWER_KEYS.includes("herdrBin"));
  assert.ok(SETUP_ANSWER_KEYS.includes("core.sessionPath"));
  assert.ok(SETUP_ANSWER_KEYS.includes("origin.url"));
  assert.ok(SETUP_ANSWER_KEYS.includes("team.models"));
  assert.ok(SETUP_ANSWER_KEYS.includes("containers.roots"));
  assert.ok(SETUP_ANSWER_KEYS.includes("claude.path"));
  assert.ok(SETUP_ANSWER_KEYS.includes("ollama.mode"));
  assert.deepEqual(validSetupAnswers(fullAnswers()), fullAnswers());
});

test("[w99197bf0-t1-r 1] draft rerun marker: only true is accepted", () => {
  const marked = { ...draft(), rerun: true };
  assert.deepEqual(parseSetupDraft(JSON.stringify(marked)), marked);
  for (const bad of [false, 1, "true", null]) assert.equal(parseSetupDraft(JSON.stringify(draft({ rerun: bad }))), undefined, `rerun ${JSON.stringify(bad)}`);
});

test("draft: unknown answer keys refused, including consent/token/key-like keys", () => {
  for (const k of [
    "consent", "consents", "acceptRisk", "accept-risk", "--accept-risk", "token", "tokens", "code", "setupCode",
    "key", "apiKey", "api_key", "apikey", "secret", "password", "credential", "credentials", "auth", "cookie", "origin.extra",
  ]) {
    assert.equal(parseSetupDraft(JSON.stringify(draft({ answers: { [k]: "x" } }))), undefined, `answer key ${k}`);
  }
  for (const k of ["consent", "consents", "token", "key", "secret", "password"]) {
    assert.equal(parseSetupDraft(JSON.stringify(draft({ [k]: true }))), undefined, `draft key ${k}`);
  }
  assert.equal(parseSetupDraft(JSON.stringify(draft({ answers: { port: 8787, nope: 1 } }))), undefined, "unknown answer key");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ answers: null }))), undefined);
});

test("draft: answer value rules (paths, URLs, hosts, ports, models, lists) and wrong types", () => {
  const bad = (answers: Record<string, unknown>, note: string): void =>
    assert.equal(parseSetupDraft(JSON.stringify(draft({ answers }))), undefined, note);
  // wrong types
  for (const [k, v] of [
    ["herdrBin", 5], ["port", "8787"], ["port", 0], ["port", 65536], ["port", 1.5], ["port", Number.MAX_SAFE_INTEGER + 1],
    ["workingDir", "relative/path"], ["core.herdrVersionOk", "yes"], ["core.writeSessionPath", 1], ["core.sessionPath", "x"],
    ["core.enable", 0], ["core.linger", "no"], ["access.mode", "ssh"], ["origin.url", "http://a.example.org"],
    ["origin.host", 5], ["origin.pushSubject", 5], ["defaultModel", "bad model"], ["team.enable", 1], ["team.preset", "huge"],
    ["team.roles", "builder"], ["team.models", []], ["team.run", "cloud"], ["team.replacePreset", "yes"],
    ["containers.enable", 1], ["containers.roots", "/x"], ["containers.image", "UPPER"], ["containers.signing", 1],
    ["containers.gitHost", 5], ["containers.gitHostPort", 70000], ["containers.gitHostPrivate", 1], ["ollama.mode", "create"],
    ["ollama.path", "rel"], ["claude.enable", 1], ["claude.path", "rel"],
  ] as Array<[string, unknown]>) bad({ [k]: v }, `${k}=${JSON.stringify(v)}`);
  // the strict answer charset: no ";", "$", space or ":" in a path or URL (they go into copied commands)
  for (const p of ["/home/u/x;rm", "/home/u/$HOME", "/home/u/a b", "/home/u/a:b", "/home/u/`id`", "/home/u/a\nb"]) bad({ herdrBin: p }, `path ${JSON.stringify(p)}`);
  bad({ "core.sessionPath": ["/home/u/bin", "/home/u/a:b"] }, "sessionPath colon");
  bad({ "core.sessionPath": ["/home/u/bin;id"] }, "sessionPath semicolon");
  bad({ "origin.url": "https://a.example.org/path;x" }, "URL semicolon");
  bad({ "origin.url": "https://a.example.org/" }, "URL trailing slash");
  bad({ "origin.pushSubject": "a\u0000b" }, "control character");
  // bounds on strings, lists and maps
  bad({ herdrBin: "/" + "a".repeat(512) }, "path over 512");
  bad({ "origin.url": "https://" + "a".repeat(500) + ".org" }, "URL over 500");
  bad({ "origin.host": "a".repeat(254) }, "host over 253");
  bad({ "origin.pushSubject": "a".repeat(2001) }, "pushSubject over 2000");
  bad({ "core.sessionPath": Array.from({ length: SETUP_PATHS_MAX + 1 }, (_, i) => `/home/u/p${i}`) }, "sessionPath over 32");
  bad({ "core.sessionPath": ["/home/u/bin", "/home/u/bin"] }, "sessionPath duplicates");
  bad({ "containers.roots": [] }, "roots empty");
  bad({ "containers.roots": Array.from({ length: SETUP_PATHS_MAX + 1 }, (_, i) => `/home/u/p${i}`) }, "roots over 32");
  bad({ "containers.image": "a".repeat(129) }, "image over 128");
  bad({ "team.roles": Array.from({ length: SETUP_ROLES_MAX + 1 }, (_, i) => `r${i}`) }, "roles over 16");
  bad({ "team.roles": ["Builder"] }, "role key rule");
  bad({ "team.roles": ["builder", "builder"] }, "duplicate role");
  bad({ "team.models": Object.fromEntries(Array.from({ length: SETUP_MODELS_MAX + 1 }, (_, i) => [`r${i}`, MODEL])) }, "models over 17");
  bad({ "team.models": { builder: "bad model" } }, "bad model value");
  bad({ "team.models": { Builder: MODEL } }, "bad model key");
  // ok boundaries at the limit
  const ok = (answers: Record<string, unknown>, note: string): void =>
    assert.ok(parseSetupDraft(JSON.stringify(draft({ answers }))), note);
  ok({ herdrBin: "/" + "a".repeat(511) }, "path at 512");
  ok({ "core.sessionPath": Array.from({ length: SETUP_PATHS_MAX }, (_, i) => `/home/u/p${i}`) }, "sessionPath at 32");
  ok({ "containers.roots": Array.from({ length: SETUP_PATHS_MAX }, (_, i) => `/home/u/p${i}`) }, "roots at 32");
  ok({ "team.models": Object.fromEntries(Array.from({ length: SETUP_MODELS_MAX }, (_, i) => [i === 0 ? "lead" : `r${i}`, MODEL])) }, "models at 17");
  ok({ "team.roles": Array.from({ length: SETUP_ROLES_MAX }, (_, i) => `r${i}`) }, "roles at 16");
});

test("draft: v, rev, step, finished, features and the 64 KiB raw limit", () => {
  assert.equal(parseSetupDraft(JSON.stringify(draft({ v: 2 }))), undefined, "v must be 1");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ rev: -1 }))), undefined, "rev < 0");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ rev: 1.5 }))), undefined, "rev non-integer");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ rev: "1" }))), undefined, "rev string");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ step: 0 }))), undefined, "step 0");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ step: 9 }))), undefined, "step 9");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ step: "2" }))), undefined, "step string");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ finished: false }))), undefined, "finished false");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ finished: 1 }))), undefined, "finished 1");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ features: ["core", "core"] }))), undefined, "duplicate feature");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ features: ["nope"] }))), undefined, "unknown feature");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ features: "core" }))), undefined, "features not a list");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ features: Array.from({ length: 9 }, () => "core") }))), undefined, "features over 8");
  assert.equal(parseSetupDraft(JSON.stringify(draft({ extra: true }))), undefined, "unknown draft key");
  assert.equal(parseSetupDraft("not json"), undefined, "not JSON");
  assert.equal(parseSetupDraft("null"), undefined, "null");
  const padded = " ".repeat(SETUP_DRAFT_MAX_BYTES) + JSON.stringify(draft());
  assert.equal(parseSetupDraft(padded), undefined, "draft over 64 KiB");
  const exact = " ".repeat(SETUP_DRAFT_MAX_BYTES - Buffer.byteLength(JSON.stringify(draft()))) + JSON.stringify(draft());
  assert.deepEqual(parseSetupDraft(exact), draft(), "draft at exactly 64 KiB");
});

// --- 4. check items -------------------------------------------------------------------------

test("check items: the five states are never collapsed; every fix kind round-trips", () => {
  const items: SetupCheckItem[] = [
    { id: "system.node", state: "ok", text: "node 22.18 is installed", step: 1 },
    { id: "pi-claude-bridge", state: "optional", text: "pi-claude-bridge is not installed (optional)", step: 4 },
    { id: "core.herdr-version", state: "attention", text: "herdr is 0.9.4", step: 2, fix: { kind: "fix", id: "install-pi", confirm: "Install pi 1.12.0 from npm?" } },
    { id: "core.sessionPath", state: "not_checked", text: "pi was not found on the session path", fix: { kind: "permissions", index: 0 } },
    { id: "core.jq", state: "unknown", text: "could not check jq", fix: { kind: "command", text: "sudo apt-get install -y jq" } },
    { id: "herdr.integration", state: "attention", text: "herdr's pi integration is missing", fix: { kind: "link", href: "https://herdr.dev/docs#pi", label: "herdr docs" } },
  ];
  assert.deepEqual(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items })), { t: "setup.check", items });
});

test("check items: bad states, ids, fix shapes, links and oversize refuse", () => {
  const one = (item: Record<string, unknown>): void =>
    assert.equal(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items: [item] })), undefined, JSON.stringify(item).slice(0, 120));
  for (const state of ["needs_attention", "ok ", "needs attention", "not_checked ", ""]) one({ id: "x", state, text: "t" });
  one({ id: "bad id", state: "ok", text: "t" });
  one({ id: "x".repeat(81), state: "ok", text: "t" });
  one({ id: "x", state: "ok", text: "" });
  one({ id: "x", state: "ok", text: "a".repeat(SETUP_TEXT_MAX + 1) });
  one({ id: "x", state: "ok", text: "t", step: 0 });
  one({ id: "x", state: "ok", text: "t", step: 9 });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "fix", id: "nope" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "fix", id: "install-pi", confirm: "" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "fix", id: "install-pi", extra: 1 } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "permissions", index: -1 } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "permissions", index: 32 } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "permissions", index: 0, path: "/home/u/bin" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "command", text: "a".repeat(2001) } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "link", href: "http://herdr.dev", label: "x" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "link", href: "javascript:alert(1)", label: "x" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "link", href: "https://a.example.org/a b", label: "x" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "link", href: "https://a.example.org", label: "" } });
  one({ id: "x", state: "ok", text: "t", fix: { kind: "nope" } });
  one({ id: "x", state: "ok", text: "t", extra: 1 });
  assert.equal(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items: "x" })), undefined);
  assert.equal(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items: Array.from({ length: SETUP_CHECK_ITEMS_MAX + 1 }, () => ({ id: "x", state: "ok", text: "t" })) })), undefined, "items over 200");
  const big = JSON.stringify({ t: "setup.check", items: [{ id: "x", state: "ok", text: "t" }] }) + " ".repeat(SETUP_CHECK_MAX_BYTES);
  assert.equal(parseSetupCheckAnswer(big), undefined, "check answer over its raw limit");
});

// --- 5. plan view ---------------------------------------------------------------------------

test("plan: steps in words, details command, config old -> new, consents, dropped features, restart and hash", () => {
  const p = plan();
  assert.deepEqual(parseSetupPlanAnswer(JSON.stringify({ t: "setup.plan", plan: p })), { t: "setup.plan", plan: p });
  assert.deepEqual(parseSetupServerMsg(JSON.stringify({ t: "setup.plan", plan: p })), { t: "setup.plan", plan: p });
});

test("plan: bad hash, consent, config change, dropped, step and oversize refuse", () => {
  const one = (over: Record<string, unknown>, note: string): void => {
    const raw = JSON.stringify({ t: "setup.plan", plan: { ...plan(), ...over } });
    assert.equal(parseSetupPlanAnswer(raw), undefined, note);
  };
  one({ hash: "abc" }, "short hash");
  one({ hash: "AB".repeat(32) }, "uppercase hash");
  one({ restart: "yes" }, "restart not boolean");
  one({ consents: [{ token: "nope", risk: "x" }] }, "unknown consent");
  one({ consents: [{ token: "claude", risk: "x" }, { token: "claude", risk: "y" }] }, "duplicate consent");
  one({ consents: [{ token: "claude", risk: "" }] }, "empty risk");
  one({ consents: Array.from({ length: SETUP_CONSENTS_MAX + 1 }, (_, i) => ({ token: "claude", risk: "x" + i })) }, "consents over 6");
  one({ steps: [{ id: "a", label: "x" }, { id: "a", label: "y" }] }, "duplicate step id");
  one({ steps: [{ id: "bad id", label: "x" }] }, "bad step id");
  one({ steps: [{ id: "a", label: "" }] }, "empty label");
  one({ steps: [{ id: "a", label: "x", optional: false }] }, "optional false");
  one({ steps: [{ id: "a", label: "x", feature: "nope" }] }, "unknown step feature");
  one({ steps: [{ id: "a", label: "x", command: "a".repeat(2001) }] }, "command over 2000");
  one({ steps: Array.from({ length: SETUP_PLAN_STEPS_MAX + 1 }, (_, i) => ({ id: `s${i}`, label: "x" })) }, "steps over 200");
  one({ config: [{ key: "a", old: null, new: "x" }, { key: "a", old: "x", new: "y" }] }, "duplicate config key");
  one({ config: [{ key: "bad key", old: null, new: "x" }] }, "bad config key");
  one({ config: [{ key: "a", old: 1, new: "x" }] }, "old not string/null");
  one({ config: [{ key: "a", old: null, new: 1 }] }, "new not string");
  one({ config: Array.from({ length: SETUP_PLAN_CONFIG_MAX + 1 }, (_, i) => ({ key: `k${i}`, old: null, new: "x" })) }, "config over 200");
  one({ dropped: [{ feature: "nope", reason: "x" }] }, "dropped unknown feature");
  one({ dropped: [{ feature: "claude", reason: "" }] }, "dropped empty reason");
  one({ dropped: [{ feature: "claude", reason: "x" }, { feature: "claude", reason: "y" }] }, "dropped duplicate");
  one({ dropped: Array.from({ length: SETUP_PLAN_DROPPED_MAX + 1 }, () => ({ feature: "claude", reason: "x" })) }, "dropped over 8");
  assert.equal(parseSetupPlanAnswer(JSON.stringify({ t: "setup.plan", plan: { ...plan(), extra: 1 } })), undefined, "unknown plan key");
  assert.equal(parseSetupPlanAnswer(JSON.stringify({ t: "setup.plan", plan: { ...plan(), steps: [{ id: "a", label: "x", extra: 1 }] } })), undefined, "unknown step key");
  const big = JSON.stringify({ t: "setup.plan", plan: plan() }) + " ".repeat(SETUP_PLAN_MAX_BYTES);
  assert.equal(parseSetupPlanAnswer(big), undefined, "plan answer over its raw limit");
});

// --- 6. job ---------------------------------------------------------------------------------

test("[w99197bf0-b4] setup.get may say rerun; setup.state may name the effective working folder", () => {
  assert.deepEqual(parseSetupClientMsg(JSON.stringify({ t: "setup.get", rerun: true })), { t: "setup.get", rerun: true });
  assert.equal(parseSetupClientMsg(JSON.stringify({ t: "setup.get", rerun: false })), undefined);
  assert.equal(parseSetupClientMsg(JSON.stringify({ t: "setup.get", rerun: 1 })), undefined);
  const state = { t: "setup.state", draft: null, installed: [], workingDir: "/home/u/projects" };
  assert.deepEqual(parseSetupStateAnswer(JSON.stringify(state)), state);
  for (const workingDir of ["projects", "/home/u/my projects", "", null]) assert.equal(parseSetupStateAnswer(JSON.stringify({ ...state, workingDir })), undefined, String(workingDir));
  const withPort = { ...state, port: 9000 };
  assert.deepEqual(parseSetupStateAnswer(JSON.stringify(withPort)), withPort, "[r2 10] the real port travels in setup.state");
  for (const port of [0, 65536, 1.5, "8787", null]) assert.equal(parseSetupStateAnswer(JSON.stringify({ ...state, port })), undefined, String(port));
});

test("[w99197bf0-b4] a fix job may name its fix id; no other job may", () => {
  for (const fix of ["install-pi", "restore-config", "test-session", "permissions"]) {
    assert.deepEqual(parseSetupJob(JSON.stringify(job({ op: "fix", fix }))), job({ op: "fix", fix }), fix);
  }
  assert.ok(parseSetupJob(JSON.stringify(job({ op: "fix" }))), "a fix job without the id stays valid");
  assert.equal(parseSetupJob(JSON.stringify(job({ op: "fix", fix: "rm-rf" }))), undefined, "unknown id");
  assert.equal(parseSetupJob(JSON.stringify(job({ op: "fix", fix: null }))), undefined, "null");
  for (const op of ["check", "plan", "apply"]) assert.equal(parseSetupJob(JSON.stringify(job({ op, fix: "install-pi" }))), undefined, op);
  assert.deepEqual(parseSetupJob(JSON.stringify(job({ op: "apply", restorable: true }))), job({ op: "apply", restorable: true }), "restorable true is kept");
  assert.equal(parseSetupJob(JSON.stringify(job({ restorable: false }))), undefined, "restorable false refuses");
  assert.equal(parseSetupJob(JSON.stringify(job({ restorable: 1 }))), undefined, "restorable 1 refuses");
});

test("job: round-trip, states, step states, endedAt rule and the report", () => {
  assert.deepEqual(parseSetupJob(JSON.stringify(job())), job());
  assert.deepEqual(parseSetupJobAnswer(JSON.stringify({ t: "setup.job", job: job() })), { t: "setup.job", job: job() });
  assert.deepEqual(parseSetupJobAnswer(JSON.stringify({ t: "setup.job", job: null })), { t: "setup.job", job: null });
  assert.deepEqual(parseSetupJobAnswer(JSON.stringify({ t: "setup.job", job: runningJob(), interrupted: true, restore: true })), { t: "setup.job", job: runningJob(), interrupted: true, restore: true });
  for (const state of ["done", "failed", "rolled_back"]) assert.ok(parseSetupJob(JSON.stringify(job({ state }))), state);
  for (const op of ["check", "plan", "apply", "fix"]) assert.ok(parseSetupJob(JSON.stringify(job({ op }))), op);
  for (const s of ["pending", "running", "done", "skipped", "failed"]) assert.ok(parseSetupJob(JSON.stringify(job({ steps: [{ label: "x", state: s }] }))), s);
  assert.ok(parseSetupJob(JSON.stringify(job({ endedAt: undefined, state: "running" }))), "running without endedAt");
  // the report is optional in a running job? no: required, with its fixed keys only
  assert.ok(parseSetupJob(JSON.stringify(job({ report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 1 } }))), "secretsShown 1");
});

test("job: no raw output field, bad shapes, 64 KiB and step-count limits", () => {
  const one = (over: Record<string, unknown>, note: string): void =>
    assert.equal(parseSetupJob(JSON.stringify({ ...job(), ...over })), undefined, note);
  one({ v: 2 }, "v must be 1");
  one({ id: "ABCD" }, "job id");
  one({ id: "0123abcd", op: "build" }, "unknown op");
  one({ state: "interrupted" }, "unknown state");
  one({ startedAt: -1 }, "startedAt negative");
  one({ startedAt: "1" }, "startedAt string");
  one({ endedAt: undefined }, "done without endedAt");
  one({ endedAt: 999 }, "endedAt before startedAt");
  one({ state: "running" }, "running with endedAt");
  one({ steps: "x" }, "steps not a list");
  one({ steps: Array.from({ length: SETUP_JOB_STEPS_MAX + 1 }, () => ({ label: "x", state: "done" })) }, "steps over 200");
  one({ steps: [{ label: "", state: "done" }] }, "empty step label");
  one({ steps: [{ label: "x", state: "nope" }] }, "unknown step state");
  one({ steps: [{ label: "x", state: "failed", why: "" }] }, "empty why");
  one({ report: null }, "report null");
  one({ report: { done: [], warnings: [], failed: [], manual: [] } }, "report without secretsShown");
  one({ report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 2 } }, "secretsShown 2");
  one({ report: { done: [], warnings: [], failed: [{ feature: "nope", why: "x" }], manual: [], secretsShown: 0 } }, "failed unknown feature");
  one({ report: { done: [], warnings: [], failed: [{ feature: "core", why: "x", verify: false }], manual: [], secretsShown: 0 } }, "verify false");
  one({ report: { done: ["a".repeat(SETUP_TEXT_MAX + 1)], warnings: [], failed: [], manual: [], secretsShown: 0 } }, "report text over max");
  one({ report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0, extra: 1 } }, "unknown report key");
  for (const k of ["stdout", "stderr", "output", "raw", "log"]) one({ [k]: "x" }, `raw output field ${k}`);
  for (const k of ["stdout", "stderr", "output", "raw"]) one({ steps: [{ label: "x", state: "done", [k]: "out" }] }, `raw output on a step ${k}`);
  one({ extra: 1 }, "unknown job key");
  one({ report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0, output: "x" } }, "raw output in report");
  const big = JSON.stringify(job()) + " ".repeat(SETUP_JOB_MAX_BYTES);
  assert.equal(parseSetupJob(big), undefined, "job over 64 KiB");
  for (const key of ["interrupted", "restore"]) {
    assert.equal(parseSetupJobAnswer(JSON.stringify({ t: "setup.job", job: job(), [key]: false })), undefined, `${key} false`);
  }
  assert.equal(parseSetupJobAnswer(JSON.stringify({ t: "setup.job", job: job(), extra: 1 })), undefined, "unknown job answer key");
  assert.equal(parseSetupJobAnswer(" ".repeat(SETUP_JOB_ANSWER_MAX_BYTES) + JSON.stringify({ t: "setup.job", job: null })), undefined, "job answer over its raw limit");
});

// --- 7. provider rows, test result, confirm ------------------------------------------------

test("provider rows: built-in statuses, extension statuses (P2), test results and sign-in program", () => {
  const rows: SetupProviderRow[] = [
    provider(),
    provider({ id: "openai-codex", name: "OpenAI Codex", status: "not_signed_in" }),
    provider({ id: "openai", name: "OpenAI", status: "could_not_check" }),
    provider({ id: "claude-bridge", name: "Claude bridge", kind: "extension", status: "models_available", signInProgram: "claude", models: [MODEL], test: "answered", testModel: MODEL, testMs: 900 }),
    provider({ id: "ollama-cloud", name: "Ollama Cloud", kind: "extension", status: "no_models", models: [], test: "no_answer" }),
    provider({ id: "other-extension", name: "Other extension", kind: "extension", status: "could_not_check", models: [], test: "not_tested" }),
    provider({ id: "other", name: "Another", kind: "builtin", status: "signed_in", models: [], test: "failed" }),
  ];
  assert.deepEqual(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows })), { t: "setup.auth", providers: rows });
  for (const s of ["answered", "no_answer", "failed", "not_tested"]) assert.ok(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [provider({ test: s })] })), s);
});

test("[lc130-p1] provider rows: ProviderView fields, fixed words, endpoint/custom kinds and the models.json problem", () => {
  const mark = { model: MODEL, word: "login" as const, at: 1_766_000_000_000 };
  const rows: SetupProviderRow[] = [
    provider({ id: "openai", name: "OpenAI", status: "not_signed_in", owner: "pi", login: "none", listed: 0, reply: mark, tools: { model: MODEL, word: "ok", at: 1_766_000_001_000, ms: 900 }, envKey: true, ownBaseUrl: true }),
    provider({ id: "lm", name: "Local lab", kind: "custom", status: "models_available", owner: "pi", login: "key", listed: 1, address: "this_computer" }),
    provider({ id: "relay-one", name: "Custom endpoint 1", kind: "endpoint", status: "no_models", owner: "relay", login: "none", listed: 0 }),
  ];
  const answer = { t: "setup.auth" as const, providers: rows, problem: "models_json" as const };
  assert.deepEqual(parseSetupAuthAnswer(JSON.stringify(answer)), answer);
  assert.deepEqual(parseSetupServerMsg(JSON.stringify(answer)), answer);
  const one = (row: ProviderViewOver, note: string): void =>
    assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [{ ...provider(), ...row }] })), undefined, note);
  one({ kind: "custom", status: "signed_in" } as unknown as ProviderViewOver, "custom never signed in");
  one({ kind: "endpoint", status: "not_signed_in" } as unknown as ProviderViewOver, "endpoint never signed in");
  one({ login: "session" } as unknown as ProviderViewOver, "unknown login");
  one({ owner: "other" } as unknown as ProviderViewOver, "unknown owner");
  one({ listed: -1 } as unknown as ProviderViewOver, "listed negative");
  one({ listed: 2001 } as unknown as ProviderViewOver, "listed too high");
  one({ reply: { model: MODEL, word: "signed_in", at: 1 } } as unknown as ProviderViewOver, "reply word outside the table");
  one({ tools: { model: MODEL, word: "ok", at: 1, extra: 1 } } as unknown as ProviderViewOver, "reply mark extra key");
  one({ reply: { model: MODEL, word: "ok", at: -1 } } as unknown as ProviderViewOver, "reply at negative");
  one({ address: "loopback" } as unknown as ProviderViewOver, "unknown address class");
  one({ envKey: false } as unknown as ProviderViewOver, "envKey is only true");
  one({ ownBaseUrl: false } as unknown as ProviderViewOver, "ownBaseUrl is only true");
  one({ ownBaseUrl: "yes" } as unknown as ProviderViewOver, "ownBaseUrl must be a boolean");
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [provider()], problem: "other" })), undefined, "unknown problem");
});

test("[lc130-p1] test answer and client: word, kind, legacy result mapping", () => {
  const m = { t: "setup.test", model: MODEL, kind: "tools", result: "answered", word: "ok", ms: 1200 };
  assert.deepEqual(parseSetupTestAnswer(JSON.stringify(m)), m);
  const failed = { t: "setup.test", model: MODEL, kind: "reply", result: "failed", word: "login" };
  assert.deepEqual(parseSetupTestAnswer(JSON.stringify(failed)), failed);
  assert.equal(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "answered", word: "nope", ms: 1 })), undefined, "word outside the table");
  assert.equal(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "answered", kind: "other", ms: 1 })), undefined, "unknown kind");
  assert.equal(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "answered", word: "ok", ms: 1, x: 1 })), undefined, "extra key");
  assert.deepEqual(parse({ t: "setup.test", model: MODEL, confirm: true, kind: "tools" }), { t: "setup.test", model: MODEL, confirm: true, kind: "tools" });
});

test("provider rows: cross statuses refused, testMs only with answered, model/bounds limits", () => {
  const one = (row: SetupProviderRow, note: string): void =>
    assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [row] })), undefined, note);
  one(provider({ status: "models_available" }), "built-in with extension status");
  one(provider({ kind: "extension", status: "signed_in" }), "extension signed_in (P2: never Signed in)");
  one(provider({ kind: "extension", status: "not_signed_in" }), "extension not_signed_in");
  one(provider({ status: "ready" }), "unknown status");
  one(provider({ kind: "other" }), "unknown kind");
  one(provider({ test: "ok" }), "unknown test result");
  one(provider({ test: "failed", testMs: 10 }), "testMs without answered");
  one(provider({ test: "answered", testMs: 600001 }), "testMs over 60 s");
  one(provider({ id: "bad id" }), "provider id");
  one(provider({ name: "" }), "empty name");
  one(provider({ models: ["bad model"] }), "bad model in models");
  one(provider({ models: Array.from({ length: SETUP_PROVIDER_MODELS_MAX + 1 }, () => MODEL) }), "models over 64");
  one(provider({ signInProgram: "bad program!" }), "bad signInProgram");
  one(provider({ testModel: "bad model" }), "bad testModel");
  one(provider({ extra: 1 }), "unknown provider key");
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: Array.from({ length: SETUP_PROVIDERS_MAX + 1 }, (_, i) => provider({ id: `p${i}` })) })), undefined, "providers over 32");
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [provider(), provider()] })), undefined, "duplicate provider");
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: "x" })), undefined);
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [provider()], extra: 1 })), undefined);
  assert.equal(parseSetupAuthAnswer(" ".repeat(SETUP_AUTH_MAX_BYTES) + JSON.stringify({ t: "setup.auth", providers: [] })), undefined, "auth answer over 32 KiB");
});

test("test answer: answered with ms, no_answer, failed; not_tested refused; raw limit", () => {
  assert.deepEqual(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "answered", ms: 1200 })), { t: "setup.test", model: MODEL, result: "answered", ms: 1200 });
  assert.deepEqual(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "no_answer" })), { t: "setup.test", model: MODEL, result: "no_answer" });
  assert.deepEqual(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", model: MODEL, result: "failed" })), { t: "setup.test", model: MODEL, result: "failed" });
  const bad = (m: Record<string, unknown>, note: string): void => {
    assert.equal(parseSetupTestAnswer(JSON.stringify({ t: "setup.test", ...m })), undefined, note);
  };
  bad({ model: MODEL, result: "not_tested" }, "not_tested");
  bad({ model: MODEL, result: "answered" }, "answered without ms");
  bad({ model: MODEL, result: "no_answer", ms: 10 }, "no_answer with ms");
  bad({ model: MODEL, result: "failed", ms: 10 }, "failed with ms");
  bad({ model: MODEL, result: "answered", ms: -1 }, "ms negative");
  bad({ model: MODEL, result: "answered", ms: 600001 }, "ms over 60 s");
  bad({ model: "bad model", result: "failed" }, "bad model");
  bad({ model: MODEL, result: "failed", extra: 1 }, "unknown key");
  assert.equal(parseSetupTestAnswer(" ".repeat(SETUP_TEST_MAX_BYTES) + JSON.stringify({ t: "setup.test", model: MODEL, result: "failed" })), undefined, "test answer over its raw limit");
  assert.equal(parseSetupErrorAnswer(" ".repeat(SETUP_TEST_MAX_BYTES) + JSON.stringify({ t: "setup.error", code: "failed" })), undefined, "error answer over its raw limit");
});

// --- 8. state and error answers, server message parser -------------------------------------

test("state answer: draft null or full, installed features, wizard sessions", () => {
  const s = { t: "setup.state", draft: draft(), installed: ["core"], sessions: { signIn: SIGNOUT, check: CHECKOUT } };
  assert.deepEqual(parseSetupStateAnswer(JSON.stringify(s)), s);
  assert.deepEqual(parseSetupServerMsg(JSON.stringify(s)), s);
  assert.deepEqual(parseSetupStateAnswer(JSON.stringify({ t: "setup.state", draft: null, installed: [] })), { t: "setup.state", draft: null, installed: [] });
  const one = (over: Record<string, unknown>, note: string): void =>
    assert.equal(parseSetupStateAnswer(JSON.stringify({ t: "setup.state", draft: null, installed: [], ...over })), undefined, note);
  one({ installed: ["nope"] }, "unknown installed feature");
  one({ installed: "core" }, "installed not a list");
  one({ sessions: { signIn: "setup" } }, "session without suffix");
  one({ sessions: { check: "setup-0123abcd" } }, "check session with the wrong prefix");
  one({ sessions: { signIn: "setup-0123ABCD" } }, "session uppercase");
  one({ sessions: { signIn: SIGNOUT, extra: "x" } }, "unknown session key");
  one({ draft: { v: 1 } }, "malformed draft");
  one({ extra: 1 }, "unknown state key");
  assert.equal(parseSetupStateAnswer(" ".repeat(SETUP_STATE_MAX_BYTES) + JSON.stringify({ t: "setup.state", draft: null, installed: [] })), undefined, "state answer over 64 KiB");
});

test("state answer: team catalogue (step 5) with standard models and availability", () => {
  const teamCatalog: SetupTeamCatalog = {
    leadModel: MODEL,
    roles: [
      { key: "explorer", persona: "explorer", model: "ollama-cloud/glm-5.3-flash", thinking: "low", tab: "crew", lane: "fast lookups", available: true, access: "read" },
      { key: "builder", persona: "backend-developer", model: "ollama-cloud/deepseek-v4.1-flash:1214", thinking: "high", lane: "implements tasks", available: false, access: "write" },
    ],
  };
  const s = { t: "setup.state", draft: null, installed: ["core"], teamCatalog };
  assert.deepEqual(parseSetupStateAnswer(JSON.stringify(s)), s);
  const one = (cat: Record<string, unknown>, note: string): void =>
    assert.equal(parseSetupStateAnswer(JSON.stringify({ t: "setup.state", draft: null, installed: [], teamCatalog: { ...teamCatalog, ...cat } })), undefined, note);
  one({ roles: [{ ...teamCatalog.roles[0], key: "lead" }] }, "lead is not a role key");
  one({ roles: [{ ...teamCatalog.roles[0], model: "bad model" }] }, "bad role model");
  one({ roles: [{ ...teamCatalog.roles[0], thinking: "max" }] }, "bad thinking");
  one({ roles: [{ ...teamCatalog.roles[0], access: "admin" }] }, "bad access");
  one({ roles: [{ ...teamCatalog.roles[0], available: "yes" }] }, "available not boolean");
  one({ roles: [{ ...teamCatalog.roles[0], persona: "Bad Persona" }] }, "bad persona");
  one({ roles: [{ ...teamCatalog.roles[0], lane: "a".repeat(201) }] }, "lane over 200");
  one({ roles: Array.from({ length: 17 }, (_, i) => ({ ...teamCatalog.roles[0], key: `r${i}` })) }, "roles over 16");
  one({ roles: [teamCatalog.roles[0], teamCatalog.roles[0]] }, "duplicate role");
  one({ leadModel: "bad model" }, "bad lead model");
  one({ extra: 1 }, "unknown catalogue key");
  one({ roles: [{ ...teamCatalog.roles[0], extra: 1 }] }, "unknown role key");
  assert.deepEqual([...SETUP_BUILTIN_PROVIDERS], ["anthropic", "openai-codex", "openai"]);
  assert.deepEqual([...SETUP_EXTENSION_PROVIDERS], ["claude-bridge", "ollama-cloud"]);
});

test("error answer: fixed codes, optional client ref", () => {
  for (const code of ["bad_request", "not_found", "busy", "rev", "changed", "consent", "confirm", "limit", "model", "failed"]) {
    assert.deepEqual(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", code })), { t: "setup.error", code });
  }
  assert.deepEqual(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", code: "busy", ref: "setup.apply" })), { t: "setup.error", code: "busy", ref: "setup.apply" });
  assert.deepEqual(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", code: "failed", ref: "setup.plan", why: "the tool folder is not trusted" })), { t: "setup.error", code: "failed", ref: "setup.plan", why: "the tool folder is not trusted" });
  assert.equal(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", code: "failed", why: "x".repeat(201) })), undefined, "why is bounded to 200 chars");
  assert.equal(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", code: "failed", why: "" })), undefined, "why is plain non-empty text");
  for (const bad of [{ code: "nope" }, { code: "failed", ref: "nope" }, { code: "failed", ref: "setup.apply", x: 1 }, { ref: "setup.get" }, {}])
    assert.equal(parseSetupErrorAnswer(JSON.stringify({ t: "setup.error", ...bad })), undefined, JSON.stringify(bad));
});

test("server answers: parseSetupServerMsg round-trips every type and refuses unknown t / oversize", () => {
  const answers: SetupServerMsg[] = [
    { t: "setup.state", draft: null, installed: [] },
    { t: "setup.check", items: [{ id: "system.node", state: "ok", text: "node 22.18" }] },
    { t: "setup.plan", plan: plan() },
    { t: "setup.job", job: job(), interrupted: true, restore: true },
    { t: "setup.auth", providers: [provider()] },
    { t: "setup.test", model: MODEL, result: "answered", ms: 5 },
    { t: "setup.error", code: "failed" },
  ];
  for (const a of answers) assert.deepEqual(parseSetupServerMsg(JSON.stringify(a)), a, a.t);
  assert.equal(parseSetupServerMsg(JSON.stringify({ t: "setup.get" })), undefined, "a client type is not a server answer");
  assert.equal(parseSetupServerMsg(JSON.stringify({ t: "nope" })), undefined);
  assert.equal(parseSetupServerMsg("not json"), undefined);
  // oversized raw answer (padding) is refused overall
  const big = JSON.stringify({ t: "setup.state", draft: null, installed: [] }) + " ".repeat(SETUP_SERVER_MAX_BYTES);
  assert.equal(parseSetupServerMsg(big), undefined, "server answer over 256 KiB");
});

// --- 9. request file ------------------------------------------------------------------------

test("request file: check/plan/apply/fix shapes round-trip and refuse stray keys or wrong ops", () => {
  const rows: SetupRequest[] = [
    { v: 1, op: "check", features: ["core"], answers: { port: 8787 } },
    { v: 1, op: "plan", features: ["core", "team"], answers: {} },
    { v: 1, op: "apply", features: ["core", "containers"], answers: { port: 8787 }, hash: HASH, consent: ["containers", "signing-key"] },
    { v: 1, op: "fix", id: "install-pi", confirm: true },
    { v: 1, op: "fix", id: "herdr-integration-pi", confirm: true },
    { v: 1, op: "fix", id: "restore-config", confirm: true },
    { v: 1, op: "fix", id: "permissions", index: 1, confirm: true },
  ];
  for (const r of rows) assert.deepEqual(parseSetupRequest(JSON.stringify(r)), r, JSON.stringify(r));
  const bad = (r: unknown, note: string): void => assert.equal(parseSetupRequest(JSON.stringify(r)), undefined, note);
  bad({ v: 2, op: "check", features: [], answers: {} }, "v must be 1");
  bad({ v: 1, op: "check", features: [], answers: {}, extra: 1 }, "unknown key");
  bad({ v: 1, op: "plan", features: [], answers: { consent: true } }, "consent in answers");
  bad({ v: 1, op: "apply", features: [], answers: {}, hash: "abc", consent: [] }, "bad hash");
  bad({ v: 1, op: "apply", features: [], answers: {}, hash: HASH }, "apply without consent list");
  bad({ v: 1, op: "fix", id: "restore-config" }, "fix without confirm");
  bad({ v: 1, op: "fix", id: "test-session", confirm: true }, "test-session is a service action, not an engine request");
  bad({ v: 1, op: "fix", id: "permissions", confirm: true }, "permissions without index");
  bad({ v: 1, op: "fix", id: "install-pi", index: 0, confirm: true }, "index on a fixed id");
  bad({ v: 1, op: "fix", id: "nope", confirm: true }, "unknown fix id");
  bad({ v: 1, op: "nope", features: [], answers: {} }, "unknown op");
  assert.equal(parseSetupRequest(" ".repeat(SETUP_REQUEST_MAX_BYTES) + JSON.stringify({ v: 1, op: "plan", features: [], answers: {} })), undefined, "request over 64 KiB");
});

// --- 10. fixed tables -----------------------------------------------------------------------

test("installables: fixed ids, pinned versions and source names are shown to the user", () => {
  assert.deepEqual([...SETUP_INSTALLABLE_IDS], ["pi", "pi-intercom", "pi-claude-bridge", "pi-ollama-cloud"]);
  assert.deepEqual(Object.keys(SETUP_INSTALLABLES).sort(), [...SETUP_INSTALLABLE_IDS].sort());
  const pi = SETUP_INSTALLABLES.pi;
  assert.equal(pi.packageName, "@earendil-works/pi-coding-agent");
  assert.equal(pi.version, "1.12.0");
  assert.equal(pi.source, "npm:@earendil-works/pi-coding-agent@1.12.0");
  assert.equal(pi.install, "npm");
  assert.equal(pi.registry, "https://registry.npmjs.org");
  assert.deepEqual([SETUP_INSTALLABLES["pi-intercom"].version, SETUP_INSTALLABLES["pi-claude-bridge"].version, SETUP_INSTALLABLES["pi-ollama-cloud"].version], ["0.19.0", "0.13.4", "0.13.1"]);
  for (const id of SETUP_INSTALLABLE_IDS) {
    const item = SETUP_INSTALLABLES[id];
    assert.equal(item.id, id);
    assert.ok(item.source.includes(item.version), `${id}: the shown source names the pinned version`);
    assert.ok(item.name.length > 0);
  }
  // every install fix id maps to an installable
  for (const id of SETUP_INSTALLABLE_IDS) assert.ok((SETUP_FIX_IDS as readonly string[]).includes(`install-${id}`), `install-${id}`);
  // the engine request ids are a subset of the client fix ids
  for (const id of SETUP_ENGINE_FIX_IDS) assert.ok((SETUP_FIX_IDS as readonly string[]).includes(id), id);
  assert.ok(!(SETUP_ENGINE_FIX_IDS as readonly string[]).includes("test-session"), "test-session is service-side");
});

test("the shared feature/consent/answer lists equal the setup engine's tables", async () => {
  const types = await import("../server/setup/types.ts");
  const args = await import("../server/setup/args.ts");
  assert.deepEqual([...SETUP_FEATURES], [...types.FEATURE_IDS], "FEATURE_IDS");
  assert.deepEqual([...SETUP_CONSENTS], [...args.CONSENT_TOKENS], "CONSENT_TOKENS");
  // every engine ANSWER_KEYS schema key reaches a shared question key (the flat mapped id)
  const mapped = new Set(Object.values(args.ANSWER_KEYS));
  for (const k of mapped) assert.ok((SETUP_ANSWER_KEYS as readonly string[]).includes(k), `answer key ${k}`);
  assert.equal(SETUP_ANSWERS_MAX_BYTES, 64 * 1024);
});

// --- [w99197bf0-b3a] contract additions -----------------------------------------------------

test("[w99197bf0-b3a] check ids and step numbers are fixed constants; every blocking id is listed", () => {
  assert.equal(SETUP_CHECK_IDS.pi, "pi");
  assert.equal(SETUP_CHECK_IDS.herdrIntegrationPi, "herdr-integration-pi");
  assert.equal(SETUP_CHECK_IDS.herdrVersion, "herdr-version");
  assert.equal(SETUP_CHECK_IDS.piIntercom, "pi-intercom");
  assert.equal(SETUP_CHECK_IDS.piClaudeBridge, "pi-claude-bridge");
  assert.equal(SETUP_CHECK_IDS.piOllamaCloud, "pi-ollama-cloud");
  assert.deepEqual([...SETUP_BLOCKING_CHECK_IDS].sort(), ["config-dir", "data-dir", "home-dir", "home-path", "systemd", "xdg"]);
  assert.equal(SETUP_CHECK_STEPS.system, 1);
  assert.equal(SETUP_CHECK_STEPS.herdr, 2);
  assert.equal(SETUP_CHECK_STEPS.network, 3);
  assert.equal(SETUP_CHECK_STEPS.packages, 4);
});

test("[w99197bf0-b3a] check answer carries the found tool folders; invalid folders refuse", () => {
  const items = [{ id: "pi", state: "ok", text: "pi found" }];
  const folders = ["/home/u/.local/bin", "/usr/bin"];
  assert.deepEqual(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items, folders })), { t: "setup.check", items, folders });
  for (const bad of [["relative/bin"], ["/home/u/bin", "/home/u/a:b"], ["/home/u/bin", "/home/u/bin"], Array.from({ length: SETUP_PATHS_MAX + 1 }, (_, i) => `/home/u/p${i}`)]) {
    assert.equal(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items, folders: bad })), undefined, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(parseSetupCheckAnswer(JSON.stringify({ t: "setup.check", items, folders: "x" })), undefined);
});

test("[w99197bf0-b3a] setup.plan scope herdr and request scope are strict", () => {
  assert.deepEqual(parse({ t: "setup.plan", scope: "herdr" }), { t: "setup.plan", scope: "herdr" });
  assert.deepEqual(parse({ t: "setup.plan", scope: "secure" }), { t: "setup.plan", scope: "secure" });
  for (const scope of ["all", "HERDR", "", 1, null]) badClient({ t: "setup.plan", scope });
  badClient({ t: "setup.plan", scope: "herdr", extra: 1 });
  const planReq: SetupRequest = { v: 1, op: "plan", features: ["core"], answers: {}, scope: "herdr" };
  const applyReq: SetupRequest = { v: 1, op: "apply", features: ["core"], answers: {}, hash: HASH, consent: [], scope: "herdr" };
  assert.deepEqual(parseSetupRequest(JSON.stringify(planReq)), planReq);
  assert.deepEqual(parseSetupRequest(JSON.stringify(applyReq)), applyReq);
  assert.equal(parseSetupRequest(JSON.stringify({ v: 1, op: "check", features: [], answers: {}, scope: "herdr" })), undefined, "check has no scope");
  assert.equal(parseSetupRequest(JSON.stringify({ v: 1, op: "plan", features: [], answers: {}, scope: "all" })), undefined, "unknown scope");
});

test("[lc130-c] SETUP_TEAM_PRESETS includes pair and answers accept it", () => {
  assert.deepEqual([...SETUP_TEAM_PRESETS], ["small", "medium", "full", "pair", "custom"]);
  const a = validSetupAnswers({ "team.preset": "pair", "team.roles": ["reviewer"], "team.models": { lead: "anthropic/m", reviewer: "anthropic/m" } });
  assert.deepEqual(a, { "team.preset": "pair", "team.roles": ["reviewer"], "team.models": { lead: "anthropic/m", reviewer: "anthropic/m" } });
});

test("[lc130-u3a] draft: setup.intent is one of four words; a draft without it stays valid", () => {
  const save = (answers: object): unknown => parse({ t: "setup.save", rev: 1, step: 4, features: ["core"], answers });
  for (const v of ["existing", "provider", "local", "monitor"]) {
    assert.ok(parseSetupDraft(JSON.stringify(draft({ answers: { "setup.intent": v } }))), v);
    assert.ok(save({ "setup.intent": v }), v);
  }
  for (const v of ["", "sk-SENTINEL-lc130", "Monitor", true, 1, null]) {
    assert.equal(parseSetupDraft(JSON.stringify(draft({ answers: { "setup.intent": v } }))), undefined, String(v));
    assert.equal(save({ "setup.intent": v }), undefined, String(v));
  }
  assert.ok(parseSetupDraft(JSON.stringify(draft({ answers: {} }))));
});
