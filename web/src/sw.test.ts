// The service worker's push and notificationclick handlers, run in a node:vm context with a fake `self`.
// Security rule (iOS deletes the subscription after 3 silent pushes): every push path ends in exactly one waitUntil(showNotification).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { ACTIVITY_KIND_TEXT, USAGE_LABELS, badgeFor as sharedBadgeFor } from "../../src/shared/activity.ts";
import { idbCursorStore } from "./cursors.ts";
import { buildDecisionPayload } from "../../src/shared/push.ts";
import { openHashOf } from "./pushstore.ts";
import { parseRoute } from "./route.ts";
import { fakeIdb, type FakeIdb } from "./fakeidb.ts";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

type Handler = (event: unknown) => void;
interface Fake {
  handlers: Map<string, Handler>;
  shown: { title: string; options: Record<string, unknown> }[];
  opened: string[];
  clientsList: { focus: () => Promise<void>; postMessage: (m: unknown) => void }[];
  focused: number;
  messages: unknown[];
  /** the order of showNotification and indexedDB.open calls (the notification must come first) */
  order: string[];
  timers: { fn: () => void; ms: number; cleared: boolean }[];
}

interface LoadOpts {
  showRejects?: boolean; showThrows?: boolean; windows?: boolean;
  /** the worker's indexedDB */
  idb?: FakeIdb;
  /** the worker's navigator: an object, or "throws" for a getter that throws */
  navigator?: unknown;
  /** a fake self.setTimeout / clearTimeout (recorded in fake.timers) */
  timers?: boolean;
}

function load(opts: LoadOpts = {}): Fake {
  const fake: Fake = { handlers: new Map(), shown: [], opened: [], clientsList: [], focused: 0, messages: [], order: [], timers: [] };
  if (opts.windows) {
    fake.clientsList.push({
      focus: () => { fake.focused++; return Promise.resolve(); },
      postMessage: (m) => { fake.messages.push(JSON.parse(JSON.stringify(m))); },
    });
  }
  const self = {
    location: { search: "?v=test", origin: "https://x.example" },
    addEventListener: (type: string, h: Handler) => { fake.handlers.set(type, h); },
    registration: {
      showNotification: (title: string, options: Record<string, unknown>) => {
        fake.order.push("show");
        fake.shown.push(JSON.parse(JSON.stringify({ title, options }))); // plain objects: the vm realm's prototypes differ
        if (opts.showThrows) throw new Error("sync boom");
        return opts.showRejects ? Promise.reject(new Error("boom")) : Promise.resolve();
      },
    },
    clients: {
      matchAll: () => Promise.resolve(fake.clientsList),
      openWindow: (url: string) => { fake.opened.push(url); return Promise.resolve(null); },
      claim: () => Promise.resolve(),
    },
    skipWaiting: () => Promise.resolve(),
  };
  if (opts.idb) { (self as Record<string, unknown>).indexedDB = opts.idb; opts.idb.onOpen = () => { fake.order.push("open"); }; }
  if (opts.navigator === "throws") Object.defineProperty(self, "navigator", { get() { throw new Error("navigator boom"); } });
  else if (opts.navigator !== undefined) (self as Record<string, unknown>).navigator = opts.navigator;
  if (opts.timers) {
    (self as Record<string, unknown>).setTimeout = (fn: () => void, ms: number) => { fake.timers.push({ fn, ms, cleared: false }); return fake.timers.length - 1; };
    (self as Record<string, unknown>).clearTimeout = (id: number) => { if (fake.timers[id]) fake.timers[id].cleared = true; };
  }
  const ctx = vm.createContext({ self, caches: {}, fetch: () => Promise.reject(new Error("no")), URL, URLSearchParams });
  vm.runInContext(source, ctx);
  (fake as unknown as { ctx: vm.Context }).ctx = ctx;
  return fake;
}

/** Dispatch a push; returns the promise handed to waitUntil after asserting it was called exactly once, synchronously. */
async function push(fake: Fake, data: unknown, jsonThrows = false): Promise<void> {
  const waits: Promise<unknown>[] = [];
  const event = {
    data: data === undefined ? null : { json: () => { if (jsonThrows) throw new SyntaxError("bad json"); return data; } },
    waitUntil: (p: Promise<unknown>) => { waits.push(p); },
  };
  fake.handlers.get("push")!(event);
  assert.equal(waits.length, 1, "waitUntil called exactly once, synchronously");
  assert.equal(fake.shown.length, 1, "showNotification called exactly once, synchronously");
  await waits[0]; // must not reject
}

const GENERIC = { title: "herdr", options: { body: "herdr: attention needed", tag: "hw-generic", renotify: true } };
const ids = { v: 1, session: "webui-test-1", tab: "w1:t1", pane: "w1:t1:p1" };

