// The shared ideas module (ideas view spec, I0): the normaliser, the fold, the view selection
// and the event encoding. Browser-safe: ideas.ts imports NOTHING (a source row pins it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  IDEA_DONE_SHOWN, IDEA_ID_RE, IDEA_ITEMS_MAX, IDEA_KINDS, IDEA_LINE_MAX, IDEA_NOTE_MAX,
  IDEA_RAW_NOTE_MAX, IDEA_RAW_TEXT_MAX, IDEA_STATUSES, IDEA_TEXT_MAX, IDEAS_HARD_CAP, IDEAS_READ_CAP,
  IDEAS_ADD_CAP, encodeEvent, foldIdeas, newId, normalizeIdeaText, resolveId, viewOf,
  type Idea, type IdeaEvent,
} from "./ideas.ts";

const add = (id: string, text: string, o: Partial<Record<string, unknown>> = {}): string =>
  JSON.stringify({ v: 1, op: "add", id, kind: o.kind ?? "idea", text, by: o.by ?? "web", ts: o.ts ?? 1_000 }) + "\n";
const status = (id: string, o: Partial<Record<string, unknown>> = {}): string =>
  JSON.stringify({ v: 1, op: "status", id, ...(o.status !== undefined ? { status: o.status } : {}), ...(o.note !== undefined ? { note: o.note } : {}), by: o.by ?? "web", ts: o.ts ?? 2_000 }) + "\n";
const edit = (id: string, text: string, o: Partial<Record<string, unknown>> = {}): string =>
  JSON.stringify({ v: 1, op: "edit", id, text, by: o.by ?? "web", ts: o.ts ?? 3_000 }) + "\n";
const drop = (id: string, o: Partial<Record<string, unknown>> = {}): string =>
  JSON.stringify({ v: 1, op: "drop", id, by: o.by ?? "web", ts: o.ts ?? 4_000 }) + "\n";

// --- normalizeIdeaText ---------------------------------------------------------------------------

test("normalizeIdeaText: whitespace collapse and the separator set", () => {
  assert.equal(normalizeIdeaText("  a   b  "), "a b");
  for (const sep of ["\n", "\r", "\t", "\u2028", "\u2029"]) {
    assert.equal(normalizeIdeaText(`a${sep}b`), "a b", `U+${sep.codePointAt(0)!.toString(16)} becomes one space`);
  }
  assert.equal(normalizeIdeaText("a \u200b b"), "a b", "an invisible between spaces collapses with them");
});

test("normalizeIdeaText: the strip set (controls, format, private use, unassigned, DI, braille blank)", () => {
  for (const bad of ["\u001b", "\u009b", "\u202e", "\u200b", "\u00ad", "\u{e0041}", "\ue000", "\u0378", "\ufe0f", "\u2800"]) {
    assert.equal(normalizeIdeaText(`a${bad}b`), "ab", `U+${bad.codePointAt(0)!.toString(16)} removed`);
    assert.equal(normalizeIdeaText(bad), undefined, `alone: U+${bad.codePointAt(0)!.toString(16)} normalises to nothing`);
  }
  // the OSC52 and clear-screen sequences fold away entirely
  assert.equal(normalizeIdeaText("\u001b]52;c;abc\u0007"), "]52;c;abc", "the ESC and BEL bytes go, the printable payload stays");
  assert.equal(normalizeIdeaText("x\u001b]52;c;abc\u0007y"), "x]52;c;abcy");
  assert.equal(normalizeIdeaText("x\u001b[2Jy"), "x[2Jy");
});

test("normalizeIdeaText: refuse values, not shapes", () => {
  assert.equal(normalizeIdeaText(""), undefined);
  assert.equal(normalizeIdeaText("   "), undefined);
  assert.equal(normalizeIdeaText("\u200b\u200b"), undefined, "only invisibles");
  assert.equal(normalizeIdeaText(42), undefined, "a number");
  assert.equal(normalizeIdeaText(null), undefined);
  assert.equal(normalizeIdeaText(undefined), undefined);
});

test("normalizeIdeaText: lone surrogants refuse on the RAW text, before any strip", () => {
  for (const raw of ["\ud800", "\udc00", `a\ud800b`, "\ud800\ud800", `x\u200b\ud800`, "\udfff"]) {
    assert.equal(normalizeIdeaText(raw), undefined, `lone surrogate in ${JSON.stringify(raw)}`);
  }
});

