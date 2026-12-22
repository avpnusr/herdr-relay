// The activity ws surface (activity feed spec, T4 + A1): activity.sub answers a head at
// once and keeps ONE listener per connection (a re-sub replaces it, the kill path removes
// it); activity.list answers from memory under a 4/s window; there is NO write message - no
// client message can ever cause an append.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { cookieOf, login, req, start, until, wsOpen, wsReject, type Client, type F, type Frame } from "./http-fixture.ts";
import { validActivityEvent, type ActivityEvent } from "../shared/activity.ts";
import type { ActivityStore } from "./activitystore.ts";

const isHead = (x: Frame) => x.t === "activity.head";
const sub = async (f: F): Promise<Client> => {
  const c = await wsOpen(f);
  c.send({ t: "activity.sub" });
  await c.waitFor(isHead, "the head after activity.sub");
  return c;
};
const list = (c: Client): Promise<Frame> => {
  c.send({ t: "activity.list" });
  return c.waitFor((x: Frame) => x.t === "activity" || (x.t === "error" && x.ref === "activity"), "the activity answer");
};

test("activity.sub answers a head at once (newest 0 fresh); after a record every subscribed connection gets the new head and nothing else", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  assert.deepEqual(a.frames.find(isHead), { t: "activity.head", newest: 0 });
  const aAfter = a.frames.length;
  const bAfter = b.frames.length;
  const seq = f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  assert.equal(seq, 1);
  await until(() => a.frames.filter(isHead).length >= 2 && b.frames.filter(isHead).length >= 2, "both sockets got the head");
  assert.deepEqual(a.frames.filter((x) => x.t === "activity.head").at(-1), { t: "activity.head", newest: 1 });
  assert.deepEqual(a.frames.slice(aAfter).filter((x) => !isHead(x)), [], "no event body rides the head");
  assert.deepEqual(b.frames.slice(bAfter).filter((x) => !isHead(x)), []);
  // an UNSUBSCRIBED socket gets nothing
  const c = await wsOpen(f);
  await new Promise((r) => setTimeout(r, 150));
  f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.filter(isHead).length, 0, "no sub, no head");
  // a re-sub replaces the listener: still exactly one head per record
  const a2 = await sub(f);
  f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  await until(() => a.frames.filter(isHead).length >= 4, "the original socket still gets heads");
  assert.equal(a2.frames.filter(isHead).length >= 2, true);
});

test("listener cleanup: both kill paths remove the head listener", async () => {
  let added = 0;
  let removed = 0;
  const live = new Set<(n: number) => void>();
  const fake: ActivityStore = {
    append: () => undefined,
    snapshot: () => ({ events: [], newest: 0 }),
    clear: () => "ok", // [lc48]
    onEvent: (cb) => { live.add(cb); added++; return () => { live.delete(cb); removed++; }; },
  };
  // close path: both sockets closed -> 2 added, 2 removed
  const f = await start({ activity: fake });
  const a = await sub(f);
  const b = await sub(f);
  assert.equal(added, 2);
  a.ws.close();
  b.ws.close();
  await until(() => removed === 2, "both listeners removed on close");
  assert.equal(live.size, 0);
  // the logout-all kill path
  const f2 = await start({ activity: fake });
  const c = await sub(f2);
  assert.equal(added, 3);
  const cookie = cookieOf(await login(f2));
  await req(f2, "POST", "/api/logout-all", { cookie });
  await until(() => removed === 3, "the kill path removes the listener too");
  assert.equal(live.size, 0);
});

test("activity.list answers from memory: 250 events -> 200 ascending, newest 250, valid events, file deletion changes nothing", async () => {
  const f = await start();
  const c = await sub(f);
  for (let i = 0; i < 250; i++) {
    const seq = f.record({ kind: "usage", outcome: "pushed", window: "claude5h", pct: 90 });
    assert.equal(seq, i + 1);
  }
  const r = await list(c);
  assert.equal(r.t, "activity");
  assert.equal(r.newest, 250);
  assert.equal(r.events.length, 200, "the last ACTIVITY_LIST events");
  const events = r.events as ActivityEvent[];
  assert.deepEqual(events.map((e) => e.seq).slice(0, 3), [51, 52, 53], "ascending, the oldest dropped");
  assert.equal(events[events.length - 1]!.seq, 250);
  assert.ok(events.every((e) => validActivityEvent(e) !== undefined), "every event passes the shared normaliser");
  // memory only: delete the log file, the answer is unchanged
  const logFile = join(f.dir, ".local", "share", "herdr-webui", "activity", "events.jsonl");
  assert.ok(existsSync(logFile));
  unlinkSync(logFile);
  const again = await list(c);
  assert.equal((again.events as ActivityEvent[]).length, 200);
  assert.equal(again.newest, 250);
  rmSync(join(f.dir, ".local", "share", "herdr-webui", "activity"), { recursive: true, force: true });
});

