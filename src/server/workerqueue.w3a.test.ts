// lc98-w3a: delivery of the owner's assignments to workers, read-only members and the lead.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { paneGen } from "./hub.ts";
import { createNoticeState } from "./noticestate.ts";
import { goLeadText, goReadOnlyText, type QueueEntry } from "../shared/queue.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
});

const mk = (members: Member[] = [member("backend"), member("frontend"), member("docs", { access: "read" })]) => {
  const root = realpathSync(tmpDir("w3a-wq-"));
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["wlead", "wlead2", "wback", "wback2", "wfront", "wdocs", "wnow"]) {
    writeFileSync(join(proj, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o600 });
  }
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: {
      backend: { pane: "w1:p5", terminal: "term_b" },
      frontend: { pane: "w1:p6", terminal: "term_f" },
      docs: { pane: "w1:p9", terminal: "term_d" },
    },
  }), { mode: 0o600 });
  const recDir = join(root, "teams", "s1");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  const rec = {
    v: 1, session: "s1", dir: proj, prefix: "team", rev: 1, order: members.map((m) => m.key), sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [],
  } as unknown as TeamRecord;
  assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null, "fixture record valid");
  writeFileSync(join(recDir, "record.json"), JSON.stringify(rec), { mode: 0o600 });

  const fx = {
    root, qdir, proj, now: NOW,
    prompts: [] as { name: string; pane: string; instance: string; gen: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    screens: [] as string[],
    tree: undefined as SessionTree | undefined,
    screenText: "──────────\n\n──────────",
    onPrompt: undefined as (() => void) | undefined,
    paused: new Set<string>() as Set<string> | undefined,
    briefCheck: undefined as ((session: string, entry: QueueEntry) => string | undefined) | undefined,
    briefCalls: [] as string[],
  };
  const pane = (id: string, agentName: string | undefined, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
    paneId: id, tabId: "t", workspaceId: "ws", agent: "pi",
    ...(agentName !== undefined ? { agentName } : {}),
    status: "idle", gen: paneGen(terminal), since: fx.now - 120_000, cwd: proj, title: id, ...over,
  });
  fx.tree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead"),
      "w1:p5": pane("w1:p5", "backend", "term_b"),
      "w1:p6": pane("w1:p6", "frontend", "term_f"),
      "w1:p9": pane("w1:p9", "docs", "term_d"),
    },
  };
  return fx;
};
type Fx = ReturnType<typeof mk>;

const hubOf = (fx: Fx): QueueHub => ({
  sessions: () => [{ name: "s1", state: "running" }],
  tree: () => fx.tree,
  screen: async (_n, p) => { fx.screens.push(p); return fx.screenText; },
  prompt: async (name, pane, instance, gen, text) => {
    fx.prompts.push({ name, pane, instance, gen, text });
    fx.onPrompt?.();
  },
});

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => ({
  dir: fx.qdir, hub: hubOf(fx), now: () => fx.now,
  isContainer: () => false, pausedSessions: () => fx.paused,
  audit: (event, fields) => fx.audits.push({ event, fields }),
  briefCheck: (session, entry) => { fx.briefCalls.push(entry.id); return fx.briefCheck === undefined ? undefined : fx.briefCheck(session, entry); },
  ...over,
});

const addOwner = (fx: Fx, worker: string, task: string, over: Record<string, unknown> = {}): string => {
  const r = addEntry({
    dir: fx.qdir, session: "s1", worker, briefPath: join(fx.proj, ".herdr-team", "briefs", `${task}.md`),
    by: "lead", now: fx.now, caller: { owner: true }, title: `Task ${task}`, ...over,
  } as never);
  if (!r.ok) throw new Error(`${r.code}:${r.why}`);
  return r.id;
};
const logText = (fx: Fx): string => readFileSync(join(fx.qdir, "s1.jsonl"), "utf8");

// ---------------------------------------------------------------- step 3: lead branch

test("[lc98-w3a] lead: owner entry is delivered with goLeadText after sent is written; matched lead + empty editor", async () => {
  const fx = mk();
  const id = addOwner(fx, "lead", "wlead", { title: "Coordinate the release" });
  let sawSent = false;
  fx.onPrompt = () => { sawSent = logText(fx).includes(`"t":"sent"`) && logText(fx).includes(`"id":"${id}"`); };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  const p = fx.prompts[0]!;
  assert.equal(p.pane, "w1:p1");
  assert.equal(p.text, goLeadText({ task: "wlead", brief: join(fx.proj, ".herdr-team", "briefs", "wlead.md") }));
  assert.equal(p.text, `GO wlead: the owner gave you an objective. Read ${join(fx.proj, ".herdr-team", "briefs", "wlead.md")} and coordinate it.`);
  assert.equal(sawSent, true, "sent exists before the prompt");
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_sent"]);
  assert.deepEqual(fx.audits[0]!.fields, { session: "s1", worker: "lead", task: "wlead", result: "ok" });
  assert.deepEqual(fx.briefCalls, [id, id], "briefCheck is asked before the screen read and repeated before typing");
});

