// w114e39fb-m2 stage B: remote access through the real runtime: the owner's switch and client registration,
// the router in front of the REST handler, and what each way of taking access away leaves behind.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as netServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IN_FLIGHT_CLIENT_MAX } from "../../shared/agentapi.ts";
import { parseAgentsServerMsg, type AgentsChangeAnswer, type AgentsStateMsg } from "../../shared/agentui.ts";
import { createWorkStore } from "../workstore.ts";
import {
  IID, LOGIN, LOGIN_FP, MCP_URI, ORIGIN, PUBLIC_HOST, REDIRECT, authorizeUrl, consent, listen, mcpStatus, mkRig, pkce, raw, refresh, sdkSignIn, signIn, type Rig,
} from "./remoterig.ts";
import { createAgentRuntime, type AgentRuntime } from "./runtime.ts";
import { OAUTH_FILE } from "./oauthstore.ts";
import { createRemote } from "./remote.ts";
import { INTEGRATIONS_FILE } from "./store.ts";

const BROWSER = "1a2b3c4d";
const runtimes: AgentRuntime[] = [];
after(async () => { for (const r of runtimes) await r.stop(); });

// a port the settings accept (below 32768)
const freePort = (): Promise<number> => new Promise((resolve) => {
  const port = 20000 + Math.floor(Math.random() * 10000);
  const s = netServer();
  s.once("error", () => resolve(freePort()));
  s.listen(port, "127.0.0.1", () => s.close(() => resolve(port)));
});

function runtime(rig: Rig, loginFp = LOGIN_FP): AgentRuntime {
  let calls = 0;
  const rt = createAgentRuntime({
    configDir: rig.cfgDir, dataDir: rig.dataDir, home: rig.home, uid: process.getuid?.() ?? 0,
    // a second apart for every few readings: the request rates are not what is tested here
    now: () => Date.now() + (calls += 40),
    hostSessions: () => rig.host, work: createWorkStore({ dir: join(rig.root, "work") }),
    tree: () => undefined, prompt: async () => {}, pausedSessions: () => new Set<string>(), paused: () => false,
    isContainer: () => false, projectDir: () => undefined, reviewers: () => undefined, workFacts: () => undefined,
    results: { assigns: () => undefined, lookup: () => undefined, workDir: "/nonexistent" },
    loginFp: () => loginFp, verifyLoginToken: (t) => t === LOGIN,
  });
  runtimes.push(rt);
  return rt;
}
async function world(o: { remote?: boolean } = {}) {
  const port = await freePort();
  const rig = mkRig({ now: Date.now(), remote: o.remote ?? false, port });
  const rt = runtime(rig);
  await rt.start();
  assert.equal(rt.ready(), true);
  return { port, rig, rt };
}
const change = (rt: AgentRuntime, c: unknown, loginToken = LOGIN): Promise<AgentsChangeAnswer> =>
  rt.change(JSON.stringify({ loginToken, change: c }), BROWSER);
let op = 0;
const send = async (rt: AgentRuntime, t: string, more: Record<string, unknown> = {}): Promise<true | string> => {
  const r = await rt.message({ t, op: (++op).toString(16).padStart(16, "0"), ...more } as never, BROWSER);
  assert.equal(r.t, "agents.result");
  const result = r as { ok: boolean; code?: string };
  return result.ok ? true : result.code!;
};
/** The state as the browser gets it: through the contract's own parser. */
const state = (rt: AgentRuntime): AgentsStateMsg => {
  const s = rt.state();
  assert.deepEqual(parseAgentsServerMsg(JSON.stringify(s)), s);
  return s;
};
const rev = (rt: AgentRuntime): number => state(rt).integrations.find((i) => i.id === IID)!.rev;
const register = async (rt: AgentRuntime, more: Record<string, unknown> = {}): Promise<string> => {
  const r = await change(rt, { kind: "client_add", integration: IID, rev: rev(rt), label: "My laptop", redirectUri: REDIRECT, ...more });
  assert.equal(r.ok, true, JSON.stringify(r));
  const { clientId, integration } = r as { clientId: string; integration: string };
  assert.equal(integration, IID);
  return clientId;
};
const metadata = async (port: number): Promise<number> => (await raw(port, "GET", "/.well-known/oauth-authorization-server")).status;
/** Turned on, one client, signed in. */
async function signedIn() {
  const w = await world({ remote: true });
  const clientId = await register(w.rt);
  const grant = await signIn(w, clientId);
  assert.equal(await mcpStatus(w, grant.access), 200);
  return { ...w, ...grant };
}
const dead = async (w: Awaited<ReturnType<typeof signedIn>>, what: string): Promise<void> => {
  assert.notEqual(await mcpStatus(w, w.access), 200, `${what}: the access token works`);
  const again = await refresh(w, w.clientId, w.refresh);
  assert.ok(again.status === 400 || again.status === 401, `${what}: the refresh token works (${again.status})`);
};

