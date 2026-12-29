// [lc130-p2a] The providers.* server surface: bounded discovery (never a key), preview that
// writes nothing, and connect that writes only Relay's provider block in pi's models.json
// (M13/M14), verifies the load offline and records the endpoint in Relay's providers.json.
import { createHash, randomBytes } from "node:crypto";
import type { Audit } from "../audit.ts";
import type {
  AddressClass, EndpointForm, EndpointObstacle, EndpointPreview, ProvidersClientMsg, ProvidersErrorCode, ProvidersServerMsg,
} from "../../shared/providers.ts";
import { ENDPOINT_ID_RE, ENDPOINT_MODEL_MAX } from "../../shared/providers.ts";
import { TEAM_MODEL_RE } from "../../shared/team.ts";
import { discoverModels, checkEndpoint, DISCOVER_TIMEOUT_MS, type EndpointWhy } from "./endpoint.ts";
import { readModelsSnapshot, planModels, planModelsRemove, applyModelsPlan, rollbackModelsWrite, commitModelsWrite, LOCAL_DUMMY_KEY, type ModelsPlan, type ModelsRemovePlan, type ModelsSnapshot } from "./modelsfile.ts";
import { createProviderRegistry, type EndpointRecord, type ProvidersRecord } from "./registry.ts";
import { providerRefs, type ProviderRefsInput, type RunningSessionRef } from "./refs.ts";
import { buildProviderSummary, readPiVersion, readRelayVersion } from "./summary.ts";
import type { Settings } from "../../shared/settings.ts";
import type { TemplatesState } from "../../shared/templates.ts";
import type { SetupProviderRow } from "../../shared/setup.ts";
import type { ProviderRefs } from "../../shared/providers.ts";
import { createSettingsLimiter } from "../settingslimits.ts";
import { createModelProbe } from "../modelprobe.ts";
import type { KeyLoginService } from "./keylogin.ts";

export interface ProvidersConn { fp: string; send: (m: ProvidersServerMsg) => void }
export type ProbeResult = { state: "ok"; providers: string[] } | { state: "failed" };
export interface ProvidersServiceDeps {
  home: string;
  configDir: string;
  ownPort: number;
  systemdRunBin: string;
  sessionPath: string;
  audit: Audit;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  randomHex?: (bytes: number) => string;
  uid?: number;
  lookup?: (host: string) => Promise<string[]>;
  ownAddrs?: ReadonlySet<string>;
  discoverTimeoutMs?: number;
  discoverMaxBytes?: number;
  probeProviders?: (home: string) => Promise<ProbeResult>;
  settings?: () => Pick<Settings, "modelDefault" | "teamPresets">;
  templates?: () => Promise<Pick<TemplatesState, "personal" | "builtins">>;
  sessions?: () => Promise<readonly RunningSessionRef[] | { sessions: readonly RunningSessionRef[]; withoutReport?: boolean }>;
  summary?: (endpointIds: readonly string[]) => Promise<{ rows: readonly SetupProviderRow[] }>;
  relayVersion?: string;
  piVersion?: string;
  /** [lc130-p2c] the shared model probe: refreshed after a successful connect so setup.auth sees the new list */
  models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<unknown> };
  /** [lc130-p3] removal and keyLeft go through the stdin helper / pi's own auth.json read; absent = removal refused */
  keys?: Pick<KeyLoginService, "logout" | "keyLeft">;
}
export interface ProvidersService {
  handle(m: ProvidersClientMsg, conn: ProvidersConn): Promise<void>;
  idle(): Promise<void>;
}

const hashOf = (s: string): string => createHash("sha256").update(s).digest("hex");
const slugOf = (label: string): string => {
  const s = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 12).replace(/-+$/g, "");
  return s.length > 0 ? s : "endpoint";
};

interface Pending {
  hash: string;
  id: string;
  form: EndpointForm;
  origin: string;
  savedUrl: string;
  address: AddressClass;
  baseHash: string;
  block: string;
}

