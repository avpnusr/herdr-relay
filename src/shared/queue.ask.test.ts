// lc67 p5 T1: ask / askclear events, validators, encode/parse, fold and cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASK_OPTION_MAX, ASK_OPTIONS_MAX, isAskOptions, isOption, isSummary,
} from "./queueassign.ts";
import {
  ASKS_KEPT, QUEUE_LINE_MAX, TIME_MAX, encodeQueueEvent, foldQueue, parseQueueLine,
  type QueueEvent,
} from "./queue.ts";

type AskEvent = Extract<QueueEvent, { t: "ask" }>;
type ClearEvent = Extract<QueueEvent, { t: "askclear" }>;
const ask = (over: Partial<AskEvent> = {}): AskEvent => ({
  t: "ask", id: "aaaaaa01", text: "Decisions needed: A or B?", dir: "/home/k/proj", ts: 1765950000000, ...over,
});
const clear = (over: Partial<ClearEvent> = {}): ClearEvent => ({ t: "askclear", ...over });
const raw = (o: Record<string, unknown>): QueueEvent | undefined => parseQueueLine(JSON.stringify(o));
const log = (...es: QueueEvent[]): string => es.map(encodeQueueEvent).join("");
const id = (n: number): string => n.toString(16).padStart(8, "0");

test("validators: ASK_OPTION_MAX/ASK_OPTIONS_MAX, isOption (TITLE class 1..40), isAskOptions (1..4, unique)", () => {
  assert.equal(ASK_OPTION_MAX, 40);
  assert.equal(ASK_OPTIONS_MAX, 4);
  for (const s of ["A", "Take A", "Take  A", "Fix café & über! #2: (ok)/x+y_z%?;.,'@-", "Take / A!", "a".repeat(40)]) {
    assert.equal(isOption(s), true, JSON.stringify(s));
  }
  for (const s of ["", "a".repeat(41), "a\nb", "a\tb", "a\0b", "a\rb", "a\u202Eb", "a\u3164b", "a\u115Fb",
    "<x>", 'say "hi"', "x`y", "$x", "{x}", "x=y", null, 5,
    "/clear", "!bang", "/", "!", " leading", "trailing ", " "]) {
    assert.equal(isOption(s), false, `option ${JSON.stringify(s)}`);
  }
  assert.equal(isAskOptions(["A"]), true);
  assert.equal(isAskOptions(["A", "B", "C", "D"]), true);
  const sparse = ["A", , "B"] as unknown;
  for (const v of [
    [], ["A", "B", "C", "D", "E"], ["A", "A"], ["A", 1], "A", null, 5, {}, sparse,
    Object.assign(["A"], { extra: 1 }),
  ]) assert.equal(isAskOptions(v), false, `options ${JSON.stringify(v)}`);
  assert.equal(isSummary("Decisions needed: A or B?"), true);
  assert.equal(isSummary("a".repeat(200)), true);
});

test("encodeQueueEvent: ask fixed key order t,id,text,options?,task?,dir,ts; askclear t,task?", () => {
  assert.equal(
    encodeQueueEvent(ask()),
    '{"t":"ask","id":"aaaaaa01","text":"Decisions needed: A or B?","dir":"/home/k/proj","ts":1765950000000}\n',
  );
  const full = ask({ options: ["Take A", "Take B"], task: "lc67-x" });
  assert.equal(
    encodeQueueEvent(full),
    '{"t":"ask","id":"aaaaaa01","text":"Decisions needed: A or B?","options":["Take A","Take B"],"task":"lc67-x","dir":"/home/k/proj","ts":1765950000000}\n',
  );
  assert.equal(encodeQueueEvent(clear()), '{"t":"askclear"}\n');
  assert.equal(encodeQueueEvent(clear({ task: "lc67-x" })), '{"t":"askclear","task":"lc67-x"}\n');
  for (const e of [ask(), full, ask({ task: "t1" }), ask({ options: ["Only"] }), clear(), clear({ task: "t1" })]) {
    const line = encodeQueueEvent(e);
    assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"));
    assert.deepEqual(parseQueueLine(line), e, `roundtrip ${line}`);
  }
});

