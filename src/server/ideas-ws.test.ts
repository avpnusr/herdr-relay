// The ideas ws wiring (ideas view spec, I2): the subscription (max 4, dedupe by the
// sha256 of the push, running|disconnected sessions only), the writes through the SECOND
// limiter, the fixed-field audit, and the unparsable-message refs. Fixture + wsOpen.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendIdeaLine, ensureIdeasDir, ideasDir, readIdeas as readIdeasReal } from "./ideasfile.ts";
import { createIdeasStore } from "./ideasstore.ts";
import { IDEAS_ADD_CAP, IDEA_ITEMS_MAX } from "../shared/ideas.ts";
import { login, start, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import type { SessionSummary } from "../shared/protocol.ts";

const line = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, by: "web", ts: 1, ...o }) + "\n";
const addLine = (id: string, text = "x"): string => line({ op: "add", id, kind: "idea", text });
const statusLine = (id: string, status = "doing"): string => line({ op: "status", id, status });

/** A store with manual timers (no real 2 s waits): fire() runs one poll round. */
const mkStore = (home: string): { store: ReturnType<typeof createIdeasStore>; fire(): void; pending(): number } => {
  const timers = new Map<number, () => void>();
  let next = 1;
  const store = createIdeasStore({
    home, now: () => 1_000_000, log: () => {},
    setTimer: (fn: () => void) => { const id = next++; timers.set(id, fn); return id; },
    clearTimer: (h: unknown) => { timers.delete(h as number); },
  });
  return { store, fire: () => { for (const fn of [...timers.values()]) fn(); }, pending: () => timers.size };
};

const tmpHome = (): string => tmpDir("ideas-ws-");
const manualTimers = new Map<number, () => void>();
let nextTimer = 1;
const nextSec = (f: F): void => { f.clock.t += 1_000; }; // the fixture clock is manual: a fresh limiter window
const ideasOf = (c: Client, session: string): Frame[] => c.frames.filter((x: Frame) => x.t === "ideas" && x.session === session);
const errOf = (c: Client): { code: string; ref?: string } | undefined => c.frames.filter((x: Frame) => x.t === "error").at(-1) as { code: string; ref?: string } | undefined;
const errCount = (c: Client): number => c.frames.filter((x: Frame) => x.t === "error").length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessionsWith = (f: F, extra: SessionSummary[]): void => { f.hubF.summaries.push(...extra); };
const s = (name: string, state: SessionSummary["state"]): SessionSummary =>
  ({ name, state, directory: "/d", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });

test("ideas.sub answers at once; a second sub of the same session keeps ONE subscription; the state gate", async () => {
  const f = await start();
  sessionsWith(f, [s("s-disc", "disconnected"), s("s-stopped", "stopped")]);
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  assert.equal(ideasOf(c, "webui-test-1").length, 1, "the initial answer at once");
  const push = ideasOf(c, "webui-test-1").at(-1) as { t: string; session: string; items: unknown[]; doneTotal: number; skipped: number; state: string };
  assert.deepEqual(push, { t: "ideas", session: "webui-test-1", items: [], doneTotal: 0, skipped: 0, state: "ok" });
  // a SECOND sub of the same session: one subscription, one push per change
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await sleep(50);
  assert.equal(ideasOf(c, "webui-test-1").length, 2, "the resub answered too (ideaLast was deleted)");
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "task", text: "one push only" });
  await c.waitFor((x) => x.t === "ideas" && ideasOf(c, "webui-test-1").length >= 3);
  await sleep(50);
  assert.equal(ideasOf(c, "webui-test-1").length, 3, "ONE push for the change, not two");
  // a disconnected session is usable; a stopped or unknown one is not_found
  c.send({ t: "ideas.sub", session: "s-disc" });
  await c.waitFor((x) => x.t === "ideas" && x.session === "s-disc");
  // (M2b) ideas.sub has its own 4/s window: the 5th sub inside a second is limit, so probe
  // the not_found cases in a fresh second
  nextSec(f);
  for (const bad of ["s-stopped", "no-such"]) {
    const n = errCount(c);
    c.send({ t: "ideas.sub", session: bad });
    await c.waitFor(() => errCount(c) >= n + 1);
    assert.equal(errOf(c)!.code, "not_found", `${bad}: the session gate, not the budget`);
    assert.equal(errOf(c)!.ref, `ideas:${bad}`);
  }
});

