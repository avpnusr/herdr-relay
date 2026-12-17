// The ideas store (ideas view spec, I1): the lazy dir ensure, the append (id, ts, by,
// the shared addAllowed gate) and the refcounted per-session watcher (size+mtime+ino,
// sync lstat, poke, once-a-minute failure logging). Temp homes only, fake clock/timers.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDEAS_READ_CAP, IDEA_ITEMS_MAX } from "../shared/ideas.ts";
import { appendIdeaLine, ensureIdeasDir, ideasDir, readIdeas } from "./ideasfile.ts";
import { createIdeasStore, type IdeasStore } from "./ideasstore.ts";

type IdeasStoreRead = NonNullable<ReturnType<IdeasStore["read"]>>;

const mkHome = (): string => tmpDir("ideas-home-");
const uid = (): number => process.getuid?.() ?? 0;
const line = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, by: "web", ts: 1, ...o }) + "\n";

/** The rig: an injected clock, manual timers and a log sink. */
const mkStore = (o?: { home?: string; rand?: () => string; pollMs?: number }): {
  store: IdeasStore; home: string; fire(): void; pending(): number; logs: Array<[string, Record<string, string | number>]>; clock: { t: number };
} => {
  const home = o?.home ?? mkHome();
  const pendingTimers = new Map<number, () => void>();
  let nextId = 1;
  const clock = { t: 1_000_000 };
  const logs: Array<[string, Record<string, string | number>]> = [];
  const store = createIdeasStore({
    home,
    now: () => clock.t,
    log: (event: string, fields: Record<string, string | number>) => { logs.push([event, fields]); },
    pollMs: o?.pollMs ?? 2_000,
    setTimer: (fn: () => void) => { const id = nextId++; pendingTimers.set(id, fn); return id; },
    clearTimer: (h: unknown) => { pendingTimers.delete(h as number); },
    ...(o?.rand !== undefined ? { rand: o.rand } : {}),
  });
  return {
    store, home, clock, logs,
    fire: () => { const fns = [...pendingTimers.values()]; for (const f of fns) f(); }, // each tick re-arms itself
    pending: () => pendingTimers.size,
  };
};

test("append add: the list shows it, by web, ts from the injected clock; not_found for an unknown id", async () => {
  const f = mkStore();
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "task", text: "fix the bug" }), "ok");
  const r = f.store.read("webui-test-1")!;
  assert.equal(r.items.length, 1);
  const it = r.items[0]!;
  assert.equal(it.text, "fix the bug");
  assert.equal(it.kind, "task");
  assert.equal(it.by, "web");
  assert.equal(it.createdAt, f.clock.t);
  assert.equal(f.store.append("webui-test-1", { op: "status", id: "ffffffff", status: "doing" }), "not_found", "an unknown id");
  assert.equal(f.store.append("webui-test-1", { op: "edit", id: "ffffffff", text: "x" }), "not_found");
  assert.equal(f.store.append("webui-test-1", { op: "drop", id: "ffffffff" }), "not_found");
});

test("append: set/edit/drop apply through the log (one line each, v:1)", () => {
  const f = mkStore();
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "one" }), "ok");
  const id = f.store.read("webui-test-1")!.items[0]!.id;
  assert.equal(f.store.append("webui-test-1", { op: "status", id, status: "doing", note: "working" }), "ok");
  assert.equal(f.store.append("webui-test-1", { op: "edit", id, text: "one edited" }), "ok");
  assert.equal(f.store.append("webui-test-1", { op: "drop", id }), "ok");
  const r = f.store.read("webui-test-1")!;
  assert.deepEqual(r.items, [], "dropped");
  assert.deepEqual(r.dropped, [id]);
  // the raw log carries exactly four lines
  const raw = readFileSync(join(ideasDir(f.home), "webui-test-1.jsonl"), "utf8");
  assert.equal(raw.split("\n").filter((x) => x !== "").length, 4);
  for (const l of raw.split("\n").filter((x) => x !== "")) {
    const ev = JSON.parse(l) as { v: number };
    assert.equal(ev.v, 1);
  }
});

