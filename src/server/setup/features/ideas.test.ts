// [lc41] T5: the ideas feature - plan, detect (the wrapper marker line + the two marker
// files), fingerprint (the sources + the baked node/data paths).
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature } from "./ideas.ts";
import { SOURCES } from "../sources.ts";
import { mkCtx } from "../testkit.ts";
import type { FakeEntry } from "../testkit.ts";

const allSources = (content: string): Record<string, FakeEntry> =>
  Object.fromEntries(SOURCES.ideas.map((rel, i) => [`/home/u/dev/herdr-webui/${rel}`, { kind: "file", mode: 0o644, uid: 1000, content: i === 0 ? content : "shared" }]));

test("plan = one bash step with the resolved bash", async () => {
  const { ctx } = mkCtx();
  const steps = await feature.plan({}, ctx);
  assert.equal(steps.length, 1);
  const s = steps[0] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(s.argv, ["/bin/bash", "/home/u/dev/herdr-webui/deploy/ideas/install.sh"]);
  assert.equal(s.phase, "features");
});

test("detect: the wrapper marker line and the two marker files", async () => {
  const good: Record<string, FakeEntry> = {
    "/home/u/.local/bin/herdr-ideas": { kind: "file", mode: 0o755, uid: 1000, content: "#!/bin/sh\n# herdr-webui ideas wrapper\nexec node x\n" },
    "/home/u/.local/share/herdr-webui/ideas-cli/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
    "/home/u/.pi/agent/skills/herdr-ideas/.herdr-webui-installed": { kind: "file", mode: 0o644, uid: 1000, content: "" },
  };
  const d1 = await feature.detect(mkCtx({ entries: good }).ctx);
  assert.equal(d1.present, true, "all three markers");
  // a foreign wrapper (no marker line) is NOT ours
  const foreign: Record<string, FakeEntry> = { ...good, "/home/u/.local/bin/herdr-ideas": { kind: "file", mode: 0o755, uid: 1000, content: "#!/bin/sh\nexec evil\n" } };
  const d2 = await feature.detect(mkCtx({ entries: foreign }).ctx);
  assert.equal(d2.present, false, "a wrapper without our marker line is not detected");
  // a missing skill marker
  const noSkill: Record<string, FakeEntry> = { ...good };
  delete (noSkill as Record<string, unknown>)["/home/u/.pi/agent/skills/herdr-ideas/.herdr-webui-installed"];
  const d3 = await feature.detect(mkCtx({ entries: noSkill }).ctx);
  assert.equal(d3.present, false);
});

test("fingerprint: the sources + the baked node/data paths", async () => {
  const a = mkCtx({ entries: allSources("v1") });
  const b = mkCtx({ entries: allSources("v1") });
  assert.equal((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(b.ctx)).sources);
  const c = mkCtx({ entries: allSources("v2") });
  assert.notEqual((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(c.ctx)).sources, "a source byte");
  const d = mkCtx({ entries: allSources("v1") });
  d.ctx.bins.node = "/opt/node";
  assert.notEqual((await feature.fingerprint(a.ctx)).sources, (await feature.fingerprint(d.ctx)).sources, "the baked node path");
});
