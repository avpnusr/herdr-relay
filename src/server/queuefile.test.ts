// lc56 Q2: the server file layer of the worker queue - the security boundary. One failing
// test per refusal. Temp dirs only (tmpDir), never the real home, no HERDR_* env.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// Node 22 has no fs.mkfifoSync
const mkfifo = (p: string): void => { const r = spawnSync("mkfifo", ["-m", "0600", p]); if (r.status !== 0) throw new Error(`mkfifo: ${r.stderr}`); };
import { BRIEF_MAX_BYTES, ENTRY_ID_RE, QUEUE_PER_SESSION, QUEUE_PER_WORKER, encodeQueueEvent, parseQueueLine, type QueueEvent } from "../shared/queue.ts";
import { QUEUE_SESSIONS_MAX, appendQueue, addEntry, checkBrief, ensureQueueDir, listQueueSessions, queueDir, readQueue, readTeam } from "./queuefile.ts";

const uid = (): number => process.getuid?.() ?? 0;

// a fake project: <tmp>/proj with .herdr-team/briefs and a valid 0600 state.json
const mkProj = (): { home: string; proj: string } => {
  const home = tmpDir("qf-home-");
  const proj = join(tmpDir("qf-proj-"), "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES });
  return { home, proj };
};
const ROLES: Record<string, { pane: string; terminal: string }> = {
  backend: { pane: "w1:p2", terminal: "t1" }, frontend: { pane: "w1:p3", terminal: "t2" },
  tests: { pane: "w1:p4", terminal: "t3" }, debugger: { pane: "w1:p5", terminal: "t4" },
  architect: { pane: "w1:p6", terminal: "t5" },
};
const writeState = (proj: string, obj: unknown): void => {
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify(obj), { mode: 0o600 });
};
const brief = (proj: string, name = "lc56-x.md", text = "do the thing\n"): string => {
  const p = join(proj, ".herdr-team", "briefs", name);
  writeFileSync(p, text, { mode: 0o600 });
  return p;
};
const add = (o: Partial<Parameters<typeof addEntry>[0]> & { home: string; proj: string }): ReturnType<typeof addEntry> =>
  addEntry({ session: "s1", worker: "backend", by: "lead", now: 1765950000000, pane: "w1:p1", ...o, briefPath: o.briefPath ?? brief(o.proj), dir: queueDir(o.home) });

// --- checkBrief ---------------------------------------------------------------------------

test("checkBrief: a good brief -> ok with dir, name, task", () => {
  const { proj } = mkProj();
  assert.deepEqual(checkBrief(brief(proj)), { ok: true, dir: proj, name: "lc56-x.md", task: "lc56-x" });
});

test("checkBrief: a relative path refused", () => {
  assert.equal(checkBrief("rel/x.md").ok, false);
});

test("checkBrief: a symlink brief refused as not a regular file (lstat: the target is never inspected)", () => {
  const { proj } = mkProj();
  const real = join(proj, "real.md");
  writeFileSync(real, "x");
  symlinkSync(real, join(proj, ".herdr-team", "briefs", "x.md"));
  const p = join(proj, ".herdr-team", "briefs", "x.md");
  assert.deepEqual(checkBrief(p), { ok: false, why: "brief is not a regular file" });
});

test("checkBrief: a brief inside a symlinked directory refused (realpath != path)", () => {
  const elsewhere = join(tmpDir("qf-else-"), "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  writeFileSync(join(elsewhere, "x.md"), "x");
  const { proj } = mkProj();
  const briefs = join(proj, ".herdr-team", "briefs");
  rmSync(briefs, { recursive: true }); // the fixture made it a real dir: replace with a symlink
  symlinkSync(elsewhere, briefs);
  assert.deepEqual(checkBrief(join(briefs, "x.md")), { ok: false, why: "briefs folder is not a directory" });
});

test("checkBrief: a brief outside .herdr-team/briefs refused", () => {
  const { proj } = mkProj();
  const p = join(proj, ".herdr-team", "x.md");
  writeFileSync(p, "x");
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a name with a space refused", () => {
  const { proj } = mkProj();
  assert.equal(checkBrief(brief(proj, "a b.md")).ok, false);
});

test("checkBrief: a name with a newline refused as a bad NAME (the dir/name regexes carry the rule)", () => {
  const { proj } = mkProj();
  const p = join(proj, ".herdr-team", "briefs", "a\nb.md");
  writeFileSync(p, "x");
  assert.deepEqual(checkBrief(p), { ok: false, why: "bad brief name" });
});

test("checkBrief: a .txt refused", () => {
  const { proj } = mkProj();
  assert.equal(checkBrief(brief(proj, "x.txt")).ok, false);
});

test("checkBrief: over BRIEF_MAX_BYTES refused (sparse file)", () => {
  const { proj } = mkProj();
  const p = brief(proj);
  truncateSync(p, BRIEF_MAX_BYTES + 1);
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a FIFO refused and it must not hang", () => {
  const { proj } = mkProj();
  const p = join(proj, ".herdr-team", "briefs", "x.md");
  mkfifo(p);
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a directory named x.md refused", () => {
  const { proj } = mkProj();
  const p = join(proj, ".herdr-team", "briefs", "x.md");
  mkdirSync(p);
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a path over 1024 chars refused", () => {
  const base = tmpDir("qf-long-");
  let dir = base;
  for (let i = 0; i < 5; i++) { const seg = "d".repeat(250); dir = join(dir, seg); mkdirSync(dir); }
  const proj = join(dir, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true });
  const p = brief(proj);
  assert.ok(p.length > 1024, "the fixture is really over the limit");
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a project dir containing a space refused (PROJECT_DIR_RE miss)", () => {
  const tmp = tmpDir("qf-space-");
  const proj = join(tmp, "my proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true });
  const p = brief(proj);
  assert.equal(checkBrief(p).ok, false);
});

test("checkBrief: a task part over 60 chars refused", () => {
  const { proj } = mkProj();
  assert.equal(checkBrief(brief(proj, `${"a".repeat(61)}.md`)).ok, false);
});

// --- readTeam -------------------------------------------------------------------------------

test("readTeam: a valid state.json -> ok with leadPane, leadTerminal, prefix, roles", () => {
  const { proj } = mkProj();
  const r = readTeam(proj, "s1");
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.leadPane, "w1:p1");
    assert.equal(r.leadTerminal, "term_lead");
    assert.equal(r.prefix, "team");
    assert.deepEqual(Object.keys(r.roles).sort(), ["architect", "backend", "debugger", "frontend", "tests"]);
  }
});

