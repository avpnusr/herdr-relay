// The budget.get ws surface ([lc55] spend limits, T4): the ask answers ONE BudgetAnswer
// under its OWN 4/s window (never shared with the timeline window); a malformed budget.get
// is attributable (ref: "budget.get"); a server without the dep stays silent and usable; a
// rejecting dep answers nothing and never crashes the connection. Numbers and names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import { parseBudgetAnswer, type BudgetAnswer } from "../shared/budgets.ts";

const fakeAnswer = (): BudgetAnswer => ({
  month: "2026-12",
  reading: false,
  partial: false,
  rows: [
    { session: "alpha", spent: 15.5, limit: 100, state: "paused" },
    { session: "beta", spent: 3, state: "ok" },
  ],
});

const isBudget = (x: Frame) => x.t === "budget";
const isBudgetLimit = (x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "budget.get";
const isTimeline = (x: Frame) => x.t === "timeline";
const askBudgetN = async (c: Client, n: number, f: F): Promise<void> => {
  const before = c.frames.length;
  for (let i = 0; i < n; i++) c.send({ t: "budget.get" });
  await until(() => c.frames.slice(before).length >= n, `the ${n} budget.get answers`);
};

test("budget.get answers a budget message that parseBudgetAnswer accepts", async () => {
  const f = await start({ budget: async () => fakeAnswer() });
  const c = await wsOpen(f);
  c.send({ t: "budget.get" });
  await until(() => budgetFrames(c).length >= 1, "the budget answer");
  const frame = budgetFrames(c)[0] as unknown as { t: string } & BudgetAnswer;
  const { t, ...answer } = frame;
  assert.equal(t, "budget");
  assert.deepEqual(parseBudgetAnswer(JSON.parse(JSON.stringify(answer))), answer, "the answer is a valid BudgetAnswer");
  assert.deepEqual(answer, fakeAnswer(), "the dep's answer arrives untouched");
});

test("a 5th ask within one second is refused silently like timeline (and does not touch the timeline window)", async () => {
  const f = await start({
    budget: async () => fakeAnswer(),
    timeline: async () => ({ from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] }),
  });
  const c = await wsOpen(f);
  await askBudgetN(c, 4, f); // the budget window is exactly full
  const before = c.frames.length;
  c.send({ t: "budget.get" });
  await until(() => c.frames.slice(before).some(isBudgetLimit), "the limit error for the 5th ask");
  assert.deepEqual(c.frames.filter(isBudgetLimit).length, 1);
  c.send({ t: "budget.get" }); // a further ask in the SAME window: refused silently, no second error
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.filter(isBudgetLimit).length, 1, "the limit error is sent once per window");
  // positive control: the timeline window is untouched by the budget asks
  const tBefore = c.frames.length;
  c.send({ t: "timeline.get", range: "today" } as never);
  await until(() => c.frames.slice(tBefore).some(isTimeline), "timeline still answers after the budget window is full");
});

test("a malformed ask answers an error with ref budget.get", async () => {
  const f = await start({ budget: async () => fakeAnswer() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "budget.get", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error" && (x as { ref?: string }).ref === "budget.get"), "the attributable error");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "budget.get" });
  await askBudgetN(c, 1, f); // positive control: the clean ask still answers afterwards
});

test("a malformed ask of another type is never remapped to budget.get (a budget.getx stays bare)", async () => {
  const f = await start({ budget: async () => fakeAnswer() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "budget.getx", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the plain bad_request");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref?: string };
  assert.ok(e.ref === undefined, `budget.getx is not remapped: got ref ${e.ref ?? "none"}`);
});

test("no budget dep answers nothing", async () => {
  const f = await start({}); // no budget: the app without the Quota surface
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "budget.get" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.slice(before).length, 0, "silent: the client cannot ask for a feature that never existed");
});

test("a rejecting dep keeps the connection usable", async () => {
  let calls = 0;
  const f = await start({ budget: async () => { calls++; if (calls === 1) throw new Error("boom"); return fakeAnswer(); } });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "budget.get" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.slice(before).filter((x) => x.t !== "pong").length, 0, "the rejection answers nothing");
  await askBudgetN(c, 1, f); // the SECOND ask (a healthy call) answers: the socket survived the rejection
});

test("the createServer deps carry budget into the ws context (the fixture pass-through)", async () => {
  // the answer comes from the dep given to start(), which spreads it into createServer's
  // deps and from there into the ws context: an answer proves the whole chain
  const seen: string[] = [];
  const f = await start({ budget: async () => { seen.push("called"); return fakeAnswer(); } });
  const c = await wsOpen(f);
  await askBudgetN(c, 1, f);
  assert.deepEqual(seen, ["called"]);
  assert.ok(budgetFrames(c).length === 1);
});

function budgetFrames(c: Client): Frame[] {
  return c.frames.filter(isBudget);
}
