import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { parseRoute } from "./route.ts";
import { createPushClient, detectEnv, fieldsOf, openHashOf, pushUiState, urlBase64ToBytes, type PushDeps, type PushEnv, type PushReg, type PushSub, type PushUi } from "./pushstore.ts";

const base: PushEnv = { ios: false, standalone: false, supported: true, permission: "default", serverAvailable: true, localEndpoint: undefined, serverSubscribed: false, failed: false };
const ui = (o: Partial<PushEnv>): PushUi => pushUiState({ ...base, ...o });

test("pushUiState: the order of the states", () => {
  assert.equal(ui({}), "off");
  assert.equal(ui({ ios: true, standalone: false, supported: false }), "needs-install"); // beats unsupported
  assert.equal(ui({ ios: true, standalone: true, supported: false }), "unsupported");
  assert.equal(ui({ supported: false, serverAvailable: false }), "unsupported"); // beats unavailable
  assert.equal(ui({ serverAvailable: false, permission: "denied" }), "unavailable"); // beats denied
  assert.equal(ui({ permission: "denied", failed: true }), "denied"); // beats error
  assert.equal(ui({ failed: true }), "error");
  assert.equal(ui({ failed: true, localEndpoint: "e", serverSubscribed: true }), "error"); // beats on
  assert.equal(ui({ serverAvailable: undefined }), "off"); // the server has not answered yet
  assert.equal(ui({ localEndpoint: "e", serverSubscribed: false }), "off");
  assert.equal(ui({ localEndpoint: "e", serverSubscribed: true }), "on");
  assert.equal(ui({ localEndpoint: undefined, serverSubscribed: true }), "off");
});

const win = (ua: string, o: { platform?: string; touch?: number; standalone?: boolean; mq?: boolean } = {}) => ({
  navigator: { userAgent: ua, platform: o.platform ?? "", maxTouchPoints: o.touch ?? 0, ...(o.standalone !== undefined ? { standalone: o.standalone } : {}) },
  matchMedia: (q: string) => ({ matches: q === "(display-mode: standalone)" && o.mq === true }),
});

test("detectEnv: iPhone, iPadOS desktop UA, Android, standalone", () => {
  assert.deepEqual(detectEnv(win("Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X)")), { ios: true, standalone: false });
  assert.deepEqual(detectEnv(win("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")), { ios: true, standalone: false });
  assert.deepEqual(detectEnv(win("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", { platform: "MacIntel", touch: 5 })), { ios: true, standalone: false });
  assert.deepEqual(detectEnv(win("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", { platform: "MacIntel", touch: 0 })), { ios: false, standalone: false });
  assert.deepEqual(detectEnv(win("Mozilla/5.0 (Linux; Android 14; Pixel 8)")), { ios: false, standalone: false });
  assert.equal(detectEnv(win("iPhone", { standalone: true })).standalone, true);
  assert.equal(detectEnv(win("iPhone", { standalone: false })).standalone, false);
  assert.equal(detectEnv(win("Android", { mq: true })).standalone, true);
});

test("urlBase64ToBytes: a 65-byte key round-trips, - and _ are handled", () => {
  const key = Uint8Array.from({ length: 65 }, (_, i) => (i * 37 + 250) % 256); // includes bytes that encode to - and _
  const b64u = Buffer.from(key).toString("base64url");
  assert.ok(/[-_]/.test(b64u), "the sample exercises - or _");
  assert.deepEqual([...urlBase64ToBytes(b64u)], [...key]);
  assert.equal(urlBase64ToBytes(b64u).length, 65);
});

test("fieldsOf: valid, missing keys -> undefined", () => {
  const sub = (j: unknown) => ({ toJSON: () => j });
  assert.deepEqual(fieldsOf(sub({ endpoint: "https://e", keys: { p256dh: "p", auth: "a" } })), { endpoint: "https://e", p256dh: "p", auth: "a" });
  assert.equal(fieldsOf(sub({ endpoint: "https://e", keys: { p256dh: "p" } })), undefined);
  assert.equal(fieldsOf(sub({ endpoint: "https://e" })), undefined);
  assert.equal(fieldsOf(sub({ keys: { p256dh: "p", auth: "a" } })), undefined);
  assert.equal(fieldsOf(sub({ endpoint: "", keys: { p256dh: "p", auth: "a" } })), undefined);
  assert.equal(fieldsOf(sub(null)), undefined);
});

