// lc98-w3a: addEntry caller split (pane / owner / review), new queue keys, deliveryNames, isClosed caps.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addEntry, appendQueue, deliveryNames, ensureQueueDir, readQueue, queueWorkers, readRecord } from "./queuefile.ts";
import { parseQueueLine, foldQueue, openEntries, isClosed, type QueueEvent } from "../shared/queue.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";

const NOW = 1_766_000_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
});

const ROLE_PANES: Record<string, string> = {
  backend: "w1:p5", frontend: "w1:p6", tests: "w1:p7", debugger: "w1:p8",
  docs: "w1:p9", architect: "w1:p10", reviewer: "w1:p11",
};

const mk = () => {
  const root = realpathSync(tmpDir("w3a-qf-"));
  roots.push(root);
  const dir = join(root, "queue");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const roles = Object.fromEntries(Object.entries(ROLE_PANES).map(([r, pane]) => [r, { pane, terminal: `term_${r}` }]));
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles,
  }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  const recDir = join(root, "teams", "s1");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  const file = join(recDir, "record.json");
  const rec = (members: Member[], over: Record<string, unknown> = {}): TeamRecord => {
    const r = {
      v: 1, session: "s1", dir: proj, prefix: "team", rev: 1, order: members.map((m) => m.key), sort: "manual",
      lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [], ...over,
    } as unknown as TeamRecord;
    assert.notEqual(parseRecord(JSON.parse(JSON.stringify(r))), null, "fixture record valid");
    writeFileSync(file, JSON.stringify(r), { mode: 0o600 });
    return r;
  };
  const brief = (name: string, text = "# brief\n"): string => {
    const p = join(proj, ".herdr-team", "briefs", `${name}.md`);
    writeFileSync(p, text, { mode: 0o600 });
    return p;
  };
  const log = (): string => {
    try { return readFileSync(join(dir, "s1.jsonl"), "utf8"); } catch { return ""; }
  };
  const q = () => {
    const r = readQueue(dir, "s1");
    assert.ok(r !== undefined && r.state === "ok");
    return r.q;
  };
  return { root, dir, proj, recDir, file, rec, brief, log, q };
};

const base = (f: ReturnType<typeof mk>, over: Record<string, unknown> = {}) => ({
  dir: f.dir, session: "s1", worker: "backend", briefPath: f.brief("base"), by: "lead" as const, now: NOW,
  caller: { owner: true as const }, title: "A task", ...over,
});

const lastEvent = (f: ReturnType<typeof mk>): QueueEvent => {
  const line = f.log().trimEnd().split("\n").at(-1)!;
  const ev = parseQueueLine(line);
  assert.ok(ev !== undefined, `line parses: ${line}`);
  return ev;
};

// ---------------------------------------------------------------- step 1: addEntry owner / review

test("[lc98-w3a] owner caller: lead, read-only and write members allowed; owner:true and every new key land in the add line", () => {
  const f = mk();
  f.rec([member("backend"), member("docs", { access: "read" }), member("architect", { access: "read" })]);
  const r = addEntry(base(f, {
    worker: "lead", briefPath: f.brief("wlead"), title: "Coordinate", summary: "Sum", mission: "m-12345678",
    parent: "p-1", pri: "high", immediate: true, approval: true, review: "architect", revises: "aaaaaaaa", replaces: "bbbbbbbb",
  }) as never);
  assert.equal(r.ok, true, JSON.stringify(r));
  const ev = lastEvent(f);
  assert.equal(ev.t, "add");
  if (ev.t === "add") {
    assert.equal(ev.owner, true);
    assert.equal(ev.worker, "lead");
    assert.equal(ev.parent, "p-1");
    assert.equal(ev.pri, "high");
    assert.equal(ev.now, true);
    assert.equal(ev.approval, true);
    assert.equal(ev.review, "architect");
    assert.equal(ev.revises, "aaaaaaaa");
    assert.equal(ev.replaces, "bbbbbbbb");
    assert.equal(ev.by, "lead");
  }
  // the fold makes a lead assignment only because owner:true is on the line
  const q = f.q();
  const a = q.assigns.find((x) => x.worker === "lead");
  assert.ok(a !== undefined, "lead add with owner:true becomes an assignment");
  assert.equal(a.owner, true);
  assert.equal(a.parent, "p-1");
  assert.equal(a.pri, "high");
  assert.equal(a.now, true);
  assert.equal(a.approval, true);
  assert.equal(a.review, "architect");
  assert.equal(a.revises, "aaaaaaaa");
  assert.equal(a.replaces, "bbbbbbbb");

  // read-only member allowed for an owner caller
  const d = addEntry(base(f, { worker: "docs", briefPath: f.brief("rdoc"), title: "Read" }) as never);
  assert.equal(d.ok, true, JSON.stringify(d));
  const dEv = lastEvent(f);
  assert.equal(dEv.t === "add" && dEv.owner === true, true);

  // the shorthand `now: true` (with an explicit timestamp in `at`) is accepted too
  const im = addEntry(base(f, { briefPath: f.brief("imm"), now: true, at: NOW, title: "Immediate" }) as never);
  assert.equal(im.ok, true, JSON.stringify(im));
  const ev2 = lastEvent(f);
  assert.equal(ev2.t === "add" && ev2.now === true && ev2.ts === NOW, true);
});

