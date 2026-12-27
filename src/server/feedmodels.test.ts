// lc76: each pane's model and fallback in the team feed answer (real reader + scanner + service).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feedmodels-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
for (const d of [base, join(base, ".pi"), join(base, ".pi", "agent"), root]) chmodSync(d, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const DAY = 24 * 3600_000;
const S = "herdr-relay";
const P1 = "w1:p1", P2 = "w1:p2";
const iso = (at: number): string => new Date(at).toISOString();
const newFile = (name: string, ...lines: string[]): string => {
  const p = join(root, name);
  writeFileSync(p, lines.map((l) => l + "\n").join(""));
  chmodSync(p, 0o600);
  return p;
};
const add = (path: string, ...lines: string[]): void => appendFileSync(path, lines.map((l) => l + "\n").join(""));
const said = (provider: string, model: string, at = NOW): string =>
  JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", content: [{ type: "text", text: "ok" }], provider, model } });
const home = (data: Record<string, unknown>, at = NOW): string =>
  JSON.stringify({ type: "custom", timestamp: iso(at), customType: "quota-guard-home", data });
const RADIUS = { provider: "radius", model: "glm-5.3" };
const BRIDGE = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
const HOME = home({ provider: "claude-bridge", modelId: "claude-sonnet-5-5" });

const rig = (paths: Record<string, string | undefined>, limits: { budget?: number; chunk?: number } = {}) => {
  const clock = { t: NOW };
  const scanner = createFeedScanner({ reader: createConversationReader({ home: base }), root, ...limits });
  const tree: SessionTree = {
    name: S, instance: "i1", workspaces: [],
    panes: Object.fromEntries(Object.keys(paths).map((p): [string, PaneNode] => [p, { paneId: p, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", agent: "pi" }])),
  };
  const svc = createFeedService({ scanner, hub: { tree: () => tree, agentSessionPath: (_s, p) => paths[p] }, now: () => clock.t });
  const get = async () => { clock.t += 3000; return (await svc.get(S))!; }; // past the 2 s cache
  return { clock, get };
};

test("models: used and home of each pane; an agent with no session file is absent", async () => {
  const path = newFile("basic.jsonl", said("radius", "glm-5.3"), HOME);
  const { get } = rig({ [P1]: path, [P2]: undefined });
  assert.deepEqual((await get()).models, [{ pane: P1, used: RADIUS, home: { ...BRIDGE, at: NOW } }]);
});

test("models: a file without any marker gives no models key at all", async () => {
  const { get } = rig({ [P1]: newFile("none.jsonl", "{}") });
  assert.equal("models" in (await get()), false);
});

test("models: an agent idle for 2 days keeps its model (it is not an entry, so prune never drops it)", async () => {
  const path = newFile("idle.jsonl", said("radius", "glm-5.3", NOW - 2 * DAY), home({ provider: "claude-bridge", modelId: "claude-sonnet-5-5" }, NOW - 2 * DAY));
  const { get, clock } = rig({ [P1]: path });
  const want = [{ pane: P1, used: RADIUS, home: { ...BRIDGE, at: NOW - 2 * DAY } }];
  assert.deepEqual((await get()).models, want);
  clock.t += 2 * DAY;
  assert.deepEqual((await get()).models, want);
});

test("models: a model change sends a new version; nothing new keeps the version", async () => {
  const path = newFile("change.jsonl", said("radius", "glm-5.3"));
  const { get } = rig({ [P1]: path });
  const first = await get();
  assert.equal((await get()).version, first.version);
  add(path, said("claude-bridge", "claude-sonnet-5-5"));
  const changed = await get();
  assert.deepEqual(changed.models, [{ pane: P1, used: BRIDGE }]);
  assert.notEqual(changed.version, first.version);
});

test("models: an invalid LAST marker clears the value across two incremental reads, never an older one", async () => {
  const path = newFile("invalid.jsonl", said("radius", "glm-5.3"), HOME);
  const { get } = rig({ [P1]: path });
  assert.deepEqual((await get()).models, [{ pane: P1, used: RADIUS, home: { ...BRIDGE, at: NOW } }]);
  add(path, said("Bad Provider", "glm-5.3"));
  assert.deepEqual((await get()).models, [{ pane: P1, home: { ...BRIDGE, at: NOW } }]);
  add(path, home({ provider: "claude-bridge", modelId: "bad model" }));
  assert.equal("models" in (await get()), false);
});

test("models: a cleared home marker clears home, used stays", async () => {
  const path = newFile("cleared.jsonl", said("radius", "glm-5.3"), HOME);
  const { get } = rig({ [P1]: path });
  await get();
  add(path, home({ cleared: true }));
  assert.deepEqual((await get()).models, [{ pane: P1, used: RADIUS }]);
});

test("models: a rewritten file (reader reset) forgets the old markers", async () => {
  const path = newFile("reset.jsonl", said("radius", "glm-5.3"), HOME, "x".repeat(500));
  const { get } = rig({ [P1]: path });
  await get();
  writeFileSync(path, said("claude-bridge", "claude-sonnet-5-5") + "\n");
  assert.deepEqual((await get()).models, [{ pane: P1, used: BRIDGE }]);
});

test("models: a file claimed by two panes belongs to neither", async () => {
  const shared = newFile("shared.jsonl", said("radius", "glm-5.3"));
  const { get } = rig({ [P1]: shared, [P2]: shared });
  assert.equal("models" in (await get()), false);
});

test("models: a read that stopped inside the file shows nothing, never the older model or an ended fallback", async () => {
  const filler = Array.from({ length: 8 }, () => JSON.stringify({ type: "x", pad: "y".repeat(150) }));
  const path = newFile("partial.jsonl", said("radius", "glm-5.3"), HOME, ...filler, said("claude-bridge", "claude-sonnet-5-5"), home({ cleared: true }));
  const { get } = rig({ [P1]: path }, { budget: 600, chunk: 200 });
  const seen: unknown[] = [];
  for (let i = 0; i < 20; i++) seen.push((await get()).models);
  assert.equal(seen[0], undefined, "first answer: the budget ended inside the file");
  const known = seen.filter((m) => m !== undefined);
  assert.ok(known.length > 0, "a later answer reached the end");
  for (const m of known) assert.deepEqual(m, [{ pane: P1, used: BRIDGE }]);
});

test("[lc90-t5a] a model_change updates or clears the confirmed model across incremental reads", async () => {
  const path = newFile("mc.jsonl", said("radius", "glm-5.3"));
  const { get } = rig({ [P1]: path });
  assert.deepEqual((await get()).models, [{ pane: P1, used: RADIUS }]);
  add(path, JSON.stringify({ type: "model_change", timestamp: iso(NOW + 1000), provider: "LocalAI", modelId: "llama-3" }));
  assert.deepEqual((await get()).models, [{ pane: P1, used: { provider: "LocalAI", model: "llama-3", set: true } }]);
  add(path, JSON.stringify({ type: "model_change", timestamp: iso(NOW + 2000), provider: "Bad Provider", modelId: "llama-3" }));
  assert.equal("models" in (await get()), false, "an invalid model_change clears the value");
});

// [lc90] A2, as in parseMarkers: a reply whose request started before the last model_change is stale
const reply = (provider: string, model: string, startedAt: number): string =>
  JSON.stringify({ type: "message", timestamp: iso(NOW), message: { role: "assistant", content: [{ type: "text", text: "ok" }], provider, model, timestamp: startedAt } });
const changed = (provider: string, modelId: string, at = NOW): string => JSON.stringify({ type: "model_change", timestamp: iso(at), provider, modelId });

test("[lc90] models: the old model's late reply does not undo a model change, in one read or across two", async () => {
  const one = newFile("late-one.jsonl", changed("radius", "glm-5.3"), reply("claude-bridge", "claude-sonnet-5-5", NOW - 1000));
  const two = newFile("late-two.jsonl", changed("radius", "glm-5.3"));
  const { get } = rig({ [P1]: one, [P2]: two });
  const RC = { ...RADIUS, set: true };
  const want = [{ pane: P1, used: RC }, { pane: P2, used: RC }];
  assert.deepEqual((await get()).models, want);
  add(two, reply("claude-bridge", "claude-sonnet-5-5", NOW - 1000));
  assert.deepEqual((await get()).models, want, "the change time is kept between reads");
  add(two, reply("claude-bridge", "claude-sonnet-5-5", NOW + 1000));
  assert.deepEqual((await get()).models, [{ pane: P1, used: RC }, { pane: P2, used: BRIDGE }], "a request after the change counts");
});
