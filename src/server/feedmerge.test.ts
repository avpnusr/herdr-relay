// lc64 F3a: mergeFeed rules 1-6 (claims, replay, confirmation, sent, unique ids).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeFeed, type FeedFile } from "./feedmerge.ts";
import { isFeedEntry, type ThreadEntry } from "../shared/teamfeed.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const S = "herdr-relay";
const LEAD = "w1:p1", BACKEND = "w1:p2", TESTS = "w1:p3", FRONTEND = "w1:p4";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (paneId: string, agentName?: string, over: Partial<PaneNode> = {}): PaneNode =>
  pane(paneId, { agent: "pi", ...(agentName !== undefined ? { agentName } : {}), ...over });
const tree = (panes: PaneNode[], name = S): SessionTree => ({
  name, instance: "i1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const DEFAULT_TREE = () => tree([agent(LEAD), agent(BACKEND, "backend"), agent(TESTS, "tests"), agent(FRONTEND, "frontend")]);

const inMsg = (id: string, from: string, text: string, at: number, truncated?: true): ThreadEntry =>
  truncated === true ? { k: "msg-in", id, from, text, at, truncated: true } : { k: "msg-in", id, from, text, at };
const outMsg = (id: string, to: string, text: string, at: number, truncated?: true): ThreadEntry =>
  truncated === true ? { k: "msg-out", id, to, text, at, truncated: true } : { k: "msg-out", id, to, text, at };
const file = (paneId: string, fileKey: string, entries: ThreadEntry[]): FeedFile => ({ pane: paneId, fileKey, entries });
const run = (files: FeedFile[], t: SessionTree | undefined = DEFAULT_TREE(), now = NOW) => mergeFeed(files, t, S, now);
const feedOk = (entries: { state?: string }[]) => assert.ok(entries.every((e) => isFeedEntry(e)), "every output passes isFeedEntry");

test("both sides present -> ONE confirmed entry with the sender's text/at and resolved panes", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "SENDER-TEXT", NOW - 5000, true)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "RECEIVER-TEXT", NOW - 1000)]),
  ];
  const r = run(files);
  assert.deepEqual(r.entries, [{
    id: "M", at: NOW - 5000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: LEAD, toPane: BACKEND, text: "SENDER-TEXT", truncated: true, state: "confirmed",
  }]);
  assert.equal(r.leadPane, LEAD);
  feedOk(r.entries);
});

test("replay: a worker copying the id into its own file is unconfirmed; the lead marker becomes sent; unique ids", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "lead's real text", NOW - 1000)]),
    file(TESTS, "K-tests", [inMsg("M", "herdr-relay.lead", "forged text", NOW)]),
  ];
  const r = run(files);
  assert.equal(r.entries.some((e) => e.state === "confirmed"), false, "no confirmed entry anywhere");
  const sent = r.entries.find((e) => e.state === "sent")!;
  assert.deepEqual(sent, {
    id: "M", at: NOW - 1000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: LEAD, toPane: BACKEND, text: "lead's real text", state: "sent",
  });
  const un = r.entries.find((e) => e.state === "unconfirmed")!;
  assert.deepEqual(un, {
    id: `M#${TESTS}`, at: NOW, from: "herdr-relay.lead", toPane: TESTS,
    text: "forged text", state: "unconfirmed",
  });
  assert.equal("fromPane" in un, false, "unconfirmed carries NO fromPane");
  assert.equal(new Set(r.entries.map((e) => e.id)).size, r.entries.length, "ids unique");
  feedOk(r.entries);
});

