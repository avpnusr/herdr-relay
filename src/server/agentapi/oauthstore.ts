// w114e39fb-m2: what the authorization server keeps (design 2.1 and 12.5; R61, R70) and the library's storage
// over it. One private file, <config>/agent-oauth.json: the clients the owner registered, the consents and the
// refresh tokens as hashes, in Relay's own strict shape. Codes, access tokens, sessions and interactions stay in
// memory, keyed by hash. While running, memory decides; a broken or strange file means no server.
// One store per process, made by the runtime once it has had the agent port [b12]. Not in a backup (R60).
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { AGENT_API_SCOPES, INTEGRATION_ID_RE, type AgentScope } from "../../shared/agentapi.ts";
import { isRemoteRedirect } from "../../shared/agentui.ts";
import { readPrivateBuffer, writePrivateFile } from "../privatefile.ts";

export const OAUTH_FILE = "agent-oauth.json";
const MAX_BYTES = 256 * 1024;
export const OAUTH_CLIENTS_MAX = 20;
/** One client may be signed in from a few places; the oldest consent gives way. */
const GRANTS_PER_CLIENT = 5;
/** A used refresh token is remembered as long as its sign-in lives, so that a replay always ends it. Instead of
 *  forgetting one, the sign-in ends: after this many refreshes (34 days at one every ten minutes), or when all
 *  sign-ins together reach the file's size bound and it is the longest. */
const USED_PER_GRANT_MAX = 5_000;
const USED_MAX = 7_000;
const MEMORY_MAX = 500;
/** [b12] Two requests of one client refresh with the same token at once; for this long the one just used is
 *  "not now" instead of a replay. */
const REUSE_GRACE_MS = 10_000;
/** An access token that ran out is kept a little: it is the normal turn, not a refused stranger. */
const EXPIRED_KEPT_S = 60 * 60;

export interface OAuthClient { readonly id: string; readonly integration: string; readonly label: string; readonly redirect: string; readonly createdAt: number }
interface Grant { id: string; client: string; integration: string; scopes: AgentScope[]; iat: number; exp: number; used: string[] }
interface Refresh { key: string; grant: string; iat: number; iiat: number; exp: number; rotations: number }
type Payload = Record<string, any>;

export const CLIENT_ID_RE = /^cli_[A-Za-z0-9_-]{22}$/;
const GRANT_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MARK_RE = /^[A-Za-z0-9_-]{22}$/;
export const LABEL_RE = /^[^\p{Cc}\p{Cf}\u2028\u2029]{1,80}$/u;

const hash = (id: string): string => createHash("sha256").update(id).digest("hex");
const mark = (id: string): string => createHash("sha256").update(id).digest("base64url").slice(0, 22);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const exact = (v: unknown, keys: readonly string[]): v is Payload => typeof v === "object" && v !== null && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Exact HTTPS, or HTTP to the loopback address of the client's own computer (R68, RFC 8252 7.3). */
export const redirectAllowed = isRemoteRedirect;

function parse(raw: unknown): { resource: string; clients: OAuthClient[]; grants: Grant[]; refresh: Refresh[] } | undefined {
  if (!exact(raw, ["v", "resource", "clients", "grants", "refresh"]) || raw.v !== 1) return undefined;
  const { resource, clients, grants, refresh } = raw;
  if (typeof resource !== "string" || resource.length > 512) return undefined;
  if (!Array.isArray(clients) || !Array.isArray(grants) || !Array.isArray(refresh)) return undefined;
  if (clients.length > OAUTH_CLIENTS_MAX || grants.length > OAUTH_CLIENTS_MAX * GRANTS_PER_CLIENT || refresh.length > grants.length) return undefined;
  const byClient = new Map<string, string>();
  for (const c of clients) {
    if (!exact(c, ["id", "integration", "label", "redirect", "createdAt"]) || typeof c.id !== "string" || !CLIENT_ID_RE.test(c.id)
      || typeof c.integration !== "string" || !INTEGRATION_ID_RE.test(c.integration) || typeof c.label !== "string" || !LABEL_RE.test(c.label)
      || !redirectAllowed(c.redirect) || !isInt(c.createdAt) || byClient.has(c.id)) return undefined;
    byClient.set(c.id, c.integration);
  }
  const grantIds = new Set<string>();
  for (const g of grants) {
    if (!exact(g, ["id", "client", "integration", "scopes", "iat", "exp", "used"]) || typeof g.id !== "string" || !GRANT_ID_RE.test(g.id)
      || grantIds.has(g.id) || byClient.get(g.client as string) !== g.integration || !Array.isArray(g.scopes)
      || !g.scopes.every((s: unknown) => (AGENT_API_SCOPES as readonly unknown[]).includes(s)) || !isInt(g.iat) || !isInt(g.exp) || !Array.isArray(g.used)
      || g.used.length > USED_PER_GRANT_MAX || !g.used.every((m: unknown) => typeof m === "string" && MARK_RE.test(m))) return undefined;
    grantIds.add(g.id);
  }
  const keys = new Set<string>();
  for (const r of refresh) {
    if (!exact(r, ["key", "grant", "iat", "iiat", "exp", "rotations"]) || typeof r.key !== "string" || !HEX64_RE.test(r.key)
      || keys.has(r.key) || !grantIds.has(r.grant as string)
      || !isInt(r.iat) || !isInt(r.iiat) || !isInt(r.exp) || !isInt(r.rotations)) return undefined;
    keys.add(r.key);
  }
  return { resource, clients: clients as OAuthClient[], grants: grants as Grant[], refresh: refresh as Refresh[] };
}

