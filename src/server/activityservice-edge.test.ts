// lc65 A3a2: activity service edge cases (doubly-claimed, retired, caps, throw).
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

test("a fileKey claimed by two panes gives those panes no item; other panes keep theirs", async () => {
  const t = tree([agent("w1:p1"), agent("w1:p2"), agent("w1:p4")]);
  const scanner = makeScanner(() => one([
    { pane: "w1:p1", fileKey: "K", entries: [tick(NOW - 1000, "tool", "read")] },
    { pane: "w1:p2", fileKey: "K", entries: [tick(NOW - 1000, "tool", "read")] },
    { pane: "w1:p4", fileKey: "J", entries: [tick(NOW - 1000, "reply")] },
  ]));
  const r = await svcOf(scanner, () => NOW, t).get(S);
  assert.ok(r);
  assert.deepEqual(r.items.map((i) => i.pane), ["w1:p4"]);
});
test("retired + current files of one pane add up", async () => {
  const scanner = makeScanner(() => one([
    { pane: "w1:p1", fileKey: "current:1:2", entries: [tick(NOW - 1000, "reply")] },
    { pane: "w1:p1", fileKey: "retired:3:4", entries: [tick(NOW - 2000, "tool", "bash")] },
  ]));
  const r = await svcOf(scanner).get(S);
  assert.ok(r);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0]!.counts, { tools: 1, replies: 1, prompts: 0, msgIn: 0, msgOut: 0 });
});
test("version is stable for equal items and changes when a tick appears", async () => {
  let now = NOW;
  let entries: Tick[] = [tick(NOW - 1000, "prompt")];
  const scanner = makeScanner(() => one([{ pane: "w1:p1", fileKey: "A", entries }]));
  const svc = svcOf(scanner, () => now);
  const r1 = await svc.get(S);
  assert.ok(r1);
  now += 2001;
  const r2 = await svc.get(S);
  assert.ok(r2 && r2.version === r1.version);
  entries = [tick(NOW - 1000, "prompt"), tick(NOW - 500, "reply")];
  now += 2001;
  const r3 = await svc.get(S);
  assert.ok(r3 && r3.version !== r1.version);
});
test("json(items) over ACTIVITY_ANSWER_MAX -> undefined; a throwing scanner -> undefined", async () => {
  const huge = "p".repeat(70 * 1024);
  const bigScanner = makeScanner(() => one([{ pane: huge, fileKey: "A", entries: [] }]));
  const bigSvc = svcOf(bigScanner);
  assert.equal(await bigSvc.get(S), undefined);
  assert.equal(bigSvc.peek(S), undefined);
  const badScanner = makeScanner(() => { throw new Error("boom"); });
  const badSvc = svcOf(badScanner);
  assert.equal(await badSvc.get(S), undefined);
  assert.equal(badSvc.peek(S), undefined);
});
