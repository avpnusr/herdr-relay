import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dialogOpen,
  fitNotice,
  noticeKinds,
  noticeText,
  type NoticeFacts,
  type NoticeItem,
} from "./workernotice.ts";

// every condition of every kind true unless a row overrides it
const base = (over: Partial<NoticeFacts> = {}): NoticeFacts => ({
  worker: "backend",
  panes: 1,
  status: "idle",
  idleMs: 0,
  open: 0,
  held: false,
  absentMs: 0,
  blockedMs: 0,
  ...over,
});
const done = { id: "ab12cd34", task: "lc58-n2", done: true };
const unacked = { id: "ab12cd34", task: "lc58-n2", done: false };
const kinds = (f: NoticeFacts) => noticeKinds(f).map((i) => i.kind);

describe("noticeKinds free", () => {
  const ok = (over: Partial<NoticeFacts> = {}) => base({ lastSent: done, idleMs: 120_000, ...over });
  it("fires at the threshold, not one ms before", () => {
    assert.deepEqual(kinds(ok()), ["free"]);
    assert.deepEqual(kinds(ok({ idleMs: 119_999 })), []);
    assert.deepEqual(kinds(ok({ status: "done" })), ["free"]);
  });
  for (const status of ["working", "unknown", "blocked", undefined] as const) {
    it(`not for status ${String(status)}`, () => assert.deepEqual(kinds(ok({ status })), []));
  }
  it("not when never fed", () => assert.deepEqual(kinds(base({ idleMs: 9e9 })), []));
  it("not with an open entry", () => assert.deepEqual(kinds(ok({ open: 1 })), []));
  it("not when held", () => assert.deepEqual(kinds(ok({ held: true })), []));
  for (const panes of [0, 2]) it(`not with ${panes} panes`, () => assert.deepEqual(kinds(ok({ panes })), []));
  it("carries key and task", () => {
    assert.deepEqual(noticeKinds(ok()), [{ worker: "backend", kind: "free", key: "backend|sent:ab12cd34", task: "lc58-n2" }]);
  });
});

describe("noticeKinds stuck", () => {
  const ok = (over: Partial<NoticeFacts> = {}) => base({ lastSent: unacked, idleMs: 600_000, ...over });
  it("fires at the threshold, not one ms before", () => {
    assert.deepEqual(kinds(ok()), ["stuck"]);
    assert.deepEqual(kinds(ok({ idleMs: 599_999 })), []);
    assert.deepEqual(kinds(ok({ status: "done" })), ["stuck"]);
  });
  it("held still fires", () => assert.deepEqual(kinds(ok({ held: true })), ["stuck"]));
  it("an open entry does not stop it", () => assert.deepEqual(kinds(ok({ open: 2 })), ["stuck"]));
  it("minutes are floored", () => {
    assert.equal(noticeKinds(ok())[0]?.minutes, 10);
    assert.equal(noticeKinds(ok({ idleMs: 659_999 }))[0]?.minutes, 10);
    assert.equal(noticeKinds(ok({ idleMs: 660_000 }))[0]?.minutes, 11);
  });
  for (const panes of [0, 2]) it(`not with ${panes} panes`, () => assert.ok(!kinds(ok({ panes })).includes("stuck")));
  for (const status of ["working", "unknown", "blocked", undefined] as const) {
    it(`not for status ${String(status)}`, () => assert.deepEqual(kinds(ok({ status })), []));
  }
  it("not when never fed", () => assert.deepEqual(kinds(base({ idleMs: 9e9 })), []));
  it("minutes only on stuck", () => {
    assert.equal(noticeKinds(base({ lastSent: done, idleMs: 120_000 }))[0]?.minutes, undefined);
  });
});

