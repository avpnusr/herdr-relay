// lc67 e2: timeline link messages -> Handoff message rows (row 10).
import { test } from "node:test";
import assert from "node:assert/strict";
import { messageHandoffs } from "./handoffmsgs.ts";
import type { TimelineAnswer, TimelineLane } from "../../../src/shared/timeline.ts";

const NOW = 1_700_000_000_000;
const lane = (group: string, role: string, plain?: true): TimelineLane => ({ group, role, ...(plain ? { plain } : {}), bars: [], marks: [] });
const tl = (lanes: TimelineLane[], links: Array<Record<string, unknown>>): TimelineAnswer =>
  ({ from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes, links: links as unknown as TimelineAnswer["links"] });
const lk = (a: number, b: number, bs: number): Record<string, unknown> => ({ a, as: bs - 1, b, bs });
const L = (...roles: string[]): TimelineLane[] => roles.map((r) => lane("acme", r));
const call = (links: TimelineAnswer | undefined, now = NOW) => messageHandoffs({ session: "acme", now, links });

test("message rows: one link -> n1; chained links within 10 min merge; at newest, id firstBs, no subject", () => {
  const t0 = NOW - 20 * 60_000;
  const one = call(tl(L("lead", "backend"), [lk(0, 1, t0)]));
  assert.deepEqual(one, [{
    id: `m|lead|backend|${t0}`, from: "lead", to: "backend", state: "message", at: t0, ref: { t: "messages", n: 1 },
  }]);
  const t1 = t0 + 9 * 60_000 + 59_000;
  const t2 = t1 + 9 * 60_000 + 59_000;
  const chain = call(tl(L("lead", "backend"), [lk(0, 1, t0), lk(0, 1, t1), lk(0, 1, t2)]));
  assert.deepEqual(chain, [{
    id: `m|lead|backend|${t0}`, from: "lead", to: "backend", state: "message", at: t2, ref: { t: "messages", n: 3 },
  }]);
  assert.equal("subject" in chain[0]!, false);
});

test("gap boundary: exactly 10:00 merges, 10:01 splits into two rows", () => {
  const t0 = NOW - 30 * 60_000;
  const merge = call(tl(L("lead", "backend"), [lk(0, 1, t0), lk(0, 1, t0 + 10 * 60_000)]));
  assert.equal(merge.length, 1);
  assert.deepEqual(merge[0]!.ref, { t: "messages", n: 2 });
  assert.equal(merge[0]!.at, t0 + 10 * 60_000);
  const split = call(tl(L("lead", "backend"), [lk(0, 1, t0), lk(0, 1, t0 + 10 * 60_000 + 1000)]));
  assert.equal(split.length, 2);
  assert.deepEqual(split.map((h) => h.at), [t0 + 10 * 60_000 + 1000, t0]);
  assert.deepEqual(split.map((h) => h.ref), [{ t: "messages", n: 1 }, { t: "messages", n: 1 }]);
});

test("directed pairs stay separate (A->B vs B->A); duplicate timestamps yield n count and unique ids across pairs", () => {
  const t = NOW - 5000;
  const twoWays = call(tl(L("lead", "backend"), [lk(0, 1, t), lk(1, 0, t)]));
  assert.equal(twoWays.length, 2);
  assert.deepEqual(new Set(twoWays.map((h) => h.id)), new Set([`m|lead|backend|${t}`, `m|backend|lead|${t}`]));
  assert.equal(new Set(twoWays.map((h) => h.id)).size, 2);
  const dup = call(tl(L("lead", "backend"), [lk(0, 1, t), lk(0, 1, t), lk(0, 1, t)]));
  assert.equal(dup.length, 1);
  assert.deepEqual(dup[0]!.ref, { t: "messages", n: 3 });
  const lead = lane("acme", "lead");
  const withTwoPairs = call(tl([lead, lane("acme", "backend"), lane("acme", "tests")], [lk(0, 1, t), lk(0, 2, t)]));
  assert.equal(withTwoPairs.length, 2);
  assert.equal(new Set(withTwoPairs.map((h) => h.id)).size, 2);
});

test("lane filter: other group, plain lane, bad indexes skipped; slack > 60 s and negative/non-finite bs dropped", () => {
  const t = NOW - 1000;
  const lanes = [lane("acme", "lead"), lane("other", "backend"), lane("acme", "pi", true), lane("acme", "tests")];
  const out = call(tl(lanes, [
    lk(0, 1, t), lk(1, 0, t + 1), lk(0, 2, t + 2), lk(0, 9, t + 3), lk(-1, 0, t + 4), lk(0.5, 0, t + 5),
    lk(0, 3, NOW + 60_001), lk(0, 3, -1), { a: 0, as: 1, b: 3, bs: Number.NaN }, lk(0, 3, t),
  ]));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.from, "lead");
  assert.equal(out[0]!.to, "tests");
  assert.equal(out[0]!.at, t);
  const near = call(tl(L("lead", "tests"), [lk(0, 1, NOW + 60_000)]));
  assert.equal(near.length, 1);
});

test("link cap: at most the newest 40 links are used before merging", () => {
  const links = Array.from({ length: 60 }, (_, i) => lk(0, 1, NOW - 100_000 + i * 1000));
  const shuffled = [...links.slice(20), ...links.slice(0, 20)];
  const out = call(tl(L("lead", "backend"), shuffled));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0]!.ref, { t: "messages", n: 40 });
  assert.equal(out[0]!.at, NOW - 100_000 + 59_000);
  assert.equal(out[0]!.id, `m|lead|backend|${NOW - 100_000 + 20_000}`);
});

test("junk never throws: missing/malformed links, lanes, session, now", () => {
  for (const links of [undefined, null, 5, {}, { lanes: null, links: null }, { lanes: [null, 5], links: [null, 5, "x"] }] as unknown[]) {
    let out: unknown;
    assert.doesNotThrow(() => { out = messageHandoffs({ session: "acme", now: NOW, links: links as TimelineAnswer | undefined }); });
    assert.equal(Array.isArray(out), true);
  }
  assert.doesNotThrow(() => messageHandoffs({ session: null as never, now: Number.NaN, links: tl(L("lead"), [lk(0, 1, 1)]) }));
});
