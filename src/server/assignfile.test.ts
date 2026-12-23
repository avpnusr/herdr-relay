// lc67 B3a: assignfile write side (valid paths, caps, brief checks, checkDoc reports).
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IDEAS_READ_CAP } from "../shared/ideas.ts";
import { encodeQueueEvent, foldQueue, parseQueueLine, type QueueEvent } from "../shared/queue.ts";
import { ASSIGN_OPEN_PER_WORKER, briefLine } from "../shared/queueassign.ts";
import { appendQueue, checkBrief, checkDoc, ensureQueueDir, readQueue, type Team } from "./queuefile.ts";
import { assignEntry, type AssignArgs } from "./assignfile.ts";

const uid = (): number => process.getuid?.() ?? 0;
const gid = (): number => process.getgid?.() ?? 0;
const ROLES: Team["roles"] = {
  backend: { pane: "w1:p2", terminal: "t1" }, frontend: { pane: "w1:p3", terminal: "t2" },
  tests: { pane: "w1:p4", terminal: "t3" }, architect: { pane: "w1:p6", terminal: "t5" },
};
const TEAM: Team = { leadPane: "w1:p1", leadTerminal: "term_lead", prefix: "team", roles: ROLES };
const mk = () => {
  const root = realpathSync(tmpDir("af-"));
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const qdir = join(root, "queue");
  return { root, proj, qdir };
};
const doc = (proj: string, sub: "briefs" | "reports", name: string, text = "x\n"): string => {
  mkdirSync(join(proj, ".herdr-team", sub), { recursive: true, mode: 0o700 });
  const p = join(proj, ".herdr-team", sub, name);
  writeFileSync(p, text, { mode: 0o600 });
  return p;
};
const base = (fx: ReturnType<typeof mk>, over: Partial<AssignArgs> = {}): AssignArgs => ({
  dir: fx.qdir, session: "s1", team: TEAM, projectDir: fx.proj, pane: "w1:p1", worker: "backend",
  task: "lc67-x", title: "Secret title", now: 1765950000000, uid: uid(), gid: gid(), ...over,
});
const deny = (fx: ReturnType<typeof mk>, args: AssignArgs, why?: string, code: "refused" | "full" | "failed" = "refused") => {
  const r = assignEntry(args);
  assert.equal(r.ok, false, "must refuse");
  if (r.ok) throw new Error("unreachable");
  assert.equal(r.code, code);
  if (why !== undefined) assert.equal(r.why, why);
  assert.equal(r.why.includes(fx.root), false, `why leaks fixture path: ${r.why}`);
  assert.equal(r.why.includes("Secret title"), false, `why leaks title text: ${r.why}`);
  assert.equal(r.why.includes(args.title), false, `why leaks title text: ${r.why}`);
  assert.equal(r.why.includes(args.task), false, `why leaks task text: ${r.why}`);
  return r;
};

test("briefLine and ASSIGN_OPEN_PER_WORKER constants", () => {
  assert.equal(briefLine("lc67-b3a", "Write the thing"), "BRIEF lc67-b3a: Write the thing");
  assert.equal(ASSIGN_OPEN_PER_WORKER, 20);
});

test("checkDoc: reports good/wrong dir; briefs unchanged via checkBrief", () => {
  const fx = mk();
  const rep = doc(fx.proj, "reports", "lc67-r1.md");
  assert.deepEqual(checkDoc(rep, "reports", { uid: uid(), gid: gid() }), { ok: true, dir: fx.proj, name: "lc67-r1.md", task: "lc67-r1" });
  assert.deepEqual(checkDoc(rep, "briefs", { uid: uid(), gid: gid() }), { ok: false, why: "brief is not in .herdr-team/briefs" });
  const br = doc(fx.proj, "briefs", "lc67-b1.md");
  assert.deepEqual(checkDoc(br, "reports", { uid: uid(), gid: gid() }), { ok: false, why: "report is not in .herdr-team/reports" });
  assert.deepEqual(checkBrief(br, { uid: uid(), gid: gid() }), checkDoc(br, "briefs", { uid: uid(), gid: gid() }));
  assert.deepEqual(checkDoc(join(fx.proj, "nope.md"), "reports", { uid: uid(), gid: gid() }), { ok: false, why: "report unreadable" });
});

test("lead assign succeeds, writes one parsable assign line, fold has the assignment", () => {
  const fx = mk();
  const r = assignEntry(base(fx));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.match(r.id, /^[0-9a-f]{8}$/);
  const raw = readFileSync(join(fx.qdir, "s1.jsonl"), "utf8").trimEnd();
  assert.equal(raw.includes("\n"), false);
  const ev = parseQueueLine(raw);
  assert.deepEqual(ev, {
    t: "assign", id: r.id, task: "lc67-x", worker: "backend", from: "lead", by: "lead", kind: "task",
    title: "Secret title", dir: fx.proj, ts: 1765950000000,
  });
  const q = readQueue(fx.qdir, "s1");
  assert.ok(q && q.state === "ok");
  if (q && q.state === "ok") {
    assert.equal(q.q.assigns.length, 1);
    assert.equal(q.q.assigns[0]!.id, r.id);
    assert.deepEqual(q.q.assigns[0]!.dependsOn, []);
  }
  assert.equal(foldQueue(raw + "\n").assigns[0]!.title, "Secret title");
});

