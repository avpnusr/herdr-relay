// lc98-w4a: the mission work store - temp dirs only, injected uid, no network, no clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { queueDir } from "./queuefile.ts";
import {
  WORK_LOG_MAX_BYTES, WORK_LOG_NEAR_FULL_BYTES, createWorkStore, workDir,
} from "./workstore.ts";
import {
  WORK_LINE_MAX, encodeWorkEvent, foldWork, type WorkEvent, type WorkReview,
} from "../shared/work.ts";

const UID = process.getuid?.() ?? 0;
const T = 1_765_950_000_000;
const OP = "0123456789abcdef";
const M = "m-1a2b3c4d";
const A1 = "aaaaaa01";
const A2 = "aaaaaa02";
const ASK = "bbbbbb01";
const SHA1 = "1".repeat(64);
const SHA2 = "2".repeat(64);

const createEv = (over: Partial<Extract<WorkEvent, { t: "mission.create" }>> = {}): WorkEvent => ({
  t: "mission.create", ts: T, op: OP, id: M, title: "Ship it", objective: "Make the release",
  criteria: ["Tests pass"], ideas: [A1], labels: ["Ship"], ...over,
});
const editEv = (over: Partial<Extract<WorkEvent, { t: "mission.edit" }>> = {}): WorkEvent => ({
  t: "mission.edit", ts: T + 1, op: "1111111111111111", id: M, rev: 1, title: "Ship it now", ...over,
});
const stateEv = (over: Partial<Extract<WorkEvent, { t: "mission.state" }>> = {}): WorkEvent => ({
  t: "mission.state", ts: T + 2, op: "2222222222222222", id: M, to: "completed", ...over,
});
const requestEv = (over: Partial<Extract<WorkEvent, { t: "request" }>> = {}): WorkEvent => ({
  t: "request", ts: T + 3, op: "3333333333333333", hash: SHA1, planned: [A1], ...over,
});
const briefEv = (over: Partial<Extract<WorkEvent, { t: "brief" }>> = {}): WorkEvent => ({
  t: "brief", ts: T + 4, op: "4444444444444444", a: A1, sha: SHA1, ...over,
});
const reviewEv = (over: Partial<Extract<WorkEvent, { t: "review" }>> = {}): WorkEvent => ({
  t: "review", ts: T + 5, op: "5555555555555555", a: A1, rev: 1, digest: SHA2, verdict: "approved", ...over,
});
const decisionEv = (over: Partial<Extract<WorkEvent, { t: "decision" }>> = {}): WorkEvent => ({
  t: "decision", ts: T + 6, op: "6666666666666666", ask: ASK, task: "w3f9a2c1d-backend", text: "Use option A", ...over,
});

const mk = () => {
  const home = tmpDir("hw-work-home-");
  const dir = workDir(home);
  const logs: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const store = createWorkStore({ dir, uid: UID, log: (event, fields) => logs.push({ event, fields }) });
  return { home, dir, logs, store };
};

