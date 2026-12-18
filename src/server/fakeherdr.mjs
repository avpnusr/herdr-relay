#!/usr/bin/env node
// Fake `herdr` binary + fake herdr Unix-socket server for herdr-webui tests.
// Configured by a state file: ${XDG_CONFIG_HOME}/herdr-webui/fakeherdr-state.json
// (childEnv allows XDG_CONFIG_HOME through, so the spawned fake finds it).
//
// Modes (argv after the interpreter):
//   session list --json                                  -> {sessions:[{default,name,running,session_dir,socket_path}]}
//   session stop <name> --json                           -> {ok:true} rc 0, or {error:{code:<stopFail>}} rc 1
//   [--session <name>] pane process-info --pane <id>
//     -> {result:{process_info:{foreground_processes:[{pid}],shell_pid}}} (state: processInfoPids, processInfoShellPid,
//     processInfoFail / processInfoRaw override the whole reply)
//   [--session <name>] terminal session observe <pane> --cols N --rows M
//     prints frames from state (see below), holds open until killed; logs any stdin data to argvLog
//   [--session <name>] terminal session control <pane> --cols N --rows M
//     prints one full frame, then echoes terminal.input/terminal.resize as frames; terminal.release -> terminal.closed
//   socket <path>                                        -> serves ping / session.snapshot / events.subscribe|unsubscribe
//
// State fields: sessions, stopFail ("session_not_found"|"server_not_running"|...), snapshot, events,
//   frames (raw strings written to stdout in observe mode), frameDelayMs, noInitialFrame,
//   bigLine (write a >8 MB unterminated line), exitAfterFrames, argvLog (path; one JSON argv array per line).
import { appendFileSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
let snapshotCount = 0;

// herdr's real subscription types (M0 spike item 6): an unknown type fails the WHOLE
// subscribe, exactly like an unknown pane_id does
const VALID_SUB_TYPES = new Set([
  "workspace.created", "workspace.updated", "workspace.metadata_updated", "workspace.renamed",
  "workspace.moved", "workspace.reordered", "workspace.closed", "workspace.focused",
  "worktree.created", "worktree.opened", "worktree.removed",
  "tab.created", "tab.closed", "tab.focused", "tab.renamed", "tab.moved",
  "pane.created", "pane.closed", "pane.updated", "pane.focused", "pane.moved", "pane.exited",
  "pane.agent_detected", "pane.output_matched", "pane.agent_status_changed", "pane.scroll_changed",
  "layout.updated",
]);

function readState() {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  try {
    return JSON.parse(readFileSync(join(base, "herdr-webui", "fakeherdr-state.json"), "utf8"));
  } catch {
    return {};
  }
}
const state = readState();
const statePath = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr-webui", "fakeherdr-state.json");
function reloadState() {
  // liveSnapshot: tests change the state file mid-run (Object.assign keeps closures reading the same object)
  try { Object.assign(state, JSON.parse(readFileSync(statePath, "utf8"))); } catch { /* keep the old state */ }
}
if (state.pidFile) {
  try { appendFileSync(state.pidFile, process.pid + "\n"); } catch { /* never crash the fake */ }
}

function logArgv(extra) {
  if (!state.argvLog) return;
  try {
    mkdirSync(dirname(state.argvLog), { recursive: true });
    appendFileSync(state.argvLog, JSON.stringify(extra ?? argv) + "\n");
  } catch {
    /* logging must never crash the fake */
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? Number(argv[i + 1]) : undefined;
};
process.on("SIGTERM", () => {
  if (state.ignoreSigterm) return; // test mode: child ignores SIGTERM to exercise the SIGKILL escalation
  // exit marker for tests: proves the bridge killed the child
  try { logArgv(["EXIT", argv.join(" ")]); } catch { /* never crash the fake */ }
  process.exit(0);
});

function defaultSnapshot() {
  return {
    version: "0.9.5", protocol: 22,
    focused_workspace_id: "w1", focused_tab_id: "w1:t1", focused_pane_id: "w1:p1",
    workspaces: [{ workspace_id: "w1", number: 1, label: "main", focused: true, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: "idle" }],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "tab 1", focused: true, pane_count: 1, agent_status: "idle" }],
    panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term_0123456789abcd", cwd: "/home/u/dev", foreground_cwd: "/home/u/dev", focused: true, agent_status: "idle", revision: 1, scroll: { offset_from_bottom: 0, max_offset_from_bottom: 100, viewport_rows: 24 }, terminal_title: "pi", terminal_title_stripped: "pi" }],
    agents: [],
    layouts: [{ workspace_id: "w1", tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", area: { x: 0, y: 0, width: 80, height: 24 }, panes: [{ pane_id: "w1:p1", focused: true, rect: { x: 0, y: 0, width: 80, height: 24 } }], splits: [] }],
  };
}

// --- CLI: session list / session stop / session delete --------------------------------------
if (argv[0] === "session" && argv[1] === "list") {
  logArgv();
  if (state.listHangMs) await sleep(state.listHangMs); // test hook: hold the list reply
  if (state.listFail) {
    process.stdout.write(JSON.stringify({ error: { code: state.listFail } }) + "\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ sessions: state.sessions ?? [] }) + "\n");
  process.exit(0);
}
if (argv[0] === "session" && argv[1] === "stop") {
  logArgv();
  if (state.stopFail) {
    process.stderr.write(JSON.stringify({ error: { code: state.stopFail } }) + "\n"); // errors on stderr, like real herdr
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
  process.exit(0);
}
if (argv[0] === "session" && argv[1] === "delete") {
  logArgv();
  if (state.deleteFail) {
    process.stderr.write(JSON.stringify({ error: { code: state.deleteFail } }) + "\n"); // errors on stderr, like real herdr
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
  process.exit(0);
}

// --- fake herdr socket server ------------------------------------------------------------------
if (argv[0] === "socket") {
  const path = argv[1];
  mkdirSync(dirname(path), { recursive: true });
  try { unlinkSync(path); } catch { /* no stale file */ }
  let subConn = null; // the events.subscribe connection: events flow here
  let subTimer = null; // { timer, conn }: a repeating event source for the current subscription
  const stopTimer = (c) => {
    if (subTimer && subTimer.conn === c) {
      clearInterval(subTimer.timer);
      subTimer = null;
    }
  };
  const server = createServer((conn) => {
    conn.on("error", () => {}); // a client reset must never crash the server
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        let delayedReply = false; // this request's reply is deferred: do not end the connection now
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === undefined) continue;
        // capture the live state BEFORE the log line: a test that waits for the line (the read
        // is "in flight") then edits the state file must not change what this reply carries
        if (m.method === "session.snapshot" && state.liveSnapshot) reloadState();
        if (state.reqLog) {
          try { appendFileSync(state.reqLog, JSON.stringify({ method: m.method, t: state.reqLogTimes ? Date.now() : undefined }) + "\n"); } catch { /* never crash the fake */ }
        }
        const reply = (result) => conn.write(JSON.stringify({ id: m.id, result }) + "\n");
        if (state.hangMethod === m.method) break; // never answer (test mode)
        if (state.bigLineMethod === m.method) { conn.write("x".repeat(9 * 1024 * 1024)); break; } // unterminated junk
        switch (m.method) {
          case "ping":
            reply({ type: "pong", version: state.pingVersion ?? "0.9.5", protocol: state.pingProtocol ?? 22, capabilities: {} });
            break;
          case "session.snapshot": {
            snapshotCount++;
            if (state.snapshotEvents && snapshotCount === state.snapshotEvents.onRequest) {
              // events belong on the SUBSCRIPTION connection (real herdr pushes no
              // events on a request connection - it closes it after the reply)
              for (let k = 0; k < state.snapshotEvents.count; k++) {
                (subConn ?? conn).write(JSON.stringify({ event: "pane_updated", data: {} }) + "\n");
              }
            }
            const snapReply = state.snapshotRaw !== undefined ? String(state.snapshotRaw) : JSON.stringify({ id: m.id, result: { type: "session_snapshot", snapshot: state.snapshot ?? defaultSnapshot() } });
            if (state.delaySnapshot) {
              // test hook: the reconnect window / the snapshot-vs-subscribe race; ONE-SHOT
              const d = state.delaySnapshot;
              delete state.delaySnapshot;
              delayedReply = true;
              setTimeout(() => { conn.write(snapReply + "\n"); conn.end(); }, d);
            } else conn.write(snapReply + "\n");
            break;
          }
          case "events.subscribe": {
            if (state.liveSnapshot) reloadState(); // a pane may close between snapshot and subscribe
            const subs = Array.isArray(m.params?.subscriptions) ? m.params.subscriptions : [];
            const paneIds = new Set((state.snapshot ?? defaultSnapshot()).panes?.map((p) => p.pane_id) ?? []);
            const bad = subs.find((s) => !s || typeof s.type !== "string" || !VALID_SUB_TYPES.has(s.type)
              || (s.type === "pane.agent_status_changed" && (typeof s.pane_id !== "string" || !paneIds.has(s.pane_id))));
            if (bad) {
              const code = bad.pane_id !== undefined ? "pane_not_found" : "bad_subscription";
              if (state.reqLog) { try { appendFileSync(state.reqLog, JSON.stringify({ method: m.method, error: code }) + "\n"); } catch { /* never crash the fake */ } }
              conn.write(JSON.stringify({ id: m.id, error: { code, message: "no" } }) + "\n");
              conn.end();
              break;
            }
            subConn = conn;
            reply({ type: "subscription_started" });
            if (state.closeSubAfterMs) {
              // test hook, ONE-SHOT: close THIS subscription connection after N ms
              // (a subscription loss while reads are in flight)
              const d = state.closeSubAfterMs;
              delete state.closeSubAfterMs;
              setTimeout(() => { try { conn.end(); } catch { /* already gone */ } }, d);
            }
            if (state.strayReply) conn.write(JSON.stringify({ id: "req_9", result: { type: "late" } }) + "\n");
            setTimeout(() => {
              for (const e of state.events ?? []) conn.write(JSON.stringify(e) + "\n");
            }, 30);
            stopTimer(conn);
            if (state.eventEveryMs) {
              const t = setInterval(() => {
                if (!state.eventEveryMs) return stopTimer(conn);
                if (state.liveSnapshot) reloadState();
                conn.write(JSON.stringify({ event: "pane_updated", data: {} }) + "\n");
              }, state.eventEveryMs);
              subTimer = { timer: t, conn };
            }
            conn.on("close", () => stopTimer(conn));
            break; // subscription connections stay open (events flow)
          }
          case "events.unsubscribe":
            reply({ type: "subscription_stopped" });
            break;  // the connection is ended below (one reply per connection, like real herdr)
          case "pane.read": {
            // pane.read (verified against real 0.9.5): source required, text under result.read.text.
            // Scroll spike: recent-unwrapped + format ansi is the coloured 3000-line variant.
            const paneIds = new Set((state.snapshot ?? defaultSnapshot()).panes?.map((x) => x.pane_id) ?? []);
            const source = m.params?.source;
            const ansi = source === "recent_unwrapped" && m.params?.format === "ansi"; // the real socket variant
            const visible = source === "visible"; // [lc58 N2b] Hub.screen
            const validSource = source === "recent" || ansi || visible;
            if (typeof m.params?.pane_id !== "string" || !paneIds.has(m.params.pane_id) || !validSource) {
              conn.write(JSON.stringify({ id: m.id, error: { code: "invalid_request", message: "no" } }) + "\n");
              break;
            }
            if (state.readLog) {
              try { appendFileSync(state.readLog, JSON.stringify({ pane_id: m.params.pane_id, source, format: m.params?.format, lines: m.params?.lines }) + "\n"); } catch { /* never crash the fake */ }
            }
            reply({
              type: "pane_read",
              read: {
                pane_id: m.params.pane_id,
                source,
                format: ansi ? "ansi" : "text",
                text: (ansi ? (state.paneReadAnsiText ?? state.paneReadText) : visible ? (state.paneReadVisible ?? state.paneReadText ?? "fake history line\n") : state.paneReadText) ?? "fake history line\n",
                revision: 1,
              },
            });
            break;
          }
          case "tab.rename": {
            // tab-rename tests (spike D1: params {tab_id, label}): every request is logged, the answer is scripted
            if (state.tabRenameLog) {
              try { appendFileSync(state.tabRenameLog, JSON.stringify({ tab_id: m.params?.tab_id, label: m.params?.label }) + "\n"); } catch { /* never crash the fake */ }
            }
            const tr = state.tabRenameReply;
            if (tr === "hang") { delayedReply = true; break; } // read, never answered, connection stays open
            if (tr === "close") { conn.end(); break; } // the reply is lost
            if (tr && typeof tr === "object" && typeof tr.error === "string") {
              conn.write(JSON.stringify({ id: m.id, error: { code: tr.error, message: "no" } }) + "\n");
              break;
            }
            reply({ type: "tab_info", tab: { tab_id: m.params?.tab_id, workspace_id: "w1", number: 1, label: m.params?.label, focused: true, pane_count: 1, agent_status: "idle" } });
            break;
          }
          case "agent.prompt": {
            // reply-box tests: every request is logged (one JSON line), the answer is scripted
            if (state.promptLog) {
              try { appendFileSync(state.promptLog, JSON.stringify({ target: m.params?.target, text: m.params?.text }) + "\n"); } catch { /* never crash the fake */ }
            }
            const pr = state.promptReply;
            if (pr === "hang") { delayedReply = true; break; } // the request was read, the reply never comes, the connection stays open
            if (pr === "close") { conn.end(); break; } // the reply is lost: the connection just ends
            if (pr && typeof pr === "object" && typeof pr.error === "string") {
              conn.write(JSON.stringify({ id: m.id, error: { code: pr.error, message: "no" } }) + "\n");
              break;
            }
            reply({ type: "agent_prompted", agent: { agent: "pi", pane_id: m.params?.target, agent_status: "idle" } });
            break;
          }
          default: {
            conn.write(JSON.stringify({ id: m.id, error: { code: state.failCode ?? "nope", message: "no" } }) + "\n");
            if (state.lateReply) conn.write(JSON.stringify({ id: m.id, result: { type: "late" } }) + "\n");
          }
        }
        // real herdr closes the API socket after EVERY response (one request per
        // connection; verified against 0.9.5 by the e2e worker) - only subscription
        // connections stay open so events can flow; a DELAYED snapshot reply ends
        // its own connection when the reply finally goes out
        if (m.method !== "events.subscribe" && !delayedReply) conn.end();
      }
    });
  });
  server.listen(path);
  setInterval(() => {}, 60000); // hold open until killed
} else if (argv[0] === "--session" || argv[0] === "terminal" || argv[0] === "pane") {
  // --- lifecycle CLI: workspace create / agent start -------------------------------------------
  const rest = argv[0] === "--session" ? argv.slice(2) : argv; // drop the --session <name> pair
  if (rest[0] === "pane" && rest[1] === "process-info") {
    logArgv();
    if (state.processInfoFail) {
      process.stderr.write(JSON.stringify({ id: "cli:pane:process_info", error: { code: state.processInfoFail } }) + "\n"); // errors on stderr, like real herdr
      process.exit(1);
    }
    process.stdout.write(JSON.stringify(state.processInfoRaw ?? {
      id: "cli:pane:process_info",
      result: { process_info: {
        foreground_processes: (state.processInfoPids ?? []).map((pid) => ({ pid })),
        shell_pid: state.processInfoShellPid,
      } },
    }) + "\n");
    process.exit(0);
  }
  if (rest[0] === "workspace" && rest[1] === "create") {
    logArgv();
    if (state.workspaceCreateFail) {
      process.stderr.write(JSON.stringify({ error: { code: state.workspaceCreateFail } }) + "\n"); // errors on stderr, like real herdr
      process.exit(1);
    }
    // REAL shape (verified against the binary 0.9.5): {id, result:{type, root_pane:{pane_id,...}, tab:{...}, workspace:{workspace_id,...}}}
    process.stdout.write(JSON.stringify({
      id: "cli:workspace:create",
      result: {
        type: "workspace_created",
        root_pane: { pane_id: state.rootPane ?? "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: "/d", terminal_id: "term_x" },
        tab: { tab_id: "w1:t1", workspace_id: "w1", label: "1", number: 1, pane_count: 1, focused: true, agent_status: "unknown" },
        workspace: { workspace_id: "w1", label: "l", number: 1, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", focused: true, agent_status: "unknown" },
      },
    }) + "\n");
    process.exit(0);
  }
  if (rest[0] === "agent" && rest[1] === "start") {
    logArgv();
    if (state.agentStartFail) {
      process.stderr.write(JSON.stringify({ error: { code: state.agentStartFail } }) + "\n"); // errors on stderr, like real herdr
      process.exit(1);
    }
    if (state.agentStartHangMs) {
      // test mode: never answer; the wrapper's own timeout must kill us
      setTimeout(() => { process.stdout.write(JSON.stringify({ ok: true }) + "\n"); process.exit(0); }, state.agentStartHangMs);
    } else {
      process.stdout.write(JSON.stringify({ ok: true }) + "\n");
      process.exit(0);
    }
  }
  // --- terminal session observe|control ------------------------------------------------------
  if (rest[0] === "terminal" && rest[1] === "session" && (rest[2] === "observe" || rest[2] === "control")) {
    const mode = rest[2];
    logArgv(); // logs the full argv including the --session pair, like the tests assert
    const delay = state.frameDelayMs ?? 20;
    let w = opt("--cols") ?? 80;
    let h = opt("--rows") ?? 24;
    let seq = 1;
    const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
    const sendFrame = (full, text) =>
      send({ type: "terminal.frame", seq: seq++, full, encoding: "ansi", width: w, height: h, bytes: Buffer.from(text, "utf8").toString("base64") });

    if (mode === "observe") {
      // stdio[0] must be 'ignore': if the bridge wires stdin anyway, the tests detect it via argvLog.
      process.stdin.on("data", (d) => logArgv(["STDIN", d.toString("utf8")]));
      (async () => {
        if (!state.noInitialFrame) { await sleep(delay); sendFrame(true, "hello"); }
        for (const piece of state.frames ?? []) { await sleep(delay); process.stdout.write(piece); }
        if (state.bigLine) { await sleep(delay); process.stdout.write("x".repeat(9 * 1024 * 1024)); }
        if (state.exitAfterFrames) process.exit(0);
        setInterval(() => {}, 60000); // hold open until killed
      })();
    } else {
      (async () => {
        if (state.controlRefuseAttach && !argv.includes("--takeover")) { // --takeover replaces the external client
          // an EXTERNAL client is attached (herdr terminal attach / another bridge):
          // plain control is refused with this reason and exits 0 before any frame (spike-m0 §5)
          await sleep(delay);
          send({ type: "terminal.closed", reason: "terminal attach failed: terminal term_x already has an attached client; retry with --takeover" });
          process.exit(0);
        }
        if (!state.noInitialFrame) { await sleep(delay); sendFrame(true, "hello"); }
        if (state.controlIgnoreStdin) return; // test mode: never read stdin (input flood)
        let buf = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            let m;
            try { m = JSON.parse(line); } catch { continue; }
            if (m.type === "terminal.input") sendFrame(false, m.text ?? "");
            else if (m.type === "terminal.resize") { w = m.cols ?? w; h = m.rows ?? h; sendFrame(false, `resize ${w}x${h}`); }
            else if (m.type === "terminal.release") { send({ type: "terminal.closed", reason: "released" }); process.exit(0); }
          }
        });
        process.stdin.on("end", () => process.exit(0));
      })();
    }
  }
}
