// lc67 p5 T2: liveAsks (clear rules) + AskView + strict parseQueueAnswer asks block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TIME_MAX, type Ask } from "./queue.ts";
import {
  ASKS_MAX, ASK_GRACE_MS, ASK_MAX_AGE_MS, emptyAnswer, liveAsks, parseAsk, parseQueueAnswer,
  type AskView, type QueueAnswer,
} from "./queueview.ts";

const NOW = 1_700_000_000_000;
const ask = (over: Partial<Ask> = {}): Ask => ({
  id: "aaaaaa01", text: "Decisions needed?", dir: "/home/k/proj", ts: NOW, ...over,
});
const map = (...entries: Array<[string, Ask]>): Map<string, Ask> => new Map(entries);
const answer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: "ok", holdAll: false, skipped: 0, workers: [], ...over,
});
const rawAsk = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "aaaaaa01", text: "Decisions needed?", since: NOW, ...over,
});
const withAsks = (asks: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> =>
  answer({ asks, ...over });
const parsed = (o: unknown): QueueAnswer | undefined => parseQueueAnswer(o);

test("constants and emptyAnswer: ASKS_MAX=4, grace 10 s, max age 24 h; asks absent from empty answers", () => {
  assert.equal(ASKS_MAX, 4);
  assert.equal(ASK_GRACE_MS, 10_000);
  assert.equal(ASK_MAX_AGE_MS, 24 * 3_600_000);
  for (const s of ["ok", "none", "too_large", "unknown", "container"] as const) {
    const a = emptyAnswer(s);
    assert.equal(Object.hasOwn(a, "asks"), false);
    assert.equal(Object.hasOwn(a, "waits"), false);
  }
});

test("liveAsks: no lead fact (undefined) -> no asks; an empty lead fact keeps asks", () => {
  const m = map(["", ask()]);
  assert.deepEqual(liveAsks(m, undefined, NOW), []);
  assert.equal(liveAsks(m, {}, NOW).length, 1);
});

test("liveAsks: inputAt clears strictly after ts (equal kept, +1 ms dropped); age/future boundaries", () => {
  const m = map(["", ask({ ts: NOW })]);
  assert.equal(liveAsks(m, { inputAt: NOW }, NOW).length, 1, "inputAt == ts kept");
  assert.equal(liveAsks(m, { inputAt: NOW + 1 }, NOW).length, 0, "inputAt > ts dropped");
  assert.equal(liveAsks(m, { inputAt: NOW - 1 }, NOW).length, 1);
  assert.equal(liveAsks(map(["", ask({ ts: NOW + 60_000 })]), {}, NOW).length, 1, "ts == now+60 s kept");
  assert.equal(liveAsks(map(["", ask({ ts: NOW + 60_001 })]), {}, NOW).length, 0, "ts > now+60 s dropped");
  const ageNow = NOW + ASK_MAX_AGE_MS;
  assert.equal(liveAsks(map(["", ask({ ts: NOW })]), {}, ageNow).length, 1, "age == 24 h kept");
  assert.equal(liveAsks(map(["", ask({ ts: NOW })]), {}, ageNow + 1).length, 0, "age 24 h + 1 ms dropped");
});

test("liveAsks: workedAt clears strictly after ts + grace (ts+grace kept, +1 dropped)", () => {
  const m = map(["", ask({ ts: NOW })]);
  assert.equal(liveAsks(m, { workedAt: NOW + ASK_GRACE_MS }, NOW).length, 1, "workedAt == ts+10 s kept");
  assert.equal(liveAsks(m, { workedAt: NOW + ASK_GRACE_MS + 1 }, NOW).length, 0, "workedAt > ts+10 s dropped");
  assert.equal(liveAsks(m, { workedAt: NOW }, NOW).length, 1);
  assert.equal(liveAsks(m, { workedAt: NOW - 1 }, NOW).length, 1);
  assert.equal(liveAsks(m, { workedAt: NOW + 1, inputAt: NOW + 1 }, NOW).length, 0, "either fact clears");
});

test("liveAsks S2: workedAt only for asks older than trackedSince (strict a.ts < trackedSince)", () => {
  const start = NOW;
  const pre = map(["", ask({ ts: start - 1 })]);
  const at = map(["", ask({ ts: start })]);
  const post = map(["", ask({ ts: start + 100 })]);
  assert.equal(liveAsks(pre, { workedAt: start + 11_000, trackedSince: start }, NOW).length, 0, "pre-start ask still clears");
  assert.equal(liveAsks(at, { workedAt: start + 11_000, trackedSince: start }, NOW).length, 1, "ts == trackedSince kept (strict)");
  assert.equal(liveAsks(post, { workedAt: start + 11_000, trackedSince: start }, NOW).length, 1, "post-start ask kept");
  assert.equal(liveAsks(post, { workedAt: start + 100 + ASK_GRACE_MS + 1, trackedSince: start }, NOW).length, 1, "worker wake after grace keeps post-start ask");
  assert.equal(liveAsks(at, { workedAt: start + 11_000 }, NOW).length, 0, "no trackedSince keeps old workedAt rule");
});

test("liveAsks: newest first, cap 4 after filtering; old expired asks do not take cap slots", () => {
  const times = [5000, 1000, 3000, 4000, 2000];
  const asks = map(...times.map((d, i) => [`k${i}`, ask({ id: `0000000${i + 1}`, text: `q${i}`, ts: NOW - d })] as [string, Ask]));
  assert.deepEqual(liveAsks(asks, {}, NOW).map((a) => a.since), [NOW - 1000, NOW - 2000, NOW - 3000, NOW - 4000]);
  const liveTwo = [ask({ id: "00000001", text: "live1", ts: NOW - 10 }), ask({ id: "00000002", text: "live2", ts: NOW - 20 })];
  const expired = [0, 1, 2, 3].map((i) => ask({ id: `0000001${i}`, text: `old${i}`, ts: NOW - ASK_MAX_AGE_MS - 1000 - i }));
  const mixed = map(...[...liveTwo, ...expired].map((a, i) => [`k${i}`, a] as [string, Ask]));
  assert.deepEqual(liveAsks(mixed, {}, NOW).map((a) => a.text), ["live1", "live2"]);
});

test("liveAsks: AskView maps fields (options copied, task optional, no dir), output is fresh", () => {
  const a = ask({ options: ["Take A", "Take B"], task: "lc67-x", ts: NOW - 50 });
  const out = liveAsks(map(["lc67-x", a]), {}, NOW);
  assert.deepEqual(out, [{
    id: "aaaaaa01", text: "Decisions needed?", options: ["Take A", "Take B"], task: "lc67-x", since: NOW - 50,
  }]);
  assert.equal(Object.hasOwn(out[0]!, "dir"), false);
  out[0]!.options!.push("X");
  assert.deepEqual(a.options, ["Take A", "Take B"], "options copied, input untouched");
  const minimal = liveAsks(map(["", ask()]), {}, NOW)[0]!;
  assert.deepEqual(minimal, { id: "aaaaaa01", text: "Decisions needed?", since: NOW });
  assert.equal(Object.hasOwn(minimal, "options"), false);
  assert.equal(Object.hasOwn(minimal, "task"), false);
});

test("parseAsk: minimal/full valid, options copied; invalid direct", () => {
  assert.deepEqual(parseAsk(rawAsk()), { id: "aaaaaa01", text: "Decisions needed?", since: NOW });
  const full = parseAsk(rawAsk({ options: ["A", "B"], task: "lc67-x" }));
  assert.deepEqual(full, { id: "aaaaaa01", text: "Decisions needed?", options: ["A", "B"], task: "lc67-x", since: NOW });
  assert.equal(parseAsk(rawAsk({ options: ["A", "A"] })), undefined);
  assert.equal(parseAsk(rawAsk({ text: "a\nb" })), undefined);
});

test("parseQueueAnswer asks: valid roundtrip, no asks key when absent, deep copy (no shared objects)", () => {
  const input = JSON.parse(JSON.stringify(withAsks([
    rawAsk(),
    rawAsk({ id: "bbbbbb02", text: "Pick one", options: ["A", "B"], task: "lc67-x", since: NOW + 5 }),
  ])));
  const got = parsed(input);
  assert.deepEqual(got, {
    state: "ok", holdAll: false, skipped: 0, workers: [], asks: [
      { id: "aaaaaa01", text: "Decisions needed?", since: NOW },
      { id: "bbbbbb02", text: "Pick one", options: ["A", "B"], task: "lc67-x", since: NOW + 5 },
    ],
  } satisfies QueueAnswer);
  assert.notEqual(got, input);
  assert.notEqual(got!.asks, input.asks);
  assert.notEqual(got!.asks![0], input.asks[0]);
  assert.notEqual(got!.asks![1]!.options, input.asks[1].options);
  input.asks[1].options[0] = "CHANGED";
  assert.deepEqual(got!.asks![1]!.options, ["A", "B"]);
  assert.equal(Object.hasOwn(got!.asks![0]!, "options"), false);
  assert.equal(Object.hasOwn(got!.asks![0]!, "task"), false);
  const noAsks = parsed(answer());
  assert.equal(Object.hasOwn(noAsks!, "asks"), false);
  assert.deepEqual(noAsks, emptyAnswer("ok"));
});

test("parseQueueAnswer asks: answer-level and item-level refusals (shape, state, dup id, options, text/task, ts)", () => {
  const deny = (label: string, o: unknown): void => { assert.equal(parsed(o), undefined, label); };
  const fresh = (): any => JSON.parse(JSON.stringify(withAsks([rawAsk()])));
  deny("unknown top key", { ...answer(), extra: 1 });
  deny("unknown ask key", withAsks([rawAsk({ extra: 1 })]));
  deny("missing id", withAsks([{ text: "Q", since: 1 }]));
  deny("missing text", withAsks([{ id: "aaaaaa01", since: 1 }]));
  deny("missing since", withAsks([{ id: "aaaaaa01", text: "Q" }]));
  deny("bad id", withAsks([rawAsk({ id: "XYZ" })]));
  deny("empty ask text", withAsks([rawAsk({ text: "" })]));
  deny("ask text 201", withAsks([rawAsk({ text: "a".repeat(201) })]));
  deny("newline in text", withAsks([rawAsk({ text: "a\nb" })]));
  deny("tab in text", withAsks([rawAsk({ text: "a\tb" })]));
  deny("bidi in text", withAsks([rawAsk({ text: "a\u202Eb" })]));
  deny("filler in text", withAsks([rawAsk({ text: "a\u3164b" })]));
  deny("html in text", withAsks([rawAsk({ text: "<b>x</b>" })]));
  deny("option 41 chars", withAsks([rawAsk({ options: ["a".repeat(41)] })]));
  deny("option empty", withAsks([rawAsk({ options: [""] })]));
  deny("option duplicate", withAsks([rawAsk({ options: ["A", "A"] })]));
  deny("option slash first", withAsks([rawAsk({ options: ["/clear"] })]));
  deny("option bang first", withAsks([rawAsk({ options: ["!bang"] })]));
  deny("option leading space", withAsks([rawAsk({ options: [" A"] })]));
  deny("option trailing space", withAsks([rawAsk({ options: ["A "] })]));
  deny("option space only", withAsks([rawAsk({ options: [" "] })]));
  deny("option html", withAsks([rawAsk({ options: ["<A>"] })]));
  deny("non-array options string", withAsks([rawAsk({ options: "A" })]));
  deny("non-array options null", withAsks([rawAsk({ options: null })]));
  deny("non-array options object", withAsks([rawAsk({ options: { A: 1 } })]));
  deny("5 options", withAsks([rawAsk({ options: ["A", "B", "C", "D", "E"] })]));
  deny("bad task", withAsks([rawAsk({ task: "a b" })]));
  deny("task __proto__", withAsks([rawAsk({ task: "__proto__" })]));
  deny("task null", withAsks([rawAsk({ task: null })]));
  deny("since float", withAsks([rawAsk({ since: 1.5 })]));
  deny("since negative", withAsks([rawAsk({ since: -1 })]));
  deny("since string", withAsks([rawAsk({ since: "1" })]));
  deny("since huge", withAsks([rawAsk({ since: TIME_MAX + 1 })]));
  deny("asks empty", withAsks([]));
  deny("asks 5", withAsks(Array.from({ length: 5 }, (_, i) => rawAsk({ id: `0000000${i}` }))));
  deny("duplicate ids", withAsks([rawAsk(), rawAsk({ text: "Q2" })]));
  deny("asks non-array", answer({ asks: "x" }));
  deny("asks null", answer({ asks: null }));
  for (const state of ["none", "too_large", "unknown", "container"] as const) {
    deny(`state ${state} with asks`, withAsks([rawAsk()], { state }));
  }
  const protoItem = JSON.parse('{"state":"ok","holdAll":false,"skipped":0,"workers":[],"asks":[{"id":"aaaaaa01","text":"Q?","since":1,"__proto__":{"x":1}}]}');
  deny("own __proto__ in ask item", protoItem);
  const c = fresh(); c.asks[0].constructor = {};
  deny("own constructor in ask item", c);
  const top = JSON.parse('{"__proto__":{"x":1},"state":"ok","holdAll":false,"skipped":0,"workers":[]}');
  deny("own __proto__ top level", top);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("parseQueueAnswer asks: middle slash/bang and internal spaces remain valid (N1 only leading)", () => {
  const got = parsed(withAsks([rawAsk({ options: ["Take A/B", "Ship it!", "A  B"] })]));
  assert.ok(got);
  assert.deepEqual(got.asks![0]!.options, ["Take A/B", "Ship it!", "A  B"]);
});

test("parseQueueAnswer asks: accepts exactly 4 valid asks and TIME_MAX since", () => {
  const four = Array.from({ length: 4 }, (_, i) => rawAsk({ id: `0000000${i}`, since: i === 0 ? TIME_MAX : NOW + i }));
  const got = parsed(withAsks(four));
  assert.ok(got);
  assert.equal(got.asks!.length, 4);
  assert.equal(got.asks![0]!.since, TIME_MAX);
  assert.deepEqual(got.asks!.map((a) => a.id), ["00000000", "00000001", "00000002", "00000003"]);
});
