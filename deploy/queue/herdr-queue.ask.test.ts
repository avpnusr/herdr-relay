// lc67 p5 T4: CLI ask / ask --clear (real run() against tmpDir fixtures + one installed spawn test).
import { tmpDir } from "../../src/server/testtmp.ts";
import { ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { encodeQueueEvent, parseQueueLine, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { run } from "./herdr-queue.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NOW = 1765950000000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const mk = () => {
  const home = realpathSync(tmpDir("hqa-home-"));
  const projRoot = realpathSync(tmpDir("hqa-proj-"));
  roots.push(home, projRoot);
  const dir = join(home, "queue");
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const roles = { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles,
  }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  return { home, dir, proj };
};
const envOf = (pane: string | null): NodeJS.ProcessEnv =>
  ({ HERDR_SESSION: "s1", ...(pane === null ? {} : { HERDR_PANE_ID: pane }) });
const runQ = (argv: string[], f: ReturnType<typeof mk>, pane: string | null, o: Record<string, unknown> = {}) =>
  run(argv, envOf(pane), { dir: f.dir, cwd: f.proj, home: f.home, uid: process.getuid?.() ?? 0, now: NOW, ...o });
const logText = (f: ReturnType<typeof mk>): string => {
  try { return readFileSync(join(f.dir, "s1.jsonl"), "utf8"); } catch { return ""; }
};
const lastEvent = (f: ReturnType<typeof mk>): QueueEvent | undefined => {
  const lines = logText(f).trimEnd().split("\n");
  return lines.length > 0 && lines.at(-1) !== "" ? parseQueueLine(lines.at(-1)!) : undefined;
};
const qOf = (f: ReturnType<typeof mk>): QueueState => {
  const r = readQueue(f.dir, "s1");
  assert.ok(r !== undefined && r.state === "ok");
  return r.q;
};
const idOf = (out: string): string => {
  const m = /^ok ask ([0-9a-f]{8})/.exec(out);
  assert.ok(m, out);
  return m[1]!;
};
const deny = (f: ReturnType<typeof mk>, argv: string[], pane: string | null, re: RegExp, echo?: string): void => {
  const before = logText(f);
  const r = runQ(argv, f, pane);
  assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.err}`);
  assert.match(r.err, re);
  assert.equal(r.out, "");
  assert.equal(logText(f), before, "nothing appended on refusal");
  assert.equal(r.err.includes(f.proj) || r.err.includes(f.home) || r.err.includes(f.dir), false, `stderr leaks path: ${r.err}`);
  if (echo !== undefined && echo !== "") assert.equal(r.err.includes(echo), false, `refusal echoes the input: ${r.err}`);
};

test("lead ok: minimal ask writes exact event line, fold asks, no options/task keys", () => {
  const f = mk();
  const r = runQ(["ask", "Decisions needed?"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.match(r.out, /^ok ask [0-9a-f]{8}\n$/);
  const id = idOf(r.out);
  const ev = lastEvent(f);
  assert.deepEqual(ev, { t: "ask", id, text: "Decisions needed?", dir: f.proj, ts: NOW });
  assert.equal(logText(f), encodeQueueEvent(ev!));
  const q = qOf(f);
  assert.equal(q.asks.size, 1);
  assert.deepEqual(q.asks.get(""), { id, text: "Decisions needed?", dir: f.proj, ts: NOW });
  assert.equal("options" in q.asks.get("")!, false);
});

test("lead ok: repeatable --option and --id; options order, task key, encodeQueueEvent byte equality", () => {
  const f = mk();
  const r = runQ(["ask", "Pick one", "--option", "Take A", "--option", "Take Café & B", "--id", "lc67-x"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  const id = idOf(r.out);
  const ev = lastEvent(f);
  assert.deepEqual(ev, {
    t: "ask", id, text: "Pick one", options: ["Take A", "Take Café & B"], task: "lc67-x", dir: f.proj, ts: NOW,
  });
  assert.equal(logText(f), encodeQueueEvent(ev!));
  assert.deepEqual(parseQueueLine(logText(f).trimEnd()), ev);
  assert.deepEqual(qOf(f).asks.get("lc67-x"), {
    id, text: "Pick one", options: ["Take A", "Take Café & B"], task: "lc67-x", dir: f.proj, ts: NOW,
  });
});

test("gates: worker/stranger/outside-pane refused; lead check runs before question/option validation", () => {
  const f = mk();
  deny(f, ["ask", "Why?"], "w1:p5", /only the lead may ask the owner/, "Why?");
  deny(f, ["ask", "Why?"], "w1:p99", /not allowed: this pane is not part of the team of this session/, "Why?");
  const outside = runQ(["ask", "Why?"], f, null);
  assert.equal(outside.code, 1);
  assert.match(outside.err, /run this inside a herdr pane/);
  assert.equal(outside.out, "");
  assert.equal(logText(f), "");
  deny(f, ["ask", ""], "w1:p5", /only the lead may ask the owner/);
  deny(f, ["ask", "Q", "--option", 'bad"opt'], "w1:p5", /only the lead may ask the owner/);
  deny(f, ["ask", "--clear"], "w1:p5", /only the lead may ask the owner/);
});

test("question refusals: empty/201/newline/bidi/filler/markup; text error runs before option error", () => {
  const f = mk();
  const qre = /question must be 1 to 200 plain characters/;
  for (const q of ["", "a".repeat(201), "Bad\nquestion", "Bad\u202Equestion", "Bad\u3164question", "<b>Q</b>", "a`b", "$(x)"]) {
    deny(f, ["ask", q], "w1:p1", qre, q);
  }
  deny(f, ["ask", "", "--option", "A", "--option", "A"], "w1:p1", qre);
  assert.equal(runQ(["ask", "a".repeat(200)], f, "w1:p1").code, 0, "200 chars accepted");
});