test("[lc94-p4b] readTeam: optional variant, rename and createdSession are returned; anything malformed refuses", () => {
  const { proj } = mkProj();
  writeState(proj, {
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES,
    variant: "full", created_session: false, rename: { backend: "server" },
  });
  const r = readTeam(proj, "s1");
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.variant, "full");
    assert.equal(r.createdSession, false);
    assert.deepEqual(r.rename, { backend: "server" });
  }
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES, variant: "huge" });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "bad variant in state.json" });
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES, created_session: "yes" });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "bad created_session in state.json" });
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES, rename: { backend: "bad name" } });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "bad rename in state.json" });
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: ROLES, rename: { backend: "server", tests: "server" } });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "bad rename in state.json" });
});

test("readTeam: a missing state.json refused", () => {
  const { proj } = mkProj();
  assert.equal(readTeam(join(proj, "nowhere"), "s1").ok, false);
});

test("readTeam: a symlinked state.json refused even when the TARGET is a valid state (O_NOFOLLOW)", () => {
  const { proj } = mkProj();
  const st = join(proj, ".herdr-team", "state.json");
  const real = join(tmpDir("qf-st-"), "real.json");
  writeFileSync(real, readFileSync(st), { mode: 0o600 }); // a VALID 0600 s1 state.json
  rmSync(st);
  symlinkSync(real, st);
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "state.json is not a regular file" });
});

test("readTeam: state.json as a DIRECTORY refused as not a regular file", () => {
  const { proj } = mkProj();
  const st = join(proj, ".herdr-team", "state.json");
  rmSync(st);
  mkdirSync(st);
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "state.json is not a regular file" });
});

test("readTeam: a FIFO state.json refused promptly as not a regular file (O_NONBLOCK)", () => {
  const { proj } = mkProj();
  const st = join(proj, ".herdr-team", "state.json");
  rmSync(st);
  mkfifo(st);
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "state.json is not a regular file" });
});

test("readTeam: a group-writable state.json refused", () => {
  const { proj } = mkProj();
  chmodSync(join(proj, ".herdr-team", "state.json"), 0o664);
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a world-writable state.json refused", () => {
  const { proj } = mkProj();
  chmodSync(join(proj, ".herdr-team", "state.json"), 0o666);
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a foreign uid refused (injected)", () => {
  const { proj } = mkProj();
  assert.equal(readTeam(proj, "s1", { uid: uid() + 1 }).ok, false);
});

test("readTeam: over 64 KiB refused with the size reason", () => {
  const { proj } = mkProj();
  const st = join(proj, ".herdr-team", "state.json");
  writeFileSync(st, JSON.stringify(JSON.parse(readFileSync(st, "utf8"))) + " ".repeat(70000), { mode: 0o600 });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "state.json is too large" });
});

test("readTeam: invalid JSON refused", () => {
  const { proj } = mkProj();
  writeFileSync(join(proj, ".herdr-team", "state.json"), "{nope", { mode: 0o600 });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a wrong session refused", () => {
  const { proj } = mkProj();
  assert.equal(readTeam(proj, "s2").ok, false);
});

test("readTeam: a .dir that realpaths elsewhere refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: tmpdir(), prefix: "team", lead_pane: "w1:p1", lead_terminal: "t", roles: ROLES });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a bad prefix ('a/b') refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "a/b", lead_pane: "w1:p1", lead_terminal: "t", roles: ROLES });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a bad role key ('../x') refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "t", roles: { "../x": { pane: "p", terminal: "t" } } });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a role value without terminal refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "t", roles: { backend: { pane: "p" } } });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: a missing lead_pane refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_terminal: "t", roles: ROLES });
  assert.equal(readTeam(proj, "s1").ok, false);
});

