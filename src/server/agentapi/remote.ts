// w114e39fb-m2: the remote parts of one Relay process (design 12.4, 12.5). `/mcp` and the sign-in server are
// loaded only while remote access is on. This is also where the one sign-in store of the process lives: every
// change goes through it, so that what was taken away is not written back.
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { AGENTS_CLIENTS_MAX, AGENTS_LABEL_MAX, isRemoteRedirect, type AgentsRemote } from "../../shared/agentui.ts";
import type { McpDeps, McpEndpoint } from "./mcp.ts";
import type { OAuthDeps, OAuthServer, RegisterAnswer } from "./oauth.ts";
import type { Limits } from "./limits.ts";
import { OAUTH_FILE, createOAuthStore, type OAuthStore } from "./oauthstore.ts";
import type { IntegrationsView } from "./store.ts";

/** "files": the sign-in file cannot be read, so nothing is made from it (the way out: delete it by hand).
 *  "write_failed": memory has the change, the file does not yet; it is tried again. */
export type Ended = "ok" | "files" | "write_failed";
export interface OwnerRemote {
  /** What the owner's page shows. */
  view(ints: IntegrationsView): AgentsRemote;
  /** Ends every sign-in: when access is taken away, and before anything gives it back. */
  endAll(): Promise<Ended>;
  /** For a revoked or deleted integration: its sign-ins and registered clients. */
  endIntegration(integration: string): Promise<Ended>;
  addClient(input: { integration: string; label: string; redirectUri: string }): Promise<RegisterAnswer | { readonly ok: false; readonly reason: "files" }>;
  removeClient(clientId: string): Promise<Ended>;
}
export interface AgentRemote extends OwnerRemote {
  /** For Turn on, which reads the settings anew: the sign-in file is read anew too, unless a write is owed. */
  reread(): Promise<void>;
  /** Brings the server in line with the settings; call after they change. */
  sync(): Promise<void>;
  /** True when the request was for `/mcp` or the sign-in server and has been answered. */
  route(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** Retries a write of the sign-in file that failed. */
  flush(): void;
  close(): Promise<void>;
}
export type RemoteDeps = Pick<OAuthDeps, "configDir" | "uid" | "now" | "store" | "loginFp" | "verifyLoginToken">
  & Pick<McpDeps, "service" | "download"> & {
    /** Whether this process has had the agent port: only then does it keep and write the file (A2, A39). */
    readonly held: () => boolean;
    readonly limits?: Limits;
    readonly log?: (event: string) => void;
  };

/** How long requests leave an unreadable file alone; the owner's own actions look at once. */
const UNREAD_RETRY_MS = 5_000;
const LABEL_BAD_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export function createRemote(d: RemoteDeps): AgentRemote {
  let loaded: { readonly origin: string; readonly server: OAuthServer; readonly mcp: McpEndpoint } | undefined;
  let one: OAuthStore | undefined;
  let broken = false;
  let failedAt: number | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const run = chain.then(fn);
    chain = run.catch(() => d.log?.("agent_remote_failed"));
    return run;
  };

  const wanted = (): string | undefined => {
    const ints = d.store().integrations();
    const name = ints?.on === true && ints.remote === true ? ints.listen.publicName : undefined;
    return name === undefined ? undefined : `https://${name}`;
  };
  const read = (): OAuthStore | undefined => createOAuthStore({
    configDir: d.configDir, now: d.now, ...(d.uid !== undefined ? { uid: d.uid } : {}), ...(d.log !== undefined ? { log: d.log } : {}),
  });
  /** Clients of assistants that are gone (a stop between the two writes) would keep their places for good. */
  function dropOrphans(store: OAuthStore): void {
    const ints = d.store().integrations();
    if (ints === undefined) return; // unknown is not gone
    const live = new Set(ints.integrations.filter((i) => i.revokedAt === null).map((i) => i.id));
    for (const c of store.clients()) if (!live.has(c.integration)) store.revokeIntegration(c.integration);
  }
  /** The process's one store; a file that cannot be read is tried again the next time. */
  function signIns(): OAuthStore | undefined {
    if (!d.held()) return undefined;
    if (one === undefined) {
      one = read();
      if (one !== undefined) dropOrphans(one);
    }
    return one;
  }

