// lc113-a1: liveAsks (decided ids + 72 h), AskView and the strict parseQueueAnswer asks block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ASKS_KEPT, TIME_MAX, type Ask } from "./queue.ts";
import {
  ASKS_MAX, ASK_MAX_AGE_MS, emptyAnswer, liveAsks, parseAsk, parseQueueAnswer,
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
const noDecision = { decided: new Set<string>() };

test("constants and emptyAnswer: ASKS_MAX=8 shown, ASKS_KEPT=32 kept, max age 72 h; asks absent from empty answers", () => {
  assert.equal(ASKS_MAX, 8);
  assert.equal(ASKS_KEPT, 32);
  assert.equal(ASK_MAX_AGE_MS, 72 * 3_600_000);
  for (const s of ["ok", "none", "too_large", "unknown", "container"] as const) {
    const a = emptyAnswer(s);
    assert.equal(Object.hasOwn(a, "asks"), false);
    assert.equal(Object.hasOwn(a, "waits"), false);
  }
});

test("liveAsks: no lead fact (undefined) -> no asks; an empty lead fact keeps asks", () => {
  const m = map(["", ask()]);
  assert.deepEqual(liveAsks(m, undefined, NOW), []);
  assert.equal(liveAsks(m, noDecision, NOW).length, 1);
});

test("liveAsks: owner input and lead work clear nothing; a decided id clears only its own question", () => {
  const m = map(["t1", ask({ id: "aaaaaaaa", task: "t1" })], ["t2", ask({ id: "bbbbbbbb", task: "t2" })]);
  const oldLead = { decided: new Set<string>(), inputAt: NOW + 10_000, workedAt: NOW + 10_000, trackedSince: NOW + 10_000 };
  assert.deepEqual(liveAsks(m, oldLead as unknown as { decided: ReadonlySet<string> }, NOW).map((a) => a.id), ["aaaaaaaa", "bbbbbbbb"]);
  assert.deepEqual(liveAsks(m, { decided: new Set(["aaaaaaaa"]) }, NOW).map((a) => a.id), ["bbbbbbbb"]);
  assert.deepEqual(liveAsks(m, { decided: new Set(["bbbbbbbb"]) }, NOW).map((a) => a.id), ["aaaaaaaa"]);
  assert.deepEqual(liveAsks(m, { decided: new Set(["cccccccc"]) }, NOW).map((a) => a.id), ["aaaaaaaa", "bbbbbbbb"]);
});

test("liveAsks: age 72 h edge and future ask slack", () => {
  const m = map(["", ask({ ts: NOW })]);
  assert.equal(liveAsks(map(["", ask({ ts: NOW + 60_000 })]), noDecision, NOW).length, 1, "ts == now+60 s kept");
  assert.equal(liveAsks(map(["", ask({ ts: NOW + 60_001 })]), noDecision, NOW).length, 0, "ts > now+60 s dropped");
  const ageNow = NOW + ASK_MAX_AGE_MS;
  assert.equal(liveAsks(m, noDecision, ageNow).length, 1, "age == 72 h kept");
  assert.equal(liveAsks(m, noDecision, ageNow + 1).length, 0, "age 72 h + 1 ms dropped");
});

test("liveAsks: newest first, cap 8 after filtering; old expired asks do not take cap slots", () => {
  const times = [9000, 1000, 5000, 3000, 7000, 4000, 2000, 8000, 6000];
  const asks = map(...times.map((d, i) => [`k${i}`, ask({ id: `0000000${i + 1}`, text: `q${i}`, ts: NOW - d })] as [string, Ask]));
  const got = liveAsks(asks, noDecision, NOW);
  assert.equal(got.length, 8);
  assert.deepEqual(got.map((a) => a.since), [NOW - 1000, NOW - 2000, NOW - 3000, NOW - 4000, NOW - 5000, NOW - 6000, NOW - 7000, NOW - 8000]);
  const liveTwo = [ask({ id: "00000001", text: "live1", ts: NOW - 10 }), ask({ id: "00000002", text: "live2", ts: NOW - 20 })];
  const expired = Array.from({ length: 8 }, (_, i) => ask({ id: `0000001${i}`, text: `old${i}`, ts: NOW - ASK_MAX_AGE_MS - 1000 - i }));
  const mixed = map(...[...liveTwo, ...expired].map((a, i) => [`k${i}`, a] as [string, Ask]));
  assert.deepEqual(liveAsks(mixed, noDecision, NOW).map((a) => a.text), ["live1", "live2"]);
});

test("liveAsks: AskView maps fields (options copied, task optional, no dir), output is fresh", () => {
  const a = ask({ options: ["Take A", "Take B"], task: "lc67-x", ts: NOW - 50 });
  const out = liveAsks(map(["lc67-x", a]), noDecision, NOW);
  assert.deepEqual(out, [{
    id: "aaaaaa01", text: "Decisions needed?", options: ["Take A", "Take B"], task: "lc67-x", since: NOW - 50,
  }] satisfies AskView[]);
  assert.equal(Object.hasOwn(out[0]!, "dir"), false);
  out[0]!.options!.push("X");
  assert.deepEqual(a.options, ["Take A", "Take B"], "options copied, input untouched");
  const minimal = liveAsks(map(["", ask()]), noDecision, NOW)[0]!;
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
  deny("asks 9", withAsks(Array.from({ length: 9 }, (_, i) => rawAsk({ id: `0000000${i}` }))));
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

test("parseQueueAnswer asks: accepts 8 valid asks and TIME_MAX since; 5 is no longer a refusal", () => {
  const five = Array.from({ length: 5 }, (_, i) => rawAsk({ id: `0000000${i}` }));
  assert.equal(parsed(withAsks(five))?.asks?.length, 5);
  const eight = Array.from({ length: 8 }, (_, i) => rawAsk({ id: `0000000${i}`, since: i === 0 ? TIME_MAX : NOW + i }));
  const got = parsed(withAsks(eight));
  assert.ok(got);
  assert.equal(got.asks!.length, 8);
  assert.equal(got.asks![0]!.since, TIME_MAX);
  assert.deepEqual(got.asks!.map((a) => a.id), ["00000000", "00000001", "00000002", "00000003", "00000004", "00000005", "00000006", "00000007"]);
});

test("[lc116-sfix] liveAsks skips a duplicate question id, keeping the newest entry", () => {
  const m = map(
    ["t1", ask({ id: "aaaaaaaa", task: "t1", text: "Old copy?", ts: NOW - 1_000 })],
    ["t2", ask({ id: "aaaaaaaa", task: "t2", text: "New copy?", ts: NOW })],
  );
  const got = liveAsks(m, noDecision, NOW);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.text, "New copy?");
  assert.equal(got[0]!.task, "t2");
});