test("normalizeIdeaText: the length caps (UTF-16 units), emoji kept and counted", () => {
  assert.equal(normalizeIdeaText("a".repeat(500)), "a".repeat(500), "exactly 500 units");
  assert.equal(normalizeIdeaText("a".repeat(501)), undefined, "501 refused");
  assert.equal(normalizeIdeaText("a".repeat(200), 200), "a".repeat(200), "max = 200: 200 ok");
  assert.equal(normalizeIdeaText("a".repeat(201), 200), undefined, "max = 200: 201 refused");
  const emoji = "\u{1f44d}"; // a surrogate pair: 2 UTF-16 units
  assert.equal(normalizeIdeaText(emoji + " ok"), emoji + " ok", "the pair survives");
  assert.equal(normalizeIdeaText(emoji.repeat(250))!.length, 500, "250 pairs = 500 units: ok");
  assert.equal(normalizeIdeaText(emoji.repeat(251)), undefined, "251 pairs = 502 units: refused");
});

test("normalizeIdeaText: a fixpoint over a battery of mixed inputs", () => {
  const battery = [
    "a b", " a\u009bb ", "x\u001b[2Jy done", "hello\u202eworld", "\u2800\u2800z",
    "tab\there", "emoji \u{1f44d} pair", "a\u200bb", "sp   ace", "note\u2028line",
  ];
  for (const raw of battery) {
    const once = normalizeIdeaText(raw);
    if (once !== undefined) assert.equal(normalizeIdeaText(once), once, `fixpoint for ${JSON.stringify(raw)}`);
  }
});

// --- foldIdeas -----------------------------------------------------------------------------------

test("foldIdeas: the four ops in sequence, note semantics, drop", () => {
  const log = add("a1b2c3d4", "first", { ts: 100 }) + status("a1b2c3d4", { status: "planned", ts: 200 })
    + edit("a1b2c3d4", "first edited", { ts: 300 }) + status("a1b2c3d4", { note: "working on it", ts: 400 })
    + status("a1b2c3d4", { note: "", ts: 500 }) + status("a1b2c3d4", { status: "doing", note: "again", ts: 600 })
    + drop("a1b2c3d4", { by: "cli", ts: 9_000 });
  const f = foldIdeas(log);
  assert.equal(f.state, "ok");
  assert.equal(f.skipped, 0);
  assert.deepEqual(f.items, []);
  assert.deepEqual(f.dropped, ["a1b2c3d4"]);
  assert.equal(f.total, 1);
  // the same without the drop: every field lands as specified
  const g = foldIdeas(log.slice(0, log.length - drop("a1b2c3d4", { by: "cli", ts: 9_000 }).length));
  const it = g.items[0]!;
  assert.equal(it.text, "first edited");
  assert.equal(it.status, "doing");
  assert.equal(it.note, "again", "an empty note clears, a later note sets again");
  assert.equal(it.createdAt, 100, "createdAt = the add's ts");
  assert.equal(it.updatedAt, 600, "updatedAt = the last applied event's ts");
  assert.equal(it.by, "web");
});

test("foldIdeas: createdAt/updatedAt/by across writers", () => {
  const log = add("aaaabbbb", "one", { by: "web", ts: 100 })
    + status("aaaabbbb", { status: "doing", by: "cli", ts: 200 })
    + edit("aaaabbbb", "one!", { by: "web", ts: 300 });
  const it = foldIdeas(log).items[0]!;
  assert.equal(it.createdAt, 100);
  assert.equal(it.updatedAt, 300, "the last applied event wins");
  assert.equal(it.by, "web", "the last writer");
});

test("foldIdeas: first add wins, unknown ids ignored, last event wins per field", () => {
  const log = add("aaaabbbb", "original") + add("aaaabbbb", "hijack", { ts: 5_000 })
    + status("ffffffff", { status: "done" }) + edit("ffffffff", "x") + drop("ffffffff")
    + status("aaaabbbb", { status: "planned", note: "n1" }) + status("aaaabbbb", { note: "n2", ts: 6_000 });
  const f = foldIdeas(log);
  assert.equal(f.total, 1, "the second add is NOT applied and not counted");
  const it = f.items[0]!;
  assert.equal(it.text, "original");
  assert.equal(it.status, "planned", "a note-only status keeps the status");
  assert.equal(it.note, "n2", "last event wins per field");
  assert.equal(f.skipped, 0, "unknown-id events are ignored, not skipped-counted");
});