test("[lc98-w4e R4] lead: idle/done only (a working lead is never prompted by the tick), idle settle 5 s with now / 60 s otherwise; unnamed idle lead and no previous-one-closed still work", async () => {
  const fx = mk();
  addOwner(fx, "lead", "wlead");
  addOwner(fx, "lead", "wlead2");
  // unnamed lead pane (the real lead pane) that is WORKING: the tick never types into the running turn
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, agentName: undefined, status: "working", since: fx.now - 120_000 };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 0, "a working lead waits for steerLead, not the tick");
  assert.equal(logText(fx).includes('"t":"sent"'), false);
  // idle, but not idle long enough for a normal lead entry (60 s): still nothing
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, status: "idle", since: fx.now - 59_999 };
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  fx.now += 1;
  await q.tick();
  assert.equal(fx.prompts.length, 1, "one prompt per tick");
  assert.equal(fx.prompts[0]!.text.startsWith("GO wlead:"), true);
  // the second lead entry waits for the 60 s again after the first sent (sentAt is newer than idle start)
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, status: "idle", since: fx.now - 60_000 };
  await q.tick();
  assert.equal(fx.prompts.length, 2, "the second lead entry is delivered while the first is still unacked");
  assert.equal(fx.prompts[1]!.text.startsWith("GO wlead2:"), true);
  // matchLead mismatch: gen wrong -> nothing
  const g = mk();
  addOwner(g, "lead", "wlead");
  g.tree!.panes["w1:p1"] = { ...g.tree!.panes["w1:p1"]!, gen: "deadbeef" };
  await createWorkerQueue(depsOf(g)).tick();
  assert.equal(g.prompts.length, 0);
  // non-pi lead pane -> nothing
  const n = mk();
  addOwner(n, "lead", "wlead");
  n.tree!.panes["w1:p1"] = { ...n.tree!.panes["w1:p1"]!, agent: "shell" };
  await createWorkerQueue(depsOf(n)).tick();
  assert.equal(n.prompts.length, 0);
  // now:true uses the 5 s idle settle, not 60 s
  const w = mk();
  addOwner(w, "lead", "wnow", { immediate: true });
  w.tree!.panes["w1:p1"] = { ...w.tree!.panes["w1:p1"]!, status: "idle", since: w.now - 4_999 };
  const wq = createWorkerQueue(depsOf(w));
  await wq.tick();
  assert.equal(w.prompts.length, 0);
  w.now += 1;
  await wq.tick();
  assert.equal(w.prompts.length, 1);
});

test("[lc98-w3a] lead: a draft waits (no sent), paused budget blocks, and a now:true lead entry has no 60 s wait", async () => {
  const fx = mk();
  addOwner(fx, "lead", "wlead", { immediate: true });
  fx.screenText = "──────────\nhello world\n──────────";
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(logText(fx).includes('"t":"sent"'), false, "no sent when the lead editor is not positively empty");
  fx.screenText = "──────────\n\n──────────";
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1, "5 s / now entry is delivered at once once the screen is empty");
  const g = mk();
  addOwner(g, "lead", "wlead");
  g.paused = new Set(["s1"]);
  await createWorkerQueue(depsOf(g)).tick();
  assert.equal(g.prompts.length, 0);
  assert.equal(logText(g).includes('"t":"sent"'), false);
});

// ---------------------------------------------------------------- step 3: read-only member

test("[lc98-w3a] read-only member: owner entry is delivered with the no-shell text and its own sent", async () => {
  const fx = mk();
  const id = addOwner(fx, "docs", "wdocs", { title: "Read the spec" });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  const p = fx.prompts[0]!;
  assert.equal(p.pane, "w1:p9", "read-only member's pane");
  assert.equal(p.text, goReadOnlyText({ task: "wdocs", brief: join(fx.proj, ".herdr-team", "briefs", "wdocs.md"), prefix: "team" }));
  assert.match(p.text, /You have no shell\. Send your result with intercom to team\.lead, first line `DONE wdocs \|`\./);
  assert.doesNotMatch(p.text, /herdr-queue done/);
  assert.equal(logText(fx).includes(`"t":"sent"`), true);
  // it was really docs (owner) and only once
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.deepEqual(fx.briefCalls, [id, id], "briefCheck before the screen read and repeated before typing");
});

