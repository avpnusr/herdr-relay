import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecisionAlerts, DECISION_SILENT_MS, type DecisionAlert, type DecisionCandidates } from "./decisionalerts.ts";
import { COOLDOWN_MS } from "./notify.ts";
import type { QuietReason } from "../shared/quiet.ts";

const T0 = 1_000_000;

function makeEnv(o: { ask?: boolean; result?: boolean; quiet?: () => QuietReason | undefined; watch?: (s: string) => boolean } = {}) {
  let now = T0;
  let ask = o.ask ?? true;
  let result = o.result ?? true;
  let budgetOk = true;
  let budgetTakes = 0;
  const delivered: DecisionAlert[] = [];
  const pushed: { session: string; askedAt: number }[] = [];
  const fresh = new Set<string>();
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask, result } }) },
    quietReason: o.quiet ?? (() => undefined),
    budget: { take: () => { budgetTakes += 1; return budgetOk; } },
    views: { fresh: (s, t) => fresh.has(`${s}|${t}`) },
    deliver: (a) => { delivered.push(a); },
    questionPushed: (session, askedAt) => { pushed.push({ session, askedAt }); },
    now: () => now,
    ...(o.watch !== undefined ? { watch: o.watch } : {}),
  });
  return {
    alerts, delivered, pushed,
    setNow: (t: number) => { now = t; },
    setAsk: (v: boolean) => { ask = v; },
    setResult: (v: boolean) => { result = v; },
    setBudget: (v: boolean) => { budgetOk = v; },
    setFresh: (session: string, tab: string, v: boolean) => { if (v) fresh.add(`${session}|${tab}`); else fresh.delete(`${session}|${tab}`); },
    budgetTakes: () => budgetTakes,
  };
}

const q = (o: { id?: string; task?: string; text?: string; at?: number } = {}) => ({
  id: o.id ?? "aaaa1111", ...(o.task !== undefined ? { task: o.task } : { task: "w11111111" }), text: o.text ?? "Ship it?", at: o.at ?? T0,
});
const r = (o: { root?: string; assignment?: string; at?: number } = {}) => ({
  root: o.root ?? "raaaa111", assignment: o.assignment ?? "aaaa1111", at: o.at ?? T0,
});
const cand = (questions: DecisionCandidates["questions"], results: DecisionCandidates["results"] = [], leadTab?: string): DecisionCandidates =>
  ({ questions, results, ...(leadTab !== undefined ? { leadTab } : {}) });

test("[lc113-a2] key of a question: task + text, so re-asking the same open question does not buzz again", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([q({ id: "aaaa1111" })]));
  assert.deepEqual(e.delivered, [{ kind: "asked", session: "shop" }]);
  e.setNow(T0 + 1000);
  e.alerts.check("shop", cand([q({ id: "bbbb2222", at: T0 + 1000 })]));
  assert.equal(e.delivered.length, 1, "same task + text, new ask id: no second buzz");
  e.setNow(T0 + COOLDOWN_MS + 2000);
  e.alerts.check("shop", cand([q({ id: "cccc3333", text: "Something else?", at: T0 + COOLDOWN_MS + 2000 })]));
  assert.deepEqual(e.delivered.map((a) => a.kind), ["asked", "asked"], "different text buzzes again");
});

test("[lc113-a2] key of a result: root + finished assignment; a late copy does not buzz again, a rework does", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0001" })]));
  assert.deepEqual(e.delivered, [{ kind: "result", session: "shop", a: "raaaa111" }]);
  e.setNow(T0 + 1000);
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0001", at: T0 + 1000 })]));
  assert.equal(e.delivered.length, 1, "late file copy keeps root + assignment: no second buzz");
  e.setNow(T0 + COOLDOWN_MS + 2000);
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0002", at: T0 + COOLDOWN_MS + 2000 })]));
  assert.deepEqual(e.delivered.map((a) => a.kind), ["result", "result"], "rework has a new finished assignment id");
});

test("[lc113-a2] several at once: one push per session and kind covers everything pending, then 30 s cooldown", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand(
    [q({ id: "aaaa1111" }), q({ id: "bbbb2222", task: "w22222222", text: "And this?", at: T0 + 10 })],
    [r({ root: "rold0001", assignment: "aold0001", at: T0 - 100 }), r({ root: "rnew0002", assignment: "anew0002", at: T0 })],
  ));
  assert.deepEqual(e.delivered, [
    { kind: "asked", session: "shop" },
    { kind: "result", session: "shop", a: "rold0001" },
  ]);
  assert.equal(e.delivered.length, 2, "one push per kind covers every pending item");
  assert.deepEqual(e.pushed, [{ session: "shop", askedAt: T0 + 10 }], "the question push reports the newest asked time");
  // cooldown covers both kinds and nothing is retried; new items wait and one push covers them too
  e.setNow(T0 + 1000);
  e.alerts.check("shop", cand(
    [q({ id: "aaaa1111" }), q({ id: "bbbb2222", task: "w22222222", text: "And this?", at: T0 + 10 }), q({ id: "cccc3333", task: "w33333333", text: "New?", at: T0 + 900 })],
    [r({ root: "rold0001", assignment: "aold0001", at: T0 - 100 }), r({ root: "rnew0003", assignment: "anew0003", at: T0 + 900 })],
  ));
  assert.equal(e.delivered.length, 2, "inside the 30 s cooldown nothing is pushed");
  assert.equal(e.budgetTakes(), 2, "no budget taken while cooling down");
  e.setNow(T0 + COOLDOWN_MS + 1000);
  e.alerts.check("shop");
  assert.deepEqual(e.delivered.slice(2), [
    { kind: "asked", session: "shop" },
    { kind: "result", session: "shop", a: "rnew0003" },
  ]);
  e.setNow(T0 + 2 * COOLDOWN_MS + 2000);
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 4, "all pending items were covered by the push; nothing repeats");
});