const GENERIC_CASES: [string, unknown, boolean?][] = [
  ["null data", undefined],
  ["json() throws", {}, true],
  ["json() null", null],
  ["array", []],
  ["number", 5],
  ["string", "x"],
  ["wrong v", { ...ids, v: 2, kind: "blocked" }],
  ["missing v", { session: "s", tab: "t", pane: "p", kind: "blocked" }],
  ["unknown kind", { ...ids, kind: "exploded" }],
  ["kind inherited from Object.prototype", { ...ids, kind: "constructor" }],
  ["81-char session", { ...ids, kind: "blocked", session: "s".repeat(81) }],
  ["missing pane", { v: 1, kind: "finished", session: "s", tab: "t" }],
  ["empty tab", { ...ids, kind: "finished", tab: "" }],
  ["non-string pane", { ...ids, kind: "finished", pane: 7 }],
];

for (const [name, data, throws] of GENERIC_CASES) {
  test(`push: ${name} -> generic notification, no data`, async () => {
    const f = load();
    await push(f, data, throws);
    assert.deepEqual(f.shown[0], GENERIC);
    assert.ok(!("data" in f.shown[0].options));
  });
}

test("push: valid blocked", async () => {
  const f = load();
  await push(f, { ...ids, kind: "blocked" });
  assert.deepEqual(f.shown[0], {
    title: "webui-test-1",
    options: { body: "Needs your input", tag: "hw-webui-test-1-w1:t1:p1", renotify: true, icon: "./icon-192.png", data: { session: "webui-test-1", tab: "w1:t1", pane: "w1:t1:p1" } },
  });
});

test("push: valid finished", async () => {
  const f = load();
  await push(f, { ...ids, kind: "finished" });
  assert.deepEqual(f.shown[0], {
    title: "webui-test-1",
    options: { body: "Finished, waiting for you", tag: "hw-webui-test-1-w1:t1:p1", renotify: true, icon: "./icon-192.png", data: { session: "webui-test-1", tab: "w1:t1", pane: "w1:t1:p1" } },
  });
});

test("push: valid test", async () => {
  const f = load();
  await push(f, { v: 1, kind: "test" });
  assert.deepEqual(f.shown[0], { title: "herdr", options: { body: "Test notification", tag: "hw-test", renotify: true, icon: "./icon-192.png" } });
});

test("push: hostile extra fields are never used", async () => {
  const f = load();
  await push(f, { ...ids, kind: "blocked", title: "evil", body: "evil", icon: "https://evil.example/x", url: "x", tag: "evil", data: { x: 1 }, actions: [{ action: "a" }] });
  const s = JSON.stringify(f.shown[0]);
  assert.ok(!s.includes("evil") && !s.includes('"url"') && !s.includes("actions"), s);
  assert.equal(f.shown[0].options.icon, "./icon-192.png");
});

test("push: a rejecting showNotification still leaves exactly one call and a resolved waitUntil", async () => {
  const f = load({ showRejects: true });
  await push(f, { ...ids, kind: "blocked" });
  assert.equal(f.shown.length, 1);
});

test("push: a synchronously throwing showNotification still leaves exactly one call and a resolved waitUntil", async () => {
  const f = load({ showThrows: true });
  await push(f, { ...ids, kind: "finished" });
  assert.equal(f.shown.length, 1);
});

/** Click on a notification; returns {closed, promise given to waitUntil}. */
async function click(f: Fake, data: unknown): Promise<{ closed: number; waits: number }> {
  let closed = 0;
  let waits = 0;
  let p: Promise<unknown> = Promise.resolve();
  f.handlers.get("notificationclick")!({
    notification: { data, close: () => { closed++; } },
    waitUntil: (x: Promise<unknown>) => { waits++; p = x; },
  });
  await p;
  return { closed, waits };
}

const HASH = "#/s/webui-test-1/t/w1%3At1";

test("[w114e39fb-f2] agent: one fixed text, nothing of the payload in it, and a tap opens Integrations", async () => {
  const fake = load();
  await push(fake, { v: 1, kind: "agent", title: "Fix it", label: "My assistant", session: "shop", id: "req_x", url: "https://evil.example", seq: 4 });
  assert.deepEqual(fake.shown, [{ title: "herdr", options: { body: "An assistant is waiting for your approval.", tag: "hw-agent", renotify: true, icon: "./icon-192.png", data: { to: "integrations" } } }]);
  await click(fake, { to: "integrations" });
  assert.deepEqual(fake.opened, ["./#/agents"]);
  assert.equal(openHashOf({ type: "hw-open", hash: "#/agents" }), "#/agents");
});

test("click: window open -> close, focus, postMessage hw-open with the encoded hash, no openWindow", async () => {
  const f = load({ windows: true });
  const r = await click(f, { session: "webui-test-1", tab: "w1:t1" });
  assert.deepEqual(r, { closed: 1, waits: 1 });
  assert.equal(f.focused, 1);
  assert.deepEqual(f.messages, [{ type: "hw-open", hash: HASH }]);
  assert.deepEqual(f.opened, []);
});

test("click: no window -> openWindow with ./ + hash", async () => {
  const f = load();
  const r = await click(f, { session: "webui-test-1", tab: "w1:t1" });
  assert.deepEqual(r, { closed: 1, waits: 1 });
  assert.deepEqual(f.opened, ["./" + HASH]);
});

test("click: generic notification -> focus only / openWindow('./'), no hash anywhere", async () => {
  const w = load({ windows: true });
  await click(w, undefined);
  assert.equal(w.focused, 1);
  assert.deepEqual(w.messages, []);
  assert.deepEqual(w.opened, []);

  const n = load();
  await click(n, undefined);
  assert.deepEqual(n.opened, ["./"]);
});

