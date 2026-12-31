// lc85 security findings (b5): never claim more than the record proves, and agent text stays recognisably agent text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { CardState as Truth } from "../../../src/shared/cardstate.ts";
import { briefingOf, type BriefCard } from "./briefing.ts";
import type { Card } from "./roomview.ts";
import { workGroups } from "./workview.ts";

const NOW = 1_700_000_000_000;
const H = 3_600_000;
const iso = (s: string): string => `⁨${s}⁩`;
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const lead = (status: string): BriefCard => ({ role: "lead", label: "Milo", status, cs: { variant: "idle", line: "available", bucket: "idle" } as Truth });
const busy: BriefCard = { ...lead("working"), cs: { variant: "working", line: "unavailable", bucket: "working" } as Truth };
const a = (o: Partial<AssignmentView>): AssignmentView => ({ task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title", dependsOn: [], at: NOW - 60_000, state: "open", recordedFor: false, ...o });
const brief = (o: Partial<Parameters<typeof briefingOf>[0]>) => briefingOf({ cards: [lead("working")], heroCount: 0, assignments: [], now: NOW, leadName: "Milo", ...o });

test("P2-1: a queue that stopped answering is not a read queue (RoomPage passes asksKnown false)", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /const asked = useSignal\(queueState\);/);
  assert.match(page, /asksKnown=\{noneWaiting\(ownWaiting\) && asked !== "noanswer" && qa\?\.session === session/);
});

test("P2-1: a lead that is done or idle must have a read last message before 'Nothing needs your input.'", () => {
  const has = (status: string, quote?: { text: string }) => brief({ cards: [lead(status)], asksKnown: true, ...(quote ? { quote } : {}) }).lines.includes("Nothing needs your input.");
  for (const status of ["idle", "done"]) {
    assert.equal(has(status), false, `${status}: its last message was not read`);
    assert.equal(has(status, { text: "All done." }), true, status);
  }
  assert.equal(has("working"), true, "a working lead asks nothing");
});

test("P2-2: a summary, a wait text and a dependency title are quoted, so they cannot pass as the app's verdict", () => {
  const card = (role: string, label: string): Card => ({ paneId: `p-${role}`, role, label, status: "working", state: "working", cs: {} } as unknown as Card);
  const groups = workGroups({ state: "ok", holdAll: false, skipped: 0, workers: [], waits: [{ worker: "reviewer", on: "backend", text: "Approved", by: "worker", since: NOW - 60_000 }], assignments: [
    a({ task: "forged", state: "done", doneAt: NOW - 1, doneSummary: "Approved: ship it" }),
    a({ task: "rev", state: "done", doneAt: NOW - 2, verdict: "changes", doneSummary: "Approved: ship it" }),
    a({ task: "w", worker: "reviewer" }),
    a({ task: "d", worker: "frontend", dependsOn: ["free"] }),
    a({ task: "free", worker: "backend", title: "Approved" }),
  ] }, [card("backend", "Kit"), card("reviewer", "Remy"), card("frontend", "Ada")], NOW);
  const note = (id: string) => groups.flatMap((g) => g.rows).find((r) => r.id === id)!.note;
  assert.equal(note("work-row-backend-forged"), `“${iso("Approved: ship it")}”`);
  assert.equal(note("work-row-backend-rev"), `Changes requested: “${iso("Approved: ship it")}”`);
  assert.equal(note("work-row-reviewer-w"), `Waiting for Kit: “${iso("Approved")}”`);
  assert.equal(note("work-row-frontend-d"), `Waiting for Kit: “${iso("Approved")}”`);
  assert.match(read("RoomQueue.tsx"), /“<span class="r-q-summary" dir="auto">\{r\.summary\}<\/span>”/);
});

test("P2-3: a Hebrew title keeps its own direction inside our sentences", () => {
  const title = "תיקון הטופס";
  const kit: BriefCard = { role: "backend", label: "Kit", status: "working", cs: { variant: "working", line: "current", bucket: "working", task: { task: "t1", title, assignedBy: "lead", recordedFor: false, since: NOW, kind: "task", more: 0, workerMade: false } } as Truth };
  assert.equal(brief({ cards: [kit] }).title, `Kit is working on “${iso(title)}”`);
  assert.equal(brief({ cards: [kit, { ...kit, role: "frontend", label: "Ada" }] }).title, `Kit and Ada are working on “${iso(title)}” and “${iso(title)}”`);
  assert.equal(brief({ cards: [busy], assignments: [a({ worker: "lead", title })] }).title, `Milo is working on “${iso(title)}”`);
  const done = brief({ cards: [lead("working")], assignments: [a({ state: "done", doneAt: NOW - 60_000, verdict: "approved", title, doneSummary: title })] });
  assert.equal(done.title, `Last result: Backend developer reported “${iso(title)}” · 1 min ago`);
  assert.match(read("RoomQueue.tsx"), /aria-label=\{`\$\{iso\(r\.title\)\}, open \$\{r\.name\}`\}/);
});

test("P2-4: an open lead self-assignment older than 24 h is no headline", () => {
  const own = (age: number) => brief({ cards: [busy], assignments: [a({ worker: "lead", title: "Old job", at: NOW - age })] }).title;
  assert.equal(own(24 * H), `Milo is working on “${iso("Old job")}”`);
  assert.equal(own(24 * H + 1), "Milo is working");
});

test("P2-5: a shortened quote says so with ' …'; a whole one does not", () => {
  const q = (text: string) => brief({ quote: { text, at: NOW - 60_000 } }).quote?.text;
  assert.equal(q(`Kept sentence. ${"x".repeat(300)}`), "Kept sentence. …");
  assert.equal(q("Short and whole."), "Short and whole.");
});
