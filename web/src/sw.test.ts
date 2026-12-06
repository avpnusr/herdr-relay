// The service worker's push and notificationclick handlers, run in a node:vm context with a fake `self`.
// Security rule (iOS deletes the subscription after 3 silent pushes): every push path ends in exactly one waitUntil(showNotification).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

type Handler = (event: unknown) => void;
interface Fake {
  handlers: Map<string, Handler>;
  shown: { title: string; options: Record<string, unknown> }[];
  opened: string[];
  clientsList: { focus: () => Promise<void>; postMessage: (m: unknown) => void }[];
  focused: number;
  messages: unknown[];
}

function load(opts: { showRejects?: boolean; showThrows?: boolean; windows?: boolean } = {}): Fake {
  const fake: Fake = { handlers: new Map(), shown: [], opened: [], clientsList: [], focused: 0, messages: [] };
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
  const ctx = vm.createContext({ self, caches: {}, fetch: () => Promise.reject(new Error("no")), URL, URLSearchParams });
  vm.runInContext(source, ctx);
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
    options: { body: "Needs your input", tag: "hw-webui-test-1-w1:t1:p1", renotify: true, icon: "./icon-192.png", data: { session: "webui-test-1", tab: "w1:t1" } },
  });
});

test("push: valid finished", async () => {
  const f = load();
  await push(f, { ...ids, kind: "finished" });
  assert.deepEqual(f.shown[0], {
    title: "webui-test-1",
    options: { body: "Finished, waiting for you", tag: "hw-webui-test-1-w1:t1:p1", renotify: true, icon: "./icon-192.png", data: { session: "webui-test-1", tab: "w1:t1" } },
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

// ---- usage alerts ----
import { USAGE_WINDOWS } from "../../src/shared/push.ts";

const LABELS: Record<string, string> = { claude5h: "Claude 5-hour limit", claude7d: "Claude 7-day limit", ollamaSession: "Ollama session limit", ollamaWeek: "Ollama weekly limit", ollamaCredits: "Ollama credits" };

for (const w of USAGE_WINDOWS) {
  for (const pct of [0, 90, 100]) {
    test(`usage: ${w} at ${pct} % -> exactly one notification with the fixed label, tag hw-usage-${w}, no data`, async () => {
      const f = load();
      await push(f, { v: 1, kind: "usage", window: w, pct });
      assert.deepEqual(f.shown[0], { title: "herdr", options: { body: `${LABELS[w]}: ${pct} % used`, tag: `hw-usage-${w}`, renotify: true, icon: "./icon-192.png" } });
      assert.ok(!("data" in f.shown[0].options));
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
  assert.equal(f.shown[0].options.icon, "./icon-192.png");
});

test("usage: a rejecting or throwing showNotification still leaves exactly one call", async () => {
  await push(load({ showRejects: true }), { v: 1, kind: "usage", window: "ollamaWeek", pct: 95 });
  await push(load({ showThrows: true }), { v: 1, kind: "usage", window: "ollamaWeek", pct: 95 });
});

test("usage: a click on a usage notification (no data) posts no message; with no window it opens ./", async () => {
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

test("usage: the branch sits AFTER the v === 1 check and BEFORE the KINDS membership check; the tag comes from the validated map key", () => {
  const i = source.indexOf("d.v !== 1");
  const u = source.indexOf('d.kind === "usage"');
  const k = source.indexOf("Object.hasOwn(KINDS, d.kind)");
  assert.ok(i > 0 && u > i && k > u, "order of the checks");
  assert.match(source, /tag: `hw-usage-\$\{d\.window\}`/);
  assert.doesNotMatch(source.slice(u, k), /data:|d\.url|d\.title|d\.body|d\.icon/);
});
