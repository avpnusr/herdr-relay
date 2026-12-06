import { test } from "node:test";
import assert from "node:assert/strict";
import { SMALL_TEAM, sizeLabel, suggestTeam, type Answers, type Job, type Length, type Touch } from "./teamsuggest.ts";

const KEYS = ["explorer", "planner", "architect", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"] as const;
const CAT = KEYS.map((key) => ({ key, available: true }));
const ans = (job: Job, length: Length, ...touches: Touch[]): Answers => ({ job, touches, length });
const keysOf = (a: Answers, cat: readonly { key: string; available: boolean }[] = CAT): string[] => suggestTeam(a, cat).picks.map((p) => p.key);
const reason = (a: Answers, key: string, cat: readonly { key: string; available: boolean }[] = CAT): string | undefined => suggestTeam(a, cat).picks.find((p) => p.key === key)?.reason;

test("the spec sketch: feature, backend + ui + data + security, a day or two -> 8 roles without the debugger, Custom (8 workers)", () => {
  const s = suggestTeam(ans("feature", "days", "backend", "ui", "data", "security"), CAT);
  assert.deepEqual(s.picks.map((p) => p.key), ["explorer", "planner", "architect", "backend", "frontend", "tests", "reviewer", "secrev"]);
  assert.equal(s.label, "Custom (8 workers)");
  assert.deepEqual(s.picks.map((p) => p.reason), [
    "existing code to map", "work that lasts more than hours needs a plan", "three areas touched: design decisions are hard to undo", "touches backend",
    "UI work", "every change needs tests", "a second pair of eyes", "security-sensitive",
  ]);
});

test("explorer: any job but `new` (existing code to map)", () => {
  for (const job of ["feature", "fix", "cleanup", "review"] as Job[]) assert.equal(reason(ans(job, "days"), "explorer"), "existing code to map", job);
  assert.equal(keysOf(ans("new", "days")).includes("explorer"), false);
});

test("planner: new, feature, cleanup when the work lasts more than hours (and never for fix or review)", () => {
  for (const job of ["new", "feature", "cleanup"] as Job[]) {
    assert.equal(reason(ans(job, "days"), "planner"), "work that lasts more than hours needs a plan", job);
    assert.equal(reason(ans(job, "several"), "planner"), "work that lasts more than hours needs a plan", job);
    assert.equal(keysOf(ans(job, "hours")).includes("planner"), false, `${job} + hours`);
  }
  for (const job of ["fix", "review"] as Job[]) assert.equal(keysOf(ans(job, "several")).includes("planner"), false, job);
});

test("job `new` alone, hours: architect, backend, tests, reviewer (no planner, no explorer)", () => {
  assert.deepEqual(keysOf(ans("new", "hours")), ["architect", "backend", "tests", "reviewer"]);
  assert.equal(reason(ans("new", "hours"), "architect"), "a new project: design decisions are hard to undo");
  assert.equal(reason(ans("new", "hours"), "backend"), "someone has to build it");
});

test("job `new` alone, a day or two: planner joins", () => {
  assert.deepEqual(keysOf(ans("new", "days")), ["planner", "architect", "backend", "tests", "reviewer"]);
});

test("architect: new (first reason), else several days, else three or more areas; not with two areas", () => {
  assert.equal(reason(ans("new", "several", "backend", "ui", "data"), "architect"), "a new project: design decisions are hard to undo", "`new` wins over the other reasons");
  assert.equal(reason(ans("feature", "several"), "architect"), "several days: design decisions are hard to undo");
  assert.equal(reason(ans("feature", "days", "backend", "ui", "deploy"), "architect"), "three areas touched: design decisions are hard to undo");
  assert.equal(keysOf(ans("feature", "days", "backend", "ui")).includes("architect"), false);
  assert.equal(keysOf(ans("feature", "days", "security", "backend")).includes("architect"), false, "security is a flag, not an area");
  assert.equal(keysOf(ans("feature", "days", "backend", "backend", "ui")).includes("architect"), false, "duplicates do not count twice");
});

test("frontend: only when ui is touched (UI work)", () => {
  assert.equal(reason(ans("feature", "days", "ui"), "frontend"), "UI work");
  assert.equal(keysOf(ans("feature", "days", "backend")).includes("frontend"), false);
});

test("backend: touches backend / data / deploy (first match), or 'someone has to build it' when no frontend is picked and the job is not a review", () => {
  assert.equal(reason(ans("feature", "days", "backend", "data"), "backend"), "touches backend");
  assert.equal(reason(ans("feature", "days", "data", "deploy"), "backend"), "touches data");
  assert.equal(reason(ans("feature", "days", "deploy"), "backend"), "touches deploy");
  assert.equal(reason(ans("feature", "days"), "backend"), "someone has to build it", "nothing touched: somebody still builds");
  assert.equal(keysOf(ans("feature", "days", "ui")).includes("backend"), false, "UI only: the frontend builds it");
  assert.equal(reason(ans("feature", "days", "ui", "data"), "backend"), "touches data");
});

test("tests: every job but review", () => {
  for (const job of ["new", "feature", "fix", "cleanup"] as Job[]) assert.equal(reason(ans(job, "days"), "tests"), "every change needs tests", job);
  assert.equal(keysOf(ans("review", "days")).includes("tests"), false);
});

test("reviewer: always, except a fix that takes hours", () => {
  assert.equal(reason(ans("feature", "hours"), "reviewer"), "a second pair of eyes");
  assert.equal(reason(ans("fix", "days"), "reviewer"), "a second pair of eyes");
  assert.equal(keysOf(ans("fix", "hours")).includes("reviewer"), false);
});

test("secrev: security touched, or a new project that deploys", () => {
  assert.equal(reason(ans("feature", "days", "security"), "secrev"), "security-sensitive");
  assert.equal(reason(ans("new", "days", "deploy"), "secrev"), "a new project that deploys: a security-minded read-only review");
  assert.equal(reason(ans("new", "days", "deploy", "security"), "secrev"), "security-sensitive", "the security reason comes first");
  assert.equal(keysOf(ans("feature", "days", "deploy")).includes("secrev"), false, "deploy alone on an existing project: no secrev");
  assert.equal(keysOf(ans("new", "days", "backend")).includes("secrev"), false);
});

test("debugger: a fix that takes more than hours", () => {
  assert.equal(reason(ans("fix", "days"), "debugger"), "root cause of failures");
  assert.equal(reason(ans("fix", "several"), "debugger"), "root cause of failures");
  assert.equal(keysOf(ans("fix", "hours")).includes("debugger"), false);
  assert.equal(keysOf(ans("feature", "several")).includes("debugger"), false);
});

test("job `fix` + hours = explorer backend tests (no reviewer, no planner, no debugger): Custom (3 workers)", () => {
  const s = suggestTeam(ans("fix", "hours"), CAT);
  assert.deepEqual(s.picks.map((p) => p.key), ["explorer", "backend", "tests"]);
  assert.equal(s.label, "Custom (3 workers)");
});

test("job `fix` + days adds reviewer and debugger", () => {
  assert.deepEqual(keysOf(ans("fix", "days")), ["explorer", "backend", "tests", "reviewer", "debugger"]);
});

test("job `review`, nothing touched, days -> explorer, reviewer only (no tests, no backend)", () => {
  assert.deepEqual(keysOf(ans("review", "days")), ["explorer", "reviewer"]);
});

test("job `review` + security + several -> explorer, architect, reviewer, secrev", () => {
  assert.deepEqual(keysOf(ans("review", "several", "security")), ["explorer", "architect", "reviewer", "secrev"]);
});

test("job `review` keeps only explorer, reviewer, secrev (security only) and architect (several only): everything else is overridden away", () => {
  assert.deepEqual(keysOf(ans("review", "days", "ui", "backend", "data", "deploy")), ["explorer", "reviewer"], "touches add nothing but a deploy-less review");
  assert.equal(keysOf(ans("review", "days", "ui")).includes("frontend"), false);
  assert.equal(keysOf(ans("review", "days", "backend", "data", "deploy")).includes("architect"), false, "three areas do not make an architect for a review");
  assert.equal(keysOf(ans("review", "several")).includes("architect"), true);
  assert.equal(keysOf(ans("review", "days", "deploy")).includes("secrev"), false);
  assert.equal(keysOf(ans("review", "days", "security")).includes("secrev"), true);
});

test("an unavailable role is never picked; the frontend condition for the backend rule looks at the frontend AFTER that filter", () => {
  const noFront = CAT.map((c) => (c.key === "frontend" ? { ...c, available: false } : c));
  assert.equal(keysOf(ans("feature", "days", "ui"), noFront).includes("frontend"), false);
  assert.equal(reason(ans("feature", "days", "ui"), "backend", noFront), "someone has to build it", "the unavailable frontend does not build the UI");
  const noExplorer = CAT.map((c) => (c.key === "explorer" ? { ...c, available: false } : c));
  assert.equal(keysOf(ans("fix", "days"), noExplorer).includes("explorer"), false);
});

test("a role missing from the catalogue is never picked", () => {
  const cat = CAT.filter((c) => c.key !== "tests" && c.key !== "secrev");
  const picks = keysOf(ans("feature", "days", "security"), cat);
  assert.equal(picks.includes("tests") || picks.includes("secrev"), false);
  assert.ok(picks.every((k) => cat.some((c) => c.key === k)));
});

test("picks follow the CATALOGUE order, whatever it is", () => {
  const shuffled = [CAT[5], CAT[0], CAT[8], CAT[3], CAT[6], CAT[1], CAT[7], CAT[2], CAT[4]];
  assert.deepEqual(keysOf(ans("feature", "days", "backend", "ui", "data", "security"), shuffled), ["explorer", "planner", "architect", "backend", "frontend", "tests", "reviewer", "secrev"].sort((a, b) => shuffled.findIndex((c) => c.key === a) - shuffled.findIndex((c) => c.key === b)));
});

test("touches in any order or duplicated give the same result; the input is not changed", () => {
  const a = suggestTeam(ans("feature", "days", "security", "ui", "backend", "data"), CAT);
  const b = suggestTeam(ans("feature", "days", "data", "backend", "backend", "ui", "security", "ui"), CAT);
  assert.deepEqual(a, b);
  const touches: Touch[] = ["ui", "backend"];
  suggestTeam({ job: "feature", touches, length: "days" }, CAT);
  assert.deepEqual(touches, ["ui", "backend"]);
});

test("sizeLabel: [] Solo, the four small keys in any order Small, all nine Full, five Custom (5 workers), one Custom (1 worker)", () => {
  assert.equal(sizeLabel([], CAT), "Solo");
  assert.deepEqual([...SMALL_TEAM], ["explorer", "backend", "tests", "reviewer"]);
  assert.equal(sizeLabel(["reviewer", "tests", "backend", "explorer"], CAT), "Small");
  assert.equal(sizeLabel([...SMALL_TEAM], CAT), "Small");
  assert.equal(sizeLabel([...KEYS].reverse(), CAT), "Full");
  assert.equal(sizeLabel(["explorer", "planner", "architect", "backend", "tests"], CAT), "Custom (5 workers)");
  assert.equal(sizeLabel(["tests"], CAT), "Custom (1 worker)");
  assert.equal(sizeLabel(["explorer", "backend", "tests"], CAT), "Custom (3 workers)");
  assert.equal(sizeLabel(["explorer", "backend", "tests", "reviewer", "debugger"], CAT), "Custom (5 workers)", "the small four plus one is custom");
  assert.equal(sizeLabel(KEYS.slice(0, 8), CAT), "Custom (8 workers)", "eight of nine is not Full");
});

test("sizeLabel: Full only for a catalogue of nine (a smaller catalogue never calls its keys Full)", () => {
  const six = CAT.slice(0, 6);
  assert.equal(sizeLabel(six.map((c) => c.key), six), "Custom (6 workers)");
});

test("suggestTeam: no picks -> Solo (e.g. an empty catalogue)", () => {
  const s = suggestTeam(ans("feature", "days"), []);
  assert.deepEqual(s, { picks: [], label: "Solo" });
});

test("suggestTeam carries the label of its picks", () => {
  assert.equal(suggestTeam(ans("fix", "days"), CAT).label, "Custom (5 workers)");
  const small = CAT.filter((c) => (SMALL_TEAM as readonly string[]).includes(c.key));
  assert.equal(suggestTeam(ans("feature", "hours"), small).label, "Small");
});
