// lc64 F2c: threadservice unit tests (fake ThreadReader, injected clock).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createThreadService } from "./threadservice.ts";
import { THREAD_ANSWER_MAX, THREAD_ENTRIES, THREAD_TAIL_BYTES, type ThreadEntry } from "../shared/teamfeed.ts";
import type { TailResult, ThreadReader } from "./conversation.ts";

const TS = "2026-12-19T10:00:00.000Z";
const msgLine = (text: string) => JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: [{ type: "text", text }] } });

type TailCall = { path: string; root: string; bytes: number; prevKey?: string };
const fakeReader = (respond?: (c: TailCall) => TailResult | Promise<TailResult>) => {
  const r = {
    calls: [] as TailCall[],
    hold: undefined as Promise<void> | undefined,
    respond: respond ?? ((c: TailCall): TailResult => ({ ok: true, lines: [msgLine(c.path)], cut: false, key: "K1" })),
    async tail(path: string, root: string, bytes: number, prevKey?: string): Promise<TailResult> {
      const call: TailCall = { path, root, bytes, ...(prevKey !== undefined ? { prevKey } : {}) };
      r.calls.push(call);
      if (r.hold !== undefined) await r.hold;
      return r.respond(call);
    },
    async readFrom(): Promise<{ ok: false }> { return { ok: false }; },
  };
  return r;
};
const svcOf = (r: ReturnType<typeof fakeReader>, clock = { t: 1_000_000 }) =>
  createThreadService({ reader: r as unknown as ThreadReader, root: "/r", now: () => clock.t });

test("newest 60 entries kept in order; more true when earlier entries dropped", async () => {
  const lines = Array.from({ length: 80 }, (_, i) => msgLine(`m${i}`));
  const r = fakeReader(() => ({ ok: true, lines, cut: false, key: "K1" }));
  const clock = { t: 1_000_000 };
  const svc = svcOf(r, clock);
  const res = await svc.get("/p");
  assert.ok(res.ok);
  assert.equal(res.entries.length, THREAD_ENTRIES);
  const first = res.entries[0]!;
  const lastEntry = res.entries.at(-1)!;
  assert.equal(first.k === "you" ? first.text : undefined, "m20");
  assert.equal(lastEntry.k === "you" ? lastEntry.text : undefined, "m79");
  assert.equal(res.more, true);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0]!.root, "/r");
  assert.equal(r.calls[0]!.bytes, THREAD_TAIL_BYTES);
});

test("cut:true from the reader gives more:true", async () => {
  const r = fakeReader(() => ({ ok: true, lines: [msgLine("only")], cut: true, key: "K1" }));
  const res = await svcOf(r).get("/p");
  assert.ok(res.ok);
  assert.deepEqual(res.entries.map((e) => (e.k === "you" ? e.text : "")), ["only"]);
  assert.equal(res.more, true);
});

test("byte cap drops the OLDEST kept entries until the JSON+overhead fits THREAD_ANSWER_MAX", async () => {
  // 20 lines of 20 000 chars each (parse caps each entry at 4000): still within the cap
  const r20 = fakeReader(() => ({
    ok: true, cut: false, key: "K20",
    lines: Array.from({ length: 20 }, (_, i) => msgLine(`${String(i).padStart(2, "0")}${"a".repeat(19998)}`)),
  }));
  const res20 = await svcOf(r20).get("/p20");
  assert.ok(res20.ok);
  assert.ok(Buffer.byteLength(JSON.stringify(res20)) <= THREAD_ANSWER_MAX + 1024, "frame JSON within the cap + overhead");
  assert.ok(res20.entries.some((e) => e.k === "you" && e.text.startsWith("19")), "newest present");

  // 60 max-size entries exceed the byte cap -> oldest dropped, newest present, total <= cap
  const r60 = fakeReader(() => ({
    ok: true, cut: false, key: "K60",
    lines: Array.from({ length: 60 }, (_, i) => msgLine(`${String(i).padStart(2, "0")}${"b".repeat(3998)}`)),
  }));
  const res60 = await svcOf(r60).get("/p60");
  assert.ok(res60.ok);
  const total = res60.entries.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)) + 200, 0);
  assert.ok(total <= THREAD_ANSWER_MAX, `kept JSON+overhead ${total} <= ${THREAD_ANSWER_MAX}`);
  assert.ok(res60.entries.length < 60, "some oldest entries were dropped");
  assert.ok(res60.entries.some((e) => e.k === "you" && e.text.startsWith("59")), "newest present");
  assert.equal(res60.more, true);
});

