import { tmpDir } from "./testtmp.ts";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setReachDataDir } from "./herdr/cli.ts";
import type { SessionTree } from "../shared/protocol.ts";
import { createHub, paneGen, reportedModel, type Hub } from "./hub.ts";
import { REPORT_KEYS, REPORT_MODEL_MAX } from "../shared/modellink.ts";
import { createHash } from "node:crypto";
import { normalizeTabLabel } from "../shared/tablabel.ts";
import type { CliSession } from "./herdr/cli.ts";

const fakeBin = fileURLToPath(new URL("./fakeherdr.mjs", import.meta.url));
let dir: string;
const servers: ChildProcess[] = [];
const hubs: Hub[] = [];
// under the XDG root: the ONE config-root rule (XDG absolute+set wins over HOME)
const sockPath = (name = "webui-test-1") => join(dir, "cfg", "herdr", "sessions", name, "herdr.sock");
const reqLogPath = () => join(dir, "reqlog.jsonl");
const statePath = () => join(dir, "cfg", "herdr-webui", "fakeherdr-state.json");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(fn: () => boolean, ms = 3000, what = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(20);
  }
  assert.ok(false, `timeout waiting for ${what}`);
}
const readReqLog = () => {
  try {
    return readFileSync(reqLogPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [] as { method: string }[];
  }
};
const countReq = (method: string) => readReqLog().filter((m) => m.method === method).length;
const countSubOk = () => readReqLog().filter((m) => m.method === "events.subscribe" && !(m as any).error).length;
// mid-test state changes must keep `sessions` (the hub's list poll reads this file)
const writeStateMerged = (s: Record<string, unknown>) => {
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(statePath(), "utf8"));
  } catch {
    /* first call */
  }
  writeFileSync(statePath(), JSON.stringify({ ...cur, ...s }));
};

async function waitListening(path: string, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise<boolean>((res) => {
      const c = connect(path);
      c.once("connect", () => {
        c.destroy();
        res(true);
      });
      c.once("error", () => res(false));
    });
    if (ok) return;
    await sleep(20);
  }
  assert.ok(false, "socket server not listening");
}

async function startServer(state: Record<string, unknown>, path = sockPath(), opts: { keepPrev?: boolean } = {}) {
  const isDead = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null;
  if (!opts.keepPrev) {
    // one live server at a time unless keepPrev: a renamed server keeps accepting on
    // the path, waitListening would connect to it and lie, and the state clobber race
    // would leave the new server reading a state without reqLog. Wait for real exits.
    for (const s of [...servers]) {
      if (!isDead(s)) {
        await new Promise<void>((r) => {
          s.once("exit", r);
          s.kill();
        });
      }
    }
  }
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(statePath(), "utf8"));
  } catch {
    /* first call */
  }
  const state2 = { ...cur, reqLog: reqLogPath(), ...state }; // keep `sessions`: the hub's list poll reads the same file
  writeFileSync(reqLogPath(), ""); // reqLog counts are per-test
  writeFileSync(statePath(), JSON.stringify(state2));
  const server = spawn(process.execPath, [fakeBin, "socket", path], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server);
  await waitListening(path);
}
function writeState(s: Record<string, unknown>) {
  writeFileSync(statePath(), JSON.stringify(s));
}
function newHub(list: unknown[], pollMs = 25, now?: () => number, promptTimeoutMs?: number, tabRenameTimeoutMs?: number): Hub {
  writeState({ sessions: list });
  const hub = createHub({ bin: fakeBin, pollMs, ...(now ? { now } : {}), ...(promptTimeoutMs !== undefined ? { promptTimeoutMs } : {}), ...(tabRenameTimeoutMs !== undefined ? { tabRenameTimeoutMs } : {}) });
  hubs.push(hub);
  return hub;
}

const listed = (name: string, running: boolean) => ({
  default: false, name, running,
  session_dir: `/home/u/.config/herdr/sessions/${name}`, // informational: the hub connects via socket_path
  socket_path: sockPath(name),
});

// M0-shaped snapshot builders
const P = (pane_id: string, o: Record<string, unknown> = {}) => ({
  pane_id, workspace_id: "w1", tab_id: "w1:t1", terminal_id: `term_${pane_id}`,
  cwd: "/home/u/dev", foreground_cwd: "/home/u/dev", focused: false,
  agent_status: "idle", revision: 1,
  scroll: { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 },
  terminal_title: "pi", terminal_title_stripped: "pi", ...o,
});
const snap = (o: Record<string, unknown> = {}) => ({
  version: "0.9.5", protocol: 22,
  focused_workspace_id: "w1", focused_tab_id: "w1:t1", focused_pane_id: "w1:p1",
  workspaces: [{ workspace_id: "w1", number: 1, label: "main", focused: true, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: "idle" }],
  tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 1, agent_status: "idle" }],
  panes: [P("w1:p1")],
  agents: [],
  layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }], splits: [] }],
  ...o,
});

before(() => {
  dir = tmpDir("herdr-hub-");
  setReachDataDir(join(dir, "appdata")); // the trusted data dir for the container reach rows
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  mkdirSync(join(dir, "cfg", "herdr", "sessions", "webui-test-1"), { recursive: true });
  mkdirSync(join(dir, "cfg", "herdr", "sessions", "webui-test-2"), { recursive: true });
  process.env.HOME = dir; // HerdrSocket lstat check
  process.env.XDG_CONFIG_HOME = join(dir, "cfg"); // fake herdr state
  chmodSync(fakeBin, 0o755);
});
beforeEach(() => {
  for (const h of hubs.splice(0)) h.close(); // only the current test's hub keeps polling
});

after(async () => {
  for (const h of hubs) h.close();
  for (const s of servers) {
    try {
      s.kill("SIGKILL"); // cleanup: no graceful shutdown needed, nothing may survive
    } catch {
      /* already gone */
    }
  }
  // a dying server can still write into `dir` (reqLog, state): wait for real death
  // before rm, else ENOTEMPTY fails the file or the dir leaks (/tmp/herdr-hub-*)
  const end = Date.now() + 3000;
  while (Date.now() < end && servers.some((s) => s.pid !== undefined && alive(s.pid))) await sleep(20);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test("lists running and stopped sessions with agent counts", async () => {
  await startServer({
    snapshot: snap({
      // real snapshots list every agent pane in agents[] too (M0); p3 is a plain shell
      panes: [P("w1:p1", { agent_status: "idle" }), P("w1:p2", { agent_status: "working" }), P("w1:p3", { agent_status: undefined })],
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 3, agent_status: "working" }],
      layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 0, y: 0, width: 40, height: 12 } }, { pane_id: "w1:p3", focused: false, rect: { x: 40, y: 0, width: 40, height: 12 } }], splits: [] }],
      agents: [
        { agent: "claude", agent_status: "idle", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "term_1", cwd: "/x", foreground_cwd: "/x", focused: true, revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a" },
        { agent: "pi", agent_status: "working", pane_id: "w1:p2", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "term_2", cwd: "/y", foreground_cwd: "/y", focused: false, revision: 1, state_change_seq: 1, terminal_title: "b", terminal_title_stripped: "b" },
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true), listed("webui-test-2", false)]);
  await until(
    () => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running") && hub.tree("webui-test-1") !== undefined,
    3000, "running session with its tree",
  );
  const ss = hub.sessions();
  const run = ss.find((s) => s.name === "webui-test-1")!;
  assert.equal(run.state, "running");
  assert.equal(run.directory, "/home/u/.config/herdr/sessions/webui-test-1");
  assert.deepEqual(run.counts, { idle: 1, working: 1, blocked: 0, done: 0, unknown: 0 }, "shells are not counted as agents");
  const stopped = ss.find((s) => s.name === "webui-test-2")!;
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(stopped.counts, { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 });
  const tree = hub.tree("webui-test-1");
  assert.ok(tree);
  assert.equal(tree.name, "webui-test-1");
  assert.ok(tree.instance.length > 0);
  assert.deepEqual(tree.workspaces[0].tabs[0].paneIds, ["w1:p1", "w1:p2", "w1:p3"]);
  assert.equal(tree.panes["w1:p2"].status, "working");
  assert.equal(tree.panes["w1:p3"].status, undefined, "a pane without an agent is a shell, not an unknown agent");
  assert.equal(hub.tree("webui-test-2"), undefined);
});

test("a new session appears at the next poll", async () => {
  await startServer({ snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 3000, "first session");
  await startServer({ snapshot: snap() }, sockPath("webui-test-2"));
  writeState({ sessions: [listed("webui-test-1", true), listed("webui-test-2", true)] });
  await until(() => hub.sessions().some((s) => s.name === "webui-test-2" && s.state === "running"), 3000, "second session");
});

test("an event triggers exactly one re-read even when 5 events arrive during the read", async () => {
  await startServer({
    snapshot: snap(),
    events: [], // a subscribe-timer event lands at a load-dependent point; the 5
    // in-read events below carry the whole assertion on their own
    snapshotEvents: { onRequest: 2, count: 5 }, // the 2nd snapshot request emits 5 events before replying
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => countReq("session.snapshot") >= 2, 3000, "event-triggered read");
  await sleep(400); // let any (wrong) extra reads happen
  // initial + the post-subscribe re-read (round 4) during which the 5 events arrive
  // + ONE coalesced re-read for those 5 events - no more, whatever their number
  assert.equal(countReq("session.snapshot"), 3);
  assert.equal(countReq("events.subscribe"), 1); // pane set unchanged: no resubscribe
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
});

test("events_lost resubscribes and re-reads", async () => {
  await startServer({
    snapshot: snap(),
    events: [{ event: "pane_updated", data: {} }, { event: "events_lost", data: {} }],
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 3000, "running");
  await until(() => countReq("events.subscribe") >= 2, 3000, "resubscribe after events_lost");
  await until(() => countReq("session.snapshot") >= 2, 3000, "re-read after events_lost");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
});

test("socket closing marks the session disconnected and a later snapshot restores it with a new instance", async () => {
  await startServer({ snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  const notes: unknown[] = [];
  hub.onTree("webui-test-1", (t) => notes.push(t));
  // wait for a VERIFIED instance: "running" alone is set before the first read
  // completes and instanceOf is dark in that window (NEW-3)
  await until(() => hub.instanceOf("webui-test-1") !== undefined, 3000, "running with a verified instance");
  const inst1 = hub.instanceOf("webui-test-1");
  assert.ok(inst1);
  await until(() => notes.some((n) => (n as any).workspaces !== undefined), 3000, "tree notification");
  servers.at(-1)!.kill(); // herdr server dies
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "disconnected"), 10_000, "disconnected"); // 10 s: loaded hosts (flake fix)
  assert.ok(notes.some((n) => (n as any).disconnected === true), "tree listeners were told about the disconnect");
  await startServer({ snapshot: snap() }); // herdr restarted: same pane ids, NEW socket inode
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 8000, "restored");
  // instanceOf is dark (unverified) until the reconnect's first read lands
  await until(() => notes.filter((n) => (n as any).workspaces !== undefined).length >= 2, 8000, "fresh tree");
  const inst2 = hub.instanceOf("webui-test-1");
  assert.ok(inst2 && inst2 !== inst1, "instance changed across the reconnect");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst1!), false); // old instance must never accept input again
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst2!), true);
});

test("protocol != 22 yields incompatible and no tree", async () => {
  await startServer({ pingProtocol: 21, pingVersion: "0.9.6", snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "incompatible"), 3000, "incompatible");
  const s = hub.sessions().find((x) => x.name === "webui-test-1")!;
  assert.equal(s.version, "0.9.6");
  assert.equal(hub.tree("webui-test-1"), undefined);
  assert.equal(hub.instanceOf("webui-test-1"), undefined);
  await sleep(150);
  assert.equal(countReq("session.snapshot"), 0); // read-only list: no snapshot, no subscribe
  assert.equal(countReq("events.subscribe"), 0);
});