test("foldIdeas: a status event with neither field is skipped and counted", () => {
  const log = add("aaaabbbb", "x") + JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", by: "web", ts: 1 }) + "\n";
  const f = foldIdeas(log);
  assert.equal(f.skipped, 1);
  assert.equal(f.items[0]!.status, "open", "the item is untouched");
});

test("foldIdeas: skipped and counted shapes", () => {
  const good = add("aaaabbbb", "x");
  const badLines = [
    "not json", "[]", "null", "42",
    JSON.stringify({ v: 1, op: "epic", id: "aaaabbbb" }),
    JSON.stringify({ v: 2, op: "add", id: "ccccdddd", kind: "idea", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "AAAAABBB", kind: "idea", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "ccccdd", kind: "idea", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "ccccddddd", kind: "idea", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "ccccdddd", kind: "epic", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", status: "idea", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", status: "doing", by: "x", ts: 1 }),
    JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", status: "doing", by: "web", ts: 1.5 }),
    JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", status: "doing", by: "web", ts: "1" }),
    JSON.stringify({ v: 1, op: "add", id: "ccccdddd", kind: "idea", text: "  ", by: "web", ts: 1 }), // normalises to empty
    JSON.stringify({ v: 1, op: "status", id: "aaaabbbb", status: "doing", note: "n".repeat(201), by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "__proto__", kind: "idea", text: "x", by: "web", ts: 1 }),
    JSON.stringify({ v: 1, op: "add", id: "ccccdddd", kind: "constructor", text: "x", by: "web", ts: 1 }),
  ];
  for (const line of badLines) {
    const f = foldIdeas(good + line + "\n");
    assert.equal(f.skipped, 1, `skipped: ${line.slice(0, 60)}`);
    assert.equal(f.items.length, 1);
  }
  assert.equal(foldIdeas(good).skipped, 0);
});

test("foldIdeas: a 2049-byte valid-JSON line is skipped BEFORE parse (bytes, not chars)", () => {
  const long = JSON.stringify({ v: 1, op: "add", id: "ccccdddd", kind: "idea", text: "x".repeat(2048), by: "web", ts: 1 });
  assert.ok(long.length > IDEA_LINE_MAX, "the line is over the cap");
  const f = foldIdeas(long + "\n");
  assert.equal(f.skipped, 1);
  assert.equal(f.items.length, 0, "never parsed, never applied");
});

test("foldIdeas: an UNTERMINATED last line is ignored and NOT counted; empty lines too", () => {
  const f = foldIdeas(add("aaaabbbb", "x") + add("ccccdddd", "in flight").slice(0, -1)); // the last LF is missing
  assert.equal(f.items.length, 1, "the unterminated add is ignored");
  assert.equal(f.skipped, 0, "and not counted");
  assert.equal(f.total, 1);
  const g = foldIdeas("\n\n" + add("aaaabbbb", "x") + "\n\n");
  assert.equal(g.skipped, 0, "empty lines ignored and not counted");
  assert.equal(g.items.length, 1);
  const none = foldIdeas("");
  assert.equal(none.state, "ok");
  assert.equal(none.items.length, 0);
  assert.equal(none.skipped, 0);
});

test("foldIdeas: a hostile file line loses every escape byte", () => {
  const hostile = JSON.stringify({ v: 1, op: "add", id: "aaaabbbb", kind: "idea", text: "x\u001b]52;c;abc\u0007y\u001b[2Jz\u009bw\u202ev", by: "web", ts: 1 }) + "\n";
  const it = foldIdeas(hostile).items[0] as Idea;
  for (const bad of ["\u001b", "\u009b", "\u202e"]) {
    assert.ok(!it.text.includes(bad), `no U+${bad.codePointAt(0)!.toString(16)} in the folded text`);
  }
});

