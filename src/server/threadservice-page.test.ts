// lc74: threadservice.page (older messages) with a fake reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createThreadService } from "./threadservice.ts";
import { THREAD_ANSWER_MAX, THREAD_ENTRIES, THREAD_PAGE_TAIL_BYTES, type ThreadEntry } from "../shared/teamfeed.ts";
import type { TailResult, ThreadReader } from "./conversation.ts";

const msgLine = (at: number, text: string) =>
  JSON.stringify({ type: "message", timestamp: String(at), message: { role: "user", content: [{ type: "text", text }] } });
const lines = (at: number, ...texts: string[]) => texts.map((t) => msgLine(at, t));

type TailCall = { path: string; root: string; bytes: number; prevKey?: string };
const fakeReader = (respond: (c: TailCall) => TailResult | Promise<TailResult>) => {
  const r = {
    calls: [] as TailCall[],
    respond,
    async tail(path: string, root: string, bytes: number, prevKey?: string): Promise<TailResult> {
      const call: TailCall = { path, root, bytes, ...(prevKey !== undefined ? { prevKey } : {}) };
      r.calls.push(call);
      return r.respond(call);
    },
    async readFrom(): Promise<{ ok: false }> { return { ok: false }; },
  };
  return r;
};
const svcOf = (r: ReturnType<typeof fakeReader>) =>
  createThreadService({ reader: r as unknown as ThreadReader, root: "/r", now: () => 1_000_000 });
const texts = (entries: readonly ThreadEntry[]) => entries.map((e) => (e.k === "you" ? e.text : ""));

test("page ends exactly before the held entries when at repeats (3 entries at one at, skip 2 -> the first of them is last)", async () => {
  const ls = [...lines(1000, "old1", "old2"), ...lines(2000, "x1", "x2", "x3"), ...lines(3000, "new")];
  const r = fakeReader(() => ({ ok: true, lines: ls, cut: false, key: "K1" }));
  const svc = svcOf(r);
  const res = await svc.page("/p", 2000, 2);
  assert.ok(res.ok);
  assert.deepEqual(texts(res.entries), ["old1", "old2", "x1"]);
  assert.equal(res.more, false);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0]!.bytes, THREAD_PAGE_TAIL_BYTES);
  assert.equal(r.calls[0]!.root, "/r");
  assert.equal(r.calls[0]!.prevKey, undefined, "no cache key: page always reads");
  const res1 = await svc.page("/p", 2000, 1);
  assert.ok(res1.ok);
  assert.deepEqual(texts(res1.entries), ["old1", "old2", "x1", "x2"]);
  assert.equal(r.calls.length, 2, "no cache: every page reads the tail");
});

test("before not found -> empty, more false; end <= 0 -> empty, more false", async () => {
  const ls = [...lines(1000, "a1", "a2"), ...lines(2000, "b1")];
  const r = fakeReader(() => ({ ok: true, lines: ls, cut: false, key: "K1" }));
  const svc = svcOf(r);
  assert.deepEqual(await svc.page("/p", 9999, 1), { ok: true, entries: [], more: false });
  assert.deepEqual(await svc.page("/p", 1000, 3), { ok: true, entries: [], more: false }, "the 2 entries at 1000 minus skip 3 -> end <= 0");
  assert.deepEqual(await svc.page("/p", 1000, 1).then((x) => (x.ok ? texts(x.entries) : [])), ["a1"], "last index with at 1000 is the second one");
});

test("more false when the whole history fits; more true when earlier entries exist; cut:true -> more true", async () => {
  const seq = Array.from({ length: 80 }, (_, i) => msgLine(i + 1, `m${i + 1}`));
  const r80 = fakeReader(() => ({ ok: true, lines: seq, cut: false, key: "K80" }));
  const res = await svcOf(r80).page("/p", 80, 1);
  assert.ok(res.ok);
  assert.equal(res.entries.length, THREAD_ENTRIES);
  assert.equal(texts(res.entries)[0], "m20");
  assert.equal(texts(res.entries).at(-1), "m79");
  assert.equal(res.more, true, "earlier entries exist before the 60 kept");

  const small = [...lines(1, "a"), ...lines(2, "b"), ...lines(3, "c")];
  const r3 = fakeReader(() => ({ ok: true, lines: small, cut: false, key: "K3" }));
  const fit = await svcOf(r3).page("/p", 3, 1);
  assert.ok(fit.ok);
  assert.deepEqual(texts(fit.entries), ["a", "b"]);
  assert.equal(fit.more, false);

  const cut = await svcOf(fakeReader(() => ({ ok: true, lines: small, cut: true, key: "K3" }))).page("/p", 3, 1);
  assert.ok(cut.ok);
  assert.equal(cut.more, true);
});

test("byte cap drops the OLDEST kept entries until the answer fits, and more is true", async () => {
  const big = Array.from({ length: 60 }, (_, i) => msgLine(i + 1, `${String(i + 1).padStart(2, "0")}${"b".repeat(3998)}`));
  const r = fakeReader(() => ({ ok: true, lines: big, cut: false, key: "KB" }));
  const res = await svcOf(r).page("/p", 60, 1);
  assert.ok(res.ok);
  const total = res.entries.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)) + 200, 0);
  assert.ok(total <= THREAD_ANSWER_MAX, `kept JSON+overhead ${total} <= ${THREAD_ANSWER_MAX}`);
  assert.ok(res.entries.length < 59, "some oldest entries were dropped");
  assert.ok(texts(res.entries).at(-1)!.startsWith("59"), "the newest kept entry is the last one before `before`");
  assert.equal(res.more, true);
});

test("failed or unchanged read and reader throw -> {ok:false}, never rejects", async () => {
  const bad = svcOf(fakeReader(() => ({ ok: false })));
  assert.deepEqual(await bad.page("/p", 1, 1), { ok: false });
  const unchanged = svcOf(fakeReader(() => ({ ok: true, unchanged: true, key: "K1" })));
  assert.deepEqual(await unchanged.page("/p", 1, 1), { ok: false });
  const thrown = svcOf(fakeReader(() => { throw new Error("boom"); }));
  assert.deepEqual(await thrown.page("/p", 1, 1), { ok: false });
});