test("parse: extra unknown keys dropped; own __proto__ extra dropped (no pollution)", () => {
  assert.deepEqual(raw({ ...ask(), junk: 1, by: "lead" }), ask());
  assert.deepEqual(raw({ ...clear(), junk: 1 }), clear());
  const line = '{"__proto__":{"t":"ask"},"t":"ask","id":"aaaaaa01","text":"Q?","dir":"/p","ts":1}';
  assert.deepEqual(parseQueueLine(line), ask({ id: "aaaaaa01", text: "Q?", dir: "/p", ts: 1 }));
  assert.equal(({} as Record<string, unknown>).t, undefined, "no prototype pollution");
  const parsed = parseQueueLine(encodeQueueEvent(ask())) as Record<string, unknown>;
  for (const k of ["options", "task"]) assert.equal(k in parsed, false, `no ${k} key when absent`);
});

test("ask refusals: missing/bad required fields, text hazards, options, task, dir, ts", () => {
  const base = ask() as unknown as Record<string, unknown>;
  for (const k of ["id", "text", "dir", "ts"]) {
    const o = { ...base }; delete o[k];
    assert.equal(parseQueueLine(JSON.stringify(o)), undefined, `missing ${k}`);
  }
  const bad: Array<[string, Record<string, unknown>]> = [
    ["id-bad", { id: "XYZ" }], ["id-upper", { id: "AAAAAAAA" }], ["id-short", { id: "abc" }], ["id-null", { id: null }],
    ["text-empty", { text: "" }], ["text-201", { text: "a".repeat(201) }], ["text-newline", { text: "a\nb" }],
    ["text-tab", { text: "a\tb" }], ["text-nul", { text: "a\0b" }], ["text-bidi", { text: "a\u202Eb" }],
    ["text-filler", { text: "a\u3164b" }], ["text-lt", { text: "a<b" }], ["text-quote", { text: 'a"b' }],
    ["text-backtick", { text: "a`b" }], ["text-dollar", { text: "a$b" }], ["text-null", { text: null }],
    ["text-number", { text: 5 }],
    ["options-empty", { options: [] }], ["options-5", { options: ["A", "B", "C", "D", "E"] }],
    ["options-dup", { options: ["A", "A"] }], ["options-41", { options: ["a".repeat(41)] }],
    ["options-quote", { options: ['A"B'] }], ["options-control", { options: ["A\x01B"] }],
    ["options-backtick", { options: ["A`B"] }], ["options-html", { options: ["<A>"] }],
    ["options-slash-start", { options: ["/clear"] }], ["options-bang-start", { options: ["!bang"] }],
    ["options-leading-space", { options: [" A"] }], ["options-trailing-space", { options: ["A "] }],
    ["options-space-only", { options: [" "] }],
    ["options-null", { options: null }], ["options-str", { options: "A" }], ["options-nonstring", { options: ["A", 1] }],
    ["task-space", { task: "a b" }], ["task-proto", { task: "__proto__" }], ["task-empty", { task: "" }],
    ["task-long", { task: "a".repeat(61) }], ["task-null", { task: null }],
    ["dir-rel", { dir: "proj" }], ["dir-space", { dir: "/a b" }], ["dir-null", { dir: null }],
    ["ts-neg", { ts: -1 }], ["ts-float", { ts: 1.5 }], ["ts-str", { ts: "1" }], ["ts-over", { ts: TIME_MAX + 1 }],
    ["ts-null", { ts: null }],
  ];
  for (const [name, over] of bad) assert.equal(raw({ ...ask(), ...over }), undefined, name);
  assert.deepEqual(raw({ ...ask(), text: "a".repeat(200), ts: TIME_MAX }), ask({ text: "a".repeat(200), ts: TIME_MAX }));
  assert.deepEqual(raw({ ...ask(), options: ["A", "B", "C", "D"], task: "t1" }), ask({ options: ["A", "B", "C", "D"], task: "t1" }));
});