test("append: the worst-case line (500 three-byte chars) fits; ids redraw against dropped ids", () => {
  const f = mkStore();
  const cjk = "\u4e2d".repeat(500); // 3 bytes each: the biggest possible line
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: cjk }), "ok");
  // a scripted rand that offers the DROPPED id first: it must be redrawn
  const g = mkStore({ rand: (() => { let i = 0; return () => ["aaaabbbb", "ccccdddd"][i++ % 2]; })() });
  const dir = ideasDir(g.home);
  ensureIdeasDir(dir, uid());
  const droppedId = "aaaabbbb";
  appendIdeaLine(dir, "webui-test-1", line({ op: "add", id: droppedId, kind: "idea", text: "x" }), "add");
  appendIdeaLine(dir, "webui-test-1", line({ op: "drop", id: droppedId }), "other");
  assert.equal(g.store.append("webui-test-1", { op: "add", kind: "idea", text: "fresh" }), "ok");
  const r = g.store.read("webui-test-1")!;
  assert.equal(r.items[0]!.id, "ccccdddd", "the dropped id was never reused");
});

test("append: full at 1000 non-dropped items (done counted), Remove frees a slot", () => {
  const f = mkStore({ pollMs: 60_000 });
  for (let i = 0; i < IDEA_ITEMS_MAX; i++) {
    assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: `item ${i}` }), "ok", `add ${i}`);
  }
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "one too many" }), "full");
  // a done item still occupies a slot
  const someId = f.store.read("webui-test-1")!.items[0]!.id;
  assert.equal(f.store.append("webui-test-1", { op: "status", id: someId, status: "done" }), "ok");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "still full" }), "full", "done is not dropped");
  // Remove frees a slot
  assert.equal(f.store.append("webui-test-1", { op: "drop", id: someId }), "ok");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "a freed slot" }), "ok", "Remove freed a slot");
});

test("append: a too-large list (read state) refuses writes as full; a bad dir fails", () => {
  const f = mkStore();
  const dir = ideasDir(f.home);
  ensureIdeasDir(dir, uid());
  const p = join(dir, "webui-test-1.jsonl");
  const st = line({ op: "status", id: "aaaabbbb", status: "doing" });
  writeFileSync(p, st.repeat(Math.ceil((IDEAS_READ_CAP + 1024) / st.length))); // over the READ cap
  assert.equal(f.store.read("webui-test-1")!.state, "too_large");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "x" }), "full");
  // a bad dir: unreadable, every append fails
  const g = mkStore({ home: mkHome() });
  const gDir = ideasDir(g.home);
  mkdirSync(join(g.home, ".local", "share", "herdr-webui"), { recursive: true });
  symlinkSync(gDir + "-nowhere", gDir); // the leaf is a symlink
  assert.equal(g.store.read("webui-test-1"), undefined, "a symlinked leaf is unreadable");
  assert.equal(g.store.append("webui-test-1", { op: "add", kind: "idea", text: "x" }), "failed");
});

test("the lazy dir ensure: a fresh home with NO .local/share works end to end; a symlinked parent is bad_dir", () => {
  const f = mkStore();
  assert.equal(f.store.read("webui-test-1")!.items.length, 0, "an empty ok list from nothing");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "first" }), "ok");
  const dir = ideasDir(f.home);
  assert.equal(statSync(dir).mode & 0o777, 0o700, "the dir was created 0700");
  // a symlinked PARENT (created after a good ensure? a NEW home with the trap)
  const g = mkStore({ home: mkHome() });
  const gHome = g.home;
  mkdirSync(join(gHome, ".local", "share", "herdr-webui"), { recursive: true });
  const realData = join(gHome, "real-share");
  mkdirSync(realData, { mode: 0o700 });
  rmSync(join(gHome, ".local", "share"), { recursive: true });
  mkdirSync(join(gHome, ".local"), { recursive: true });
  symlinkSync(realData, join(gHome, ".local", "share")); // the parent is a symlink
  assert.equal(g.store.read("webui-test-1"), undefined, "bad_dir: unreadable");
  assert.equal(g.store.append("webui-test-1", { op: "add", kind: "idea", text: "x" }), "failed");
});

test("watch: the initial answer, one timer per SESSION, refcounted, the timer stops at 0, unsubscribe idempotent", () => {
  const f = mkStore();
  const seen: Array<IdeasStoreRead | undefined> = [];
  const cb1 = (r: IdeasStoreRead | undefined) => { seen.push(r); };
  const cb2 = (r: IdeasStoreRead | undefined) => { seen.push(r); };
  const unsub1 = f.store.watch("webui-test-1", cb1);
  assert.equal(f.pending(), 1, "one timer for the session");
  const unsub2 = f.store.watch("webui-test-1", cb2); // a second watcher: NO second timer
  assert.equal(f.pending(), 1, "still one timer (refcounted)");
  const unsub3 = f.store.watch("webui-test-2", cb1);
  assert.equal(f.pending(), 2, "a second session gets its own timer");
  assert.equal(seen.length, 3, "every watcher got the initial answer at once");
  assert.deepEqual(seen[0], { items: [], skipped: 0, state: "ok", total: 0, dropped: [], bytes: 0 });
  unsub1();
  unsub1(); // idempotent
  assert.equal(f.pending(), 2, "the timer lives while cb2 watches");
  unsub2();
  assert.equal(f.pending(), 1, "the session timer stopped at refcount 0");
  unsub3();
  assert.equal(f.pending(), 0, "no pending timer at all");
  f.fire(); // nothing runs without a subscriber
  assert.equal(seen.length, 3, "no callback without a subscriber");
});