const WHOLE = {
  busy: "another request is already running",
  limit: "too many requests; try again later",
  changed: "models.json or the preview changed; preview again",
  confirm: "this address is on your network; confirm to connect",
  url: "enter a server URL with http:// or https:// and no login, query or fragment",
  address: "this address is not reachable or is not allowed",
  own_port: "this is Relay's own port",
  http: "public addresses need https",
  login: "the endpoint asked for a key; type the model by hand",
  offline: "the endpoint could not be reached",
  timeout: "the endpoint did not answer in time",
  redirect: "the endpoint redirected; redirects are not followed",
  too_large: "the model list is too large",
  failed: "the endpoint did not return a model list",
  registry: "the provider record could not be read or written",
  readModels: "pi could not read models.json; nothing was changed",
  verifyRestored: "pi could not load models.json; the previous file was restored",
  verifyNoRestore: "pi could not load models.json; the file could not be restored",
  recordRestored: "the provider record could not be saved; the change was rolled back",
  recordNoRestore: "the provider record could not be saved; the file could not be rolled back",
  blockFields: "models.json has fields in this endpoint's block that Relay does not write; remove them in pi",
  notOurs: "this is not one of Relay's endpoints",
  noSavedKey: "Relay did not save a key for this endpoint",
  removeKeyOff: "removing the key is not available yet; remove it in pi",
  removeKeyNone: "no key saved by Relay is recorded for this provider; remove it in pi",
  removeKeyLocked: "pi's credential file is locked; try again",
  removeKeyAuth: "pi's credential file could not be read or changed safely; fix it in pi",
  removeKeyFailed: "the saved key could not be removed; nothing was changed; remove it in pi",
  detachRecord: "the provider record could not be saved; the disconnect was rolled back",
  detachRecordNoRestore: "the provider record could not be saved; the files could not be rolled back",
  detachModels: "models.json cannot be changed safely; change it in pi",
  summaryRows: "the provider rows could not be read",
  modelRef: "the model id is too long for the provider id Relay creates; use a shorter model id",
  obstacle: (o: EndpointObstacle): string => o === "comments" ? "models.json has comments; paste the block shown in the preview"
    : o === "symlink" ? "models.json is a symbolic link; paste the block shown in the preview"
    : o === "mode" ? "models.json permissions are not private; paste the block shown in the preview"
    : "models.json is not valid JSON; paste the block shown in the preview",
};

const defaultProbe = (d: ProvidersServiceDeps): ((home: string) => Promise<ProbeResult>) => async (home) => {
  try {
    const probe = createModelProbe({
      systemdRunBin: d.systemdRunBin, sessionPath: d.sessionPath,
      env: { ...(d.env ?? process.env), HOME: home },
    });
    const r = await probe.get();
    if (r.state !== "ok" || r.problem !== undefined) return { state: "failed" };
    return { state: "ok", providers: r.list.providers.map((p) => p.p) };
  } catch { return { state: "failed" }; }
};