test("ideas.sub: 5 distinct sessions -> the 5th is limit; unsub and close release the watcher", async () => {
  const own = mkStore(tmpHome());
  const f = await start({ ideas: own.store });
  sessionsWith(f, [s("s2", "running"), s("s3", "running"), s("s4", "running"), s("s5", "running")]);
  const c = await wsOpen(f);
  for (const name of ["webui-test-1", "s2", "s3", "s4"]) {
    c.send({ t: "ideas.sub", session: name });
    await c.waitFor((x) => x.t === "ideas" && x.session === name);
  }
  assert.equal(own.pending(), 4, "one timer per watched session");
  c.send({ t: "ideas.sub", session: "s5" });
  await c.waitFor((x) => x.t === "error" && x.ref === "ideas:s5");
  assert.equal(errOf(c)!.code, "limit");
  c.send({ t: "ideas.unsub", session: "webui-test-1" });
  await sleep(50);
  assert.equal(own.pending(), 3, "the watcher was released");
  // closing the socket releases every watcher
  const c2 = await wsOpen(f);
  c2.send({ t: "ideas.sub", session: "webui-test-1" });
  await c2.waitFor((x) => x.t === "ideas");
  assert.equal(own.pending(), 4);
  c2.ws.terminate();
  await sleep(80);
  assert.equal(own.pending(), 3, "the closing socket released its watcher");
});

test("sub, unsub, sub with NO change: one push each time (ideaLast is deleted on every sub/unsub)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  const first = JSON.stringify(ideasOf(c, "webui-test-1").at(-1));
  c.send({ t: "ideas.unsub", session: "webui-test-1" });
  await sleep(30);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  await sleep(30);
  assert.equal(ideasOf(c, "webui-test-1").length, 2, "the identical list was pushed AGAIN after the resub");
  assert.equal(JSON.stringify(ideasOf(c, "webui-test-1").at(-1)), first, "nothing changed in between");
});

test("writes: every subscriber gets exactly ONE push, the writer's connection too", async () => {
  const f = await start();
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  a.send({ t: "ideas.sub", session: "webui-test-1" });
  b.send({ t: "ideas.sub", session: "webui-test-1" });
  await a.waitFor((x) => x.t === "ideas");
  await b.waitFor((x) => x.t === "ideas");
  const before = { a: ideasOf(a, "webui-test-1").length, b: ideasOf(b, "webui-test-1").length };
  b.send({ t: "ideas.add", session: "webui-test-1", kind: "feature", text: "export orders" });
  await a.waitFor((x) => ideasOf(a, "webui-test-1").length > before.a);
  await b.waitFor((x) => ideasOf(b, "webui-test-1").length > before.b);
  await sleep(60);
  assert.equal(ideasOf(a, "webui-test-1").length, before.a + 1, "one push for the other connection");
  assert.equal(ideasOf(b, "webui-test-1").length, before.b + 1, "one push for the writer");
  const push = ideasOf(b, "webui-test-1").at(-1) as { items: Array<{ text: string; kind: string; by: string; status: string }> };
  assert.equal(push.items[0]!.text, "export orders");
  assert.equal(push.items[0]!.by, "web");
  assert.equal(push.items[0]!.status, "open");
});