test("[w114e39fb-m2] runtime: off by default there is nothing; the owner turns it on, registers, and a client signs in", async () => {
  const w = await world();
  assert.equal(await metadata(w.port), 404);
  assert.equal((await raw(w.port, "POST", "/mcp", {}, "{}")).status, 404);
  assert.deepEqual(state(w.rt).remote, { on: false, url: MCP_URI, clients: [] });
  assert.deepEqual(await change(w.rt, { kind: "client_add", integration: IID, rev: rev(w.rt), label: "x", redirectUri: REDIRECT }),
    { ok: false, reason: "off" });
  assert.equal(existsSync(join(w.rig.cfgDir, OAUTH_FILE)), false);

  assert.deepEqual(await change(w.rt, { kind: "remote_on" }, "wrong"), { ok: false, reason: "bad_token" });
  assert.equal(state(w.rt).remote!.on, false);
  assert.deepEqual(await change(w.rt, { kind: "remote_on" }), { ok: true });
  assert.deepEqual(state(w.rt).remote, { on: true, url: MCP_URI, clients: [] });
  assert.equal(await metadata(w.port), 200);

  assert.deepEqual(await change(w.rt, { kind: "client_add", integration: IID, rev: rev(w.rt) + 1, label: "x", redirectUri: REDIRECT }),
    { ok: false, reason: "changed" });
  assert.deepEqual(await change(w.rt, { kind: "client_add", integration: `int_${"z".repeat(22)}`, rev: 1, label: "x", redirectUri: REDIRECT }),
    { ok: false, reason: "not_found" });
  const clientId = await register(w.rt);
  const [shown] = state(w.rt).remote!.clients;
  assert.deepEqual({ ...shown, createdAt: 0 }, { clientId, integration: IID, label: "My laptop", redirectUri: REDIRECT, createdAt: 0, signIns: 0 });

  const { access } = await signIn(w, clientId);
  assert.equal(await mcpStatus(w, access), 200);
  // the local REST API stays as it was
  const rest = await raw(w.port, "GET", "/api/v1/sessions", { host: `127.0.0.1:${w.port}`, "x-forwarded-proto": null, authorization: `Bearer ${w.rig.restToken}` });
  assert.equal(rest.status, 200, rest.body);
  assert.ok(state(w.rt).audit.some((a) => a.event === "remote_changed" && a.fields.action === "remoteSwitch" && a.fields.state === "on"));
  assert.ok(state(w.rt).audit.some((a) => a.event === "remote_changed" && a.fields.action === "registerOAuthClient" && a.fields.integration === IID));
});

test("[w114e39fb-m2] runtime: a restart keeps the sign-in", async () => {
  const w = await signedIn();
  await w.rt.stop();
  const again = runtime(w.rig);
  await again.start();
  const next = await refresh(w, w.clientId, w.refresh);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(await mcpStatus(w, next.body.access_token), 200);
});

test("[w114e39fb-m2] runtime: remote off ends every sign-in for good and keeps the clients", async () => {
  const w = await signedIn();
  assert.equal(await send(w.rt, "agents.remote_off"), true);
  assert.equal(await metadata(w.port), 404);
  assert.equal((await raw(w.port, "POST", "/mcp", { authorization: `Bearer ${w.access}` }, "{}")).status, 404);
  assert.equal(state(w.rt).remote!.on, false);
  assert.equal(state(w.rt).remote!.clients.length, 1);
  assert.equal(await send(w.rt, "agents.remote_off"), true);
  assert.deepEqual(await change(w.rt, { kind: "remote_on" }), { ok: true });
  await dead(w, "after off and on");
  assert.ok(state(w.rt).audit.some((a) => a.event === "remote_changed" && a.fields.state === "off"));
});

test("[w114e39fb-m2] runtime: Integrations off and on again ends every sign-in", async () => {
  const w = await signedIn();
  assert.equal(await send(w.rt, "agents.off"), true);
  assert.deepEqual(await change(w.rt, { kind: "on" }), { ok: true });
  assert.equal(state(w.rt).remote!.on, true);
  await dead(w, "after Integrations off and on");
  assert.equal(await metadata(w.port), 200);
});