test("foldIdeas: the add cap counts NON-dropped items; Remove frees a slot", () => {
  let log = "";
  for (let i = 0; i < IDEA_ITEMS_MAX; i++) log += add(i.toString(16).padStart(8, "0"), `item ${i}`);
  let f = foldIdeas(log);
  assert.equal(f.items.length, IDEA_ITEMS_MAX);
  assert.equal(f.total, IDEA_ITEMS_MAX);
  // the 1001st add is NOT applied
  log += add("fffffff0", "one too many");
  f = foldIdeas(log);
  assert.equal(f.total, IDEA_ITEMS_MAX, "total counts adds applied");
  assert.ok(!f.items.some((x) => x.id === "fffffff0"), "the 1001st is not in items");
  // drop 10: the next add IS applied (the cap counts non-dropped items)
  for (let i = 0; i < 10; i++) log += drop(i.toString(16).padStart(8, "0"));
  log += add("fffffff1", "freed a slot");
  f = foldIdeas(log);
  assert.ok(f.items.some((x) => x.id === "fffffff1"), "applied after Remove freed slots");
  assert.equal(f.total, IDEA_ITEMS_MAX + 1);
  assert.equal(f.dropped.length, 10);
  assert.ok(f.dropped.every((d) => !f.items.some((x) => x.id === d)), "dropped ids are not in items");
});

test("foldIdeas: events after a drop for that id are ignored (no resurrection)", () => {
  const log = add("aaaabbbb", "x") + drop("aaaabbbb")
    + status("aaaabbbb", { status: "done" }) + edit("aaaabbbb", "back") + add("aaaabbbb", "re-add");
  const f = foldIdeas(log);
  assert.deepEqual(f.items, [], "no resurrection, no re-add");
  assert.deepEqual(f.dropped, ["aaaabbbb"]);
  assert.equal(f.total, 1, "the re-add after the drop is not applied");
});

test("foldIdeas: 5000 status lines fold correctly and never throw", () => {
  let log = add("aaaabbbb", "start");
  for (let i = 0; i < 5000; i++) log += status("aaaabbbb", { status: i % 2 === 0 ? "doing" : "planned", ts: i });
  let f: ReturnType<typeof foldIdeas> | undefined;
  assert.doesNotThrow(() => { f = foldIdeas(log); });
  assert.equal(f!.skipped, 0);
  assert.equal(f!.items[0]!.status, "planned", "5000 is even: the last status is planned");
  assert.equal(f!.items[0]!.updatedAt, 4999);
});

test("foldIdeas: bytes over the read cap -> too_large, no items, never a blank ok", () => {
  const f = foldIdeas(add("aaaabbbb", "x"), { bytes: IDEAS_READ_CAP + 1 });
  assert.deepEqual(f, { items: [], skipped: 0, state: "too_large", total: 0, dropped: [] }, "never an empty ok list");
  assert.equal(foldIdeas(add("aaaabbbb", "x"), { bytes: IDEAS_READ_CAP }).state, "ok");
});

test("foldIdeas: dropped and done still count in total", () => {
  const log = add("aaaabbbb", "x") + add("ccccdddd", "y") + status("ccccdddd", { status: "done" }) + drop("aaaabbbb");
  const f = foldIdeas(log);
  assert.equal(f.total, 2, "dropped and done are counted");
  assert.equal(f.items.length, 1);
});

// --- viewOf / resolveId / newId / encodeEvent -----------------------------------------------------

test("viewOf: non-done in file order plus the newest 30 done, doneTotal all done", () => {
  const items: Idea[] = [];
  for (let i = 0; i < 35; i++) items.push({ id: i.toString(16).padStart(8, "0"), kind: "task", text: `t${i}`, status: "done", by: "web", createdAt: i, updatedAt: 1000 + i });
  items.push({ id: "aaaabbbb", kind: "idea", text: "live", status: "open", by: "web", createdAt: 50, updatedAt: 50 });
  items.push({ id: "bbbbcccc", kind: "idea", text: "live2", status: "doing", by: "web", createdAt: 51, updatedAt: 51 });
  const v = viewOf(items);
  assert.equal(v.doneTotal, 35);
  assert.equal(v.items.length, 2 + IDEA_DONE_SHOWN);
  assert.deepEqual(v.items.slice(0, 2).map((x) => x.id), ["aaaabbbb", "bbbbcccc"], "non-done all kept in file order");
  const done = v.items.slice(2);
  assert.deepEqual(done.map((x) => x.id), [...items.slice(5, 35)].map((x) => x.id).reverse(), "the newest 30 done, newest first");
  // ties by updatedAt keep file order
  const tie = viewOf([
    { id: "aaaabbbb", kind: "idea", text: "a", status: "done", by: "web", createdAt: 1, updatedAt: 5 },
    { id: "bbbbcccc", kind: "idea", text: "b", status: "done", by: "web", createdAt: 2, updatedAt: 5 },
  ]);
  assert.deepEqual(tie.items.map((x) => x.id), ["aaaabbbb", "bbbbcccc"], "a tie keeps file order");
});

