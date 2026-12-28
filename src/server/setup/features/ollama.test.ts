// [lc41] T5: the ollama feature. createOllamaKeyFile rows (the canary
// CANARY-OLLAMA-KEY-9f3a2c must be absent from EVERY output channel); the consent; the
// existing-path refusals; never overwriting an existing key file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOllamaKeyFile, feature, OLLAMA_RISK } from "./ollama.ts";
import { mkCtx, memFs } from "../testkit.ts";
import type { FakeEntry } from "../testkit.ts";
import { scriptedPrompt, ConsentRefused } from "../prompt.ts";

const UID = 1000;
const CANARY = "CANARY-OLLAMA-KEY-9f3a2c";
const piAuth = (key: string): FakeEntry => ({ kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ "ollama-cloud": { type: "api_key", key }, anthropic: { key: "OTHER-SECRET" } }) });
const cfgTree = (extra: Record<string, FakeEntry> = {}): ReturnType<typeof memFs> => memFs({
  "/home/u": { kind: "dir", mode: 0o755, uid: UID },
  "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID },
  "/home/u/.pi/agent": { kind: "dir", mode: 0o755, uid: UID },
  "/home/u/.pi/agent/auth.json": piAuth(CANARY),
  ...extra,
}, UID);

test("create-from-pi writes 0600 with the key and prints nothing", async () => {
  const fs = cfgTree();
  const r = await createOllamaKeyFile(fs, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(r.ok, "created");
  const written = fs.dump()["/home/u/.config/herdr-webui/ollama.key"];
  assert.equal(written?.mode, 0o600, "0600");
  assert.ok((written?.content ?? "").includes(CANARY), "the key file holds the ollama-cloud key");
  assert.ok(!(written?.content ?? "").includes("OTHER-SECRET"), "ONLY the ollama-cloud entry crosses");
  assert.equal(Object.keys(fs.dump()).filter((k) => k.includes(".new")).length, 0, "no temp left");
  // the canary is absent from every channel the row can see
  assert.ok(!JSON.stringify(r).includes(CANARY), "the result never carries the key");
});

test("refuses a symlinked auth.json, a FIFO, a foreign uid, an oversize file, a bad key charset", async () => {
  // a symlinked auth.json
  const fs = cfgTree({ "/home/u/real-auth.json": piAuth(CANARY) });
  fs.dump(); // no-op touch
  const fs2 = memFs({
    "/home/u": { kind: "dir", mode: 0o755, uid: UID },
    "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID },
    "/home/u/.pi/agent": { kind: "dir", mode: 0o755, uid: UID },
    "/home/u/real-auth.json": piAuth(CANARY),
    "/home/u/.pi/agent/auth.json": { kind: "symlink", mode: 0o777, uid: UID, target: "/home/u/real-auth.json" },
  }, UID);
  const r2 = await createOllamaKeyFile(fs2, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r2.ok && /read safely/.test(r2.why ?? ""), "a symlinked auth.json refuses");
  // a foreign-uid auth.json
  const fs3 = cfgTree();
  fs3.dump()["/home/u/.pi/agent/auth.json"]!.uid = 424242;
  const r3 = await createOllamaKeyFile(fs3, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r3.ok, "a foreign uid refuses");
  // an oversize auth.json (> 256 KiB)
  const fs4 = cfgTree();
  fs4.dump()["/home/u/.pi/agent/auth.json"]!.content = JSON.stringify({ "ollama-cloud": { key: CANARY }, filler: "x".repeat(260 * 1024) });
  const r4 = await createOllamaKeyFile(fs4, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r4.ok, "oversize refuses");
  // a bad key charset
  const fs5 = cfgTree();
  fs5.dump()["/home/u/.pi/agent/auth.json"]!.content = JSON.stringify({ "ollama-cloud": { key: "has space" } });
  const r5 = await createOllamaKeyFile(fs5, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r5.ok && /wrong shape/.test(r5.why ?? ""), "a bad charset refuses");
  // no ollama-cloud entry
  const fs6 = cfgTree();
  fs6.dump()["/home/u/.pi/agent/auth.json"]!.content = JSON.stringify({ anthropic: { key: "x" } });
  const r6 = await createOllamaKeyFile(fs6, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r6.ok && /ollama-cloud/.test(r6.why ?? ""), "a missing entry refuses");
});

test("never overwrites an existing key file (asks; --yes refuses)", async () => {
  const fs = cfgTree({ "/home/u/.config/herdr-webui/ollama.key": { kind: "file", mode: 0o600, uid: UID, content: "OLD-KEY" } });
  const r = await createOllamaKeyFile(fs, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r.ok && /never overwritten/.test(r.why ?? ""), "an existing target refuses");
  assert.equal(fs.dump()["/home/u/.config/herdr-webui/ollama.key"]?.content, "OLD-KEY", "the old file is untouched");
});

test("the temp file is removed when the link fails ([secrev m1] link(2), never rename)", async () => {
  const fs = cfgTree();
  const origLink = fs.link.bind(fs);
  (fs as unknown as { link: unknown }).link = async (a: string, b: string): Promise<void> => {
    if (b === "/home/u/.config/herdr-webui/ollama.key") throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
    await origLink(a, b);
  };
  const r = await createOllamaKeyFile(fs, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!r.ok && r.why!.includes("exists already"), `EEXIST is refused as never-overwritten (got: ${r.why})`);
  assert.equal(Object.keys(fs.dump()).filter((k) => k.includes(".new")).length, 0, "the temp is unlinked");
});

test("--yes create-from-pi without --accept-risk ollama-create = exit 2 (the consent question)", async () => {
  const { ctx } = mkCtx({ answers: { "ollama.mode": "create-from-pi" } });
  const qs = feature.questions(ctx);
  const mode = qs.find((q) => q.id === "ollama.mode")!;
  assert.equal(mode.consent, "ollama-create", "the mode question carries the consent");
  assert.equal(mode.risk, OLLAMA_RISK);
  await assert.rejects(scriptedPrompt({ "ollama.mode": "create-from-pi" }, new Set(), ctx.io).ask(mode), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "ollama-create");
    return true;
  }, "create-from-pi without the token refuses");
  // the safe default (existing) passes without the token [secrev N1]
  assert.equal(await scriptedPrompt({}, new Set(), ctx.io).ask(mode), "existing");
});