describe("noticeKinds down", () => {
  const ok = (over: Partial<NoticeFacts> = {}) => base({ panes: 0, open: 1, absentMs: 120_000, ...over });
  it("fires for panes 0 and 2 at the threshold, not one ms before", () => {
    assert.deepEqual(kinds(ok()), ["down"]);
    assert.deepEqual(kinds(ok({ panes: 2 })), ["down"]);
    assert.deepEqual(kinds(ok({ absentMs: 119_999 })), []);
    assert.deepEqual(kinds(ok({ panes: 2, absentMs: 119_999 })), []);
  });
  it("an unacked sent entry counts like an open one", () => {
    assert.deepEqual(kinds(ok({ open: 0, lastSent: unacked })), ["down"]);
  });
  it("nothing open and the last sent done: no", () => {
    assert.deepEqual(kinds(ok({ open: 0, lastSent: done })), []);
    assert.deepEqual(kinds(ok({ open: 0 })), []);
  });
  it("exactly one pane: no", () => assert.deepEqual(kinds(ok({ panes: 1 })), []));
  it("key", () => assert.equal(noticeKinds(ok())[0]?.key, "backend|down"));
});

describe("noticeKinds blocked", () => {
  const ok = (over: Partial<NoticeFacts> = {}) => base({ open: 1, headId: "ab12cd34", blockedMs: 120_000, ...over });
  it("fires at the threshold, not one ms before", () => {
    assert.deepEqual(kinds(ok()), ["blocked"]);
    assert.deepEqual(kinds(ok({ blockedMs: 119_999 })), []);
  });
  it("no headId: no", () => assert.deepEqual(kinds(ok({ headId: undefined })), []));
  it("held still fires", () => assert.deepEqual(kinds(ok({ held: true })), ["blocked"]));
  it("key", () => assert.equal(noticeKinds(ok())[0]?.key, "backend|blocked:ab12cd34"));
});

describe("noticeKinds keys and order", () => {
  it("free and stuck of one sent entry share a key", () => {
    const a = noticeKinds(base({ lastSent: done, idleMs: 120_000 }))[0]!;
    const b = noticeKinds(base({ lastSent: unacked, idleMs: 600_000 }))[0]!;
    assert.equal(a.kind, "free");
    assert.equal(b.kind, "stuck");
    assert.equal(a.key, b.key);
    assert.equal(a.key, "backend|sent:ab12cd34");
  });
  it("a new last sent id is a new key", () => {
    const k = (id: string) => noticeKinds(base({ lastSent: { ...done, id }, idleMs: 120_000 }))[0]!.key;
    assert.notEqual(k("ab12cd34"), k("ef56ab78"));
  });
  it("stuck + blocked of one worker come out in that order", () => {
    const f = base({ lastSent: unacked, idleMs: 600_000, open: 1, headId: "ab12cd34", blockedMs: 120_000 });
    assert.deepEqual(kinds(f), ["stuck", "blocked"]);
  });
  it("down + blocked of one worker come out in that order", () => {
    // down needs panes != 1 and free/stuck need panes == 1, so down only meets blocked
    const f = base({ panes: 0, open: 1, absentMs: 120_000, headId: "ab12cd34", blockedMs: 120_000 });
    assert.deepEqual(kinds(f), ["down", "blocked"]);
  });
});