test("watch: a size change calls back ONCE per watcher; poke after an append is one push, the next poll adds none", () => {
  const f = mkStore();
  let pushes1 = 0;
  let pushes2 = 0;
  f.store.watch("webui-test-1", () => { pushes1++; });
  f.store.watch("webui-test-1", () => { pushes2++; });
  assert.equal(pushes1, 1, "the initial answer");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "live" }), "ok"); // append pokes
  assert.equal(pushes1, 2, "the poke pushed");
  assert.equal(pushes2, 2, "every watcher once");
  f.fire(); // the poll: the signature was updated by the poke
  assert.equal(pushes1, 2, "the poll adds no repeat push");
  // an EXTERNAL change (another writer): the poll picks it up, once per watcher
  appendIdeaLine(ideasDir(f.home), "webui-test-1", line({ op: "status", id: f.store.read("webui-test-1")!.items[0]!.id, status: "doing" }), "other");
  f.fire();
  assert.equal(pushes1, 3, "one push for the external change");
  assert.equal(pushes2, 3);
  const r = f.store.read("webui-test-1")!;
  assert.equal(r.items[0]!.status, "doing");
});

test("watch: a compact's rename (a new inode, equal size) still triggers ONE push", () => {
  const f = mkStore();
  f.store.append("webui-test-1", { op: "add", kind: "idea", text: "live" });
  let pushes = 0;
  f.store.watch("webui-test-1", () => { pushes++; });
  const dir = ideasDir(f.home);
  const p = join(dir, "webui-test-1.jsonl");
  // (review A) fire BEFORE the rename: the initial signature is stored, so no change -> no push
  f.fire();
  assert.equal(pushes, 1, "no change, no push (the watch stored the signature)");
  // a rename over the file with an EQUAL SIZE and a fresh inode (what compact does)
  const content = readFileSync(p, "utf8");
  const tmpP = p + ".swp";
  writeFileSync(tmpP, content, { mode: 0o600 });
  unlinkSync(p);
  renameSync(tmpP, p);
  f.fire();
  assert.equal(pushes, 2, "the ino/mtime change pushed exactly once");
});

test("watch: a failing read keeps the last good list, logs ideas_read_failed once per minute", () => {
  const f = mkStore({ pollMs: 2_000 });
  f.store.append("webui-test-1", { op: "add", kind: "idea", text: "good" });
  const seen: Array<IdeasStoreRead | undefined> = [];
  f.store.watch("webui-test-1", (r) => { seen.push(r); });
  assert.equal(seen.length, 1);
  // the file becomes a DIRECTORY: every read fails
  const p = join(ideasDir(f.home), "webui-test-1.jsonl");
  unlinkSync(p);
  mkdirSync(p);
  f.fire(); // a failed read: no push, one log
  assert.equal(seen.length, 1, "a failing read keeps the last good list: no call");
  assert.equal(f.logs.filter(([e]) => e === "ideas_read_failed").length, 1, "logged once");
  f.fire(); // a second failure INSIDE the minute: no second log line
  assert.equal(f.logs.filter(([e]) => e === "ideas_read_failed").length, 1, "once per minute");
  assert.equal(f.logs[0]![0], "ideas_read_failed");
  assert.deepEqual(f.logs[0]![1], { session: "webui-test-1" }, "fixed fields, never a path");
  f.clock.t += 61_000;
  f.fire(); // past the minute: one more line
  assert.equal(f.logs.filter(([e]) => e === "ideas_read_failed").length, 2);
});