test("resolveId: a unique 4+ hex prefix, ambiguity, refusals, the full id", () => {
  const items: Idea[] = [
    { id: "ab12cd34", kind: "idea", text: "a", status: "open", by: "web", createdAt: 1, updatedAt: 1 },
    { id: "ab12cd99", kind: "idea", text: "b", status: "open", by: "web", createdAt: 2, updatedAt: 2 },
    { id: "ffff0000", kind: "idea", text: "c", status: "open", by: "web", createdAt: 3, updatedAt: 3 },
  ];
  assert.equal((resolveId(items, "ffff0") as Idea).id, "ffff0000", "a unique 5-char prefix");
  assert.equal((resolveId(items, "ffff0000") as Idea).id, "ffff0000", "the full id");
  assert.equal(resolveId(items, "ab12"), "ambiguous", "a shared prefix");
  assert.equal(resolveId(items, "ab1"), undefined, "3 chars");
  assert.equal(resolveId(items, "ABCDEF12"), undefined, "uppercase refused");
  assert.equal(resolveId(items, "zzzz1234"), undefined, "non-hex refused");
  assert.equal(resolveId(items, "9999aaaa"), undefined, "no match");
});

test("newId: 8 hex, redrawn while used, a scripted rand that collides twice", () => {
  const id = newId([]);
  assert.match(id, IDEA_ID_RE);
  const script = (() => { let i = 0; return () => ["aaaabbbb", "ccccdddd", "eeeeffff"][i++ % 3]!; })();
  assert.equal(newId(["aaaabbbb", "ccccdddd"], script), "eeeeffff", "collides twice, then a fresh one");
  assert.notEqual(newId(["aaaabbbb"]), "aaaabbbb", "never a used id");
});

test("encodeEvent: one JSON line + LF, the byte cap", () => {
  const line = encodeEvent({ op: "add", v: 1, id: "aaaabbbb", kind: "idea", text: "x", by: "web", ts: 1 });
  assert.ok(line!.endsWith("\n"));
  assert.deepEqual(JSON.parse(line!), { v: 1, op: "add", id: "aaaabbbb", kind: "idea", text: "x", by: "web", ts: 1 });
  // 500 three-byte characters fit inside the 2 KiB line
  const big = encodeEvent({ op: "add", v: 1, id: "aaaabbbb", kind: "idea", text: "\u2028".repeat(500), by: "web", ts: 1 });
  assert.ok(big !== undefined, "500 three-byte characters (they become spaces) fit");
  const raw3 = "\u4e2d".repeat(500); // 3-byte UTF-8, 1 UTF-16 unit each
  assert.ok(encodeEvent({ op: "add", v: 1, id: "aaaabbbb", kind: "idea", text: raw3, by: "web", ts: 1 }) !== undefined);
  const over = encodeEvent({ op: "status", v: 1, id: "aaaabbbb", status: "doing", note: "n".repeat(2020), by: "web", ts: 1 });
  assert.equal(over, undefined, "an oversized line is undefined, never written");
});

test("source: ideas.ts imports NOTHING (browser-safe, no node: prefix, no relative import)", () => {
  const src = readFileSync(new URL("./ideas.ts", import.meta.url), "utf8");
  assert.equal(/\bimport\b/.test(src), false, "no import statement at all");
});

test("constants: the pinned numbers of the spec", () => {
  assert.deepEqual(IDEA_KINDS, ["idea", "task", "feature", "later"]);
  assert.deepEqual(IDEA_STATUSES, ["open", "planned", "doing", "done"]);
  assert.equal(IDEA_TEXT_MAX, 500);
  assert.equal(IDEA_NOTE_MAX, 200);
  assert.equal(IDEA_LINE_MAX, 2048);
  assert.equal(IDEA_ITEMS_MAX, 1000);
  assert.equal(IDEA_DONE_SHOWN, 30);
  assert.equal(IDEAS_ADD_CAP, 1024 * 1024);
  assert.equal(IDEAS_HARD_CAP, 2 * 1024 * 1024);
  assert.equal(IDEAS_READ_CAP, 2 * 1024 * 1024 + 64 * 1024);
  assert.equal(IDEA_RAW_TEXT_MAX, 4000);
  assert.equal(IDEA_RAW_NOTE_MAX, 800);
  assert.match("a1b2c3d4", IDEA_ID_RE);
  const ev: IdeaEvent = { op: "add", v: 1, id: "a1b2c3d4", kind: "idea", text: "x", by: "web", ts: 1 };
  assert.equal(ev.op, "add");
});