test("[w114e39fb-m2] runtime: another public name ends every sign-in, also when the old name comes back", async () => {
  const w = await signedIn();
  assert.deepEqual(await change(w.rt, { kind: "listen", port: w.port, publicName: "other.example", proxies: [] }), { ok: true });
  assert.equal(state(w.rt).remote!.url, "https://other.example/mcp");
  const other = await raw(w.port, "GET", "/.well-known/oauth-authorization-server", { host: "other.example" });
  assert.equal(JSON.parse(other.body).issuer, "https://other.example");
  assert.deepEqual(await change(w.rt, { kind: "listen", port: w.port, publicName: "relay.example", proxies: [] }), { ok: true });
  assert.equal(await metadata(w.port), 200);
  await dead(w, "after a name change");
  assert.deepEqual(await change(w.rt, { kind: "listen", port: w.port, proxies: [] }), { ok: true });
  assert.deepEqual(state(w.rt).remote, { on: true, why: "no_public_name", clients: state(w.rt).remote!.clients });
});

test("[w114e39fb-m2] runtime: removing the client or the assistant takes its sign-in and its registration", async () => {
  for (const how of ["agents.client_remove", "agents.revoke"] as const) {
    const w = await signedIn();
    assert.equal(await send(w.rt, how, how === "agents.revoke" ? { integration: IID } : { client: w.clientId }), true);
    assert.deepEqual(state(w.rt).remote!.clients, [], how);
    await dead(w, how);
    if (how === "agents.revoke") continue;
    assert.equal(await send(w.rt, how, { client: w.clientId }), true);
    assert.ok(state(w.rt).audit.some((a) => a.fields.action === "removeOAuthClient" && a.fields.integration === IID));
  }
});

test("[w114e39fb-m2] runtime: remote on needs a public name and a sign-in file that can be read", async () => {
  const w = await world();
  assert.deepEqual(await change(w.rt, { kind: "listen", port: w.port, proxies: [] }), { ok: true });
  assert.deepEqual(await change(w.rt, { kind: "remote_on" }), { ok: false, reason: "no_public_name" });
  assert.deepEqual(await change(w.rt, { kind: "listen", port: w.port, publicName: "relay.example", proxies: [] }), { ok: true });
  await w.rt.stop();
  const file = join(w.rig.cfgDir, OAUTH_FILE);
  writeFileSync(file, "{", { mode: 0o600 });
  chmodSync(file, 0o600);
  const again = runtime(w.rig);
  await again.start();
  assert.deepEqual(await change(again, { kind: "remote_on" }), { ok: false, reason: "files" });
  assert.equal(state(again).remote!.on, false);
});

test("[w114e39fb-m2] runtime: a broken sign-in file is shown, and Integrations on again leaves remote off", async () => {
  const port = await freePort();
  const rig = mkRig({ now: Date.now(), remote: true, port });
  writeFileSync(join(rig.cfgDir, OAUTH_FILE), "{", { mode: 0o600 });
  const rt = runtime(rig);
  await rt.start();
  assert.deepEqual(state(rt).remote, { on: true, url: MCP_URI, why: "files", clients: [] });
  assert.equal(await metadata(port), 404);
  assert.equal(await send(rt, "agents.off"), "write_failed");
  assert.equal(state(rt).on, false);
  assert.deepEqual(await change(rt, { kind: "on" }), { ok: true });
  assert.equal(state(rt).remote!.on, false);
  assert.ok(ORIGIN);
});

test("[w114e39fb-m2] runtime: turning on ends sign-ins that turning off did not (a failed write, a changed file)", async () => {
  for (const flag of ["on", "remote"] as const) {
    const w = await signedIn();
    await w.rt.stop();
    const file = join(w.rig.cfgDir, INTEGRATIONS_FILE);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), [flag]: false }) + "\n");
    const again = runtime(w.rig);
    await again.start();
    assert.deepEqual(await change(again, { kind: flag === "on" ? "on" : "remote_on" }), { ok: true }, flag);
    await dead(w, flag);
  }
});

// --- [w114e39fb-b12] review findings ----------------------------------------------------------------
const stateClient = (w: { rt: AgentRuntime }) => state(w.rt).remote!.clients[0]!;