test("watch: a hostile file (broken lines, then 3 MiB) gives skipped/too_large, never a throw, never a blank ok", () => {
  const f = mkStore();
  const dir = ideasDir(f.home);
  ensureIdeasDir(dir, uid());
  const p = join(dir, "webui-test-1.jsonl");
  writeFileSync(p, "not json\n" + line({ op: "add", id: "aaaabbbb", kind: "idea", text: "good one" }) + "{\"v\":1,");
  const seen: Array<IdeasStoreRead | undefined> = [];
  f.store.watch("webui-test-1", (r) => { seen.push(r); });
  assert.equal(seen[0]!.skipped, 1, "the broken line is counted (the unterminated one is not)");
  assert.equal(seen[0]!.items.length, 1);
  // grow past the read cap: the state, never an exception in a timer
  const st = line({ op: "status", id: "aaaabbbb", status: "doing" });
  const big = st.repeat(Math.ceil((2 * 1024 * 1024 + 64 * 1024 + 1024) / st.length));
  writeFileSync(p, big);
  assert.doesNotThrow(() => f.fire());
  assert.equal(seen.at(-1)!.state, "too_large");
  assert.equal(seen.at(-1)!.items.length, 0, "never a blank ok");
});

// --- the security-fix round: M2a (the read cache), A (the signature), B, m3 ------------------------

test("M2a: 200 watch() calls on the same session fold ONCE (the read cache keyed by the signature)", () => {
  const home = mkHome();
  const dir = ideasDir(home);
  ensureIdeasDir(dir, uid());
  appendIdeaLine(dir, "webui-test-1", line({ op: "add", id: "aaaabbbb", kind: "idea", text: "big enough to matter" }), "add");
  let reads = 0;
  const store = createIdeasStore({
    home, now: () => 1_000_000, log: () => {},
    readIdeas: (d: string, s: string) => { reads++; return readIdeas(d, s); }, // the counting seam
  });
  let pushes = 0;
  for (let i = 0; i < 200; i++) store.watch("webui-test-1", () => { pushes++; });
  assert.equal(pushes, 200, "every watcher got its initial answer");
  assert.equal(reads, 1, "ONE fold for 200 subscriptions, not 200");
  // a real change invalidates the cache
  appendIdeaLine(dir, "webui-test-1", line({ op: "status", id: "aaaabbbb", status: "doing" }), "other");
  const r = store.read("webui-test-1")!;
  assert.equal(reads, 2, "the changed file re-folded");
  assert.equal(r.items[0]!.status, "doing");
  assert.equal(store.read("webui-test-1")!.items[0]!.status, "doing");
  assert.equal(reads, 2, "an unchanged file never re-folds");
});

test("A: watch then a poll with NO change -> no callback (the initial signature is stored)", () => {
  const f = mkStore();
  f.store.append("webui-test-1", { op: "add", kind: "idea", text: "one" });
  const seen: number[] = [];
  f.store.watch("webui-test-1", () => { seen.push(1); });
  assert.equal(seen.length, 1, "the initial answer");
  f.fire(); // nothing changed: the poll must not push
  assert.equal(seen.length, 1, "no callback without a change");
  f.fire();
  assert.equal(seen.length, 1, "still none");
});

test("A: a tail appended DURING a poke's read is pushed on the next tick (the signature is taken BEFORE the read)", () => {
  const home = mkHome();
  const dir = ideasDir(home);
  ensureIdeasDir(dir, uid());
  const p = join(dir, "webui-test-1.jsonl");
  appendIdeaLine(dir, "webui-test-1", line({ op: "add", id: "aaaabbbb", kind: "idea", text: "base" }), "add");
  const tail = line({ op: "status", id: "aaaabbbb", status: "done" });
  let reads = 0;
  const store = createIdeasStore({
    home, now: () => 1_000_000, log: () => {},
    // read #2 (the poke after the append) grows the file AFTER its fstat: its list misses the tail
    readIdeas: (d: string, s: string) => { reads++; return readIdeas(d, s, reads === 2 ? { afterStat: () => { appendFileSync(p, tail); } } : undefined); },
    setTimer: (fn: () => void) => { const id = nextTimerId++; manualTimers.set(id, fn); return id; },
    clearTimer: (h: unknown) => { manualTimers.delete(h as number); },
  });
  const seen: Array<string | undefined> = [];
  store.watch("webui-test-1", (r) => { seen.push(r!.items[0]!.status); });
  assert.equal(seen[0], "open");
  store.append("webui-test-1", { op: "edit", id: "aaaabbbb", text: "edited" }); // the poke: read #2, the tail lands after its fstat
  assert.notEqual(seen.at(-1), "done", "the poke's push missed the tail (it landed after the fstat)");
  for (const fn of [...manualTimers.values()]) fn(); // the tick: the signature changed -> the tail is pushed
  assert.equal(seen.at(-1), "done", "the next tick pushes the tail: never silently stale");
  assert.ok(reads >= 3, `the re-read happened (${reads} reads)`);
});
const manualTimers = new Map<number, () => void>();
let nextTimerId = 1;