test("lead forRole records for another role; role caller records for another role", () => {
  const fx = mk();
  const a = assignEntry(base(fx, { forRole: "architect" }));
  assert.ok(a.ok);
  const b = assignEntry(base(fx, { pane: "w1:p2", worker: "frontend", task: "lc67-y", title: "Role assign" }));
  assert.ok(b.ok);
  const q = readQueue(fx.qdir, "s1");
  assert.ok(q && q.state === "ok");
  if (!q || q.state !== "ok") return;
  assert.equal(q.q.assigns.length, 2);
  assert.equal(q.q.assigns[0]!.from, "architect");
  assert.equal(q.q.assigns[0]!.by, "lead");
  assert.equal(q.q.assigns[1]!.from, "backend");
  assert.equal(q.q.assigns[1]!.by, "worker");
});

test("brief: good name stored as NAME only, bad/missing/symlink/other-project refused", () => {
  const fx = mk();
  doc(fx.proj, "briefs", "lc67-brief.md");
  const ok = assignEntry(base(fx, { brief: "lc67-brief.md" }));
  assert.ok(ok.ok);
  const line = readFileSync(join(fx.qdir, "s1.jsonl"), "utf8").trimEnd();
  const ev = parseQueueLine(line);
  assert.ok(ev && ev.t === "assign");
  if (ev && ev.t === "assign") assert.equal(ev.brief, "lc67-brief.md");
  assert.equal(line.includes(`${fx.proj}/.herdr-team/briefs/lc67-brief.md`), false);
  deny(fx, base(fx, { brief: "../x.md" }), "bad brief name");
  deny(fx, base(fx, { brief: "missing.md" }), "brief unreadable");
  const real = join(fx.proj, "real.md");
  writeFileSync(real, "x", { mode: 0o600 });
  symlinkSync(real, join(fx.proj, ".herdr-team", "briefs", "link.md"));
  deny(fx, base(fx, { brief: "link.md" }), "brief is not a regular file");
  const other = join(fx.root, "other");
  mkdirSync(join(other, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(other, ".herdr-team", "briefs", "only-other.md"), "x", { mode: 0o600 });
  deny(fx, base(fx, { brief: "only-other.md" }), "brief unreadable");
});

test("cap: 20 open assignments for the worker allowed, 21st full; a done one does not count", () => {
  const fx = mk();
  assert.equal(ensureQueueDir(fx.qdir, uid()), "ok");
  for (let i = 0; i < 20; i++) {
    const e: QueueEvent = { t: "assign", id: (i + 1).toString(16).padStart(8, "0"), task: `seed${i}`, worker: "backend", from: "lead", by: "lead", kind: "task", title: `Seed ${i}`, dir: fx.proj, ts: 1000 + i };
    assert.equal((await_append(fx, e)), "ok");
  }
  deny(fx, base(fx, { task: "lc67-21" }), "the worker has too many open assignments", "full");
  assert.equal(ensureQueueDir(fx.qdir, uid()), "ok");
  await_append(fx, { t: "done", task: "seed0", worker: "backend", by: "worker", ts: 2000 });
  const ok = assignEntry(base(fx, { task: "lc67-21" }));
  assert.ok(ok.ok, "a done assignment no longer counts");
});

const await_append = (fx: ReturnType<typeof mk>, e: QueueEvent): "ok" | "full" | "failed" => appendQueue(fx.qdir, "s1", e);
test("too_large log -> full; bad queue dir -> failed; unreadable log -> failed", () => {
  const fx = mk();
  mkdirSync(fx.qdir, { mode: 0o700 });
  writeFileSync(join(fx.qdir, "s1.jsonl"), "", { mode: 0o600 });
  truncateSync(join(fx.qdir, "s1.jsonl"), IDEAS_READ_CAP + 1);
  deny(fx, base(fx), "queue log too large", "full");
  const fx2 = mk();
  writeFileSync(fx2.qdir, "not a dir", { mode: 0o600 });
  deny(fx2, base(fx2), "bad queue dir", "failed");
  const fx3 = mk();
  mkdirSync(fx3.qdir, { mode: 0o700 });
  const real = join(fx3.root, "real.jsonl");
  writeFileSync(real, "x", { mode: 0o600 });
  symlinkSync(real, join(fx3.qdir, "s1.jsonl"));
  deny(fx3, base(fx3), "queue log unreadable", "failed");
});

test("newId avoids ids already in entries AND assignments", () => {
  const fx = mk();
  assert.equal(ensureQueueDir(fx.qdir, uid()), "ok");
  await_append(fx, { t: "assign", id: "aaaaaaaa", task: "old", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Old", dir: fx.proj, ts: 1 });
  const seq = ["aaaaaaaa", "bbbbbbbb"];
  let i = 0;
  const r = assignEntry(base(fx, { rand: () => { if (i >= seq.length) throw new Error("rand over"); return seq[i++]!; } }));
  assert.ok(r.ok && r.id === "bbbbbbbb", JSON.stringify(r));
});

test("lc85-f2 assignEntry: mission is stored on the assign line; bad mission refused not repaired", () => {
  const fx = mk();
  const ok = assignEntry(base(fx, { mission: "Ship release" }));
  assert.ok(ok.ok, JSON.stringify(ok));
  const r = readQueue(fx.qdir, "s1");
  assert.equal(r?.state, "ok");
  if (r === undefined || r.state !== "ok") throw new Error("queue unreadable");
  assert.equal(r.q.assigns[0]!.mission, "Ship release");
  const line = readFileSync(join(fx.qdir, "s1.jsonl"), "utf8").trimEnd();
  const ev = parseQueueLine(line);
  assert.equal(ev?.t === "assign" && ev.mission, "Ship release");
  for (const bad of ["", "a".repeat(61), "<bad>"]) deny(fx, base(fx, { mission: bad }), "bad mission");
  // no mission: old shape, key absent
  const fx2 = mk();
  const old = assignEntry(base(fx2));
  assert.ok(old.ok);
  const r2 = readQueue(fx2.qdir, "s1");
  assert.equal(r2?.state === "ok" && "mission" in r2.q.assigns[0]!, false);
});