  async function load(): Promise<void> {
    const origin = wanted();
    if (origin === undefined || loaded?.origin === origin) return;
    if (loaded !== undefined) { await loaded.mcp.close(); loaded = undefined; }
    const [{ createOAuthServer }, { createMcpEndpoint }] = await Promise.all([import("./oauth.ts"), import("./mcp.ts")]);
    const store = signIns();
    const made = store === undefined ? undefined : await createOAuthServer({ ...d, origin, signIns: store });
    failedAt = made?.ok === true ? undefined : d.now();
    if (made === undefined) return;
    broken = !made.ok;
    // turned off or renamed while loading: the newer setting wins
    if (!made.ok || wanted() !== origin) return;
    const mcp = createMcpEndpoint({
      service: d.service, store: d.store, now: d.now, loginFp: d.loginFp, publicOrigin: () => origin, verify: made.server.verify,
      ...(d.download !== undefined ? { download: d.download } : {}), ...(d.limits !== undefined ? { limits: d.limits } : {}),
      ...(d.log !== undefined ? { log: d.log } : {}),
    });
    loaded = { origin, server: made.server, mcp };
  }

  /** One change to the file. */
  const change = (fn: (store: OAuthStore) => boolean): Promise<Ended> => serial(() => {
    const store = signIns();
    if (store !== undefined) return fn(store) ? "ok" : "write_failed";
    if (d.held()) return "files";
    return existsSync(join(d.configDir, OAUTH_FILE)) ? "write_failed" : "ok";
  });

  return {
    view(ints) {
      const name = ints.listen.publicName;
      // without the port: a look at the file, which is not kept
      const store = d.held() ? signIns() : read();
      const live = new Set(ints.integrations.filter((i) => i.revokedAt === null).map((i) => i.id));
      // the file may have been written by hand: the page's parser refuses the whole state over one bad row
      const clients = (store?.clients() ?? [])
        .filter((c) => live.has(c.integration) && c.label.length <= AGENTS_LABEL_MAX && !LABEL_BAD_RE.test(c.label)
          && !c.label.includes("hrat_") && isRemoteRedirect(c.redirect))
        .slice(0, AGENTS_CLIENTS_MAX)
        .map((c) => {
          const signed = store!.signIns(c.id);
          return {
            clientId: c.id, integration: c.integration, label: c.label, redirectUri: c.redirect, createdAt: c.createdAt,
            signIns: signed.count, ...(signed.lastAt !== undefined ? { lastSignInAt: signed.lastAt } : {}),
          };
        });
      const why = ints.remote && name === undefined ? "no_public_name" as const
        : store === undefined || (ints.remote && broken) ? "files" as const : undefined;
      return { on: ints.remote, ...(name !== undefined ? { url: `https://${name}/mcp` } : {}), ...(why !== undefined ? { why } : {}), clients };
    },
    endAll: () => change((s) => s.revokeAll()),
    endIntegration: (integration) => change((s) => s.revokeIntegration(integration)),
    addClient: (input) => serial(async () => {
      await load();
      return loaded === undefined ? { ok: false as const, reason: "files" as const } : loaded.server.registerClient(input);
    }),
    removeClient: (id) => change((s) => s.removeClient(id)),
    flush: () => { one?.flush(); },
    reread: () => serial(async () => {
      if (one?.owed() === true) return;
      // the server holds the old store: it goes with it
      await loaded?.mcp.close();
      loaded = undefined;
      one = undefined;
      failedAt = undefined;
    }),
    sync: () => serial(load),
    async route(req, res) {
      if (wanted() === undefined) return false;
      // a file that could not be used is not read again for every stranger's request
      if (failedAt !== undefined && d.now() >= failedAt && d.now() - failedAt < UNREAD_RETRY_MS) return false;
      await serial(load);
      if (loaded?.origin !== wanted()) return false;
      const path = (req.url ?? "").split("?")[0]!;
      const part = loaded?.mcp.handles(path) ? loaded.mcp : loaded?.server.handles(path) ? loaded.server : undefined;
      if (part === undefined) return false;
      await part.handle(req, res);
      return true;
    },
    close: async () => { await loaded?.mcp.close(); },
  };
}