test("[lc98-w3a] owner caller needs a team record and takes the project dir only from that record (S4)", () => {
  const f = mk();
  // no record yet: owner path refused (the pane path keeps working without one)
  const noRec = addEntry(base(f, { briefPath: f.brief("norec"), title: "No record" }) as never);
  assert.equal(noRec.ok, false);
  if (!noRec.ok) assert.equal(noRec.code, "refused");
  assert.equal(f.log(), "");
  assert.equal(addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.brief("pane"), pane: "w1:p1", by: "lead", now: NOW }).ok, true, "pane path unchanged");

  // a record for projA; a forged brief path in projB (which has its own valid state.json) is refused
  f.rec([member("backend")]);
  const other = join(f.root, "other");
  mkdirSync(join(other, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(other, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: other, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_backend" } },
  }), { mode: 0o600 });
  const forged = join(other, ".herdr-team", "briefs", "forged.md");
  writeFileSync(forged, "# brief\n", { mode: 0o600 });
  const before = f.log();
  const r = addEntry(base(f, { briefPath: forged, title: "Forged" }) as never);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "refused");
  assert.equal(f.log(), before, "nothing written for a brief outside the record project dir");

  // the record dir itself being another project does not matter: it is the only source, and state.json must agree
  f.rec([member("backend")], { dir: other });
  const stateMismatch = addEntry(base(f, { briefPath: f.brief("mismatch"), title: "Mismatch" }) as never);
  assert.equal(stateMismatch.ok, false);
  if (!stateMismatch.ok) assert.equal(stateMismatch.code, "refused");
});

test("[lc98-w3a] owner caller: leaving, foreign, unknown and bad record are refused", () => {
  const f = mk();
  f.rec([
    member("backend"), member("docs", { access: "read" }), member("tests", { state: "leaving" }),
    member("reviewer", { foreign: true }),
  ]);
  const refused = (over: Record<string, unknown>) => {
    const r = addEntry(base(f, { briefPath: f.brief(`x${Math.random().toString(16).slice(2, 8)}`), ...over }) as never);
    return r.ok ? "ok" : `${r.code}:${r.why}`;
  };
  assert.match(refused({ worker: "tests" }), /^refused:this member is leaving/);
  assert.match(refused({ worker: "reviewer" }), /^refused:unknown role/);
  assert.match(refused({ worker: "nobody" }), /^refused:unknown role/);
  // unusable record
  writeFileSync(f.file, "[]", { mode: 0o600 });
  assert.match(refused({ worker: "backend", briefPath: f.brief("unusable"), title: "U" }), /^refused:team record unusable/);
});

test("[lc98-w3a] new optional fields are validated strictly; title still required with any extra", () => {
  const f = mk();
  f.rec([member("backend"), member("docs", { access: "read" })]);
  const cases: [Record<string, unknown>, string][] = [
    [{ title: "T", parent: "bad parent" }, "bad parent"],
    [{ title: "T", pri: "urgent" }, "bad priority"],
    [{ title: "T", immediate: false }, "bad now"],
    [{ title: "T", approval: false }, "bad approval"],
    [{ title: "T", review: "bad reviewer" }, "bad review"],
    [{ title: "T", revises: "xyz" }, "bad revises"],
    [{ title: "T", replaces: "123" }, "bad replaces"],
    [{ title: "T", review: "backend" }, "reviewer cannot be the assignee"],
    [{ title: undefined, summary: "S" }, "a title is required"],
    [{ title: undefined, parent: "p-1" }, "a title is required"],
    [{ title: undefined, pri: "high" }, "a title is required"],
    [{ title: undefined, approval: true }, "a title is required"],
  ];
  for (const [over, why] of cases) {
    const r = addEntry(base(f, { briefPath: f.brief(`v${Math.random().toString(16).slice(2, 8)}`), ...over }) as never);
    assert.equal(r.ok, false, JSON.stringify(over));
    if (!r.ok) assert.equal(r.why, why, JSON.stringify(over));
  }
  // a plain pane caller can pass parent too (Buzz's CLI add --parent sends it here)
  const pane = addEntry({
    dir: f.dir, session: "s1", worker: "backend", briefPath: f.brief("part"), pane: "w1:p1", by: "lead", now: NOW,
    title: "Part", parent: "p-1",
  });
  assert.equal(pane.ok, true, JSON.stringify(pane));
  const ev = lastEvent(f);
  assert.equal(ev.t === "add" && ev.parent === "p-1" && ev.owner === undefined, true, "pane path has no owner key");
});