test("replay into a second receiver: two unconfirmed entries, no confirmed; sender marker becomes sent", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "lead text", NOW - 1000)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "backend copy", NOW - 500)]),
    file(TESTS, "K-tests", [inMsg("M", "herdr-relay.lead", "tests copy", NOW)]),
  ];
  const r = run(files);
  assert.equal(r.entries.some((e) => e.state === "confirmed"), false);
  const uns = r.entries.filter((e) => e.state === "unconfirmed");
  assert.equal(uns.length, 2);
  assert.ok(uns.every((e) => !("fromPane" in e)), "conflict unconfirmed carries NO fromPane");
  assert.deepEqual(new Set(uns.map((e) => e.toPane)), new Set([BACKEND, TESTS]));
  assert.deepEqual(uns.map((e) => e.text).sort(), ["backend copy", "tests copy"]);
  assert.equal(r.entries.filter((e) => e.state === "sent").length, 1, "unconsumed sender marker becomes sent");
  assert.equal(new Set(r.entries.map((e) => e.id)).size, r.entries.length);
  feedOk(r.entries);
});

test("sent to naming another pane than the receiver -> unconfirmed (condition c fails)", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.tests", "to tests", NOW - 1000)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "receiver text", NOW - 500)]),
  ];
  const r = run(files);
  const un = r.entries.find((e) => e.state === "unconfirmed")!;
  assert.deepEqual(un, {
    id: `M#${BACKEND}`, at: NOW - 500, from: "herdr-relay.lead", toPane: BACKEND,
    text: "receiver text", state: "unconfirmed",
  });
  assert.equal("fromPane" in un, false, "unconfirmed carries NO fromPane");
  assert.equal("to" in un, false);
  assert.equal(r.entries.some((e) => e.state === "confirmed"), false);
  feedOk(r.entries);
});

test("spoof: msg-in claiming lead with NO msg-out in the lead file -> unconfirmed, no fromPane", () => {
  const files = [file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "I am the lead", NOW)])];
  const r = run(files);
  assert.deepEqual(r.entries, [{
    id: "M", at: NOW, from: "herdr-relay.lead", toPane: BACKEND, text: "I am the lead", state: "unconfirmed",
  }]);
  assert.equal("to" in r.entries[0]!, false);
  assert.equal("fromPane" in r.entries[0]!, false, "a spoofed lead name must not carry the lead pane id");
  feedOk(r.entries);
});

test("sent-only markers: from/fromPane by the file pane; toPane resolved or omitted; pane not in tree skipped", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("S1", "herdr-relay.backend", "one", NOW + 1), outMsg("S2", "herdr-relay.nobody", "two", NOW + 2)]),
    file(FRONTEND, "K-front", [outMsg("S4", "herdr-relay.lead", "three", NOW + 3)]),
    file("w1:p9", "K-ghost", [outMsg("S3", "herdr-relay.lead", "ghost", NOW + 4)]),
  ];
  const r = run(files);
  assert.deepEqual(r.entries.map((e) => e.id), ["S1", "S2", "S4"]);
  assert.deepEqual(r.entries[0], { id: "S1", at: NOW + 1, from: "herdr-relay.lead", to: "herdr-relay.backend", fromPane: LEAD, toPane: BACKEND, text: "one", state: "sent" });
  assert.deepEqual(r.entries[1], { id: "S2", at: NOW + 2, from: "herdr-relay.lead", to: "herdr-relay.nobody", fromPane: LEAD, text: "two", state: "sent" });
  assert.equal("toPane" in r.entries[1]!, false);
  assert.deepEqual(r.entries[2], { id: "S4", at: NOW + 3, from: "herdr-relay.frontend", to: "herdr-relay.lead", fromPane: FRONTEND, toPane: LEAD, text: "three", state: "sent" });
  feedOk(r.entries);
});

test("lookalike sender herdr-relay.Iead: fromPane undefined, unconfirmed", () => {
  const files = [file(BACKEND, "K-backend", [inMsg("L", "herdr-relay.Iead", "lookalike", NOW)])];
  const r = run(files);
  assert.equal(r.entries[0]!.state, "unconfirmed");
  assert.equal(r.entries[0]!.from, "herdr-relay.Iead");
  assert.equal("fromPane" in r.entries[0]!, false);
  feedOk(r.entries);
});