describe("noticeText", () => {
  const it1 = (worker: string, kind: NoticeItem["kind"], extra: { task?: string; minutes?: number } = {}) => ({ worker, kind, ...extra });
  const SUFFIX = ". Run herdr-queue list.";

  it("one free item", () => {
    assert.equal(noticeText([it1("backend", "free")]), "[queue] backend: free, queue empty. Run herdr-queue list.");
  });
  it("one of each kind", () => {
    assert.equal(noticeText([it1("backend", "free")]), "[queue] backend: free, queue empty" + SUFFIX);
    assert.equal(
      noticeText([it1("tests", "stuck", { task: "lc56-x", minutes: 12 })]),
      "[queue] tests: no done for lc56-x, idle 12 min" + SUFFIX,
    );
    assert.equal(noticeText([it1("debugger", "down")]), "[queue] debugger: not running or duplicated" + SUFFIX);
    assert.equal(noticeText([it1("frontend", "blocked")]), "[queue] frontend: next brief cannot be delivered" + SUFFIX);
  });
  it("the spec's example line", () => {
    assert.equal(
      noticeText([
        it1("backend", "free"),
        it1("tests", "stuck", { task: "lc56-x", minutes: 12 }),
        it1("debugger", "down"),
        it1("frontend", "blocked"),
      ]),
      "[queue] backend: free, queue empty; frontend: next brief cannot be delivered; tests: no done for lc56-x, idle 12 min; debugger: not running or duplicated. Run herdr-queue list.",
    );
  });
  it("orders by QUEUE_WORKERS even for shuffled input", () => {
    const t = noticeText([it1("debugger", "down"), it1("tests", "down"), it1("backend", "down"), it1("frontend", "down")]);
    assert.ok(t.indexOf("backend") < t.indexOf("frontend"));
    assert.ok(t.indexOf("frontend") < t.indexOf("tests"));
    assert.ok(t.indexOf("tests") < t.indexOf("debugger"));
  });
  it("two kinds of one worker are separate parts in input order", () => {
    assert.equal(
      noticeText([it1("backend", "stuck", { task: "t1", minutes: 10 }), it1("backend", "blocked")]),
      "[queue] backend: no done for t1, idle 10 min; backend: next brief cannot be delivered" + SUFFIX,
    );
    assert.equal(
      noticeText([it1("backend", "blocked"), it1("backend", "stuck", { task: "t1", minutes: 10 })]),
      "[queue] backend: next brief cannot be delivered; backend: no done for t1, idle 10 min" + SUFFIX,
    );
  });
  it("a task on a free item is validated and not printed", () => {
    assert.equal(noticeText([it1("backend", "free", { task: "t1" })]), "[queue] backend: free, queue empty" + SUFFIX);
  });

  const bad: [string, () => unknown][] = [
    ["empty items", () => noticeText([])],
    ["unknown worker", () => noticeText([it1("lead", "free")])],
    ["unknown worker (/...)", () => noticeText([it1("/backend", "free")])],
    ["unknown worker (!...)", () => noticeText([it1("!backend", "free")])],
    ["worker that is a prototype key", () => noticeText([it1("constructor", "free")])],
    ["unknown kind", () => noticeText([it1("backend", "weird" as never)])],
    ["bad task (space)", () => noticeText([it1("backend", "stuck", { task: "a b", minutes: 1 })])],
    ["task with a trailing newline", () => noticeText([it1("backend", "stuck", { task: "a\n", minutes: 1 })])],
    ["bad task (leading dash)", () => noticeText([it1("backend", "stuck", { task: "-x", minutes: 1 })])],
    ["bad task on a free item", () => noticeText([it1("backend", "free", { task: "a;b" })])],
    ["task too long", () => noticeText([it1("backend", "stuck", { task: "a".repeat(61), minutes: 1 })])],
    ["non-string task", () => noticeText([it1("backend", "stuck", { task: 5 as never, minutes: 1 })])],
    ["minutes -1", () => noticeText([it1("backend", "stuck", { task: "t", minutes: -1 })])],
    ["minutes 1.5", () => noticeText([it1("backend", "stuck", { task: "t", minutes: 1.5 })])],
    ["minutes NaN", () => noticeText([it1("backend", "stuck", { task: "t", minutes: Number.NaN })])],
    ["minutes Infinity", () => noticeText([it1("backend", "stuck", { task: "t", minutes: Infinity })])],
    ["bad minutes on a free item", () => noticeText([it1("backend", "free", { minutes: -1 })])],
    ["stuck without task", () => noticeText([it1("backend", "stuck", { minutes: 3 })])],
    ["stuck without minutes", () => noticeText([it1("backend", "stuck", { task: "t" })])],
  ];
  for (const [name, fn] of bad) it(`throws: ${name}`, () => assert.throws(fn, /bad noticeText input/));

  it("an over-length line throws, it is never truncated", () => {
    const items = ["backend", "frontend", "tests", "debugger"].flatMap((w) => [
      it1(w, "stuck", { task: "a".repeat(60), minutes: 10 }),
      it1(w, "blocked"),
    ]);
    assert.throws(() => noticeText(items), /bad noticeText input/);
  });
  it("exactly 400 chars is fine, 401 throws", () => {
    const four = (lens: number[]) =>
      noticeText(["backend", "frontend", "tests", "debugger"].map((w, i) => it1(w, "stuck", { task: "a".repeat(lens[i]!), minutes: 10 })));
    const room = 400 - (four([1, 1, 1, 1]).length - 4); // task chars to spread over four items
    assert.ok(room > 4 && room <= 240, `room ${room}`);
    const lens = [1, 1, 1, 1];
    for (let left = room - 4, i = 0; left > 0; i = (i + 1) % 4) {
      const add = Math.min(left, 59 - (lens[i]! - 1));
      lens[i]! += add;
      left -= add;
    }
    assert.equal(four(lens).length, 400);
    const j = lens.findIndex((n) => n < 60);
    lens[j]! += 1;
    assert.throws(() => four(lens), /bad noticeText input/);
  });
});