test("readTeam: roles as an array refused", () => {
  const { proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "t", roles: [] });
  assert.equal(readTeam(proj, "s1").ok, false);
});

// --- lc59 Q1: readTeam reads optional started ------------------------------------------------

const rawState = (proj: string, roleJson: string): void => {
  const text = `{"session":"s1","dir":${JSON.stringify(proj)},"prefix":"team","lead_pane":"w1:p1","lead_terminal":"term_lead","roles":${roleJson}}`;
  writeFileSync(join(proj, ".herdr-team", "state.json"), text, { mode: 0o600 });
};

test("readTeam: a valid started (safe integer >= 0) is returned on that role", () => {
  const { proj } = mkProj();
  rawState(proj, `{"backend":{"pane":"w1:p2","terminal":"t1","started":1766000000000}}`);
  const r = readTeam(proj, "s1");
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.roles.backend, { pane: "w1:p2", terminal: "t1", started: 1766000000000 });
});

test("readTeam: absent started leaves the role exactly { pane, terminal } (no started key)", () => {
  const { proj } = mkProj();
  const r = readTeam(proj, "s1");
  assert.ok(r.ok);
  if (r.ok) {
    const role = r.roles.backend!;
    assert.deepEqual(role, { pane: "w1:p2", terminal: "t1" });
    assert.equal(Object.hasOwn(role, "started"), false);
  }
});

test("readTeam: an invalid started is ignored and the record stays ok", () => {
  const { proj } = mkProj();
  const bad = ["\"1766000000000\"", "-1", "1.5", "1e300", "null", "9007199254740992", "true", "{}"];
  for (const v of bad) {
    rawState(proj, `{"backend":{"pane":"w1:p2","terminal":"t1","started":${v}}}`);
    const r = readTeam(proj, "s1");
    assert.ok(r.ok, `record stays ok for ${v}`);
    if (r.ok) {
      const role = r.roles.backend!;
      assert.deepEqual(role, { pane: "w1:p2", terminal: "t1" }, v);
      assert.equal(Object.hasOwn(role, "started"), false, v);
    }
  }
});

test("readTeam: two roles, one valid started and one invalid, each handled on its own", () => {
  const { proj } = mkProj();
  rawState(proj, `{"backend":{"pane":"w1:p2","terminal":"t1","started":1766000000000},"frontend":{"pane":"w1:p3","terminal":"t2","started":-1}}`);
  const r = readTeam(proj, "s1");
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.roles.backend, { pane: "w1:p2", terminal: "t1", started: 1766000000000 });
    assert.deepEqual(r.roles.frontend, { pane: "w1:p3", terminal: "t2" });
    assert.equal(Object.hasOwn(r.roles.frontend!, "started"), false);
  }
});

// --- addEntry --------------------------------------------------------------------------------

test("addEntry: a good add lands in the log with the right fields", () => {
  const { home, proj } = mkProj();
  const r = add({ home, proj });
  assert.ok(r.ok);
  if (r.ok) assert.match(r.id, ENTRY_ID_RE);
  const q = readQueue(queueDir(home), "s1");
  assert.ok(q && q.state === "ok");
  if (q && q.state === "ok") {
    assert.equal(q.q.entries.length, 1);
    const e = q.q.entries[0]!;
    assert.equal(e.worker, "backend");
    assert.equal(e.task, "lc56-x");
    assert.equal(e.dir, proj);
    assert.equal(e.by, "lead");
    assert.equal(e.ts, 1765950000000);
    assert.equal(e.brief, join(proj, ".herdr-team", "briefs", "lc56-x.md"));
    assert.ok(ENTRY_ID_RE.test(e.id));
  }
});

test("addEntry: a pane that is not the lead pane is refused (step 3b, after readTeam)", () => {
  const { home, proj } = mkProj();
  assert.deepEqual(add({ home, proj, pane: "w1:p9" }), { ok: false, why: "only the lead pane may queue briefs", code: "refused" });
});

test("addEntry: the pane check is AFTER the brief check (a symlink brief with a wrong pane gives the brief reason)", () => {
  const { home, proj } = mkProj();
  const real = join(proj, "real.md");
  writeFileSync(real, "x");
  symlinkSync(real, join(proj, ".herdr-team", "briefs", "x.md"));
  const r = add({ home, proj, pane: "w1:p9", briefPath: join(proj, ".herdr-team", "briefs", "x.md") });
  assert.equal((r as { why: string }).why, "brief is not a regular file");
});

test("addEntry: the role lead is refused", () => {
  const { home, proj } = mkProj();
  assert.deepEqual(add({ home, proj, worker: "lead" }), { ok: false, why: "lead cannot be queued", code: "refused" });
});

test("addEntry: the read-only roles are refused", () => {
  const { home, proj } = mkProj();
  for (const w of ["architect", "planner", "explorer", "reviewer", "secrev"]) {
    assert.deepEqual(add({ home, proj, worker: w }), { ok: false, why: "read-only roles cannot run herdr-queue done", code: "refused" }, w);
  }
});

