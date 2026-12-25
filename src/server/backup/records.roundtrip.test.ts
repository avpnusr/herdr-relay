// lc98-w7: the whole way - back up a home with open work, restore it into another one, and ask the real tick
// logic what it would deliver there. Temp homes only.
process.umask(0o022);
import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeQueueEvent, type QueueEvent } from "../../shared/queue.ts";
import { createQueueHistory } from "../queuehistory.ts";
import { listQueueSessions, queueDir, readQueue } from "../queuefile.ts";
import { decide } from "../workerqueue.ts";
import { createWorkStore, workDir } from "../workstore.ts";
import { runBackupCli } from "./cli.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-records-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const PW = "correct-horse-battery";
const ROLES = ["backend", "frontend"];
const add = (id: string, task: string, worker: string, ts: number): QueueEvent =>
  ({ t: "add", id, worker, brief: `/srv/shop/.herdr-team/briefs/${task}.md`, task, title: `Title ${task}`, dir: "/srv/shop", by: "lead", ts }) as QueueEvent;

/** What the tick would send with every worker free for ever: the worst case. */
const wouldDeliver = (home: string): string[] => listQueueSessions(queueDir(home)).flatMap((session) => {
  const r = readQueue(queueDir(home), session);
  assert.ok(r?.state === "ok", "the queue reads");
  const free = { panes: 1, status: "idle" as const, idleMs: 1e12 };
  return decide({ queue: r.q, roles: ROLES, workers: { backend: free, frontend: free }, container: false, budgetPaused: false })
    .deliveries.map((d) => `${session} ${d.worker} ${d.entry.task}`);
});

const run = async (argv: string[], home: string): Promise<string> => {
  const out: string[] = [];
  const code = await runBackupCli(argv, {}, { out: (s) => out.push(s), err: (s) => out.push(s) }, { home, probe: async () => false });
  assert.equal(code, 0, out.join("\n"));
  return out.join("\n");
};

test("a restore delivers nothing again: open work comes back as history only", async () => {
  const source = tmp(), target = tmp(), files = tmp();
  mkdirSync(join(source, ".config", "herdr-webui"), { recursive: true });
  writeFileSync(join(source, ".config", "herdr-webui", "config.json"), JSON.stringify({ host: "127.0.0.1" }));
  mkdirSync(queueDir(source), { recursive: true, mode: 0o700 });
  writeFileSync(join(queueDir(source), "shop.jsonl"), [
    add("aaaaaaaa", "sent-not-done", "backend", 1),
    { t: "sent", id: "aaaaaaaa", ts: 2 } as QueueEvent,
    add("bbbbbbbb", "waiting", "frontend", 3),
  ].map(encodeQueueEvent).join(""), { mode: 0o600 });
  const work = createWorkStore({ dir: workDir(source) });
  const decision = { t: "decision" as const, ts: 4, op: "0123456789abcdef", ask: "cccccccc", text: "Card only" };
  assert.equal(work.append("shop", decision), "ok");
  assert.deepEqual(wouldDeliver(source), ["shop frontend waiting"], "the control: there is open work a tick would send");

  const pw = join(files, "pw");
  writeFileSync(pw, `${PW}\n`);
  chmodSync(pw, 0o600);
  const backup = join(files, "b.bak");
  await run(["backup", backup, "--passphrase-file", pw], source);
  const said = await run(["restore", backup, "--passphrase-file", pw], target);
  assert.ok(said.includes("comes back as history only"), said);

  assert.equal(existsSync(join(queueDir(target), "shop.jsonl")), false);
  assert.deepEqual(wouldDeliver(target), []);
  const history = await createQueueHistory({ dir: queueDir(target) })("shop");
  assert.equal(history.incomplete, false);
  assert.deepEqual(history.assigns.map((a) => a.task), ["sent-not-done", "waiting"]);
  const read = createWorkStore({ dir: workDir(target) }).read("shop");
  assert.ok(read.ok, "the restored work log is one the server accepts");
  assert.equal(read.fold.decisions[0]!.text, "Card only");

  // the same backup once more: nothing is added, nothing is delivered
  const again = await run(["restore", backup, "--passphrase-file", pw, "--force"], target);
  assert.ok(again.includes("data/queue/shop.jsonl: already there"), again);
  assert.equal(existsSync(join(queueDir(target), "archive", "shop", "000002.jsonl")), false);
  assert.deepEqual(listQueueSessions(queueDir(target)), [], "no live queue log at all");
});