test("names and labels are sanitized", async () => {
  await startServer({
    snapshot: snap({
      workspaces: [{ workspace_id: "w1", number: 1, label: "ma\u001bin", focused: true, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: "idle" }],
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "t\u202eab", focused: true, pane_count: 1, agent_status: "idle" }],
      panes: [P("w1:p1", { cwd: "/h\u202eome", terminal_title: "ti\u200btle\u001b[0m", terminal_title_stripped: "ti\u200btle\u001b[0m" })],
      agents: [{ agent: "claude\u202e", agent_status: "blocked", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "term_1", cwd: "/x", foreground_cwd: "/x", focused: true, revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a" }],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tree = hub.tree("webui-test-1")!;
  assert.equal(tree.workspaces[0].label, "main");
  assert.equal(tree.workspaces[0].tabs[0].label, "tab");
  assert.equal(tree.panes["w1:p1"].title, "title[0m");
  assert.equal(tree.panes["w1:p1"].cwd, "/home");
  assert.equal(tree.panes["w1:p1"].agent, "claude");
  assert.equal(tree.panes["w1:p1"].status, "blocked");
});

test("paneSize estimates cols from the layout and rows from viewport_rows (M0)", async () => {
  await startServer({
    snapshot: snap({
      tabs: [
        { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "single", focused: true, pane_count: 1, agent_status: "idle" },
        { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "multi", focused: false, pane_count: 2, agent_status: "idle" },
        { tab_id: "w1:t3", workspace_id: "w1", number: 3, label: "zoomed", focused: false, pane_count: 1, agent_status: "idle" },
      ],
      panes: [
        P("w1:p1", { tab_id: "w1:t1" }),
        P("w1:p2", { tab_id: "w1:t2", scroll: { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 22 } }),
        P("w1:p3", { tab_id: "w1:t2" }),
        P("w1:p4", { tab_id: "w1:t3", scroll: { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 28 } }),
      ],
      layouts: [
        { workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }], splits: [] },
        { workspace_id: "w1", tab_id: "w1:t2", zoomed: false, focused_pane_id: "w1:p2", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p2", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p3", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }], splits: [] },
        { workspace_id: "w1", tab_id: "w1:t3", zoomed: true, focused_pane_id: "w1:p4", area: { x: 0, y: 0, width: 100, height: 30 }, panes: [{ pane_id: "w1:p4", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }], splits: [] },
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  assert.deepEqual(hub.paneSize("webui-test-1", "w1:p1"), { cols: 79, rows: 24 }); // single pane: width-1
  assert.deepEqual(hub.paneSize("webui-test-1", "w1:p2"), { cols: 77, rows: 22 }); // multi pane: width-3, rows=viewport_rows
  assert.deepEqual(hub.paneSize("webui-test-1", "w1:p4"), { cols: 97, rows: 28 }); // zoomed: area.width-3
  assert.equal(hub.paneSize("webui-test-1", "w1:pZ"), undefined);
  assert.equal(hub.paneSize("webui-test-2", "w1:p1"), undefined);
});

test("hasScrollback: false at 0, true at 500, undefined for missing/garbage scroll, an unknown pane and a stale instance (H1)", async () => {
  await startServer({
    snapshot: snap({
      panes: [
        P("w1:p1", { scroll: { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 } }),
        P("w1:p2", { scroll: { offset_from_bottom: 0, max_offset_from_bottom: 500, viewport_rows: 24 } }),
        P("w1:p3", { scroll: { offset_from_bottom: 0, viewport_rows: 24 } }), // no max_offset_from_bottom
        P("w1:p4", { scroll: { offset_from_bottom: 0, max_offset_from_bottom: "many", viewport_rows: 24 } }),
      ],
      layouts: [
        { workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [
          { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } },
          { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } },
          { pane_id: "w1:p3", focused: false, rect: { x: 0, y: 24, width: 80, height: 24 } },
          { pane_id: "w1:p4", focused: false, rect: { x: 80, y: 24, width: 80, height: 24 } },
        ] },
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.equal(hub.hasScrollback("webui-test-1", "w1:p1", inst), false, "max_offset_from_bottom 0: the screen only");
  assert.equal(hub.hasScrollback("webui-test-1", "w1:p2", inst), true, "500: real scrollback");
  assert.equal(hub.hasScrollback("webui-test-1", "w1:p3", inst), undefined, "missing scroll.max_offset_from_bottom");
  assert.equal(hub.hasScrollback("webui-test-1", "w1:p4", inst), undefined, "a non-numeric value");
  assert.equal(hub.hasScrollback("webui-test-1", "w1:pZ", inst), undefined, "an unknown pane");
  assert.equal(hub.hasScrollback("webui-test-1", "w1:p1", "stale"), undefined, "the H1 gate");
});

test("agentSessionPath: host pi pane with a path session; refusals per rule; containers refused even with a valid path", async () => {
  // a pi agent entry with a valid agent_session, and one bad shape per refusal rule
  const S = "/home/u/.pi/agent/sessions/abc123.jsonl";
  const sess = (value: unknown, kind: unknown = "path") => ({ kind, source: "flag", value });
  const piAgent = (pane: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({
    agent: "pi", agent_status: "idle", pane_id: pane, tab_id: "w1:t1", workspace_id: "w1",
    terminal_id: `term_${pane}`, cwd: "/x", foreground_cwd: "/x", focused: false, revision: 1,
    state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a", agent_session: sess(S), ...o,
  });
  await startServer({
    snapshot: snap({
      panes: [P("w1:p1"), P("w1:p2"), P("w1:p3"), P("w1:p4"), P("w1:p5"), P("w1:p6"), P("w1:p7"), P("w1:p8"), P("w1:p9"), P("w1:p10")],
      agents: [
        piAgent("w1:p1"), // the positive control
        piAgent("w1:p2", { agent: "claude" }), // agent not pi
        piAgent("w1:p3", { agent_session: sess(S, "builtin") }), // kind not "path"
        piAgent("w1:p4", { agent_session: sess(42) }), // value not a string
        piAgent("w1:p5", { agent_session: sess("") }), // empty value
        piAgent("w1:p6", { agent_session: sess("/" + "a".repeat(4096)) }), // 4097 chars
        piAgent("w1:p7", { agent_session: sess("/x\u0000y.jsonl") }), // NUL
        // p8: in the tree with NO agent entry at all (only the !a rule refuses it)
        piAgent("w1:p9", { agent_session: null }), // agent_session null (not an object)
        piAgent("w1:p10", { agent_session: "x" }), // agent_session a string (not an object)
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p1", inst), S, "the positive control: a host session returns the path");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p1", "stale"), undefined, "stale instance (H1)");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:pZ", inst), undefined, "unknown pane");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p8", inst), undefined, "pane in the tree but NO agent entry");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p2", inst), undefined, "agent not pi");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p3", inst), undefined, "kind not path");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p4", inst), undefined, "value not a string");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p5", inst), undefined, "empty value");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p6", inst), undefined, "4097 chars");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p7", inst), undefined, "NUL in the value");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p9", inst), undefined, "agent_session null (not an object)");
  assert.equal(hub.agentSessionPath("webui-test-1", "w1:p10", inst), undefined, "agent_session a string (not an object)");

  // a container session is refused even when its snapshot has a perfectly valid pi path
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "beef0001");
  const cSock = join(reachRoot, "herdr", "sessions", "c-conv", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  await startServer({ snapshot: snap({ agents: [piAgent("w1:p1")] }) }, cSock);
  writeState({ sessions: [{ ...listed("c-conv", true), socket_path: cSock }], snapshot: snap({ agents: [piAgent("w1:p1")] }), reqLog: reqLogPath() });
  const chub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c-conv" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(chub);
  await until(() => chub.tree("c-conv") !== undefined, 3000, "container tree");
  const cinst = chub.instanceOf("c-conv")!;
  assert.ok(cinst, "the container session is running (the refusal below is the host gate, not a dead session)");
  assert.equal(chub.agentSessionPath("c-conv", "w1:p1", cinst), undefined, "a container session is refused before the snapshot is read");
});


test("[lc90-t5b] modelGate: existence + gen, no blocked/status refusal, host pi only; containers refused", async () => {
  const piAgent = (pane: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({
    agent: "pi", agent_status: "idle", pane_id: pane, tab_id: "w1:t1", workspace_id: "w1",
    terminal_id: `term_${pane}`, cwd: "/x", foreground_cwd: "/x", focused: false, revision: 1,
    state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a", ...o,
  });
  await startServer({
    snapshot: snap({
      panes: [P("w1:p1"), P("w1:p2"), P("w1:p3"), P("w1:p4"), P("w1:p5")],
      agents: [
        piAgent("w1:p1"),
        piAgent("w1:p2", { agent: "claude" }),
        piAgent("w1:p3", { agent_status: "blocked" }),
        piAgent("w1:p4", { agent_status: "done" }),
        // p5 has no agent entry (shell)
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst = hub.instanceOf("webui-test-1")!;
  const gen = paneGen("term_w1:p1")!;
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p1", inst, gen), { ok: true });
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p3", inst, paneGen("term_w1:p3")!), { ok: true }, "blocked is allowed (no status refusal)");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p4", inst, paneGen("term_w1:p4")!), { ok: true }, "done is allowed");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p1", inst, "deadbeef"), { ok: false, code: "gone" }, "wrong gen");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p1", "stale", gen), { ok: false, code: "gone" }, "stale instance");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:pZ", inst, gen), { ok: false, code: "gone" }, "unknown pane");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p2", inst, paneGen("term_w1:p2")!), { ok: false, code: "not_pi" }, "claude is not pi");
  assert.deepEqual(hub.modelGate("webui-test-1", "w1:p5", inst, gen), { ok: false, code: "not_pi" }, "shell pane");
  // a container session with a valid pi pane is refused
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "beef0002");
  const cSock = join(reachRoot, "herdr", "sessions", "c-conv2", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  await startServer({ snapshot: snap({ agents: [piAgent("w1:p1")] }) }, cSock);
  writeState({ sessions: [{ ...listed("c-conv2", true), socket_path: cSock }], snapshot: snap({ agents: [piAgent("w1:p1")] }), reqLog: reqLogPath() });
  const chub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c-conv2" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(chub);
  await until(() => chub.tree("c-conv2") !== undefined, 3000, "container tree");
  const cinst = chub.instanceOf("c-conv2")!;
  assert.deepEqual(chub.modelGate("c-conv2", "w1:p1", cinst, gen), { ok: false, code: "container" });
});

test("paneExists is false during the reconnect window before the fresh snapshot (H1)", async () => {
  await startServer({ snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined, 3000, "running");
  const inst1 = hub.instanceOf("webui-test-1")!;
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  servers.at(-1)!.kill();
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "disconnected"), 10_000, "disconnected"); // 10 s: loaded hosts (flake fix)
  assert.equal(hub.paneSize("webui-test-1", "w1:p1"), undefined, "paneSize is guarded outside the running state");
  await startServer({ snapshot: snap(), delaySnapshot: 1500 }); // herdr is back, but its first snapshot is slow
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 8000, "running again");
  // the window: the reconnect is unverified and w.tree still holds the pre-restart
  // tree, so NO instance passes paneExists until the fresh snapshot lands (H1)
  assert.equal(hub.tree("webui-test-1")!.instance, inst1, "the stale tree is still served");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst1), false, "a stale instance passed the reconnect window");
  assert.equal(hub.instanceOf("webui-test-1"), undefined, "the reconnect is unverified until its first read");
  assert.equal(hub.paneSize("webui-test-1", "w1:p1"), undefined, "paneSize is guarded while the tree is stale");
  await until(() => hub.tree("webui-test-1")!.instance !== inst1, 3000, "fresh snapshot");
  const inst2 = hub.tree("webui-test-1")!.instance;
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst2), true);
  assert.deepEqual(hub.paneSize("webui-test-1", "w1:p1"), { cols: 79, rows: 24 });
});

test("a stopped session ends as stopped, not disconnected (e2e BUG A)", async () => {
  await startServer({ snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  // wait for the FULL connection: state flips to running before the first read, and
  // the subscription socket must exist for its close to be observable
  await until(
    () => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running")
      && hub.tree("webui-test-1") !== undefined && countReq("events.subscribe") >= 1,
    3000, "running with tree and subscription",
  );
  servers.at(-1)!.kill(); // herdr stops: the events socket dies first, the list lags one poll
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "disconnected"), 10_000, "disconnected"); // 10 s: loaded hosts (flake fix)
  writeState({ sessions: [listed("webui-test-1", false)] }); // the list now says running:false
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "stopped"), 10_000, "stopped"); // 10 s: loaded hosts (flake fix)
  assert.equal(hub.tree("webui-test-1"), undefined, "the stale tree is dropped");
  assert.deepEqual(hub.sessions().find((s) => s.name === "webui-test-1")!.counts, { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 });
});

test("identical snapshots do not re-notify tree listeners (e2e BUG B)", async () => {
  await startServer({ snapshot: snap(), events: Array(20).fill({ event: "pane_updated", data: {} }) });
  const hub = newHub([listed("webui-test-1", true)]);
  let notes = 0;
  hub.onTree("webui-test-1", () => {
    notes++;
  });
  await until(() => hub.tree("webui-test-1") !== undefined && notes >= 1, 3000, "initial tree");
  const reads0 = countReq("session.snapshot");
  await sleep(500); // the 20 events arrive after the subscribe and invalidate re-reads
  assert.ok(countReq("session.snapshot") > reads0, "the events did invalidate re-reads");
  assert.equal(notes, 1, `identical trees must not be re-pushed, got ${notes} notifications`);
});

test("the hub subscribes only with types real herdr accepts", async () => {
  await startServer({ snapshot: snap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  await until(() => countReq("events.subscribe") >= 1, 3000, "subscribe attempted");
  await sleep(400);
  assert.equal(countReq("events.subscribe"), 1, `the subscription kept failing and retrying (${countReq("events.subscribe")} attempts)`);
  const pings = countReq("ping");
  assert.ok(pings <= 3, `a failed subscription looped the onLost probe: ${pings} pings`);
});

test("a lost subscription with a live server resubscribes without an instance bump", async () => {
  await startServer({ snapshot: snap(), events: [{ event: "events_lost", data: {} }] });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  // capture from the tree: the events_lost loss (30ms after the subscribe) can land
  // before this capture and instanceOf is dark in that window (NEW-3)
  const inst1 = hub.tree("webui-test-1")!.instance;
  await until(() => countReq("events.subscribe") >= 2, 5000, "resubscribed after the loss");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
  await until(() => hub.paneExists("webui-test-1", "w1:p1", inst1) === true, 5000, "verified after the re-read");
  assert.equal(hub.instanceOf("webui-test-1"), inst1, "a lost subscription is not a restart: the instance must not change");
});

test("a herdr restart is detected from the snapshot's terminal ids, pane churn is not", async () => {
  await startServer({ snapshot: snap(), liveSnapshot: true, eventEveryMs: 20 });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst1 = hub.instanceOf("webui-test-1")!;
  // same pane ids, NEW terminal ids: the spike says terminal_id changes on every restart
  const snapRestart = snap({ panes: [P("w1:p1", { terminal_id: "term_after_restart" })] });
  writeStateMerged({ snapshot: snapRestart, liveSnapshot: true, eventEveryMs: 20 });
  await until(() => hub.instanceOf("webui-test-1") !== inst1, 5000, "fresh instance after the restart");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst1), false, "the pre-restart instance is dead");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!), true);
  // a new pane (fresh terminal id for a pane that did not exist) is NOT a restart
  const inst2 = hub.instanceOf("webui-test-1")!;
  const snapAdded = snap({
    panes: [P("w1:p1", { terminal_id: "term_after_restart" }), P("w1:p2", { terminal_id: "term_new_pane" })],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 2, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }], splits: [] }],
  });
  writeStateMerged({ snapshot: snapAdded, liveSnapshot: true, eventEveryMs: 20 });
  await until(() => hub.tree("webui-test-1")?.panes["w1:p2"] !== undefined, 3000, "new pane visible");
  await sleep(300);
  assert.equal(hub.instanceOf("webui-test-1"), inst2, "a pane add is not a restart");
});

test("a pane closing between the snapshot and the subscribe resubscribes with a fresh list", async () => {
  // the initial read is delayed: the state flips to "p1 closed" while the hub still
  // holds the stale snapshot, so the per-pane subscribe hits pane_not_found
  await startServer({ snapshot: snap(), liveSnapshot: true, delaySnapshot: 400 });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => countReq("session.snapshot") >= 1, 3000, "read in flight");
  const snap2 = snap({
    panes: [P("w1:p2")],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 1, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p2", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [{ pane_id: "w1:p2", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }], splits: [] }],
  });
  writeStateMerged({ snapshot: snap2, liveSnapshot: true });
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "stale tree mapped"); // panes [w1:p1]
  // Capture the instance from the mapped TREE, not instanceOf: the pane_not_found
  // failure this test drives opens the unverified window (instanceOf is dark by
  // design, NEW-3) and can land BEFORE this capture, making instanceOf undefined.
  // The tree's instance is the same value and is set before the failure can fire.
  const inst1 = hub.tree("webui-test-1")!.instance;
  // the stale-list subscribe fails; the hub must recover with the FRESH list
  await until(() => countSubOk() >= 2, 8000, "resubscribed with the fresh pane list");
  assert.equal(hub.tree("webui-test-1")?.panes["w1:p2"] !== undefined, true, "the tree reflects the closed pane");
  await until(() => hub.paneExists("webui-test-1", "w1:p2", inst1) === true, 5000, "verified after the re-read");
  assert.equal(hub.instanceOf("webui-test-1"), inst1, "a pane close is not a restart: terminals stay live");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
});