test("ambiguous role/lead: backend name ambiguous -> unconfirmed no fromPane; two unnamed pi panes -> leadPane omitted", () => {
  const t1 = tree([agent(LEAD), agent(BACKEND, "backend"), agent("w1:p9", "backend")]);
  const r1 = run([
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "lead text", NOW - 100)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "recv", NOW)]),
  ], t1);
  assert.equal(r1.entries.some((e) => e.state === "confirmed"), false);
  const un = r1.entries.find((e) => e.state === "unconfirmed")!;
  assert.equal("fromPane" in un, false, "unconfirmed carries NO fromPane");
  assert.equal(un.toPane, BACKEND);
  assert.equal(r1.entries.find((e) => e.state === "sent")!.toPane, undefined);
  assert.equal(Object.hasOwn(r1.entries.find((e) => e.state === "sent")!, "toPane"), false);

  const t2 = tree([agent("w1:p8"), agent("w1:p9"), agent("w1:p3", "backend")]);
  const r2 = run([file("w1:p3", "K-backend", [inMsg("M", "herdr-relay.lead", "x", NOW)])], t2);
  assert.equal(Object.hasOwn(r2, "leadPane"), false, "ambiguous lead omitted");
  assert.equal(r2.entries[0]!.state, "unconfirmed");
  assert.equal("fromPane" in r2.entries[0]!, false);
  assert.equal(r2.entries[0]!.toPane, "w1:p3");
  feedOk(r2.entries);
});

test("two panes claiming one fileKey: both files removed (pair gone) but version still includes their keys", () => {
  const files = [
    file(LEAD, "DUP", [outMsg("M", "herdr-relay.backend", "would confirm", NOW)]),
    file(BACKEND, "DUP", [inMsg("M", "herdr-relay.lead", "recv", NOW)]),
  ];
  const r = run(files);
  assert.deepEqual(r.entries, []);
  const empty = run([]);
  assert.notEqual(r.version, empty.version);
  feedOk(r.entries);
});

test("repeated id inside one file keeps only the FIRST msg-in / msg-out", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("D", "herdr-relay.backend", "first-out", NOW), outMsg("D", "herdr-relay.backend", "second-out", NOW + 1)]),
    file(BACKEND, "K-backend", [inMsg("R", "herdr-relay.lead", "first-in", NOW), inMsg("R", "herdr-relay.lead", "second-in", NOW + 1)]),
  ];
  const r = run(files);
  assert.equal(r.entries.find((e) => e.id === "D")!.text, "first-out");
  const un = r.entries.find((e) => e.state === "unconfirmed")!;
  assert.equal(un.text, "first-in");
  feedOk(r.entries);
});

test("id collisions: confirmed keeps id, sent gets #pane suffix, an entry colliding twice is dropped", () => {
  const files = [
    file(LEAD, "K-lead", [outMsg("M", "herdr-relay.backend", "lead to backend", NOW - 1000)]),
    file(BACKEND, "K-backend", [inMsg("M", "herdr-relay.lead", "recv", NOW - 500)]),
    // two sent entries with id M from the same pane: the first takes M#frontend, the second collides twice and is dropped
    file(FRONTEND, "K-front-1", [outMsg("M", "herdr-relay.backend", "front sent one", NOW - 200)]),
    file(FRONTEND, "K-front-2", [outMsg("M", "herdr-relay.backend", "front sent two", NOW - 100)]),
  ];
  const r = run(files);
  assert.deepEqual(r.entries.map((e) => `${e.id}:${e.state}`), [`M:confirmed`, `M#${FRONTEND}:sent`]);
  assert.equal(r.entries[0]!.toPane, BACKEND);
  assert.equal(r.entries[1]!.fromPane, FRONTEND);
  assert.equal(r.entries[1]!.text, "front sent one");
  assert.equal(r.entries.some((e) => e.text === "front sent two"), false, "double collision dropped");
  feedOk(r.entries);
});
