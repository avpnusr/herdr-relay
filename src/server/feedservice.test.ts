// lc64 F3b2: feedservice fakes (hub + scanner + clock).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeedService } from "./feedservice.ts";
import type { FeedScanner, ScanFile, ScanResult } from "./feedscan.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_700_000_000_000;
const S = "herdr-relay";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (paneId: string, agentName?: string): PaneNode =>
  pane(paneId, { agent: "pi", ...(agentName !== undefined ? { agentName } : {}) });
const shell = (paneId: string): PaneNode => pane(paneId);
const tree = (panes: PaneNode[], name = S): SessionTree => ({
  name, instance: "inst-1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const DEFAULT_TREE = () => tree([agent("w1:p1"), agent("w1:p2", "backend"), shell("w1:p3")]);

type TreeFn = (name: string) => SessionTree | undefined;
type PathFn = (session: string, pane: string, instance: string) => string | undefined;
const makeHub = (trees: TreeFn, paths: PathFn) => {
  const calls = { tree: [] as string[], path: [] as Array<[string, string, string]> };
  const hub = {
    tree(name: string) { calls.tree.push(name); return trees(name); },
    agentSessionPath(session: string, pane: string, instance: string) {
      calls.path.push([session, pane, instance]);
      return paths(session, pane, instance);
    },
  };
  return { calls, hub };
};
const defaultPaths: PathFn = (session, pane) => `/fake/${session}/${pane}.jsonl`;
const makeScanner = (respond: (session: string, files: ScanFile[], live: ReadonlySet<string>, now: number) => ScanResult | Promise<ScanResult> = () => ({ files: [], budgetHit: false })) => {
  const s = {
    calls: [] as Array<{ session: string; files: ScanFile[]; livePanes: ReadonlySet<string>; now: number }>,
    hold: undefined as Promise<void> | undefined,
    respond,
    async scan(session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number): Promise<ScanResult> {
      s.calls.push({ session, files: files.slice(), livePanes, now });
      if (s.hold !== undefined) await s.hold;
      return s.respond(session, files, livePanes, now);
    },
    stats: () => ({ sessions: 0, files: 0 }),
  };
  return s as unknown as FeedScanner & { calls: typeof s.calls; hold?: Promise<void>; respond: typeof respond };
};

test("two concurrent get on one session share ONE scanner call and the same result", async () => {
  const scanner = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false }));
  let release!: () => void;
  scanner.hold = new Promise<void>((r) => { release = r; });
  const { hub } = makeHub(() => DEFAULT_TREE(), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  const p1 = svc.get(S);
  const p2 = svc.get(S);
  assert.equal(p1, p2, "same in-flight promise");
  release();
  const [a, b] = await Promise.all([p1, p2]);
  assert.ok(a && b);
  assert.deepEqual(a, b);
  assert.equal(scanner.calls.length, 1);
});

test("cache: second get within 2 s skips the scan and peek returns it; past 2 s peek is undefined and get scans again", async () => {
  let now = NOW;
  const scanner = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false }));
  const { hub } = makeHub(() => DEFAULT_TREE(), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => now });
  const first = await svc.get(S);
  assert.ok(first);
  assert.deepEqual(svc.peek(S), first);
  const second = await svc.get(S);
  assert.deepEqual(second, first);
  assert.equal(scanner.calls.length, 1, "fresh cache hit made no scanner call");
  now += 2001;
  assert.equal(svc.peek(S), undefined, "expired cache entry");
  const third = await svc.get(S);
  assert.ok(third);
  assert.equal(scanner.calls.length, 2, "expired cache scans again");
});

test("a budgetHit answer is NOT cached: peek undefined and the next get scans again", async () => {
  const scanner = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: true }));
  const { hub } = makeHub(() => DEFAULT_TREE(), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  const r1 = await svc.get(S);
  assert.ok(r1);
  assert.equal(scanner.calls.length, 1);
  assert.equal(svc.peek(S), undefined);
  const r2 = await svc.get(S);
  assert.ok(r2);
  assert.equal(scanner.calls.length, 2);
  assert.equal(svc.peek(S), undefined);
});