test("version is stable for the same key and different for another key", async () => {
  const rA = fakeReader(() => ({ ok: true, lines: [msgLine("a")], cut: false, key: "SAME" }));
  const rB = fakeReader(() => ({ ok: true, lines: [msgLine("b")], cut: false, key: "OTHER" }));
  const a1 = await svcOf(rA).get("/a");
  const a2 = await svcOf(rA).get("/b");
  const b1 = await svcOf(rB).get("/c");
  assert.ok(a1.ok && a2.ok && b1.ok);
  assert.match(a1.version, /^[0-9a-f]{32}$/);
  assert.equal(a1.version, a2.version, "same key -> same version");
  assert.notEqual(a1.version, b1.version, "different key -> different version");
});

test("peek returns a fresh cached result; a second get within the window makes no reader call", async () => {
  const r = fakeReader((c) => ({ ok: true, lines: [msgLine(c.path)], cut: false, key: "K1" }));
  const clock = { t: 1_000_000 };
  const svc = svcOf(r, clock);
  assert.equal(svc.peek("/p"), undefined);
  const first = await svc.get("/p");
  assert.ok(first.ok);
  assert.deepEqual(svc.peek("/p"), first);
  assert.equal(svc.peek("/p") === first, true, "peek returns the cached result");
  const second = await svc.get("/p");
  assert.deepEqual(second, first);
  assert.equal(r.calls.length, 1, "fresh cache hit -> one reader call total");
});

test("after 1 s peek is undefined and get calls tail with prevKey; unchanged refreshes at and returns the cached result", async () => {
  const clock = { t: 1_000_000 };
  let calls = 0;
  const r = fakeReader((c) => {
    calls++;
    if (calls === 1) return { ok: true, lines: [msgLine("orig")], cut: false, key: "K1" };
    return { ok: true, unchanged: true, key: "K1" };
  });
  const svc = svcOf(r, clock);
  const first = await svc.get("/p");
  assert.ok(first.ok);
  clock.t += 1001;
  assert.equal(svc.peek("/p"), undefined, "expired cache entry not peeked");
  const second = await svc.get("/p");
  assert.ok(second.ok);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[1]!.prevKey, "K1");
  assert.deepEqual(second, first);
  assert.deepEqual(svc.peek("/p"), first, "at refreshed -> peek hits again");
});

test("two concurrent get on one path share ONE in-flight promise and ONE reader call", async () => {
  const r = fakeReader((c) => ({ ok: true, lines: [msgLine(c.path)], cut: false, key: "K1" }));
  let release!: () => void;
  r.hold = new Promise<void>((res) => { release = res; });
  const svc = svcOf(r);
  const p1 = svc.get("/p");
  const p2 = svc.get("/p");
  assert.equal(p1, p2, "same promise while in flight");
  assert.equal(r.calls.length, 1);
  release();
  const [a, b] = await Promise.all([p1, p2]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a, b);
  assert.equal(r.calls.length, 1);
});

test("in-flight entry is removed after ok:false and after a throw; a later get calls the reader again", async () => {
  let calls = 0;
  const r = fakeReader(() => {
    calls++;
    if (calls === 1) return { ok: false };
    if (calls === 2) throw new Error("boom");
    return { ok: true, lines: [msgLine("ok")], cut: false, key: "K1" };
  });
  const svc = svcOf(r);
  assert.deepEqual(await svc.get("/p"), { ok: false });
  assert.deepEqual(await svc.get("/p"), { ok: false }, "reader throw resolves {ok:false}, never rejects");
  const ok = await svc.get("/p");
  assert.ok(ok.ok);
  assert.equal(r.calls.length, 3, "the in-flight entry was cleared after each failure");
});

test("a failed read drops a stale cache entry", async () => {
  const clock = { t: 1_000_000 };
  let calls = 0;
  const r = fakeReader(() => {
    calls++;
    if (calls === 1) return { ok: true, lines: [msgLine("one")], cut: false, key: "K1" };
    return { ok: false };
  });
  const svc = svcOf(r, clock);
  assert.ok((await svc.get("/p")).ok);
  clock.t += 1001;
  assert.deepEqual(await svc.get("/p"), { ok: false });
  assert.equal(svc.peek("/p"), undefined, "the old cache entry is gone");
});

test("LRU keeps at most 16 cached paths (oldest evicted)", async () => {
  const r = fakeReader((c) => ({ ok: true, lines: [msgLine(c.path)], cut: false, key: `K:${c.path}` }));
  const svc = svcOf(r);
  for (let i = 0; i < 17; i++) assert.ok((await svc.get(`/p${i}`)).ok);
  assert.equal(svc.peek("/p0"), undefined, "oldest evicted");
  assert.ok(svc.peek("/p1") !== undefined);
  assert.ok(svc.peek("/p16") !== undefined);
});