test("set: status / status+note / note alone / note '' clears / text edit / drop each push once", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "target" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  const id = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ id: string }> }).items[0]!.id;
  const step = async (msg: unknown): Promise<void> => {
    const n = ideasOf(c, "webui-test-1").length;
    nextSec(f);
    c.send(msg);
    await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= n + 1);
    await sleep(40);
    assert.equal(ideasOf(c, "webui-test-1").length, n + 1, `one push: ${JSON.stringify(msg)}`);
  };
  await step({ t: "ideas.set", session: "webui-test-1", id, status: "doing" });
  await step({ t: "ideas.set", session: "webui-test-1", id, status: "planned", note: "planned note" });
  await step({ t: "ideas.set", session: "webui-test-1", id, note: "note alone" });
  await step({ t: "ideas.set", session: "webui-test-1", id, note: "" }); // clears
  await step({ t: "ideas.set", session: "webui-test-1", id, text: "edited text" });
  let it = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ text: string; status: string; note?: string }> }).items[0]!;
  assert.equal(it.status, "planned");
  assert.equal(it.text, "edited text");
  assert.equal(it.note, undefined, "the empty note cleared it");
  await step({ t: "ideas.drop", session: "webui-test-1", id });
  const last = ideasOf(c, "webui-test-1").at(-1) as { items: unknown[] };
  assert.deepEqual(last.items, [], "dropped");
  // a no-change poke: the identical push is deduped, nothing sent
  const n = ideasOf(c, "webui-test-1").length;
  f.ideas.poke("webui-test-1");
  await sleep(60);
  assert.equal(ideasOf(c, "webui-test-1").length, n, "the dedupe swallowed the identical push");
});

test("the ideas limiter: per LOGIN (two connections share), 3rd write in a second is limit; the settings budget untouched", async () => {
  const f = await start();
  const cookie = String((await login(f)).headers["set-cookie"]![0]).split(";")[0];
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie }); // the SAME login: one budget
  for (const c of [a, b]) { c.send({ t: "ideas.sub", session: "webui-test-1" }); await c.waitFor((x) => x.t === "ideas"); }
  a.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "one" });
  b.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "two" });
  await a.waitFor((x) => ideasOf(a, "webui-test-1").length >= 2);
  a.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "three" }); // the 3rd inside one (fixture) second
  await a.waitFor((x) => x.t === "error" && x.code === "limit");
  assert.equal(errOf(a)!.ref, "ideas:webui-test-1");
  // the settings limiter is a SECOND instance: 2 ideas writes never touched its budget
  for (let i = 0; i < 2; i++) {
    b.send({ t: "settings.put", key: "usageAlert", value: { on: true } });
  }
  await sleep(60);
  assert.equal(errCount(b), 0, "the settings puts passed: separate budget");
  // the file holds both adds and nothing from the refused third
  const r = f.ideas.read("webui-test-1")!;
  assert.equal(r.items.length, 2);
});

test("normalisation and ids: empty, lone surrogate, 4001 raw, invisible note, unknown id", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  // raw 4001 chars never parse: the bare ideas:<session> ref (the session IS valid)
  c.send(JSON.stringify({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "x".repeat(4001) }));
  await c.waitFor((x) => x.t === "error");
  assert.equal(errOf(c)!.code, "bad_request");
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  const badAdds = [
    { t: "ideas.add", session: "webui-test-1", kind: "idea", text: "   " }, // normalises to empty
    { t: "ideas.add", session: "webui-test-1", kind: "idea", text: "a\ud800b" }, // a lone surrogate
  ];
  for (const msg of badAdds) {
    const n = errCount(c);
    nextSec(f);
    c.send(msg);
    await c.waitFor(() => errCount(c) >= n + 1); // count-based: waitFor matches OLD frames
    assert.equal(errOf(c)!.code, "bad_request");
    assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  }
  const nPush = ideasOf(c, "webui-test-1").length;
  nextSec(f);
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "real one" });
  await c.waitFor(() => ideasOf(c, "webui-test-1").length >= nPush + 1);
  const id = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ id: string }> }).items[0]!.id;
  // a note of only invisible characters: bad_request
  const n1 = errCount(c);
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id, note: "\u200b\u200b" });
  await c.waitFor(() => errCount(c) >= n1 + 1);
  assert.equal(errOf(c)!.code, "bad_request");
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  // an unknown id
  const n2 = errCount(c);
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id: "ffffffff", status: "doing" });
  await c.waitFor(() => errCount(c) >= n2 + 1);
  assert.equal(errOf(c)!.code, "not_found");
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  // a whitespace-only note clears with ''
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id, note: "   " });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 3);
  const it = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ note?: string }> }).items[0]!;
  assert.equal(it.note, undefined, "whitespace-only cleared the note");
});

