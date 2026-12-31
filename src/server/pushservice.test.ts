import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPushService } from "./pushservice.ts";
import { createPushStore } from "./pushstore.ts";
import type { PushSender, SendOptions, SendOutcome } from "./pushsender.ts";
import type { Budget } from "./notify.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const EP = (i: number) => `https://fcm.googleapis.com/fcm/send/dev${i}`;
const P256 = "A".repeat(87);
const AUTH = "B".repeat(22);

interface Audit { event: string; fields: Record<string, string | number> }
interface SendRec { endpoint: string; p256dh: string; auth: string; payload: string; options: SendOptions }

function fakeSender(o: { outcomes?: Record<string, SendOutcome>; throwOn?: string; delayMs?: number } = {}) {
  const calls: SendRec[] = [];
  let inflight = 0;
  let peak = 0;
  const sender: PushSender = {
    send: async (t, payload, options) => {
      calls.push({ endpoint: t.endpoint, p256dh: t.p256dh, auth: t.auth, payload, options });
      inflight += 1;
      if (inflight > peak) peak = inflight;
      await new Promise((r) => setTimeout(r, o.delayMs ?? 10));
      inflight -= 1;
      if (o.throwOn === t.endpoint) throw new Error("boom");
      return o.outcomes?.[t.endpoint] ?? "ok";
    },
  };
  return { sender, calls, peak: () => peak };
}

function makeEnv(o: { outcomes?: Record<string, SendOutcome>; throwOn?: string; delayMs?: number; unavailable?: boolean; publicKey?: string; now?: () => number } = {}) {
  const dir = tmpDir("pushservice-");
  dirs.push(dir);
  const store = createPushStore({ dir, fingerprint: "fp1", log: () => {} });
  const fake = o.unavailable ? undefined : fakeSender(o);
  const audits: Audit[] = [];
  let budgetAllow = true;
  let budgetTaken = 0;
  const budget: Budget = { take: () => { budgetTaken += 1; return budgetAllow; } };
  const service = createPushService({
    store,
    sender: fake?.sender,
    publicKey: o.publicKey,
    audit: (event, fields) => audits.push({ event, fields }),
    budget,
    now: o.now,
  });
  return {
    store, audits, service,
    calls: fake?.calls ?? [],
    peak: fake?.peak ?? (() => 0),
    addDevices: (n: number) => { for (let i = 0; i < n; i++) assert.equal(store.add({ endpoint: EP(i), p256dh: P256, auth: AUTH }), "ok"); },
    budgetTaken: () => budgetTaken,
    denyBudget: () => { budgetAllow = false; },
  };
}

const alert = (kind: "blocked" | "finished" = "finished", o: { session?: string; tab?: string; pane?: string } = {}) =>
  ({ kind, session: o.session ?? "webui-test-1", tab: o.tab ?? "w1:t1", pane: o.pane ?? "w1:p1" });

test("deliver with no devices: sender never called, no audit line", async () => {
  const e = makeEnv();
  await e.service.deliver(alert());
  assert.equal(e.calls.length, 0);
  assert.equal(e.audits.length, 0);
});

test("10 devices: at most 3 sends in flight at once", async () => {
  const e = makeEnv({ delayMs: 25 });
  e.addDevices(10);
  await e.service.deliver(alert());
  assert.equal(e.calls.length, 10);
  assert.ok(e.peak() <= 3, `peak ${e.peak()} must stay at most 3`); // DNS runs on libuv's shared thread pool
  assert.ok(e.peak() > 1, "the fan-out must not be serial");
});

test("gone removes only that endpoint and audits it", async () => {
  const e = makeEnv({ outcomes: { [EP(1)]: "gone" } });
  e.addDevices(3);
  await e.service.deliver(alert());
  assert.equal(e.store.has(EP(1)), false);
  assert.equal(e.store.has(EP(0)), true);
  assert.equal(e.store.has(EP(2)), true);
  assert.deepEqual(e.audits, [
    { event: "push_sent", fields: { kind: "finished", devices: 3, ok: 2, gone: 1, failed: 0 } },
    { event: "push_pruned", fields: { count: 1 } },
  ]);
});