export interface OAuthStoreOptions {
  readonly configDir: string;
  readonly uid?: number;
  readonly now: () => number;
  readonly writePrivate?: (dir: string, base: string, text: string, o?: { fsyncDir?: boolean }) => void;
  readonly log?: (event: string) => void;
}

/** Undefined when the folder or the file cannot be trusted: never an empty start over something unreadable. */
export function createOAuthStore(o: OAuthStoreOptions) {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const dir = o.configDir;
  const file = join(dir, OAUTH_FILE);
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o777) !== 0o700) return undefined;
  } catch { return undefined; }
  const read = readPrivateBuffer(file, MAX_BYTES, { requireUid: uid, requireMode: 0o600 });
  let loaded: ReturnType<typeof parse> = { resource: "", clients: [], grants: [], refresh: [] };
  if (read.ok) {
    try { loaded = parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(read.data))); } catch { loaded = undefined; }
  } else if (read.reason !== "missing") return undefined;
  if (loaded === undefined) return undefined;

  const clients = new Map(loaded.clients.map((c) => [c.id, c]));
  const grants = new Map(loaded.grants.map((g) => [g.id, g]));
  const refresh = new Map(loaded.refresh.map((r) => [r.key, r]));
  const memory = new Map<string, Map<string, { payload: Payload; until: number }>>();
  const seconds = (): number => Math.floor(o.now() / 1000);
  /** The one address the stored sign-ins are for. */
  let resource = loaded.resource;
  /** A write failed: memory decides, and the file still says more than it should. */
  let owed = false;
  /** Removed clients whose removal is not on disk yet: listed, so it can be asked again, but good for nothing. */
  const removing = new Set<string>();
  const recent = new Map<string, { mark: string; at: number }>();
  /** Set by `bind`; throws the server's "not now". */
  let notNow = (): never => { throw new Error("oauth store: used a moment ago"); };
  const justUsed = (grant: string, m: string): boolean => {
    const last = recent.get(grant);
    return last !== undefined && last.mark === m && o.now() >= last.at && o.now() - last.at < REUSE_GRACE_MS;
  };
  const usableClient = (id: string): OAuthClient | undefined => (removing.has(id) ? undefined : clients.get(id));
  const signedIn = (grant: string): boolean => [...refresh.values()].some((r) => r.grant === grant);

  const save = (): boolean => {
    const now = seconds();
    // thirty days unused: the whole sign-in is over
    for (const r of [...refresh.values()]) if (r.exp <= now) dropGrant(r.grant);
    for (const [id, g] of grants) if (g.exp <= now) dropGrant(id);
    try {
      const kept = [...clients.values()].filter((c) => !removing.has(c.id));
      const body = JSON.stringify({ v: 1, resource, clients: kept, grants: [...grants.values()], refresh: [...refresh.values()] }) + "\n";
      if (Buffer.byteLength(body) > MAX_BYTES) throw new Error("too large");
      (o.writePrivate ?? writePrivateFile)(dir, OAUTH_FILE, body, { fsyncDir: true });
      for (const id of removing) clients.delete(id);
      removing.clear();
      owed = false;
      return true;
    } catch {
      // once per failure: it is tried again every few seconds, on a disk that may be full
      if (!owed) o.log?.("oauth_write_failed");
      owed = true;
      return false;
    }
  };
  /** Issuing: nothing is given out that is not on disk. Taking away happens in memory first and stays. */
  const mustSave = (): void => { if (!save()) throw new Error("oauth store: write failed"); };

  const dropGrant = (id: string): void => {
    grants.delete(id);
    recent.delete(id);
    for (const [key, r] of refresh) if (r.grant === id) refresh.delete(key);
    for (const model of memory.values()) for (const [key, e] of model) if (e.payload.grantId === id) model.delete(key);
  };
  const dropWhere = (match: (g: Grant) => boolean): void => {
    for (const g of [...grants.values()]) if (match(g)) dropGrant(g.id);
  };

  const clientMetadata = (c: OAuthClient): Payload => ({
    client_id: c.id, redirect_uris: [c.redirect], application_type: c.redirect.startsWith("http:") ? "native" : "web",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    token_endpoint_auth_method: "none", id_token_signed_response_alg: "ES256",
  });

  /** oidc-provider's adapter interface, one instance per model name. */
  class Adapter {
    model: string;
    constructor(model: string) { this.model = model; }
    records(): Map<string, { payload: Payload; until: number }> {
      let m = memory.get(this.model);
      if (m === undefined) memory.set(this.model, m = new Map());
      return m;
    }
    async upsert(id: string, payload: Payload, expiresIn: number): Promise<void> {
      if (this.model === "Grant") {
        const scope = String(payload.resources?.[resource] ?? "");
        // consents that were never finished give way first, then the oldest sign-in
        const own = [...grants.values()].filter((g) => g.client === payload.clientId && g.id !== id)
          .sort((a, b) => Number(signedIn(a.id)) - Number(signedIn(b.id)) || a.iat - b.iat);
        for (const g of own.slice(0, Math.max(0, own.length - GRANTS_PER_CLIENT + 1))) dropGrant(g.id);
        grants.set(id, {
          id, client: payload.clientId, integration: payload.accountId,
          scopes: AGENT_API_SCOPES.filter((s) => scope.split(" ").includes(s)), iat: payload.iat, exp: payload.exp,
          used: grants.get(id)?.used ?? [],
        });
        mustSave();
      } else if (this.model === "RefreshToken") {
        if (!grants.has(payload.grantId)) throw new Error("oauth store: no grant");
        refresh.set(hash(id), {
          key: hash(id), grant: payload.grantId, iat: payload.iat,
          iiat: payload.iiat ?? payload.iat, exp: payload.exp, rotations: payload.rotations ?? 0,
        });
        mustSave();
      } else {
        const records = this.records();
        const { jti: _secret, ...rest } = payload;
        for (const [key, e] of records) if (e.until <= o.now()) records.delete(key);
        while (records.size >= MEMORY_MAX) records.delete(records.keys().next().value!);
        const kept = this.model === "AccessToken" ? expiresIn + EXPIRED_KEPT_S : expiresIn;
        records.set(hash(id), { payload: rest, until: o.now() + kept * 1000 });
      }
    }
    async find(id: string): Promise<Payload | undefined> {
      if (this.model === "Client") {
        const c = usableClient(id);
        return c === undefined ? undefined : clientMetadata(c);
      }
      if (this.model === "Grant") {
        const g = grants.get(id);
        return g === undefined ? undefined : {
          kind: "Grant", jti: id, accountId: g.integration, clientId: g.client, iat: g.iat, exp: g.exp,
          resources: { [resource]: g.scopes.join(" ") },
          // every sign-in gets a refresh token; a client that names this scope must not be asked again for it
          openid: { scope: "offline_access" },
        };
      }
      if (this.model === "RefreshToken") {
        let r = refresh.get(hash(id));
        // our clock too, not only the library's
        if (r !== undefined && r.exp <= seconds()) { dropGrant(r.grant); save(); r = undefined; }
        const m = mark(id);
        const g = r === undefined ? [...grants.values()].find((x) => x.used.includes(m)) : grants.get(r.grant);
        if (g === undefined) return undefined;
        if (r === undefined && justUsed(g.id, m)) notNow();
        const base = {
          kind: "RefreshToken", jti: id, accountId: g.integration, clientId: g.client, grantId: g.id,
          gty: "authorization_code", scope: g.scopes.join(" "), resource, expiresWithSession: false,
        };
        // a used one is shown as consumed, and the library then ends the sign-in
        return r === undefined ? { ...base, iat: g.iat, exp: g.exp, consumed: g.iat }
          : { ...base, iat: r.iat, iiat: r.iiat, exp: r.exp, rotations: r.rotations };
      }
      const e = this.records().get(hash(id));
      return e === undefined || e.until <= o.now() ? undefined : { ...e.payload, jti: id };
    }
    async findByUid(uid_: string): Promise<Payload | undefined> {
      for (const e of this.records().values()) if (e.payload.uid === uid_ && e.until > o.now()) return { ...e.payload };
      return undefined;
    }
    async findByUserCode(): Promise<undefined> { return undefined; }
    async consume(id: string): Promise<void> {
      if (this.model === "RefreshToken") {
        const r = refresh.get(hash(id));
        const g = r === undefined ? undefined : grants.get(r.grant);
        if (g === undefined) {
          // both parallel requests found it unused; the other one was quicker
          if ([...grants.keys()].some((grant) => justUsed(grant, mark(id)))) notNow();
          throw new Error("oauth store: no grant");
        }
        if (g.used.length >= USED_PER_GRANT_MAX) {
          dropGrant(g.id);
          save();
          throw new Error("oauth store: sign-in used up");
        }
        g.used.push(mark(id));
        recent.set(g.id, { mark: mark(id), at: o.now() });
        refresh.delete(hash(id));
        const all = (): number => [...grants.values()].reduce((n, x) => n + x.used.length, 0);
        while (all() > USED_MAX) dropGrant([...grants.values()].sort((a, b) => b.used.length - a.used.length)[0]!.id);
        mustSave();
      } else {
        const e = this.records().get(hash(id));
        if (e !== undefined) e.payload.consumed = seconds();
      }
    }
    async destroy(id: string): Promise<void> {
      if (this.model === "Grant") { dropGrant(id); save(); }
      else if (this.model === "RefreshToken") { refresh.delete(hash(id)); save(); }
      else this.records().delete(hash(id));
    }
    /** A replayed code or refresh token: the whole family goes, whichever model the library names. */
    async revokeByGrantId(grantId: string): Promise<void> {
      dropGrant(grantId);
      save();
    }
  }

  return {
    Adapter,
    /** Says which address the sign-ins are for now, and how to refuse one just used. Sign-ins for another
     *  address are dropped; false = that could not be written. */
    bind(to: string, reused: () => never): boolean {
      notNow = reused;
      if (resource === to) return true;
      resource = to;
      if (grants.size === 0) return true;
      grants.clear();
      refresh.clear();
      memory.clear();
      return save();
    },
    clients: (): OAuthClient[] => [...clients.values()],
    client: usableClient,
    hasGrant: (id: string): boolean => grants.has(id),
    /** Finished sign-ins of a client; `lastAt` in milliseconds. */
    signIns(client: string): { count: number; lastAt?: number } {
      const mine = [...grants.values()].filter((g) => g.client === client && signedIn(g.id));
      return mine.length === 0 ? { count: 0 } : { count: mine.length, lastAt: Math.max(...mine.map((g) => g.iat)) * 1000 };
    },
    owed: (): boolean => owed,
    /** Retries a write that failed. */
    flush: (): boolean => !owed || save(),
    addClient(c: OAuthClient): boolean {
      clients.set(c.id, c);
      if (save()) return true;
      clients.delete(c.id);
      return false;
    },
    // What is taken away is good for nothing at once; false = the file still has it, and asking again retries.
    removeClient(id: string): boolean {
      if (clients.has(id)) removing.add(id);
      else if (!owed) return true;
      dropWhere((g) => g.client === id);
      memory.get("Interaction")?.clear();
      return save();
    },
    /** For a revoked or deleted integration: its id is never used again, so its registrations go too. */
    revokeIntegration(integration: string): boolean {
      const theirs = [...clients.values()].filter((c) => c.integration === integration);
      if (theirs.length === 0 && !owed) return true;
      for (const c of theirs) removing.add(c.id);
      dropWhere((g) => g.integration === integration);
      return save();
    },
    revokeAll(): boolean {
      const none = grants.size === 0 && !owed;
      grants.clear();
      refresh.clear();
      memory.clear();
      recent.clear();
      return none || save();
    },
  };
}
export type OAuthStore = NonNullable<ReturnType<typeof createOAuthStore>>;