test("openHashOf: only a hw-open message with a tab or session route", () => {
  const h = "#/s/webui-test-1/t/w1%3At1";
  assert.equal(openHashOf({ type: "hw-open", hash: h }), h);
  assert.equal(openHashOf({ type: "hw-open", hash: "#/s/webui-test-1" }), "#/s/webui-test-1");
  for (const bad of [
    { type: "other", hash: h }, { hash: h }, { type: "hw-open" }, { type: "hw-open", hash: 5 },
    { type: "hw-open", hash: "#/" }, { type: "hw-open", hash: "#/s/..%2Fx" }, { type: "hw-open", hash: "javascript:alert(1)" },
    { type: "hw-open", hash: "#/s/webui-test-1/t/" + "w".repeat(200) },
    null, undefined, "x", 5, [], [h],
  ]) assert.equal(openHashOf(bad), undefined, JSON.stringify(bad));
  assert.equal(openHashOf({ type: "hw-open", hash: "#/s/a/p/w1%3Ap1" }), undefined, "a legacy pane route is not an entry point");
  assert.equal(openHashOf({ type: "hw-open", hash: "#/s/a/ideas" }), undefined, "the Ideas view is not a push target");
  assert.equal(openHashOf({ type: "hw-open", hash: "#/timeline" }), undefined, "the Activity page is not a push target [lc67 C2-T1a]");
  // alert taps [lc113-a9]: usage, the open questions and one deliverable are targets
  for (const ok of ["#/usage", "#/usage?limit=shop", "#/usage?meter=claude", "#/s/shop/room/decisions", "#/s/shop/deliverables/0123abcd"]) assert.equal(openHashOf({ type: "hw-open", hash: ok }), ok, ok);
  for (const no of ["#/usage?limit=a%2Fb", "#/usage?meter=radius", "#/s/shop/room", "#/s/shop/room/queue", "#/s/shop/deliverables", "#/s/shop/deliverables/../x", "#/s/shop/missions"]) assert.equal(openHashOf({ type: "hw-open", hash: no }), undefined, no);
});

test("openHashOf: the reply marker fits (cap 512), longer is refused, anything home-parsing is refused", () => {
  const ok = "#/s/webui-test-1/t/w1%3At1?reply=w1%3Ap2";
  assert.equal(openHashOf({ type: "hw-open", hash: ok }), ok);
  // 300 chars that still parse to a tab route (a long plain query is tolerated by the tab route)
  const long = "#/s/webui-test-1/t/w1%3At1?" + "x".repeat(300 - 27);
  assert.equal(long.length, 300);
  assert.equal(parseRoute(long).name, "tab");
  assert.equal(openHashOf({ type: "hw-open", hash: long }), long);
  const max = "#/s/webui-test-1/t/w1%3At1?" + "x".repeat(512 - 27);
  assert.equal(max.length, 512);
  assert.equal(openHashOf({ type: "hw-open", hash: max }), max, "512 is the cap, accepted");
  assert.equal(openHashOf({ type: "hw-open", hash: max + "x" }), undefined, "513 refused");
  for (const bad of ["#/", "#/s/..%2Fx/t/w1%3At1?reply=w1%3Ap2", "#/s/a/t/w1%3At1/extra?reply=w1%3Ap2", "#/activity?reply=w1%3Ap2"]) assert.equal(openHashOf({ type: "hw-open", hash: bad }), undefined, bad);
});

// ---- the client with fakes ----
const KEY = Buffer.alloc(65, 4).toString("base64url");
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";

interface Rig { c: ReturnType<typeof createPushClient>; log: string[]; sent: ClientMsg[]; subscribeArgs: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }[]; sub: { current: PushSub | null } }

