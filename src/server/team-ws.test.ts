// the team.catalog ws message through the real server + fixture (start team spec, B4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type F, type Frame } from "./http-fixture.ts";

const ROLES = [
  { key: "architect", model: "claude-bridge/claude-opus-5-5", lane: "designs", available: true },
  { key: "backend", model: "ollama-cloud/glm-5.3", lane: "builds", available: true },
];

test("a fake team service answers the catalogue with the four public fields only", async () => {
  const f = await start({ team: { enabled: () => true, catalog: async () => ROLES as never } as never });
  const c = await wsOpen(f);
  c.send({ t: "team.catalog" });
  const fr = await c.waitFor((x: Frame) => x.t === "team.catalog");
  assert.deepEqual(fr.roles, ROLES);
  assert.ok(!("persona" in fr.roles![0]!) && !("tab" in fr.roles![0]!) && !("thinking" in fr.roles![0]!));
  c.send({ t: "team.catalog" });
  await until(() => c.frames.filter((x: Frame) => x.t === "team.catalog").length === 2, "two answers for two asks");
});

test("the disabled service answers null; a throwing service answers null; an extra key is the bare bad_request", async () => {
  const f = await start({ team: { enabled: () => false, catalog: async () => null } as never });
  const c = await wsOpen(f);
  c.send({ t: "team.catalog" });
  const fr = await c.waitFor((x: Frame) => x.t === "team.catalog");
  assert.equal(fr.roles, null);
  const f2 = await start({ team: { enabled: () => true, catalog: async () => { throw new Error("boom"); } } as never });
  const c2 = await wsOpen(f2);
  c2.send({ t: "team.catalog" });
  const fr2 = await c2.waitFor((x: Frame) => x.t === "team.catalog");
  assert.equal(fr2.roles, null);
  c2.send('{"t":"team.catalog","x":1}');
  await c2.waitFor((x: Frame) => x.t === "error" && x.code === "bad_request" && x.ref === undefined);
});

test("[lc51] the catalogue answer carries the lead only when known", async () => {
  const f = await start({ team: { enabled: () => true, catalog: async () => ROLES as never, leadModel: async () => "claude-bridge/claude-opus-5-5" } as never });
  const c = await wsOpen(f);
  c.send({ t: "team.catalog" });
  const fr = await c.waitFor((x: Frame) => x.t === "team.catalog");
  assert.ok(!("models" in fr), "the old allowlist is gone");
  assert.equal(fr.lead, "claude-bridge/claude-opus-5-5");
  const f2 = await start({ team: { enabled: () => true, catalog: async () => ROLES as never, leadModel: async () => undefined } as never });
  const c2 = await wsOpen(f2);
  c2.send({ t: "team.catalog" });
  const fr2 = await c2.waitFor((x: Frame) => x.t === "team.catalog");
  assert.ok(!("lead" in fr2), "an old script: no lead key");
  assert.ok(!("models" in fr2), "no allowlist either");
});

test("[lc130-p1] the catalogue answer carries each role's access when the script reports it", async () => {
  const withAccess = [
    { key: "architect", model: "anthropic/a", lane: "designs", available: true, access: "read" },
    { key: "backend", model: "anthropic/b", lane: "builds", available: true, access: "write" },
  ];
  const f = await start({ team: { enabled: () => true, catalog: async () => withAccess as never } as never });
  const c = await wsOpen(f);
  c.send({ t: "team.catalog" });
  const fr = await c.waitFor((x: Frame) => x.t === "team.catalog");
  assert.deepEqual(fr.roles, withAccess);
});
