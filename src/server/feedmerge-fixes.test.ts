// lc64 R2-A: feedmerge review fixes (no fromPane on unconfirmed, per-pane dedupe, whole-entry version).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeFeed, type FeedFile } from "./feedmerge.ts";
import { isFeedEntry, type ThreadEntry } from "../shared/teamfeed.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const S = "herdr-relay";
const LEAD = "w1:p1", BACKEND = "w1:p2";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (paneId: string, agentName?: string): PaneNode =>
  pane(paneId, { agent: "pi", ...(agentName !== undefined ? { agentName } : {}) });
const tree = (panes: PaneNode[], name = S): SessionTree => ({
  name, instance: "i1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const TREE = () => tree([agent(LEAD), agent(BACKEND, "backend")]);
const inMsg = (id: string, from: string, text: string, at: number): ThreadEntry => ({ k: "msg-in", id, from, text, at });
const outMsg = (id: string, to: string, text: string, at: number): ThreadEntry => ({ k: "msg-out", id, to, text, at });
const file = (paneId: string, fileKey: string, entries: ThreadEntry[]): FeedFile => ({ pane: paneId, fileKey, entries });
const run = (files: FeedFile[], now = NOW) => mergeFeed(files, TREE(), S, now);

test("same pane, two files (K + retired) both holding msg-in X -> ONE confirmed, no unconfirmed, no duplicate sent", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("X", "herdr-relay.backend", "sender text", NOW - 1000)]),
    file(BACKEND, "K", [inMsg("X", "herdr-relay.lead", "first recv", NOW - 500)]),
    file(BACKEND, "retired:1:2", [inMsg("X", "herdr-relay.lead", "duplicate recv", NOW - 400)]),
  ];
  const r = run(files);
  assert.equal(r.entries.length, 1, "no duplicate/conflict entries");
  assert.deepEqual(r.entries, [{
    id: "X", at: NOW - 1000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: LEAD, toPane: BACKEND, text: "sender text", state: "confirmed",
  }]);
  assert.ok(r.entries.every(isFeedEntry));
});

test("same pane, two files both holding msg-out Y -> only the FIRST file contributes one sent entry", () => {
  const files = [
    file(LEAD, "A-lead", [outMsg("Y", "herdr-relay.backend", "first out", NOW - 1000)]),
    file(LEAD, "retired:9:9", [outMsg("Y", "herdr-relay.backend", "duplicate out", NOW - 500)]),
  ];
  const r = run(files);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries, [{
    id: "Y", at: NOW - 1000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: LEAD, toPane: BACKEND, text: "first out", state: "sent",
  }]);
});

test("version hashes the whole entry: same ids/state/at/panes but different text -> different version", () => {
  const make = (text: string, recvText: string) => run([
    file(LEAD, "K-lead", [outMsg("V1", "herdr-relay.backend", text, NOW - 1000)]),
    file(BACKEND, "K-backend", [inMsg("V1", "herdr-relay.lead", recvText, NOW - 500)]),
  ]);
  const a = make("alpha", "same recv");
  const b = make("beta", "same recv");
  assert.deepEqual(a.entries.map((e) => ({ id: e.id, state: e.state, at: e.at, fromPane: e.fromPane, toPane: e.toPane })), b.entries.map((e) => ({ id: e.id, state: e.state, at: e.at, fromPane: e.fromPane, toPane: e.toPane })));
  assert.notEqual(a.version, b.version, "text is part of the version");
  assert.deepEqual(make("alpha", "same recv"), a, "identical input -> identical version");
});

test("an entry aging out of the 24 h window changes the version and is gone", () => {
  const files = [file(LEAD, "K-lead", [outMsg("AGE", "herdr-relay.backend", "old", NOW - 1000)])];
  const a = run(files, NOW);
  assert.equal(a.entries.length, 1);
  const later = run(files, NOW + 24 * 3600_000);
  assert.deepEqual(later.entries, []);
  assert.notEqual(later.version, a.version);
});