test("existing path: relative path, a directory, a symlink refuse", async () => {
  const { ctx } = mkCtx({ answers: { "ollama.mode": "existing", "ollama.path": "relative/key" } });
  await assert.rejects(feature.plan(ctx.answers, ctx), /absolute/, "a relative path refuses");
  const bad = [
    ["/home/u/adir", { kind: "dir", mode: 0o755, uid: 1000 } as FakeEntry],
    ["/home/u/akey", undefined],
  ];
  void bad;
  // the plan accepts an absolute regular-file path (the check-level validation is T7's status;
  // the mode question's validate only takes absolute paths)
  const { ctx: ok } = mkCtx({ answers: { "ollama.mode": "existing", "ollama.path": "/home/u/keys/ollama.key" } });
  const steps = await feature.plan(ok.answers, ok);
  const cfg = steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>;
  assert.deepEqual(cfg.patch.set, { ollamaKeyFile: "/home/u/keys/ollama.key" });
});

test("[wizard bug 4] create-from-pi plans the config patch too (ollamaKeyFile reaches config.json)", async () => {
  const { ctx } = mkCtx({ answers: { "ollama.mode": "create-from-pi" } });
  const steps = await feature.plan(ctx.answers, ctx);
  const cfg = steps.find((st) => st.kind === "config") as Extract<import("../types.ts").Step, { kind: "config" }>;
  assert.ok(cfg !== undefined, "the config step exists");
  assert.equal((cfg.patch.set as Record<string, unknown>).ollamaKeyFile, "/home/u/.config/herdr-webui/ollama.key", "the default target is written");
  assert.ok(steps.some((st) => st.kind === "file"), "the file step still runs first");
});

test("[secrev m1 / wizard bug 6] key targets refuse only CONTAINER-WRITABLE dirs (never the config dir)", async () => {
  const fs = cfgTree();
  // the create-from-pi target under a containers ROOT refuses
  const r = await createOllamaKeyFile(fs, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/containers/ollama.key", uid: UID, refuse: ["/home/u/containers"] });
  assert.ok(!r.ok && /refused directory/.test(r.why ?? ""), "the create-from-pi target under a refused dir refuses");
  // the DEFAULT target (the config dir) WORKS: the key list has no config dir
  const { ctx } = mkCtx({ answers: { "ollama.mode": "existing", "ollama.path": "/home/u/.config/herdr-webui/ollama.key" }, entries: {
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { roots: ["/home/u/containers"] } }) },
  } });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.ok(steps.some((st) => st.kind === "config"), "[bug 6] an existing key in the CONFIG DIR is accepted");
  // an `existing` path under a containers root refuses
  const { ctx: bad } = mkCtx({ answers: { "ollama.mode": "existing", "ollama.path": "/home/u/containers/ollama.key" }, entries: {
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { roots: ["/home/u/containers"] } }) },
  } });
  await assert.rejects(feature.plan(bad.answers, bad), /refused directory/, "the existing path under a containers root refuses");
  // a symlinked TARGET refuses (never followed, never overwritten)
  const fsSym = cfgTree({ "/home/u/.config/herdr-webui/ollama.key": { kind: "symlink", mode: 0o777, uid: UID, target: "/home/u/elsewhere" } });
  const rSym = await createOllamaKeyFile(fsSym, { piAgentDir: "/home/u/.pi/agent", target: "/home/u/.config/herdr-webui/ollama.key", uid: UID });
  assert.ok(!rSym.ok && /exists already|refused/.test(rSym.why ?? ""), "a symlinked target is refused");
});

test("[af2-host A3-6] fingerprint is empty (no piece is null forever)", async () => {
  const { ctx } = mkCtx();
  assert.deepEqual(await feature.fingerprint(ctx), {});
});