function rig(o: { permission?: NotificationPermission; answer?: NotificationPermission; existing?: boolean; hangUnsubscribe?: boolean; ios?: boolean; standalone?: boolean; noSw?: boolean; sendOk?: boolean; logoutTimeoutMs?: number; readyNever?: boolean } = {}): Rig {
  const log: string[] = [];
  const sent: ClientMsg[] = [];
  const subscribeArgs: Rig["subscribeArgs"] = [];
  const mk = (): PushSub => ({
    endpoint: ENDPOINT,
    toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: "P".repeat(87), auth: "A".repeat(22) } }),
    unsubscribe: () => { log.push("unsubscribe"); return o.hangUnsubscribe ? new Promise<boolean>(() => {}) : Promise.resolve(true); },
  });
  const sub: Rig["sub"] = { current: o.existing ? mk() : null };
  const reg: PushReg = {
    pushManager: {
      getSubscription: () => { log.push("getSubscription"); return Promise.resolve(sub.current); },
      subscribe: (a) => { log.push("subscribe"); subscribeArgs.push(a); sub.current = mk(); return Promise.resolve(sub.current); },
    },
  };
  const deps: PushDeps = {
    notification: { permission: o.permission ?? "default", requestPermission: () => { log.push("requestPermission"); return Promise.resolve(o.answer ?? "granted"); } },
    ...(o.noSw ? {} : { serviceWorker: { ready: o.readyNever ? new Promise<PushReg>(() => {}) : Promise.resolve(reg) } }),
    env: { ios: o.ios ?? false, standalone: o.standalone ?? false },
    send: (m) => { sent.push(m); log.push(`send:${m.t}`); return o.sendOk ?? true; },
    readyTimeoutMs: 30,
    logoutTimeoutMs: o.logoutTimeoutMs ?? 30,
  };
  return { c: createPushClient(deps), log, sent, subscribeArgs, sub };
}

const state = (r: Rig, subscribed: boolean, extra: { available?: boolean; publicKey?: string } = {}) => r.c.hooks.state({ available: extra.available ?? true, subscribed, ...("publicKey" in extra ? { publicKey: extra.publicKey } : { publicKey: KEY }) });

test("enable(): requestPermission runs synchronously, before enable() returns to the caller", async () => {
  const r = rig();
  await r.c.prepare();
  state(r, false);
  r.log.length = 0;
  const p = r.c.enable();
  assert.deepEqual(r.log, ["requestPermission"], "nothing was awaited before the prompt (iOS user activation)");
  await p;
});

test("enable(): granted -> subscribe with userVisibleOnly and the 65-byte key, then exactly one push.add", async () => {
  const r = rig();
  await r.c.prepare();
  state(r, false);
  r.sent.length = 0;
  await r.c.enable();
  assert.equal(r.subscribeArgs.length, 1);
  assert.equal(r.subscribeArgs[0].userVisibleOnly, true);
  assert.equal(r.subscribeArgs[0].applicationServerKey.length, 65);
  assert.deepEqual(r.sent, [{ t: "push.add", endpoint: ENDPOINT, p256dh: "P".repeat(87), auth: "A".repeat(22) }]);
  assert.ok(r.log.indexOf("requestPermission") < r.log.indexOf("subscribe"));
  assert.equal(r.c.ui.get(), "off", "not on until the server confirms");
  state(r, true);
  assert.equal(r.c.ui.get(), "on");
});

test("enable(): denied -> ui denied, no subscribe, no send", async () => {
  const r = rig({ answer: "denied" });
  await r.c.prepare();
  state(r, false);
  r.sent.length = 0;
  await r.c.enable();
  assert.equal(r.c.ui.get(), "denied");
  assert.ok(!r.log.includes("subscribe"));
  assert.deepEqual(r.sent, []);
});

test("enable(): not prepared -> ui error and the permission prompt is never shown", async () => {
  const r = rig();
  await r.c.enable();
  assert.equal(r.c.ui.get(), "error");
  assert.ok(!r.log.includes("requestPermission"));
  const k = rig(); // prepared but the server never sent the key
  await k.c.prepare();
  await k.c.enable();
  assert.equal(k.c.ui.get(), "error");
  assert.ok(!k.log.includes("requestPermission"));
});