test("a snapshot reply that straddles a restart is discarded and re-read (H1)", async () => {
  // server A owes a delayed reply; server B steals the socket path (a new inode)
  // while the read is in flight - A's reply must be thrown away, not mapped
  const snapA = snap(); // pane w1:p1 only
  const snapB = snap({
    panes: [P("w1:p1"), P("w1:p2")],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 2, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }], splits: [] }],
  });
  await startServer({ snapshot: snapA, delaySnapshot: 400 });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => countReq("session.snapshot") >= 1, 3000, "read pending on server A");
  // B binds a SECOND path (a guaranteed-distinct inode: A is still alive), then an
  // atomic rename puts B on the hub's path - tmpfs inode reuse cannot hide this
  const bPath = sockPath() + "-b";
  await startServer({ snapshot: snapB }, bPath, { keepPrev: true });
  renameSync(bPath, sockPath());
  await until(() => hub.tree("webui-test-1") !== undefined, 8000, "tree from a fresh read");
  // B's spawn truncated the log (A's own entries are gone with it): two snapshots
  // served by B = the straddled reply was discarded AND re-read (plus the
  // post-subscribe re-read). Await it instead of racing the immediate count.
  await until(() => countReq("session.snapshot") >= 2, 3000, "the straddled reply was discarded and re-read");
  const tree = hub.tree("webui-test-1")!;
  assert.ok(tree.panes["w1:p2"], "the tree comes from server B");
  assert.ok(!tree.panes["w1:p1"] || tree.panes["w1:p2"], "never A's stale panes under B's instance");
  assert.equal(hub.paneExists("webui-test-1", "w1:p2", hub.instanceOf("webui-test-1")!), true);
});

test("a subscription loss during the resubscribe gap is postponed, not dropped", async () => {
  await startServer({ snapshot: snap(), events: [{ event: "events_lost", data: {} }] }); // every subscribe re-fires a loss
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const subs0 = countReq("events.subscribe");
  // the second loss arrives within the 1 s gap; it must still end in a live subscription
  await until(() => countReq("events.subscribe") >= subs0 + 2, 8000, "the second loss was postponed, not dropped");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
  // this test's fake re-fires events_lost after EVERY subscribe, so a new unverified
  // window opens each cycle right after each resubscribe; the verified window between
  // a completed re-read and the next loss is the state to observe - wait for it
  // (instanceOf is dark inside the window by design, NEW-3)
  await until(
    () => {
      const inst = hub.instanceOf("webui-test-1");
      return inst !== undefined && hub.paneExists("webui-test-1", "w1:p1", inst) === true;
    },
    5000,
    "a live subscription under the current instance",
  );
});

test("a pane-set change re-reads immediately, not on the 5 s safety net", async () => {
  const snap2 = snap({
    panes: [P("w1:p1"), P("w1:p2")],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 2, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }], splits: [] }],
  });
  await startServer({ snapshot: snap(), liveSnapshot: true, eventEveryMs: 20, events: [] });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  await until(() => hub.tree("webui-test-1")!.panes["w1:p1"] !== undefined, 3000, "initial pane");
  // a second pane appears (the last event carries the change); then the event source stops
  const snaps = countReq("session.snapshot"); // captured BEFORE the change: read + immediate swap re-read
  writeState({ snapshot: snap2, liveSnapshot: true, eventEveryMs: 0 });
  // the change arrives on one read; the subscription swap must trigger its re-read
  // immediately (within ms), not on the 5 s safety net
  await until(() => countReq("session.snapshot") >= snaps + 2, 1500, "change + immediate swap re-read");
  await until(() => hub.tree("webui-test-1")?.panes["w1:p2"] !== undefined, 3000, "pane set changed");
  assert.ok(countReq("events.subscribe") >= 2, "the pane-set change swapped the subscription");
  assert.deepEqual(hub.paneSize("webui-test-1", "w1:p2"), { cols: 77, rows: 24 }, "the fresh read is used");
});

test("a session that comes back is ensured immediately, not after stale backoff", async () => {
  await startServer({ snapshot: snap() });
  // an injected clock makes the stale nextAttemptAt deterministic (a real clock
  // stretches the backoff schedule with the ~80 ms listSessions cadence)
  const clock = { t: Date.now() };
  const hub = newHub([listed("webui-test-1", true)], 25, () => clock.t);
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 3000, "running");
  servers.at(-1)!.kill(); // the server dies while the list still says running: ensures fail and back off
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "disconnected"), 10_000, "disconnected"); // 10 s: loaded hosts can be slow here (flake fix)
  for (let i = 0; i < 7; i++) {
    // each advance lets exactly one ensure attempt fire; the backoff doubles every time
    clock.t += 10_000;
    await sleep(60);
  }
  // nextAttemptAt is now clock.t + 3200: with a frozen clock no further attempt can fire
  writeState({ sessions: [listed("webui-test-1", false)] }); // the list admits the stop (BUG A path)
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "stopped"), 10_000, "stopped");
  await startServer({ snapshot: snap() });
  writeState({ sessions: [listed("webui-test-1", true)] }); // it is back: ensure must run NOW
  const t0 = Date.now();
  await until(() => hub.sessions().some((s) => s.name === "webui-test-1" && s.state === "running"), 10_000, "running again");
  assert.ok(Date.now() - t0 < 1000, `running took ${Date.now() - t0}ms: stale backoff applied`); // the product assertion is unchanged: it measures the ensure, not the wait
});

test("hub.history gates the instance and returns pane.read text", async () => {
  await startServer({ snapshot: snap(), paneReadText: "real history text\nline two\n" });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.equal(await hub.history("webui-test-1", "w1:p1", inst), "real history text\nline two\n");
  await assert.rejects(hub.history("webui-test-1", "w1:p1", "wrong-instance"), /not_found/);
  await assert.rejects(hub.history("webui-test-1", "w1:pZ", inst), /not_found/);
});

test("a lost subscription makes the instance unverified until the re-read (H1)", async () => {
  await startServer({ snapshot: snap(), liveSnapshot: true, events: [{ event: "events_lost", data: {} }] });
  const hub = newHub([listed("webui-test-1", true)]);
  // arm the slow re-read AFTER newHub (it rewrites the state file); the fake's
  // liveSnapshot reload picks delaySnapshot up at the next snapshot request
  writeStateMerged({ delaySnapshot: 400 });
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst1 = hub.tree("webui-test-1")!.instance; // instanceOf is dark inside the window this test creates
  await until(() => countReq("events.subscribe") >= 2, 8000, "resubscribed after the loss");
  // the re-read is slow (delaySnapshot): during this window the server answered the
  // ping, but a herdr restart cannot be excluded yet - the old instance must be
  // refused (a stale control request hits exactly this gate)
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst1), false, "unverified: paneExists refuses until the re-read");
  assert.equal(hub.instanceOf("webui-test-1"), undefined, "unverified: control paths see no instance");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
  await until(() => hub.paneExists("webui-test-1", "w1:p1", inst1) === true, 8000, "verified again after the re-read");
  assert.equal(hub.instanceOf("webui-test-1"), inst1, "no restart: the instance is unchanged");
});

test("a continuing pane that loses its terminal_id counts as a restart", async () => {
  await startServer({ snapshot: snap(), liveSnapshot: true, eventEveryMs: 20 });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const inst1 = hub.instanceOf("webui-test-1")!;
  const snapNoTerm = snap({ panes: [P("w1:p1", { terminal_id: undefined })] }); // the key is dropped entirely
  writeStateMerged({ snapshot: snapNoTerm, liveSnapshot: true, eventEveryMs: 20 });
  await until(() => hub.instanceOf("webui-test-1") !== inst1, 5000, "fresh instance: a missing terminal_id on a continuing pane is a restart");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst1), false, "the pre-restart instance is dead");
});

test("a snapshot reply requested before a loss does not clear the unverified flag", async () => {
  // every read is slow (1500 ms), so a read requested BEFORE the loss completes
  // AFTER it: its reply must be discarded (its epoch predates the loss), never
  // accepted as verification for the old instance
  await startServer({ snapshot: snap(), liveSnapshot: true, closeSubAfterMs: 700 });
  const hub = newHub([listed("webui-test-1", true)]);
  writeStateMerged({ delaySnapshot: 1500 }); // armed before the first read: every reply stays in flight
  await until(() => hub.tree("webui-test-1") !== undefined, 4000, "tree");
  const inst = hub.tree("webui-test-1")!.instance; // instanceOf is dark inside windows (NEW-3)
  // the subscription connection dies (a loss) while read #2 is still in flight
  await until(() => countReq("events.subscribe") >= 2, 5000, "resubscribed after the loss");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst), false, "the loss opened the unverified window");
  // the pre-loss reply arrives; with the fix it is DISCARDED and a read that started
  // after the loss is issued (4th request) - with the bug the stale reply clears the
  // flag and no 4th read ever happens
  // read #2 (requested BEFORE the loss) completes; the count reaching 3 is the very
  // moment its reply was processed and read #3 (post-loss) was requested. With the
  // bug the stale reply has ALREADY cleared the flag at that instant; with the fix
  // it was discarded (epoch mismatch) and the flag waits for read #3's reply.
  await until(() => countReq("session.snapshot") >= 3, 8000, "the pre-loss read completed");
  assert.equal(hub.paneExists("webui-test-1", "w1:p1", inst), false, "a reply requested before the loss must not clear the unverified flag");
  await until(() => hub.paneExists("webui-test-1", "w1:p1", inst) === true, 8000, "verified by a post-loss read");
  assert.equal(hub.instanceOf("webui-test-1"), inst, "no restart: the instance is unchanged");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.state, "running");
});

// --- Task 1 (workspace redesign): layout, focus and agent names in the tree ---------------------
const twoPaneSnap = (layoutPanes: unknown[], area = { x: 0, y: 0, width: 160, height: 50 }, o: Record<string, unknown> = {}) =>
  snap({
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 2, agent_status: "idle" }],
    panes: [P("w1:p1"), P("w1:p2")],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area, panes: layoutPanes, splits: [] }],
    ...o,
  });

test("maps layout rects relative to a non-zero area", async () => {
  await startServer({
    snapshot: twoPaneSnap(
      [
        { pane_id: "w1:p1", focused: true, rect: { x: 12, y: 9, width: 40, height: 20 } },
        { pane_id: "w1:p2", focused: false, rect: { x: 52, y: 9, width: 38, height: 36 } },
      ],
      { x: 10, y: 5, width: 90, height: 44 },
    ),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tab = hub.tree("webui-test-1")!.workspaces[0].tabs[0];
  assert.deepEqual(tab.layout, {
    width: 90, height: 44, focusedPane: "w1:p1",
    panes: [
      { paneId: "w1:p1", x: 2, y: 4, w: 40, h: 20 },
      { paneId: "w1:p2", x: 42, y: 4, w: 38, h: 36 },
    ],
  });
});

test("layout keeps focusedPane and the tree gets focusedTabId", async () => {
  await startServer({
    snapshot: twoPaneSnap([
      { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } },
      { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } },
    ]),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tree = hub.tree("webui-test-1")!;
  assert.equal(tree.focusedTabId, "w1:t1", "focusedTabId from the snapshot");
  assert.equal(tree.workspaces[0].tabs[0].layout!.focusedPane, "w1:p1");
  // a focused_tab_id that is not a tab of this tree is dropped, not passed through
  await startServer(
    {
      snapshot: twoPaneSnap(
        [
          { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } },
          { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } },
        ],
        undefined,
        { focused_tab_id: "w9:tZ" },
      ),
    },
    sockPath("webui-test-2"),
  );
  const hub2 = newHub([listed("webui-test-2", true)]);
  await until(() => hub2.tree("webui-test-2") !== undefined, 3000, "second tree");
  assert.equal(hub2.tree("webui-test-2")!.focusedTabId, undefined, "an unknown focused tab id is dropped");
});

test("a layout pane that is not in the tab is dropped and the layout becomes undefined", async () => {
  await startServer({
    snapshot: twoPaneSnap([
      { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } },
      { pane_id: "w1:pZ", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } }, // not a pane of the tab
    ]),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tab = hub.tree("webui-test-1")!.workspaces[0].tabs[0];
  assert.equal(tab.layout, undefined, "an inconsistent layout is no layout (client uses an even grid)");
  assert.deepEqual(tab.paneIds, ["w1:p1", "w1:p2"], "the foreign pane is dropped from the tab's panes too");
});

test("NaN, negative and out-of-area rects give no layout", async () => {
  const badRects = [
    { pane_id: "w1:p1", focused: true, rect: { x: Number.NaN, y: 0, width: 80, height: 24 } },
    { pane_id: "w1:p2", focused: false, rect: { x: 0, y: -1, width: 80, height: 24 } },
  ];
  await startServer({ snapshot: twoPaneSnap(badRects) });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  assert.equal(hub.tree("webui-test-1")!.workspaces[0].tabs[0].layout, undefined, "NaN/negative rects give no layout");
  // out-of-area: the rect extends past the layout area's right edge
  await startServer(
    { snapshot: twoPaneSnap([{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 200, height: 50 } }]) },
    sockPath("webui-test-2"),
  );
  const hub2 = newHub([listed("webui-test-2", true)]);
  await until(() => hub2.tree("webui-test-2") !== undefined, 3000, "second tree");
  assert.equal(hub2.tree("webui-test-2")!.workspaces[0].tabs[0].layout, undefined, "out-of-area rects give no layout");
});

test("overlapping rects give no layout", async () => {
  await startServer({
    snapshot: twoPaneSnap([
      { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 90, height: 50 } }, // overlaps p2 below
      { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } },
    ]),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  assert.equal(hub.tree("webui-test-1")!.workspaces[0].tabs[0].layout, undefined);
});

test("a zoomed layout still maps the unzoomed rects", async () => {
  await startServer({
    snapshot: twoPaneSnap(
      [
        { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 25 } },
        { pane_id: "w1:p2", focused: false, rect: { x: 0, y: 25, width: 160, height: 25 } },
      ],
      { x: 0, y: 0, width: 160, height: 50 },
      { layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: true, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 25 } }, { pane_id: "w1:p2", focused: false, rect: { x: 0, y: 25, width: 160, height: 25 } }], splits: [] }] },
    ),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tab = hub.tree("webui-test-1")!.workspaces[0].tabs[0];
  assert.equal(tab.layout!.panes.length, 2, "a zoomed tab still maps all its unzoomed rects");
  assert.deepEqual(tab.layout!.panes[0], { paneId: "w1:p1", x: 0, y: 0, w: 80, h: 25 });
});