test("options and task refusals: 5 options, 41 chars, duplicate, quote/control; --id bad task id", () => {
  const f = mk();
  const ore = /options: up to 4, 1 to 40 plain characters each, no duplicates/;
  deny(f, ["ask", "Q", "--option", "A", "--option", "B", "--option", "C", "--option", "D", "--option", "E"], "w1:p1", ore);
  deny(f, ["ask", "Q", "--option", "a".repeat(41)], "w1:p1", ore, "a".repeat(41));
  deny(f, ["ask", "Q", "--option", "A", "--option", "A"], "w1:p1", ore);
  deny(f, ["ask", "Q", "--option", 'A"B'], "w1:p1", ore, 'A"B');
  deny(f, ["ask", "Q", "--option", "A\nB"], "w1:p1", ore, "A\nB");
  deny(f, ["ask", "Q", "--option", ""], "w1:p1", ore);
  for (const bad of ["/clear", "!bang", "/", "!", " leading", "trailing ", " "]) {
    deny(f, ["ask", "Q", "--option", bad], "w1:p1", ore, bad === " " ? undefined : bad);
  }
  const middle = runQ(["ask", "Q", "--option", "Take A/B", "--option", "Ship it!"], f, "w1:p1");
  assert.equal(middle.code, 0, middle.err);
  assert.deepEqual(qOf(f).asks.get("")!.options, ["Take A/B", "Ship it!"], "middle slash/bang valid");
  deny(f, ["ask", "Q", "--id", "bad id"], "w1:p1", /bad task id/, "bad id");
  deny(f, ["ask", "Q", "--id", "-x"], "w1:p1", /bad task id/);
  deny(f, ["ask", "Q", "--id", "a".repeat(61)], "w1:p1", /bad task id/, "a".repeat(61));
  deny(f, ["ask", "--clear", "--id", "bad id"], "w1:p1", /bad task id/, "bad id");
});

test("own arg loop: usage refusals, missing option value, repeated flags, --clear + question", () => {
  const f = mk();
  const u = /herdr-queue: usage: herdr-queue/;
  for (const argv of [
    ["ask"], ["ask", "Q", "--option"], ["ask", "Q", "--id"], ["ask", "Q", "--id", "a", "--id", "b"],
    ["ask", "--clear", "--clear"], ["ask", "--clear", "Still a question"], ["ask", "--clear", "--option", "A"],
    ["ask", "--clear", "--id"], ["ask", "Q", "--bogus", "x"], ["ask", "Q", "extra"], ["ask", "Q", "U", "V"],
  ]) deny(f, argv, "w1:p1", u);
});

test("clear: unchanged when no ask; clears keyed/no-task ask; second clear unchanged; written line exact", () => {
  const f = mk();
  assert.deepEqual(runQ(["ask", "--clear"], f, "w1:p1"), { out: "ok ask --clear (unchanged)\n", code: 0, err: "" });
  assert.equal(logText(f), "");
  assert.equal(runQ(["ask", "Q1"], f, "w1:p1").code, 0);
  assert.equal(runQ(["ask", "Q task", "--id", "t1"], f, "w1:p1").code, 0);
  const clearT1 = runQ(["ask", "--clear", "--id", "t1"], f, "w1:p1");
  assert.deepEqual(clearT1, { out: "ok ask --clear\n", code: 0, err: "" });
  const ev1 = lastEvent(f);
  assert.deepEqual(ev1, { t: "askclear", task: "t1" });
  assert.ok(logText(f).endsWith(encodeQueueEvent(ev1!)));
  const afterT1 = qOf(f);
  assert.equal(afterT1.asks.has("t1"), false);
  assert.equal(afterT1.asks.has(""), true);
  const clearNoKey = runQ(["ask", "--clear"], f, "w1:p1");
  assert.deepEqual(clearNoKey, { out: "ok ask --clear\n", code: 0, err: "" });
  assert.deepEqual(lastEvent(f), { t: "askclear" });
  assert.equal(qOf(f).asks.size, 0);
  const before = logText(f);
  assert.deepEqual(runQ(["ask", "--clear"], f, "w1:p1"), { out: "ok ask --clear (unchanged)\n", code: 0, err: "" });
  assert.equal(logText(f), before, "unchanged clear writes nothing");
});