export function createProvidersService(d: ProvidersServiceDeps): ProvidersService {
  const now = d.now ?? Date.now;
  const uid = d.uid ?? process.getuid?.();
  const registry = createProviderRegistry({ configDir: d.configDir });
  const probeProviders = d.probeProviders ?? defaultProbe(d);
  const discoverLimiter = createSettingsLimiter({ now, perSec: 1, perMin: 20 });
  const previewLimiter = createSettingsLimiter({ now, perSec: 1, perMin: 20 });
  const connectLimiter = createSettingsLimiter({ now, perSec: 1, perMin: 20 });
  const detachLimiter = createSettingsLimiter({ now, perSec: 1, perMin: 20 });
  const summaryLimiter = createSettingsLimiter({ now, perSec: 1, perMin: 20 });
  const pending = new Map<string, Pending>();
  let discovering = false;
  let previewing = false;
  let writing = false;
  let summarying = false;

  const addPending = (p: Pending): void => {
    if (pending.size >= 8) pending.delete(pending.keys().next().value!);
    pending.set(p.hash, p);
  };
  const error = (conn: ProvidersConn, ref: ProvidersClientMsg["t"], code: ProvidersErrorCode, why?: string): void => {
    conn.send({ t: "providers.error", code, ref, ...(why !== undefined ? { why } : {}) });
  };
  const audit = (conn: ProvidersConn, event: string, fields: Record<string, string | number>): void => {
    d.audit.log(event, fields, conn.fp);
  };
  const refreshModels = async (): Promise<void> => {
    if (d.models === undefined) return;
    try { await d.models.get(false, 0); } catch { /* a refresh failure never turns a written connect into an error */ }
  };

  const endpointError = (conn: ProvidersConn, ref: "providers.discover" | "providers.preview", why: EndpointWhy): void => {
    if (why === "url") return error(conn, ref, "address", WHOLE.url);
    if (why === "own_port") return error(conn, ref, "address", WHOLE.own_port);
    if (why === "http") return error(conn, ref, "address", WHOLE.http);
    if (why === "offline") return error(conn, ref, "offline", WHOLE.offline);
    if (why === "timeout") return error(conn, ref, "offline", WHOLE.timeout);
    if (why === "failed") return error(conn, ref, "failed", WHOLE.failed);
    return error(conn, ref, "address", WHOLE.address);
  };

  const discover = async (m: Extract<ProvidersClientMsg, { t: "providers.discover" }>, conn: ProvidersConn): Promise<void> => {
    if (!discoverLimiter.take(conn.fp)) {
      audit(conn, "providers_discover", { result: "limit" });
      return error(conn, "providers.discover", "limit", WHOLE.limit);
    }
    if (discovering) {
      audit(conn, "providers_discover", { result: "busy" });
      return error(conn, "providers.discover", "busy", WHOLE.busy);
    }
    discovering = true;
    try {
      const r = await discoverModels(m.url, {
        ...(d.lookup !== undefined ? { lookup: d.lookup } : {}),
        ...(d.ownAddrs !== undefined ? { ownAddrs: d.ownAddrs } : {}),
        ownPort: d.ownPort,
        ...(d.discoverTimeoutMs !== undefined ? { timeoutMs: d.discoverTimeoutMs } : {}),
        ...(d.discoverMaxBytes !== undefined ? { maxBytes: d.discoverMaxBytes } : {}),
      });
      if (!r.ok) {
        if (r.why === "login") {
          audit(conn, "providers_discover", { result: "login" });
          return error(conn, "providers.discover", "login", WHOLE.login);
        }
        if (r.why === "timeout") {
          audit(conn, "providers_discover", { result: "timeout" });
          return error(conn, "providers.discover", "offline", WHOLE.timeout);
        }
        if (r.why === "offline") {
          audit(conn, "providers_discover", { result: "offline" });
          return error(conn, "providers.discover", "offline", WHOLE.offline);
        }
        if (r.why === "redirect") {
          audit(conn, "providers_discover", { result: "redirect" });
          return error(conn, "providers.discover", "failed", WHOLE.redirect);
        }
        if (r.why === "too_large") {
          audit(conn, "providers_discover", { result: "too_large" });
          return error(conn, "providers.discover", "failed", WHOLE.too_large);
        }
        if (r.why === "failed") {
          audit(conn, "providers_discover", { result: "failed" });
          return error(conn, "providers.discover", "failed", WHOLE.failed);
        }
        audit(conn, "providers_discover", { result: "address" });
        return endpointError(conn, "providers.discover", r.why);
      }
      audit(conn, "providers_discover", { result: "ok", count: r.models.length, address: r.check.address });
      conn.send({ t: "providers.discover", address: r.check.address, models: r.models });
    } finally { discovering = false; }
  };

  const preview = async (m: Extract<ProvidersClientMsg, { t: "providers.preview" }>, conn: ProvidersConn): Promise<void> => {
    if (!previewLimiter.take(conn.fp)) {
      audit(conn, "providers_preview", { result: "limit" });
      return error(conn, "providers.preview", "limit", WHOLE.limit);
    }
    if (previewing) {
      audit(conn, "providers_preview", { result: "busy" });
      return error(conn, "providers.preview", "busy", WHOLE.busy);
    }
    previewing = true;
    try {
      const recR = registry.read();
      if (!recR.ok) {
        audit(conn, "providers_preview", { result: "failed" });
        return error(conn, "providers.preview", "failed", WHOLE.registry);
      }
      const chk = await checkEndpoint(m.form.url, {
        ...(d.lookup !== undefined ? { lookup: d.lookup } : {}),
        ...(d.ownAddrs !== undefined ? { ownAddrs: d.ownAddrs } : {}),
        ownPort: d.ownPort,
        lookupTimeoutMs: d.discoverTimeoutMs ?? DISCOVER_TIMEOUT_MS,
      });
      if (!chk.ok) {
        audit(conn, "providers_preview", { result: "address" });
        return endpointError(conn, "providers.preview", chk.why);
      }
      const check = chk.check;
      const snapshot = readModelsSnapshot(d.home, uid);
      const known = registry.byOrigin(recR.record, check.origin);
      let id = known?.id;
      if (id === undefined) {
        const rand = d.randomHex ?? ((n: number) => randomBytes(n).toString("hex"));
        for (let i = 0; i < 8 && id === undefined; i++) {
          const suffix = rand(4);
          if (!/^[0-9a-f]{8}$/.test(suffix)) continue;
          const candidate = `relay-${slugOf(m.form.label)}-${suffix}`;
          if (!ENDPOINT_ID_RE.test(candidate)) continue;
          if (Object.hasOwn(recR.record.endpoints, candidate) || recR.record.detached.includes(candidate)) continue;
          if (Object.hasOwn(snapshot.providers, candidate)) continue;
          id = candidate;
        }
        if (id === undefined) {
          audit(conn, "providers_preview", { result: "failed" });
          return error(conn, "providers.preview", "failed", WHOLE.registry);
        }
      }
      const joinedRef = `${id}/${m.form.model}`;
      if (joinedRef.length > ENDPOINT_MODEL_MAX || !TEAM_MODEL_RE.test(joinedRef)) {
        audit(conn, "providers_preview", { provider: id, address: check.address, result: "model_ref" });
        return error(conn, "providers.preview", "model_too_long", WHOLE.modelRef);
      }
      let plan: ModelsPlan;
      try {
        plan = planModels({ home: d.home, id, form: m.form, savedUrl: check.savedUrl, ...(uid !== undefined ? { uid } : {}) });
      } catch {
        audit(conn, "providers_preview", { result: "failed" });
        return error(conn, "providers.preview", "failed", WHOLE.failed);
      }
      if (plan.refused === "fields") {
        audit(conn, "providers_preview", { provider: id, address: check.address, result: "fields" });
        return error(conn, "providers.preview", "block_fields", WHOLE.blockFields);
      }
      const hash = hashOf(JSON.stringify([plan.baseHash, id, check.savedUrl, plan.block]));
      const p: Pending = {
        hash, id, form: m.form, origin: check.origin, savedUrl: check.savedUrl, address: check.address, baseHash: plan.baseHash, block: plan.block,
      };
      addPending(p);
      const pv: EndpointPreview = {
        hash, id, address: check.address, savedUrl: check.savedUrl, block: plan.block, othersUnchanged: plan.othersUnchanged,
        ...(plan.obstacle !== undefined ? { obstacle: plan.obstacle } : {}),
      };
      audit(conn, "providers_preview", { provider: id, address: check.address, result: plan.obstacle ?? "ok" });
      conn.send({ t: "providers.preview", preview: pv });
    } finally {
      previewing = false;
    }
  };

  const connect = async (m: Extract<ProvidersClientMsg, { t: "providers.connect" }>, conn: ProvidersConn): Promise<void> => {
    if (!connectLimiter.take(conn.fp)) {
      audit(conn, "providers_connect", { result: "limit" });
      return error(conn, "providers.connect", "limit", WHOLE.limit);
    }
    const p = pending.get(m.hash);
    if (p === undefined) {
      audit(conn, "providers_connect", { result: "changed" });
      return error(conn, "providers.connect", "changed", WHOLE.changed);
    }
    if (p.address === "network" && m.network !== true) {
      audit(conn, "providers_connect", { provider: p.id, address: p.address, result: "confirm" });
      return error(conn, "providers.connect", "confirm", WHOLE.confirm);
    }
    if (writing) {
      audit(conn, "providers_connect", { provider: p.id, address: p.address, result: "busy" });
      return error(conn, "providers.connect", "busy", WHOLE.busy);
    }
    writing = true;
    const fail = (why: string, result = "failed", code?: ProvidersErrorCode): void => {
      audit(conn, "providers_connect", { provider: p.id, address: p.address, result });
      error(conn, "providers.connect", code ?? (result === "changed" ? "changed" : "failed"), why);
    };
    try {
      let plan: ModelsPlan;
      try {
        plan = planModels({ home: d.home, id: p.id, form: p.form, savedUrl: p.savedUrl, ...(uid !== undefined ? { uid } : {}) });
      } catch { return fail(WHOLE.failed); }
      if (plan.baseHash !== p.baseHash) {
        audit(conn, "providers_connect", { provider: p.id, address: p.address, result: "changed" });
        return error(conn, "providers.connect", "changed", WHOLE.changed);
      }
      if (plan.refused === "fields") return fail(WHOLE.blockFields, "fields", "block_fields");
      if (plan.obstacle !== undefined) return fail(WHOLE.obstacle(plan.obstacle));
      const recR = registry.read();
      if (!recR.ok) return fail(WHOLE.registry);
      if (plan.unchanged === true) {
        // same block already in place: no write, no pi probe; keep the record current
        const nextRec = registry.upsert(recR.record, { id: p.id, origin: p.origin, savedUrl: p.savedUrl, label: p.form.label, address: p.address, at: now() });
        if (!registry.write(nextRec)) return fail(WHOLE.registry);
        await refreshModels();
        audit(conn, "providers_connect", { provider: p.id, address: p.address, result: "unchanged" });
        conn.send({ t: "providers.connect", id: p.id, address: p.address, savedUrl: p.savedUrl });
        return;
      }
      const before = await probeProviders(d.home);
      if (before.state !== "ok") return fail(WHOLE.readModels);
      const w = applyModelsPlan(d.home, plan, uid);
      if (!w.ok) {
        if (w.code === "changed") {
          audit(conn, "providers_connect", { provider: p.id, address: p.address, result: "changed" });
          return error(conn, "providers.connect", "changed", WHOLE.changed);
        }
        return fail(WHOLE.obstacle("invalid"));
      }
      let rollback: import("./modelsfile.ts").ModelsRollback | undefined;
      if (w.changed) {
        rollback = w.rollback;
        const after = await probeProviders(d.home);
        // [lc130-s2 P1-2] the probe lists only providers with a login: compare only those it listed before
        const keep = Object.keys(plan.snapshot.providers).filter((k) => k !== p.id && before.providers.includes(k));
        const okAfter = after.state === "ok"
          && keep.every((k) => after.providers.includes(k))
          && (p.form.needsKey || after.providers.includes(p.id));
        if (!okAfter) {
          const restored = rollback === undefined ? false : rollbackModelsWrite(rollback).restored;
          return fail(restored ? WHOLE.verifyRestored : WHOLE.verifyNoRestore);
        }
      } else {
        const after = await probeProviders(d.home);
        if (after.state !== "ok") return fail(WHOLE.verifyNoRestore);
      }
      const recNow = registry.read();
      if (!recNow.ok) {
        if (rollback !== undefined) rollbackModelsWrite(rollback);
        return fail(WHOLE.registry);
      }
      const entry: EndpointRecord = { id: p.id, origin: p.origin, savedUrl: p.savedUrl, label: p.form.label, address: p.address, at: now() };
      if (!registry.write(registry.upsert(recNow.record, entry))) {
        const restored = rollback === undefined ? false : rollbackModelsWrite(rollback).restored;
        return fail(restored ? WHOLE.recordRestored : WHOLE.recordNoRestore);
      }
      if (rollback !== undefined) commitModelsWrite(rollback);
      await refreshModels();
      audit(conn, "providers_connect", { provider: p.id, address: p.address, result: w.changed ? "ok" : "unchanged" });
      conn.send({ t: "providers.connect", id: p.id, address: p.address, savedUrl: p.savedUrl });
    } finally {
      writing = false;
    }
  };

  const plainObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  const blockInfo = (snapshot: ModelsSnapshot, id: string): { models: number; extraFields?: true } => {
    if (!Object.hasOwn(snapshot.providers, id)) return { models: 0 };
    const b = snapshot.providers[id];
    if (!plainObj(b)) return { models: 0, extraFields: true };
    const models = Array.isArray(b.models) ? b.models.length : 0;
    const blockKeys = ["name", "baseUrl", "api", "apiKey", "models"];
    const modelKeys = ["id", "name", "contextWindow"];
    let extra = Object.keys(b).some((k) => !blockKeys.includes(k));
    if (Object.hasOwn(b, "apiKey") && b.apiKey !== LOCAL_DUMMY_KEY) extra = true;
    if (!Array.isArray(b.models)) {
      if (Object.hasOwn(b, "models")) extra = true;
    } else {
      for (const m of b.models) {
        if (!plainObj(m) || Object.keys(m).some((k) => !modelKeys.includes(k))) { extra = true; break; }
      }
    }
    return { models, ...(extra ? { extraFields: true as const } : {}) };
  };
  const loadRefs = async (id: string): Promise<ProviderRefs> => {
    const input: ProviderRefsInput = {};
    if (d.settings !== undefined) input.settings = d.settings();
    if (d.templates !== undefined) input.templates = await d.templates();
    if (d.sessions !== undefined) {
      const sx = await d.sessions();
      const isList = (v: unknown): v is readonly RunningSessionRef[] => Array.isArray(v);
      if (isList(sx)) input.sessions = sx;
      else {
        input.sessions = sx.sessions;
        if (sx.withoutReport === true) input.sessionsWithoutReport = true;
      }
    }
    return providerRefs(id, input);
  };
  const detachHash = (record: ProvidersRecord, id: string, modelsBaseHash: string, refs: ProviderRefs): string =>
    hashOf(JSON.stringify(["providers.detach", id, record, modelsBaseHash, refs]));

  const refsOf = async (m: Extract<ProvidersClientMsg, { t: "providers.refs" }>, conn: ProvidersConn): Promise<void> => {
    const recR = registry.read();
    if (!recR.ok) {
      audit(conn, "providers_refs", { provider: m.id, result: "failed" });
      return error(conn, "providers.refs", "failed", WHOLE.registry);
    }
    const models = readModelsSnapshot(d.home, uid);
    const refs = await loadRefs(m.id);
    const ep = recR.record.endpoints[m.id];
    const canDetach = ep !== undefined && ENDPOINT_ID_RE.test(m.id);
    const unrecorded = ep === undefined && ENDPOINT_ID_RE.test(m.id) && Object.hasOwn(models.providers, m.id);
    const info = blockInfo(models, m.id);
    const hash = detachHash(recR.record, m.id, models.baseHash, refs);
    audit(conn, "providers_refs", { provider: m.id, result: canDetach ? "ok" : "readonly" });
    conn.send({
      t: "providers.refs", id: m.id, refs, hash, canDetach, models: info.models,
      ...(canDetach && ep?.keySavedAt !== undefined ? { keySavedAt: ep.keySavedAt } : {}),
      ...(info.extraFields === true ? { extraFields: true as const } : {}),
      ...(unrecorded ? { unrecorded: true as const } : {}),
    });
  };

  const detach = async (m: Extract<ProvidersClientMsg, { t: "providers.detach" }>, conn: ProvidersConn): Promise<void> => {
    if (!detachLimiter.take(conn.fp)) {
      audit(conn, "providers_detach", { provider: m.id, result: "limit" });
      return error(conn, "providers.detach", "limit", WHOLE.limit);
    }
    if (writing) {
      audit(conn, "providers_detach", { provider: m.id, result: "busy" });
      return error(conn, "providers.detach", "busy", WHOLE.busy);
    }
    writing = true;
    let keyRemoved = false;
    const fail = (why: string, result = "failed"): void => {
      // [lc130-b5] a later detach failure after removing the key says so in the audit word only.
      const auditResult = keyRemoved && (result === "failed" || result === "changed") ? `${result}_key` : result;
      audit(conn, "providers_detach", { provider: m.id, result: auditResult });
      error(conn, "providers.detach", result === "changed" ? "changed" : result === "not_found" ? "not_found" : "failed", why);
    };
    try {
      const recR = registry.read();
      if (!recR.ok) return fail(WHOLE.registry);
      const ep = recR.record.endpoints[m.id];
      const modelsPlan: ModelsRemovePlan = planModelsRemove({ home: d.home, id: m.id, ...(uid !== undefined ? { uid } : {}) });
      const refsNow = await loadRefs(m.id);
      const hashNow = detachHash(recR.record, m.id, modelsPlan.baseHash, refsNow);
      if (hashNow !== m.hash) return fail(WHOLE.changed, "changed");
      if (ep === undefined || !ENDPOINT_ID_RE.test(m.id)) return fail(WHOLE.notOurs, "not_found");
      if (modelsPlan.obstacle !== undefined) return fail(WHOLE.detachModels);
      // [lc130-p3] removal goes through the helper (pi's lock, exact id) BEFORE the models.json change;
      // a failure here leaves models.json, the record and the key untouched.
      if (m.removeKey === true) {
        if (ep.keySavedAt === undefined) return fail(WHOLE.removeKeyNone);
        if (d.keys === undefined) return fail(WHOLE.removeKeyOff);
        const lr = await d.keys.logout(m.id);
        if (!lr.ok) {
          const why = lr.reason === "locked" ? WHOLE.removeKeyLocked
            : lr.reason === "auth_broken" || lr.reason === "auth_open" || lr.reason === "auth_unsafe" || lr.reason === "wrong_folder" ? WHOLE.removeKeyAuth
            : WHOLE.removeKeyFailed;
          return fail(why);
        }
        keyRemoved = true;
      }
      // [lc130-s4c] once logout succeeded, any later failure must say the key is already gone.
      const withKey = (msg: string): string => (keyRemoved ? `${msg}; the key was already removed` : msg);
      if (keyRemoved) {
        // [lc130-b3] clear keySavedAt right after logout so a failed disconnect cannot offer the key again.
        const cleared = registry.read();
        if (!cleared.ok) return fail(withKey(WHOLE.detachRecord));
        const cur = cleared.record.endpoints[m.id];
        if (cur === undefined) return fail(withKey(WHOLE.changed), "changed");
        if (cur.keySavedAt !== undefined) {
          const rest: EndpointRecord = { ...cur };
          delete rest.keySavedAt;
          const next: ProvidersRecord = { ...cleared.record, endpoints: { ...cleared.record.endpoints, [m.id]: rest } };
          if (!registry.write(next)) return fail(withKey(WHOLE.detachRecord));
        }
      }
      let modelsRollback: import("./modelsfile.ts").ModelsRollback | undefined;
      const undo = (): boolean => {
        let restored = true;
        if (modelsRollback !== undefined) {
          try { if (!rollbackModelsWrite(modelsRollback).restored) restored = false; } catch { restored = false; }
        }
        return restored;
      };
      if (modelsPlan.nextContent !== undefined && modelsPlan.unchanged !== true) {
        const w = applyModelsPlan(d.home, modelsPlan, uid);
        if (!w.ok) return w.code === "changed" ? fail(withKey(WHOLE.changed), "changed") : fail(withKey(WHOLE.detachModels));
        if (w.changed) modelsRollback = w.rollback;
      }
      // [lc130-s4b] re-read after the wait (logout / models write) and change only this entry,
      // keeping connections, disconnects or key dates recorded meanwhile.
      const latest = registry.read();
      if (!latest.ok) {
        const restored = undo();
        return fail(withKey(restored ? WHOLE.detachRecord : WHOLE.detachRecordNoRestore));
      }
      if (latest.record.endpoints[m.id] === undefined) {
        const restored = undo();
        return fail(withKey(restored ? WHOLE.changed : WHOLE.detachRecordNoRestore), "changed");
      }
      const endpoints = { ...latest.record.endpoints };
      delete endpoints[m.id];
      const nextRecord: ProvidersRecord = { v: 1, endpoints, detached: [...latest.record.detached, m.id] };
      if (!registry.write(nextRecord)) {
        const restored = undo();
        return fail(withKey(restored ? WHOLE.detachRecord : WHOLE.detachRecordNoRestore));
      }
      if (modelsRollback !== undefined) commitModelsWrite(modelsRollback);
      await refreshModels();
      const keyLeft = d.keys !== undefined ? await d.keys.keyLeft(m.id) : false;
      audit(conn, "providers_detach", { provider: m.id, address: ep.address, result: m.removeKey === true ? "ok_key" : "ok" });
      conn.send({ t: "providers.detach", id: m.id, removed: true, ...(keyLeft ? { keyLeft: true as const } : {}) });
    } finally {
      writing = false;
    }
  };

  const summary = async (m: Extract<ProvidersClientMsg, { t: "providers.summary" }>, conn: ProvidersConn): Promise<void> => {
    if (!summaryLimiter.take(conn.fp)) {
      audit(conn, "providers_summary", { result: "limit" });
      return error(conn, "providers.summary", "limit", WHOLE.limit);
    }
    if (summarying) {
      audit(conn, "providers_summary", { result: "busy" });
      return error(conn, "providers.summary", "busy", WHOLE.busy);
    }
    summarying = true;
    try {
      const recR = registry.read();
      if (!recR.ok) {
        audit(conn, "providers_summary", { result: "failed" });
        return error(conn, "providers.summary", "failed", WHOLE.registry);
      }
      let rows: readonly SetupProviderRow[] = [];
      if (d.summary !== undefined) {
        try { rows = (await d.summary(Object.keys(recR.record.endpoints))).rows; } catch {
          audit(conn, "providers_summary", { result: "failed" });
          return error(conn, "providers.summary", "failed", WHOLE.summaryRows);
        }
      }
      let modelList: "ok" | "failed" | "models_json" = "failed";
      if (d.models !== undefined) {
        try {
          const r = await d.models.get();
          if (r !== null && typeof r === "object" && (r as { state?: unknown }).state === "ok" && (r as { stale?: unknown }).stale !== true) {
            modelList = (r as { problem?: unknown }).problem === "models_json" ? "models_json" : "ok";
          }
        } catch { /* failed */ }
      }
      const sum = buildProviderSummary({
        relayVersion: d.relayVersion ?? readRelayVersion(),
        piVersion: d.piVersion ?? readPiVersion(d.home),
        modelList,
        endpoints: Object.values(recR.record.endpoints), rows,
      });
      audit(conn, "providers_summary", { result: "ok" });
      conn.send({ t: "providers.summary", summary: sum });
    } finally {
      summarying = false;
    }
  };

  return {
    async handle(m, conn) {
      try {
        if (m.t === "providers.discover") return await discover(m, conn);
        if (m.t === "providers.preview") return await preview(m, conn);
        if (m.t === "providers.connect") return await connect(m, conn);
        if (m.t === "providers.refs") return await refsOf(m, conn);
        if (m.t === "providers.detach") return await detach(m, conn);
        if (m.t === "providers.summary") return await summary(m, conn);
      } catch {
        audit(conn, "providers_error", { where: m.t });
        return error(conn, m.t, "failed");
      }
    },
    async idle() {
      while (writing || discovering || previewing || summarying) await new Promise<void>((r) => setImmediate(r));
    },
  };
}