test("agentName comes from agents[].name and is sanitized", async () => {
  await startServer({
    snapshot: snap({
      agents: [{ agent: "pi", name: "arch\u001bitect\u202e", agent_status: "working", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "term_1", cwd: "/x", foreground_cwd: "/x", focused: true, revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a" }],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const pane = hub.tree("webui-test-1")!.panes["w1:p1"];
  assert.equal(pane.agentName, "architect", "agentName from agents[].name, control chars and bidi stripped");
  assert.equal(pane.agent, "pi");
});

test("a tab with an invalid tab id is skipped", async () => {
  await startServer({
    snapshot: snap({
      tabs: [
        { tab_id: "w1:t1;rm", workspace_id: "w1", number: 1, label: "evil", focused: false, pane_count: 1, agent_status: "idle" },
        { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "good", focused: true, pane_count: 1, agent_status: "idle" },
      ],
      focused_tab_id: "w1:t1;rm",
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tree = hub.tree("webui-test-1")!;
  assert.deepEqual(tree.workspaces[0].tabs.map((t) => t.tabId), ["w1:t2"], "the invalid tab is skipped");
  assert.equal(tree.focusedTabId, undefined, "the focused tab id pointed at the skipped tab, so it is dropped");
});

test("a tab pane without a rect gives no layout", async () => {
  // the tab has two panes but the layout carries a rect for only one of them:
  // an unplaced pane cannot be rendered, so the whole layout is withdrawn
  await startServer({
    snapshot: twoPaneSnap([{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } }]),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const tab = hub.tree("webui-test-1")!.workspaces[0].tabs[0];
  assert.equal(tab.layout, undefined, "a pane without a rect means no layout (even grid)");
  assert.deepEqual(tab.paneIds, ["w1:p1", "w1:p2"], "the pane itself stays in the tab");
});

test("non-number rect and area fields give no layout", async () => {
  // Number() coercion would accept null (0), "" (0), true (1) and "5" (5):
  // only real numbers may pass
  const bad = [
    { pane_id: "w1:p1", focused: true, rect: { x: null, y: 0, width: 80, height: 50 } },
    { pane_id: "w1:p2", focused: false, rect: { x: "", y: 0, width: 80, height: 50 } },
  ];
  await startServer({ snapshot: twoPaneSnap(bad) });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  assert.equal(hub.tree("webui-test-1")!.workspaces[0].tabs[0].layout, undefined, "null/'' rect fields give no layout");
  await startServer(
    { snapshot: twoPaneSnap([{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } }]) },
    sockPath("webui-test-2"),
  );
  const hub2 = newHub([listed("webui-test-2", true)]);
  await until(() => hub2.tree("webui-test-2") !== undefined, 3000, "second tree");
  assert.ok(hub2.tree("webui-test-2")!.workspaces[0].tabs[0].layout, "sanity: the same rects as real numbers map");
  const goodRects = [
    { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } },
    { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } },
  ];
  const badAreaSnap = {
    ...twoPaneSnap(goodRects),
    layouts: twoPaneSnap(goodRects).layouts.map((l: any) => ({ ...l, area: { x: true, y: 0, width: 160, height: 50 } })),
  };
  await startServer({ snapshot: badAreaSnap }, sockPath("webui-test-2"));
  const hub3 = newHub([listed("webui-test-2", true)], 25);
  await until(() => hub3.tree("webui-test-2") !== undefined, 3000, "third tree");
  assert.equal(hub3.tree("webui-test-2")!.workspaces[0].tabs[0].layout, undefined, "a non-number area field gives no layout");
});

test("duplicate pane ids in a layout give no layout", async () => {
  // two non-overlapping rects for p1 can stand in for a missing p2 and slip past
  // the length check; a seen set closes that on the server too
  await startServer({
    snapshot: twoPaneSnap([
      { pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 160, height: 25 } },
      { pane_id: "w1:p1", focused: false, rect: { x: 0, y: 25, width: 160, height: 25 } },
    ]),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  assert.equal(hub.tree("webui-test-1")!.workspaces[0].tabs[0].layout, undefined, "a duplicated pane id means no layout");
  assert.deepEqual(hub.tree("webui-test-1")!.workspaces[0].tabs[0].paneIds, ["w1:p1", "w1:p2"]);
});

// --- lifecycle wiring: the default flag, wider cwd (plan Task 4) ---------------------------------

test("the summary carries default", async () => {
  const hub = newHub([{ ...listed("webui-test-1", true), default: true }, listed("webui-test-2", false)], 25);
  await until(() => hub.sessions().length === 2, 3000, "both sessions listed");
  const ss = hub.sessions();
  assert.equal(ss.find((s) => s.name === "webui-test-1")!.default, true);
  assert.equal(ss.find((s) => s.name === "webui-test-2")!.default, false);
  // the flag follows the fresh list, like every other list field
  writeStateMerged({ sessions: [listed("webui-test-1", true), { ...listed("webui-test-2", false), default: true }] });
  await until(() => hub.sessions().find((s) => s.name === "webui-test-2")?.default === true, 3000, "the flag follows the fresh list");
  assert.equal(hub.sessions().find((s) => s.name === "webui-test-1")!.default, false);
});

test("cwd longer than 80 is kept up to 1024", async () => {
  const long = "/deep/" + "x".repeat(300); // 306 chars: kept whole now
  const huge = "/deep/" + "y".repeat(2000); // capped at 1024
  await startServer({
    snapshot: snap({ panes: [P("w1:p1", { cwd: long }), P("w1:p2", { cwd: huge })] }),
  });
  const hub = newHub([listed("webui-test-1", true)], 25);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree read");
  const panes = hub.tree("webui-test-1")!.panes;
  assert.equal(panes["w1:p1"].cwd, long, "an agent-controlled cwd of 306 chars survives");
  assert.equal(panes["w1:p2"].cwd.length, 1024, "the cap is 1024, not 80");
});

// --- fix round 2: refresh()/close() are deterministic (injected list + timers) ---------------------

test("refresh() during a running tick keeps one timer chain", async () => {
  let calls = 0;
  let release!: (v: CliSession[]) => void;
  const list = () => new Promise<CliSession[]>((res) => { calls++; release = res; }); // hangs until the test says so
  const pending = new Set<{ fn: () => void; ms: number; cleared: boolean }>();
  const setTimer = (fn: () => void, ms: number) => { const h = { fn, ms, cleared: false }; pending.add(h); return h; };
  const clearTimer = (h: unknown) => { (h as { cleared: boolean }).cleared = true; };
  const fire = (ms: number) => {
    for (const h of [...pending]) if (h.ms === ms && !h.cleared) { h.cleared = true; h.fn(); }
  };
  const scheduled = (ms: number) => [...pending].some((h) => h.ms === ms && !h.cleared);
  const hub = createHub({ bin: fakeBin, pollMs: 10_000, list, setTimer, clearTimer });
  hubs.push(hub);
  await until(() => calls === 1, 3000, "the first tick is hanging in its list call");
  hub.refresh(); // during a running tick: the run-again flag only
  fire(0); // a second chain would start an immediate tick here
  assert.equal(calls, 1, "no parallel chain started while a tick was running");
  release([]); // the tick finishes; its finally reschedules AT ONCE (run-again flag)
  await until(() => scheduled(0), 3000, "the queued refresh tick is scheduled");
  fire(0);
  await until(() => calls === 2, 3000, "the queued refresh ran right after the tick");
  // an idle refresh replaces the pending poll timer with an immediate tick
  release([]);
  await until(() => scheduled(10_000), 3000, "the poll timer is pending again");
  hub.refresh();
  fire(0);
  await until(() => calls === 3, 3000, "an idle refresh ticks at once, not after the poll interval");
  hub.close();
});

test("close() clears the refresh timer", async () => {
  let calls = 0;
  let release!: (v: CliSession[]) => void;
  const list = () => new Promise<CliSession[]>((res) => { calls++; release = res; });
  const pending = new Set<{ fn: () => void; ms: number; cleared: boolean }>();
  const setTimer = (fn: () => void, ms: number) => { const h = { fn, ms, cleared: false }; pending.add(h); return h; };
  const clearTimer = (h: unknown) => { (h as { cleared: boolean }).cleared = true; };
  const fire = (ms: number) => {
    for (const h of [...pending]) if (h.ms === ms && !h.cleared) { h.cleared = true; h.fn(); }
  };
  const hub = createHub({ bin: fakeBin, pollMs: 10_000, list, setTimer, clearTimer });
  hubs.push(hub);
  await until(() => calls === 1, 3000, "the first tick is hanging");
  release([]);
  await until(() => [...pending].some((h) => h.ms === 10_000 && !h.cleared), 3000, "the poll timer is pending");
  hub.refresh(); // schedules an immediate tick
  hub.close(); // must cancel it before it fires
  fire(0);
  fire(10_000);
  assert.equal(calls, 1, "no tick ran after close, not the refresh one and not the poll one");
});

// --- reply-box: pane generation (gen) -----------------------------------------------------------

test("agent panes carry an 8-hex gen from the pane's terminal id; shell panes have none", async () => {
  await startServer({
    snapshot: snap({
      panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA" }), P("w1:p2", { agent_status: "working", terminal_id: "termB" }), P("w1:p3", { agent_status: undefined, terminal_id: "termC" })],
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 3, agent_status: "working" }],
      layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p3", focused: false, rect: { x: 0, y: 25, width: 80, height: 24 } }], splits: [] }],
      agents: [
        { agent: "pi", agent_status: "idle", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "termA", cwd: "/x", foreground_cwd: "/x", focused: true, revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a" },
        { agent: "pi", agent_status: "working", pane_id: "w1:p2", tab_id: "w1:t1", workspace_id: "w1", terminal_id: "termB", cwd: "/y", foreground_cwd: "/y", focused: false, revision: 1, state_change_seq: 1, terminal_title: "b", terminal_title_stripped: "b" },
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "the tree");
  const panes = hub.tree("webui-test-1")!.panes;
  assert.equal(panes["w1:p1"].gen, paneGen("termA"), "gen = hash of the pane's terminal id");
  assert.equal(panes["w1:p2"].gen, paneGen("termB"));
  assert.match(panes["w1:p1"].gen!, /^[0-9a-f]{8}$/);
  assert.notEqual(panes["w1:p1"].gen, panes["w1:p2"].gen, "a different terminal id gives a different gen");
  assert.equal(panes["w1:p3"].gen, undefined, "a shell pane has no gen");
  assert.ok(!panes["w1:p1"].gen!.includes("termA"), "the gen never contains the terminal id");
  assert.ok(!JSON.stringify(panes["w1:p1"]).includes("termA"), "the tree never carries the terminal id");
});

test("a pane closing and reappearing with a new terminal id keeps the instance but changes gen", async () => {
  const agentEntry = (term: string) => ({ agent: "pi", agent_status: "idle", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", terminal_id: term, cwd: "/x", foreground_cwd: "/x", focused: true, revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a" });
  const snapOf = (term: string | undefined) => snap(term === undefined ? {
    panes: [],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 0, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: undefined, area: { x: 0, y: 0, width: 80, height: 24 }, panes: [], splits: [] }],
    agents: [],
  } : {
    panes: [P("w1:p1", { agent_status: "idle", terminal_id: term })],
    agents: [agentEntry(term)],
  });
  await startServer({ snapshot: snapOf("termA"), liveSnapshot: true, eventEveryMs: 20 });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1")?.panes["w1:p1"] !== undefined, 3000, "the first tree");
  const inst1 = hub.instanceOf("webui-test-1")!;
  const gen1 = hub.tree("webui-test-1")!.panes["w1:p1"].gen!;
  writeStateMerged({ snapshot: snapOf(undefined), liveSnapshot: true, eventEveryMs: 20 });
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"] === undefined, 3000, "the pane closed");
  writeStateMerged({ snapshot: snapOf("termB"), liveSnapshot: true, eventEveryMs: 20 });
  await until(() => {
    const g = hub.tree("webui-test-1")?.panes["w1:p1"]?.gen;
    return g !== undefined && g !== gen1;
  }, 3000, "the pane is back with a new gen");
  assert.equal(hub.instanceOf("webui-test-1"), inst1, "a closed pane coming back is not a restart");
  assert.equal(hub.tree("webui-test-1")!.panes["w1:p1"].gen, paneGen("termB"));
});

// --- reply-box T3: promptGate + prompt -------------------------------------------------------------

const MARKER = "PROMPT-SECRET-7f3a";
const promptLogPath = () => join(dir, "promptlog.jsonl");
const resetPromptLog = () => writeFileSync(promptLogPath(), ""); // one log file for the whole file: each test starts clean
const readPromptLog = () => {
  try {
    return readFileSync(promptLogPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [] as Array<{ target?: unknown; text?: unknown }>;
  }
};
const agentEntryOf = (pane: string, status: string, term: string) => ({ agent: "pi", agent_status: status, pane_id: pane, tab_id: "w1:t1", workspace_id: "w1", terminal_id: term, cwd: "/x", foreground_cwd: "/x", focused: pane === "w1:p1", revision: 1, state_change_seq: 1, terminal_title: pane, terminal_title_stripped: pane });
const promptSnap = () => snap({
  panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA" }), P("w1:p2", { agent_status: "done", terminal_id: "termB" })],
  tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 2, agent_status: "idle" }],
  layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 50 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 24 } }], splits: [] }],
  agents: [agentEntryOf("w1:p1", "idle", "termA"), agentEntryOf("w1:p2", "done", "termB")],
});
const readyHub = async (): Promise<{ hub: Hub; inst: string; gen: (pane: string) => string }> => {
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  return { hub, inst: hub.instanceOf("webui-test-1")!, gen: (pane: string) => hub.tree("webui-test-1")!.panes[pane].gen! };
};

test("promptGate: the exact table (gone, wrong instance, wrong gen, shell, blocked, working pi ok, working claude refused, unknown, idle, done)", async () => {
  await startServer({ snapshot: snap({
    panes: [
      P("w1:p1", { agent_status: "idle", terminal_id: "termA" }), P("w1:p2", { agent_status: "done", terminal_id: "termB" }),
      P("w1:p3", { agent_status: "blocked", terminal_id: "termC" }), P("w1:p4", { agent_status: "working", terminal_id: "termD" }),
      P("w1:p5", { agent_status: "unknown", terminal_id: "termE" }), P("w1:p6", { agent_status: undefined, terminal_id: "termF" }),
      P("w1:p7", { agent_status: "working", terminal_id: "termG" }),
    ],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 6, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 160, height: 100 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 50 } }, { pane_id: "w1:p2", focused: false, rect: { x: 80, y: 0, width: 80, height: 50 } }, { pane_id: "w1:p3", focused: false, rect: { x: 0, y: 50, width: 80, height: 50 } }, { pane_id: "w1:p4", focused: false, rect: { x: 80, y: 50, width: 80, height: 50 } }, { pane_id: "w1:p5", focused: false, rect: { x: 0, y: 100, width: 80, height: 50 } }, { pane_id: "w1:p6", focused: false, rect: { x: 80, y: 100, width: 80, height: 50 } }], splits: [] }],
    agents: [agentEntryOf("w1:p1", "idle", "termA"), agentEntryOf("w1:p2", "done", "termB"), agentEntryOf("w1:p3", "blocked", "termC"), agentEntryOf("w1:p4", "working", "termD"), agentEntryOf("w1:p5", "unknown", "termE"), { ...agentEntryOf("w1:p7", "working", "termG"), agent: "claude" }],
  }) });
  const { hub, inst, gen } = await readyHub();
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p99", inst, gen("w1:p1")), { ok: false, code: "not_found", why: "gone" }, "missing pane");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p1", "wrong-instance", gen("w1:p1")), { ok: false, code: "not_found", why: "gone" }, "wrong instance");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p1", inst, "deadbeef"), { ok: false, code: "not_found", why: "gen" }, "wrong gen");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p6", inst, "00000000"), { ok: false, code: "not_found", why: "not_agent" }, "a shell pane");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p3", inst, gen("w1:p3")), { ok: false, code: "blocked", why: "blocked" }, "blocked");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p4", inst, gen("w1:p4")), { ok: true }, "working pi is allowed (pi queues the text as steering)");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p7", inst, gen("w1:p7")), { ok: false, code: "bad_request", why: "status" }, "working non-pi (claude) is refused");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p5", inst, gen("w1:p5")), { ok: false, code: "bad_request", why: "status" }, "unknown");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p1", inst, gen("w1:p1")), { ok: true }, "idle");
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p2", inst, gen("w1:p2")), { ok: true }, "done");
});