test("unknown session and zero readable files -> undefined with NO scanner call and no cache entry", async () => {
  const scanner = makeScanner();
  const hubUnknown = makeHub(() => undefined, defaultPaths).hub;
  const svc1 = createFeedService({ scanner, hub: hubUnknown, now: () => NOW });
  assert.equal(await svc1.get("nope"), undefined);
  assert.equal(scanner.calls.length, 0);
  assert.equal(svc1.peek("nope"), undefined);

  // agent pane present but hub has no path for it
  const hubNoPath = makeHub(() => DEFAULT_TREE(), () => undefined).hub;
  const svc2 = createFeedService({ scanner, hub: hubNoPath, now: () => NOW });
  assert.equal(await svc2.get(S), undefined);
  assert.equal(scanner.calls.length, 0);
  assert.equal(svc2.peek(S), undefined);

  // only a shell pane (no agent): no path asked, no scanner call
  const hubShellOnly = makeHub(() => tree([shell("w1:p1")]), defaultPaths);
  const svc3 = createFeedService({ scanner, hub: hubShellOnly.hub, now: () => NOW });
  assert.equal(await svc3.get(S), undefined);
  assert.equal(scanner.calls.length, 0);
  assert.equal(hubShellOnly.calls.path.length, 0);

  // 1000 distinct zero-readable session names leave the cache empty
  const scanner4 = makeScanner();
  const hub4 = makeHub(() => tree([shell("w1:p1")]), defaultPaths).hub;
  const svc4 = createFeedService({ scanner: scanner4, hub: hub4, now: () => NOW });
  for (let i = 0; i < 1000; i++) {
    const name = `zero-${i}`;
    assert.equal(await svc4.get(name), undefined);
    assert.equal(svc4.peek(name), undefined);
  }
  assert.equal(scanner4.calls.length, 0);
});

test("shell pane is never asked for a path; scanner gets files sorted by pane id and all livePanes", async () => {
  const unsorted = tree([shell("w1:p3"), agent("w1:p2", "backend"), agent("w1:p1")]);
  const scanner = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false }));
  const { calls, hub } = makeHub(() => unsorted, defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  assert.ok(await svc.get(S));
  assert.deepEqual(calls.path.map((c) => c[1]), ["w1:p1", "w1:p2"], "shell pane not asked, panes sorted");
  assert.ok(calls.path.every((c) => c[0] === S && c[2] === "inst-1"));
  assert.equal(scanner.calls.length, 1);
  const call = scanner.calls[0]!;
  assert.deepEqual(call.files, [
    { pane: "w1:p1", path: `/fake/${S}/w1:p1.jsonl` },
    { pane: "w1:p2", path: `/fake/${S}/w1:p2.jsonl` },
  ]);
  assert.deepEqual([...call.livePanes].sort(), ["w1:p1", "w1:p2", "w1:p3"], "livePanes includes the shell pane");
  assert.equal(call.now, NOW);
});

test("the answer is mergeFeed's: confirmed pair -> one confirmed entry + leadPane; ambiguous lead omits the key", async () => {
  const AT = NOW - 1000;
  const files = [
    { pane: "w1:p1", fileKey: "F-lead", entries: [{ k: "msg-out" as const, id: "M", to: "herdr-relay.backend", text: "sender text", at: AT }] },
    { pane: "w1:p2", fileKey: "F-backend", entries: [{ k: "msg-in" as const, id: "M", from: "herdr-relay.lead", text: "recv text", at: AT + 500 }] },
  ];
  const scanner = makeScanner(() => ({ files, budgetHit: false }));
  const { hub } = makeHub(() => DEFAULT_TREE(), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  const r = await svc.get(S);
  assert.ok(r);
  assert.equal(r.leadPane, "w1:p1");
  assert.deepEqual(r.entries, [{
    id: "M", at: AT, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: "w1:p1", toPane: "w1:p2", text: "sender text", state: "confirmed",
  }]);

  const ambiguous = tree([agent("w1:p7"), agent("w1:p8"), agent("w1:p2", "backend")]);
  const scanner2 = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false }));
  const svc2 = createFeedService({ scanner: scanner2, hub: makeHub(() => ambiguous, defaultPaths).hub, now: () => NOW });
  const r2 = await svc2.get(S);
  assert.ok(r2);
  assert.equal(Object.hasOwn(r2, "leadPane"), false, "ambiguous lead -> key omitted");
});

test("a scanner that throws -> undefined, in-flight removed, a later get works", async () => {
  let boom = true;
  const scanner = makeScanner(() => {
    if (boom) { boom = false; throw new Error("boom"); }
    return { files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false };
  });
  const { hub } = makeHub(() => DEFAULT_TREE(), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  assert.equal(await svc.get(S), undefined);
  const ok = await svc.get(S);
  assert.ok(ok);
  assert.equal(scanner.calls.length, 2);
  assert.equal(svc.peek(S) !== undefined, true);
});

test("cache LRU: 9 sessions cached -> at most 8 peek hits", async () => {
  const scanner = makeScanner(() => ({ files: [{ pane: "w1:p1", fileKey: "K", entries: [] }], budgetHit: false }));
  const { hub } = makeHub((name) => tree([agent("w1:p1"), agent("w1:p2", "backend"), shell("w1:p3")], name), defaultPaths);
  const svc = createFeedService({ scanner, hub, now: () => NOW });
  for (let i = 0; i < 9; i++) assert.ok(await svc.get(`s${i}`));
  assert.equal(scanner.calls.length, 9);
  let hits = 0;
  for (let i = 0; i < 9; i++) if (svc.peek(`s${i}`) !== undefined) hits++;
  assert.equal(hits, 8, "LRU keeps at most 8 cached sessions");
  assert.equal(svc.peek("s0"), undefined, "oldest evicted");
});