const emptyFold = () => ({ missions: [], requests: [], briefs: [], reviews: [], decisions: [], skipped: 0 });
const prepDirs = (dir: string, session: string): string => {
  const sd = join(dir, session);
  mkdirSync(sd, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  chmodSync(sd, 0o700);
  return sd;
};
const logPath = (dir: string, session: string): string => join(dir, session, "log.jsonl");
const writeLog = (dir: string, session: string, text: string | Buffer): string => {
  const p = logPath(dir, session);
  prepDirs(dir, session);
  writeFileSync(p, text, { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
};
/** A valid first line plus one terminated invalid filler line, padded to exactly `size` bytes. */
const fillLog = (dir: string, session: string, size: number): string => {
  const head = encodeWorkEvent(createEv());
  const headLen = Buffer.byteLength(head, "utf8");
  const rest = size - headLen;
  let tail: Buffer;
  if (rest === 0) tail = Buffer.alloc(0);
  else if (rest === 1) tail = Buffer.from("\n", "utf8");
  else tail = Buffer.concat([Buffer.from("x".repeat(rest - 1), "utf8"), Buffer.from("\n", "utf8")]);
  return writeLog(dir, session, Buffer.concat([Buffer.from(head, "utf8"), tail]));
};
const fresh = (dir: string) => createWorkStore({ dir, uid: UID });
const sameAsDisk = (store: ReturnType<typeof createWorkStore>, dir: string, session = "shop"): void => {
  const disk = readFileSync(logPath(dir, session), "utf8");
  assert.deepEqual(store.read(session), fresh(dir).read(session), "cache matches a fresh fold");
  assert.deepEqual((store.read(session) as any).fold, foldWork(disk), "fold matches foldWork of the file");
};

test("[lc98-w4a] workDir is the work folder beside the queue dir; layout, modes and restart", () => {
  const f = mk();
  assert.equal(f.dir, `${f.home}/.local/share/herdr-webui/work`);
  assert.equal(f.dir, `${dirname(queueDir(f.home))}/work`);
  assert.equal(workDir(f.home), f.dir);
  // read on a missing session is an empty ok fold and creates nothing
  assert.deepEqual(f.store.read("shop"), { ok: true, fold: emptyFold(), size: 0, nearFull: false });
  assert.equal(existsSync(f.dir), false, "read never creates the work dir");
  assert.equal(f.store.nearFull("shop"), false);
  assert.equal(f.store.size("shop"), 0);
  // invalid sessions never build a path or create anything
  for (const bad of ["", "../x", "a/b", "a b", "a".repeat(80)]) {
    assert.equal(f.store.append(bad, createEv()), "failed", `append ${JSON.stringify(bad)}`);
    assert.deepEqual(f.store.read(bad), { ok: false, code: "bad" });
    assert.equal(f.store.requestByOp(bad, OP), undefined);
    assert.equal(f.store.briefSha(bad, A1), undefined);
    assert.equal(f.store.isOwnerEntry(bad, A1), false);
    assert.deepEqual(f.store.reviewsOf(bad, A1), []);
  }
  assert.equal(existsSync(f.dir), false, "bad sessions created nothing");
  // first append creates work/shop/log.jsonl with 0700/0600 and one exact encoded line
  const oldUmask = process.umask(0o000);
  try { assert.equal(f.store.append("shop", createEv()), "ok"); } finally { process.umask(oldUmask); }
  assert.equal(lstatSync(f.dir).mode & 0o777, 0o700, "work dir 0700");
  assert.equal(lstatSync(join(f.dir, "shop")).mode & 0o777, 0o700, "session dir 0700");
  assert.equal(lstatSync(logPath(f.dir, "shop")).mode & 0o777, 0o600, "log 0600");
  assert.equal(readFileSync(logPath(f.dir, "shop"), "utf8"), encodeWorkEvent(createEv()), "one encoded line");
  // restart reads the same fold back
  assert.deepEqual(fresh(f.dir).read("shop").ok && (fresh(f.dir).read("shop") as any).fold, foldWork(readFileSync(logPath(f.dir, "shop"), "utf8")));
  assert.equal((fresh(f.dir).read("shop") as any).fold.missions[0].title, "Ship it");
  // sessions are isolated
  assert.equal(f.store.append("docs", requestEv()), "ok");
  assert.equal(f.store.isOwnerEntry("docs", A1), true);
  assert.equal(f.store.isOwnerEntry("shop", A1), false);
});

test("[lc98-w4a] append folds every event type in memory and stays equal to a fresh fold", () => {
  const f = mk();
  const events: WorkEvent[] = [
    createEv(),
    createEv({ title: "Second create ignored" }), // duplicate create: first wins
    editEv({ title: "Ship it well", criteria: ["Tests pass", "Docs work"] }),
    editEv({ rev: 1, title: "Stale edit ignored" }), // stale base revision
    stateEv(),
    requestEv({ planned: [A1, A2] }),
    briefEv({ sha: SHA1, ts: T + 4 }),
    briefEv({ sha: SHA2, ts: T + 5, op: "7777777777777777" }),
    reviewEv({ verdict: "approved", note: "Looks good" }),
    reviewEv({ verdict: "changes", note: "Fix it", ts: T + 6, op: "8888888888888888" }),
    decisionEv(),
    decisionEv({ ask: ASK, task: undefined, text: "Second decision", ts: T + 7, op: "9999999999999999" } as any),
  ];
  for (const e of events) {
    assert.equal(f.store.append("shop", e), "ok", `append ${e.t}`);
    sameAsDisk(f.store, f.dir);
    assert.deepEqual(f.store.size("shop"), Buffer.byteLength(readFileSync(logPath(f.dir, "shop"), "utf8"), "utf8"));
  }
  const r = f.store.read("shop");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.fold.missions.length, 1);
  assert.equal(r.fold.missions[0]!.title, "Ship it well");
  assert.equal(r.fold.missions[0]!.rev, 2);
  assert.equal(r.fold.missions[0]!.state, "completed");
  assert.deepEqual(r.fold.missions[0]!.criteria, ["Tests pass", "Docs work"]);
  assert.equal(r.fold.requests.length, 1);
  assert.equal(r.fold.briefs.length, 2);
  assert.equal(r.fold.reviews.length, 2);
  assert.equal(r.fold.decisions.length, 2);
  assert.equal(r.fold.skipped, 0, "inserted events were all valid");
  // read is a defensive copy
  r.fold.missions[0]!.labels.push("Mutated");
  assert.deepEqual(f.store.read("shop").ok && (f.store.read("shop") as any).fold.missions[0].labels, ["Ship"]);
});

test("[lc98-w4a] append refuses events the parser refuses and writes nothing", () => {
  const f = mk();
  const bads: unknown[] = [
    { ...createEv(), title: "x".repeat(81) },
    { ...createEv(), objective: "x".repeat(2001) },
    { ...createEv(), id: "m-xyz" },
    { ...createEv(), ts: -1 },
    { ...createEv(), op: "XYZ" },
    { ...reviewEv(), verdict: "maybe" },
    { ...reviewEv(), verdict: "changes", note: undefined },
    { ...decisionEv(), text: "x".repeat(201) },
    { t: "nope", ts: T, op: OP },
    null,
    "line",
  ];
  for (const bad of bads) {
    assert.equal(f.store.append("shop", bad as WorkEvent), "failed");
  }
  assert.equal(existsSync(f.dir), false, "nothing was created by refused events");
  assert.deepEqual(f.store.read("shop"), { ok: true, fold: emptyFold(), size: 0, nearFull: false });
  // valid line then a refused event: the file is unchanged
  assert.equal(f.store.append("shop", createEv()), "ok");
  const before = readFileSync(logPath(f.dir, "shop"));
  assert.equal(f.store.append("shop", { ...reviewEv(), digest: "abc" } as any), "failed");
  assert.deepEqual(readFileSync(logPath(f.dir, "shop")), before, "refused event wrote nothing");
});

test("[lc98-w4a] caps: nearFull at 80 %, full at 16 MiB, boundary exact, size never beyond cap", () => {
  assert.equal(WORK_LOG_MAX_BYTES, 16 * 1024 * 1024);
  assert.equal(WORK_LOG_NEAR_FULL_BYTES, Math.floor(WORK_LOG_MAX_BYTES * 0.8));
  const near = WORK_LOG_NEAR_FULL_BYTES;
  // below nearFull
  const f1 = mk();
  fillLog(f1.dir, "shop", near - 1);
  assert.equal(f1.store.read("shop").ok, true);
  assert.equal(f1.store.nearFull("shop"), false, "80 % - 1 is not near full");
  assert.equal(f1.store.size("shop"), near - 1);
  // at nearFull
  const f2 = mk();
  fillLog(f2.dir, "shop", near);
  assert.equal(f2.store.read("shop").ok, true);
  assert.equal(f2.store.nearFull("shop"), true, "exactly 80 % is near full");
  assert.equal(f2.store.append("shop", briefEv()), "ok", "near full still writes");
  assert.equal(f2.store.nearFull("shop"), true);
  // over cap on disk is corrupt, not full; never appended or overwritten
  const fBig = mk();
  const big = fillLog(fBig.dir, "shop", WORK_LOG_MAX_BYTES);
  truncateSync(big, WORK_LOG_MAX_BYTES + 1);
  assert.deepEqual(fBig.store.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(fBig.store.append("shop", briefEv()), "corrupt");
  assert.equal(lstatSync(big).size, WORK_LOG_MAX_BYTES + 1, "too-large file untouched");
  // a line that does not fit -> full, file unchanged
  const f3 = mk();
  const head = encodeWorkEvent(createEv());
  const headLen = Buffer.byteLength(head, "utf8");
  const lineLen = Buffer.byteLength(encodeWorkEvent(briefEv()), "utf8");
  // existing file ends with newline, so no prefix byte; leave 1 byte too little for the brief line
  const size3 = WORK_LOG_MAX_BYTES - lineLen + 1;
  assert.ok(size3 > headLen);
  fillLog(f3.dir, "shop", size3);
  const p3 = logPath(f3.dir, "shop");
  const before3 = readFileSync(p3);
  assert.equal(f3.store.append("shop", briefEv()), "full");
  assert.deepEqual(readFileSync(p3), before3, "full wrote nothing");
  assert.equal(f3.store.nearFull("shop"), true);
  // exact fit -> ok, size exactly cap, then next line full
  const f4 = mk();
  const size4 = WORK_LOG_MAX_BYTES - lineLen;
  fillLog(f4.dir, "shop", size4);
  assert.equal(f4.store.append("shop", briefEv()), "ok", "a line ending exactly at the cap fits");
  assert.equal(lstatSync(logPath(f4.dir, "shop")).size, WORK_LOG_MAX_BYTES);
  assert.equal(f4.store.size("shop"), WORK_LOG_MAX_BYTES);
  assert.equal(f4.store.nearFull("shop"), true);
  sameAsDisk(f4.store, f4.dir);
  assert.equal(f4.store.append("shop", briefEv()), "full", "at the cap every write is full");
});

test("[lc98-w4a] a half line at the end never glues to the next append", () => {
  // crash with a partial JSON line at the end; a fresh store appends after a newline
  const f = mk();
  assert.equal(f.store.append("shop", createEv()), "ok");
  const p = logPath(f.dir, "shop");
  appendFileSync(p, '{"t":"brief","ts":', { encoding: "utf8" });
  const restarted = fresh(f.dir);
  const before = restarted.read("shop");
  assert.equal(before.ok, true);
  if (before.ok) {
    assert.equal(before.fold.missions.length, 1);
    assert.equal(before.fold.briefs.length, 0, "the unterminated tail is not folded");
  }
  assert.equal(restarted.append("shop", briefEv()), "ok");
  const lines = readFileSync(p, "utf8").split("\n");
  assert.equal(lines.length, 4, "3 terminated lines plus the empty tail");
  assert.equal(lines[1], '{"t":"brief","ts":', "half line stays on its own line");
  assert.notEqual(lines[2], '{"t":"brief","ts":' + encodeWorkEvent(briefEv()).trimEnd(), "no glue");
  assert.deepEqual(foldWork(readFileSync(p, "utf8")).briefs.length, 1, "the new line parses");
  sameAsDisk(restarted, f.dir);
  assert.equal((restarted.read("shop") as any).fold.skipped, 1, "the terminated half line is skipped");
  // a complete JSON line without a trailing LF is also not glued: once terminated, it counts
  const g = mk();
  assert.equal(g.store.append("shop", createEv()), "ok");
  const gp = logPath(g.dir, "shop");
  appendFileSync(gp, " " + encodeWorkEvent(briefEv()).trimEnd(), { encoding: "utf8" }); // no LF at the end
  const g2 = fresh(g.dir);
  assert.equal((g2.read("shop") as any).fold.briefs.length, 0, "unterminated valid line not folded yet");
  assert.equal(g2.append("shop", requestEv()), "ok");
  assert.equal((g2.read("shop") as any).fold.briefs.length, 1, "terminating the old line activates it");
  sameAsDisk(g2, g.dir);
});

test("[lc98-w4a] unsafe files and dirs are corrupt: never overwritten, never appended to, queries fail closed", () => {
  const mkCorrupt = (make: (dir: string, sessionDir: string) => void) => {
    const f = mk();
    const sd = prepDirs(f.dir, "shop");
    make(f.dir, sd);
    assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" });
    const p = logPath(f.dir, "shop");
    let before: Buffer | undefined;
    try { before = lstatSync(p).isFile() ? readFileSync(p) : undefined; } catch { /* none */ }
    assert.equal(f.store.append("shop", createEv()), "corrupt");
    assert.equal(f.store.requestByOp("shop", OP), undefined);
    assert.equal(f.store.briefSha("shop", A1), undefined);
    assert.equal(f.store.isOwnerEntry("shop", A1), false);
    assert.deepEqual(f.store.reviewsOf("shop", A1), []);
    assert.equal(f.store.nearFull("shop"), false);
    if (before !== undefined) assert.deepEqual(readFileSync(p), before, "corrupt file was not modified");
    return f;
  };
  // symlink log -> target untouched
  const target = join(tmpDir("hw-work-target-"), "target.jsonl");
  writeFileSync(target, encodeWorkEvent(createEv()), { mode: 0o600 });
  const beforeTarget = readFileSync(target);
  const fs = mkCorrupt((dir, sd) => { symlinkSync(target, join(sd, "log.jsonl")); });
  assert.deepEqual(readFileSync(target), beforeTarget, "symlink target untouched");
  assert.ok(fs.logs.some((l) => l.event === "work_read_failed" && l.fields.reason === "corrupt"));
  assert.equal(JSON.stringify(fs.logs).includes("shop"), false, "logs never echo the session or content");
  assert.equal(JSON.stringify(fs.logs).includes("Ship it"), false, "no content in logs");
  // wrong mode on the file
  const fm = mk();
  const fmPath = writeLog(fm.dir, "shop", encodeWorkEvent(createEv()));
  chmodSync(fmPath, 0o644);
  assert.deepEqual(fm.store.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(fm.store.append("shop", briefEv()), "corrupt");
  assert.ok(readFileSync(fmPath, "utf8").includes("Ship it"), "file not replaced");
  chmodSync(fmPath, 0o600);
  // a loaded store notices a file made unreadable after load: corrupt, never appended
  const fpost = mk();
  assert.equal(fpost.store.append("shop", createEv()), "ok");
  const ppost = logPath(fpost.dir, "shop");
  const beforePost = readFileSync(ppost);
  chmodSync(ppost, 0o000);
  assert.equal(fpost.store.append("shop", briefEv()), "corrupt");
  chmodSync(ppost, 0o600);
  assert.deepEqual(readFileSync(ppost), beforePost, "unreadable file not modified");
  // wrong mode on the session dir and on the root dir
  const fd1 = mk();
  const fd1s = prepDirs(fd1.dir, "shop");
  writeFileSync(logPath(fd1.dir, "shop"), encodeWorkEvent(createEv()), { mode: 0o600 });
  chmodSync(fd1s, 0o755);
  assert.deepEqual(fd1.store.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(fd1.store.append("shop", briefEv()), "corrupt");
  const fd2 = mk();
  prepDirs(fd2.dir, "shop");
  writeFileSync(logPath(fd2.dir, "shop"), encodeWorkEvent(createEv()), { mode: 0o600 });
  chmodSync(fd2.dir, 0o755);
  assert.deepEqual(fd2.store.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(fd2.store.append("shop", briefEv()), "corrupt");
  // symlinked session dir and symlinked root dir
  const elsewhere = join(tmpDir("hw-work-else-"), "else");
  mkdirSync(elsewhere, { mode: 0o700 });
  writeFileSync(join(elsewhere, "log.jsonl"), encodeWorkEvent(createEv()), { mode: 0o600 });
  const fsym = mk();
  mkdirSync(fsym.dir, { recursive: true, mode: 0o700 });
  chmodSync(fsym.dir, 0o700);
  symlinkSync(elsewhere, join(fsym.dir, "shop"));
  assert.deepEqual(fsym.store.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(fsym.store.append("shop", briefEv()), "corrupt");
  const rootTarget = join(tmpDir("hw-work-root-target-"), "work");
  mkdirSync(rootTarget, { mode: 0o700 });
  const linkRoot = join(tmpDir("hw-work-root-link-"), "work");
  symlinkSync(rootTarget, linkRoot);
  const flink = createWorkStore({ dir: linkRoot, uid: UID });
  assert.deepEqual(flink.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(flink.append("shop", createEv()), "corrupt");
  assert.deepEqual(readdirSync(rootTarget), [], "symlinked root untouched");
  // foreign owner (injected uid)
  const ff = mk();
  writeLog(ff.dir, "shop", encodeWorkEvent(createEv()));
  const foreign = createWorkStore({ dir: ff.dir, uid: UID + 1 });
  assert.deepEqual(foreign.read("shop"), { ok: false, code: "corrupt" });
  assert.equal(foreign.append("shop", briefEv()), "corrupt");
  // directory at the log path and invalid UTF-8
  mkCorrupt((_dir, sd) => { mkdirSync(join(sd, "log.jsonl"), { mode: 0o700 }); });
  mkCorrupt((_dir, sd) => { writeFileSync(join(sd, "log.jsonl"), Buffer.from([0xff, 0xfe, 0x00, 0x0a]), { mode: 0o600 }); });
  // a bad JSON line in an otherwise safe file is skipped, not corrupt
  const fj = mk();
  writeLog(fj.dir, "shop", `${encodeWorkEvent(createEv())}not json\n${encodeWorkEvent(briefEv())}`);
  const jr = fj.store.read("shop");
  assert.equal(jr.ok, true);
  if (jr.ok) {
    assert.equal(jr.fold.missions.length, 1);
    assert.equal(jr.fold.briefs.length, 1);
    assert.equal(jr.fold.skipped, 1);
  }
  assert.equal(fj.store.append("shop", requestEv()), "ok");
  sameAsDisk(fj.store, fj.dir);
});
test("[lc98-w4a] queries: requestByOp, briefSha newest, isOwnerEntry, reviewsOf and defensive copies", () => {
  const f = mk();
  assert.equal(f.store.requestByOp("shop", OP), undefined);
  assert.equal(f.store.briefSha("shop", A1), undefined);
  assert.equal(f.store.isOwnerEntry("shop", A1), false);
  assert.deepEqual(f.store.reviewsOf("shop", A1), []);
  const r1 = requestEv({ op: "aaaaaaaaaaaaaaaa", planned: [A1] });
  const r2 = requestEv({ op: "bbbbbbbbbbbbbbbb", planned: [A2], hash: SHA2 });
  assert.equal(f.store.append("shop", r1), "ok");
  assert.equal(f.store.append("shop", r2), "ok");
  assert.deepEqual(f.store.requestByOp("shop", "aaaaaaaaaaaaaaaa"), { ts: T + 3, op: "aaaaaaaaaaaaaaaa", hash: SHA1, planned: [A1] });
  assert.deepEqual(f.store.requestByOp("shop", "bbbbbbbbbbbbbbbb"), { ts: T + 3, op: "bbbbbbbbbbbbbbbb", hash: SHA2, planned: [A2] });
  assert.equal(f.store.requestByOp("shop", "cccccccccccccccc"), undefined);
  assert.equal(f.store.isOwnerEntry("shop", A1), true);
  assert.equal(f.store.isOwnerEntry("shop", A2), true);
  assert.equal(f.store.isOwnerEntry("shop", "dddddddd"), false);
  // newest brief wins, per assignment and per session
  assert.equal(f.store.append("shop", briefEv({ sha: SHA1, ts: T + 4, op: "4444444444444444" })), "ok");
  assert.equal(f.store.append("shop", briefEv({ sha: SHA2, ts: T + 10, op: "4545454545454545" })), "ok");
  assert.equal(f.store.append("shop", briefEv({ a: A2, sha: SHA1, ts: T + 20 })), "ok");
  assert.equal(f.store.briefSha("shop", A1), SHA2);
  assert.equal(f.store.briefSha("shop", A2), SHA1);
  assert.equal(f.store.briefSha("shop", "eeeeeeee"), undefined);
  // owner reviews per assignment, in order, bad note rules already in the log
  assert.equal(f.store.append("shop", reviewEv({ verdict: "changes", note: "Fix it" })), "ok");
  assert.equal(f.store.append("shop", reviewEv({ verdict: "approved", ts: T + 9, op: "5656565656565656" })), "ok");
  assert.equal(f.store.append("shop", reviewEv({ a: A2, verdict: "approved", digest: SHA1 })), "ok");
  const revs: WorkReview[] = f.store.reviewsOf("shop", A1);
  assert.equal(revs.length, 2);
  assert.equal(revs[0]!.verdict, "changes");
  assert.equal(revs[0]!.note, "Fix it");
  assert.equal(revs[1]!.verdict, "approved");
  assert.equal(f.store.reviewsOf("shop", A2).length, 1);
  assert.deepEqual(f.store.reviewsOf("shop", "eeeeeeee"), []);
  // copies are defensive
  const q = f.store.requestByOp("shop", "aaaaaaaaaaaaaaaa")!;
  q.planned.push("Mutated");
  assert.deepEqual(f.store.requestByOp("shop", "aaaaaaaaaaaaaaaa")!.planned, [A1]);
  revs[0]!.note = "Mutated";
  assert.equal(f.store.reviewsOf("shop", A1)[0]!.note, "Fix it");
  // other sessions see nothing
  assert.equal(f.store.isOwnerEntry("docs", A1), false);
  assert.equal(f.store.briefSha("docs", A1), undefined);
  assert.deepEqual(f.store.reviewsOf("docs", A1), []);
});

test("[lc98-w4d F3] append fails and drops the cache when the file size differs from the remembered one", () => {
  const f = mk();
  assert.equal(f.store.append("shop", createEv()), "ok");
  const p = logPath(f.dir, "shop");
  const before = readFileSync(p, "utf8");
  appendFileSync(p, encodeWorkEvent(requestEv()), { mode: 0o600 });
  const r = f.store.append("shop", briefEv());
  assert.equal(r, "failed", "size mismatch refuses the append");
  const freshRead = f.store.read("shop");
  assert.equal(freshRead.ok, true);
  assert.equal(freshRead.ok && freshRead.fold.requests.length, 1, "cache was dropped and the re-read sees the external line");
  assert.equal(f.store.size("shop"), readFileSync(p).length);
  assert.equal(f.store.append("shop", briefEv()), "ok", "the next append works on the fresh fold");
  assert.equal(readFileSync(p, "utf8").startsWith(before), true);
});

test("[lc98-w4e] text returns the raw log bytes of the session, \"\" when absent, undefined when bad", () => {
  const f = mk();
  assert.equal(f.store.text("shop"), "");
  assert.equal(f.store.text("../x"), undefined);
  assert.equal(f.store.append("shop", requestEv()), "ok");
  assert.equal(f.store.append("shop", briefEv()), "ok");
  const raw = readFileSync(logPath(f.dir, "shop"), "utf8");
  assert.equal(f.store.text("shop"), raw);
  assert.equal(f.store.text("other"), "");
});