test("rejected removes a device only when another device of the fan-out answered ok or gone", async () => {
  // another device answered ok: the rejected one is removed
  const a = makeEnv({ outcomes: { [EP(0)]: "rejected", [EP(1)]: "ok" } });
  a.addDevices(2);
  await a.service.deliver(alert());
  assert.equal(a.store.has(EP(0)), false);
  assert.equal(a.store.has(EP(1)), true);
  assert.deepEqual(a.audits, [
    { event: "push_sent", fields: { kind: "finished", devices: 2, ok: 1, gone: 1, failed: 0 } },
    { event: "push_pruned", fields: { count: 1 } },
  ]);

  // every device rejected: nothing is removed, the tripwire audits (pinned)
  const b = makeEnv({ outcomes: { [EP(0)]: "rejected", [EP(1)]: "rejected" } });
  b.addDevices(2);
  await b.service.deliver(alert());
  assert.equal(b.store.has(EP(0)), true);
  assert.equal(b.store.has(EP(1)), true);
  assert.deepEqual(b.audits, [
    { event: "push_dropped", fields: { why: "all_rejected" } },
    { event: "push_sent", fields: { kind: "finished", devices: 2, ok: 0, gone: 0, failed: 2 } },
  ]);

  // a single rejected device: nothing is removed either
  const c = makeEnv({ outcomes: { [EP(0)]: "rejected" } });
  c.addDevices(1);
  await c.service.deliver(alert());
  assert.equal(c.store.has(EP(0)), true);
  assert.ok(c.audits.some((x) => x.event === "push_dropped" && x.fields.why === "all_rejected"));

  // another device answered gone (not ok): that also unlocks the removal
  const d = makeEnv({ outcomes: { [EP(0)]: "rejected", [EP(1)]: "gone" } });
  d.addDevices(2);
  await d.service.deliver(alert());
  assert.equal(d.store.has(EP(0)), false);
  assert.equal(d.store.has(EP(1)), false);
  assert.deepEqual(d.audits, [
    { event: "push_sent", fields: { kind: "finished", devices: 2, ok: 0, gone: 2, failed: 0 } },
    { event: "push_pruned", fields: { count: 2 } },
  ]);
});

test("failed outcomes (network, 429, 5xx, timeout) delete nothing", async () => {
  const e = makeEnv({ outcomes: { [EP(0)]: "failed", [EP(1)]: "ok" } });
  e.addDevices(2);
  await e.service.deliver(alert());
  assert.equal(e.store.has(EP(0)), true);
  assert.equal(e.store.has(EP(1)), true);
  assert.equal(e.audits.some((x) => x.event === "push_pruned"), false);
  assert.deepEqual(e.audits, [
    { event: "push_sent", fields: { kind: "finished", devices: 2, ok: 1, gone: 0, failed: 1 } },
  ]);
});

test("a sender that rejects or throws counts as failed and deliver still resolves", async () => {
  const e = makeEnv({ throwOn: EP(0) });
  e.addDevices(2);
  await e.service.deliver(alert());
  assert.equal(e.store.has(EP(0)), true);
  assert.deepEqual(e.audits, [
    { event: "push_sent", fields: { kind: "finished", devices: 2, ok: 1, gone: 0, failed: 1 } },
  ]);
});

test("urgency high for blocked, normal for finished and test; ttl 3600", async () => {
  const e = makeEnv();
  e.addDevices(1);
  await e.service.deliver(alert("blocked"));
  assert.equal(e.calls[e.calls.length - 1].options.urgency, "high");
  assert.equal(e.calls[e.calls.length - 1].options.ttl, 3600);
  await e.service.deliver(alert("finished"));
  assert.equal(e.calls[e.calls.length - 1].options.urgency, "normal");
  await e.service.test(EP(0));
  assert.equal(e.calls[e.calls.length - 1].options.urgency, "normal");
});

test("payload parses to the 5 fixed keys with no other text", async () => {
  const e = makeEnv();
  e.addDevices(2);
  await e.service.deliver(alert("finished", { session: "webui-test-1", tab: "w2:t2", pane: "w2:p3" }));
  assert.equal(e.calls.length, 2);
  for (const c of e.calls) {
    assert.deepEqual(JSON.parse(c.payload), { v: 1, kind: "finished", session: "webui-test-1", tab: "w2:t2", pane: "w2:p3" });
    assert.ok(c.payload.length < 512);
  }
});