test("[w114e39fb-b12] runtime: the page shows sign-ins and remote use", async () => {
  const w = await world({ remote: true });
  const clientId = await register(w.rt);
  assert.equal(stateClient(w).signIns, 0);
  assert.equal(stateClient(w).lastSignInAt, undefined);
  const { access } = await signIn(w, clientId);
  assert.equal(stateClient(w).signIns, 1);
  assert.ok(stateClient(w).lastSignInAt! > 0);
  assert.equal(await mcpStatus(w, access), 200);
  assert.equal(state(w.rt).integrations.find((i) => i.id === IID)!.lastUse?.peer, "proxy");
  assert.ok(state(w.rt).audit.some((a) => a.fields.action === "sign_in" && a.fields.state === "granted"));
});

test("[w114e39fb-b12] runtime: a removal that cannot be saved answers write_failed and can be pressed again", async () => {
  const w = await signedIn();
  chmodSync(w.rig.cfgDir, 0o500);
  try {
    assert.equal(await send(w.rt, "agents.client_remove", { client: w.clientId }), "write_failed");
    assert.equal(state(w.rt).remote!.clients.length, 1);
    await dead(w, "while the removal is owed");
  } finally { chmodSync(w.rig.cfgDir, 0o700); }
  assert.equal(await send(w.rt, "agents.client_remove", { client: w.clientId }), true);
  assert.deepEqual(state(w.rt).remote!.clients, []);
});

test("[w114e39fb-b12] runtime: off with an unreadable sign-in file says so; removing the file is the way out", async () => {
  const before = await signedIn();
  await before.rt.stop();
  // while running, memory decides; a damaged file is met at the next start
  const file = join(before.rig.cfgDir, OAUTH_FILE);
  writeFileSync(file, "{");
  const w = { ...before, rt: runtime(before.rig) };
  await w.rt.start();
  assert.equal(state(w.rt).remote!.why, "files");
  assert.equal(await send(w.rt, "agents.off"), "write_failed");
  assert.equal(state(w.rt).on, false);
  assert.equal(state(w.rt).remote!.why, "files");
  assert.deepEqual(await change(w.rt, { kind: "on" }), { ok: true });
  assert.equal(state(w.rt).remote!.on, false);
  assert.deepEqual(await change(w.rt, { kind: "remote_on" }), { ok: false, reason: "files" });
  rmSync(file);
  assert.deepEqual(await change(w.rt, { kind: "remote_on" }), { ok: true });
  assert.equal(state(w.rt).remote!.why, undefined);
  await register(w.rt);
  assert.equal(await metadata(w.port), 200);
  // and a damaged file does not block revoking the assistant
  await w.rt.stop();
  writeFileSync(file, "{");
  const again = runtime(w.rig);
  await again.start();
  assert.equal(await send(again, "agents.revoke", { integration: IID }), true);
});

test("[w114e39fb-b12] runtime: a long sign-in address passes the real listener", async () => {
  const w = await world({ remote: true });
  const redirectUri = `https://app.example/${"a".repeat(490)}`;
  const clientId = await register(w.rt, { redirectUri });
  const back = await consent(w, authorizeUrl(clientId, pkce().challenge, { redirect_uri: redirectUri, state: "s".repeat(512) }));
  assert.ok(back.searchParams.get("code"), back.href);
});

test("[w114e39fb-b12] runtime: an owed removal is written by the next tick", async () => {
  const w = await signedIn();
  chmodSync(w.rig.cfgDir, 0o500);
  try { assert.equal(await send(w.rt, "agents.client_remove", { client: w.clientId }), "write_failed"); }
  finally { chmodSync(w.rig.cfgDir, 0o700); }
  // the owner's trace does not wait for the write
  assert.ok(state(w.rt).audit.some((a) => a.fields.action === "removeOAuthClient" && a.fields.reason === "unsaved"));
  w.rt.tick();
  assert.deepEqual(state(w.rt).remote!.clients, []);
  assert.equal(readFileSync(join(w.rig.cfgDir, OAUTH_FILE), "utf8").includes(w.clientId), false);
});

test("[w114e39fb-b12] remote: a process without the agent port does not write the sign-in file", async () => {
  const w = await signedIn();
  const file = join(w.rig.cfgDir, OAUTH_FILE);
  const before = readFileSync(file, "utf8");
  const other = createRemote({
    configDir: w.rig.cfgDir, now: Date.now, held: () => false, store: () => w.rig.store, loginFp: () => LOGIN_FP,
    verifyLoginToken: () => false, service: w.rig.service,
  });
  assert.equal(await other.endAll(), "write_failed");
  assert.equal(await other.removeClient(w.clientId), "write_failed");
  assert.equal(readFileSync(file, "utf8"), before);
});