test("addEntry: an unknown role is refused", () => {
  const { home, proj } = mkProj();
  assert.deepEqual(add({ home, proj, worker: "nope" }), { ok: false, why: "unknown role", code: "refused" });
});

test("addEntry: a worker role missing from the team's roles -> 'renamed roles are not supported in v1'", () => {
  const { home, proj } = mkProj();
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "t0", roles: { frontend: { pane: "w1:p3", terminal: "t2" }, tests: { pane: "w1:p4", terminal: "t3" }, debugger: { pane: "w1:p5", terminal: "t4" }, architect: { pane: "w1:p6", terminal: "t5" } } });
  const r = add({ home, proj, worker: "backend" });
  assert.deepEqual(r, { ok: false, why: "renamed roles are not supported in v1", code: "refused" });
});

test("addEntry: the ROLE check comes FIRST (a symlink brief for architect still says the role reason)", () => {
  const { home, proj } = mkProj();
  const real = join(proj, "real.md");
  writeFileSync(real, "x");
  symlinkSync(real, join(proj, ".herdr-team", "briefs", "x.md"));
  const r = add({ home, proj, worker: "architect", briefPath: join(proj, ".herdr-team", "briefs", "x.md") });
  assert.equal((r as { why: string }).why, "read-only roles cannot run herdr-queue done");
});

test("addEntry: a bad state.json with a good brief gives the state reason (brief before team)", () => {
  const { home, proj } = mkProj();
  writeFileSync(join(proj, ".herdr-team", "state.json"), "{nope", { mode: 0o600 });
  const r = add({ home, proj });
  assert.ok(!r.ok && r.code === "refused" && r.why !== "unreadable" && r.why.includes("state.json"), `state reason, got: ${JSON.stringify(r)}`);
});

test("addEntry: the per-worker cap (20) is full, another worker still works", () => {
  const { home, proj } = mkProj();
  for (let i = 0; i < QUEUE_PER_WORKER; i++) {
    const r = add({ home, proj, briefPath: brief(proj, `t${String(i).padStart(2, "0")}.md`) });
    assert.ok(r.ok, `add ${i}`);
  }
  const r21 = add({ home, proj, briefPath: brief(proj, "t99.md") });
  assert.ok(!r21.ok && r21.code === "full", `21st refused full: ${JSON.stringify(r21)}`);
  const other = add({ home, proj, worker: "frontend", briefPath: brief(proj, "t98.md") });
  assert.ok(other.ok, "another worker still works");
});

test("addEntry: the session cap is injectable (perSession: 3, across two workers)", () => {
  const { home, proj } = mkProj();
  assert.ok(add({ home, proj, briefPath: brief(proj, "a.md"), perSession: 3 }).ok);
  assert.ok(add({ home, proj, briefPath: brief(proj, "b.md"), perSession: 3 }).ok);
  assert.ok(add({ home, proj, worker: "frontend", briefPath: brief(proj, "c.md"), perSession: 3 }).ok);
  const r4 = add({ home, proj, worker: "frontend", briefPath: brief(proj, "d.md"), perSession: 3 });
  assert.ok(!r4.ok && r4.code === "full", `4th add full: ${JSON.stringify(r4)}`);
});

test("addEntry: the default session cap is QUEUE_PER_SESSION (200, only the open ones count)", () => {
  assert.equal(QUEUE_PER_SESSION, 200);
});

test("addEntry: a bad queue dir mode (0755) -> code failed", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true });
  chmodSync(qd, 0o755);
  const r = add({ home, proj });
  assert.ok(!r.ok && r.code === "failed", `bad dir -> failed: ${JSON.stringify(r)}`);
});

test("addEntry: a log at/over the 1 MiB add cap -> code full", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true, mode: 0o700 });
  let buf = "";
  while (buf.length <= 1024 * 1024) buf += encodeQueueEvent({ t: "release", worker: "backend" });
  writeFileSync(join(qd, "s1.jsonl"), buf, { mode: 0o600 });
  assert.ok(statSync(join(qd, "s1.jsonl")).size > 1024 * 1024);
  const r = add({ home, proj });
  assert.ok(!r.ok && r.code === "full" && r.why === "queue log is full", `full log -> full: ${JSON.stringify(r)}`);
});

test("addEntry: a log over the READ cap -> full with 'queue log too large'", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true, mode: 0o700 });
  writeFileSync(join(qd, "s1.jsonl"), "x".repeat(2 * 1024 * 1024 + 64 * 1024 + 2), { mode: 0o600 });
  assert.deepEqual(add({ home, proj }), { ok: false, why: "queue log too large", code: "full" });
});

// --- Q2f item 1: the brief ownership chain ---------------------------------------------------

test("checkBrief: a foreign uid on the brief file refused (injected)", () => {
  const { proj } = mkProj();
  assert.deepEqual(checkBrief(brief(proj), { uid: uid() + 1 }), { ok: false, why: "brief is not owned by this user" });
});