test("a pane id failing validation: push_dropped bad_id, sender not called", async () => {
  const e = makeEnv();
  e.addDevices(2);
  await e.service.deliver(alert("finished", { pane: "w1:p1;rm" }));
  assert.equal(e.calls.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "bad_id" } }]);
});

test("no audit line ever contains an endpoint, its path, p256dh or auth", async () => {
  const e = makeEnv({ outcomes: { [EP(1)]: "gone", [EP(2)]: "rejected" } });
  e.addDevices(3);
  assert.equal(e.service.add({ endpoint: EP(9), p256dh: P256, auth: AUTH }), "ok");
  await e.service.deliver(alert());
  await e.service.test(EP(0));
  assert.equal(e.service.remove(EP(9)), true);
  assert.ok(e.audits.length >= 3);
  const text = JSON.stringify(e.audits);
  assert.ok(!text.includes("fcm.googleapis.com"), "endpoint host in audit");
  assert.ok(!text.includes("googleapis"), "endpoint in audit");
  assert.ok(!text.includes("/fcm/send"), "endpoint path in audit");
  assert.ok(!text.includes(P256), "p256dh in audit");
  assert.ok(!text.includes(AUTH), "auth in audit");
});

test("unavailable service: add is unavailable, state has no key, deliver calls nothing", async () => {
  const e = makeEnv({ unavailable: true, publicKey: "K".repeat(87) });
  assert.equal(e.service.available(), false);
  assert.equal(e.service.add({ endpoint: EP(0), p256dh: P256, auth: AUTH }), "unavailable");
  assert.equal(e.store.has(EP(0)), false);
  assert.deepEqual(e.service.state(), { available: false, subscribed: false });
  assert.equal("publicKey" in e.service.state(), false);
  e.addDevices(1); // straight into the store
  await e.service.deliver(alert());
  assert.equal(e.audits.length, 0);
});

test("available service: state carries the public key and per-endpoint subscription", async () => {
  const e = makeEnv({ publicKey: "K".repeat(87) });
  assert.equal(e.service.available(), true);
  assert.deepEqual(e.service.state(), { available: true, publicKey: "K".repeat(87), subscribed: false });
  assert.equal(e.service.add({ endpoint: EP(0), p256dh: P256, auth: AUTH }), "ok");
  assert.deepEqual(e.service.state(EP(0)), { available: true, publicKey: "K".repeat(87), subscribed: true });
  assert.equal(e.service.count(), 1);
  assert.equal(e.service.remove(EP(0)), true);
  assert.equal(e.service.remove(EP(0)), false);
  assert.equal(e.service.count(), 0);
  e.addDevices(2);
  assert.equal(e.service.removeAll(), 2);
  assert.equal(e.service.removeAll(), 0);
});