test("[lc98-w3a] write worker still gets the old goText unchanged; owner entry to a write worker works", async () => {
  const fx = mk();
  addOwner(fx, "backend", "wback", { title: "Build it" });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  assert.match(fx.prompts[0]!.text, /^GO wback: read .* and follow it\. When it is DONE/);
  assert.doesNotMatch(fx.prompts[0]!.text, /You have no shell/);
});

test("[lc98-w3a] a now:true worker entry settles in 5 s through the service", async () => {
  const fx = mk();
  addOwner(fx, "backend", "wnow", { title: "Now", immediate: true });
  const pane = fx.tree!.panes["w1:p5"]!;
  pane.since = fx.now - 4_999;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
  fx.now += 1;
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
});

// ---------------------------------------------------------------- step 4: briefCheck

test("[lc98-w3a] owner entry with no briefCheck dep is NOT delivered (fail closed); normal entries still are", async () => {
  const fx = mk();
  const ownerId = addOwner(fx, "backend", "wback", { title: "Owner task" });
  // a plain pane-era entry for frontend (not owner-marked)
  const plain = addEntry({
    dir: fx.qdir, session: "s1", worker: "frontend", briefPath: join(fx.proj, ".herdr-team", "briefs", "wfront.md"),
    pane: "w1:p1", by: "lead", now: NOW, title: "Plain task",
  });
  assert.equal(plain.ok, true);
  const q = createWorkerQueue(depsOf(fx, { briefCheck: undefined }));
  await q.tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p6"], "only the non-owner entry is delivered");
  assert.deepEqual(fx.briefCalls, []);
  assert.equal(logText(fx).includes(`"t":"sent"`), true);
  const sentLines = logText(fx).split("\n").filter((l) => l.includes('"t":"sent"'));
  assert.equal(sentLines.length, 1);
  assert.equal(sentLines[0]!.includes(ownerId), false, "the owner entry has no sent line");
  const skipped = fx.audits.filter((a) => a.event === "queue_skipped");
  assert.equal(skipped.length, 1);
  assert.deepEqual(skipped[0]!.fields, { session: "s1", worker: "backend", task: "wback", reason: "brief check unavailable" });
});

test("[lc98-w3a] briefCheck why = not sent, reason visible in queue_skipped like other recheck reasons; undefined allows", async () => {
  const fx = mk();
  const id = addOwner(fx, "backend", "wback", { title: "Owner task" });
  fx.briefCheck = () => "brief changed";
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(logText(fx).includes('"t":"sent"'), false);
  assert.deepEqual(fx.briefCalls, [id]);
  assert.deepEqual(fx.audits.map((a) => [a.event, a.fields]), [
    ["queue_skipped", { session: "s1", worker: "backend", task: "wback", reason: "brief changed" }],
  ]);
  await q.tick();
  assert.equal(fx.audits.filter((a) => a.event === "queue_skipped").length, 1, "one audit per head entry");
  // again with the check passing: now it delivers
  fx.briefCheck = () => undefined;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  assert.equal(logText(fx).includes('"t":"sent"'), true);
  // throwing dep is fail-closed too
  const g = mk();
  addOwner(g, "docs", "wdocs", { title: "Read me" });
  g.briefCheck = () => { throw new Error("boom"); };
  await createWorkerQueue(depsOf(g)).tick();
  assert.equal(g.prompts.length, 0);
  assert.equal(g.audits[0]!.fields.reason, "brief check failed");
});


// ---------------------------------------------------------------- step 6: lead notice owner