describe("fitNotice", () => {
  const mk = (worker: string, kind: NoticeItem["kind"], extra: Partial<NoticeItem> = {}): NoticeItem => ({
    worker,
    kind,
    key: `${worker}|${kind}`,
    ...extra,
  });
  it("a normal case uses all items", () => {
    const items = [mk("tests", "down"), mk("backend", "free")];
    const r = fitNotice(items);
    assert.equal(r.text, noticeText(items));
    assert.deepEqual(r.used, items);
  });
  it("overflow fills as many roles as fit, in names order", () => {
    const items = ["debugger", "tests", "frontend", "backend"].flatMap((w) => [
      mk(w, "stuck", { task: "a".repeat(60), minutes: 10 }),
      mk(w, "blocked"),
    ]);
    assert.throws(() => noticeText(items), /bad noticeText input/);
    const r = fitNotice(items);
    assert.deepEqual(r.used.map((i) => `${i.worker}:${i.kind}`), ["backend:stuck", "backend:blocked", "frontend:stuck", "frontend:blocked"]);
    assert.equal(
      r.text,
      `[queue] backend: no done for ${"a".repeat(60)}, idle 10 min; backend: next brief cannot be delivered; frontend: no done for ${"a".repeat(60)}, idle 10 min; frontend: next brief cannot be delivered. Run herdr-queue list.`,
    );
    assert.ok(r.text.length <= 400);
  });
  it("a bad task id propagates, it is not swallowed", () => {
    assert.throws(() => fitNotice([mk("backend", "stuck", { task: "a b", minutes: 1 })]), /bad noticeText input/);
  });
  it("an unknown worker propagates", () => {
    assert.throws(() => fitNotice([mk("lead", "free")]), /bad noticeText input/);
  });
  it("empty items propagate", () => assert.throws(() => fitNotice([]), /bad noticeText input/));
});

describe("dialogOpen", () => {
  const yes = [
    "Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel",
    "Type to search · enter/space to change · escape/ctrl+c to cancel",
    "↑↓ navigate  enter select  escape/ctrl+c cancel",
    "enter submit  escape/ctrl+c cancel",
    "enter to select · escape/ctrl+c to go back",
    "(escape/ctrl+c to close)",
    "enter toggle · escape/ctrl+c close",
    "  Message 3 of 12",
    "(escape to cancel)",
  ];
  const no = [
    "escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more",
    "escape to interrupt",
    "ctrl+c to clear",
    "ctrl+c twice to exit",
    "I will cancel the job",
    "press escape to leave",
    "",
    "   \n \n\t",
  ];
  for (const l of yes) it(`true: ${JSON.stringify(l)}`, () => assert.equal(dialogOpen(l), true));
  for (const l of no) it(`false: ${JSON.stringify(l)}`, () => assert.equal(dialogOpen(l), false));

  const hint = "(escape/ctrl+c to close)";
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
  it("a hint on the 8th non-empty line from the bottom is true, on the 9th false", () => {
    assert.equal(dialogOpen([hint, filler(7)].join("\n")), true);
    assert.equal(dialogOpen([hint, filler(8)].join("\n")), false);
  });
  it("blank lines between do not count", () => {
    const blanks = "\n\n  \n\n";
    assert.equal(dialogOpen([hint, filler(7).split("\n").join(blanks), blanks].join(blanks)), true);
    assert.equal(dialogOpen([hint, filler(8).split("\n").join(blanks), blanks].join(blanks)), false);
  });
  it("a hint 250 lines up is false", () => {
    assert.equal(dialogOpen([hint, filler(250)].join("\n")), false);
  });
  it("the 200-line window is a hard cap even when the bottom is blank", () => {
    assert.equal(dialogOpen([hint, "\n".repeat(250)].join("\n")), false);
  });
  it("CRLF lines still match", () => {
    assert.equal(dialogOpen("  Message 3 of 12\r\n"), true);
  });
  it("a 100 kB text of x lines returns", () => {
    const t = "x\n".repeat(50_000);
    assert.equal(dialogOpen(t), false);
    assert.equal(dialogOpen(t + hint), true);
  });
});