// --- [lc85-e3] optional title, priority, task, archived ---------------------------------------------
import { IDEA_PRIORITIES, IDEA_TASK_RE, IDEA_TITLE_MAX, IDEA_RAW_TITLE_MAX } from "./ideas.ts";
import { TASK_RE } from "./queue.ts";

const meta = (id: string, o: Partial<Record<string, unknown>> = {}): string =>
  JSON.stringify({ v: 1, op: "meta", id, by: o.by ?? "web", ts: o.ts ?? 5_000, ...Object.fromEntries(Object.entries(o).filter(([k]) => k !== "by" && k !== "ts")) }) + "\n";
const addFull = (id: string, text: string, o: Record<string, unknown> = {}): string =>
  JSON.stringify({ v: 1, op: "add", id, kind: "task", text, title: "Ship presets", priority: "high", task: "lc85-e3", by: "cli", ts: 1_000, ...o }) + "\n";

test("lc85-e3 constants: limits and the task id pattern matches the queue TASK_RE", () => {
  assert.equal(IDEA_TITLE_MAX, 100);
  assert.equal(IDEA_RAW_TITLE_MAX, 400);
  assert.deepEqual([...IDEA_PRIORITIES], ["high", "normal", "low"]);
  assert.equal(IDEA_TASK_RE.source, TASK_RE.source, "same task-id rule as the queue");
});

test("lc85-e3 fold: add with title/priority/task; old add lines unchanged; meta sets and clears; archive", () => {
  const log = add("aaaa0001", "old line") + addFull("bbbb0002", "new line")
    + meta("bbbb0002", { title: "Renamed title", priority: "low", ts: 2_000, by: "cli" })
    + meta("bbbb0002", { task: "lc85-e4", archived: true, ts: 3_000 })
    + meta("bbbb0002", { priority: "", ts: 4_000, by: "cli" });
  const r = foldIdeas(log);
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.items[0], { id: "aaaa0001", kind: "idea", text: "old line", status: "open", by: "web", createdAt: 1_000, updatedAt: 1_000 });
  assert.deepEqual(r.items[1], {
    id: "bbbb0002", kind: "task", text: "new line", status: "open", title: "Renamed title", task: "lc85-e4", archived: true,
    by: "cli", createdAt: 1_000, updatedAt: 4_000,
  });
  // meta clear: title "" and task "" delete the field; archived false unarchives
  const cleared = foldIdeas(addFull("cccc0003", "x", { title: "", priority: "" } as Record<string, unknown>).replace(',"title":""', "").replace(',"priority":""', "")).items[0]!;
  assert.equal("title" in cleared, false);
  const c2 = foldIdeas(addFull("dddd0004", "x").replace('"title":"Ship presets",', "") + meta("dddd0004", { title: "", task: "", archived: false, priority: "" })).items[0]!;
  // title "" on meta clears; add required no title here (replaced away), priority "normal" still present then cleared
  assert.equal("title" in c2, false);
  assert.equal("task" in c2, false);
  assert.equal("priority" in c2, false);
  assert.equal("archived" in c2, false);
  const archivedThen = foldIdeas(addFull("eeee0005", "x") + meta("eeee0005", { archived: true }) + meta("eeee0005", { archived: false })).items[0]!;
  assert.equal("archived" in archivedThen, false, "unarchive removes the flag");
  // meta before add for an unknown id: ignored; after drop: ignored
  assert.deepEqual(foldIdeas(meta("ffff0006", { priority: "high" })).items, []);
});