// --- [w114e39fb-b14] the second review round ---------------------------------------------------------
const NEW_FP = "b".repeat(64);
const signInFile = (w: { rig: Rig }): string => join(w.rig.cfgDir, OAUTH_FILE);
const onDisk = (w: { rig: Rig }) => JSON.parse(readFileSync(signInFile(w), "utf8"));

test("[w114e39fb-b14] runtime: a changed login token pauses remote clients; Continue signs them out and keeps them", async () => {
  const w = await signedIn();
  await w.rt.stop();
  const again = runtime(w.rig, NEW_FP);
  await again.start();
  assert.equal(state(again).paused, "login_changed");
  const paused = await refresh(w, w.clientId, w.refresh);
  assert.equal(paused.status, 503, JSON.stringify(paused.body));
  assert.equal(paused.body.error, "temporarily_unavailable");
  assert.equal(await metadata(w.port), 503);
  // the sign-ins cannot be ended in the file: nothing continues
  const saved = readFileSync(signInFile(w));
  rmSync(signInFile(w));
  mkdirSync(signInFile(w));
  assert.deepEqual(await change(again, { kind: "continue" }), { ok: false, reason: "write_failed" });
  assert.equal(state(again).paused, "login_changed");
  rmSync(signInFile(w), { recursive: true });
  writeFileSync(signInFile(w), saved, { mode: 0o600 });
  assert.deepEqual(await change(again, { kind: "continue" }), { ok: true });
  assert.equal((await refresh(w, w.clientId, w.refresh)).body.error, "invalid_grant");
  assert.deepEqual(state(again).remote!.clients.map((c) => [c.clientId, c.signIns]), [[w.clientId, 0]]);
  assert.equal(await mcpStatus(w, (await signIn(w, w.clientId)).access), 200);
});

test("[w114e39fb-b14] runtime: Continue with an unreadable sign-in file leaves remote off", async () => {
  const w = await signedIn();
  await w.rt.stop();
  writeFileSync(signInFile(w), "{");
  const again = runtime(w.rig, NEW_FP);
  await again.start();
  assert.deepEqual(await change(again, { kind: "continue" }), { ok: true });
  assert.equal(state(again).remote!.on, false);
});

test("[w114e39fb-b14] runtime: /mcp and REST count on the same limits", async () => {
  const w = await signedIn();
  // requests to /mcp that never send their body stay in flight
  const held = Array.from({ length: IN_FLIGHT_CLIENT_MAX }, () => {
    const req = httpRequest({
      host: "127.0.0.1", port: w.port, method: "POST", path: "/mcp", agent: false,
      headers: {
        host: "relay.example", "x-forwarded-proto": "https", authorization: `Bearer ${w.access}`,
        "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": "10",
      },
    });
    req.on("error", () => {});
    req.flushHeaders();
    return req;
  });
  try {
    await delay(300);
    const got = await raw(w.port, "GET", "/api/v1/sessions", { host: `127.0.0.1:${w.port}`, "x-forwarded-proto": null, authorization: `Bearer ${w.rig.restToken}` });
    assert.equal(got.status, 429, got.body);
  } finally { for (const req of held) req.destroy(); }
});

test("[w114e39fb-b14] runtime: the SDK client signs in, calls and refreshes through the real listener", async () => {
  const w = await world({ remote: true });
  const host = await sdkSignIn(w, await register(w.rt));
  const call = () => host.client.callTool({ name: "relay_list_sessions", arguments: {} });
  assert.notEqual((await call()).isError, true);
  host.spoilAccess();
  assert.notEqual((await call()).isError, true);
  assert.equal(host.redirects(), 1);
  await host.client.close();
});

test("[w114e39fb-b14] runtime: clients of an assistant that is gone give their places back", async () => {
  const w = await signedIn();
  await w.rt.stop();
  const data = onDisk(w);
  data.clients.push({ id: `cli_${"x".repeat(22)}`, integration: `int_${"z".repeat(22)}`, label: "gone", redirect: REDIRECT, createdAt: 1 });
  writeFileSync(signInFile(w), JSON.stringify(data) + "\n");
  const again = runtime(w.rig);
  await again.start();
  state(again);
  assert.deepEqual(onDisk(w).clients.map((c: { integration: string }) => c.integration), [IID]);
});