describe("[lc98-w3a] noticeKinds owner", () => {
  it("one owner item with the count and a key that changes with the newest owner entry", () => {
    const f = base({ owner: 2, ownerKey: "ab12cd34" });
    assert.deepEqual(noticeKinds(f), [{ worker: "backend", kind: "owner", key: "backend|owner:ab12cd34", count: 2 }]);
    assert.equal(noticeKinds(base({ owner: 2, ownerKey: "ef56ab78" }))[0]!.key, "backend|owner:ef56ab78");
  });
  it("no owner count or zero: none", () => {
    assert.deepEqual(kinds(base()), []);
    assert.deepEqual(kinds(base({ owner: 0 })), []);
  });
  it("fires whatever the pane or queue state is (same gates as other kinds)", () => {
    assert.deepEqual(kinds(base({ owner: 1, ownerKey: "ab12cd34", held: true, status: "working", open: 3 })), ["owner"]);
  });
  it("text: the owner assigned <n> tasks directly", () => {
    assert.equal(
      noticeText([{ worker: "backend", kind: "owner", count: 2 }]),
      "[queue] backend: the owner assigned 2 tasks directly. Run herdr-queue list.",
    );
    assert.equal(
      noticeText([{ worker: "backend", kind: "owner", count: 1 }]),
      "[queue] backend: the owner assigned 1 task directly. Run herdr-queue list.",
    );
  });
  it("order: owner is appended after the existing kinds of the same worker", () => {
    const f = base({ lastSent: unacked, idleMs: 600_000, owner: 1, ownerKey: "ab12cd34" });
    assert.deepEqual(kinds(f), ["stuck", "owner"]);
  });
  it("bad count refuses", () => {
    assert.throws(() => noticeText([{ worker: "backend", kind: "owner" }]));
    assert.throws(() => noticeText([{ worker: "backend", kind: "owner", count: 0 }]));
    assert.throws(() => noticeText([{ worker: "backend", kind: "owner", count: 1.5 }]));
  });
});