test("askclear refusals and line cap", () => {
  for (const task of ["a b", "", "__proto__", null, 5, "a".repeat(61)]) {
    assert.equal(raw({ t: "askclear", task }), undefined, `task ${JSON.stringify(task)}`);
  }
  assert.deepEqual(raw({ t: "askclear", task: "lc67-x" }), clear({ task: "lc67-x" }));
  const max = ask({ text: "a".repeat(200), options: ["a".repeat(40), "b".repeat(40), "c".repeat(40), "d".repeat(40)], task: "t".repeat(60), dir: "/" + "d".repeat(199) });
  const line = encodeQueueEvent(max);
  assert.ok(new TextEncoder().encode(line).length <= QUEUE_LINE_MAX);
  assert.deepEqual(parseQueueLine(line), max);
  const over = JSON.stringify({ ...JSON.parse(line.trimEnd()), pad: "x".repeat(QUEUE_LINE_MAX) }) + "\n";
  assert.equal(parseQueueLine(over), undefined);
  assert.equal(parseQueueLine("x".repeat(QUEUE_LINE_MAX + 1)), undefined);
});

test("fold: asks keyed by task or ''; same key replaces, different keys coexist; optional keys omitted", () => {
  const a1 = ask({ id: "aaaaaa01", text: "first", ts: 1 });
  const a2 = ask({ id: "aaaaaa02", text: "with opts", options: ["A", "B"], task: "t1", ts: 2 });
  const a3 = ask({ id: "aaaaaa03", text: "second", task: "t2", ts: 3 });
  const s = foldQueue(log(a1, a2, a3));
  assert.deepEqual([...s.asks.keys()], ["", "t1", "t2"]);
  assert.deepEqual(s.asks.get(""), { id: "aaaaaa01", text: "first", dir: "/home/k/proj", ts: 1 });
  assert.equal("options" in s.asks.get("")!, false);
  assert.equal("task" in s.asks.get("")!, false);
  assert.deepEqual(s.asks.get("t1"), { id: "aaaaaa02", text: "with opts", options: ["A", "B"], task: "t1", dir: "/home/k/proj", ts: 2 });
  assert.deepEqual(s.asks.get("t2"), { id: "aaaaaa03", text: "second", task: "t2", dir: "/home/k/proj", ts: 3 });
  const r = foldQueue(log(a1, ask({ id: "bbbbbb02", text: "new", ts: 5 })));
  assert.equal(r.asks.size, 1);
  assert.deepEqual(r.asks.get(""), { id: "bbbbbb02", text: "new", dir: "/home/k/proj", ts: 5 });
});

test("fold: askclear deletes its key (no task = ''), leaves other keys; unknown key is a no-op", () => {
  const s = foldQueue(log(ask(), ask({ id: "aaaaaa02", task: "t1" }), ask({ id: "aaaaaa03", task: "t2" }), clear()));
  assert.equal(s.asks.has(""), false);
  assert.equal(s.asks.has("t1"), true);
  assert.equal(s.asks.has("t2"), true);
  const s2 = foldQueue(log(ask({ id: "aaaaaa02", task: "t1" }), clear({ task: "t1" })));
  assert.equal(s2.asks.size, 0);
  const s3 = foldQueue(log(ask(), clear({ task: "nope" })));
  assert.equal(s3.asks.has(""), true);
  const s4 = foldQueue(log(clear(), clear({ task: "nope" })));
  assert.equal(s4.asks.size, 0);
  assert.equal(s4.skipped, 0);
});