test("[lc113-a2] snooze or quiet hours: held, not dropped; one push when it ends if it is still open", () => {
  let why: QuietReason | undefined = "snoozed";
  const e = makeEnv({ quiet: () => why });
  e.alerts.check("shop", cand([q()], [r()]));
  assert.equal(e.delivered.length, 0);
  assert.equal(e.budgetTakes(), 0, "no budget taken while quiet");
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 0, "still quiet");
  why = undefined;
  e.alerts.check("shop");
  assert.deepEqual(e.delivered, [
    { kind: "asked", session: "shop" },
    { kind: "result", session: "shop", a: "raaaa111" },
  ]);
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 2, "handled after the single push");
});

test("[lc113-a2] global push budget empty: stays pending, next tick tries again", () => {
  const e = makeEnv();
  e.setBudget(false);
  e.alerts.check("shop", cand([q()]));
  assert.equal(e.delivered.length, 0);
  assert.equal(e.budgetTakes(), 1);
  e.setBudget(true);
  e.alerts.check("shop");
  assert.deepEqual(e.delivered, [{ kind: "asked", session: "shop" }]);
  assert.equal(e.budgetTakes(), 2);
});

test("[lc113-a2] cooldown: stays pending and next tick after 30 s tries again", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([q({ id: "aaaa1111" })]));
  assert.equal(e.delivered.length, 1);
  e.setNow(T0 + 15_000);
  e.alerts.check("shop", cand([q({ id: "bbbb2222", text: "Another?", at: T0 })]));
  assert.equal(e.delivered.length, 1);
  e.setNow(T0 + 29_999);
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 1, "still inside the 30 s cooldown");
  e.setNow(T0 + 30_000);
  e.alerts.check("shop");
  assert.deepEqual(e.delivered.map((a) => a.kind), ["asked", "asked"]);
});

test("[lc113-a2] owner is viewing the room (views.fresh on the lead's tab): marked handled, no push", () => {
  const e = makeEnv();
  e.setFresh("shop", "w1:t1", true);
  e.alerts.check("shop", cand([q()], [r()], "w1:t1"));
  assert.equal(e.delivered.length, 0);
  e.setFresh("shop", "w1:t1", false);
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 0, "the handled items do not replay once the view closes");
  // a different tab is not viewing the room
  e.setNow(T0 + COOLDOWN_MS + 1000);
  e.setFresh("shop", "w2:t2", true);
  e.alerts.check("shop", cand([q({ id: "cccc3333", task: "w33333333", text: "New?", at: T0 + COOLDOWN_MS + 1000 })], [], "w1:t1"));
  assert.equal(e.delivered.length, 1, "fresh on another tab is not fresh on the lead's tab");
});

test("[lc113-a2] alert switched off: items are marked as handled, so switching on does not replay old ones", () => {
  const e = makeEnv({ ask: false, result: false });
  e.alerts.check("shop", cand([q()], [r()]));
  assert.equal(e.delivered.length, 0);
  e.setAsk(true);
  e.setResult(true);
  e.alerts.check("shop");
  assert.equal(e.delivered.length, 0, "nothing replays after switching on");
  // a genuinely new item after switching on does alert
  e.setNow(T0 + COOLDOWN_MS + 1000);
  e.alerts.check("shop", cand([q({ id: "dddd4444", task: "w44444444", text: "Fresh?", at: T0 + COOLDOWN_MS + 1000 })], []));
  assert.equal(e.delivered.length, 1);
});

test("[lc113-a2] server start / first sight: older than 2 min is the silent baseline, younger ones alert and a restart can repeat one", () => {
  assert.equal(DECISION_SILENT_MS, 120_000);
  const e = makeEnv();
  e.alerts.check("shop", cand(
    [q({ id: "aaaa1111", at: T0 - 120_001 }), q({ id: "bbbb2222", task: "w22222222", text: "Young?", at: T0 - 120_000 })],
    [r({ root: "rold0001", assignment: "aold0001", at: T0 - 120_001 }), r({ root: "rnew0002", assignment: "anew0002", at: T0 - 120_000 })],
  ));
  assert.deepEqual(e.delivered.map((a) => a.kind), ["asked", "result"], "exactly 2 min is younger, older is baseline");
  assert.equal(e.delivered[1]!.kind === "result" ? e.delivered[1]!.a : "", "rnew0002");
  // restart: the module sees the same young items for the first time and alerts once more
  const e2 = makeEnv();
  e2.setNow(T0 + 60_000);
  e2.alerts.check("shop", cand([q({ id: "aaaa1111", at: T0 })]));
  assert.deepEqual(e2.delivered, [{ kind: "asked", session: "shop" }]);
});

