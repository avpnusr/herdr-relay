// [lc102] What a deleted session leaves behind: the team state.json in its project, and its queue log.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createSessionLeftovers } from "./sessionleftovers.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { tmpDir } from "./testtmp.ts";
import { encodeQueueEvent, foldQueue, openEntries } from "../shared/queue.ts";
import { workState } from "../shared/workstate.ts";
import { modesPath } from "./sessionmodes.ts";

const uid = process.getuid!();
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = realpathSync(tmpDir("lc102-")); dirs.push(d); return d; };

const project = (state?: string): { dir: string; file: string } => {
  const dir = temp();
  mkdirSync(`${dir}/.herdr-team`, { mode: 0o700 });
  const file = `${dir}/.herdr-team/state.json`;
  if (state !== undefined) writeFileSync(file, state, { mode: 0o600 });
  return { dir, file };
};
const noRecord = { read: () => ({ ok: false as const, code: "missing" as const }) };
const leftovers = (queueDir = temp(), store: Parameters<typeof createSessionLeftovers>[0]["store"] = noRecord) => createSessionLeftovers({ queueDir, store, uid });
const gone = () => true;

test("[lc102] a state.json of a gone session becomes state.json.old, replacing an older one", async () => {
  const p = project('{"session":"shop"}');
  writeFileSync(`${p.file}.old`, "older");
  writeFileSync(`${p.dir}/.herdr-team/project.md`, "keep");
  const asked: string[] = [];
  await leftovers().setAside(p.dir, (s) => { asked.push(s); return true; });
  assert.deepEqual(asked, ["shop"]);
  assert.equal(existsSync(p.file), false);
  assert.equal(readFileSync(`${p.file}.old`, "utf8"), '{"session":"shop"}');
  assert.equal(readFileSync(`${p.dir}/.herdr-team/project.md`, "utf8"), "keep");
});

test("[lc102] anything doubtful is left untouched", async () => {
  const check = async (dir: string, file: string, why: string) => {
    await leftovers().setAside(dir, gone);
    assert.equal(existsSync(file), true, why);
    assert.equal(existsSync(`${file}.old`), false, why);
  };
  for (const [state, why] of [["not json", "broken"], ["null", "null"], ['{"session":"../x"}', "bad name"], ['{"session":7}', "not a string"], ['{"other":"shop"}', "no session"], [`{"session":"shop","pad":"${"x".repeat(65536)}"}`, "oversized"]] as const) {
    const p = project(state);
    await check(p.dir, p.file, why);
  }
  const still = project('{"session":"shop"}');
  await leftovers().setAside(still.dir, () => false);
  assert.equal(existsSync(still.file), true, "the session is not gone");

  const real = project('{"session":"shop"}');
  const linkedFile = project();
  symlinkSync(real.file, linkedFile.file);
  await check(linkedFile.dir, linkedFile.file, "symlinked state.json");
  const linkedCoord = temp();
  symlinkSync(`${real.dir}/.herdr-team`, `${linkedCoord}/.herdr-team`);
  await check(linkedCoord, real.file, "symlinked .herdr-team");
  const linkedDir = `${temp()}/link`;
  symlinkSync(real.dir, linkedDir);
  await check(linkedDir, real.file, "symlinked project folder");

  const foreign = project('{"session":"shop"}');
  await createSessionLeftovers({ queueDir: temp(), store: noRecord, uid: uid + 1 }).setAside(foreign.dir, gone);
  assert.equal(existsSync(foreign.file), true, "another user's file");

  const oldLink = project('{"session":"shop"}');
  symlinkSync(real.file, `${oldLink.file}.old`);
  await leftovers().setAside(oldLink.dir, gone);
  assert.equal(existsSync(oldLink.file), true, ".old is not a plain file");
});

test("[lc102] folderOf: the team record first, else the latest add of the queue log", () => {
  const q = temp();
  writeFileSync(`${q}/shop.jsonl`, encodeQueueEvent({ t: "add", id: "cccccc01", worker: "backend", brief: "/a/b.md", task: "lc1", dir: "/a", by: "lead", ts: 1 }) + encodeQueueEvent({ t: "add", id: "cccccc02", worker: "backend", brief: "/b/b.md", task: "lc2", dir: "/b", by: "lead", ts: 2 }), { mode: 0o600 });
  assert.equal(leftovers(q).folderOf("shop"), "/b");
  assert.equal(leftovers(q).folderOf("docs"), undefined);
  const record = { read: () => ({ ok: true as const, record: { dir: "/rec" } as never }) };
  assert.equal(leftovers(q, record).folderOf("shop"), "/rec");
});

