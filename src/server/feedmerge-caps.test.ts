// lc64 F3a: mergeFeed rules 7-9 (window/caps/version) and hostile inputs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeFeed, type FeedFile } from "./feedmerge.ts";
import { FEED_ANSWER_MAX, FEED_MAX_ENTRIES, FEED_WINDOW_MS, isFeedEntry, type ThreadEntry } from "../shared/teamfeed.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const S = "herdr-relay";
const LEAD = "w1:p1", BACKEND = "w1:p2", FRONTEND = "w1:p4";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (paneId: string, agentName?: string, over: Partial<PaneNode> = {}): PaneNode =>
  pane(paneId, { agent: "pi", ...(agentName !== undefined ? { agentName } : {}), ...over });
const tree = (panes: PaneNode[], name = S): SessionTree => ({
  name, instance: "i1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const DEFAULT_TREE = () => tree([agent(LEAD), agent(BACKEND, "backend"), agent(FRONTEND, "frontend")]);
const inMsg = (id: string, from: string, text: string, at: number): ThreadEntry => ({ k: "msg-in", id, from, text, at });
const outMsg = (id: string, to: string, text: string, at: number): ThreadEntry => ({ k: "msg-out", id, to, text, at });
const file = (paneId: string, fileKey: string, entries: ThreadEntry[]): FeedFile => ({ pane: paneId, fileKey, entries });
const run = (files: FeedFile[], t: SessionTree | undefined = DEFAULT_TREE(), now = NOW) => mergeFeed(files, t, S, now);
const feedOk = (entries: unknown[]) => assert.ok(entries.every((e) => isFeedEntry(e)), "every output passes isFeedEntry");

test("window: 25 h old and now+10 min are dropped; 23 h old is kept", () => {
  const r = run([file(LEAD, "K", [
    outMsg("OLD25", "herdr-relay.backend", "old", NOW - 25 * 3600_000),
    outMsg("KEEP23", "herdr-relay.backend", "kept", NOW - 23 * 3600_000),
    outMsg("FUT10", "herdr-relay.backend", "future", NOW + 600_000),
  ])]);
  assert.deepEqual(r.entries.map((e) => e.id), ["KEEP23"]);
  feedOk(r.entries);
});

test("250 entries keep the newest 200 in ascending order", () => {
  const entries = Array.from({ length: 250 }, (_, i) => outMsg(`e${String(i).padStart(3, "0")}`, "herdr-relay.backend", `t${i}`, NOW - 250_000 + i * 1000));
  const r = run([file(LEAD, "K", entries)]);
  assert.equal(r.entries.length, FEED_MAX_ENTRIES);
  assert.equal(r.entries[0]!.id, "e050");
  assert.equal(r.entries.at(-1)!.id, "e249");
  for (let i = 1; i < r.entries.length; i++) assert.ok(r.entries[i]!.at >= r.entries[i - 1]!.at, "ascending at");
  feedOk(r.entries);
});

test("byte cap: 100 entries of 4000 chars drop the oldest until JSON <= 256 KiB, newest present", () => {
  const entries = Array.from({ length: 100 }, (_, i) =>
    outMsg(`b${String(i).padStart(2, "0")}`, "herdr-relay.backend", `${String(i).padStart(2, "0")}${"x".repeat(3998)}`, NOW - 100_000 + i * 1000));
  const r = run([file(LEAD, "K", entries)]);
  assert.ok(r.entries.length < 100, "oldest entries were dropped");
  assert.equal(r.entries.some((e) => e.id === "b00"), false);
  assert.equal(r.entries.some((e) => e.id === "b99"), true, "newest entry present");
  assert.ok(Buffer.byteLength(JSON.stringify(r.entries)) <= FEED_ANSWER_MAX, "entries JSON <= 256 KiB");
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= FEED_ANSWER_MAX + 1024, "whole answer JSON bounded");
  feedOk(r.entries);
});

test("version: stable, changes on agentName / fileKey / lead changes, order-independent", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "hi", NOW - 1000)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "recv", NOW - 500)]),
    file(FRONTEND, "K-front", [outMsg("S", "herdr-relay.lead", "yo", NOW - 200)]),
  ];
  const a = run(files);
  const b = run(files);
  assert.deepEqual(b, a, "identical input -> identical result");
  assert.match(a.version, /^[0-9a-f]{32}$/);
  const reversed = run(files.slice().reverse());
  assert.deepEqual(reversed, a, "files order does not change entries or version");

  // only the pane's agentName changes (files unchanged)
  const tRenamed = tree([agent(LEAD), agent(BACKEND, "backend"), agent(FRONTEND, "renamed")]);
  const renamed = run(files, tRenamed);
  assert.notEqual(renamed.version, a.version, "agentName change changes version");

  // only a fileKey changes
  const keyChanged = run([file(LEAD, "K-other", files[0]!.entries), ...files.slice(1)]);
  assert.notEqual(keyChanged.version, a.version, "fileKey change changes version");

  // only the lead pane changes (lead moves to another unnamed pane)
  const tLead2 = tree([agent("w1:p9"), agent(BACKEND, "backend"), agent(FRONTEND, "frontend")]);
  const lead2 = run(files, tLead2);
  assert.notEqual(lead2.version, a.version, "lead change changes version");
  assert.equal(lead2.leadPane, "w1:p9");
});