test("[lc98-w3a] lead notice: new kind owner 'the owner assigned <n> tasks directly', same gates and gap", async () => {
  const fx = mk();
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, since: fx.now - 130_000 };
  fx.tree!.panes["w1:p5"] = { ...fx.tree!.panes["w1:p5"]!, status: "working" }; // not deliverable: notice alone decides
  const id = addOwner(fx, "backend", "wback", { title: "Direct task" });
  const ns = createNoticeState();
  const q = createWorkerQueue(depsOf(fx, { noticeState: ns, inputLog: { at: () => -Infinity } }));
  await q.tick();
  assert.equal(fx.prompts.length, 1, "one notice prompt to the lead pane");
  assert.equal(fx.prompts[0]!.pane, "w1:p1");
  assert.equal(fx.prompts[0]!.text, "[queue] backend: the owner assigned 1 task directly. Run herdr-queue list.");
  assert.equal(ns.isListed("s1", `backend|owner:${id}`), true);
  const n = fx.audits.find((a) => a.event === "queue_notice");
  assert.deepEqual(n?.fields, { session: "s1", kinds: "owner", result: "ok" });
  // same 10-minute gap: a second owner task in the same gap sends nothing
  fx.now += 60_000;
  addOwner(fx, "backend", "wback2", { title: "Direct task 2" });
  await q.tick();
  assert.equal(fx.prompts.length, 1, "still inside the 10-minute gap");
  // after the gap a new count / key is sent
  fx.now += 600_000;
  await q.tick();
  assert.equal(fx.prompts.length, 2);
  assert.equal(fx.prompts[1]!.text, "[queue] backend: the owner assigned 2 tasks directly. Run herdr-queue list.");
  // R12: complete the newest owner task while the older one is still open: the key stays the newest
  // owner entry (open or not), so no notice falls back to the older one and repeats old news
  assert.equal(appendQueue(fx.qdir, "s1", { t: "done", task: "wback2", worker: "backend", by: "lead", ts: fx.now }), "ok");
  fx.now += 700_000;
  await q.tick();
  assert.equal(fx.prompts.length, 2, "no new owner notice for the older open entry under a new key");
  // gates: a draft screen sends nothing
  const g = mk();
  addOwner(g, "backend", "wback", { title: "Direct task" });
  g.tree!.panes["w1:p1"] = { ...g.tree!.panes["w1:p1"]!, since: g.now - 130_000 };
  g.tree!.panes["w1:p5"] = { ...g.tree!.panes["w1:p5"]!, status: "working" };
  g.screenText = "──────────\ndraft\n──────────";
  await createWorkerQueue(depsOf(g, { noticeState: createNoticeState(), inputLog: { at: () => -Infinity } })).tick();
  assert.equal(g.prompts.length, 0);
});

// ---------------------------------------------------------------- lc98-x4: T4 + r7-6

test("[lc98-x4 T4] lead: the pane is re-read right before sent; if it started working during the tick nothing is sent", async () => {
  const fx = mk();
  addOwner(fx, "lead", "wlead");
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, status: "idle", since: fx.now - 120_000 };
  const base = hubOf(fx);
  const hub: QueueHub = {
    ...base,
    screen: async (_n, p) => {
      fx.screens.push(p);
      fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, status: "working", since: fx.now + 1 };
      return fx.screenText;
    },
  };
  await createWorkerQueue(depsOf(fx, { hub })).tick();
  assert.equal(fx.prompts.length, 0, "no prompt after the lead started working");
  assert.equal(logText(fx).includes('"t":"sent"'), false, "no sent without a prompt");
});

test("[lc98-x4 r7-6] automatic reviews are not owner notices; an owner entry already sent before a restart is not announced again", async () => {
  // kind:review with owner:true is the server's automatic review, not an owner assignment notice
  const fx = mk();
  const r = addEntry({
    dir: fx.qdir, session: "s1", worker: "backend", briefPath: join(fx.proj, ".herdr-team", "briefs", "wback.md"),
    by: "lead", now: fx.now, caller: { owner: true }, title: "Review wback", kind: "review",
  } as never);
  assert.equal(r.ok, true, !r.ok ? r.why : "");
  fx.tree!.panes["w1:p1"] = { ...fx.tree!.panes["w1:p1"]!, since: fx.now - 130_000 };
  fx.tree!.panes["w1:p5"] = { ...fx.tree!.panes["w1:p5"]!, status: "working" };
  await createWorkerQueue(depsOf(fx, { noticeState: createNoticeState(), inputLog: { at: () => -Infinity } })).tick();
  assert.equal(fx.prompts.length, 0, "no owner notice for an automatic review");

  // an owner entry already sent before this process started seeds its notice key: no repeated notice after restart
  const g = mk();
  const id = addOwner(g, "backend", "wback");
  assert.equal(appendQueue(g.qdir, "s1", { t: "sent", id, ts: g.now + 1 }), "ok");
  g.tree!.panes["w1:p1"] = { ...g.tree!.panes["w1:p1"]!, since: g.now - 130_000 };
  g.tree!.panes["w1:p5"] = { ...g.tree!.panes["w1:p5"]!, status: "working" };
  const ns = createNoticeState();
  await createWorkerQueue(depsOf(g, { noticeState: ns, inputLog: { at: () => -Infinity } })).tick();
  assert.equal(g.prompts.length, 0, "no repeated owner notice after restart");
  assert.equal(ns.isListed("s1", `backend|owner:${id}`), true, "the already-sent owner entry was seeded");
});


test("[lc109] goReadOnlyText tells a read-only role to call hand_in then send DONE; without the tool the lead closes", () => {
  const t = goReadOnlyText({ task: "wdocs", brief: "/x/.herdr-team/briefs/wdocs.md", prefix: "team" });
  assert.match(t, /You have no shell/);
  assert.match(t, /hand_in/);
  assert.match(t, /close your own task/i);
  assert.match(t, /then send DONE/);
  assert.match(t, /without hand_in/i);
  assert.match(t, /DONE wdocs \|/);
  assert.match(t, /team\.lead/);
});