test("lc85-e3 parseLine refuses bad new fields whole (line skipped, counted)", () => {
  const bads: Array<[string, string]> = [
    ["add title too long", addFull("aaaa0001", "x", { title: "a".repeat(101) })],
    ["add title blank", addFull("aaaa0001", "x", { title: "   " })],
    ["add title empty", addFull("aaaa0001", "x", { title: "" })],
    ["add title wrong type", addFull("aaaa0001", "x", { title: 5 })],
    ["add priority bad", addFull("aaaa0001", "x", { priority: "urgent" })],
    ["add priority empty", addFull("aaaa0001", "x", { priority: "" })],
    ["add task bad", addFull("aaaa0001", "x", { task: "-x" })],
    ["add task 61", addFull("aaaa0001", "x", { task: "a".repeat(61) })],
    ["add task empty", addFull("aaaa0001", "x", { task: "" })],
    ["add archived", addFull("aaaa0001", "x", { archived: true })],
    ["add unknown key", addFull("aaaa0001", "x", { icon: "x" })],
    ["meta no fields", meta("aaaa0001")],
    ["meta title blank", meta("aaaa0001", { title: "   " })],
    ["meta title long", meta("aaaa0001", { title: "a".repeat(101) })],
    ["meta priority bad", meta("aaaa0001", { priority: "urgent" })],
    ["meta priority null", meta("aaaa0001", { priority: null })],
    ["meta task bad", meta("aaaa0001", { task: "a b" })],
    ["meta archived str", meta("aaaa0001", { archived: "yes" })],
    ["meta unknown key", meta("aaaa0001", { priority: "high", icon: 1 })],
  ];
  for (const [name, line] of bads) {
    const r = foldIdeas(add("aaaa0009", "base") + line);
    assert.equal(r.skipped, 1, name);
    assert.equal(r.items.length, 1, `${name}: base stands`);
  }
  // valid boundaries
  const ok = foldIdeas(add("bbbb0001", "base") + meta("bbbb0001", { title: "t".repeat(100), task: "a".repeat(60), priority: "normal" }));
  assert.equal(ok.skipped, 0);
  assert.equal(ok.items[0]!.title!.length, 100);
  assert.equal(ok.items[0]!.task!.length, 60);
});

test("lc85-e3 encodeEvent: a meta event round-trips and an oversized line is refused", () => {
  const e: IdeaEvent = { op: "meta", v: 1, id: "aaaa0001", title: "x".repeat(100), priority: "high", task: "lc85-e3", archived: true, by: "web", ts: 900 };
  const line = encodeEvent(e)!;
  assert.deepEqual(foldIdeas(add("aaaa0001", "base") + line).items[0]!.title, "x".repeat(100));
  assert.equal(encodeEvent({ op: "meta", v: 1, id: "aaaa0001", title: "x".repeat(IDEA_TITLE_MAX), priority: "high", by: "web", ts: 900 }) !== undefined, true);
  assert.ok(encodeEvent({ op: "add", v: 1, id: "aaaa0002", kind: "idea", text: "x".repeat(500), title: "y".repeat(100), task: "z".repeat(60), priority: "normal", by: "cli", ts: 1 }) !== undefined, "a maximum valid add still encodes");
  assert.equal(encodeEvent({ op: "add", v: 1, id: "aaaa0003", kind: "idea", text: "x".repeat(3000), by: "cli", ts: 1 }), undefined, "over IDEA_LINE_MAX refused");
});

test("lc85-e3f viewOf: archived done items stay live and never count as done; 31 done + 30 archived keeps the newest 30 other done", () => {
  const items: Idea[] = [];
  for (let i = 0; i < 31; i++) items.push({ id: (0x100 + i).toString(16).padStart(8, "0"), kind: "task", text: `d${i}`, status: "done", by: "web", createdAt: i, updatedAt: 5000 + i });
  for (let i = 0; i < 30; i++) items.push({ id: (0x200 + i).toString(16).padStart(8, "0"), kind: "task", text: `a${i}`, status: "done", archived: true, by: "web", createdAt: 100 + i, updatedAt: 100 + i });
  const v = viewOf(items);
  const archived = items.filter((x) => x.archived === true);
  const plainDone = items.filter((x) => x.status === "done" && x.archived !== true);
  assert.equal(v.doneTotal, 31, "doneTotal counts non-archived done only");
  assert.equal(v.items.length, 30 + 30, "all 30 archived + the newest 30 non-archived done");
  for (const a of archived) assert.ok(v.items.some((x) => x.id === a.id), `archived ${a.id} kept`);
  const shownDone = v.items.filter((x) => x.status === "done" && x.archived !== true);
  assert.deepEqual(shownDone.map((x) => x.id).sort(), plainDone.slice(1).map((x) => x.id).sort(), "newest 30 of the 31 kept, the oldest dropped");
  assert.ok(!v.items.some((x) => x.id === (0x100).toString(16).padStart(8, "0")), "oldest done dropped");
});

test("[lc98-x8 V3] newId gives up after 100 collisions instead of looping forever", () => {
  assert.throws(() => newId(["aaaabbbb"], () => "aaaabbbb"), /id/);
});