test("checkBrief: a world-writable brief file refused", () => {
  const { proj } = mkProj();
  const p = brief(proj);
  chmodSync(p, 0o666);
  assert.deepEqual(checkBrief(p), { ok: false, why: "brief is writable by others" });
});

test("checkBrief: a world-writable briefs folder refused", () => {
  const { proj } = mkProj();
  chmodSync(join(proj, ".herdr-team", "briefs"), 0o777);
  assert.deepEqual(checkBrief(brief(proj)), { ok: false, why: "briefs folder is writable by others" });
});

test("checkBrief: a world-writable .herdr-team folder refused", () => {
  const { proj } = mkProj();
  chmodSync(join(proj, ".herdr-team"), 0o777);
  assert.deepEqual(checkBrief(brief(proj)), { ok: false, why: "team folder is writable by others" });
});

test("checkBrief: group-writable with a FOREIGN gid refused, with the OWN gid accepted (umask 0002: real briefs are 0664)", () => {
  const { proj } = mkProj();
  const p = brief(proj);
  chmodSync(p, 0o664);
  assert.deepEqual(checkBrief(p, { gid: (process.getgid?.() ?? 0) + 1 }), { ok: false, why: "brief is writable by others" });
  assert.equal(checkBrief(p, { gid: process.getgid?.() ?? 0 }).ok, true);
});

test("checkBrief: a hardlinked brief refused", () => {
  const { proj } = mkProj();
  const p = brief(proj);
  linkSync(p, join(proj, ".herdr-team", "briefs", "copy.md"));
  assert.deepEqual(checkBrief(p), { ok: false, why: "brief has several links" });
});

test("checkBrief: a symlinked .herdr-team folder refused as not a directory", () => {
  const { proj } = mkProj();
  const teamReal = join(tmpDir("qf-team-"), "team");
  mkdirSync(join(teamReal, "briefs"), { recursive: true, mode: 0o700 });
  const team = join(proj, ".herdr-team");
  rmSync(team, { recursive: true });
  symlinkSync(teamReal, team);
  assert.deepEqual(checkBrief(brief(proj)), { ok: false, why: "team folder is not a directory" });
});

test("checkBrief: a symlinked project ancestor refused (realpath)", () => {
  const base = tmpDir("qf-anc-");
  const real = join(base, "real");
  mkdirSync(join(real, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const p = join(real, ".herdr-team", "briefs", "x.md");
  writeFileSync(p, "x", { mode: 0o600 });
  symlinkSync(real, join(base, "link"));
  assert.equal(checkBrief(join(base, "link", ".herdr-team", "briefs", "x.md")).ok, false);
});

test("checkBrief: a '..' segment in the brief path refused (not canonical)", () => {
  const { proj } = mkProj();
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "x", { mode: 0o600 });
  const p = `${proj}/.herdr-team/briefs/../briefs/a.md`; // RAW: join() would normalise the '..' away
  assert.equal(checkBrief(p).ok, false); // refused: the form match fails (the name is not directly in briefs)
});

test("checkBrief: a trailing slash refused", () => {
  const { proj } = mkProj();
  assert.equal(checkBrief(`${brief(proj)}/`).ok, false);
});

test("addEntry: the brief chain gets the injected uid and gid", () => {
  const { home, proj } = mkProj();
  const p = brief(proj);
  chmodSync(p, 0o664); // group-writable: only the own primary gid may allow it
  const bad = add({ home, proj, gid: (process.getgid?.() ?? 0) + 1 });
  assert.ok(!bad.ok && bad.why === "brief is writable by others", JSON.stringify(bad));
  const good = add({ home, proj, gid: process.getgid?.() ?? 0 });
  assert.ok(good.ok, JSON.stringify(good));
});

// --- Q2f item 3: pane/terminal id validation --------------------------------------------------

test("readTeam: lead_pane and role panes must be herdr pane ids; terminals [A-Za-z0-9_-]{1,64}", () => {
  const { proj } = mkProj();
  const base = { session: "s1", dir: proj, prefix: "team", roles: ROLES };
  for (const lp of ["__proto__", "w1:p1 x", "w1:p1/../x", ""]) {
    writeState(proj, { ...base, lead_pane: lp, lead_terminal: "term_lead" });
    assert.equal(readTeam(proj, "s1").ok, false, `lead_pane ${JSON.stringify(lp)}`);
  }
  writeState(proj, { ...base, lead_pane: "w1:p1", lead_terminal: "term_662c576d4c65d1" });
  assert.ok(readTeam(proj, "s1").ok, "a real terminal id is fine");
  for (const lt of ["__proto__", "a b", "", "x".repeat(65)]) {
    writeState(proj, { ...base, lead_pane: "w1:p1", lead_terminal: lt });
    assert.equal(readTeam(proj, "s1").ok, false, `lead_terminal ${JSON.stringify(lt)}`);
  }
  writeState(proj, { ...base, lead_pane: "w1:p1", lead_terminal: "term_lead", roles: { backend: { pane: "w1:p1/../x", terminal: "t" } } });
  assert.equal(readTeam(proj, "s1").ok, false, "role pane");
  writeState(proj, { ...base, lead_pane: "w1:p1", lead_terminal: "term_lead", roles: { backend: { pane: "w1:p9", terminal: "a b" } } });
  assert.equal(readTeam(proj, "s1").ok, false, "role terminal");
});

// --- Q2f item 6: own-property role match ------------------------------------------------------

test("addEntry: a prototype key cannot match a role; roles {} gives the renamed-roles reason", () => {
  const { home, proj } = mkProj();
  assert.deepEqual(add({ home, proj, worker: "constructor" }), { ok: false, why: "unknown role", code: "refused" });
  writeState(proj, { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "t0", roles: {} });
  assert.deepEqual(add({ home, proj, worker: "backend" }), { ok: false, why: "renamed roles are not supported in v1", code: "refused" });
});

test("source check: addEntry matches roles with Object.hasOwn (reviewer 8)", () => {
  const src = readFileSync(new URL("./queuefile.ts", import.meta.url), "utf8");
  assert.match(src, /Object\.hasOwn\(team\.roles, a\.worker\)/);
});

// --- Q2f item 7: the list cap ------------------------------------------------------------------

test("listQueueSessions: at most QUEUE_SESSIONS_MAX = 64 names, the first 64 sorted", () => {
  const d = tmpDir("qf-cap-");
  for (let i = 0; i < 70; i++) writeFileSync(join(d, `s${String(i).padStart(2, "0")}.jsonl`), "");
  const list = listQueueSessions(d);
  assert.equal(QUEUE_SESSIONS_MAX, 64);
  assert.equal(list.length, 64);
  assert.equal(list[0], "s00");
  assert.equal(list[63], "s63");
});

// --- Q2f item 8: the reviewer/secrev test gaps --------------------------------------------------

test("addEntry: the per-worker cap counts only OPEN entries (sent and dropped are not open)", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  ensureQueueDir(qd);
  const ids: string[] = [];
  for (let i = 0; i < QUEUE_PER_WORKER; i++) {
    const id = `aaaaaa${String(i).padStart(2, "0")}`;
    ids.push(id);
    appendQueue(qd, "s1", { t: "add", id, worker: "backend", brief: `/p/b${i}.md`, task: `t${i}`, dir: "/p", by: "lead", ts: 1 });
  }
  appendQueue(qd, "s1", { t: "sent", id: ids[0]!, ts: 2 });
  appendQueue(qd, "s1", { t: "drop", id: ids[1]! });
  const r = add({ home, proj, briefPath: brief(proj, "new.md") }); // 18 open -> ok (19 after)
  assert.ok(r.ok, JSON.stringify(r));
  appendQueue(qd, "s1", { t: "add", id: "bbbbbb01", worker: "backend", brief: "/p/c.md", task: "c", dir: "/p", by: "lead", ts: 1 }); // open 20 again
  const r2 = add({ home, proj, briefPath: brief(proj, "new2.md") });
  assert.ok(!r2.ok && r2.code === "full", JSON.stringify(r2));
});

