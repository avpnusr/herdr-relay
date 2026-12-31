// w114e39fb-m1 test rig: the real REST handler, service, store and listener on 127.0.0.1 with
// synthetic data in a temp dir, and the real SDK client talking to the adapter over stdio.
import { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { tmpDir } from "../../src/server/testtmp.ts";
import { queueDir } from "../../src/server/queuefile.ts";
import type { CliSession } from "../../src/server/herdr/cli.ts";
import { AGENT_API_SCOPES } from "../../src/shared/agentapi.ts";
import { dirIdentity } from "../../src/server/agentapi/identity.ts";
import { INTEGRATIONS_FILE, createAgentStore, type IntegrationsFile } from "../../src/server/agentapi/store.ts";
import { issueToken } from "../../src/server/agentapi/tokens.ts";
import { createAgentService } from "../../src/server/agentapi/service.ts";
import { createRestHandler, type RestDownload } from "../../src/server/agentapi/rest.ts";
import { startAgentListener } from "../../src/server/agentapi/listener.ts";

export const SID = `ses_${"shop".padEnd(22, "A")}`;
export const ADAPTER = join(import.meta.dirname, "relay-mcp.ts");

const closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* gone */ } } });

export const privateDir = (prefix: string): string => {
  const d = realpathSync(tmpDir(prefix));
  chmodSync(d, 0o700);
  return d;
};
const putFile = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};

/** A plain HTTP server on 127.0.0.1 (the contract fake and the "must not be reached" servers). */
export async function fakeServer(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<{ url: string; port: number; hits: IncomingMessage[] }> {
  const hits: IncomingMessage[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  closers.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, port, hits };
}

const freeListenerPort = async (): Promise<number> => {
  for (let i = 0; i < 200; i++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const s = createServer();
    const ok = await new Promise<boolean>((r) => { s.once("error", () => r(false)); s.listen(port, "127.0.0.1", () => r(true)); });
    if (ok) { await new Promise<void>((r) => s.close(() => r())); return port; }
  }
  throw new Error("no free port");
};

/** The real API with one session, one integration and no work yet. */
export async function realRelay(o: { download?: RestDownload } = {}): Promise<{ url: string; token: string; requests: () => number }> {
  const root = privateDir("w114-m1-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const herdrDir = join(root, "herdr", "shop");
  for (const d of [home, proj, join(proj, ".herdr-team"), join(root, "herdr"), herdrDir]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  const teams = join(dirname(queueDir(home)), "teams");
  mkdirSync(teams, { recursive: true, mode: 0o700 });
  chmodSync(dirname(queueDir(home)), 0o700);
  chmodSync(teams, 0o700);
  putFile(join(teams, "shop", "record.json"), JSON.stringify({
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
    members: [{
      key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
      prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
    }],
    former: [], history: [],
  }));
  const id = dirIdentity(herdrDir);
  assert.ok(id.ok);
  const host: CliSession[] = [{ name: "shop", running: true, directory: herdrDir, socket: "sock", default: false }];
  const cfg = privateDir("w114-m1-cfg-");
  const data = privateDir("w114-m1-data-");
  let clock = Date.now();
  const issued = issueToken({ now: clock, ttlDays: 30 });
  const port = await freeListenerPort();
  const loginFp = "a".repeat(64);
  const file: IntegrationsFile = {
    v: 1, on: true, remote: false, loginFp, listen: { port, proxies: [] },
    sessions: [{ sid: SID, name: "shop", dir: proj, ino: id.value.ino, birthNs: id.value.birthNs, endedAt: null }],
    integrations: [{
      id: `int_${"C".repeat(22)}`, label: "My assistant", createdAt: clock, expiresAt: clock + 30 * 86_400_000,
      revokedAt: null, rev: 1, credentials: [issued.credential],
      grants: [{ sid: SID, scopes: [...AGENT_API_SCOPES], at: clock }], limits: { open: 3, perDay: 20 },
    }],
  };
  putFile(join(cfg, INTEGRATIONS_FILE), JSON.stringify(file) + "\n");
  // Every look at the clock is 1.1 s later, so the 5-per-second limit never gets in the way.
  const now = (): number => (clock += 1_100);
  const store = createAgentStore({ configDir: cfg, dataDir: data, now });
  assert.equal(store.offReason(), undefined);
  const service = createAgentService({
    store, now, loginFp: () => loginFp, home, uid: process.getuid?.() ?? 0,
    sessions: () => host, eligible: () => "ready", work: () => ({}),
  });
  let requests = 0;
  const rest = createRestHandler({ service, store, now, loginFp: () => loginFp, ...(o.download !== undefined ? { download: o.download } : {}) });
  const started = await startAgentListener({
    configDir: cfg, uid: process.getuid?.() ?? 0, isWireGuard: () => false, log: () => {},
    handler: (req, res) => { requests++; rest(req, res); },
  });
  assert.ok(started.ok, JSON.stringify(started));
  closers.push(() => started.close());
  return { url: `http://127.0.0.1:${port}`, token: issued.token, requests: () => requests };
}

export interface Adapter { readonly client: Client; readonly stderr: () => string }

export async function adapter(env: Record<string, string>, o: { modern?: boolean; script?: string; cwd?: string; nodeArgs?: readonly string[] } = {}): Promise<Adapter> {
  const cwd = o.cwd ?? privateDir("w114-m1-cwd-");
  const transport = new StdioClientTransport({
    command: process.execPath, args: [...(o.nodeArgs ?? []), o.script ?? ADAPTER], cwd, stderr: "pipe",
    env: { PATH: "/usr/bin:/bin", HOME: cwd, ...env },
  });
  let stderr = "";
  transport.stderr?.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
  const client = new Client({ name: "rig", version: "1" }, o.modern === true ? { versionNegotiation: { mode: "auto" } } : {});
  closers.push(() => client.close());
  await client.connect(transport);
  return { client, stderr: () => stderr };
}

export interface ToolAnswer {
  readonly isError: boolean;
  readonly s: Record<string, any>;
  readonly content: readonly { type: string; text?: string; data?: string; mimeType?: string }[];
  readonly raw: string;
  readonly structured: boolean;
}
export async function tool(a: Adapter, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const r = await a.client.callTool({ name, arguments: args });
  return {
    isError: r.isError === true,
    s: (r.structuredContent ?? {}) as Record<string, any>,
    content: r.content as ToolAnswer["content"],
    raw: JSON.stringify(r),
    structured: r.structuredContent !== undefined,
  };
}