test("the caps: the 1001st add is full (prefilled file), Remove frees a slot; the add cap by hand; a 3 MiB file", async () => {
  const f = await start();
  const dir = ideasDir(f.dir);
  ensureIdeasDir(dir);
  // prefill 1000 add lines
  for (let i = 0; i < IDEA_ITEMS_MAX; i++) {
    assert.equal(appendIdeaLine(dir, "webui-test-1", addLine(i.toString(16).padStart(8, "0"), `item ${i}`), "add"), "ok");
  }
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  nextSec(f);
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "one too many" });
  await c.waitFor((x) => x.t === "error" && x.code === "full");
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  // after a Remove a web add works again
  nextSec(f);
  c.send({ t: "ideas.drop", session: "webui-test-1", id: "00000000" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  nextSec(f);
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "a freed slot" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 3);
  assert.equal((ideasOf(c, "webui-test-1").at(-1) as { items: unknown[] }).items.length, 1000);
  // the add cap by hand: an add is full, a status still works
  const f2 = await start();
  sessionsWith(f2, [s("cap-test", "running"), s("big", "running")]);
  const dir2 = ideasDir(f2.dir);
  ensureIdeasDir(dir2);
  const st = statusLine("aaaabbbb");
  appendIdeaLine(dir2, "cap-test", addLine("aaaabbbb"), "add");
  appendIdeaLine(dir2, "cap-test", st.repeat(Math.ceil((IDEAS_ADD_CAP + 1024) / st.length)), "other"); // ~1 MiB
  const c2 = await wsOpen(f2);
  c2.send({ t: "ideas.sub", session: "cap-test" });
  await c2.waitFor((x) => x.t === "ideas");
  c2.send({ t: "ideas.add", session: "cap-test", kind: "idea", text: "no room" });
  await c2.waitFor((x) => x.t === "error" && x.code === "full");
  nextSec(f2);
  c2.send({ t: "ideas.set", session: "cap-test", id: "aaaabbbb", status: "doing" });
  await c2.waitFor((x) => ideasOf(c2, "cap-test").length >= 2);
  // a hand-written 3 MiB file: too_large, no items, never blank, writes full, the socket lives
  const f3 = await start();
  sessionsWith(f3, [s("big", "running")]);
  const dir3 = ideasDir(f3.dir);
  ensureIdeasDir(dir3);
  appendIdeaLine(dir3, "big", addLine("aaaabbbb"), "add");
  writeFileSync(join(dir3, "big.jsonl"), st.repeat(Math.ceil((2 * 1024 * 1024 + 64 * 1024 + 1024) / st.length)));
  const c3 = await wsOpen(f3);
  c3.send({ t: "ideas.sub", session: "big" });
  await c3.waitFor((x) => x.t === "ideas");
  const push3 = ideasOf(c3, "big").at(-1) as { items: unknown[]; state: string };
  assert.equal(push3.state, "too_large");
  assert.deepEqual(push3.items, [], "never an empty OK list");
  c3.send({ t: "ideas.add", session: "big", kind: "idea", text: "no" });
  await c3.waitFor((x) => x.t === "error" && x.code === "full");
  // a hostile file never closed the connection: a normal session still answers
  c3.send({ t: "ideas.sub", session: "webui-test-1" });
  await c3.waitFor((x) => x.t === "ideas" && x.session === "webui-test-1");
});

test("a web write and an external appendIdeaLine both appear, each in ONE push", async () => {
  const storeHome = tmpHome();
  const own = mkStore(storeHome);
  const f = await start({ ideas: own.store });
  ensureIdeasDir(ideasDir(storeHome));
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "from the web" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  await sleep(60);
  assert.equal(ideasOf(c, "webui-test-1").length, 2, "the web write pushed once (poke, no poll repeat)");
  // the second writer: straight into the file (like the command)
  const id = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ id: string }> }).items[0]!.id;
  appendIdeaLine(ideasDir(storeHome), "webui-test-1", statusLine(id), "other");
  own.fire(); // the poll round
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 3);
  await sleep(60);
  assert.equal(ideasOf(c, "webui-test-1").length, 3, "the external write pushed once");
  const it = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ status: string }> }).items[0]!;
  assert.equal(it.status, "doing");
});