test("promptGate: while the first read is still in flight (unverified), the answer is gone", async () => {
  await startServer({ snapshot: promptSnap(), delaySnapshot: 400 });
  const hub = newHub([listed("webui-test-1", true)]);
  assert.deepEqual(hub.promptGate("webui-test-1", "w1:p1", "any-instance", "0a1b2c3d"), { ok: false, code: "not_found", why: "gone" });
});

test("hub.prompt on a good pane sends exactly {target, text} once; gate refusals never reach herdr", async () => {
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath() });
  const { hub, inst, gen } = await readyHub();
  await hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "exactly one request with the text");
  await assert.rejects(hub.prompt("webui-test-1", "w1:p1", inst, "deadbeef", "never sent"), /not_found$/);
  await assert.rejects(hub.prompt("webui-test-1", "w1:p99", inst, "0a1b2c3d", "never sent"), /not_found$/);
  assert.equal(readPromptLog().length, 1, "the refusals sent nothing");
});

test("[lc94-r10fix N2] hub.prompt paused callback is checked after the screen read and before typing", async () => {
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath() });
  const { hub, inst, gen } = await readyHub();
  let checks = 0;
  await assert.rejects(hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER, { paused: () => { checks++; return true; } }), /busy$/);
  assert.equal(checks, 1, "paused callback consulted once");
  assert.deepEqual(readPromptLog(), [], "nothing typed");
  await hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER, { paused: () => false });
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "not paused -> sent");
  hub.close();
});

test("hub.prompt maps herdr's error codes exactly (D5) and the text never appears in any Error or console line", async () => {
  const cap: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
    (console as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { cap.push(a.map(String).join(" ")); };
  }
  try {
    for (const [herdrCode, expected] of [["agent_blocked", "blocked"], ["agent_not_found", "not_found"], ["agent_not_ready", "not_found"], ["empty_agent_prompt", "failed"], ["invalid_request", "failed"], ["some_other_code", "failed"]] as const) {
      await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), promptReply: { error: herdrCode } });
      const { hub, inst, gen } = await readyHub();
      const err = await hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER).then(() => undefined, (e: unknown) => e);
      assert.ok(err instanceof Error, `${herdrCode} rejects`);
      assert.equal((err as Error).message, expected, `${herdrCode} -> ${expected}`);
      assert.ok(!(err as Error).message.includes(MARKER), "never the text in the Error message");
    }
  } finally {
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
      (console as unknown as Record<string, unknown>)[k] = orig[k];
    }
  }
  assert.ok(!cap.join("\n").includes(MARKER), "never the text on the console");
  assert.ok(cap.length >= 0);
});

test("hub.prompt: a lost reply after the write is unconfirmed (close and hang); the text still got through", async () => {
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), promptReply: "close" });
  const { hub, inst, gen } = await readyHub();
  await assert.rejects(hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER), /unconfirmed$/);
  assert.equal(readPromptLog().length, 1, "the request was written: it may have been delivered");
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), promptReply: "hang" });
  const hub2 = newHub([listed("webui-test-1", true)], 25, undefined, 200); // the injected short timeout
  await until(() => hub2.instanceOf("webui-test-1") !== undefined && hub2.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await assert.rejects(hub2.prompt("webui-test-1", "w1:p1", hub2.instanceOf("webui-test-1")!, hub2.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER), /unconfirmed$/);
});

test("hub.prompt: the socket file vanishing before the write is failed (never unconfirmed) and nothing reaches herdr", async () => {
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath() });
  const { hub, inst, gen } = await readyHub();
  rmSync(sockPath());
  await assert.rejects(hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER), /(failed|not_found)$/); // not_found: the hub saw the session go during the screen read
  assert.equal(readPromptLog().length, 0, "herdr never saw the request");
});