test("fold: cap ASKS_KEPT=32 evicts the OLDEST INSERTION, not min ts; same-key update moves it last", () => {
  assert.equal(ASKS_KEPT, 32);
  const times = [50, 10, 40, 20, 30, ...Array.from({ length: 28 }, (_, i) => 60 + i)]; // 33 inserts; first has a non-min ts
  const evs = times.map((ts, i) => ask({ id: id(i + 1), text: `q${i}`, task: `t${i}`, ts }));
  const s = foldQueue(log(...evs));
  assert.equal(s.asks.size, 32);
  assert.equal(s.asks.has("t0"), false, "first inserted evicted even though ts 50 is not min");
  for (let i = 1; i <= 32; i++) assert.equal(s.asks.has(`t${i}`), true, `t${i} kept`);
  const next = foldQueue(log(...evs, ask({ id: id(40), text: "newest", task: "t33", ts: 95 })));
  assert.equal(next.asks.size, 32);
  assert.equal(next.asks.has("t1"), false, "next oldest insertion evicted");
  assert.equal(next.asks.get("t33")!.text, "newest");
  const base32 = evs.slice(0, 32); // t0..t31
  const moved = foldQueue(log(...base32, ask({ id: id(50), text: "replaced", task: "t0", ts: 999 })));
  assert.equal(moved.asks.size, 32);
  assert.equal(moved.asks.get("t0")!.id, id(50));
  assert.equal(moved.asks.get("t0")!.text, "replaced");
  assert.equal([...moved.asks.keys()].at(-1), "t0", "same-key update moves last");
  const after = foldQueue(log(...base32, ask({ id: id(50), text: "replaced", task: "t0", ts: 999 }), ask({ id: id(51), text: "new", task: "t32", ts: 1000 })));
  assert.equal(after.asks.size, 32);
  assert.equal(after.asks.has("t1"), false, "t1 now the oldest insertion; moved t0 survives");
  assert.equal(after.asks.has("t0"), true);
  assert.equal(after.asks.has("t32"), true);
});

test("fold N3: 32 far-future asks then 3 real ones -> real ones survive, oldest insertion evicted", () => {
  const far = Array.from({ length: 32 }, (_, i) => ask({ id: id(i + 1), text: `far${i}`, task: `f${i}`, ts: TIME_MAX - 100 + i }));
  const real = [0, 1, 2].map((i) => ask({ id: id(40 + i), text: `real${i}`, task: `r${i}`, ts: 1_765_950_000_000 + i }));
  const s = foldQueue(log(...far, ...real));
  assert.equal(s.asks.size, ASKS_KEPT);
  assert.deepEqual([...s.asks.keys()], [
    ...Array.from({ length: 29 }, (_, i) => `f${i + 3}`), "r0", "r1", "r2",
  ]);
  for (const k of ["r0", "r1", "r2"]) assert.equal(s.asks.has(k), true, `${k} real survives`);
  for (const k of ["f0", "f1", "f2"]) assert.equal(s.asks.has(k), false, `${k} oldest insertion evicted`);
  assert.equal(s.asks.get("r0")!.text, "real0");
});

test("fold: invalid ask lines count in skipped; unterminated last line ignored (not skipped)", () => {
  const badAsk = JSON.stringify({ ...ask(), text: "bad\nline" }) + "\n";
  const badClear = JSON.stringify({ t: "askclear", task: "a b" }) + "\n";
  const good = encodeQueueEvent(ask({ id: "cccccccc", text: "valid" }));
  const s = foldQueue(badAsk + badClear + good);
  assert.equal(s.asks.size, 1);
  assert.equal(s.asks.get("")!.text, "valid");
  assert.equal(s.skipped, 2);
  const unterminated = foldQueue(encodeQueueEvent(ask()).trimEnd());
  assert.equal(unterminated.asks.size, 0);
  assert.equal(unterminated.skipped, 0);
  const mix = foldQueue(encodeQueueEvent(ask({ id: "dddddddd", text: "done" })) + encodeQueueEvent(ask({ id: "eeeeeeee", text: "flight" })).trimEnd());
  assert.equal(mix.asks.size, 1);
  assert.equal(mix.asks.get("")!.text, "done");
  assert.equal(mix.skipped, 0);
});