test("B: append stays safe when called detached (no this)", () => {
  const f = mkStore();
  const detached = f.store.append; // detached: `this` is undefined
  assert.equal(detached("webui-test-1", { op: "add", kind: "idea", text: "detached call" }), "ok", "a successful write never throws on the poke");
  assert.equal(f.store.read("webui-test-1")!.items[0]!.text, "detached call");
});

test("m3: a bad_dir is re-checked at most once per minute (a fixed dir comes back after the clock)", () => {
  const f = mkStore();
  const dir = ideasDir(f.home);
  mkdirSync(dir, { recursive: true, mode: 0o755 }); // group-readable: bad_dir
  assert.equal(f.store.read("webui-test-1"), undefined, "bad_dir: unreadable");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "x" }), "failed");
  chmodSync(dir, 0o700); // the owner fixes the mode
  assert.equal(f.store.read("webui-test-1"), undefined, "the bad result is cached for the minute");
  f.clock.t += 61_000;
  assert.equal(f.store.read("webui-test-1")!.items.length, 0, "past the minute the dir is re-checked: ok now");
  assert.equal(f.store.append("webui-test-1", { op: "add", kind: "idea", text: "works" }), "ok");
});

// --- n1/n2: the cache is bounded (an LRU of 8); a symlinked HOME is canonicalised once ----------------

test("n1: the read cache is bounded - an LRU of 8 sessions, an evicted session re-folds", () => {
  const home = mkHome();
  const dir = ideasDir(home);
  ensureIdeasDir(dir, uid());
  let reads = 0;
  const store = createIdeasStore({
    home, now: () => 1_000_000, log: () => {},
    readIdeas: (d: string, s: string) => { reads++; return readIdeas(d, s); },
  });
  for (let i = 0; i < 10; i++) {
    store.read(`s${i}`);
  }
  assert.equal(reads, 10, "one fold per session");
  store.read("s0"); // evicted long ago: it must re-fold
  assert.equal(reads, 11, "the cache holds at most 8 sessions: s0 was evicted");
  store.read("s9"); // still resident
  assert.equal(reads, 11, "the newest entry never re-folded");
  // the LRU touch: reading s8 keeps it resident while an untouched one is evicted
  store.read("s8");
  store.read("s1");
  assert.equal(reads, 12, "s8 stayed (touched), s1 was the oldest untouched");
});

test("n2: a HOME that is a symlink (or holds a /./ component) still works; a symlinked IDEAS DIR still refuses", () => {
  const realHome = mkHome();
  const base = mkHome();
  const linkHome = join(base, "home-link");
  symlinkSync(realHome, linkHome); // HOME behind a symlink: the canonical form is used everywhere
  const dir = ideasDir(linkHome);
  assert.equal(dir, `${realHome}/.local/share/herdr-webui/ideas`, "ideasDir canonicalises the home ONCE");
  assert.equal(ensureIdeasDir(dir, uid()), "ok", "the realpath compare passes on the canonical path");
  assert.equal(appendIdeaLine(dir, "webui-test-1", line({ op: "add", id: "aaaabbbb", kind: "idea", text: "x" }), "add"), "ok");
  assert.equal(readIdeas(dir, "webui-test-1")!.items.length, 1, "the store works through the symlinked HOME");
  assert.equal(ideasDir(`${realHome}/./`), `${realHome}/.local/share/herdr-webui/ideas`, "a /./ component normalises away");
  // the IDEAS DIR ITSELF being a symlink is still refused
  const base2 = mkHome();
  const real2 = mkHome();
  mkdirSync(join(real2, ".local", "share", "herdr-webui"), { recursive: true });
  mkdirSync(join(real2, ".local", "share", "herdr-webui", "ideas"), { mode: 0o700 });
  rmSync(join(base2, ".local"), { recursive: true, force: true });
  mkdirSync(join(base2, ".local", "share", "herdr-webui"), { recursive: true });
  symlinkSync(join(real2, ".local", "share", "herdr-webui", "ideas"), join(base2, ".local", "share", "herdr-webui", "ideas"));
  assert.equal(ensureIdeasDir(ideasDir(base2), uid()), "bad_dir", "the leaf itself symlinked: still bad_dir");
});