test("test: unknown, limit, ok, failed and the gone/rejected pruning rule", async () => {
  // unknown endpoint: no budget touch, no send
  const e = makeEnv();
  e.addDevices(1);
  assert.equal(await e.service.test("https://fcm.googleapis.com/fcm/send/none"), "unknown");
  assert.equal(e.budgetTaken(), 0);
  assert.equal(e.calls.length, 0);
  assert.equal(e.audits.length, 0);

  // exhausted budget: limit, no send
  e.denyBudget();
  assert.equal(await e.service.test(EP(0)), "limit");
  assert.equal(e.budgetTaken(), 1);
  assert.equal(e.calls.length, 0);
  assert.equal(e.audits.length, 0);

  // ok: one test payload to that endpoint only
  const e2 = makeEnv();
  e2.addDevices(2);
  assert.equal(await e2.service.test(EP(0)), "ok");
  assert.equal(e2.calls.length, 1);
  assert.equal(e2.calls[0].endpoint, EP(0));
  assert.deepEqual(JSON.parse(e2.calls[0].payload), { v: 1, kind: "test" });
  assert.deepEqual(e2.audits, [
    { event: "push_sent", fields: { kind: "test", devices: 1, ok: 1, gone: 0, failed: 0 } },
  ]);

  // failed outcome: failed
  const e3 = makeEnv({ outcomes: { [EP(0)]: "failed" } });
  e3.addDevices(1);
  assert.equal(await e3.service.test(EP(0)), "failed");

  // rejected: failed and the endpoint is kept (one device, tripwire holds)
  const e4 = makeEnv({ outcomes: { [EP(0)]: "rejected" } });
  e4.addDevices(1);
  assert.equal(await e4.service.test(EP(0)), "failed");
  assert.equal(e4.store.has(EP(0)), true);
  assert.equal(e4.audits.some((x) => x.event === "push_pruned"), false);

  // gone: the endpoint is pruned, but nothing was delivered -> failed
  const e5 = makeEnv({ outcomes: { [EP(0)]: "gone" } });
  e5.addDevices(2);
  assert.equal(await e5.service.test(EP(0)), "failed");
  assert.equal(e5.store.has(EP(0)), false);
  assert.equal(e5.store.has(EP(1)), true);
  assert.ok(e5.audits.some((x) => x.event === "push_pruned" && x.fields.count === 1));
  assert.ok(e5.audits.some((x) => x.event === "push_sent" && x.fields.kind === "test" && x.fields.gone === 1));
});

test("the send queue is global: 10 parallel delivers of 5 devices never exceed 3 in flight", async () => {
  const e = makeEnv({ delayMs: 20 });
  e.addDevices(5);
  await Promise.all(Array.from({ length: 10 }, () => e.service.deliver(alert()))); // never throws
  assert.equal(e.calls.length, 50);
  assert.ok(e.peak() <= 3, `peak ${e.peak()} must stay at most 3 across concurrent delivers`);
  assert.ok(e.peak() > 1, "the fan-out must not be serial");
  const sent = e.audits.filter((x) => x.event === "push_sent");
  assert.equal(sent.length, 10); // one correct line per deliver
  for (const s of sent) assert.deepEqual(s.fields, { kind: "finished", devices: 5, ok: 5, gone: 0, failed: 0 });
});

test("server-wide test cooldown: a second test within 10 s is limited before touching the budget", async () => {
  let t = 0;
  const e = makeEnv({ now: () => t });
  e.addDevices(1);
  assert.equal(await e.service.test(EP(0)), "ok");
  const taken = e.budgetTaken();
  assert.equal(await e.service.test(EP(0)), "limit"); // the server-wide gate, not the budget
  assert.equal(e.budgetTaken(), taken); // it fired BEFORE the budget
  t = 10_000;
  assert.equal(await e.service.test(EP(0)), "ok");
  assert.equal(e.budgetTaken(), taken + 1);
});

// ---- deliverUsage (usage alert spec) -----------------------------------------------------------------------------------------------

test("deliverUsage reaches every device with a fixed payload and urgency normal; audit push_sent kind usage", async () => {
  const e = makeEnv();
  e.addDevices(3);
  await e.service.deliverUsage("claude5h", 95);
  assert.equal(e.calls.length, 3);
  for (const c of e.calls) {
    assert.deepEqual(JSON.parse(c.payload), { v: 1, kind: "usage", window: "claude5h", pct: 95 });
    assert.deepEqual(Object.keys(JSON.parse(c.payload)).sort(), ["kind", "pct", "v", "window"]);
    assert.deepEqual(c.options, { ttl: 3600, urgency: "normal" });
  }
  assert.deepEqual(e.audits, [{ event: "push_sent", fields: { kind: "usage", devices: 3, ok: 3, gone: 0, failed: 0 } }]);
});

test("deliverUsage with no device or an unavailable service: silent, nothing sent", async () => {
  const none = makeEnv();
  await none.service.deliverUsage("claude7d", 91);
  assert.equal(none.calls.length, 0);
  assert.deepEqual(none.audits, []);
  const off = makeEnv({ unavailable: true });
  off.addDevices(1);
  await off.service.deliverUsage("claude7d", 91);
  assert.deepEqual(off.audits, []);
});

