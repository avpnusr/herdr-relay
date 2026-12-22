// lc67 B3b2: doneExtras (summary/report/verdict checks, fixed whys).
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Assign, QueueEntry, QueueState } from "../shared/queue.ts";
import { doneExtras, pickAssign } from "./assignfile.ts";

const uid = (): number => process.getuid?.() ?? 0;
const gid = (): number => process.getgid?.() ?? 0;
const root = realpathSync(tmpDir("afd-"));
const proj = join(root, "proj");
mkdirSync(join(proj, ".herdr-team", "reports"), { recursive: true, mode: 0o700 });
mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
writeFileSync(join(proj, ".herdr-team", "reports", "good.md"), "report\n", { mode: 0o600 });
writeFileSync(join(proj, ".herdr-team", "briefs", "wrong.md"), "brief\n", { mode: 0o600 });
writeFileSync(join(root, "real.md"), "x", { mode: 0o600 });
symlinkSync(join(root, "real.md"), join(proj, ".herdr-team", "reports", "link.md"));
const asg = (over: Partial<Assign> = {}): Assign => ({
  id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "review",
  title: "Title", dependsOn: [], dir: proj, ts: 1000, ...over,
});
const call = (over: { assign?: Assign; summary?: string; report?: string; verdict?: string; projectDir?: string }) =>
  doneExtras({ projectDir: proj, uid: uid(), gid: gid(), ...over });
const deny = (over: Parameters<typeof call>[0], why: string): void => {
  const r = call(over);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.why, why);
  assert.equal(r.why.includes(proj), false, "no path in why");
  assert.equal(r.why.includes(root), false, "no root in why");
  assert.equal(r.why.includes("Secret"), false, "no summary text in why");
};

test("doneExtras: good summary/report/verdict on a review assign; only given keys returned", () => {
  const full = call({ assign: asg(), summary: "Looks good", report: "good.md", verdict: "approved" });
  assert.deepEqual(full, { ok: true, summary: "Looks good", report: "good.md", verdict: "approved" });
  const sum = call({ assign: asg(), summary: "Only summary" });
  assert.deepEqual(sum, { ok: true, summary: "Only summary" });
  assert.deepEqual(Object.keys(sum).sort(), ["ok", "summary"]);
  const rep = call({ assign: asg(), report: "good.md" });
  assert.deepEqual(rep, { ok: true, report: "good.md" });
  assert.deepEqual(Object.keys(rep).sort(), ["ok", "report"]);
  const ver = call({ assign: asg(), verdict: "changes" });
  assert.deepEqual(ver, { ok: true, verdict: "changes" });
  assert.deepEqual(call({ assign: asg() }), { ok: true });
  assert.deepEqual(call({ assign: asg({ kind: "task" }), summary: "S", report: "good.md" }), { ok: true, summary: "S", report: "good.md" }, "task kind allows summary/report without verdict");
});

test("doneExtras: refusal order and exact fixed whys (summary -> verdict -> kind -> report)", () => {
  deny({ assign: asg(), summary: "bad\nSecret", verdict: "bad", report: "../x.md" }, "bad summary");
  deny({ assign: asg(), summary: "s".repeat(201) }, "bad summary");
  deny({ assign: asg(), summary: null as never }, "bad summary");
  deny({ assign: asg(), verdict: "bad", report: "../x.md" }, "bad verdict");
  deny({ assign: asg({ kind: "task" }), verdict: "approved", report: "../x.md" }, "a verdict is only for review assignments");
  deny({ verdict: "approved" }, "a verdict is only for review assignments");
  deny({ assign: asg(), report: "../x.md" }, "bad report name");
  deny({ assign: asg(), report: "missing.md" }, "report unreadable");
  deny({ assign: asg(), report: "wrong.md" }, "report unreadable");
  deny({ assign: asg(), report: "link.md" }, "report is not a regular file");
  const wrapper = new String(proj) as unknown as string;
  deny({ projectDir: wrapper, assign: asg(), report: "good.md" }, "report is not in this project");
});

const qstate = (assigns: Assign[], entries: QueueEntry[] = []): QueueState =>
  ({ entries, assigns, holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 });
const entry = (id: string, over: Partial<QueueEntry> = {}): QueueEntry =>
  ({ id, worker: "backend", brief: "/p/b.md", task: "t1", dir: "/p", by: "lead", ts: 1, ...over });

const pid = (r: Assign | "ambiguous" | undefined): string | "ambiguous" | undefined =>
  typeof r === "object" && r !== null ? r.id : r;
test("pickAssign skips an open assign whose linked entry is still unsent; sent or entry-less assigns are eligible", () => {
  const unsent = asg({ id: "0a000001", entryId: "0b000001" });
  const q1 = qstate([unsent], [entry("0b000001")]);
  assert.equal(pickAssign(q1, "t1", { who: "lead" }, "backend"), undefined);
  assert.equal(pickAssign(q1, "t1", { who: "role", role: "backend" }), undefined);
  const q2 = qstate([unsent], [entry("0b000001", { sentAt: 5 })]);
  assert.equal(pid(pickAssign(q2, "t1", { who: "lead" }, "backend")), "0a000001");
  const q3 = qstate([asg({ id: "0a000002" })], []);
  assert.equal(pid(pickAssign(q3, "t1", { who: "lead" }, "backend")), "0a000002");
  const q4 = qstate([
    asg({ id: "0a000003" }),
    asg({ id: "0a000004", entryId: "0b000002" }),
  ], [entry("0b000002")]);
  assert.equal(pid(pickAssign(q4, "t1", { who: "lead" }, "backend")), "0a000003", "unsent later assign skipped");
});