test("addEntry: the DEFAULT session cap counts open adds across workers (200, not the add count)", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  ensureQueueDir(qd);
  let n = 0;
  for (let w = 1; w <= 10; w++) {
    const worker = `w${String(w).padStart(2, "0")}`; // passes the parser, is NOT in QUEUE_WORKERS
    for (let k = 0; k < 20; k++) {
      appendQueue(qd, "s1", { t: "add", id: `cccc${String(n).padStart(4, "0")}`, worker, brief: `/p/b${n}.md`, task: `t${n}`, dir: "/p", by: "lead", ts: 1 });
      n++;
    }
  }
  const r = add({ home, proj, briefPath: brief(proj, "x.md") });
  assert.ok(!r.ok && r.code === "full" && r.why === "the session's queue is full", JSON.stringify(r));
  appendQueue(qd, "s1", { t: "drop", id: "cccc0000" }); // 199 open
  const r2 = add({ home, proj, briefPath: brief(proj, "x2.md") });
  assert.ok(r2.ok, JSON.stringify(r2));
});

test("appendQueue: a non-add event still writes on a log over the 1 MiB add cap, an add does not", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true, mode: 0o700 });
  let buf = "";
  while (buf.length <= 1024 * 1024) buf += encodeQueueEvent({ t: "release", worker: "backend" });
  writeFileSync(join(qd, "s1.jsonl"), buf, { mode: 0o600 });
  assert.equal(appendQueue(qd, "s1", { t: "add", id: "aaaaaaaa", worker: "backend", brief: "/p/b.md", task: "b", dir: "/p", by: "lead", ts: 1 }), "full");
  assert.equal(appendQueue(qd, "s1", { t: "done", task: "b", worker: "backend", by: "worker", ts: 2 }), "ok");
});

test("addEntry: ORDER - a symlink brief AND a bad state.json give the BRIEF why", () => {
  const { home, proj } = mkProj();
  writeFileSync(join(proj, ".herdr-team", "state.json"), "{nope", { mode: 0o600 });
  const real = join(proj, "real.md");
  writeFileSync(real, "x");
  symlinkSync(real, join(proj, ".herdr-team", "briefs", "x.md"));
  const r = add({ home, proj, briefPath: join(proj, ".herdr-team", "briefs", "x.md") });
  assert.deepEqual(r, { ok: false, why: "brief is not a regular file", code: "refused" });
});