test("deliverUsage with an invalid window or percent: push_dropped bad_payload, sender not called", async () => {
  const e = makeEnv();
  e.addDevices(2);
  for (const [w, p] of [["__proto__", 90], ["nope", 90], ["claude5h", 90.5], ["claude5h", 101], ["claude5h", NaN]] as const) {
    await e.service.deliverUsage(w as never, p);
  }
  assert.equal(e.calls.length, 0);
  assert.equal(e.audits.length, 5);
  assert.ok(e.audits.every((a) => a.event === "push_dropped" && a.fields.why === "bad_payload"));
});

test("deliverUsage swallows a rejecting sender", async () => {
  const e = makeEnv({ throwOn: EP(0) });
  e.addDevices(2);
  await e.service.deliverUsage("ollamaCredits", 92);
  assert.deepEqual(e.audits, [{ event: "push_sent", fields: { kind: "usage", devices: 2, ok: 1, gone: 0, failed: 1 } }]);
});

// ONE table over both entry points: the prune/tripwire rules must be identical
const entries: [string, "finished" | "usage", (s: ReturnType<typeof makeEnv>["service"]) => Promise<void>][] = [
  ["deliver", "finished", (s) => s.deliver(alert())],
  ["deliverUsage", "usage", (s) => s.deliverUsage("claude5h", 95)],
];
for (const [name, kind, run] of entries) {
  test(`${name}: gone prunes, rejected only with a good sibling, otherwise all_rejected, failed deletes nothing`, async () => {
    const g = makeEnv({ outcomes: { [EP(1)]: "gone" } });
    g.addDevices(3);
    await run(g.service);
    assert.equal(g.store.has(EP(1)), false);
    assert.deepEqual(g.audits, [{ event: "push_sent", fields: { kind, devices: 3, ok: 2, gone: 1, failed: 0 } }, { event: "push_pruned", fields: { count: 1 } }]);

    const a = makeEnv({ outcomes: { [EP(0)]: "rejected", [EP(1)]: "ok" } });
    a.addDevices(2);
    await run(a.service);
    assert.equal(a.store.has(EP(0)), false);
    assert.deepEqual(a.audits, [{ event: "push_sent", fields: { kind, devices: 2, ok: 1, gone: 1, failed: 0 } }, { event: "push_pruned", fields: { count: 1 } }]);

    const b = makeEnv({ outcomes: { [EP(0)]: "rejected", [EP(1)]: "rejected" } });
    b.addDevices(2);
    await run(b.service);
    assert.equal(b.store.list().length, 2);
    assert.deepEqual(b.audits, [{ event: "push_dropped", fields: { why: "all_rejected" } }, { event: "push_sent", fields: { kind, devices: 2, ok: 0, gone: 0, failed: 2 } }]);

    const f = makeEnv({ outcomes: { [EP(0)]: "failed", [EP(1)]: "ok" } });
    f.addDevices(2);
    await run(f.service);
    assert.equal(f.store.list().length, 2);
    assert.deepEqual(f.audits, [{ event: "push_sent", fields: { kind, devices: 2, ok: 1, gone: 0, failed: 1 } }]);
  });
}

test("deliverUsage shares the global send queue (never more than 3 in flight with a deliver running)", async () => {
  const e = makeEnv({ delayMs: 40 });
  e.addDevices(5);
  await Promise.all([e.service.deliver(alert()), e.service.deliverUsage("claude5h", 95), e.service.deliverUsage("claude7d", 95)]);
  assert.ok(e.peak() <= 3, `peak ${e.peak()}`);
  assert.equal(e.calls.length, 15);
});

test("no usage audit line contains an endpoint, a path or a key", async () => {
  const e = makeEnv({ outcomes: { [EP(1)]: "gone", [EP(2)]: "rejected" } });
  e.addDevices(3);
  await e.service.deliverUsage("ollamaWeek", 93);
  const text = JSON.stringify(e.audits);
  for (const bad of ["googleapis", "/fcm/send", P256, AUTH]) assert.equal(text.includes(bad), false, bad);
});

// --- activity seq (activity feed spec, T3): the alert's seq rides into the payload; without it, byte-identical ---