test("hostile: __proto__/constructor texts, 10 KiB from, garbage entries, stray pane; no throw/pollution, outputs valid", () => {
  const protoText = "__proto__ constructor polluted toString";
  const files = [
    file(LEAD, "K-lead", [outMsg("H1", "herdr-relay.backend", protoText, NOW)]),
    file(BACKEND, "K-backend", [
      inMsg("H2", "a".repeat(10_000), "long sender", NOW + 1),
      inMsg("H3", "__proto__", protoText, NOW + 2),
    ]),
    file("__proto__", "K-stray", [outMsg("P1", "herdr-relay.lead", "stray", NOW + 3)]),
    file(FRONTEND, "K-garbage", [
      null, undefined, { k: "other", at: NOW }, "x", 5, { k: "msg-in" }, outMsg("OK1", "herdr-relay.lead", "valid", NOW + 4),
    ] as unknown as ThreadEntry[]),
  ];
  let res: ReturnType<typeof run> | undefined;
  assert.doesNotThrow(() => { res = run(files); });
  const r = res!;
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(({} as Record<string, unknown>).toString !== undefined, true, "prototype untouched");
  assert.ok(r.entries.some((e) => e.id === "OK1"), "valid entry next to garbage still processed");
  const longSender = r.entries.find((e) => e.text === "long sender")!;
  assert.equal(longSender.from, "a".repeat(10_000));
  assert.equal("fromPane" in longSender, false);
  assert.equal(r.entries.some((e) => e.id === "P1"), false, "stray pane file skipped");
  assert.equal(JSON.stringify(r).includes("polluted\":true"), false);
  feedOk(r.entries);
});

test("undefined tree: sent entries skipped, unconfirmed kept, leadPane omitted, no throw", () => {
  const r = mergeFeed([
    file(LEAD, "K-lead", [outMsg("S1", "herdr-relay.backend", "sent", NOW)]),
    file(BACKEND, "K-backend", [inMsg("I1", "herdr-relay.lead", "recv", NOW)]),
  ], undefined, S, NOW);
  assert.equal(Object.hasOwn(r, "leadPane"), false);
  assert.equal(r.entries.some((e) => e.id === "S1"), false, "sent needs the pane in the tree");
  assert.equal(r.entries.some((e) => e.id === "I1" && e.state === "unconfirmed"), true);
  assert.equal("fromPane" in r.entries.find((e) => e.id === "I1")!, false);
  feedOk(r.entries);
});