test("[w114e39fb-b14] runtime: Turn on reads the sign-in file again", async () => {
  const w = await signedIn();
  assert.equal(await send(w.rt, "agents.off"), true);
  // as another process on the same folder would leave it
  writeFileSync(signInFile(w), JSON.stringify({ ...onDisk(w), clients: [], grants: [], refresh: [] }) + "\n");
  assert.deepEqual(await change(w.rt, { kind: "on" }), { ok: true });
  assert.deepEqual(state(w.rt).remote!.clients, []);
  const clientId = await register(w.rt);
  assert.equal(await mcpStatus(w, (await signIn(w, clientId)).access), 200);
  assert.deepEqual(onDisk(w).clients.map((c: { id: string }) => c.id), [clientId]);
});

test("[w114e39fb-b14] remote: an unreadable sign-in file is not read again for every request", async () => {
  const rig = mkRig({ now: Date.now(), remote: true });
  const file = join(rig.cfgDir, OAUTH_FILE);
  writeFileSync(file, "{", { mode: 0o600 });
  chmodSync(file, 0o600);
  let now = Date.now();
  const remote = createRemote({
    configDir: rig.cfgDir, now: () => now, held: () => true, store: () => rig.store, loginFp: () => LOGIN_FP,
    verifyLoginToken: () => false, service: rig.service,
  });
  const port = await listen((req, res) => void remote.route(req, res).then((taken) => { if (!taken) { res.writeHead(404); res.end(); } }));
  assert.equal(await metadata(port), 404);
  rmSync(file);
  assert.equal(await metadata(port), 404);
  now += 6_000;
  assert.equal(await metadata(port), 200);
  await remote.close();
});

// --- [w114e39fb-b15] a settings file changed outside Relay is never loaded while Relay runs ---------
const restStatus = async (w: { rig: Rig }, port: number): Promise<number> => (await raw(port, "GET", "/api/v1/sessions", {
  host: `127.0.0.1:${port}`, "x-forwarded-proto": null, authorization: `Bearer ${w.rig.restToken}`,
})).status;
const settingsFile = (w: { rig: Rig }): string => join(w.rig.cfgDir, INTEGRATIONS_FILE);
/** A revoked assistant whose older settings file (not revoked, still on) somebody can put back. */
async function revokedWithOldCopy() {
  const w = await world();
  assert.equal(await restStatus(w, w.port), 200);
  const old = readFileSync(settingsFile(w));
  assert.equal(await send(w.rt, "agents.revoke", { integration: IID }), true);
  assert.equal(await restStatus(w, w.port), 401);
  return { ...w, old };
}
const stillRevoked = async (w: Awaited<ReturnType<typeof revokedWithOldCopy>>, port: number): Promise<void> => {
  assert.equal(await restStatus(w, port), 401);
  assert.equal(state(w.rt).notice, "foreign_change");
  const file = JSON.parse(readFileSync(settingsFile(w), "utf8")) as { integrations: { id: string; revokedAt: number | null }[] };
  assert.notEqual(file.integrations.find((i) => i.id === IID)!.revokedAt, null);
};

test("[w114e39fb-b15] runtime: saving another port does not load an old settings file put back", async () => {
  const w = await revokedWithOldCopy();
  writeFileSync(settingsFile(w), w.old, { mode: 0o600 });
  const port = await freePort();
  assert.deepEqual(await change(w.rt, { kind: "listen", port, publicName: PUBLIC_HOST, proxies: [] }), { ok: true });
  await stillRevoked(w, port);
});

test("[w114e39fb-b15] runtime: Turn on does not load an old settings file put back while off", async () => {
  const w = await revokedWithOldCopy();
  assert.equal(await send(w.rt, "agents.off"), true);
  writeFileSync(settingsFile(w), w.old, { mode: 0o600 });
  assert.deepEqual(await change(w.rt, { kind: "on" }), { ok: true });
  await stillRevoked(w, w.port);
});

test("[w114e39fb-b15] runtime: a settings file damaged outside Relay is put right when another port is saved", async () => {
  const w = await revokedWithOldCopy();
  writeFileSync(settingsFile(w), "{", { mode: 0o600 }); // the listener reads the file before it loads the store
  const port = await freePort();
  assert.deepEqual(await change(w.rt, { kind: "listen", port, publicName: PUBLIC_HOST, proxies: [] }), { ok: true });
  await stillRevoked(w, port);
});