test("[lc98-w3a] review caller: kind review only, reviewer != worker, and reviewer must be the owner's chosen reviewer (S5)", () => {
  const f = mk();
  f.rec([member("backend"), member("architect", { access: "read" }), member("reviewer", { access: "read" }), member("docs", { access: "read" })]);
  const target = addEntry(base(f, {
    briefPath: f.brief("t1"), title: "Task one", review: "architect",
  }) as never);
  assert.equal(target.ok, true, JSON.stringify(target));
  const id = target.ok ? target.id : "";
  const review = (over: Record<string, unknown> = {}) => addEntry({
    dir: f.dir, session: "s1", worker: "architect", briefPath: f.brief(`rv${Math.random().toString(16).slice(2, 8)}`),
    by: "lead", now: NOW, caller: { review: id }, title: "Review one", kind: "review", ...over,
  } as never);

  // wrong reviewer (docs, not the chosen architect)
  const wrong = review({ worker: "docs" });
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.code, "refused");
  // reviewer = worker of the target: a hand-written target (addEntry itself refuses review=worker)
  assert.equal(appendQueue(f.dir, "s1", {
    t: "assign", id: "eeeeeee1", task: "t9", worker: "backend", from: "lead", by: "lead", kind: "task",
    title: "Forged target", dir: f.proj, ts: NOW, review: "backend",
  }), "ok");
  const self = addEntry({
    dir: f.dir, session: "s1", worker: "backend", briefPath: f.brief("rself"), by: "lead", now: NOW,
    caller: { review: "eeeeeee1" }, title: "Self review", kind: "review",
  } as never);
  assert.equal(self.ok, false);
  if (!self.ok) assert.equal(self.code, "refused");
  // kind task / missing kind refused for the review caller
  for (const over of [{ kind: "task" }, { kind: undefined }]) {
    const r = review(over);
    assert.equal(r.ok, false, JSON.stringify(over));
    if (!r.ok) assert.equal(r.code, "refused");
  }
  // unknown target refused
  const unk = addEntry({
    dir: f.dir, session: "s1", worker: "architect", briefPath: f.brief("runk"), by: "lead", now: NOW,
    caller: { review: "ffffffff" }, title: "Unknown", kind: "review",
  } as never);
  assert.equal(unk.ok, false);
  if (!unk.ok) assert.equal(unk.code, "refused");

  // the real review assignment succeeds, is owner-marked and carries the review kind
  const ok = review({ parent: "t1", now: true, at: NOW });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const ev = lastEvent(f);
  assert.equal(ev.t, "add");
  if (ev.t === "add") {
    assert.equal(ev.worker, "architect");
    assert.equal(ev.kind, "review");
    assert.equal(ev.parent, "t1");
    assert.equal(ev.owner, true);
    assert.equal(ev.now, true);
  }
  const q = f.q();
  assert.equal(q.assigns.filter((a) => a.kind === "review").length, 1);

  // review caller to the lead is allowed too (lead assignment exists in the fold)
  f.rec([member("backend"), member("architect", { access: "read" }), member("docs", { access: "read" })]);
  const tLead = addEntry(base(f, { briefPath: f.brief("tl"), title: "Task lead", review: "lead" }) as never);
  assert.equal(tLead.ok, true);
  const leadReview = addEntry({
    dir: f.dir, session: "s1", worker: "lead", briefPath: f.brief("rlead"), by: "lead", now: NOW,
    caller: { review: tLead.ok ? tLead.id : "" }, title: "Lead review", kind: "review",
  } as never);
  assert.equal(leadReview.ok, true, JSON.stringify(leadReview));
  assert.ok(f.q().assigns.some((a) => a.worker === "lead" && a.kind === "review"), "lead review folds as an assignment");
});