test("addEntry: ORDER - a good brief AND a bad state.json give the exact state why", () => {
  const { home, proj } = mkProj();
  writeFileSync(join(proj, ".herdr-team", "state.json"), "{nope", { mode: 0o600 });
  assert.deepEqual(add({ home, proj }), { ok: false, why: "state.json unreadable", code: "refused" });
});

test("checkBrief: the exact refusal reasons (reviewer 4)", () => {
  assert.deepEqual(checkBrief("rel/x.md"), { ok: false, why: "bad brief path" });
  const { proj } = mkProj();
  assert.deepEqual(checkBrief(brief(proj, "a b.md")), { ok: false, why: "bad brief name" });
  const out = join(proj, ".herdr-team", "x.md");
  writeFileSync(out, "x");
  assert.deepEqual(checkBrief(out), { ok: false, why: "brief is not in .herdr-team/briefs" });
});

test("readTeam: the exact reasons for session, dir and prefix (reviewer 4)", () => {
  const { proj } = mkProj();
  assert.deepEqual(readTeam(proj, "s2"), { ok: false, why: "state.json is for another session" });
  writeState(proj, { session: "s1", dir: tmpdir(), prefix: "team", lead_pane: "w1:p1", lead_terminal: "t", roles: ROLES });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "state.json dir mismatch" });
  writeState(proj, { session: "s1", dir: proj, prefix: "a/b", lead_pane: "w1:p1", lead_terminal: "t", roles: ROLES });
  assert.deepEqual(readTeam(proj, "s1"), { ok: false, why: "bad prefix in state.json" });
});

test("addEntry: newId avoids the ids already in the log (secrev P2-7)", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  ensureQueueDir(qd);
  appendQueue(qd, "s1", { t: "add", id: "aaaaaaaa", worker: "backend", brief: "/p/b.md", task: "b", dir: "/p", by: "lead", ts: 1 });
  const seq = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee"];
  let i = 0;
  const rand = (): string => { if (i >= seq.length) throw new Error("rand called too often"); return seq[i++]!; };
  const r = add({ home, proj, rand });
  assert.ok(r.ok && r.id === "bbbbbbbb", JSON.stringify(r));
});

// --- appendQueue / readQueue ------------------------------------------------------------------

test("appendQueue: an over-long encoded line is refused with no write (file unchanged)", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  assert.equal(ensureQueueDir(qd), "ok");
  const ev: QueueEvent = { t: "add", id: "aaaaaaaa", worker: "backend", brief: `/${"a".repeat(5000)}`, task: "x", dir: "/p", by: "lead", ts: 1 };
  assert.equal(appendQueue(qd, "s1", ev), "failed");
  assert.ok(!existsSync(join(qd, "s1.jsonl")), "nothing was written");
  // a normal event still writes
  assert.equal(appendQueue(qd, "s1", { t: "drop", id: "aaaaaaaa" }), "ok");
  const q = readQueue(qd, "s1");
  assert.ok(q && q.state === "ok" && q.q.entries.length === 0 && q.q.skipped === 0);
});

test("readQueue: a missing file -> ok with an empty state", () => {
  const { home } = mkProj();
  const q = readQueue(queueDir(home), "s1");
  assert.ok(q && q.state === "ok");
  if (q && q.state === "ok") {
    assert.equal(q.q.entries.length, 0);
    assert.equal(q.q.skipped, 0);
    assert.equal(q.q.holdAll, false);
    assert.equal(q.q.holds.size, 0);
  }
});

test("readQueue: over the read cap -> too_large", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true, mode: 0o700 });
  writeFileSync(join(qd, "s1.jsonl"), "x".repeat(2 * 1024 * 1024 + 64 * 1024 + 2), { mode: 0o600 });
  assert.deepEqual(readQueue(qd, "s1"), { state: "too_large" });
});

test("readQueue: a symlink at the path -> undefined (unreadable)", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  mkdirSync(qd, { recursive: true, mode: 0o700 });
  const real = join(proj, "real.jsonl");
  writeFileSync(real, "x");
  symlinkSync(real, join(qd, "s1.jsonl"));
  assert.equal(readQueue(qd, "s1"), undefined);
});

// --- listQueueSessions ------------------------------------------------------------------------

test("listQueueSessions: a missing dir -> []", () => {
  assert.deepEqual(listQueueSessions(join(tmpDir("qf-ls-"), "nope")), []);
});

test("listQueueSessions: only <n>.jsonl with a valid session name, sorted", () => {
  const d = tmpDir("qf-ls-");
  for (const n of ["s2.jsonl", "s1.jsonl", "s10.jsonl", "x.tmp", "x.txt", "a b.jsonl", ".hidden.jsonl", "s3.jsonl"]) writeFileSync(join(d, n), "");
  assert.deepEqual(listQueueSessions(d), ["s1", "s10", "s2", "s3"]);
});

