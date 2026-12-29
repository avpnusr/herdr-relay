// Self-test for tests/e2e/homefixture.ts: 0, 1 and 50 mixed-state sessions plus the browser WS rewrite.
// The browser part uses the real harness app/server for login, but the fixture replaces only list/tree frames.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatus, SessionTree } from "../../src/shared/protocol.ts";
import { openPage, startHarness, waitUntil, type Harness } from "./harness.ts";
import { attachHomeFixture, makeHomeFixture } from "./homefixture.ts";

const NOW = 1_700_000_000_000;
const EMPTY = { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 };
const countsOf = (t: SessionTree): Record<AgentStatus, number> => {
  const c = { ...EMPTY };
  for (const p of Object.values(t.panes)) if (p.status !== undefined) c[p.status]++;
  return c;
};

let h: Harness;
let piDir = "";
let oldPiDir: string | undefined;
before(async () => {
  piDir = mkdtempSync(join(tmpdir(), "hw-homefixture-pi-"));
  oldPiDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = piDir;
  h = await startHarness();
});
after(async () => {
  await h?.stop();
  if (oldPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldPiDir;
  if (piDir !== "") rmSync(piDir, { recursive: true, force: true });
});

test("homefixture: 0, 1 and 50 sessions have consistent states, trees, counts and long names", () => {
  const none = makeHomeFixture({ count: 0, now: NOW });
  assert.equal(none.sessions.length, 0);
  assert.deepEqual(none.list(), []);

  const one = makeHomeFixture({ count: 1, now: NOW });
  assert.equal(one.sessions.length, 1);
  assert.equal(one.sessions[0].state, "running");
  const oneTree = one.tree(one.sessions[0].name);
  assert.ok(oneTree !== undefined && oneTree.instance !== "");
  const statuses = Object.values(oneTree.panes).map((p) => p.status).filter((s): s is AgentStatus => s !== undefined);
  assert.ok(statuses.includes("working") && statuses.includes("blocked"), "one session has working and blocked panes");
  assert.deepEqual(one.sessions[0].counts, countsOf(oneTree));

  const many = makeHomeFixture({ count: 50, now: NOW });
  assert.equal(many.sessions.length, 50);
  assert.deepEqual([...new Set(many.sessions.map((s) => s.state))].sort(), ["disconnected", "incompatible", "running", "stopped"]);
  assert.ok(many.sessions.some((s) => s.name.length >= 45), "one session has a long name");
  assert.equal(new Set(many.sessions.map((s) => s.name)).size, 50, "names are unique");
  const allStatuses = new Set<AgentStatus>();
  for (const s of many.sessions) {
    assert.match(s.name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    const t = many.tree(s.name);
    assert.ok(t !== undefined);
    assert.deepEqual(s.counts, countsOf(t));
    if (s.state === "running") {
      assert.ok(t.instance !== "" && t.workspaces.length > 0 && Object.keys(t.panes).length > 0);
      for (const p of Object.values(t.panes)) {
        if (p.status !== undefined) allStatuses.add(p.status);
        assert.match(p.paneId, /^w[0-9A-Z]+:p[0-9A-Z]+$/);
        assert.match(p.tabId, /^w[0-9A-Z]+:t[0-9A-Z]+$/);
      }
    } else {
      assert.equal(t.instance, "", "non-running sessions answer with the empty tree");
    }
  }
  assert.deepEqual([...allStatuses].sort(), ["blocked", "done", "idle", "unknown", "working"]);
  assert.ok(many.list()[0] !== many.sessions[0], "list() returns copies");
});

test("homefixture: attachHomeFixture rewrites list and tree frames for a real page connection", async () => {
  const fx = makeHomeFixture({ count: 50, now: NOW });
  const first = fx.sessions.find((s) => s.state === "running")!.name;
  const p = await openPage(h, true);
  try {
    const fault = await attachHomeFixture(p.page, fx);
    await p.page.goto(`${h.url}/api/me`); // same origin + login cookie, no app shell needed
    await p.page.evaluate((session) => {
      const w = window as unknown as { __homeMsgs: Record<string, unknown>[]; __ws?: WebSocket };
      w.__homeMsgs = [];
      const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
      w.__ws = ws;
      ws.onmessage = (e) => { try { w.__homeMsgs.push(JSON.parse(String(e.data)) as Record<string, unknown>); } catch { /* ignore non-json */ } };
      ws.onopen = () => {
        ws.send(JSON.stringify({ t: "list.sub" }));
        ws.send(JSON.stringify({ t: "tree.sub", session }));
      };
    }, first);
    await waitUntil("the fixture list frame", async () => {
      const msgs = await p.page.evaluate(() => (window as unknown as { __homeMsgs: Record<string, unknown>[] }).__homeMsgs);
      const list = msgs.find((m) => m.t === "list") as { sessions?: unknown[] } | undefined;
      return Array.isArray(list?.sessions) && list.sessions.length === 50;
    }, 20_000);
    await waitUntil("the fixture tree frame", async () => {
      const msgs = await p.page.evaluate(() => (window as unknown as { __homeMsgs: Record<string, unknown>[] }).__homeMsgs);
      const tree = msgs.find((m) => m.t === "tree" && (m.tree as { name?: string } | undefined)?.name === first)?.tree as SessionTree | undefined;
      return tree !== undefined && tree.instance !== "";
    }, 20_000);
    const listed = await p.page.evaluate(() => {
      const msgs = (window as unknown as { __homeMsgs: Record<string, unknown>[] }).__homeMsgs;
      return (msgs.find((m) => m.t === "list")?.sessions ?? []) as Array<{ name: string; state: string }>;
    });
    assert.equal(listed.length, 50);
    assert.equal(listed.some((s) => s.name === first && s.state === "running"), true);
    const tree = await p.page.evaluate((session) => {
      const msgs = (window as unknown as { __homeMsgs: Record<string, unknown>[] }).__homeMsgs;
      return msgs.find((m) => m.t === "tree" && (m.tree as { name?: string } | undefined)?.name === session)?.tree as SessionTree;
    }, first);
    assert.deepEqual(tree, fx.tree(first), "the page received the fixture tree, not the server's empty tree");
    assert.ok(fault.sent.some((m) => m.t === "list.sub"));
    assert.ok(fault.sent.some((m) => m.t === "tree.sub" && m.session === first));
    await p.page.evaluate(() => (window as unknown as { __ws?: WebSocket }).__ws?.close());
  } finally {
    await p.context.close();
  }
});
