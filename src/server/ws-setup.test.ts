// [w99197bf0-b4] the setup.* messages through a real websocket: routing, the login's fingerprint and Origin, refusals.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSetupService, type SetupConn, type SetupService } from "./setupservice.ts";
import { ORIGIN, start, wsOpen } from "./http-fixture.ts";
import type { SetupClientMsg } from "../shared/setup.ts";


test("[w99197bf0-b4] ws: a setup message reaches the service with the login's 8 hex and the socket's Origin", async () => {
  const seen: { m: SetupClientMsg; fp: string; origin: string }[] = [];
  const setup: SetupService = {
    handle: async (m: SetupClientMsg, c: SetupConn) => { seen.push({ m, fp: c.fp, origin: c.origin }); c.send({ t: "setup.job", job: null }); },
    idle: async () => {},
  };
  const c = await wsOpen(await start({ setup }));
  c.send({ t: "setup.job" });
  await c.waitFor((f) => f.t === "setup.job");
  assert.equal(seen[0]!.m.t, "setup.job");
  assert.match(seen[0]!.fp, /^[0-9a-f]{8}$/);
  assert.equal(seen[0]!.origin, ORIGIN);
  // a malformed one is attributed to its request and never reaches the service
  c.send({ t: "setup.fix", id: "install-pi" });
  assert.deepEqual(await c.waitFor((f) => f.t === "setup.error"), { t: "setup.error", code: "bad_request", ref: "setup.fix" });
  c.send({ t: "setup.test", model: "a/b" });
  await c.waitFor((f) => f.t === "setup.error" && f.ref === "setup.test");
  assert.equal(seen.length, 1);
});

test("[w99197bf0-b4] ws: without a setup service a setup message is answered failed, nothing else changes", async () => {
  const c = await wsOpen(await start());
  c.send({ t: "setup.get" });
  assert.deepEqual(await c.waitFor((f) => f.t === "setup.error"), { t: "setup.error", code: "failed", ref: "setup.get" });
});

test("[w99197bf0-b4] ws: get and save round trip with the real service and temp folders", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "setupws-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const configDir = join(base, "config");
  mkdirSync(configDir);
  const never = () => { throw new Error("not used"); };
  const service = createSetupService({
    cfg: { systemdRunBin: "/nonexistent", systemctlBin: "/nonexistent", sessionPath: "/usr/bin" },
    root: base, home: base, configDir, configPath: join(configDir, "config.json"), dataDir: join(base, "data"),
    hub: { sessions: () => [], tree: () => undefined, onTree: () => () => {}, promptGate: never, prompt: never } as never,
    lifecycle: { newSession: never, stopSession: never, deleteSession: never } as never,
    models: { get: async () => ({ state: "unavailable" }) as never },
    providers: {} as never,
    catalogue: { catalog: async () => null, leadModel: async () => undefined },
    audit: { log: () => {} },
  });
  const c = await wsOpen(await start({ setup: service }));
  c.send({ t: "setup.get" });
  const first = await c.waitFor((f) => f.t === "setup.state");
  assert.equal(first.draft, null);
  c.send({ t: "setup.save", rev: 0, step: 2, features: ["core"], answers: { port: 9000 } });
  const saved = await c.waitFor((f) => f.t === "setup.state" && f.draft !== null);
  assert.deepEqual(saved.draft.answers, { port: 9000 });
  assert.equal(JSON.parse(readFileSync(join(base, "data", "setup", "draft.json"), "utf8")).rev, 1);
});