test("[lc102] retireQueue moves the live log to the next archive segment; history still reads it", async () => {
  const q = temp();
  mkdirSync(`${q}/archive/shop`, { recursive: true, mode: 0o700 });
  writeFileSync(`${q}/archive/shop/000007.jsonl`, "seven\n", { mode: 0o600 });
  const line = encodeQueueEvent({ t: "add", id: "cccccc01", worker: "backend", brief: "/a/b.md", task: "lc1", dir: "/a", by: "lead", ts: 1, title: "Old work" });
  writeFileSync(`${q}/shop.jsonl`, line, { mode: 0o600 });
  assert.equal(leftovers(q).retireQueue("shop"), true);
  assert.equal(existsSync(`${q}/shop.jsonl`), false);
  assert.equal(readFileSync(`${q}/archive/shop/000007.jsonl`, "utf8"), "seven\n");
  assert.ok(readFileSync(`${q}/archive/shop/000008.jsonl`, "utf8").startsWith(line));
  const h = await createQueueHistory({ dir: q })("shop");
  assert.deepEqual(h.assigns.map((a) => a.title), ["Old work"]);
  assert.equal(leftovers(q).retireQueue("shop"), true, "nothing left: nothing to do");
});

test("[lc102] retireQueue leaves a doubtful log alone and says so", () => {
  const q = temp();
  writeFileSync(`${q}/other`, "x\n", { mode: 0o600 });
  symlinkSync(`${q}/other`, `${q}/shop.jsonl`);
  assert.equal(leftovers(q).retireQueue("shop"), false);
  assert.equal(existsSync(`${q}/shop.jsonl`), true);
  rmSync(`${q}/shop.jsonl`);
  writeFileSync(`${q}/shop.jsonl`, "x\n", { mode: 0o600 });
  mkdirSync(`${q}/archive`, { mode: 0o700 });
  symlinkSync(temp(), `${q}/archive/shop`);
  assert.equal(leftovers(q).retireQueue("shop"), false);
  assert.equal(readFileSync(`${q}/shop.jsonl`, "utf8"), "x\n");
  chmodSync(q, 0o700);
  assert.equal(leftovers(q).retireQueue("../shop"), true, "not a session name: nothing to do");
});

const entry = (id: string, task: string) => ({ t: "add" as const, id, worker: "backend", brief: `/a/${task}.md`, task, dir: "/a", by: "lead" as const, ts: 1, title: task });
const twoOpen = encodeQueueEvent(entry("cccccc01", "lc1")) + encodeQueueEvent({ t: "sent", id: "cccccc01", ts: 2 }) + encodeQueueEvent(entry("cccccc02", "lc2"));

test("[lc102] the open work of a retired log is cancelled, not live work of the next session", async () => {
  const q = temp();
  writeFileSync(`${q}/shop.jsonl`, twoOpen, { mode: 0o600 });
  assert.equal(leftovers(q).retireQueue("shop"), true);
  const h = await createQueueHistory({ dir: q })("shop");
  assert.deepEqual(h.assigns.map((a) => [a.task, workState({ assignment: a, now: 10 }).state]), [["lc1", "cancelled"], ["lc2", "cancelled"]]);
});

test("[lc102] with an unusable archive nothing of the old log is delivered either", () => {
  const q = temp();
  writeFileSync(`${q}/shop.jsonl`, twoOpen, { mode: 0o600 });
  mkdirSync(`${q}/archive`, { mode: 0o700 });
  chmodSync(`${q}/archive`, 0o755);
  assert.equal(leftovers(q).retireQueue("shop"), false);
  const state = foldQueue(readFileSync(`${q}/shop.jsonl`, "utf8"), null);
  assert.deepEqual(openEntries(state, "backend"), []);
  assert.equal(state.assigns.every((a) => a.cancelFinal === true), true);
  const after1 = readFileSync(`${q}/shop.jsonl`, "utf8");
  assert.equal(leftovers(q).retireQueue("shop"), false);
  assert.equal(readFileSync(`${q}/shop.jsonl`, "utf8"), after1, "cancelled once");
});

test("[lc102] setAside stays in the folder it checked when .herdr-team is swapped meanwhile", () => {
  const p = project('{"session":"shop"}');
  const other = project('{"session":"shop"}');
  leftovers().setAside(p.dir, () => {
    renameSync(`${p.dir}/.herdr-team`, `${p.dir}/moved`);
    symlinkSync(`${other.dir}/.herdr-team`, `${p.dir}/.herdr-team`);
    return true;
  });
  assert.equal(existsSync(other.file), true);
  assert.equal(existsSync(`${other.file}.old`), false);
});

test("[lc102] recordedContainer: the mode file decides; unreadable counts as recorded", () => {
  const home = temp();
  const l = createSessionLeftovers({ queueDir: temp(), store: noRecord, home, uid });
  assert.equal(l.recordedContainer("shop"), false, "no file");
  mkdirSync(`${home}/.local/share/herdr-webui`, { recursive: true, mode: 0o700 });
  writeFileSync(modesPath(home), JSON.stringify({ v: 1, sessions: { shop: { backend: "podman", dir: "/a" } } }), { mode: 0o600 });
  assert.equal(l.recordedContainer("shop"), true);
  assert.equal(l.recordedContainer("docs"), false);
  writeFileSync(modesPath(home), "broken");
  assert.equal(l.recordedContainer("docs"), true, "corrupt");
});