test("[lc113-a2] failed log read: that tick is skipped; nothing is cleared or sent", () => {
  let why: QuietReason | undefined = "quiet";
  const e = makeEnv({ quiet: () => why });
  e.alerts.check("shop", cand([q()]));
  assert.equal(e.delivered.length, 0, "held while quiet");
  why = undefined;
  e.alerts.check("shop", null);
  assert.equal(e.delivered.length, 0, "a failed read sent nothing");
  e.alerts.check("shop");
  assert.deepEqual(e.delivered, [{ kind: "asked", session: "shop" }], "nothing was cleared: the next good tick pushes");
});

test("[lc113-a2] alertIgnoreSessions applies through watch", () => {
  const e = makeEnv({ watch: (s) => !s.startsWith("webui-test-") });
  e.alerts.check("webui-test-1", cand([q()], [r()]));
  assert.equal(e.delivered.length, 0);
  const e2 = makeEnv({ watch: (s) => !s.startsWith("webui-test-") });
  e2.alerts.check("shop", cand([q()]));
  assert.equal(e2.delivered.length, 1);
});


test("[lc113-a2fix] handledAsk is pruned to keys still in the list: the same task + text with a new id after it was closed alerts again", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([q()]));
  assert.equal(e.delivered.length, 1);
  e.alerts.check("shop", cand([])); // the old question was answered/closed
  e.setNow(T0 + COOLDOWN_MS + 1000);
  e.alerts.check("shop", cand([q({ id: "bbbb2222", at: T0 + COOLDOWN_MS + 1000 })])); // same task + text, new question
  assert.deepEqual(e.delivered.map((a) => a.kind), ["asked", "asked"]);
});

test("[lc113-a2fix] restart during quiet hours: the silent baseline is skipped while quiet, so an old held item pushes when quiet ends", () => {
  let why: QuietReason | undefined = "quiet";
  const e = makeEnv({ quiet: () => why });
  e.setNow(T0 + 600_000);
  e.alerts.check("shop", cand([q({ at: T0 })])); // 10 min old, first sight while quiet
  assert.equal(e.delivered.length, 0);
  why = undefined;
  e.alerts.check("shop");
  assert.deepEqual(e.delivered, [{ kind: "asked", session: "shop" }], "held, not dropped across a restart during quiet");
});


test("[lc113-a2fix2] first call null at T0, first list at T0+5 min: an item from T0+1 min alerts, one from T0-3 min stays silent", () => {
  const e = makeEnv();
  e.alerts.check("shop", null); // service starts with an unmatched lead / failed read
  e.setNow(T0 + 300_000);
  e.alerts.check("shop", cand([], [
    r({ root: "rold0001", assignment: "aold0001", at: T0 - 180_000 }),
    r({ root: "rnew0002", assignment: "anew0002", at: T0 + 60_000 }),
  ]));
  assert.deepEqual(e.delivered, [{ kind: "result", session: "shop", a: "rnew0002" }], "baseline is measured from the first call (T0), not from the first list (T0+5 min)");
});

test("[lc113-wholefix] handledResult is pruned to keys still in the list: listed, gone, listed again gives a second alert; a late copy stays silent", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0001" })]));
  assert.deepEqual(e.delivered, [{ kind: "result", session: "shop", a: "raaaa111" }]);
  e.setNow(T0 + 1000);
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0001", at: T0 + 1000 })]));
  assert.equal(e.delivered.length, 1, "a late copy of a still waiting result stays silent");
  e.setNow(T0 + 2000);
  e.alerts.check("shop", cand([], []));
  e.setNow(T0 + COOLDOWN_MS + 3000);
  e.alerts.check("shop", cand([], [r({ root: "raaaa111", assignment: "task0001", at: T0 + COOLDOWN_MS + 3000 })]));
  assert.deepEqual(e.delivered.map((a) => a.kind), ["result", "result"], "listed again after going away alerts a second time");
});

test("[af2] forgetting a session drops what was kept for it: cooldown and handled keys", () => {
  const e = makeEnv();
  e.alerts.check("shop", cand([], [r({ assignment: "aaaa1111" })]));
  e.alerts.check("shop", cand([], [r({ assignment: "aaaa1111" }), r({ root: "rbbbb222", assignment: "bbbb2222" })]));
  assert.equal(e.delivered.length, 1, "the second waits for the cooldown");
  e.alerts.forget!("shop");
  e.alerts.check("shop", cand([], [r({ root: "rcccc333", assignment: "cccc3333" })]));
  assert.equal(e.delivered.length, 2);
});
