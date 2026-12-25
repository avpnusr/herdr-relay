// lc98-f3: the filters of the Deliverables library. Fixtures go through the strict parser: shapes the wire can carry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkClientMsg, parseWorkServerMsg, type WorkDeliverableSummary } from "../../../src/shared/workproto.ts";
import { askFor, filterCount, filtersQuery, olderThanFrom, parseFilters, reviewStateOf, shownItems, type Filters } from "./library.ts";

const SHA = "a".repeat(64);
const item = (over: Record<string, unknown> = {}): WorkDeliverableSummary => {
  const m = parseWorkServerMsg(JSON.stringify({ t: "work.deliverables", session: "shop", items: [{ id: "aaaaaaaa", title: "Report", worker: "tests", workerName: "Pip", workerRole: "Tester", workerAvatar: "pip", ts: 1000, rev: 1, newest: 1, state: "done", files: [], history: [], fileCount: 1, ...over }] }));
  assert.ok(m && m.t === "work.deliverables", "not a wire item");
  return m.items[0]!;
};
const day = (s: string): number => new Date(`${s}T00:00:00`).getTime();

test("filters: they survive the address, and only what the server takes is kept", () => {
  const f: Filters = { q: "guest checkout & co", mission: "m-0123abcd", assignment: "0123abcd", member: "tests", state: "ready", type: "diff", from: "2026-12-01", to: "2026-12-24" };
  assert.deepEqual(parseFilters(filtersQuery(f)), f);
  assert.equal(filtersQuery({}), "");
  assert.deepEqual(parseFilters(undefined), {});
  assert.deepEqual(parseFilters("mission=x&assignment=1&member=../x&state=all&type=exe&from=yesterday&to=2026-02-31&q=%20&extra=1"), {});
  assert.deepEqual(parseFilters("state=bogus&member=lead"), { member: "lead" });
  assert.equal(filterCount({ q: "a", state: "ready" }), 0, "search and status are in sight, they are not counted");
  assert.equal(filterCount({ mission: "m-0123abcd", from: "2026-12-01" }), 2);
});

test("the ask: the server filters, the end date is its `before`, the file type is sent [lc98-f6]", () => {
  const ask = askFor("shop", { q: "x", state: "approved", type: "pdf", from: "2026-12-01", to: "2026-12-24", member: "lead" });
  assert.deepEqual(ask, { t: "work.deliverables", session: "shop", q: "x", member: "lead", state: "approved", type: "pdf", before: day("2026-12-25") });
  assert.ok(parseWorkClientMsg(JSON.stringify(ask)), "the server takes it");
  assert.equal(askFor("shop", { to: "2026-12-24" }, 5000).before, 5000, "a later page: the last item's time");
  assert.equal(askFor("shop", {}, undefined).before, undefined);
});

test("shown items: newest first as sent, once each, cut at the start date; the server filtered the type", () => {
  const a = item({ id: "aaaaaaaa", ts: day("2026-12-20") + 5, files: [{ name: "r.md", sha: SHA, size: 1, type: "markdown" }] });
  const b = item({ id: "bbbbbbbb", ts: day("2026-12-10"), files: [{ name: "x.patch", sha: SHA, size: 1 }] });
  assert.deepEqual(shownItems([[a, b], [b]], {}).map((i) => i.id), ["aaaaaaaa", "bbbbbbbb"]);
  assert.deepEqual(shownItems([[a, b]], { type: "diff" }).map((i) => i.id), ["aaaaaaaa", "bbbbbbbb"], "what the server sent is shown");
  assert.deepEqual(shownItems([[a, b]], { from: "2026-12-15" }).map((i) => i.id), ["aaaaaaaa"]);
  assert.equal(olderThanFrom([a, b], { from: "2026-12-15" }), true, "no older page can match");
  assert.equal(olderThanFrom([a, b], { from: "2026-12-01" }), false);
  assert.equal(olderThanFrom([a, b], {}), false);
});

test("review state: the owner's verdict on the shown revision, else the state of the work (C8)", () => {
  const verdict = (v: "approved" | "changes", rev = 1) => ({ rev, verdict: v, by: "owner", ts: 2000, digest: SHA });
  assert.equal(reviewStateOf(item({ state: "done", digest: SHA })), "none");
  assert.equal(reviewStateOf(item({ state: "ready_for_review", digest: SHA })), "ready");
  assert.equal(reviewStateOf(item({ state: "in_review", digest: SHA })), "in_review");
  assert.equal(reviewStateOf(item({ state: "changes_requested", digest: SHA })), "changes");
  assert.equal(reviewStateOf(item({ state: "working" })), "working");
  assert.equal(reviewStateOf(item({ state: "ready_for_review", digest: SHA, history: [verdict("approved")] })), "approved");
  assert.equal(reviewStateOf(item({ state: "ready_for_review", digest: SHA, rev: 2, newest: 2, history: [verdict("approved", 1)] })), "ready", "an earlier approval stays on its revision");
});
