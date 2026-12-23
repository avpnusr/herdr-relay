// lc67 B1a: queueassign validators + the assign event (parse, encode, line cap).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASSIGN_KINDS, BRIEF_NAME_RE as ASSIGN_BRIEF_RE, DEPENDS_MAX, MISSION_RE, SUMMARY_RE, TITLE_RE, VERDICTS,
  isBriefName, isDepends, isKind, isMission, isSummary, isTitle, isVerdict,
} from "./queueassign.ts";
import { BRIEF_NAME_RE, QUEUE_LINE_MAX, encodeQueueEvent, foldQueue, parseQueueLine, type QueueEvent } from "./queue.ts";

type Assign = Extract<QueueEvent, { t: "assign" }>;
const assign = (over: Partial<Assign> = {}): Assign => ({
  t: "assign", id: "aaaaaa01", task: "lc67-x", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Do the thing", dir: "/home/k/proj", ts: 1765950000000, ...over,
});
const raw = (over: Record<string, unknown> = {}, base: Record<string, unknown> = assign()): QueueEvent | undefined =>
  parseQueueLine(JSON.stringify({ ...base, ...over }));
const bytes = (s: string): number => new TextEncoder().encode(s).length;

test("constants and validators: regex classes, guards, dependsOn", () => {
  assert.equal(ASSIGN_BRIEF_RE, BRIEF_NAME_RE, "ONE BRIEF_NAME_RE definition, aliased in queue.ts");
  assert.deepEqual(ASSIGN_KINDS, ["task", "review"]);
  assert.deepEqual(VERDICTS, ["approved", "changes"]);
  assert.equal(DEPENDS_MAX, 5);
  assert.ok(TITLE_RE.test("Fix café & über! #2: (ok)/x+y_z%?;.,'@-"));
  assert.ok(SUMMARY_RE.test("A longer summary with umlauts: äöü & symbols ! ? # @ % (yes)/a+b_c-d"));
  for (const s of ["a\nb", "a\tb", "a\0b", "a\rb", "<x>", "x`y", "$x", "a=b"]) {
    assert.equal(isTitle(s), false, `title ${JSON.stringify(s)}`);
    assert.equal(isSummary(s), false, `summary ${JSON.stringify(s)}`);
  }
  assert.equal(isTitle(""), false);
  assert.equal(isTitle("a".repeat(81)), false);
  assert.equal(isTitle("a".repeat(80)), true);
  assert.equal(isSummary("a".repeat(201)), false);
  assert.equal(isSummary("a".repeat(200)), true);
  assert.equal(isTitle(5), false);
  assert.equal(isSummary(null), false);
  for (const k of ["task", "review"]) assert.equal(isKind(k), true);
  for (const k of ["x", "Task", "", null, 1]) assert.equal(isKind(k), false);
  for (const v of ["approved", "changes"]) assert.equal(isVerdict(v), true);
  for (const v of ["x", "Approved", "", null, 1]) assert.equal(isVerdict(v), false);
  assert.ok(isBriefName("lc67-b1a-events.md") && !isBriefName("../x.md") && !isBriefName("x") && !isBriefName("x.md\n"));
  const isT = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,59}$/.test(v);
  assert.equal(isDepends(["a", "b"], isT), true);
  for (const d of [[], ["a", "a"], ["a", "b", "c", "d", "e", "f"], "a", null, ["A b"], [5]]) {
    assert.equal(isDepends(d, isT), false, JSON.stringify(d));
  }
});

test("assign: valid line parses (with optional summary/brief/dependsOn), umlauts/symbols accepted", () => {
  const base = assign({ title: "Fix café & über! #2: (ok)/x+y_z%?;.,'@-", from: "architect", by: "worker" });
  assert.deepEqual(raw({}, base), base);
  const full = assign({ summary: "Summary: äöü & more!", brief: "lc67-b1a-events.md", dependsOn: ["a", "bb"] });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  assert.deepEqual(parseQueueLine(encodeQueueEvent(base)), base);
  assert.deepEqual(parseQueueLine(encodeQueueEvent(assign({ from: "lead", by: "lead" }))), assign());
  assert.deepEqual(raw({ junk: 1, fairness: "x" }), assign(), "extra unknown keys are dropped");
});

