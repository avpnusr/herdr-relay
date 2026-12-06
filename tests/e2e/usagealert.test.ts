// E2E for the usage alerts (spec docs/superpowers/specs/2026-12-05-usage-alerts-design.md).
// Every test starts its OWN harness app (a fresh detector memory, a fresh 3-per-hour cap, its own push store), one after the other: they share RUN_ID and stop() sweeps the
// run's throwaways. The app runs with HOME=<h.home>, so its Claude cache file is <h.home>/.cache/herdr-webui/claude-usage.json: the harness's own file, never the owner's.
// No key file is configured, so Ollama is never contacted. The fake push device has a valid-looking endpoint on an allowlisted host but a p256dh that is NOT a curve point:
// the server's sender fails in the encryption step, before any request, so nothing leaves the host (`push_sent ... ok:0 failed:1` is the proof).
// The notifier also watches the owner's REAL sessions: only `kind:"usage"` lines are looked at here, so a foreign finished alert changes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rawClient, sleep, startHarness, waitUntil, type Harness, type RawClient } from "./harness.ts";

const H = 3600;
const ZERO_POINT = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString("base64url"); // 87 chars, 0x04 + 64 zero bytes: not a curve point
const AUTH = Buffer.alloc(16, 7).toString("base64url"); // 22 chars
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e-usage-device-secret";

interface Window { utilization: number; resetsAt: number }
interface App {
  h: Harness;
  /** Writes the harness's Claude cache file and pokes the server's usage service (a fresh connection's first usage.sub reads the file at once). */
  write(w: { "5h"?: Window; "7d"?: Window }, o?: { updatedAt?: number }): Promise<void>;
  put(key: string, value: unknown): Promise<void>;
  /** push_sent lines of kind usage / any audit event */
  usageSent(): Record<string, unknown>[];
  audit(event: string): Record<string, unknown>[];
  frames: Record<string, unknown>[];
}

const nowS = (): number => Math.floor(Date.now() / 1000);
let writeSeq = 0;

async function withApp(fn: (a: App) => Promise<void>): Promise<void> {
  const h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" } });
  const raws: RawClient[] = [];
  try {
    const dir = join(h.home, ".cache", "herdr-webui");
    mkdirSync(dir, { recursive: true });
    const c = await rawClient(h);
    raws.push(c);
    const audit = (event: string): Record<string, unknown>[] =>
      h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
    c.send({ t: "settings.sub" });
    await waitUntil("the first settings push", () => c.msgs.some((m) => m.t === "settings"), 10_000);
    // the one fake device
    c.send({ t: "push.add", endpoint: ENDPOINT, p256dh: ZERO_POINT, auth: AUTH });
    await waitUntil("the fake device to be stored", () => c.msgs.some((m) => m.t === "push.state" && m.subscribed === true), 10_000);
    const app: App = {
      h,
      frames: c.msgs,
      async write(w, o = {}) {
        writeSeq += 1;
        writeFileSync(join(dir, "claude-usage.json"), JSON.stringify({ updatedAt: (o.updatedAt ?? nowS()) + (writeSeq % 2) * 0.001, windows: w })); // a new mtime AND a changing body every time
        await sleep(20);
        const p = await rawClient(h); // the first usage.sub of a connection polls the file now
        raws.push(p);
        p.send({ t: "usage.sub" });
        await sleep(300);
      },
      async put(key, value) {
        const before = c.msgs.length;
        c.send({ t: "settings.put", key, value });
        await waitUntil(`the ${key} put to be answered`, () => c.msgs.slice(before).some((m) => m.t === "settings"), 5000);
        await sleep(600); // the settings limiter allows 2 per second
      },
      usageSent: () => audit("push_sent").filter((o) => o.kind === "usage"),
      audit,
    };
    await fn(app);
  } finally {
    for (const r of raws) r.close();
    await h.stop();
  }
}

const high = (resetsAt = nowS() + 3 * H, utilization = 0.95): { "5h": Window; "7d": Window } => ({ "5h": { utilization, resetsAt }, "7d": { utilization: 0.1, resetsAt: nowS() + 72 * H } });

// ---- a: one alert per window ------------------------------------------------------------------------------------------------------