test("malformed ideas.set (none/two fields) -> the bare session ref; an invalid session -> the bare ideas ref", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(JSON.stringify({ t: "ideas.set", session: "webui-test-1", id: "aaaabbbb" })); // no field
  await c.waitFor((x) => x.t === "error" && x.ref === "ideas:webui-test-1");
  assert.equal(errOf(c)!.code, "bad_request");
  c.send(JSON.stringify({ t: "ideas.set", session: "webui-test-1", id: "aaaabbbb", status: "doing", text: "t" })); // two changes: refused
  await c.waitFor((x) => errCount(c) >= 2);
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  assert.equal(errOf(c)!.code, "bad_request");
  c.send(JSON.stringify({ t: "ideas.add", session: "../x", kind: "idea", text: "x" })); // an invalid session: the bare ref
  await c.waitFor((x) => errCount(c) >= 3);
  assert.equal(errOf(c)!.ref, "ideas");
  assert.equal(errOf(c)!.code, "bad_request");
});

test("audit: fixed fields only, never a text or a note (marker scan); the writes' shape", async () => {
  const f = await start();
  const marker = "IDEA-SECRET-4c9";
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  nextSec(f);
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: `keep ${marker} secret` });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  const id = (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ id: string }> }).items[0]!.id;
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id, status: "doing", note: `note ${marker}` });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 3);
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id, text: `edited ${marker}` });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 4);
  nextSec(f);
  c.send({ t: "ideas.set", session: "webui-test-1", id, note: "plain note" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 5);
  nextSec(f);
  c.send({ t: "ideas.drop", session: "webui-test-1", id });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 6);
  await sleep(80);
  // the marker appears ONLY in ideas pushes: never an audit line, never an error frame
  assert.ok(f.auditLines.some((l) => l.includes("idea_add")), "the audit has the idea events");
  for (const l of f.auditLines) assert.ok(!l.includes(marker), `no marker in the audit: ${l}`);
  for (const x of c.frames.filter((fr: Frame) => fr.t === "error")) assert.ok(!JSON.stringify(x).includes(marker), "no marker in an error frame");
  // the audit lines carry exactly the fixed fields
  const events = f.auditLines.filter((l) => l.includes("idea_")).map((l) => JSON.parse(l) as { event: string });
  assert.deepEqual(events.map((e) => e.event), ["idea_add", "idea_set", "idea_set", "idea_set", "idea_drop"]);
  const add = JSON.parse(f.auditLines.find((l) => l.includes("idea_add"))!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(add).sort(), ["browser", "event", "kind", "session"]);
  const setStatus = JSON.parse(f.auditLines.filter((l) => l.includes("idea_set"))[0]!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(setStatus).sort(), ["browser", "event", "session", "status"]);
  const setNote = JSON.parse(f.auditLines.filter((l) => l.includes("idea_set"))[1]!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(setNote).sort(), ["browser", "event", "session"], "a note change carries no status and never the note");
  const drop = JSON.parse(f.auditLines.find((l) => l.includes("idea_drop"))!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(drop).sort(), ["browser", "event", "session"]);
});