test("click: bad data (long / non-string ids) is treated as generic", async () => {
  for (const data of [{ session: "s".repeat(81), tab: "t" }, { session: "s", tab: 5 }, { session: "", tab: "t" }, "x", null]) {
    const f = load();
    await click(f, data);
    assert.deepEqual(f.opened, ["./"], JSON.stringify(data));
  }
});

// ---- the tap carries the pane (lc47) ----
const REPLY_HASH = HASH + "?reply=w1%3Ap1";

test("click: a pane in the data -> the hash carries ?reply= (running window: hw-open; cold: openWindow)", async () => {
  const f = load({ windows: true });
  const r = await click(f, { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" });
  assert.deepEqual(r, { closed: 1, waits: 1 });
  assert.deepEqual(f.messages, [{ type: "hw-open", hash: REPLY_HASH }]);
  assert.deepEqual(f.opened, []);
  const n = load();
  await click(n, { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" });
  assert.deepEqual(n.opened, ["./" + REPLY_HASH]);
});

test("click: a missing or bad pane gives exactly today's plain hash", async () => {
  for (const pane of [undefined, "", "p".repeat(200), 5, { x: 1 }, null, ["w1:p1"]]) {
    const w = load({ windows: true });
    await click(w, { session: "webui-test-1", tab: "w1:t1", pane });
    assert.deepEqual(w.messages, [{ type: "hw-open", hash: HASH }], JSON.stringify(pane));
    const n = load();
    await click(n, { session: "webui-test-1", tab: "w1:t1", pane });
    assert.deepEqual(n.opened, ["./" + HASH], JSON.stringify(pane));
  }
});

// The worker's okId only checks length (1-80), like the ids it already forwards; the route parser (isPaneId) is the real gate, so a slash is encoded and then dropped client side.
test("click: a pane that passes okId but is no pane id ('a/b') is encoded, and the route parser drops it", async () => {
  const f = load({ windows: true });
  await click(f, { session: "webui-test-1", tab: "w1:t1", pane: "a/b" });
  const hash = (f.messages[0] as { hash: string }).hash;
  assert.equal(hash, HASH + "?reply=a%2Fb");
  assert.deepEqual(parseRoute(hash), { name: "tab", session: "webui-test-1", tab: "w1:t1" });
});

test("click: a pane without a valid session or tab is still generic", async () => {
  const f = load();
  await click(f, { session: "s".repeat(81), tab: "t", pane: "w1:p1" });
  assert.deepEqual(f.opened, ["./"]);
});

// ---- usage alerts ----
import { USAGE_WINDOWS } from "../../src/shared/push.ts";

const LABELS: Record<string, string> = { claude5h: "Claude 5-hour limit", claude7d: "Claude 7-day limit", ollamaSession: "Ollama session limit", ollamaWeek: "Ollama weekly limit", ollamaCredits: "Ollama credits" };

for (const w of USAGE_WINDOWS) {
  for (const pct of [0, 90, 100]) {
    test(`usage: ${w} at ${pct} % -> exactly one notification with the fixed label, tag hw-usage-${w}, data naming only the meter`, async () => {
      const f = load();
      await push(f, { v: 1, kind: "usage", window: w, pct });
      assert.deepEqual(f.shown[0], { title: "herdr", options: { body: `${LABELS[w]}: ${pct} % used`, tag: `hw-usage-${w}`, renotify: true, icon: "./icon-192.png", data: { to: "meter", meter: w.startsWith("claude") ? "claude" : "ollama" } } });
    });
  }
}

const BAD_USAGE: [string, unknown][] = [
  ["pct 90.5", { v: 1, kind: "usage", window: "claude5h", pct: 90.5 }],
  ["pct as a string", { v: 1, kind: "usage", window: "claude5h", pct: "90" }],
  ["pct -1", { v: 1, kind: "usage", window: "claude5h", pct: -1 }],
  ["pct 101", { v: 1, kind: "usage", window: "claude5h", pct: 101 }],
  ["pct null", { v: 1, kind: "usage", window: "claude5h", pct: null }],
  ["pct NaN-ish (null after JSON)", { v: 1, kind: "usage", window: "claude5h", pct: Number.NaN }],
  ["pct missing", { v: 1, kind: "usage", window: "claude5h" }],
  ["window __proto__", { v: 1, kind: "usage", window: "__proto__", pct: 90 }],
  ["window constructor", { v: 1, kind: "usage", window: "constructor", pct: 90 }],
  ["window toString", { v: 1, kind: "usage", window: "toString", pct: 90 }],
  ["window hasOwnProperty", { v: 1, kind: "usage", window: "hasOwnProperty", pct: 90 }],
  ["unknown window", { v: 1, kind: "usage", window: "claude1h", pct: 90 }],
  ["window missing", { v: 1, kind: "usage", pct: 90 }],
  ["window a number", { v: 1, kind: "usage", window: 5, pct: 90 }],
  ["window an array", { v: 1, kind: "usage", window: ["claude5h"], pct: 90 }],
  ["v 2", { v: 2, kind: "usage", window: "claude5h", pct: 90 }],
  ["an array payload", [{ v: 1, kind: "usage", window: "claude5h", pct: 90 }]],
  ["an unknown kind", { v: 1, kind: "usages", window: "claude5h", pct: 90 }],
];
for (const [name, data] of BAD_USAGE) {
  test(`usage: ${name} -> the generic notification, still exactly one call`, async () => {
    const f = load();
    await push(f, data);
    assert.deepEqual(f.shown[0], GENERIC);
  });
}

test("usage: extra payload fields (url, title, body, icon, data, tag, actions) are never used", async () => {
  const f = load();
  await push(f, { v: 1, kind: "usage", window: "claude7d", pct: 91, url: "https://evil.example/u", title: "EVIL-T", body: "EVIL-B", icon: "https://evil.example/i.png", data: { x: 1 }, tag: "EVIL-TAG", actions: [{ action: "a" }], session: "s", tab: "t", pane: "p" });
  const s = JSON.stringify(f.shown[0]);
  assert.ok(!/EVIL|evil\.example|actions|"url"/.test(s), s);
  assert.equal(f.shown[0].options.tag, "hw-usage-claude7d");
  assert.deepEqual(f.shown[0].options.data, { to: "meter", meter: "claude" }, "the payload's own data is never used");
  assert.equal(f.shown[0].options.icon, "./icon-192.png");
});

test("usage: a rejecting or throwing showNotification still leaves exactly one call", async () => {
  await push(load({ showRejects: true }), { v: 1, kind: "usage", window: "ollamaWeek", pct: 95 });
  await push(load({ showThrows: true }), { v: 1, kind: "usage", window: "ollamaWeek", pct: 95 });
});

test("usage: a click on a notification without data (an old worker's usage or budget one) posts no message; with no window it opens ./", async () => {
  const w = load({ windows: true });
  await click(w, undefined);
  assert.deepEqual(w.messages, []);
  assert.deepEqual(w.opened, []);
  assert.equal(w.focused, 1);
  const n = load();
  await click(n, undefined);
  assert.deepEqual(n.opened, ["./"]);
});

test("usage: the worker's WINDOW_LABELS keys equal USAGE_WINDOWS (shared vocabulary) and the labels are fixed", () => {
  const ctx = vm.createContext({ self: { location: { search: "" }, addEventListener() {}, registration: {}, clients: {} }, caches: {}, fetch() {}, URL, URLSearchParams });
  vm.runInContext(source, ctx);
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(Object.keys(WINDOW_LABELS))", ctx)), [...USAGE_WINDOWS]); // (JSON: arrays of the vm realm differ by prototype)
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(WINDOW_LABELS)", ctx)), LABELS);
});

// ---- budget alerts (spend limits spec, T4) ----

test("budget: warn and reached render exactly the two fixed bodies, cents formatted as n.nn USD, tag hw-budget-<session>, data naming only the session, no seq", async () => {
  for (const [state, body] of [
    ["warn", "alpha: 80 % of the monthly limit used (estimate)"],
    ["reached", "alpha: monthly limit of 120.00 USD reached (estimate), its agents wait. Tap to open its limit."],
  ] as const) {
    const f = load();
    await push(f, { v: 1, kind: "budget", state, session: "alpha", limit: 12000 });
    assert.deepEqual(f.shown[0], { title: "herdr", options: { body, tag: "hw-budget-alpha", renotify: true, icon: "./icon-192.png", data: { to: "limit", session: "alpha" } } });
    assert.ok(!("seq" in f.shown[0]), "the badge is never bumped");
  }
});

test("budget: a payload with a seq field never bumps the badge (the branch returns no seq)", async () => {
  const r = rig({ badgeSeq: 5 });
  await pushWith(r.f, { v: 1, kind: "budget", state: "warn", session: "alpha", limit: 12000, seq: 99 });
  assert.deepEqual(r.calls, [], "the badge is never bumped by a budget push");
});

test("budget: a bad state, session or limit falls back to the generic notification, still exactly one call", async () => {
  for (const [name, data] of [
    ["state other", { v: 1, kind: "budget", state: "other", session: "alpha", limit: 12000 }],
    ["state missing", { v: 1, kind: "budget", session: "alpha", limit: 12000 }],
    ["session empty", { v: 1, kind: "budget", state: "warn", session: "", limit: 12000 }],
    ["session 81 chars", { v: 1, kind: "budget", state: "warn", session: "a".repeat(81), limit: 12000 }],
    ["session a number", { v: 1, kind: "budget", state: "warn", session: 5, limit: 12000 }],
    ["limit 0", { v: 1, kind: "budget", state: "warn", session: "alpha", limit: 0 }],
    ["limit 1.5", { v: 1, kind: "budget", state: "warn", session: "alpha", limit: 1.5 }],
    ["limit 10_000_001", { v: 1, kind: "budget", state: "warn", session: "alpha", limit: 10_000_001 }],
    ["limit a string", { v: 1, kind: "budget", state: "warn", session: "alpha", limit: "120" }],
    ["limit missing", { v: 1, kind: "budget", state: "warn", session: "alpha" }],
    ["v 2 (the v check wins)", { v: 2, kind: "budget", state: "warn", session: "alpha", limit: 12000 }],
    ["an unknown kind stays generic", { v: 1, kind: "budgets", state: "warn", session: "alpha", limit: 12000 }],
  ] as [string, unknown][]) {
    const f = load();
    await push(f, data);
    assert.deepEqual(f.shown[0], GENERIC, name);
  }
});

test("budget: the branch sits AFTER the v === 1 check and BEFORE the KINDS membership check; only the validated session becomes data", () => {
  const i = source.indexOf("d.v !== 1");
  const b = source.indexOf('d.kind === "budget"');
  const k = source.indexOf("Object.hasOwn(KINDS, d.kind)");
  assert.ok(i > 0 && b > i && k > b, "order of the checks");
  assert.match(source, /tag: `hw-budget-\$\{d\.session\}`/);
  assert.match(source.slice(b, k), /data: \{ to: "limit", session: d\.session \}/);
  assert.doesNotMatch(source.slice(b, k), /d\.data|d\.url|d\.title|d\.body|d\.icon|seqOf/);
});

test("usage: the branch sits AFTER the v === 1 check and BEFORE the KINDS membership check; the tag comes from the validated map key", () => {
  const i = source.indexOf("d.v !== 1");
  const u = source.indexOf('d.kind === "usage"');
  const k = source.indexOf("Object.hasOwn(KINDS, d.kind)");
  assert.ok(i > 0 && u > i && k > u, "order of the checks");
  assert.match(source, /tag: `hw-usage-\$\{d\.window\}`/);
  assert.match(source.slice(u, k), /data: \{ to: "meter", meter: METERS\[d\.window\] \}/);
  assert.doesNotMatch(source.slice(u, k), /d\.data|d\.url|d\.title|d\.body|d\.icon/);
});

// ---- alert taps open the right place [lc113-a9] ----

const TAPS: [string, unknown, string][] = [
  ["a limit", { to: "limit", session: "shop" }, "#/usage?limit=shop"],
  ["a claude meter", { to: "meter", meter: "claude" }, "#/usage?meter=claude"],
  ["an ollama meter", { to: "meter", meter: "ollama" }, "#/usage?meter=ollama"],
];
for (const [name, data, hash] of TAPS) {
  test(`click: ${name} opens ${hash}, in a running window and cold`, async () => {
    const warm = load({ windows: true });
    await click(warm, data);
    assert.deepEqual(warm.messages, [{ type: "hw-open", hash }]);
    assert.deepEqual(warm.opened, []);
    const cold = load();
    await click(cold, data);
    assert.deepEqual(cold.opened, ["./" + hash]);
    assert.notEqual(parseRoute(hash).name, "home", "the page accepts it");
  });
}

test("click: a hostile limit or meter gives no hash, or one the route parser calls home", async () => {
  for (const data of [
    { to: "limit" }, { to: "limit", session: 5 }, { to: "limit", session: "" }, { to: "limit", session: "s".repeat(81) },
    { to: "meter" }, { to: "meter", meter: "radius" }, { to: "meter", meter: "claude&x=1" }, { to: "meter", meter: "__proto__" }, { to: "meter", meter: ["claude"] },
    { to: "other", session: "shop" },
  ]) {
    const f = load();
    await click(f, data);
    assert.deepEqual(f.opened, ["./"], JSON.stringify(data));
  }
  for (const session of ["a/b", "../x", "a&meter=claude", "a#/s/x"]) {
    const f = load();
    await click(f, { to: "limit", session });
    assert.deepEqual(parseRoute(f.opened[0]!.slice(2)), { name: "home" }, session);
  }
});

// ---- app icon badge (activity feed spec rev 2) ----
const seeded = (badgeSeq?: number, mode: "ok" | "throw" | "error" | "hang" | "slow" = "ok"): FakeIdb => {
  const idb = fakeIdb({ mode });
  if (badgeSeq !== undefined) { idb.data.set("hw-activity", new Map([["cursors", new Map<string, unknown>([["badgeSeq", badgeSeq]])]])); idb.versions.set("hw-activity", 1); }
  return idb;
};
interface BadgeRig { f: Fake; calls: number[]; idb: FakeIdb }
const rig = (o: { badgeSeq?: number; mode?: "ok" | "throw" | "error" | "hang" | "slow"; setAppBadge?: (n: number) => unknown; noNav?: boolean; noIdb?: boolean; noTimers?: boolean } = {}): BadgeRig => {
  const calls: number[] = [];
  const idb = seeded(o.badgeSeq, o.mode);
  const nav = o.noNav ? undefined : { setAppBadge: o.setAppBadge ?? ((n: number) => { calls.push(n); return Promise.resolve(); }) };
  const wrapped = nav && o.setAppBadge ? { setAppBadge: (n: number) => { calls.push(n); return o.setAppBadge!(n); } } : nav;
  return { f: load({ idb: o.noIdb ? undefined : idb, navigator: wrapped, timers: !o.noTimers }), calls, idb };
};
/** Like push(), but `during` runs right after the synchronous part (to fire a fake timer) and the resolved waitUntil is awaited. */
async function pushWith(f: Fake, data: unknown, during?: () => Promise<void> | void): Promise<void> {
  const waits: Promise<unknown>[] = [];
  f.handlers.get("push")!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
  assert.equal(waits.length, 1, "exactly one waitUntil, called synchronously");
  assert.equal(f.shown.length, 1, "exactly one showNotification, called synchronously");
  assert.equal(f.order[0], "show", "the notification comes first");
  if (during) await during();
  await waits[0]; // must resolve
}
const blocked = (seq?: unknown) => ({ ...ids, kind: "blocked", ...(seq === undefined ? {} : { seq }) });
const tick = () => new Promise<void>((r) => setImmediate(r));

test("badge: the notification is shown BEFORE indexedDB is opened, one waitUntil, then setAppBadge(seq - badgeSeq) once", async () => {
  const r = rig({ badgeSeq: 5 });
  await pushWith(r.f, blocked(8));
  assert.deepEqual(r.f.order, ["show", "open"]);
  assert.deepEqual(r.calls, [3]);
  assert.equal(r.idb.closes, 1, "the worker closes its connection");
  assert.deepEqual(r.f.timers.map((t) => [t.ms, t.cleared]), [[3000, true]], "the 3 s timer is set and cleared");
});

test("badge: usage pushes with a seq badge too", async () => {
  const r = rig({ badgeSeq: 1 });
  await pushWith(r.f, { v: 1, kind: "usage", window: "claude5h", pct: 90, seq: 4 });
  assert.deepEqual(r.calls, [3]);
});

test("badge: NOT called without a valid seq (no IndexedDB access at all), without a cursor, for seq == cursor, for other kinds, with no navigator / setAppBadge", async () => {
  const noCall: [string, unknown, Parameters<typeof rig>[0]][] = [
    ["no seq", blocked(), { badgeSeq: 5 }],
    ["seq 0", blocked(0), { badgeSeq: 5 }], ["seq -1", blocked(-1), { badgeSeq: 5 }], ["seq 1.5", blocked(1.5), { badgeSeq: 5 }], ["seq 2**31", blocked(2 ** 31), { badgeSeq: 5 }],
    ["seq string", blocked("5"), { badgeSeq: 5 }], ["seq NaN", blocked(NaN), { badgeSeq: 5 }], ["seq null", blocked(null), { badgeSeq: 5 }],
    ["no cursor stored", blocked(8), {}],
    ["seq equal to the cursor", blocked(5), { badgeSeq: 5 }],
    ["test kind", { v: 1, kind: "test", seq: 8 }, { badgeSeq: 5 }],
    ["unknown kind (generic)", { ...ids, kind: "exploded", seq: 8 }, { badgeSeq: 5 }],
    ["bad usage payload (generic)", { v: 1, kind: "usage", window: "nope", pct: 5, seq: 8 }, { badgeSeq: 5 }],
    ["no navigator", blocked(8), { badgeSeq: 5, noNav: true }],
  ];
  for (const [name, data, o] of noCall) {
    const r = rig(o);
    await pushWith(r.f, data);
    assert.deepEqual(r.calls, [], name);
    assert.equal(r.f.shown.length, 1, name);
    if (name === "no seq" || (name.startsWith("seq ") && name !== "seq equal to the cursor") || name === "test kind" || name.includes("generic")) assert.equal(r.idb.opens, 0, `${name}: no IndexedDB access`);
  }
  const f = load({ idb: seeded(5), navigator: { setAppBadge: 5 }, timers: true }); // setAppBadge is not a function
  await pushWith(f, blocked(8));
  assert.equal(f.shown.length, 1);
});

test("badge: the restart rule (seq below the cursor -> seq) and the clamp (500)", async () => {
  const a = rig({ badgeSeq: 500 });
  await pushWith(a.f, blocked(3));
  assert.deepEqual(a.calls, [3]);
  const b = rig({ badgeSeq: 1 });
  await pushWith(b.f, blocked(2000));
  assert.deepEqual(b.calls, [500]);
});

test("badge: an EMPTY database is created by the worker's open and the badge is left alone", async () => {
  const idb = fakeIdb();
  const calls: number[] = [];
  const f = load({ idb, navigator: { setAppBadge: (n: number) => { calls.push(n); return Promise.resolve(); } }, timers: true });
  await pushWith(f, blocked(8));
  assert.deepEqual(calls, []);
  assert.ok(idb.data.get("hw-activity")?.has("cursors"), "onupgradeneeded created the store");
});

test("badge: NEVER late: every failure leaves exactly one showNotification, exactly one waitUntil and a promise that resolves", async () => {
  const cases: [string, (() => BadgeRig) | (() => Fake), ((f: Fake) => Promise<void>)?][] = [
    ["indexedDB absent", () => rig({ badgeSeq: 5, noIdb: true })],
    ["open throws synchronously", () => rig({ badgeSeq: 5, mode: "throw" })],
    ["open fires onerror", () => rig({ badgeSeq: 5, mode: "error" })],
    ["setAppBadge throws synchronously", () => rig({ badgeSeq: 5, setAppBadge: () => { throw new Error("boom"); } })],
    ["setAppBadge rejects", () => rig({ badgeSeq: 5, setAppBadge: () => Promise.reject(new Error("boom")) })],
    ["no self.setTimeout (a ReferenceError-style gap)", () => rig({ badgeSeq: 5, noTimers: true })],
    ["self.navigator is a getter that throws", () => load({ idb: seeded(5), navigator: "throws", timers: true })],
  ];
  for (const [name, make] of cases) {
    const made = make();
    const f = "f" in made ? made.f : made;
    await pushWith(f, blocked(8));
    assert.equal(f.shown.length, 1, name);
  }
});

test("badge: a hanging open is cut by the 3 s timer (fake self.setTimeout): the waitUntil resolves, the timer is cleared, the badge is never set late", async () => {
  const r = rig({ badgeSeq: 5, mode: "hang" });
  await pushWith(r.f, blocked(8), async () => { await tick(); assert.equal(r.f.timers[0].ms, 3000); r.f.timers[0].fn(); });
  assert.deepEqual(r.calls, []);
  assert.equal(r.f.timers[0].cleared, true);
});

test("badge: `seq` never reaches the notification: title and options equal the call for the same payload without it", async () => {
  for (const base of [{ ...ids, kind: "blocked" }, { ...ids, kind: "finished" }, { v: 1, kind: "usage", window: "ollamaWeek", pct: 95 }]) {
    const a = load();
    await push(a, base);
    const b = rig({ badgeSeq: 1 });
    await pushWith(b.f, { ...base, seq: 7 });
    assert.deepEqual(b.f.shown[0], a.shown[0]);
  }
});

test("contract: a cursor written through the page's cursors.ts is read by the worker (seq 8, badgeSeq 5 -> 3); the page still reads after the worker's open", async () => {
  const idb = fakeIdb();
  const store = idbCursorStore(idb as unknown as IDBFactory);
  await store.set("badgeSeq", 5);
  await store.set("feedSeq", 2);
  const calls: number[] = [];
  const f = load({ idb, navigator: { setAppBadge: (n: number) => { calls.push(n); return Promise.resolve(); } }, timers: true });
  await pushWith(f, blocked(8));
  assert.deepEqual(calls, [3]);
  assert.equal(await store.get("badgeSeq"), 5);
  assert.equal(await store.get("feedSeq"), 2);
});

test("parity: the worker's badgeFor equals src/shared/activity.ts on a table of pairs", () => {
  const ctx = (load() as unknown as { ctx: vm.Context }).ctx;
  const seqs = [undefined, null, "5", 0, -1, 1, 1.5, 2, 3, 8, 500, 501, 2000, 2 ** 31 - 1, 2 ** 31, NaN];
  const cursors = [undefined, "5", -1, 1.5, 0, 1, 5, 8, 500];
  let n = 0;
  for (const seq of seqs) for (const c of cursors) {
    const want = sharedBadgeFor(seq, c);
    vm.runInContext("globalThis.__a = undefined", ctx);
    (ctx as Record<string, unknown>).__a = [seq, c];
    const got = vm.runInContext("badgeFor(__a[0], __a[1])", ctx);
    assert.equal(got, want, `seq ${String(seq)} cursor ${String(c)}`);
    n++;
  }
  assert.ok(n >= 100);
});

test("parity: WINDOW_LABELS equals USAGE_LABELS and the worker's blocked / finished texts equal ACTIVITY_KIND_TEXT", () => {
  const ctx = (load() as unknown as { ctx: vm.Context }).ctx;
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(WINDOW_LABELS)", ctx)), USAGE_LABELS);
  const kinds = JSON.parse(vm.runInContext("JSON.stringify(KINDS)", ctx));
  assert.equal(kinds.blocked, ACTIVITY_KIND_TEXT.blocked);
  assert.equal(kinds.finished, ACTIVITY_KIND_TEXT.finished);
});

test("source: no import, no top-level await, exactly one waitUntil in the push listener, the badge globals only inside the badge helpers, reached as self.<name>", () => {
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /^await\s/m);
  const start = source.indexOf('self.addEventListener("push"');
  const end = source.indexOf('self.addEventListener("notificationclick"');
  assert.equal((source.slice(start, end).match(/waitUntil\(/g) ?? []).length, 1);
  const helpers = source.slice(source.indexOf("// --- App icon badge"), start);
  const rest = source.replace(helpers, "").replace(/^\/\/.*$/gm, "");
  for (const word of ["setAppBadge", "indexedDB"]) assert.ok(!rest.includes(word), `${word} appears only in the badge helpers`);
  assert.doesNotMatch(helpers.replace(/^\s*\/\/.*$/gm, ""), /(?<![.\w])(?:indexedDB|navigator|setTimeout|clearTimeout)\b/, "only self.indexedDB / self.navigator / self.setTimeout / self.clearTimeout");
  assert.match(source, /event\.waitUntil\(Promise\.all\(\[shown\.catch\(\(\) => \{\}\), badge\.catch\(\(\) => \{\}\)\]\)\)/);
  assert.match(source, /try \{ badge = badgeTask\(seq\); \} catch \{ badge = Promise\.resolve\(\); \}/);
});

test("badge: a SLOW open that answers only after the 3 s timer fired never sets the badge (the `late` flag) and the database is still closed", async () => {
  const r = rig({ badgeSeq: 5, mode: "slow" });
  await pushWith(r.f, blocked(8), async () => { await tick(); r.f.timers[0].fn(); });
  assert.deepEqual(r.calls, []);
  assert.equal(r.idb.closes, 0, "nothing opened yet");
  r.idb.release(); // the open answers now, too late
  await tick();
  await tick();
  assert.deepEqual(r.calls, [], "no late badge");
  assert.equal(r.idb.closes, 1, "the late connection is closed anyway");
});

test("badge: a slow open that answers BEFORE the timer still sets the badge", async () => {
  const r = rig({ badgeSeq: 5, mode: "slow" });
  await pushWith(r.f, blocked(8), async () => { await tick(); r.idb.release(); });
  assert.deepEqual(r.calls, [3]);
});

test("contract (reverse): the worker opens an EMPTY database first and creates the store, THEN the page's set / get works on it", async () => {
  const idb = fakeIdb();
  const f = load({ idb, navigator: { setAppBadge: () => Promise.resolve() }, timers: true });
  await pushWith(f, blocked(8));
  assert.ok(idb.data.get("hw-activity")?.has("cursors"));
  const store = idbCursorStore(idb as unknown as IDBFactory);
  await store.set("badgeSeq", 7);
  assert.equal(await store.get("badgeSeq"), 7);
});

test("contract: both sides ask for the SAME database version (a different one on either side fails here), and the page can never hit a VersionError after the worker", async () => {
  const idb = fakeIdb();
  const store = idbCursorStore(idb as unknown as IDBFactory);
  await store.set("badgeSeq", 5);
  const f = load({ idb, navigator: { setAppBadge: () => Promise.resolve() }, timers: true });
  await pushWith(f, blocked(8));
  await store.get("badgeSeq");
  assert.deepEqual([...new Set(idb.requested)], [1], `versions requested: ${idb.requested.join(",")}`);
  assert.equal(idb.versions.get("hw-activity"), 1);
});

// ---- decision alerts [lc113-a4] --------------------------------------------------------------------------------------------------

test("asked and result: the server's own payloads show the two fixed bodies, one tag per session and kind, and data that names only the target", async () => {
  for (const [kind, body, data] of [
    ["asked", "The lead has a question for you", { to: "decisions", session: "shop" }],
    ["result", "A result is ready for your approval", { to: "result", session: "shop", a: "0123abcd" }],
  ] as const) {
    const f = load();
    await push(f, JSON.parse(buildDecisionPayload(kind, "shop", "0123abcd")!));
    assert.deepEqual(f.shown, [{ title: "shop", options: { body, tag: `hw-${kind}-shop`, renotify: true, icon: "./icon-192.png", data } }]);
  }
});

test("asked and result: hostile values give the generic notification; extra fields are never used", async () => {
  for (const bad of [
    { v: 1, kind: "asked" }, { v: 1, kind: "asked", session: "" }, { v: 1, kind: "asked", session: "s".repeat(81) }, { v: 1, kind: "asked", session: 5 },
    { v: 1, kind: "result", session: "shop" }, { v: 1, kind: "result", session: "shop", a: "0123ABCD" }, { v: 1, kind: "result", session: "shop", a: "../x" }, { v: 1, kind: "result", session: "shop", a: 12345678 },
  ]) {
    const f = load();
    await push(f, bad);
    assert.deepEqual(f.shown[0], GENERIC, JSON.stringify(bad));
  }
  const f = load();
  await push(f, { v: 1, kind: "asked", session: "shop", a: "0123abcd", body: "x", url: "https://evil.example", seq: 9 });
  assert.equal(f.shown[0]!.options.body, "The lead has a question for you");
  assert.deepEqual(f.shown[0]!.options.data, { to: "decisions", session: "shop" });
});

test("asked and result taps open the open questions and the result, warm and cold, and the page accepts the hash", async () => {
  for (const [data, hash] of [[{ to: "decisions", session: "shop" }, "#/s/shop/room/decisions"], [{ to: "result", session: "shop", a: "0123abcd" }, "#/s/shop/deliverables/0123abcd"]] as const) {
    const warm = load({ windows: true });
    await click(warm, data);
    assert.deepEqual(warm.messages, [{ type: "hw-open", hash }]);
    assert.equal(openHashOf(warm.messages[0]), hash);
    const cold = load();
    await click(cold, data);
    assert.deepEqual(cold.opened, [`./${hash}`]);
  }
});

test("a hostile decisions or result target gives no hash, or one the route parser calls home", async () => {
  for (const data of [{ to: "decisions" }, { to: "decisions", session: "" }, { to: "result", session: "shop" }, { to: "result", session: "shop", a: "x/../y" }, { to: "result", a: "0123abcd" }]) {
    const f = load();
    await click(f, data);
    assert.deepEqual(f.opened, ["./"], JSON.stringify(data));
  }
  const f = load();
  await click(f, { to: "decisions", session: "a/b?x=#" });
  assert.deepEqual(parseRoute(f.opened[0]!.slice(2)), { name: "home" });
});
