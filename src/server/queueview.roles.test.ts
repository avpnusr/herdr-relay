// lc67 D2: server queue view RoleFact[] (team dir from add/wait/assign, facts for all roles).
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { emptyAnswer, parseQueueAnswer } from "../shared/queueview.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
type RoleSpec = { pane: string; terminal: string; started?: number };
const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";
const pane = (paneId: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName, status: "idle", gen: paneGen(terminal),
  since: NOW - 120_000, cwd: "/x", title: paneId, ...over,
});
const mk = (o: {
  roles?: Record<string, RoleSpec>;
  includePanes?: boolean;
  duplicate?: string;
  workedAt?: (name: string, pane: string) => number | undefined;
  containers?: string[];
} = {}) => {
  const root = realpathSync(tmpDir("qvr-"));
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const roles: Record<string, RoleSpec> = o.roles ?? {
    backend: { pane: "w1:p5", terminal: "term_b", started: NOW - 5000 },
    reviewer: { pane: "w1:p12", terminal: "term_r", started: NOW - 4000 },
  };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  const panes: Record<string, PaneNode> = { "w1:p1": pane("w1:p1", "lead", "term_lead") };
  if (o.includePanes !== false) for (const [role, rec] of Object.entries(roles)) panes[rec.pane] = pane(rec.pane, role, rec.terminal);
  if (o.duplicate !== undefined) {
    const rec = roles[o.duplicate]!;
    panes["w1:p99"] = pane("w1:p99", o.duplicate, "term_dup", { gen: paneGen("term_dup") });
    void rec;
  }
  const tree: SessionTree = { name: "s1", instance: "I1", workspaces: [], panes };
  const view = createQueueView({
    dir: qdir,
    hub: {
      sessions: () => [{ name: "s1", state: "running" }],
      tree: (n) => (n === "s1" ? tree : undefined),
      ...(o.workedAt !== undefined ? { workedAt: o.workedAt } : {}),
    },
    isContainer: (s) => (o.containers ?? []).includes(s),
    now: () => NOW,
    uid: uid(),
  });
  const write = (text: string): void => { writeFileSync(join(qdir, "s1.jsonl"), text, { mode: 0o600 }); };
  return { root, qdir, dir, roles, write, view };
};
const assignLine = (id: string, task: string, worker: string, dir: string, ts: number): string =>
  line({ t: "assign", id, task, worker, from: "lead", by: "lead", kind: "task", title: "Task", dir, ts });

test("assign-only role gets facts: started from state.json, workedAt from hub; answer round-trips parseQueueAnswer", () => {
  const fx = mk({
    workedAt: (_name, p) => (p === "w1:p5" ? NOW - 3000 : p === "w1:p12" ? NOW - 2000 : undefined),
  });
  fx.write(assignLine("0a000001", "lc67-x", "reviewer", fx.dir, NOW - 1000));
  const a = fx.view("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.workers, []);
  assert.equal(a.assignments?.length, 1);
  assert.deepEqual(a.roles, [
    { role: "backend", started: NOW - 5000, workedAt: NOW - 3000 },
    { role: "reviewer", started: NOW - 4000, workedAt: NOW - 2000 },
  ]);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  const text = JSON.stringify(a);
  assert.equal(text.includes(fx.dir), false);
  assert.equal(text.includes("w1:p"), false);
});

test("team dir is the newest of add/wait/assign: a newer assign dir wins", () => {
  const fx = mk();
  const proj2 = join(fx.root, "proj2");
  mkdirSync(join(proj2, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir2 = realpathSync(proj2);
  const roles: Record<string, RoleSpec> = {
    backend: { pane: "w1:p5", terminal: "term_b", started: NOW - 9000 },
    reviewer: { pane: "w1:p12", terminal: "term_r", started: NOW - 9000 },
  };
  writeFileSync(join(dir2, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: dir2, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  fx.write(
    line({ t: "add", id: "0b000001", worker: "backend", brief: `${fx.dir}/.herdr-team/briefs/a.md`, task: "a", dir: fx.dir, by: "lead", ts: NOW - 3000 }) +
    assignLine("0a000001", "lc67-x", "reviewer", dir2, NOW - 1000),
  );
  const a = fx.view("s1");
  const reviewer = a.roles?.find((r) => r.role === "reviewer");
  assert.equal(reviewer?.started, NOW - 9000, "facts read from the assign's newer dir");
});

test("duplicate or absent pane yields no role fact; neither started nor workedAt yields no role fact", () => {
  const dup = mk({ roles: { reviewer: { pane: "w1:p12", terminal: "term_r", started: NOW - 4000 } }, duplicate: "reviewer" });
  dup.write(assignLine("0a000001", "t1", "reviewer", dup.dir, NOW - 1000));
  const dv = dup.view("s1");
  assert.equal(dv.state, "ok");
  assert.equal(Object.hasOwn(dv, "roles"), false, "duplicate pane -> no roles key");
  const absent = mk({ roles: { reviewer: { pane: "w1:p12", terminal: "term_r", started: NOW - 4000 } }, includePanes: false });
  absent.write(assignLine("0a000001", "t1", "reviewer", absent.dir, NOW - 1000));
  const av = absent.view("s1");
  assert.equal(av.state, "ok");
  assert.equal(Object.hasOwn(av, "roles"), false, "absent pane -> no roles key");
  const noFacts = mk({ roles: { backend: { pane: "w1:p5", terminal: "term_b" } } });
  noFacts.write(assignLine("0a000001", "t1", "backend", noFacts.dir, NOW - 1000));
  const nv = noFacts.view("s1");
  assert.equal(nv.state, "ok");
  assert.equal(Object.hasOwn(nv, "roles"), false, "no started/workedAt -> no role entry");
});

test("no team dir -> no roles; container and none answers unchanged", () => {
  const fx = mk();
  fx.write(line({ t: "hold", worker: "backend" }));
  const hold = fx.view("s1");
  assert.equal(hold.state, "ok");
  assert.equal(Object.hasOwn(hold, "roles"), false, "no add/wait/assign -> no team dir -> no roles");
  const cont = mk({ containers: ["s1"] });
  assert.deepEqual(cont.view("s1"), emptyAnswer("container"));
  const empty = mk();
  assert.deepEqual(empty.view("s1"), emptyAnswer("none"));
});

test("roles are capped at 25 candidates and entries are unique", () => {
  const roles: Record<string, RoleSpec> = {};
  for (let i = 0; i < 30; i++) roles[`r${i}`] = { pane: `w1:p${20 + i}`, terminal: `term_${i}`, started: NOW - 1000 };
  const fx = mk({ roles });
  fx.write(Array.from({ length: 30 }, (_, i) =>
    line({ t: "wait", worker: `r${i}`, on: "lead", text: "x", dir: fx.dir, by: "worker", ts: NOW - i })).join(""));
  const a = fx.view("s1");
  assert.equal(a.state, "ok");
  assert.ok(a.roles !== undefined);
  assert.equal(a.roles!.length, 21, "25 candidates: the four built-in workers (not in this team, so no fact) and 21 roles");
  assert.equal(new Set(a.roles!.map((r) => r.role)).size, a.roles!.length);
  assert.ok(parseQueueAnswer(JSON.parse(JSON.stringify(a))));
});