describe("[lc109] noticeKinds remind and fitNotice fill", () => {
  const r = (over: Partial<NoticeFacts> = {}): NoticeFacts =>
    base({
      worker: "architect", panes: 1, status: "idle", idleMs: 600_000,
      remind: { count: 3, tasks: ["a", "b"], newestId: "ab12cd34", newestAgeMs: 600_000 }, ...over,
    });
  it("fires at the idle and newest thresholds, not one ms before", () => {
    assert.deepEqual(noticeKinds(r()).map((i) => i.kind), ["remind"]);
    assert.deepEqual(noticeKinds(r({ idleMs: 599_999 })), []);
    assert.deepEqual(noticeKinds(r({ remind: { count: 3, tasks: ["a", "b"], newestId: "ab12cd34", newestAgeMs: 599_999 } })), []);
  });
  it("key is role|open:newest id, minutes floored, tasks capped to the first two", () => {
    const it = noticeKinds(r())[0]!;
    assert.equal(it.key, "architect|open:ab12cd34");
    assert.equal(it.minutes, 10);
    assert.deepEqual(it.tasks, ["a", "b"]);
    assert.equal(it.count, 3);
  });
  it("not settled when the pane is working, blocked or unknown", () => {
    for (const status of ["working", "blocked", "unknown", undefined] as const) {
      assert.deepEqual(noticeKinds(r({ status })), [], String(status));
    }
    assert.deepEqual(noticeKinds(r({ panes: 0 })), []);
    assert.deepEqual(noticeKinds(r({ panes: 2 })), []);
  });
  it("text: one item per role with the close hint at the end", () => {
    assert.equal(
      noticeText([{ worker: "architect", kind: "remind", key: "architect|open:ab12cd34", count: 3, tasks: ["a", "b"], minutes: 42 }], ["architect"]),
      "[queue] architect: 3 open (a, b, +1), idle 42 min. Close finished work with herdr-queue done <task> --for <role>.",
    );
    assert.equal(
      noticeText([{ worker: "architect", kind: "remind", key: "architect|open:ab12cd34", count: 1, tasks: ["a"], minutes: 10 }], ["architect"]),
      "[queue] architect: 1 open (a), idle 10 min. Close finished work with herdr-queue done <task> --for <role>.",
    );
  });
  it("text refuses a bad remind item", () => {
    assert.throws(() => noticeText([{ worker: "architect", kind: "remind", count: 1, tasks: ["a"] } as never], ["architect"]));
    assert.throws(() => noticeText([{ worker: "architect", kind: "remind", count: 1, tasks: ["a b"], minutes: 10 } as never], ["architect"]));
    assert.throws(() => noticeText([{ worker: "architect", kind: "remind", count: 1, tasks: [], minutes: 10 } as never], ["architect"]));
  });
  it("fitNotice fills more than one role when the full line is over 400 chars", () => {
    const names = ["backend", "frontend", "tests", "debugger"];
    const items = names.map((w) => ({
      worker: w, kind: "stuck" as const, key: `${w}|sent:${"ab12cd34"}`, task: "a".repeat(60), minutes: 10,
    }));
    const fit = fitNotice(items, names);
    assert.ok(fit.text.length <= 400);
    assert.ok(fit.used.some((i) => i.worker === "frontend"), "as many roles as fit, not only the first");
  });
});


describe("[lc109] compose omits stuck beside remind and fitNotice prioritises non-remind roles", () => {
  const remind = (worker = "architect"): NoticeItem => ({
    worker, kind: "remind", key: `${worker}|open:ef56ab78`, count: 1, tasks: ["lc58-n3"], minutes: 10,
  });
  const stuck = (worker = "backend", task = "lc58-n2"): NoticeItem => ({
    worker, kind: "stuck", key: `${worker}|sent:ab12cd34`, task, minutes: 10,
  });
  it("stuck text is left out when the same worker has a remind item, but its key stays in used", () => {
    const names = ["architect", "backend"];
    const s = stuck("architect");
    const r = remind();
    const fit = fitNotice([s, r], names);
    assert.equal(fit.text, "[queue] architect: 1 open (lc58-n3), idle 10 min. Close finished work with herdr-queue done <task> --for <role>.");
    assert.deepEqual(fit.used, [s, r]);
    assert.ok(!noticeText([s, r], names).includes("no done for"));
  });
  it("stuck text of another worker is kept", () => {
    const a = stuck("backend");
    const b = stuck("frontend", "lc58-n4");
    const r = remind("backend");
    const t = noticeText([a, b, r]);
    assert.ok(!t.includes("no done for lc58-n2"), t);
    assert.ok(t.includes("frontend: no done for lc58-n4, idle 10 min"), t);
    assert.ok(t.includes("backend: 1 open (lc58-n3), idle 10 min"), t);
  });
  it("fitNotice fills a role with a non-remind item first, even when a remind-only role is earlier in names", () => {
    const names = ["architect", "backend"];
    const long = "a".repeat(60);
    const items: NoticeItem[] = [
      { worker: "architect", kind: "remind", key: "architect|open:ab12cd34", count: 2, tasks: [long, long], minutes: 10 },
      stuck("backend", long),
      { worker: "backend", kind: "blocked", key: "backend|blocked:ab12cd34" },
      { worker: "backend", kind: "owner", key: "backend|owner:ab12cd34", count: 1 },
    ];
    assert.throws(() => noticeText(items, names), /bad noticeText input/, "full line over 400");
    const fit = fitNotice(items, names);
    assert.deepEqual([...new Set(fit.used.map((i) => i.worker))], ["backend"], "non-remind role goes first");
    assert.ok(fit.text.length <= 400);
  });
});