test("usage alert (a): 95 % sends exactly ONE usage push; rewriting the same window for 25 s sends nothing more", async () => {
  await withApp(async (a) => {
    const resetsAt = nowS() + 3 * H;
    await a.write(high(resetsAt));
    await waitUntil("one usage push_sent", () => a.usageSent().length === 1, 15_000);
    const line = a.usageSent()[0];
    assert.equal(line.devices, 1);
    assert.equal(line.ok, 0, "the fake key cannot be delivered");
    assert.equal(line.failed, 1);
    for (let i = 0; i < 5; i++) { // 5 rewrites over ~25 s: new mtime and updatedAt, the same window, still above 90 %
      await sleep(5000);
      await a.write(high(resetsAt, 0.95 + (i % 2) * 0.01));
    }
    assert.equal(a.usageSent().length, 1, "no repeat for the same window");
  });
});

// ---- b: a new period ------------------------------------------------------------------------------------------------------------

test("usage alert (b): the same window with resetsAt +2 h (still within the 5-hour cap) and still 95 % alerts a second time", async () => {
  await withApp(async (a) => {
    const resetsAt = nowS() + 3 * H;
    await a.write(high(resetsAt));
    await waitUntil("the first alert", () => a.usageSent().length === 1, 15_000);
    await sleep(1500);
    await a.write(high(resetsAt + 2 * H)); // 5 h ahead: a real 5-hour window never ends further out (RESET_AHEAD_MS caps it at 6 h)
    await waitUntil("the second alert", () => a.usageSent().length === 2, 15_000);
    await sleep(2000);
    assert.equal(a.usageSent().length, 2);
  });
});

// ---- c: the switch --------------------------------------------------------------------------------------------------------------

test("usage alert (c): switched off nothing is sent and nothing is marked; switching on delivers once for the window that is high", async () => {
  await withApp(async (a) => {
    await a.put("usageAlert", { on: false });
    await a.write(high());
    await sleep(6000);
    assert.equal(a.usageSent().length, 0, "off: no alert");
    await a.put("usageAlert", { on: true });
    await waitUntil("the alert after switching on", () => a.usageSent().length === 1, 10_000);
    await sleep(2500);
    assert.equal(a.usageSent().length, 1, "once");
  });
});

// ---- d: stale -----------------------------------------------------------------------------------------------------------------------

test("usage alert (d): a reading whose updatedAt is 7 hours old never alerts", async () => {
  await withApp(async (a) => {
    await a.write(high(), { updatedAt: nowS() - 7 * H });
    await sleep(7000);
    assert.equal(a.usageSent().length, 0);
    assert.equal(a.audit("push_dropped").filter((o) => o.why === "usage_cap").length, 0);
  });
});

// ---- e: snooze ------------------------------------------------------------------------------------------------------------------------

test("usage alert (e): during a snooze the crossing is dropped (snoozed) and stays silent afterwards", async () => {
  await withApp(async (a) => {
    await a.put("snooze", { until: Date.now() + H * 1000 });
    const resetsAt = nowS() + 3 * H;
    await a.write(high(resetsAt));
    await waitUntil("push_dropped snoozed", () => a.audit("push_dropped").some((o) => o.why === "snoozed"), 15_000);
    assert.equal(a.usageSent().length, 0);
    await a.put("snooze", { until: 0 }); // the snooze ends
    for (let i = 0; i < 2; i++) { await sleep(3000); await a.write(high(resetsAt)); }
    await sleep(2000);
    assert.equal(a.usageSent().length, 0, "the dropped crossing stays marked: nothing follows");
    assert.equal(a.audit("push_dropped").filter((o) => o.why === "snoozed").length, 1, "one audit line");
  });
});

// ---- f: no leaks ------------------------------------------------------------------------------------------------------------------------

test("usage alert (f): the journal and the frames hold no endpoint, key or push payload text", async () => {
  await withApp(async (a) => {
    await a.write(high());
    await waitUntil("the usage alert", () => a.usageSent().length === 1, 15_000);
    await sleep(1000);
    const log = a.h.serverLog();
    const frames = JSON.stringify(a.frames);
    for (const secret of [ENDPOINT, "e2e-usage-device-secret", ZERO_POINT, AUTH]) {
      assert.equal(log.includes(secret), false, "the journal never contains the endpoint or a key");
      assert.equal(frames.includes(secret), false, "no frame the server sent contains the endpoint or a key");
    }
    for (const word of ["claude5h", "\"pct\"", "\"window\""]) assert.equal(log.includes(word), false, `the journal holds no payload text (${word})`);
    const line = a.usageSent()[0];
    assert.deepEqual(Object.keys(line).filter((k) => !["event", "browser"].includes(k)).sort(), ["devices", "failed", "gone", "kind", "ok"].sort());
  });
});
