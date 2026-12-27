// lc98-f8 R113, R114, R224: what the Team Room takes from the work records.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkServerMsg, type WorkServerMsg } from "../../../src/shared/workproto.ts";
import { activeMissions, cardOfMember, nextResult, resultsKnown, reviewItems, withReviews } from "./roomwork.ts";

const NOW = Date.UTC(2026, 11, 24, 12);
const part = (over: Record<string, unknown> = {}) => ({ id: "aaaaaaaa", task: "t1", member: { name: "Kit", avatar: "kit" }, state: "ready_for_review", ...over });
const row = (over: Record<string, unknown> = {}) => ({ id: "aaaaaaaa", root: "aaaaaaaa", title: "Payment form", state: "ready_for_review", parts: [part()], buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [], fileCount: 0, ts: NOW, ...over });
const card = (over: Record<string, unknown>) => ({ id: "m-00000001", title: "Checkout", objective: "Guests can pay.", status: "active", lead: { name: "Milo", avatar: "milo" }, participants: [], progress: { completed: 1, total: 3 }, decisions: 0, blockers: [], deliverables: 0, ...over });
const answer = (missions: unknown[], assignments: unknown[]): Extract<WorkServerMsg, { t: "work.missions" }> => {
  const m = parseWorkServerMsg(JSON.stringify({ t: "work.missions", session: "shop", missions, assignments }));
  assert.ok(m, "not a wire message");
  return m as Extract<WorkServerMsg, { t: "work.missions" }>;
};

test("one banner item per result that waits, with its viewer link; nothing else makes one", () => {
  const data = answer([], [row(), row({ id: "bbbbbbbb", root: "bbbbbbbb", title: "Cart", state: "working", parts: [part({ id: "bbbbbbbb", state: "working" })] })]);
  assert.deepEqual(reviewItems("shop", data), [{ session: "shop", paneId: "", kind: "review", review: { id: "aaaaaaaa", title: "Payment form", href: "#/s/shop/deliverables/aaaaaaaa", member: { name: "Kit", avatar: "kit" } } }]);
  assert.deepEqual(reviewItems("shop", undefined), []);
});

test("results go after what an agent asks or waits for, before the finished ones", () => {
  const of = (kind: "ask" | "blocked" | "done", paneId: string) => ({ session: "shop", paneId, kind });
  const reviews = reviewItems("shop", answer([], [row()]));
  assert.deepEqual(withReviews([of("ask", "p1"), of("blocked", "p2"), of("done", "p3")], reviews).map((i) => i.kind), ["ask", "blocked", "review", "done"]);
  assert.deepEqual(withReviews([of("ask", "p1")], reviews).map((i) => i.kind), ["ask", "review"]);
});

test("the person of a result is their card when they have one, else a face from the record, never another agent's", () => {
  const kit = { paneId: "p1", label: "Kit", session: "shop" };
  assert.equal(cardOfMember([kit] as never, "shop", { name: "Kit", avatar: "kit" }), kit);
  const gone = cardOfMember([kit] as never, "shop", { name: "Old", avatar: "rose" });
  assert.equal(gone.label, "Old");
  assert.equal(gone.paneId, "");
  assert.equal(gone.persona.file, "rose");
});

test("mission lines: the active ones, those that need attention first, three at most", () => {
  const data = answer([
    card({ id: "m-00000001", title: "One" }),
    card({ id: "m-00000002", title: "Done", status: "completed" }),
    card({ id: "m-00000003", title: "Stuck", status: "needs_attention" }),
    card({ id: "m-00000004", title: "Three" }),
    card({ id: "m-00000005", title: "Four" }),
  ], []);
  assert.deepEqual(activeMissions("shop", data).map((m) => [m.title, m.progress, m.attention]), [["Stuck", "1 of 3 complete", true], ["One", "1 of 3 complete", false], ["Three", "1 of 3 complete", false]]);
  assert.equal(activeMissions("shop", data)[0]!.href, "#/s/shop/missions/m-00000003");
  assert.deepEqual(activeMissions("shop", undefined), []);
});

test("a result with changes requested is in the banner and says so [lc98-f10 r12-6]", () => {
  const data = answer([], [row({ state: "changes_requested", parts: [part({ state: "changes_requested" })] })]);
  assert.deepEqual(reviewItems("shop", data).map((i) => i.review), [{ id: "aaaaaaaa", title: "Payment form", href: "#/s/shop/deliverables/aaaaaaaa", member: { name: "Kit", avatar: "kit" }, changes: true }]);
});

test("\"nothing needs you\" can only be said of records that were read, or of a server without them [lc98-f10 r12-6]", () => {
  assert.equal(resultsKnown({}), false, "loading");
  assert.equal(resultsKnown({ error: "noanswer" }), false);
  assert.equal(resultsKnown({ error: "refused" }), false);
  assert.equal(resultsKnown({ error: "unavailable" }), true);
  assert.equal(resultsKnown({ data: {} }), true);
  assert.equal(resultsKnown({ data: {}, error: "noanswer" }), true, "what was read stays read");
});

test("next result [lc114-b1]: not its own chain, the other waiting part of a group, the list's filter kept", () => {
  const other = row({ id: "bbbbbbbb", root: "bbbbbbbb", title: "Cart", parts: [part({ id: "bbbbbbbb" })] });
  const mine = new Set(["aaaaaaaa", "cccccccc"]);
  assert.deepEqual(nextResult("shop", answer([], [row(), other]), mine, "state=ready"), { href: "#/s/shop/deliverables/bbbbbbbb?state=ready", waiting: 1 });
  assert.equal(nextResult("shop", answer([], [row()]), mine), "none");
  const group = row({ state: "working", parts: [part(), part({ id: "dddddddd", state: "changes_requested" }), part({ id: "eeeeeeee" })] });
  assert.deepEqual(nextResult("shop", answer([], [group]), mine), { href: "#/s/shop/deliverables/eeeeeeee", waiting: 1 });
  assert.equal(nextResult("shop", answer([], [row({ parts: [part(), part({ id: "dddddddd", state: "working" })] })]), mine), "none");
});

test("next result [lc114-b1]: a cut or missing answer claims nothing", () => {
  const data = answer([], [row()]);
  for (const d of [undefined, { ...data, more: true as const }, { ...data, notice: "cut" }]) assert.equal(nextResult("shop", d, new Set(["aaaaaaaa"])), undefined);
});