test("deliver and deliverUsage carry the alert's seq; without one both are byte-identical to today's", async () => {
  const e = makeEnv();
  e.addDevices(2);
  await e.service.deliver({ ...alert("blocked"), seq: 9 });
  assert.equal(e.calls.length, 2);
  assert.ok(e.calls.every((c) => c.payload.endsWith('"seq":9}')), e.calls[0]!.payload);
  await e.service.deliverUsage("ollamaWeek", 95, 4);
  assert.ok(e.calls.slice(2).every((c) => c.payload === '{"v":1,"kind":"usage","window":"ollamaWeek","pct":95,"seq":4}'));
  const before = e.calls.length;
  await e.service.deliver(alert("finished"));
  await e.service.deliverUsage("claude5h", 90);
  const tail = e.calls.slice(before);
  assert.equal(tail.length, 4, "2 devices x 2 delivers");
  assert.ok(tail.every((c) => !c.payload.includes("seq")), "no seq key without one");
  assert.equal(tail[0]!.payload, '{"v":1,"kind":"finished","session":"webui-test-1","tab":"w1:t1","pane":"w1:p1"}');
  assert.equal(tail[2]!.payload, '{"v":1,"kind":"usage","window":"claude5h","pct":90}');
});

// --- deliverBudget (spend limits spec, T4): the fixed-vocabulary budget payload, same fan-out ---

test("deliverBudget sends one payload and audits push_sent kind budget", async () => {
  const e = makeEnv();
  e.addDevices(1);
  const ok = await e.service.deliverBudget({ kind: "warn", session: "s1", limit: 12 });
  assert.equal(ok, true);
  assert.equal(e.calls.length, 1);
  assert.equal(e.calls[0]!.payload, '{"v":1,"kind":"budget","state":"warn","session":"s1","limit":1200}', "the limit becomes integer cents");
  assert.equal(e.calls[0]!.options.urgency, "normal");
  const sent = e.audits.find((a) => a.event === "push_sent");
  assert.ok(sent !== undefined && sent.fields.kind === "budget" && sent.fields.devices === 1);
});

test("deliverBudget: no subscription returns false and audits nothing", async () => {
  const e = makeEnv();
  const ok = await e.service.deliverBudget({ kind: "reached", session: "s1", limit: 12 });
  assert.equal(ok, false);
  assert.equal(e.calls.length, 0);
  assert.deepEqual(e.audits, [], "no device: no payload, no traffic, no audit (anti-goal)");
});

test("deliverBudget: unavailable returns false", async () => {
  const e = makeEnv({ unavailable: true });
  e.addDevices(2);
  const ok = await e.service.deliverBudget({ kind: "reached", session: "s1", limit: 12 });
  assert.equal(ok, false);
  assert.equal(e.calls.length, 0);
});

test("deliverBudget: a bad session or limit is dropped with push_dropped and returns false", async () => {
  const e = makeEnv();
  e.addDevices(1);
  for (const bad of [
    { kind: "warn" as const, session: "", limit: 12 },
    { kind: "warn" as const, session: "a".repeat(81), limit: 12 },
    { kind: "warn" as const, session: "s1", limit: 0 },
    { kind: "warn" as const, session: "s1", limit: -5 },
    { kind: "warn" as const, session: "s1", limit: Number.NaN },
    { kind: "warn" as const, session: "s1", limit: 10_000_001 },
  ]) {
    const ok = await e.service.deliverBudget(bad);
    assert.equal(ok, false, JSON.stringify(bad));
  }
  assert.equal(e.calls.length, 0);
  const drops = e.audits.filter((a) => a.event === "push_dropped");
  assert.equal(drops.length, 6);
  assert.ok(drops.every((a) => a.fields.why === "bad_payload"));
});

test("deliverBudget: a throwing or failed sender returns false (the alert retries), never throws out", async () => {
  const e = makeEnv({ throwOn: EP(0) });
  e.addDevices(1);
  const ok = await e.service.deliverBudget({ kind: "reached", session: "s1", limit: 12 });
  assert.equal(ok, false, "a payload that did not reach a sender is not delivered");
  const e2 = makeEnv({ outcomes: { [EP(0)]: "failed" } });
  e2.addDevices(1);
  assert.equal(await e2.service.deliverBudget({ kind: "reached", session: "s1", limit: 12 }), false);
});


