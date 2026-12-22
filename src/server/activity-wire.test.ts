// lc65 A3b2: team.activity ws case with a FAKE ActivityService (shape, same, cooldown, refusals, no audit).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { start, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { activityFrame, type ActivityItem } from "../shared/teamactivity.ts";
import type { ActivityResult, ActivityService } from "./activityservice.ts";

const base = realpathSync(tmpDir("activity-wire-"));
const root = join(base, "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const S = "webui-test-1";
const NOW = 1_700_000_000_000;
const item: ActivityItem = {
  pane: "w1:p1", at: NOW - 1000, recent: Array(12).fill(0), hourly: Array(24).fill(0),
  counts: { tools: 1, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 },
  last: { at: NOW - 1000, summary: "Read once" },
};
const RESULT: ActivityResult = { items: [item], version: "abc123" };
const reader = () => createConversationReader({ home: base });
const fake = (over: Partial<ActivityService> = {}): ActivityService => ({
  peek: over.peek ?? (() => undefined),
  get: over.get ?? (async () => RESULT),
});
const req = (c: Client, session = S, over: Record<string, unknown> = {}): void =>
  c.send({ t: "team.activity", session, ...over });

test("full answer via activityFrame (closed keys), same on equal version, no audit/log line", async () => {
  const calls: string[] = [];
  const svc = fake({ get: async (s) => { calls.push(s); return RESULT; } });
  const f = await start({ conversation: { reader: reader(), root, activity: svc } });
  const c = await wsOpen(f);
  const auditBefore = f.auditLines.length;
  req(c);
  const fr = await c.waitFor((x) => x.t === "team.activity", "activity answer");
  assert.deepEqual(fr, activityFrame(S, { items: RESULT.items, version: RESULT.version }));
  assert.deepEqual(Object.keys(fr).sort(), ["items", "session", "t", "version"]);
  assert.equal("same" in fr, false);
  assert.equal(calls[0], S);
  f.clock.t += 2500;
  req(c, S, { version: RESULT.version });
  const same = await c.waitFor((x) => x.t === "team.activity" && x.same === true, "same frame");
  assert.deepEqual(same, activityFrame(S, { same: true, version: RESULT.version }));
  assert.equal("items" in same, false);
  assert.equal(f.auditLines.length, auditBefore, "no audit line written");
});

test("peek hit answers without get; cooldown limit ref teamactivity:<s>; answer again after cooldown", async () => {
  const svc = fake({ peek: () => RESULT, get: async () => { throw new Error("get must not run on peek hit"); } });
  const f = await start({ conversation: { reader: reader(), root, activity: svc } });
  const c = await wsOpen(f);
  req(c);
  const fr = await c.waitFor((x) => x.t === "team.activity", "peek answer");
  assert.deepEqual(fr, activityFrame(S, { items: RESULT.items, version: RESULT.version }));
  req(c, S, { version: RESULT.version });
  const err = await c.waitFor((x) => x.t === "error" && x.code === "limit", "cooldown limit");
  assert.equal(err.ref, `teamactivity:${S}`);
  f.clock.t += 2001;
  req(c, S, { version: RESULT.version });
  const same = await c.waitFor((x) => x.t === "team.activity" && x.same === true, "same after cooldown");
  assert.deepEqual(same, activityFrame(S, { same: true, version: RESULT.version }));
});

test("no_conversation for missing service and for an undefined service answer", async () => {
  const f1 = await start({ conversation: { reader: reader(), root } });
  const c1 = await wsOpen(f1);
  req(c1);
  const e1 = await c1.waitFor((x) => x.t === "error" && x.code === "no_conversation", "no service");
  assert.equal(e1.ref, `teamactivity:${S}`);
  const f2 = await start({ conversation: { reader: reader(), root, activity: fake({ get: async () => undefined }) } });
  const c2 = await wsOpen(f2);
  req(c2);
  const e2 = await c2.waitFor((x) => x.t === "error" && x.code === "no_conversation", "undefined answer");
  assert.equal(e2.ref, `teamactivity:${S}`);
});

test("malformed team.activity -> bad_request ref teamactivity; team.activityx stays bare", async () => {
  const f = await start({ conversation: { reader: reader(), root, activity: fake() } });
  const c = await wsOpen(f);
  const auditBefore = f.auditLines.length;
  c.send(JSON.stringify({ t: "team.activity" })); // missing session
  const e1 = await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && x.ref === "teamactivity", "activity ref");
  assert.equal(e1.ref, "teamactivity");
  c.send(JSON.stringify({ t: "team.activityx", session: S }));
  const e2 = await c.waitFor((x) => x.t === "error" && x.code === "bad_request" && !("ref" in x), "bare ref");
  assert.equal("ref" in e2, false);
  assert.equal(f.auditLines.length, auditBefore, "malformed requests write no audit line");
});