test("a push.state with subscribed:false while a local subscription exists -> off, and nothing re-subscribes by itself", async () => {
  const r = rig({ existing: true });
  await r.c.prepare();
  state(r, true);
  assert.equal(r.c.ui.get(), "on");
  r.sent.length = 0;
  state(r, false); // logout-all or a prune deleted it on the server
  assert.equal(r.c.ui.get(), "off");
  assert.ok(!r.log.includes("subscribe"));
  assert.deepEqual(r.sent.filter((m) => m.t === "push.add"), []);
  r.c.hooks.state({ available: true, publicKey: KEY, subscribed: false }); // a replay answer changes nothing either
  assert.ok(!r.log.includes("subscribe"));
});

test("prepare(): reads the local subscription and asks push.sub with its endpoint (none without)", async () => {
  const a = rig({ existing: true });
  await a.c.prepare();
  assert.deepEqual(a.sent, [{ t: "push.sub", endpoint: ENDPOINT }]);
  const b = rig();
  await b.c.prepare();
  assert.deepEqual(b.sent, [{ t: "push.sub" }]);
});

test("prepare(): a service worker that never gets ready -> error after readyTimeoutMs; unsupported browsers and iOS tabs do nothing", async () => {
  const a = rig({ readyNever: true });
  await a.c.prepare();
  assert.equal(a.c.ui.get(), "error");
  const b = rig({ noSw: true });
  await b.c.prepare();
  assert.equal(b.c.ui.get(), "unsupported");
  assert.deepEqual(b.sent, []);
  const c = rig({ ios: true, standalone: false });
  await c.c.prepare();
  assert.equal(c.c.ui.get(), "needs-install");
  assert.deepEqual(c.log, []);
});

test("permission denied by the system shows denied before any tap", async () => {
  const r = rig({ permission: "denied" });
  assert.equal(r.c.ui.get(), "denied");
});

test("disable(): push.remove goes out before unsubscribe, the row turns off", async () => {
  const r = rig({ existing: true });
  await r.c.prepare();
  state(r, true);
  r.log.length = 0;
  await r.c.disable();
  assert.deepEqual(r.log, ["send:push.remove", "unsubscribe"]);
  assert.deepEqual(r.sent.at(-1), { t: "push.remove", endpoint: ENDPOINT });
  assert.equal(r.c.ui.get(), "off");
});

test("onLogout(): sends push.remove and unsubscribes; resolves within the bound even when unsubscribe never settles", async () => {
  const a = rig({ existing: true });
  await a.c.prepare();
  a.log.length = 0;
  await a.c.onLogout();
  assert.deepEqual(a.log, ["send:push.remove", "unsubscribe"]);
  const h = rig({ existing: true, hangUnsubscribe: true });
  await h.c.prepare();
  const t0 = Date.now();
  await h.c.onLogout();
  assert.ok(Date.now() - t0 < 1000, "bounded");
  const n = rig({ existing: true, readyNever: true }); // never prepared, service worker not ready: still returns
  await n.c.onLogout();
});

test("onLogout() without a prepared panel still finds the local subscription and removes it", async () => {
  const r = rig({ existing: true });
  await r.c.onLogout();
  assert.deepEqual(r.log, ["getSubscription", "send:push.remove", "unsubscribe"]);
  const none = rig();
  await none.c.onLogout();
  assert.deepEqual(none.sent, []);
});

test("[af1 A6-3] guard: an expired login (no server to tell, the store reset at once) still unsubscribes here", async () => {
  for (const prepared of [true, false]) {
    let unsubscribed = 0;
    const sub = { endpoint: ENDPOINT, toJSON: () => ({}), unsubscribe: async () => { unsubscribed++; return true; } };
    const c = createPushClient({
      notification: { permission: "granted", requestPermission: async () => "granted" },
      serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub, subscribe: async () => sub } }) },
      env: { ios: false, standalone: false },
      send: () => false,
    });
    if (prepared) await c.prepare();
    const done = c.onLogout();
    c.hooks.reset(); // what resetOnLogout does while the removal is still running
    await done;
    assert.equal(unsubscribed, 1, `prepared ${prepared}`);
  }
});