test("assign refusals: missing required keys and bad values, one table", () => {
  const base = assign() as unknown as Record<string, unknown>;
  for (const k of ["id", "task", "worker", "from", "by", "kind", "title", "dir", "ts"]) {
    const o = { ...base }; delete o[k];
    assert.equal(parseQueueLine(JSON.stringify(o)), undefined, `missing ${k}`);
  }
  const bad: Array<[string, Record<string, unknown>]> = [
    ["id", { id: "XYZ" }], ["id-upper", { id: "AAAAAAAA" }],
    ["task-space", { task: "a b" }], ["task-empty", { task: "" }], ["task-proto", { task: "__proto__" }],
    ["worker-lead-from", { worker: "lead", from: "architect" }], ["worker-lead-by", { worker: "lead", by: "worker" }],
    ["worker-space", { worker: "a b" }], ["worker-proto", { worker: "__proto__" }],
    ["from-Lead", { from: "Lead" }], ["from-space", { from: "a b" }], ["from-proto", { from: "__proto__" }],
    ["by-server", { by: "server" }],
    ["kind-x", { kind: "x" }], ["kind-null", { kind: null }],
    ["title-newline", { title: "a\nb" }], ["title-tab", { title: "a\tb" }], ["title-nul", { title: "a\0b" }],
    ["title-lt", { title: "a<b" }], ["title-backtick", { title: "a`b" }], ["title-dollar", { title: "a$b" }],
    ["title-empty", { title: "" }], ["title-81", { title: "a".repeat(81) }], ["title-null", { title: null }],
    ["summary-201", { summary: "s".repeat(201) }], ["summary-newline", { summary: "s\nt" }],
    ["summary-tab", { summary: "s\tt" }], ["summary-nul", { summary: "s\0t" }], ["summary-lt", { summary: "s<t" }],
    ["summary-null", { summary: null }],
    ["brief-path", { brief: "../x.md" }], ["brief-no-md", { brief: "x" }], ["brief-txt", { brief: "x.txt" }],
    ["brief-long", { brief: "a".repeat(121) + ".md" }], ["brief-null", { brief: null }],
    ["depends-6", { dependsOn: ["a", "b", "c", "d", "e", "f"] }], ["depends-dup", { dependsOn: ["a", "a"] }],
    ["depends-bad", { dependsOn: ["bad task"] }], ["depends-empty", { dependsOn: [] }], ["depends-str", { dependsOn: "a" }],
    ["depends-null", { dependsOn: null }],
    ["dir-space", { dir: "/a b" }], ["dir-rel", { dir: "proj" }],
    ["ts-neg", { ts: -1 }], ["ts-float", { ts: 1.5 }], ["ts-str", { ts: "1" }],
  ];
  for (const [name, over] of bad) assert.equal(raw(over), undefined, name);
  const protoLine = '{"t":"assign","id":"aaaaaa01","task":"t","worker":"__proto__","from":"lead","by":"lead","kind":"task","title":"x","dir":"/p","ts":1}';
  assert.equal(parseQueueLine(protoLine), undefined);
  assert.deepEqual(
    parseQueueLine('{"__proto__":{"t":"assign"},"t":"assign","id":"aaaaaa01","task":"t","worker":"backend","from":"lead","by":"lead","kind":"task","title":"x","dir":"/p","ts":1}'),
    assign({ id: "aaaaaa01", task: "t", title: "x", dir: "/p", ts: 1 }),
    "an own __proto__ extra key is dropped, never inherited",
  );
  assert.equal(({} as Record<string, unknown>).t, undefined, "no prototype pollution");
});

test("encodeQueueEvent: assign fixed key order and optional keys only when set; round trip", () => {
  const minimal = assign({ id: "deadbeef", task: "t1", worker: "tests", from: "lead", by: "worker", kind: "review", title: "T", dir: "/p", ts: 12 });
  assert.equal(
    encodeQueueEvent(minimal),
    '{"t":"assign","id":"deadbeef","task":"t1","worker":"tests","from":"lead","by":"worker","kind":"review","title":"T","dir":"/p","ts":12}\n',
  );
  const full = assign({ summary: "S", brief: "b.md", dependsOn: ["d1", "d2"] });
  assert.equal(
    encodeQueueEvent(full),
    '{"t":"assign","id":"aaaaaa01","task":"lc67-x","worker":"backend","from":"lead","by":"lead","kind":"task","title":"Do the thing","summary":"S","brief":"b.md","dependsOn":["d1","d2"],"dir":"/home/k/proj","ts":1765950000000}\n',
  );
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  const parsed = parseQueueLine(encodeQueueEvent(minimal)) as Record<string, unknown>;
  for (const k of ["summary", "brief", "dependsOn"]) assert.equal(k in parsed, false, `no ${k} key when absent`);
});