// --- lc113-a2: decision alerts (asked / result) ----------------------------------------------

test("[lc113-a2] deliverDecision: asked high urgency, result normal, both 12 h TTL and fixed payloads", async () => {
  const e = makeEnv();
  e.addDevices(1);
  await e.service.deliverDecision({ kind: "asked", session: "shop" });
  assert.deepEqual(JSON.parse(e.calls[0]!.payload), { v: 1, kind: "asked", session: "shop" });
  assert.equal(e.calls[0]!.options.urgency, "high");
  assert.equal(e.calls[0]!.options.ttl, 43_200);
  assert.deepEqual(e.audits.at(-1), { event: "push_sent", fields: { kind: "asked", devices: 1, ok: 1, gone: 0, failed: 0 } });
  await e.service.deliverDecision({ kind: "result", session: "shop", a: "abcdef12" });
  assert.deepEqual(JSON.parse(e.calls[1]!.payload), { v: 1, kind: "result", session: "shop", a: "abcdef12" });
  assert.equal(e.calls[1]!.options.urgency, "normal");
  assert.equal(e.calls[1]!.options.ttl, 43_200);
  assert.deepEqual(e.audits.at(-1), { event: "push_sent", fields: { kind: "result", devices: 1, ok: 1, gone: 0, failed: 0 } });
});

test("[lc113-a2] deliverDecision: bad payload is dropped, no device or unavailable is silent, sender throws never escapes", async () => {
  const e = makeEnv();
  e.addDevices(1);
  await e.service.deliverDecision({ kind: "result", session: "shop", a: "BAD" });
  assert.equal(e.calls.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "bad_payload" } }]);

  const none = makeEnv();
  await none.service.deliverDecision({ kind: "asked", session: "shop" });
  assert.equal(none.calls.length, 0);
  assert.equal(none.audits.length, 0);

  const off = makeEnv({ unavailable: true });
  off.addDevices(1);
  await off.service.deliverDecision({ kind: "asked", session: "shop" });
  assert.equal(off.audits.length, 0);

  const boom = makeEnv({ throwOn: EP(0) });
  boom.addDevices(1);
  await boom.service.deliverDecision({ kind: "asked", session: "shop" });
  assert.deepEqual(boom.audits, [{ event: "push_sent", fields: { kind: "asked", devices: 1, ok: 0, gone: 0, failed: 1 } }]);
});

test("[af2-edge A6-3] a dead login's subscription is pruned before fan-out; legacy subscriptions still receive alerts", async () => {
  const LOGIN_A = "a".repeat(64);
  const LOGIN_B = "b".repeat(64);
  const dir = tmpDir("pushservice-login-");
  dirs.push(dir);
  const store = createPushStore({ dir, fingerprint: "fp1", log: () => {} });
  const sender = fakeSender();
  const audits: Audit[] = [];
  const service = createPushService({ store, sender: sender.sender, audit: (e, f) => audits.push({ event: e, fields: f }), budget: { take: () => true } });
  let alive = new Set([LOGIN_A]);
  service.setLoginAlive((k) => alive.has(k));
  assert.equal(service.add({ endpoint: EP(0), p256dh: P256, auth: AUTH }, LOGIN_A), "ok");
  assert.equal(service.add({ endpoint: EP(1), p256dh: P256, auth: AUTH }, LOGIN_B), "ok");
  assert.equal(service.add({ endpoint: EP(2), p256dh: P256, auth: AUTH }), "ok"); // legacy no-login
  await service.deliver(alert());
  assert.deepEqual(sender.calls.map((c) => c.endpoint).sort(), [EP(0), EP(2)].sort(), "the dead login gets nothing; live and legacy do");
  assert.equal(store.has(EP(1)), false, "the dead login's subscription was pruned");
  assert.equal(store.has(EP(2)), true, "the legacy subscription survives");
  assert.equal(service.state(EP(1)).subscribed, false);
  alive = new Set();
  assert.equal(await service.test(EP(0)), "unknown", "a dead login's endpoint cannot be tested");
  assert.equal(sender.calls.some((c) => c.endpoint === EP(0) && JSON.parse(c.payload).kind === "test"), false);
  assert.equal(store.has(EP(0)), false, "the dead login's remaining subscription was pruned on test()");
  assert.equal(service.add({ endpoint: EP(3), p256dh: P256, auth: AUTH }, LOGIN_A), "ok");
  assert.equal(service.removeLogin(LOGIN_A), 1);
  assert.equal(store.has(EP(3)), false);
  assert.equal(store.has(EP(2)), true, "removeLogin leaves legacy subscriptions alone");
});