test("identical ask < 60 s unchanged; different text/options/key writes; same key replaces; 60 s boundary writes", () => {
  const f = mk();
  const r1 = runQ(["ask", "Pick one", "--option", "A", "--option", "B", "--id", "t1"], f, "w1:p1");
  assert.equal(r1.code, 0, r1.err);
  const id1 = idOf(r1.out);
  const raw1 = logText(f);
  assert.deepEqual(runQ(["ask", "Pick one", "--option", "A", "--option", "B", "--id", "t1"], f, "w1:p1", { now: NOW + 59_999 }),
    { out: `ok ask ${id1} (unchanged)\n`, code: 0, err: "" });
  assert.equal(logText(f), raw1);
  assert.equal(runQ(["ask", "Pick two", "--option", "A", "--option", "B", "--id", "t1"], f, "w1:p1", { now: NOW + 1000 }).code, 0);
  assert.equal(qOf(f).asks.size, 1, "same key replaces");
  assert.equal(qOf(f).asks.get("t1")!.text, "Pick two");
  const raw2 = logText(f);
  const diffOpt = runQ(["ask", "Pick two", "--option", "A", "--id", "t1"], f, "w1:p1", { now: NOW + 2000 });
  assert.equal(diffOpt.code, 0);
  assert.deepEqual(qOf(f).asks.get("t1")!.options, ["A"]);
  const noOpt = runQ(["ask", "Pick two", "--id", "t1"], f, "w1:p1", { now: NOW + 3000 });
  assert.equal(noOpt.code, 0);
  const last = qOf(f).asks.get("t1")!;
  assert.equal("options" in last, false);
  assert.equal("task" in last, true);
  assert.notEqual(logText(f), raw2);
  const lastLine = logText(f).trimEnd().split("\n").at(-1);
  assert.equal(lastLine, encodeQueueEvent(lastEvent(f)!).trimEnd(), "written line equals encodeQueueEvent");
  const after60 = runQ(["ask", "Pick two", "--id", "t1"], f, "w1:p1", { now: NOW + 3000 + 60_000 });
  assert.equal(after60.code, 0);
  assert.match(after60.out, /^ok ask [0-9a-f]{8}\n$/);
  const otherKey = runQ(["ask", "Pick two", "--id", "t2"], f, "w1:p1", { now: NOW + 64_000 });
  assert.equal(otherKey.code, 0);
  assert.equal(qOf(f).asks.size, 2, "different keys coexist");
});

test("log full -> exit 3 no write; unusable queue folder -> exit 2", () => {
  const f = mk();
  const p = join(f.dir, "s1.jsonl");
  writeFileSync(p, "", { mode: 0o600 });
  truncateSync(p, 2 * 1024 * 1024);
  const before = statSync(p).size;
  const full = runQ(["ask", "Q"], f, "w1:p1");
  assert.equal(full.code, 3, full.err);
  assert.match(full.err, /the queue log is full/);
  assert.equal(statSync(p).size, before);
  const f2 = mk();
  chmodSync(f2.dir, 0o755);
  const bad = runQ(["ask", "Q"], f2, "w1:p1");
  assert.equal(bad.code, 2);
  assert.match(bad.err, /the queue folder is not usable/);
});

test("spawn: installed CLI with hostile questions never executes or echoes them; a valid ask works", () => {
  const home = realpathSync(tmpDir("hqa-spawn-home-"));
  const projRoot = realpathSync(tmpDir("hqa-spawn-proj-"));
  roots.push(home, projRoot);
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: {},
  }), { mode: 0o600 });
  const ins = spawnSync("bash", [join(REPO, "deploy", "queue", "install.sh")], {
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, encoding: "utf8",
  });
  assert.equal(ins.status, 0, ins.stderr);
  const wrapper = join(home, ".local", "bin", "herdr-queue");
  const spawnQ = (args: string[]) => spawnSync(wrapper, args, {
    cwd: proj, env: { HOME: home, PATH: "/usr/bin:/bin", HERDR_SESSION: "s1", HERDR_PANE_ID: "w1:p1" }, encoding: "utf8",
  });
  for (const q of ["$(touch x)", "`touch x`", "line1\nline2", "bad\u202Equestion", "`$(touch y)`"]) {
    const r = spawnQ(["ask", q]);
    assert.equal(r.status, 1, `${q}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /question must be 1 to 200 plain characters/);
    assert.equal(r.stderr.includes(q), false, `refusal echoed ${JSON.stringify(q)}`);
    assert.equal(existsSync(join(proj, "x")), false, "command substitution never ran");
    assert.equal(existsSync(join(proj, "y")), false, "command substitution never ran");
  }
  const ok = spawnQ(["ask", "Spawn question?", "--option", "Take A"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^ok ask [0-9a-f]{8}\n$/);
  const qdir = join(home, ".local", "share", "herdr-webui", "queue");
  const r = readQueue(qdir, "s1");
  assert.ok(r !== undefined && r.state === "ok");
  assert.equal(r.q.asks.get("")!.text, "Spawn question?");
  assert.deepEqual(r.q.asks.get("")!.options, ["Take A"]);
});