// --- lc67 B3b1: addEntry extras -------------------------------------------------------------
test("addEntry extras: title/summary/kind/dependsOn land in the line and fold into an assign", () => {
  const { home, proj } = mkProj();
  const r = add({ home, proj, title: "Added", summary: "Sum", kind: "review", dependsOn: ["t1", "t2"] } as never);
  assert.ok(r.ok);
  const raw = readFileSync(join(queueDir(home), "s1.jsonl"), "utf8");
  const ev = parseQueueLine(raw.trimEnd());
  assert.ok(ev && ev.t === "add");
  if (ev && ev.t === "add") {
    assert.equal(ev.title, "Added");
    assert.equal(ev.summary, "Sum");
    assert.equal(ev.kind, "review");
    assert.deepEqual(ev.dependsOn, ["t1", "t2"]);
  }
  const q = readQueue(queueDir(home), "s1");
  assert.ok(q && q.state === "ok");
  if (q && q.state === "ok") {
    assert.equal(q.q.assigns.length, 1);
    assert.equal(q.q.assigns[0]!.from, "lead");
    assert.equal(q.q.assigns[0]!.entryId, r.id);
    assert.deepEqual(q.q.assigns[0]!.dependsOn, ["t1", "t2"]);
  }
});
test("addEntry extras: any extra without title refused; bad values and self-dependency refused", () => {
  const { home, proj } = mkProj();
  for (const over of [{ summary: "S" }, { kind: "task" }, { dependsOn: ["t1"] }]) {
    assert.deepEqual(add({ home, proj, ...over } as never), { ok: false, why: "a title is required", code: "refused" });
  }
  assert.deepEqual(add({ home, proj, title: "bad\ntitle" } as never), { ok: false, why: "bad title", code: "refused" });
  assert.deepEqual(add({ home, proj, title: "T", summary: "bad\nsum" } as never), { ok: false, why: "bad summary", code: "refused" });
  assert.deepEqual(add({ home, proj, title: "T", kind: "weird" } as never), { ok: false, why: "bad kind", code: "refused" });
  assert.deepEqual(add({ home, proj, title: "T", dependsOn: ["a", "a"] } as never), { ok: false, why: "bad dependencies", code: "refused" });
  assert.deepEqual(add({ home, proj, title: "T", dependsOn: ["lc56-x"] } as never), { ok: false, why: "a task cannot depend on itself", code: "refused" });
});

// --- lc67 b6b: addEntry newId avoids assign ids too ------------------------------------------
test("addEntry: newId avoids assign ids as well as entry ids", () => {
  const { home, proj } = mkProj();
  const qd = queueDir(home);
  assert.equal(ensureQueueDir(qd), "ok");
  const taken = "aaaaaaaa";
  assert.equal(appendQueue(qd, "s1", { t: "assign", id: taken, task: "old", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Old", dir: proj, ts: 1 }), "ok");
  const seq = [taken, "bbbbbbbb"];
  let i = 0;
  const r = add({ home, proj, rand: () => { if (i >= seq.length) throw new Error("rand over"); return seq[i++]!; } });
  assert.ok(r.ok && r.id === "bbbbbbbb", JSON.stringify(r));
});

test("lc85-f2 addEntry: mission is stored on the add line and copied to the assignment; bad mission refused", () => {
  const { home, proj } = mkProj();
  const r = add({ home, proj, title: "Queued work", mission: "Ship release" });
  assert.ok(r.ok, JSON.stringify(r));
  const line = readFileSync(join(queueDir(home), "s1.jsonl"), "utf8").trimEnd().split("\n").at(-1)!;
  const ev = parseQueueLine(line);
  assert.equal(ev?.t === "add" && ev.mission, "Ship release");
  const read = readQueue(queueDir(home), "s1");
  assert.equal(read?.state === "ok" && read.q.assigns[0]!.mission, "Ship release");
  const bad = add({ home, proj, title: "Queued work", mission: "a".repeat(61) });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.why, "bad mission");
  const noTitle = add({ home, proj, mission: "Ship release" });
  assert.equal(noTitle.ok, false);
  if (!noTitle.ok) assert.equal(noTitle.why, "a title is required");
});


test("[lc94-r11fix P0] appendQueue refuses an event whose encoded line does not parse and writes nothing", () => {
  const { home } = mkProj();
  const qd = queueDir(home);
  assert.equal(ensureQueueDir(qd), "ok");
  const badEv: QueueEvent = { t: "add", id: "aaaaaaaa", worker: "backend", brief: "/p/b.md", task: "b", dir: "/p", by: "lead", ts: 1, title: "T", dependsOn: [] };
  assert.equal(parseQueueLine(encodeQueueEvent(badEv)), undefined, "dependsOn: [] is an unreadable line");
  assert.equal(appendQueue(qd, "s1", badEv), "failed");
  assert.ok(!existsSync(join(qd, "s1.jsonl")), "nothing was appended");
  assert.equal(appendQueue(qd, "s1", { t: "add", id: "aaaaaaaa", worker: "backend", brief: "/p/b.md", task: "b", dir: "/p", by: "lead", ts: 1, title: "T" }), "ok");
});