test("replay(): push.sub with the local endpoint, nothing without; reset() forgets everything", async () => {
  const r = rig({ existing: true });
  assert.deepEqual(r.c.replay(), []);
  await r.c.prepare();
  state(r, true);
  assert.deepEqual(r.c.replay(), [{ t: "push.sub", endpoint: ENDPOINT }]);
  r.c.hooks.reset();
  assert.deepEqual(r.c.replay(), []);
  assert.equal(r.c.ui.get(), "off");
  await r.c.enable();
  assert.equal(r.c.ui.get(), "error", "the key is gone after a logout: prepare() has to run again");
});

test("test(): push.test for the local endpoint; false without a subscription", async () => {
  const r = rig({ existing: true });
  assert.equal(r.c.test(), false);
  await r.c.prepare();
  r.sent.length = 0;
  assert.equal(r.c.test(), true);
  assert.deepEqual(r.sent, [{ t: "push.test", endpoint: ENDPOINT }]);
});

test("a ref:push error sets error; the rate limit of a test press does not", async () => {
  const r = rig({ existing: true });
  await r.c.prepare();
  state(r, true);
  r.c.test();
  r.c.hooks.error("limit");
  assert.equal(r.c.ui.get(), "on");
  r.c.hooks.error("failed");
  assert.equal(r.c.ui.get(), "error");
  const e = rig({ existing: true });
  await e.c.prepare();
  state(e, true);
  e.c.hooks.error("limit");
  assert.equal(e.c.ui.get(), "error");
});

test("[af2 A6-4] onLogout() says whether alerts were turned off here: only then may the login page say so", async () => {
  assert.equal(await rig({ existing: true }).c.onLogout(), true);
  assert.equal(await rig().c.onLogout(), false, "no alerts on this device");
  assert.equal(await rig({ existing: true, hangUnsubscribe: true }).c.onLogout(), true, "the server was told to forget it");
});

test("[af2 A6-4] guard: the server could not be told and the browser did not unsubscribe: nothing is claimed", async () => {
  const sub = { endpoint: ENDPOINT, toJSON: () => ({}), unsubscribe: async () => false };
  const c = createPushClient({
    notification: { permission: "granted", requestPermission: async () => "granted" },
    serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub, subscribe: async () => sub } }) },
    env: { ios: false, standalone: false },
    send: () => false,
  });
  assert.equal(await c.onLogout(), false);
});

const settled = (): Promise<void> => new Promise((res) => setImmediate(res));

test("[af2 A6-3] a new connection sends the endpoint of a subscription the panel never read, so the server can tie it to this login", async () => {
  const r = rig({ existing: true, permission: "granted" });
  assert.deepEqual(r.c.replay(), [], "the lookup is not synchronous");
  await settled();
  assert.deepEqual(r.sent, [{ t: "push.sub", endpoint: ENDPOINT }]);
  assert.deepEqual(r.log, ["getSubscription", "send:push.sub"], "no prompt, no subscribe");
  r.c.hooks.reset(); // the next login
  r.sent.length = 0;
  r.c.replay();
  await settled();
  assert.deepEqual(r.sent, [{ t: "push.sub", endpoint: ENDPOINT }]);
});

test("[af2 A6-3] guard: nothing is sent without a local subscription, without push support, or twice after the panel read it", async () => {
  for (const o of [{}, { existing: true, noSw: true }, { existing: true, ios: true }, { existing: true, readyNever: true }]) {
    const r = rig(o);
    r.c.replay();
    await settled();
    assert.deepEqual([r.sent, r.log.includes("subscribe"), r.log.includes("requestPermission")], [[], false, false], JSON.stringify(o));
  }
  const r = rig({ existing: true });
  await r.c.prepare();
  r.sent.length = 0;
  assert.deepEqual(r.c.replay(), [{ t: "push.sub", endpoint: ENDPOINT }]);
  await settled();
  assert.deepEqual(r.sent, [], "the replayed message is the only one");
});
