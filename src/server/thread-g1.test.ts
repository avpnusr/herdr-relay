// lc64-g1 step 3: thread version only changes when visible entries/more change.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, wsOpen } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { createThreadService } from "./threadservice.ts";
import { threadFrame, type ThreadEntry } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("thread-g1-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const S = "webui-test-1";
const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
const msg = (role: string, text: string): string =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role, content: [{ type: "text", text }] } });

test("appending only a skipped toolResult keeps the version (ws same frame); a new assistant line changes it", async () => {
  const file = join(root, "visible.jsonl");
  writeFileSync(file, [msg("user", "hello"), msg("assistant", "world")].join("\n") + "\n");
  chmodSync(file, 0o600);
  const clock = { t: 1_000_000 };
  const reader = createConversationReader({ home: base });
  const thread = createThreadService({ reader, root, now: () => clock.t });
  const f = await start({ conversation: { reader, root, thread } });
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  const req = (over: Record<string, unknown> = {}): void =>
    c.send({ t: "pane.thread", session: S, pane: "w1:p1", instance: "inst-1", ...over });
  const bump = (): void => { clock.t += 2000; f.clock.t += 2000; };

  req();
  const fr1 = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "first answer");
  const entries: ThreadEntry[] = [{ k: "you", at: AT, text: "hello" }, { k: "assistant", at: AT, text: "world" }];
  assert.deepEqual(fr1.entries, entries);
  assert.equal(fr1.more, false);

  // appended toolResult line (skipped by the parser): nothing visible changed -> same frame
  appendFileSync(file, msg("toolResult", "x".repeat(1000)) + "\n");
  bump();
  req({ version: fr1.version });
  const same = await c.waitFor((x) => x.t === "pane.thread" && x.same === true, "same after invisible toolResult");
  assert.deepEqual(same, threadFrame(S, "w1:p1", { same: true, version: fr1.version }));

  // a visible assistant entry changes the version -> full frame with the new entry
  appendFileSync(file, msg("assistant", "new answer") + "\n");
  bump();
  req({ version: fr1.version });
  const changed = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1" && x.same !== true && x.version !== fr1.version, "new version after visible entry");
  assert.equal(changed.entries.length, 3);
  assert.equal(changed.entries.at(-1).k, "assistant");
  assert.equal(changed.entries.at(-1).text, "new answer");
});