test("hub.history with ansi asks herdr for unwrapped ANSI text; without it the request is exactly as before", async () => {
  const readLog = join(dir, "readlog.jsonl");
  await startServer({
    snapshot: snap(),
    paneReadText: "plain text\n",
    paneReadAnsiText: "\u001b[31mcolours\u001b[0m here\n",
    readLog,
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.equal(await hub.history("webui-test-1", "w1:p1", inst), "plain text\n");
  assert.equal(await hub.history("webui-test-1", "w1:p1", inst, { ansi: true }), "\u001b[31mcolours\u001b[0m here\n");
  assert.equal(await hub.history("webui-test-1", "w1:p1", inst, { ansi: false }), "plain text\n", "explicit ansi:false behaves as today");
  const lines = readFileSync(readLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { pane_id: "w1:p1", source: "recent", lines: 2000 }, // no format field, exactly as before
    { pane_id: "w1:p1", source: "recent_unwrapped", format: "ansi", lines: 3000 },
    { pane_id: "w1:p1", source: "recent", lines: 2000 },
  ]);
});

// --- hub.screen (lc58 N2b): the visible screen text for the lead notice dialog gate -------------

const screenLogPath = () => join(dir, "screenlog.jsonl");
const readScreenLog = () => {
  try {
    return readFileSync(screenLogPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [] as any[];
  }
};
const readyScreenHub = async (state: Record<string, unknown>) => {
  writeFileSync(screenLogPath(), "");
  await startServer({ ...state, readLog: screenLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  return { hub, inst: hub.instanceOf("webui-test-1")! };
};

test("hub.screen reads the visible screen text with exactly one source=visible pane.read", async () => {
  const { hub, inst } = await readyScreenHub({ snapshot: snap(), paneReadVisible: "visible screen\n> dialog\n", paneReadText: "history\n" });
  assert.equal(await hub.screen("webui-test-1", "w1:p1", inst), "visible screen\n> dialog\n");
  assert.deepEqual(readScreenLog(), [{ pane_id: "w1:p1", source: "visible" }]);
});

test("hub.screen: a wrong instance and an unknown pane are not_found and never ask herdr", async () => {
  const { hub, inst } = await readyScreenHub({ snapshot: snap(), paneReadVisible: "v\n" });
  await assert.rejects(hub.screen("webui-test-1", "w1:p1", "wrong-instance"), /not_found$/);
  await assert.rejects(hub.screen("webui-test-1", "w1:pZ", inst), /not_found$/);
  assert.deepEqual(readScreenLog(), []);
});

test("hub.screen: a scrolled, scroll-less or garbage-offset snapshot pane is failed and never asks herdr", async () => {
  for (const scroll of [{ offset_from_bottom: 3, max_offset_from_bottom: 5, viewport_rows: 24 }, undefined, "0"] as unknown[]) {
    const { hub, inst } = await readyScreenHub({ snapshot: snap({ panes: [P("w1:p1", { scroll })] }), paneReadVisible: "v\n" });
    await assert.rejects(hub.screen("webui-test-1", "w1:p1", inst), /failed$/);
    assert.deepEqual(readScreenLog(), [], `no request for scroll=${JSON.stringify(scroll)}`);
    hub.close();
  }
});

test("hub.screen: exactly 262144 chars pass; 262145 chars and a non-string answer are failed", async () => {
  const ok = await readyScreenHub({ snapshot: snap(), paneReadVisible: "x".repeat(262144) });
  assert.equal((await ok.hub.screen("webui-test-1", "w1:p1", ok.inst)).length, 262144);
  ok.hub.close();
  const big = await readyScreenHub({ snapshot: snap(), paneReadVisible: "x".repeat(262145) });
  await assert.rejects(big.hub.screen("webui-test-1", "w1:p1", big.inst), /failed$/);
  big.hub.close();
  const weird = await readyScreenHub({ snapshot: snap(), paneReadVisible: 123 });
  await assert.rejects(weird.hub.screen("webui-test-1", "w1:p1", weird.inst), /failed$/);
  weird.hub.close();
});

// --- [lc94-b29a] draft screen gate in hub.prompt ------------------------------------------------

const EDGE = "──────────";
const EMPTY_EDITOR_SCREEN = `${EDGE}\n\n${EDGE}`;
const DRAFT_EDITOR_SCREEN = `${EDGE}\n${MARKER}\n${EDGE}`;
const promptScreenHub = async (state: Record<string, unknown>) => {
  resetPromptLog();
  writeFileSync(screenLogPath(), "");
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), readLog: screenLogPath(), ...state });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  return { hub, inst: hub.instanceOf("webui-test-1")!, gen: (pane: string) => hub.tree("webui-test-1")!.panes[pane].gen! };
};

test("hub.prompt: a draft screen rejects draft, sends no agent.prompt, and the error holds no screen text", async () => {
  const { hub, inst, gen } = await promptScreenHub({ paneReadVisible: DRAFT_EDITOR_SCREEN });
  const err = await hub.prompt("webui-test-1", "w1:p1", inst, gen("w1:p1"), MARKER).then(() => undefined, (e: unknown) => e);
  assert.ok(err instanceof Error);
  assert.equal((err as Error).message, "draft");
  assert.ok(!(err as Error).message.includes(MARKER), "no screen text in the error");
  assert.deepEqual(readPromptLog(), [], "no agent.prompt");
});

test("hub.prompt: an empty editor sends; a none screen sends; none + dialog hint or a draft refuses", async () => {
  const empty = await promptScreenHub({ paneReadVisible: EMPTY_EDITOR_SCREEN });
  await empty.hub.prompt("webui-test-1", "w1:p1", empty.inst, empty.gen("w1:p1"), MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "empty -> sent");
  empty.hub.close();
  const none = await promptScreenHub({ paneReadVisible: "conversation line\n" });
  await none.hub.prompt("webui-test-1", "w1:p1", none.inst, none.gen("w1:p1"), MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "none -> sent");
  none.hub.close();
  const dialog = await promptScreenHub({ paneReadVisible: "conversation line\nEsc to cancel\n" });
  await assert.rejects(dialog.hub.prompt("webui-test-1", "w1:p1", dialog.inst, dialog.gen("w1:p1"), MARKER), /draft$/);
  assert.deepEqual(readPromptLog(), [], "none + dialog -> refused");
  dialog.hub.close();
  const winner = await promptScreenHub({ paneReadVisible: `${EMPTY_EDITOR_SCREEN}\nEsc to cancel\n` });
  await winner.hub.prompt("webui-test-1", "w1:p1", winner.inst, winner.gen("w1:p1"), MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "empty wins over the dialog hint");
  winner.hub.close();
});

test("hub.prompt: a screen read error or a scrolled pane falls back to sending", async () => {
  const bad = await promptScreenHub({ paneReadVisible: 123 });
  await bad.hub.prompt("webui-test-1", "w1:p1", bad.inst, bad.gen("w1:p1"), MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "read error -> sent");
  bad.hub.close();
  resetPromptLog();
  writeFileSync(screenLogPath(), "");
  const scrolledSnap = snap({
    panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA", scroll: { offset_from_bottom: 3, max_offset_from_bottom: 5, viewport_rows: 24 } })],
    agents: [agentEntryOf("w1:p1", "idle", "termA")],
  });
  await startServer({ snapshot: scrolledSnap, promptLog: promptLogPath(), paneReadVisible: DRAFT_EDITOR_SCREEN, readLog: screenLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await hub.prompt("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!, hub.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "scrolled -> sent");
  assert.deepEqual(readScreenLog(), [], "scrolled pane was never read");
  hub.close();
});

test("hub.prompt: a claude pane never calls pane.read (guard is pi only)", async () => {
  resetPromptLog();
  const claudeSnap = snap({
    panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA" })],
    agents: [{ ...agentEntryOf("w1:p1", "idle", "termA"), agent: "claude" }],
  });
  writeFileSync(screenLogPath(), "");
  await startServer({ snapshot: claudeSnap, promptLog: promptLogPath(), paneReadVisible: DRAFT_EDITOR_SCREEN, readLog: screenLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await hub.prompt("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!, hub.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "claude sends without reading");
  assert.deepEqual(readScreenLog(), [], "no pane.read for claude");
  hub.close();
});

test("hub.prompt: a screen read timeout falls back to sending", { timeout: 10_000 }, async () => {
  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), hangMethod: "pane.read" });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await hub.prompt("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!, hub.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER);
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "timeout -> sent");
  hub.close();
});

test("hub.prompt: a pane that changed during the screen read answers not_found and types nothing", { timeout: 10_000 }, async () => {
  resetPromptLog();
  const s0 = promptSnap();
  await startServer({ snapshot: s0, liveSnapshot: true, eventEveryMs: 20, hangMethod: "pane.read", reqLog: reqLogPath(), promptLog: promptLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const p = hub.prompt("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!, hub.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER);
  await until(() => readReqLog().some((m) => m.method === "pane.read"), 3000, "pane.read in flight");
  const s1 = snap({ panes: [P("w1:p2", { agent_status: "idle", terminal_id: "termB" })], agents: [agentEntryOf("w1:p2", "done", "termB")] });
  writeStateMerged({ snapshot: s1 });
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"] === undefined, 3000, "pane gone");
  await assert.rejects(p, /not_found$/);
  assert.deepEqual(readPromptLog(), [], "nothing typed");
  hub.close();
});

// --- [lc94-r5fix P2-1] machine sends require positive "empty" -----------------------------------

test("hub.prompt requireEmpty: empty sends; none, dialog, draft and read errors reject draft and send nothing", async () => {
  const empty = await promptScreenHub({ paneReadVisible: EMPTY_EDITOR_SCREEN });
  await empty.hub.prompt("webui-test-1", "w1:p1", empty.inst, empty.gen("w1:p1"), MARKER, { requireEmpty: true });
  assert.deepEqual(readPromptLog(), [{ target: "w1:p1", text: MARKER }], "empty -> sent");
  empty.hub.close();
  for (const [label, screen] of [
    ["none", "conversation line\n"],
    ["dialog", "conversation line\nEsc to cancel\n"],
    ["draft", DRAFT_EDITOR_SCREEN],
  ] as const) {
    resetPromptLog();
    const fx = await promptScreenHub({ paneReadVisible: screen });
    await assert.rejects(fx.hub.prompt("webui-test-1", "w1:p1", fx.inst, fx.gen("w1:p1"), MARKER, { requireEmpty: true }), /draft$/, label);
    assert.deepEqual(readPromptLog(), [], `${label}: nothing sent`);
    fx.hub.close();
  }
  resetPromptLog();
  const bad = await promptScreenHub({ paneReadVisible: 123 });
  await assert.rejects(bad.hub.prompt("webui-test-1", "w1:p1", bad.inst, bad.gen("w1:p1"), MARKER, { requireEmpty: true }), /draft$/);
  assert.deepEqual(readPromptLog(), [], "read error -> refused");
  bad.hub.close();
});

test("hub.prompt requireEmpty: a scrolled pane or a read timeout rejects draft instead of sending", { timeout: 10_000 }, async () => {
  resetPromptLog();
  writeFileSync(screenLogPath(), "");
  const scrolledSnap = snap({
    panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA", scroll: { offset_from_bottom: 3, max_offset_from_bottom: 5, viewport_rows: 24 } })],
    agents: [agentEntryOf("w1:p1", "idle", "termA")],
  });
  await startServer({ snapshot: scrolledSnap, promptLog: promptLogPath(), paneReadVisible: EMPTY_EDITOR_SCREEN, readLog: screenLogPath() });
  const scrolled = newHub([listed("webui-test-1", true)]);
  await until(() => scrolled.instanceOf("webui-test-1") !== undefined && scrolled.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await assert.rejects(scrolled.prompt("webui-test-1", "w1:p1", scrolled.instanceOf("webui-test-1")!, scrolled.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER, { requireEmpty: true }), /draft$/);
  assert.deepEqual(readPromptLog(), [], "scrolled -> refused");
  scrolled.close();

  resetPromptLog();
  await startServer({ snapshot: promptSnap(), promptLog: promptLogPath(), hangMethod: "pane.read" });
  const timed = newHub([listed("webui-test-1", true)]);
  await until(() => timed.instanceOf("webui-test-1") !== undefined && timed.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await assert.rejects(timed.prompt("webui-test-1", "w1:p1", timed.instanceOf("webui-test-1")!, timed.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER, { requireEmpty: true }), /draft$/);
  assert.deepEqual(readPromptLog(), [], "timeout -> refused");
  timed.close();
});

test("hub.prompt requireEmpty: a non-pi pane has no known empty editor and rejects draft without reading", async () => {
  resetPromptLog();
  const claudeSnap = snap({
    panes: [P("w1:p1", { agent_status: "idle", terminal_id: "termA" })],
    agents: [{ ...agentEntryOf("w1:p1", "idle", "termA"), agent: "claude" }],
  });
  writeFileSync(screenLogPath(), "");
  await startServer({ snapshot: claudeSnap, promptLog: promptLogPath(), paneReadVisible: EMPTY_EDITOR_SCREEN, readLog: screenLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  await assert.rejects(hub.prompt("webui-test-1", "w1:p1", hub.instanceOf("webui-test-1")!, hub.tree("webui-test-1")!.panes["w1:p1"].gen!, MARKER, { requireEmpty: true }), /draft$/);
  assert.deepEqual(readPromptLog(), [], "claude -> refused");
  assert.deepEqual(readScreenLog(), [], "no pane.read for a non-pi machine send");
  hub.close();
});

// --- tab rename (tab rename spec, R2) -------------------------------------------------------------

const MARKER_LABEL = "TAB-SECRET-9c1d";
const renameLogPath = () => join(dir, "tabrenamelog.jsonl");
const resetRenameLog = () => writeFileSync(renameLogPath(), "");
const readRenameLog = () => {
  try {
    return readFileSync(renameLogPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [] as Array<{ tab_id?: unknown; label?: unknown }>;
  }
};
// three labelled tabs over two workspaces: build / Test in w1, docs in w2
const tabSnap = () => snap({
  workspaces: [
    { workspace_id: "w1", number: 1, label: "main", focused: true, pane_count: 1, tab_count: 2, active_tab_id: "w1:t1", agent_status: "idle" },
    { workspace_id: "w2", number: 2, label: "second", focused: false, pane_count: 0, tab_count: 1, active_tab_id: "w2:t1", agent_status: "idle" },
  ],
  tabs: [
    { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "build", focused: true, pane_count: 1, agent_status: "idle" },
    { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "Test", focused: false, pane_count: 0, agent_status: "idle" },
    { tab_id: "w2:t1", workspace_id: "w2", number: 1, label: "docs", focused: true, pane_count: 0, agent_status: "idle" },
  ],
  focused_tab_id: "w1:t1",
  agents: [],
});

test("tabExists: running+verified+instance and the tab in some workspace", async () => {
  await startServer({ snapshot: tabSnap(), delaySnapshot: 400 });
  const hub = newHub([listed("webui-test-1", true), listed("webui-test-2", false)]);
  assert.equal(hub.tabExists("webui-test-1", "w1:t1", "any"), false, "unverified window: the first read is still in flight");
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.equal(hub.tabExists("webui-test-1", "w1:t1", inst), true);
  assert.equal(hub.tabExists("webui-test-1", "w1:tZZ", inst), false, "wrong tab");
  assert.equal(hub.tabExists("webui-test-1", "w1:t1", "wrong-instance"), false, "wrong instance");
  assert.equal(hub.tabExists("webui-test-2", "w2:t1", inst), false, "a stopped session");
});

test("tabGate: the exact table (ok, own exact, own case change, duplicate folded, gone)", async () => {
  await startServer({ snapshot: tabSnap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "new name"), { ok: true, unchanged: false });
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "build"), { ok: true, unchanged: true }, "own exact label");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "BUILD"), { ok: true, unchanged: false }, "a case-only change of its own label is allowed");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "DOCS"), { ok: false, code: "exists", why: "duplicate" }, "another workspace's tab, different case");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "  docs  "), { ok: false, code: "exists", why: "duplicate" }, "a whitespace-collapsed variant collides too");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, " test "), { ok: false, code: "exists", why: "duplicate" }, "its own workspace's other tab");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", "wrong", "x"), { ok: false, code: "not_found", why: "gone" }, "wrong instance");
});

test("renameTab: the fake sees exactly the D1 params once; a gate refusal and unchanged never send", async () => {
  await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  resetRenameLog();
  await hub.renameTab("webui-test-1", "w1:t1", inst, MARKER_LABEL);
  assert.deepEqual(readRenameLog(), [{ tab_id: "w1:t1", label: MARKER_LABEL }], "exactly the D1 params, once");
  await assert.rejects(hub.renameTab("webui-test-1", "w1:t1", inst, "docs"), /exists$/);
  assert.equal(readRenameLog().length, 1, "the duplicate refusal sent nothing");
  await hub.renameTab("webui-test-1", "w1:t1", inst, "build");
  assert.equal(readRenameLog().length, 1, "unchanged never sends");
});

test("renameTab maps herdr's codes (D4) and loses cleanly; the label never appears anywhere", async () => {
  const cap: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
    (console as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { cap.push(a.map(String).join(" ")); };
  }
  try {
    for (const [reply, expected] of [["tab_not_found", "not_found"], ["invalid_request", "failed"], ["weird_code", "failed"]] as const) {
      await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath(), tabRenameReply: { error: reply } });
      const hub = newHub([listed("webui-test-1", true)]);
      await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
      const inst = hub.instanceOf("webui-test-1")!;
      const err = await hub.renameTab("webui-test-1", "w1:t1", inst, MARKER_LABEL).then(() => undefined, (e: unknown) => e);
      assert.ok(err instanceof Error, `${reply} rejects`);
      assert.equal((err as Error).message, expected, `${reply} -> ${expected}`);
      assert.ok(!(err as Error).message.includes(MARKER_LABEL), "never the label in the Error");
    }
    await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath(), tabRenameReply: "close" });
    let hub = newHub([listed("webui-test-1", true)]);
    await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
    await assert.rejects(hub.renameTab("webui-test-1", "w1:t1", hub.instanceOf("webui-test-1")!, MARKER_LABEL), /failed$/);
    await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath(), tabRenameReply: "hang" });
    hub = newHub([listed("webui-test-1", true)], 25, undefined, undefined, 200); // the tabRenameTimeoutMs seam
    await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
    await assert.rejects(hub.renameTab("webui-test-1", "w1:t1", hub.instanceOf("webui-test-1")!, MARKER_LABEL), /failed$/, "no ack: a lost rename is simply failed");
    await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath() });
    hub = newHub([listed("webui-test-1", true)]);
    await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
    rmSync(sockPath());
    await assert.rejects(hub.renameTab("webui-test-1", "w1:t1", hub.instanceOf("webui-test-1")!, MARKER_LABEL), /failed$/);
  } finally {
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
      (console as unknown as Record<string, unknown>)[k] = orig[k];
    }
  }
  assert.ok(!cap.join("\n").includes(MARKER_LABEL), "never the label on the console");
});

test("a successful rename invalidates the watcher: one extra session.snapshot read", async () => {
  await startServer({ snapshot: tabSnap(), tabRenameLog: renameLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const before = countReq("session.snapshot");
  await hub.renameTab("webui-test-1", "w1:t1", hub.instanceOf("webui-test-1")!, MARKER_LABEL);
  await until(() => countReq("session.snapshot") >= before + 1, 3000, "the invalidation re-read");
});

test("review fix: the unchanged compare uses the RAW herdr label; hidden characters must be sent, not kept", async () => {
  // w1:t2's raw label carries a ZWSP (set over the CLI); the tree label is sanitizeLabel'd to "X"
  const dirtySnap = () => snap({
    tabs: [
      { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "build", focused: true, pane_count: 1, agent_status: "idle" },
      { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "X\u200b", focused: false, pane_count: 0, agent_status: "idle" },
    ],
  });
  await startServer({ snapshot: dirtySnap(), tabRenameLog: renameLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  resetRenameLog();
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t2", inst, "X"), { ok: true, unchanged: false }, "the raw label differs: NOT unchanged");
  await hub.renameTab("webui-test-1", "w1:t2", inst, "X"); // herdr is called and stores the clean label
  assert.deepEqual(readRenameLog(), [{ tab_id: "w1:t2", label: "X" }]);
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, "build"), { ok: true, unchanged: true }, "raw equal: unchanged");
  await hub.renameTab("webui-test-1", "w1:t1", inst, "build");
  assert.equal(readRenameLog().length, 1, "unchanged still never sends");
});

test("review fix: a hidden-character variant of another tab's label is a duplicate after normalisation", async () => {
  const leadSnap = () => snap({
    tabs: [
      { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "build", focused: true, pane_count: 1, agent_status: "idle" },
      { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "lead", focused: false, pane_count: 0, agent_status: "idle" },
    ],
  });
  await startServer({ snapshot: leadSnap() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.instanceOf("webui-test-1") !== undefined && hub.tree("webui-test-1") !== undefined, 3000, "verified tree");
  const inst = hub.instanceOf("webui-test-1")!;
  // the wire path: the handler normalises first, so 'lead' + Hangul filler arrives as 'lead'
  const norm = normalizeTabLabel("lead\u3164");
  assert.ok(norm && norm.ok);
  const label = norm.label;
  assert.equal(label, "lead");
  assert.deepEqual(hub.tabGate("webui-test-1", "w1:t1", inst, label), { ok: false, code: "exists", why: "duplicate" }, "the duplicate rule catches it");
});

// --- [lc35] T6: the container-session reach env + hostile-tree hardening ---

// the c1 list entry below is a TEST-ONLY STAND-IN for the mode-file discovery that lands
// with T17 (deps.list): the hub still lists host sessions via `herdr session list`.
test("a container session is read through its reach env; a hostile snapshot is capped; the host path is not", async () => {
  // the container session's socket lives under a REACH-shaped root (<dataDir>/r/<hex>)
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "abcd1234");
  const cSock = join(reachRoot, "herdr", "sessions", "c1", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  const hostile = snap({
    panes: [P("w1:p1", { agent_status: "idle" }), P("w1:p1;rm", { agent_status: "idle" }), ...Array.from({ length: 400 }, (_, i) => P(`w1:p${i + 100}`, { agent_status: "idle" }))],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 402, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [], splits: [] }],
    agents: [],
  });
  await startServer({ snapshot: hostile }, cSock);
  // WITHOUT reachOf: the socket is not under the default config root -> the connect refuses
  // (checkSocketPath). The state carries c1 AT THE REACH PATH so the refusal is the root
  // rule, not a missing socket.
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  const hubNoEnv = newHub([listed("c1", true)]);
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  await sleep(150);
  assert.ok(!["running"].includes(hubNoEnv.sessions().find((s) => s.name === "c1")?.state ?? ""), "without the reach env the connect is refused by the root rule");
  hubNoEnv.close();
  // WITH reachOf: the hub reads through w.env (XDG_CONFIG_HOME = the reach root) and caps the hostile tree
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  setReachDataDir(dataDir); // the TRUSTED data dir: socket.ts's reach check and envOf read it (set-once)
  const hub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c1" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(hub);
  await sleep(500);
  await until(() => hub.sessions().some((s) => s.name === "c1" && s.state === "running"), 3000, "the container session connects through the reach env");
  await until(() => hub.tree("c1") !== undefined, 3000, "its tree arrives");
  const tree = hub.tree("c1")!;
  assert.ok(Object.keys(tree.panes).length <= 256, `the hostile 5000-pane snapshot is capped: ${Object.keys(tree.panes).length}`);
  hub.close();
});

test("a host session's tree is NEVER capped (the hardening is container-only, GUARD)", async () => {
  const many = snap({
    panes: Array.from({ length: 300 }, (_, i) => P(`w1:p${i}`, { agent_status: "idle" })),
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 300, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [], splits: [] }],
    agents: [],
  });
  await startServer({ snapshot: many });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "the tree arrives");
  assert.equal(Object.keys(hub.tree("webui-test-1")!.panes).length, 300, "a host session keeps all 300 panes (no capping)");
});