test("the list limiter: 5 lists in one second -> 4 answers and ONE limit error; the next second is answered", async () => {
  const f = await start();
  const c = await sub(f);
  let answers = 0;
  let limits = 0;
  for (let i = 0; i < 5; i++) {
    c.send({ t: "activity.list" });
    await until(() => {
      const a = c.frames.filter((x: Frame) => x.t === "activity").length;
      const l = c.frames.filter((x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "activity").length;
      if (a > answers) { answers = a; return true; }
      if (l > limits) { limits = l; return true; }
      return false;
    }, `answer ${i}`);
  }
  assert.equal(answers, 4, "four lists answered");
  assert.equal(limits, 1, "the fifth refused with ONE limit error");
  f.clock.t += 1001;
  const r = await list(c);
  assert.equal(r.t, "activity", "the next second is answered");
});

test("malformed activity messages: bad_request with ref activity, the socket stays open, and NO client message ever records", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const before = f.activity.snapshot().newest;
  c.send('{"t":"activity.list","x":1}');
  await c.waitFor((x: Frame) => x.t === "error" && x.code === "bad_request" && x.ref === "activity", "the first refusal");
  c.send('{"t":"activity.add"}');
  await c.waitFor((x: Frame) => c.frames.filter((y: Frame) => y.t === "error" && y.ref === "activity").length >= 2, "the second refusal");
  c.send('{"t":"activity.sub","x":1}');
  await c.waitFor((x: Frame) => c.frames.filter((y: Frame) => y.t === "error" && y.ref === "activity").length >= 3, "the third refusal");
  assert.equal(f.activity.snapshot().newest, before, "no client message ever caused an append");
  // the socket stays open: a valid message still works
  c.send({ t: "activity.sub" });
  await c.waitFor(isHead, "the socket is still usable");
});

test("GUARD: an anonymous upgrade is refused as today and can never receive a head", async () => {
  const f = await start();
  const r = await wsReject(f, { cookie: undefined }); // a valid Origin, no cookie: the session refusal
  assert.equal(r.status, 401);
});

test("a re-sub replaces the listener: 3 subs on one connection -> added 3, removed 2, ONE live listener, 3 heads", async () => {
  let added = 0;
  let removed = 0;
  const live = new Set<(n: number) => void>();
  const fake: ActivityStore = {
    append: () => undefined,
    snapshot: () => ({ events: [], newest: 0 }),
    clear: () => "ok", // [lc48]
    onEvent: (cb) => { live.add(cb); added++; return () => { live.delete(cb); removed++; }; },
  };
  const f = await start({ activity: fake });
  const c = await wsOpen(f);
  for (let i = 0; i < 3; i++) {
    c.send({ t: "activity.sub" });
    await until(() => c.frames.filter(isHead).length === i + 1, `head ${i + 1}`);
  }
  assert.equal(added, 3, "one listener per sub");
  assert.equal(removed, 2, "each re-sub removed the previous one (the headUnsub?.() line)");
  assert.equal(live.size, 1, "exactly ONE live listener");
  assert.equal(c.frames.filter(isHead).length, 3, "every sub answered with a head");
  c.ws.close();
  await until(() => removed === 3, "the close removed the last listener");
  assert.equal(live.size, 0);
});

test("the cookie session expiring removes the head listener (the stillValid kill path)", async () => {
  let removed = 0;
  const live = new Set<(n: number) => void>();
  const fake: ActivityStore = {
    append: () => undefined,
    snapshot: () => ({ events: [], newest: 0 }),
    clear: () => "ok", // [lc48]
    onEvent: (cb) => { live.add(cb); return () => { live.delete(cb); removed++; }; },
  };
  const f = await start({ activity: fake, limits: { stillValidMs: 20 } });
  const cookie = cookieOf(await login(f));
  const c = await wsOpen(f, { cookie });
  c.send({ t: "activity.sub" });
  await c.waitFor(isHead, "the head after activity.sub");
  f.clock.t += 31 * 24 * 3600_000; // past the 30 day session TTL (the fixture clock drives the session store)
  await until(() => removed === 1, "the expiry kill removed the listener");
  assert.equal(live.size, 0);
  assert.equal(await c.closed, 1008);
});