test("line cap: maximal assign line is <= QUEUE_LINE_MAX bytes and parses; oversized refused", () => {
  assert.equal(QUEUE_LINE_MAX, 4096);
  const dependsOn = Array.from({ length: 5 }, (_, i) => String.fromCharCode(97 + i) + "t".repeat(59));
  const max = assign({
    title: "a".repeat(80),
    summary: "b".repeat(200),
    brief: "c".repeat(117) + ".md",
    dependsOn,
    dir: "/" + "d".repeat(199),
  });
  const line = encodeQueueEvent(max);
  assert.ok(bytes(line) <= QUEUE_LINE_MAX, `max assign line ${bytes(line)} bytes`);
  assert.deepEqual(parseQueueLine(line), max);
  const over = JSON.stringify({ ...JSON.parse(line.trimEnd()), pad: "x".repeat(QUEUE_LINE_MAX) }) + "\n";
  assert.equal(parseQueueLine(over), undefined);
  assert.equal(parseQueueLine("x".repeat(QUEUE_LINE_MAX + 1)), undefined);
});

test("assign lead: the lead records its own task (worker lead, from lead, by lead) and round-trips", () => {
  const self = assign({ worker: "lead", from: "lead", by: "lead" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(self)), self);
  assert.deepEqual(raw({ worker: "lead" }), self, "from/by lead already in the base fixture");
  for (const [name, over] of [
    ["from-architect", { worker: "lead", from: "architect" }],
    ["by-worker", { worker: "lead", by: "worker" }],
    ["from-role-by-worker", { worker: "lead", from: "architect", by: "worker" }],
  ] as Array<[string, Record<string, unknown>]>) {
    assert.equal(raw(over), undefined, name);
  }
});

test("unknown event type still refused", () => {
  assert.equal(parseQueueLine('{"t":"assignx","id":"aaaaaa01"}'), undefined);
});

// --- lc85-f2: mission label on assignments (1-60 plain chars, same class as a title) ----------------

test("lc85-f2 mission validator: 1-60 plain characters, title character class", () => {
  assert.ok(MISSION_RE.test("Ship release"));
  assert.ok(MISSION_RE.test("Fix café & über! #2: (ok)/x+y_z%?;.,'@-"));
  assert.ok(isMission("a".repeat(60)));
  for (const bad of [" ", " a", "a ", "a  b", "--", "", "a".repeat(61), "a\nb", "a\tb", "a\0b", "<x>", "x`y", "$x", "a=b", 5, null, undefined]) {
    assert.equal(isMission(bad), false, `mission ${JSON.stringify(bad)}`);
  }
});

test("lc85-f2 assign event: mission round-trips; old calls stay byte-identical without it; bad mission refused", () => {
  const withMission = assign({ mission: "Ship release" });
  const line = encodeQueueEvent(withMission);
  assert.ok(line.includes('"mission":"Ship release"'));
  assert.deepEqual(parseQueueLine(line), withMission);
  const oldLine = encodeQueueEvent(assign());
  assert.equal(oldLine.includes("mission"), false, "old calls carry no mission key");
  assert.deepEqual(parseQueueLine(oldLine), assign());
  for (const bad of ["", "a".repeat(61), "<bad>", 5]) assert.equal(raw({ mission: bad }), undefined, `mission ${JSON.stringify(bad)}`);
  assert.equal(raw({ mission: null }), undefined);
});

test("lc85-f2 add event carries mission; fold stores it on the assignment; assign merges it into an existing open one", () => {
  const addEv = { t: "add" as const, id: "0b000011", worker: "backend", brief: "/p/.herdr-team/briefs/b.md", task: "tq", dir: "/p", by: "lead" as const, ts: 1000, title: "Queued", mission: "Ship release" };
  const addLine = encodeQueueEvent(addEv);
  assert.deepEqual(parseQueueLine(addLine), addEv);
  const q = foldQueue(addLine);
  assert.equal(q.assigns[0]!.mission, "Ship release");
  const open = foldQueue(addLine + encodeQueueEvent(assign({ task: "tq", mission: "Ship release" })));
  assert.equal(open.assigns.length, 1);
  assert.equal(open.assigns[0]!.mission, "Ship release");
  // an add without mission, then an explicit assign with one: the merge fills it
  const oldAdd = encodeQueueEvent({ ...addEv, mission: undefined });
  const merged = foldQueue(oldAdd + encodeQueueEvent(assign({ task: "tq", mission: "Ship release" })));
  assert.equal(merged.assigns[0]!.mission, "Ship release");
  // an old add with a bad mission is refused (not repaired)
  const badAdd = JSON.stringify({ ...addEv, mission: "a".repeat(61) }) + "\n";
  assert.equal(parseQueueLine(badAdd), undefined);
});