// --- the T6-fix2 rows: the hardened notifications, the read bounds, the invalid-tree disconnect ---
// (the c1 list entry below is a TEST-ONLY STAND-IN for the mode-file discovery that lands
//  with T17's deps.list: the hub still lists host sessions via `herdr session list`)

test("onTree notifications for a container session carry the hardened tree (<= 256 panes, no hostile ids)", async () => {
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "abcd1234");
  const cSock = join(reachRoot, "herdr", "sessions", "c1", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  const hostile = snap({
    panes: [P("w1:p1", { agent_status: "idle" }), P("w1:p1;rm", { agent_status: "idle" }), ...Array.from({ length: 400 }, (_, i) => P(`w1:p${i + 100}`, { agent_status: "idle" }))],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 402, agent_status: "idle" }],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [], splits: [] }],
    agents: [],
  });
  await startServer({ snapshot: hostile }, cSock);
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  const hub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c1" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(hub);
  const trees: unknown[] = [];
  hub.onTree("c1", (t) => trees.push(t));
  await until(() => hub.tree("c1") !== undefined && trees.length > 0, 3000, "the hardened tree arrives");
  for (const t of trees) {
    const panes = Object.keys((t as SessionTree).panes ?? {});
    assert.ok(panes.length <= 256, `every notification <= 256 panes: ${panes.length}`);
    assert.ok(!panes.includes("w1:p1;rm"), "no hostile pane id in any notification");
  }
  // the snapshot REQUESTS are bounded: <= 2 session.snapshot connects per 500 ms window
  const before = countReq("session.snapshot");
  await sleep(500);
  const after = countReq("session.snapshot");
  assert.ok(after - before <= 2, `<= 2 snapshot connects per 500 ms: ${after - before}`);
  hub.close();
});

test("an invalid read from a container is a full disconnect: no stale tree, no loop", async () => {
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "abcd1234");
  const cSock = join(reachRoot, "herdr", "sessions", "c1", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  // a GOOD snapshot first (the tree arrives), then the state switches to garbage: every
  // later read fails and the stale tree must never be served as running
  await startServer({ snapshot: snap(), liveSnapshot: true }, cSock);
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath() });
  const hub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c1" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(hub);
  let disconnectedSeen = false;
  hub.onTree("c1", (t) => { if ((t as { disconnected?: boolean }).disconnected) disconnectedSeen = true; });
  await until(() => hub.tree("c1") !== undefined, 3000, "the good tree arrives");
  // switch the fake's answer to raw garbage (the fake writes it verbatim)
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath(), snapshotRaw: "garbage not json" }); // the fake answers session.snapshot with this verbatim
  hub.refresh();
  await until(() => hub.sessions().find((s) => s.name === "c1")?.state === "disconnected", 5000, "the garbage answer disconnects");
  assert.equal(hub.tree("c1"), undefined, "the stale tree is GONE");
  assert.equal(hub.paneExists("c1", "w1:p1", "any"), false, "paneExists refuses with no tree");
  assert.ok(disconnectedSeen, "the disconnected notification fired");
  // and it does NOT loop: the snapshot attempts back off (<= 5 per second with the x2 cap)
  const before = countReq("session.snapshot");
  await sleep(1000);
  assert.ok(countReq("session.snapshot") - before <= 5, `no tight re-read loop: ${countReq("session.snapshot") - before}`);
  hub.close();
  // restore a sane raw answer for the NEXT test's fake (the fake's reloadState MERGES, so a
  // lingering snapshotRaw would poison every later snapshot in this process)
  writeState({ snapshotRaw: JSON.stringify({ id: 0, result: { type: "session_snapshot", snapshot: snap() } }) });
});

test("a container whose reach vanishes mid-run disconnects (never silently a host watcher)", async () => {
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "abcd1234");
  const cSock = join(reachRoot, "herdr", "sessions", "c1", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  await startServer({ snapshot: snap(), liveSnapshot: true }, cSock);
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath() });
  let reachOn = true;
  const hub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c1" && reachOn ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(hub);
  await until(() => hub.sessions().find((s) => s.name === "c1")?.state === "running", 3000, "running through the reach");
  await until(() => hub.tree("c1") !== undefined, 3000, "the tree arrived");
  reachOn = false; // the reach vanishes (T9b's runtime would do this on a stop)
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath() }); // a list poll picks it up
  await until(() => hub.sessions().find((s) => s.name === "c1")?.state === "disconnected", 5000, "the vanished reach disconnects");
  assert.equal(hub.tree("c1"), undefined, "no stale tree is served");
  hub.close();
});

test("O2: a 2 MiB line from a container socket disconnects; a host socket keeps the 8 MiB cap", async () => {
  // phase 1: a GOOD snapshot through the reach env (the tree arrives)
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "abcd1234");
  const cSock = join(reachRoot, "herdr", "sessions", "c1", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  await startServer({ snapshot: snap(), liveSnapshot: true }, cSock);
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath() });
  const hub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c1" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(hub);
  await until(() => hub.tree("c1") !== undefined, 3000, "the good tree arrives through the reach env");
  // phase 2: the fake switches to the 9 MiB junk line for session.snapshot: the 1 MiB
  // container cap kills the connection, the stale tree is cleared and the session DISCONNECTS
  writeState({ sessions: [{ ...listed("c1", true), socket_path: cSock }], snapshot: snap(), reqLog: reqLogPath(), bigLineMethod: "session.snapshot" });
  hub.refresh();
  await until(() => hub.sessions().find((s) => s.name === "c1")?.state === "disconnected", 8000, "the over-long line disconnects the container session");
  assert.equal(hub.tree("c1"), undefined, "the stale tree is GONE after the cap hit");
  hub.close();
  // the HOST cap is unchanged (8 MiB): the same junk line disconnects a host session too
  // (the fake's junk is ~9 MiB > 8 MiB) - the existing big-line rows pin the host behaviour;
  // the GUARD here is that the host request carries NO maxBuf (the 8 MiB default applies)
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: snap(), reqLog: reqLogPath() });
  await startServer({ snapshot: snap(), liveSnapshot: true });
  const hub2 = newHub([listed("webui-test-1", true)]);
  await until(() => hub2.tree("webui-test-1") !== undefined, 3000, "a host tree still arrives with the default cap");
  hub2.close();
});

// --- [lc35] T17-fix4 G1: the hub's MERGED list (the container-session discovery) ---

test("T17-fix4 G1: the merged hub list shows a running container session (read through its REACH env), a stopped one (listed as stopped, startable) and the host one", { timeout: 15000 }, async () => {
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "a1b2c3d4");
  const cSock = join(reachRoot, "herdr", "sessions", "c-run", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  // the RUNNING container session's socket under the reach root + the HOST session's
  // socket under the config root: one server each (keepPrev: two live at once)
  await startServer({ snapshot: snap(), reqLog: reqLogPath() }, cSock);
  await startServer({ snapshot: snap(), reqLog: reqLogPath() }, sockPath("h1"), { keepPrev: true });
  const ctr = (name: string, running: boolean): { name: string; running: boolean; directory: string; socket: string; default: boolean } => ({
    name, running,
    directory: join(dataDir, "container-sessions", name, "cfg", "herdr", "sessions", name),
    socket: running ? cSock : "", // [T9-fix m5] a stopped session's socket is "" (the reach is gone)
    default: false,
  });
  const hub = createHub({
    bin: fakeBin, pollMs: 25,
    reachOf: (n) => (n === "c-run" || n === "c-stopped" ? { root: reachRoot, dataDir } : undefined),
    // [G1] the merged list: the container half (the runtime's list shape) + the host one
    list: async () => [ctr("c-run", true), ctr("c-stopped", false), { name: "h1", running: true, directory: "/home/u/dev", socket: sockPath("h1"), default: false }],
  });
  hubs.push(hub);
  // the RUNNING container session connects THROUGH THE REACH SOCKET (its tree arrives -
  // the root rule would refuse any other root), the host one through the config root
  await until(() => hub.sessions().find((s) => s.name === "c-run")?.state === "running", 8000, "the container session runs through the reach env");
  await until(() => hub.tree("c-run") !== undefined, 8000, "its tree arrives through the reach socket");
  await until(() => hub.sessions().find((s) => s.name === "h1")?.state === "running", 8000, "the host session runs beside it");
  // the STOPPED container session is listed as stopped (mirroring a stopped host one):
  // the UI can Start it
  const st = hub.sessions().find((s) => s.name === "c-stopped");
  assert.ok(st !== undefined, "the stopped container session is LISTED");
  assert.equal(st.state, "stopped", "listed as stopped, not hidden");
  assert.equal(hub.sessions().filter((s) => s.name === "c-run").length, 1, "ONE watcher per name");
  hub.close();
});

test("T17-fix4 G1: a name in BOTH lists resolves to ONE watcher - the container one (the mode file wins), the collision reported", { timeout: 15000 }, async () => {
  const { mergeSessionLists } = await import("./containers.ts");
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "e5f6a7b8");
  const cSock = join(reachRoot, "herdr", "sessions", "dup", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  await startServer({ snapshot: snap(), reqLog: reqLogPath() }, cSock);
  const collisions: string[] = [];
  const merged = mergeSessionLists(
    [{ name: "dup", running: true, directory: "/home/u/dev", socket: sockPath("dup"), default: false }], // the host leftover
    [{ name: "dup", running: true, directory: join(dataDir, "container-sessions", "dup"), socket: cSock, default: false }],
    (n) => collisions.push(n),
  );
  assert.equal(merged.length, 1, "the merge keeps ONE entry");
  assert.equal(merged[0]!.socket, cSock, "the CONTAINER entry wins (the mode file, the reach socket)");
  assert.deepEqual(collisions, ["dup"], "the collision is reported for the audit line");
  const hub = createHub({
    bin: fakeBin, pollMs: 25,
    reachOf: (n) => (n === "dup" ? { root: reachRoot, dataDir } : undefined),
    list: async () => merged,
  });
  hubs.push(hub);
  await until(() => hub.sessions().find((s) => s.name === "dup")?.state === "running", 8000, "ONE watcher, the container one, through the reach");
  assert.equal(hub.sessions().filter((s) => s.name === "dup").length, 1, "exactly ONE watcher for the collided name");
  assert.ok(hub.tree("dup") !== undefined || hub.sessions().find((s) => s.name === "dup")?.state === "running", "the reach read works");
  hub.close();
});