test("M2b: 200 subs inside one second on a 2 MiB list -> ONE fold and the sub budget refuses the flood", async () => {
  const home = tmpHome();
  const dir = ideasDir(home);
  ensureIdeasDir(dir);
  // a ~2 MiB list (over the fold cost that mattered)
  const st = line({ op: "status", id: "aaaabbbb", status: "doing" });
  appendIdeaLine(dir, "flood", addLine("aaaabbbb", "seed"), "add");
  appendIdeaLine(dir, "flood", st.repeat(Math.ceil((2 * 1024 * 1024) / st.length)), "other");
  let reads = 0;
  const store = createIdeasStore({
    home, now: () => 1_000_000, log: () => {},
    readIdeas: (d: string, s: string) => { reads++; return readIdeasReal(d, s); },
    setTimer: (fn: () => void) => { const id = nextTimer++; manualTimers.set(id, fn); return id; },
    clearTimer: (h: unknown) => { manualTimers.delete(h as number); },
  });
  const f = await start({ ideas: store });
  sessionsWith(f, [s("flood", "running")]);
  const c = await wsOpen(f);
  for (let i = 0; i < 200; i++) c.send({ t: "ideas.sub", session: "flood" });
  await sleep(150); // let them all land
  assert.ok(reads <= 1, `at most ONE fold for the flood (${reads})`);
  assert.ok(c.frames.some((x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "ideas:flood"), "the sub budget answered limit");
  assert.ok(ideasOf(c, "flood").length >= 1, "the first sub answered");
});

test("m5: a subscription ends when the session stops (the hub list drives the release)", async () => {
  const own = mkStore(tmpHome());
  const f = await start({ ideas: own.store });
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  assert.equal(own.pending(), 1, "the watcher's timer is armed");
  f.hubF.summaries[0]!.state = "stopped"; // the session stopped
  f.hubF.fireList();
  await sleep(80);
  assert.equal(own.pending(), 0, "the poll ended with the session");
});

// --- [lc85-e3] wire fields title, priority, task, archived -----------------------------------------------
test("lc85-e3 ws: add and set carry title/priority/task/archived; clears; old calls unchanged; bad refused", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "ideas.sub", session: "webui-test-1" });
  await c.waitFor((x) => x.t === "ideas");
  const latest = (): Array<{ id: string; text: string; status: string; title?: string; priority?: string; task?: string; archived?: boolean; note?: string }> =>
    (ideasOf(c, "webui-test-1").at(-1) as { items: Array<{ id: string; text: string; status: string; title?: string; priority?: string; task?: string; archived?: boolean; note?: string }> }).items;
  const step = async (msg: unknown): Promise<void> => {
    const n = ideasOf(c, "webui-test-1").length;
    nextSec(f);
    c.send(msg);
    await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= n + 1);
    await sleep(40);
    assert.equal(ideasOf(c, "webui-test-1").length, n + 1, `one push: ${JSON.stringify(msg)}`);
  };
  c.send({ t: "ideas.add", session: "webui-test-1", kind: "task", text: "Ship presets", title: "  Ship   presets  ", priority: "high", task: "lc85-e3" });
  await c.waitFor((x) => ideasOf(c, "webui-test-1").length >= 2);
  let it = latest()[0]!;
  assert.equal(it.title, "Ship presets", "normalised like the text");
  assert.equal(it.priority, "high");
  assert.equal(it.task, "lc85-e3");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, title: "New title" });
  assert.equal(latest()[0]!.title, "New title");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, priority: "low" });
  assert.equal(latest()[0]!.priority, "low");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, task: "lc85-e4" });
  assert.equal(latest()[0]!.task, "lc85-e4");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, archived: true });
  assert.equal(latest()[0]!.archived, true);
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, priority: "" });
  assert.equal("priority" in latest()[0]!, false, "empty clears priority");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, title: "" });
  assert.equal("title" in latest()[0]!, false, "empty clears title");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, task: "" });
  assert.equal("task" in latest()[0]!, false, "empty clears task");
  await step({ t: "ideas.set", session: "webui-test-1", id: it.id, archived: false });
  assert.equal("archived" in latest()[0]!, false, "false unarchives");
  // old call unchanged (no new fields in the push)
  await step({ t: "ideas.add", session: "webui-test-1", kind: "idea", text: "old call" });
  const old = latest()[0]!;
  assert.deepEqual(Object.keys(old).sort(), ["by", "createdAt", "id", "kind", "status", "text", "updatedAt"], "old items carry no new keys");
  // refusals: bad_request with ideas:<session>, nothing written, no audit line
  const errs = errCount(c);
  const auditBefore = f.auditLines.filter((l) => l.includes("idea_add") || l.includes("idea_set")).length;
  for (const msg of [
    { t: "ideas.add", session: "webui-test-1", kind: "idea", text: "x", title: "   " },
    { t: "ideas.add", session: "webui-test-1", kind: "idea", text: "x", priority: "high", task: "bad id" },
    { t: "ideas.set", session: "webui-test-1", id: old.id, title: "   " },
    { t: "ideas.set", session: "webui-test-1", id: old.id, task: "-x" },
  ]) {
    nextSec(f);
    c.send(msg);
    await sleep(40);
  }
  assert.equal(errCount(c), errs + 4, "four bad_requests");
  assert.equal(errOf(c)!.ref, "ideas:webui-test-1");
  assert.equal(errOf(c)!.code, "bad_request");
  assert.equal(f.auditLines.filter((l) => l.includes("idea_add") || l.includes("idea_set")).length, auditBefore, "bad values never audited");
});
