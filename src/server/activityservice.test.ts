// lc65 A3a2: activity service fakes (hub + scanner + clock).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createActivityService } from "./activityservice.ts";
import type { ActivityScanner } from "./activityscan.ts";
import type { Tick } from "./activityparse.ts";
import type { ScanFile, ScanResultOf } from "./scancore.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_700_000_000_000;
const S = "herdr-relay";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode => ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (p: string): PaneNode => pane(p, { agent: "pi" });
const tree = (ps: PaneNode[]): SessionTree => ({ name: S, instance: "inst-1", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const DEFAULT_TREE = tree([agent("w1:p1"), agent("w1:p2"), pane("w1:p3")]);
const makeHub = (trees: (n: string) => SessionTree | undefined, paths: (s: string, p: string, i: string) => string | undefined) => {
  const calls = { tree: [] as string[], path: [] as Array<[string, string, string]> };
  const hub = {
    tree(n: string) { calls.tree.push(n); return trees(n); },
    agentSessionPath(s: string, p: string, i: string) { calls.path.push([s, p, i]); return paths(s, p, i); },
  };
  return { calls, hub };
};
const defaultPaths = (s: string, p: string): string => `/fake/${s}/${p}.jsonl`;
const makeScanner = (respond: (s: string, files: ScanFile[]) => ScanResultOf<Tick> = () => ({ files: [], budgetHit: false })) => {
  const calls: Array<{ session: string; files: ScanFile[]; livePanes: ReadonlySet<string>; now: number }> = [];
  const s = {
    calls, hold: undefined as Promise<void> | undefined,
    async scan(session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number) {
      calls.push({ session, files: files.slice(), livePanes, now });
      if (s.hold !== undefined) await s.hold;
      return respond(session, files);
    },
    stats: () => ({ sessions: 0, files: 0 }),
  };
  return s as unknown as ActivityScanner & typeof s;
};
const svcOf = (scanner: ActivityScanner, now: () => number = () => NOW, t: SessionTree = DEFAULT_TREE) =>
  createActivityService({ scanner, hub: makeHub(() => t, defaultPaths).hub, now });
const one = (files: ScanResultOf<Tick>["files"], budgetHit = false): ScanResultOf<Tick> => ({ files, budgetHit });
const tick = (at: number, kind: Tick["kind"], name?: string): Tick => (name !== undefined ? { at, kind, name } : { at, kind });

test("walk: agent panes only, one scan, folded items sorted, version = sha256(json(items))[0..16]", async () => {
  const scanner = makeScanner(() => one([
    { pane: "w1:p2", fileKey: "B", entries: [tick(NOW - 3000, "msg-in")] },
    { pane: "w1:p1", fileKey: "A", entries: [tick(NOW - 2000, "prompt"), tick(NOW - 1000, "tool", "read")] },
  ]));
  const { hub, calls } = makeHub(() => DEFAULT_TREE, defaultPaths);
  const svc = createActivityService({ scanner, hub, now: () => NOW });
  const r = await svc.get(S);
  assert.ok(r);
  assert.deepEqual(scanner.calls[0]!.files.map((f) => f.pane), ["w1:p1", "w1:p2"]);
  assert.deepEqual(calls.path, [[S, "w1:p1", "inst-1"], [S, "w1:p2", "inst-1"]]);
  assert.equal(scanner.calls[0]!.livePanes.has("w1:p3"), true);
  assert.deepEqual(r.items.map((i) => i.pane), ["w1:p1", "w1:p2"]);
  assert.equal(r.items[0]!.counts.tools, 1);
  assert.equal(r.items[0]!.last!.summary, "Read once");
  assert.equal(r.items[1]!.counts.msgIn, 1);
  assert.equal(r.version, createHash("sha256").update(JSON.stringify(r.items)).digest("hex").slice(0, 16));
  assert.deepEqual(svc.peek(S), r);
});
test("cache: hit within 2 s skips scan; peek undefined and scan again after 2 s", async () => {
  let now = NOW;
  const scanner = makeScanner(() => one([{ pane: "w1:p1", fileKey: "A", entries: [tick(NOW - 1000, "prompt")] }]));
  const svc = svcOf(scanner, () => now);
  const first = await svc.get(S);
  assert.ok(first);
  assert.deepEqual(svc.peek(S), first);
  assert.deepEqual(await svc.get(S), first);
  assert.equal(scanner.calls.length, 1);
  now += 2001;
  assert.equal(svc.peek(S), undefined);
  assert.ok(await svc.get(S));
  assert.equal(scanner.calls.length, 2);
});
test("single-flight: two concurrent gets share one scan", async () => {
  const scanner = makeScanner(() => one([{ pane: "w1:p1", fileKey: "A", entries: [] }]));
  let release!: () => void;
  scanner.hold = new Promise<void>((r) => { release = r; });
  const svc = svcOf(scanner);
  const p1 = svc.get(S);
  const p2 = svc.get(S);
  assert.equal(p1, p2, "same in-flight promise");
  release();
  const [a, b] = await Promise.all([p1, p2]);
  assert.ok(a && b);
  assert.deepEqual(a, b);
  assert.equal(scanner.calls.length, 1);
});
test("budgetHit result is NOT cached: peek undefined, next get scans again", async () => {
  const scanner = makeScanner(() => one([{ pane: "w1:p1", fileKey: "A", entries: [tick(NOW - 1000, "prompt")] }], true));
  const svc = svcOf(scanner);
  assert.ok(await svc.get(S));
  assert.equal(svc.peek(S), undefined);
  assert.ok(await svc.get(S));
  assert.equal(scanner.calls.length, 2);
});