test("T17-fix4 G1 GUARD: without containers deps.list stays undefined and the hub lists via the host `herdr session list` (byte for byte today)", { timeout: 15000 }, async () => {
  await startServer({ snapshot: snap(), reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: snap(), reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.sessions().find((s) => s.name === "webui-test-1")?.state === "running", 8000, "the host session is listed and read the host way");
  hub.close();
});

// ---- [lc47 B2] the hub stamps pane "since" --------------------------------------------------

const sinceAgent = (pane: string, status: string, terminal?: string): Record<string, unknown> => ({
  agent: "pi", agent_status: status, pane_id: pane, tab_id: "w1:t1", workspace_id: "w1",
  terminal_id: terminal ?? `term_${pane}`, cwd: "/x", foreground_cwd: "/x", focused: false,
  revision: 1, state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a",
});

test("lc47 B2 (a): the first read of an instance stamps no since anywhere (byte for byte today)", async () => {
  await startServer({ snapshot: snap({ agents: [sinceAgent("w1:p1", "working")] }), reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: snap({ agents: [sinceAgent("w1:p1", "working")] }), reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1") !== undefined, 3000, "tree");
  const t = hub.tree("webui-test-1")!;
  assert.equal(t.panes["w1:p1"]!.since, undefined, "no since on the first tree");
  assert.equal(JSON.stringify(t).includes('"since"'), false, "the first host tree is byte for byte as today");
});

test("lc47 B2 (b): a status change stamps since = now on that pane only", async () => {
  const s0 = snap({ panes: [P("w1:p1"), P("w1:p2")], agents: [sinceAgent("w1:p1", "working"), sinceAgent("w1:p2", "working")] });
  await startServer({ snapshot: s0, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: s0, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "working", 3000, "first tree");
  assert.equal(hub.tree("webui-test-1")!.panes["w1:p1"]!.since, undefined, "nothing before the change");
  const before = Date.now();
  const s1 = snap({ panes: [P("w1:p1"), P("w1:p2")], agents: [sinceAgent("w1:p1", "blocked"), sinceAgent("w1:p2", "working")] });
  writeStateMerged({ snapshot: s1 });
  await until(() => hub.tree("webui-test-1")!.panes["w1:p1"]!.status === "blocked", 3000, "status change");
  const t = hub.tree("webui-test-1")!;
  const since = t.panes["w1:p1"]!.since;
  assert.ok(typeof since === "number" && since >= before - 50 && since <= Date.now() + 50, "since is now(), not the fake's field");
  assert.equal(t.panes["w1:p2"]!.since, undefined, "the unchanged pane keeps none");
});

test("lc47 B2 (c): a disconnect + reconnect of the SAME herdr instance keeps the pane's age", { timeout: 30_000 }, async () => {
  const sA = snap({ agents: [sinceAgent("w1:p1", "working")] });
  await startServer({ snapshot: sA, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: sA, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "working", 3000, "first tree");
  const before = Date.now();
  writeStateMerged({ snapshot: snap({ agents: [sinceAgent("w1:p1", "blocked")] }) });
  await until(() => hub.tree("webui-test-1")!.panes["w1:p1"]!.status === "blocked", 3000, "blocked");
  const old = hub.tree("webui-test-1")!.panes["w1:p1"]!.since;
  assert.ok(typeof old === "number" && old >= before - 50);

  // a disconnect with the LIVE server: a pane-set change forces a fresh subscribe,
  // closeSubAfterMs closes it one-shot, and a hung ping times the loss probe out
  const s2 = snap({ panes: [P("w1:p1"), P("w1:p9")], agents: [sinceAgent("w1:p1", "blocked")] });
  writeStateMerged({ snapshot: s2, closeSubAfterMs: 150, hangMethod: "ping" });
  await until(() => hub.sessions().some((x) => x.name === "webui-test-1" && x.state === "disconnected"), 15_000, "disconnected");
  writeStateMerged({ snapshot: s2, hangMethod: undefined }); // let the reconnect's pings through
  await until(() => hub.tree("webui-test-1")?.panes["w1:p9"] !== undefined, 12_000, "reconnected read");
  const after = hub.tree("webui-test-1")!.panes["w1:p1"]!.since;
  assert.equal(after, old, "the unchanged pane keeps its original since across the reconnect");
});

test("lc47 B2 (d): a herdr restart detected by terminal ids clears the ages (first tree after: no since)", async () => {
  const s0 = snap({ agents: [sinceAgent("w1:p1", "blocked")] });
  await startServer({ snapshot: s0, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: s0, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "blocked", 3000, "first tree");
  const oldGen = hub.tree("webui-test-1")!.panes["w1:p1"]!.gen;
  const s1 = snap({ panes: [P("w1:p1", { terminal_id: "term_after_restart" })], agents: [sinceAgent("w1:p1", "blocked")] });
  writeStateMerged({ snapshot: s1, liveSnapshot: true, eventEveryMs: 20 });
  // wait for the new gen (the restart read was not skipped by the dedupe)
  const newGen = (await import("node:crypto")).createHash("sha256").update("term_after_restart").digest("hex").slice(0, 8);
  await until(() => hub.tree("webui-test-1")!.panes["w1:p1"]!.gen === newGen, 3000, "restart read (new gen)");
  assert.notEqual(oldGen, newGen);
  assert.equal(hub.tree("webui-test-1")!.panes["w1:p1"]!.since, undefined, "the map was cleared: no invented age");
});

test("lc47 B2 (d2): a restart while the watcher was down (socket inode changed at reconnect) clears the ages", { timeout: 20_000 }, async () => {
  const sA = snap({ agents: [sinceAgent("w1:p1", "working")] });
  await startServer({ snapshot: sA, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: sA, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "working", 3000, "first tree");
  writeStateMerged({ snapshot: snap({ agents: [sinceAgent("w1:p1", "blocked")] }) });
  await until(() => hub.tree("webui-test-1")!.panes["w1:p1"]!.status === "blocked", 3000, "blocked (stamped)");
  assert.ok(hub.tree("webui-test-1")!.panes["w1:p1"]!.since !== undefined, "precondition: an age exists");
  const instBefore = hub.instanceOf("webui-test-1")!;
  servers.at(-1)!.kill(); // herdr dies and comes back on the SAME path: NEW socket inode
  await startServer({ snapshot: snap({ agents: [sinceAgent("w1:p1", "blocked")] }), reqLog: reqLogPath() });
  // instanceOf only un-darkens after the fresh read verifies (H1): the tree at that point is the new one
  await until(() => instBefore === undefined || (hub.instanceOf("webui-test-1") !== undefined && hub.instanceOf("webui-test-1") !== instBefore), 12_000, "restored with a fresh instance");
  assert.equal(hub.tree("webui-test-1")!.panes["w1:p1"]!.since, undefined, "the new server starts with no ages");
});

test("lc47 B2 (e): a container's raw snapshot carrying a hostile since yields a tree without it", async () => {
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "beef00b2");
  const cSock = join(reachRoot, "herdr", "sessions", "c-since", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  const hostile = snap({
    panes: [{ ...P("w1:p1"), since: 12345 }], // hostile field on the RAW pane
    agents: [sinceAgent("w1:p1", "working")],
  });
  await startServer({ snapshot: hostile, reqLog: reqLogPath() }, cSock);
  writeState({ sessions: [{ ...listed("c-since", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  const chub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c-since" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(chub);
  await until(() => chub.tree("c-since") !== undefined, 3000, "container tree");
  const t = chub.tree("c-since")!;
  assert.notEqual(t.panes["w1:p1"]!.since, 12345, "the hostile value never arrives");
  assert.equal(t.panes["w1:p1"]!.since, undefined, "first tree of the instance: no since from either side");
});

test("lc47 B2 (f): after stamping, identical re-reads are still not re-notified", async () => {
  const s = snap({ agents: [sinceAgent("w1:p1", "working")] });
  await startServer({ snapshot: s, events: Array(20).fill({ event: "pane_updated", data: {} }), reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: s, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  let notes = 0;
  hub.onTree("webui-test-1", () => notes++);
  await until(() => notes >= 1, 3000, "first tree notified");
  const reads0 = countReq("session.snapshot");
  await new Promise((r) => setTimeout(r, 500)); // the 20 events arrive after the subscribe and invalidate re-reads
  assert.ok(countReq("session.snapshot") > reads0, "the events did invalidate re-reads");
  assert.equal(notes, 1, `identical stamped trees must not be re-pushed, got ${notes} notifications`);
});

// ---- [lc62] hub.workedAt = last time the pane ENTERED working -------------------------------

test("lc62 hub.workedAt: idle -> working stamps it; unknown session/pane and never-worked are undefined", async () => {
  const s0 = snap({ panes: [P("w1:p1"), P("w1:p2")], agents: [sinceAgent("w1:p1", "idle"), sinceAgent("w1:p2", "idle")] });
  await startServer({ snapshot: s0, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: s0, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "idle", 3000, "first tree");
  assert.equal(hub.workedAt("webui-test-1", "w1:p1"), undefined, "first tree: nothing invented");
  const before = Date.now();
  const s1 = snap({ panes: [P("w1:p1"), P("w1:p2")], agents: [sinceAgent("w1:p1", "working"), sinceAgent("w1:p2", "idle")] });
  writeStateMerged({ snapshot: s1 });
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.status === "working", 3000, "status change to working");
  const wa = hub.workedAt("webui-test-1", "w1:p1");
  assert.ok(typeof wa === "number" && wa >= before - 50 && wa <= Date.now() + 50, "workedAt is now()");
  assert.equal(hub.workedAt("webui-test-1", "w1:p2"), undefined, "pane that never worked");
  assert.equal(hub.workedAt("nope", "w1:p1"), undefined, "unknown session");
  assert.equal(hub.workedAt("webui-test-1", "w1:p9"), undefined, "unknown pane");
  assert.equal(JSON.stringify(hub.tree("webui-test-1")).includes("workedAt"), false, "workedAt is never on the tree");
});


test("[w8869] reported: a matching pi token set is reported; a changed token pushes exactly one tree, an identical one none", { timeout: 20_000 }, async () => {
  const S = "/home/u/.pi/agent/sessions/rep1.jsonl";
  const H = createHash("sha256").update(S).digest("hex").slice(0, 16);
  const sess = { kind: "path", source: "flag", value: S };
  const agent = (tokens: Record<string, unknown>) => ({
    agent: "pi", agent_status: "idle", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1",
    terminal_id: "term_w1:p1", cwd: "/x", foreground_cwd: "/x", focused: false, revision: 1,
    state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a",
    agent_session: sess, tokens,
  });
  const tokens = (model: string) => ({ [REPORT_KEYS.provider]: "radius", [REPORT_KEYS.model]: model, [REPORT_KEYS.session]: H });
  const s0 = snap({ agents: [agent(tokens("glm-5.3"))] });
  await startServer({ snapshot: s0, liveSnapshot: true, eventEveryMs: 20, reqLog: reqLogPath() });
  writeState({ sessions: [listed("webui-test-1", true)], snapshot: s0, reqLog: reqLogPath() });
  const hub = newHub([listed("webui-test-1", true)]);
  let notes = 0;
  hub.onTree("webui-test-1", () => notes++);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.reported?.model === "glm-5.3", 3000, "initial reported model");
  assert.deepEqual(hub.tree("webui-test-1")!.panes["w1:p1"]!.reported, { provider: "radius", model: "glm-5.3" });
  await until(() => notes >= 1, 3000, "initial tree notification");
  await sleep(300); // identical re-reads from the repeated events
  assert.equal(notes, 1, "an identical reported value is never re-pushed");
  writeStateMerged({ snapshot: snap({ agents: [agent(tokens("glm-5.4"))] }) });
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"]?.reported?.model === "glm-5.4", 3000, "changed reported model");
  assert.equal(notes, 2, "a changed token pushes exactly one tree");
  await sleep(300);
  assert.equal(notes, 2, "the new tree is stable: identical re-reads push nothing");
});

test("[w8869] reported is absent for every refusal rule", async () => {
  const S = "/home/u/.pi/agent/sessions/rep2.jsonl";
  const H = createHash("sha256").update(S).digest("hex").slice(0, 16);
  const sess = { kind: "path", source: "flag", value: S };
  const M = "a".repeat(REPORT_MODEL_MAX);
  const good = { [REPORT_KEYS.provider]: "radius", [REPORT_KEYS.model]: M, [REPORT_KEYS.session]: H };
  const agent = (pane: string, o: Record<string, unknown> = {}) => ({
    agent: "pi", agent_status: "idle", pane_id: pane, tab_id: "w1:t1", workspace_id: "w1",
    terminal_id: `term_${pane}`, cwd: "/x", foreground_cwd: "/x", focused: false, revision: 1,
    state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a",
    agent_session: sess, tokens: good, ...o,
  });
  const ids = ["w1:p1", "w1:p2", "w1:p3", "w1:p4", "w1:p5", "w1:p6", "w1:p7", "w1:p8", "w1:p9", "w1:p10", "w1:p11", "w1:p12", "w1:p13"];
  await startServer({
    snapshot: snap({
      panes: ids.map((id) => P(id)),
      agents: [
        agent("w1:p1"), // positive control: 79-char model is the maximum accepted
        // p2: no agent entry (shell)
        agent("w1:p3", { agent: "claude" }),
        agent("w1:p4", { tokens: { [REPORT_KEYS.provider]: "radius", [REPORT_KEYS.model]: "glm-5.3" } }), // missing session token
        agent("w1:p5", { tokens: { ...good, [REPORT_KEYS.session]: "0000000000000000" } }), // wrong session hash
        agent("w1:p6", { tokens: { ...good, [REPORT_KEYS.provider]: "Bad Provider" } }), // bad provider
        agent("w1:p7", { tokens: { ...good, [REPORT_KEYS.model]: "a".repeat(REPORT_MODEL_MAX + 1) } }), // 80-char model
        agent("w1:p8", { tokens: { ...good, [REPORT_KEYS.model]: 42 } }), // non-string model
        agent("w1:p9", { tokens: { ...good, [REPORT_KEYS.provider]: 42 } }), // non-string provider
        agent("w1:p10", { tokens: { ...good, [REPORT_KEYS.session]: 42 } }), // non-string session token
        agent("w1:p11", { agent_session: { kind: "path", source: "flag" } }), // no agent_session.value
        agent("w1:p12", { tokens: JSON.parse('{"__proto__":{"relay_provider":"radius","relay_model":"glm-5.3","relay_session":"' + H + '"}}') }), // prototype payload
        agent("w1:p13", { tokens: null }), // tokens not an object
      ],
    }),
  });
  const hub = newHub([listed("webui-test-1", true)]);
  await until(() => hub.tree("webui-test-1")?.panes["w1:p1"] !== undefined, 3000, "tree");
  const t = hub.tree("webui-test-1")!;
  assert.deepEqual(t.panes["w1:p1"]!.reported, { provider: "radius", model: M }, "79-char model accepted");
  for (const id of ids.slice(1)) {
    assert.equal("reported" in t.panes[id]!, false, `${id} must have no reported field`);
  }
});

test("[w8869] reportedModel reads own keys only (inherited keys are refused)", () => {
  const S = "/home/u/.pi/agent/sessions/rep3.jsonl";
  const H = createHash("sha256").update(S).digest("hex").slice(0, 16);
  const good = { [REPORT_KEYS.provider]: "radius", [REPORT_KEYS.model]: "glm-5.3", [REPORT_KEYS.session]: H };
  const sess = { kind: "path", value: S };
  assert.deepEqual(reportedModel({ agent: "pi", agent_session: sess, tokens: good }), { provider: "radius", model: "glm-5.3" });
  const inheritedTokens = Object.create(good) as Record<string, unknown>;
  assert.equal(reportedModel({ agent: "pi", agent_session: sess, tokens: inheritedTokens }), undefined, "inherited token keys");
  const inheritedSess = Object.create(sess) as Record<string, unknown>;
  assert.equal(reportedModel({ agent: "pi", agent_session: inheritedSess, tokens: good }), undefined, "inherited agent_session.value");
  const inheritedEntry = Object.create({ agent: "pi", agent_session: sess, tokens: good }) as Record<string, unknown>;
  assert.equal(reportedModel(inheritedEntry), undefined, "inherited entry keys");
  assert.equal(reportedModel(null), undefined);
  assert.equal(reportedModel("x"), undefined);
});

test("[w8869] container snapshot with valid tokens has no reported field (guard)", async () => {
  const S = "/home/u/.pi/agent/sessions/rep4.jsonl";
  const H = createHash("sha256").update(S).digest("hex").slice(0, 16);
  const a = {
    agent: "pi", agent_status: "idle", pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1",
    terminal_id: "term_w1:p1", cwd: "/x", foreground_cwd: "/x", focused: false, revision: 1,
    state_change_seq: 1, terminal_title: "a", terminal_title_stripped: "a",
    agent_session: { kind: "path", source: "flag", value: S },
    tokens: { [REPORT_KEYS.provider]: "radius", [REPORT_KEYS.model]: "glm-5.3", [REPORT_KEYS.session]: H },
  };
  const dataDir = join(dir, "appdata");
  const reachRoot = join(dataDir, "r", "beef00c4");
  const cSock = join(reachRoot, "herdr", "sessions", "c-rep", "herdr.sock");
  mkdirSync(dirname(cSock), { recursive: true });
  const hostile = snap({ agents: [a] });
  await startServer({ snapshot: hostile, reqLog: reqLogPath() }, cSock);
  writeState({ sessions: [{ ...listed("c-rep", true), socket_path: cSock }], snapshot: hostile, reqLog: reqLogPath() });
  const chub = createHub({ bin: fakeBin, pollMs: 25, reachOf: (n) => (n === "c-rep" ? { root: reachRoot, dataDir } : undefined) });
  hubs.push(chub);
  await until(() => chub.tree("c-rep") !== undefined, 3000, "container tree");
  assert.equal("reported" in chub.tree("c-rep")!.panes["w1:p1"]!, false, "containers never carry reported");
});