test("[af2-edge-r rev9] add drops dead-login subscriptions first so the cap frees up", () => {
  const LOGIN_A = "a".repeat(64);
  const dir = tmpDir("pushservice-addprune-");
  dirs.push(dir);
  const store = createPushStore({ dir, fingerprint: "fp1", log: () => {} });
  for (let i = 0; i < 20; i++) assert.equal(store.add({ endpoint: EP(i), p256dh: P256, auth: AUTH }, LOGIN_A), "ok");
  const sender = fakeSender();
  const audits: Audit[] = [];
  const service = createPushService({ store, sender: sender.sender, audit: (e, f) => audits.push({ event: e, fields: f }), budget: { take: () => true } });
  service.setLoginAlive(() => false);
  assert.equal(service.add({ endpoint: EP(20), p256dh: P256, auth: AUTH }), "ok", "dead entries are dropped before the cap check");
  assert.equal(store.has(EP(0)), false);
  assert.equal(store.has(EP(20)), true);
  assert.deepEqual(audits, [{ event: "push_pruned", fields: { count: 20 } }]);
});

test("[af2-edge-r sec P2-4] before login liveness is bound only login-less subscriptions count and nothing is pruned", async () => {
  const LOGIN_A = "a".repeat(64);
  const dir = tmpDir("pushservice-unbound-");
  dirs.push(dir);
  const store = createPushStore({ dir, fingerprint: "fp1", log: () => {} });
  const sender = fakeSender();
  const audits: Audit[] = [];
  const service = createPushService({ store, sender: sender.sender, audit: (e, f) => audits.push({ event: e, fields: f }), budget: { take: () => true } });
  assert.equal(service.add({ endpoint: EP(0), p256dh: P256, auth: AUTH }, LOGIN_A), "ok");
  assert.equal(service.add({ endpoint: EP(1), p256dh: P256, auth: AUTH }), "ok");
  await service.deliver(alert());
  assert.deepEqual(sender.calls.map((c) => c.endpoint), [EP(1)], "only the login-less subscription is alerted until the check is bound");
  assert.equal(store.has(EP(0)), true, "nothing is pruned while the login check is unbound");
  assert.equal(audits.some((a) => a.event === "push_pruned"), false);
  assert.equal(service.state(EP(0)).subscribed, false);
  assert.equal(service.state(EP(1)).subscribed, true);
  assert.equal(await service.test(EP(0)), "unknown", "a login-bound endpoint cannot be tested before the check is bound");
  assert.equal(store.has(EP(0)), true);
  assert.equal(service.add({ endpoint: EP(2), p256dh: P256, auth: AUTH }), "ok");
  assert.equal(store.has(EP(0)), true, "add() prunes nothing while the check is unbound");
});

// ---- [w114e39fb-b10] deliverAgent -----------------------------------------------------------------------------------------

test("deliverAgent says only that something waits, at most once in five minutes", async () => {
  let t = 1_000_000;
  const e = makeEnv({ now: () => t });
  await e.service.deliverAgent(); // no device: nothing, and the five minutes do not start
  e.addDevices(2);
  await e.service.deliverAgent();
  assert.equal(e.calls.length, 2);
  for (const c of e.calls) assert.deepEqual(JSON.parse(c.payload), { v: 1, kind: "agent" });
  t += 299_000;
  await e.service.deliverAgent();
  assert.equal(e.calls.length, 2);
  t += 1_000;
  await e.service.deliverAgent();
  assert.equal(e.calls.length, 4);
});