test("[lc98-w3a] deliveryNames includes read-only members and the lead; queueWorkers stays write-only", () => {
  const f = mk();
  assert.deepEqual(deliveryNames(null), [...queueWorkers(null)]);
  const rec = f.rec([
    member("backend"), member("docs", { access: "read" }), member("tests", { state: "leaving" }),
    member("reviewer", { foreign: true }), member("frontend"),
  ], { order: ["frontend", "docs"] });
  const parsed = readRecord(f.dir, "s1", f.proj);
  assert.notEqual(parsed, null);
  if (parsed === null || parsed === undefined || typeof parsed !== "object" || Array.isArray(parsed)) return;
  assert.equal("error" in parsed, false);
  assert.deepEqual(queueWorkers(parsed), ["backend", "frontend", "tests", "debugger"]);
  assert.deepEqual(deliveryNames(parsed), ["backend", "frontend", "tests", "debugger", "docs", "lead"]);
  assert.deepEqual(deliveryNames(rec as never).includes("lead"), true);
});

test("[lc98-w3a] isClosed: a final-cancelled unsent entry does not count toward the session cap", () => {
  const f = mk();
  f.rec([member("backend")]);
  assert.equal(addEntry(base(f, { briefPath: f.brief("cap1"), title: "One", perSession: 1 }) as never).ok, true);
  const id = foldQueue(f.log()).entries[0]!.id;
  assert.equal(appendQueue(f.dir, "s1", { t: "cancel", id, ts: NOW, final: true }), "ok");
  const second = addEntry(base(f, { briefPath: f.brief("cap2"), title: "Two", perSession: 1 }) as never);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(isClosed(foldQueue(f.log()).entries[0]!), true);
});

// ---------- w114e39fb-b4: addEntry outside caller and ext ----------

const OUT_REQ = "req_0123456789abcdefABCDEF";

test("[w114e39fb-b4] outside caller: lead only, writes owner:true and ext; bad ids and other kinds refused", () => {
  const f = mk();
  f.rec([member("backend"), member("docs", { access: "read" })]);
  const r = addEntry(base(f, { worker: "lead", briefPath: f.brief("w11111111"), title: "Outside", caller: { outside: OUT_REQ } }) as never);
  assert.equal(r.ok, true, JSON.stringify(r));
  const ev = lastEvent(f);
  assert.equal(ev.t, "add");
  if (ev.t === "add") {
    assert.equal(ev.owner, true);
    assert.equal(ev.ext, OUT_REQ);
    assert.equal(ev.worker, "lead");
  }
  const q = f.q();
  assert.equal(q.entries[0]!.ext, OUT_REQ);
  assert.equal(q.assigns[0]!.ext, OUT_REQ);
  assert.equal(q.assigns[0]!.owner, true);
  const before = f.log();
  for (const [over, why] of [
    [{ worker: "backend", briefPath: f.brief("w11111112"), caller: { outside: OUT_REQ } }, "outside work goes to the lead"],
    [{ worker: "docs", briefPath: f.brief("w11111113"), caller: { outside: OUT_REQ } }, "outside work goes to the lead"],
    [{ worker: "lead", briefPath: f.brief("w11111114"), caller: { outside: "req_short" } }, "bad caller"],
    [{ worker: "lead", briefPath: f.brief("w11111115"), caller: { outside: OUT_REQ, owner: true } }, "bad caller"],
    [{ worker: "lead", briefPath: f.brief("w11111116"), caller: { outside: 5 } }, "bad caller"],
  ] as const) {
    const x = addEntry(base(f, { title: "Outside", ...over }) as never);
    assert.equal(x.ok, false, JSON.stringify(over));
    if (!x.ok) assert.equal(x.why, why);
  }
  assert.equal(f.log(), before, "nothing written for a refused outside caller");
});

test("[w114e39fb-b4] an owner/review caller may carry ext for a rework; a pane caller may not forge it", () => {
  const f = mk();
  f.rec([member("backend")]);
  const r = addEntry(base(f, { worker: "backend", briefPath: f.brief("w22222221"), title: "Rework", ext: OUT_REQ }) as never);
  assert.equal(r.ok, true, JSON.stringify(r));
  const ev = lastEvent(f);
  assert.equal(ev.t === "add" && ev.ext === OUT_REQ && ev.owner === true, true);
  const badExt = addEntry(base(f, { worker: "backend", briefPath: f.brief("w22222222"), title: "Bad", ext: "req_short", caller: { owner: true } }) as never);
  assert.equal(badExt.ok, false);
  if (!badExt.ok) assert.equal(badExt.why, "bad ext");
  const pane = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.brief("w22222223"), pane: "w1:p1", by: "lead", now: NOW, title: "Forge", ext: OUT_REQ } as never);
  assert.equal(pane.ok, false);
  if (!pane.ok) assert.equal(pane.why, "bad caller");
});