// --- [lc48] activity.clear: the ONE write message of the feed --------------------------------

test("lc48 activity.clear empties the log for every connection: each sub gets a head newest 0, and the numbering restarts at 1", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  await until(() => a.frames.filter(isHead).length >= 3 && b.frames.filter(isHead).length >= 3, "both saw the two records");
  const heads = (c: Client): number[] => c.frames.filter((x: Frame) => isHead(x)).map((x: any) => x.newest);
  a.send({ t: "activity.clear" });
  // a NEW head (4th) whose value is 0: the stale initial head of newness 0 must not satisfy this
  await until(() => { const hs = heads(a); return hs.length >= 4 && hs[hs.length - 1] === 0; }, "the clear head reached the clearer");
  await until(() => { const hs = heads(b); return hs.length >= 4 && hs[hs.length - 1] === 0; }, "the clear head reached the OTHER connection");
  const l = await list(a);
  assert.equal((l as any).newest, 0, "the log answers empty after the clear");
  assert.deepEqual((l as any).events, []);
  assert.equal(f.auditLines.filter((x) => x.includes('"activity_cleared"')).length, 1, "exactly one audit line");
  // a later event starts at 1 (the clients' cursors went to 0 on the head 0: one new event must count as one) and is broadcast again
  assert.equal(f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" }), 1);
  await until(() => a.frames.filter((x: Frame) => isHead(x) && (x as any).newest === 1).length >= 2, "the new event is broadcast"); // 2: the first head 1 was the first record
  // a second clear of the (now one-entry) log works; a clear of an EMPTY log writes no audit line
  a.send({ t: "activity.clear" });
  await until(() => heads(a).at(-1) === 0, "cleared again");
  const n = f.auditLines.filter((x) => x.includes('"activity_cleared"')).length;
  a.send({ t: "activity.clear" });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(f.auditLines.filter((x) => x.includes('"activity_cleared"')).length, n, "clearing an empty log is a silent no-op");
});

test("lc48 activity.clear shares the activity.list 4/s window: 4 lists + 1 clear in one second -> limit", async () => {
  const f = await start();
  const c = await sub(f);
  f.record({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" }); // an EMPTY log would make the clear a silent no-op
  await until(() => c.frames.filter((x: Frame) => isHead(x)).length >= 2, "the record's head");
  for (let i = 0; i < 4; i++) assert.equal((await list(c)).t, "activity", `list ${i + 1} answered`);
  c.send({ t: "activity.clear" });
  const r = await c.waitFor((x: Frame) => x.t === "error", "the clear answer");
  assert.deepEqual(r, { t: "error", code: "limit", ref: "activity" }, "the shared window refuses the 5th ask");
  assert.equal(c.frames.filter((x: Frame) => x.t === "error").length, 1, "one limit error for the whole window");
  // the window resets: the fixture's clock leaves the second, the clear goes through
  f.clock.t += 1000;
  c.send({ t: "activity.clear" });
  await until(() => c.frames.filter((x: Frame) => isHead(x)).at(-1)?.newest === 0, "the clear went through after the window (the last head is 0)");
});

test("lc48 a failed clear answers the failed error and is not audited", async () => {
  let cleared = 0;
  const live = new Set<(n: number) => void>();
  const fake: ActivityStore = {
    append: () => undefined,
    snapshot: () => ({ events: [], newest: 0 }),
    clear: () => { cleared++; return "failed"; },
    onEvent: (cb) => { live.add(cb); return () => { live.delete(cb); }; },
  };
  const f = await start({ activity: fake });
  const c = await sub(f);
  c.send({ t: "activity.clear" });
  const r = await c.waitFor((x: Frame) => x.t === "error", "the failed answer");
  assert.deepEqual(r, { t: "error", code: "failed", ref: "activity.clear" });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(cleared, 1, "the store was asked exactly once");
  assert.equal(f.auditLines.filter((x) => x.includes("activity_cleared")).length, 0, "a failed clear is not audited");
});
