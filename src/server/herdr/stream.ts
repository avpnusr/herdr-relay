// herdr terminal stream adapter: one `herdr terminal session observe|control` child per
// (connection, pane). Frames are newline-delimited JSON on stdout (spec: spike results);
// deltas may not be dropped, lines over 8 MB kill the child ("line_too_long").
// Observe is spawned with stdio[0]='ignore' (H3: read-only enforced on the server).
// No scroll: the plan dropped terminal.scroll.
import { spawn, type ChildProcess } from "node:child_process";
import { childEnv } from "./env.ts";
import { clampSize, isPaneId, isSessionName } from "../ids.ts";
import { validReachRoot, type Reach } from "./cli.ts";

const MAX_LINE = 8 * 1024 * 1024;
const CONTAINER_MAX_LINE = 1024 * 1024; // [r1] a container session's frame cap: the hostile server is bounded; hosts keep 8 MiB
const MAX_STDIN_QUEUED = 1_048_576; // input flood: drop (and report) instead of growing memory

export interface TermFrame {
  seq: number;
  full: boolean;
  width: number;
  height: number;
  bytes: string;
}

export interface TermStream {
  onFrame(cb: (f: TermFrame) => void): void;
  onClose(cb: (reason: string) => void): void;
  input(data: string): void;
  resize(cols: number, rows: number): void;
  release(): void;
  kill(): void;
}

export interface StreamOpts {
  bin: string;
  session: string;
  pane: string;
  mode: "observe" | "control";
  takeover?: boolean;
  cols: number;
  rows: number;
  /** [lc35] T5: the per-session reach for a container session (undefined = a host session, byte for byte unchanged). */
  reach?: Reach;
}

export function openStream(opts: StreamOpts): TermStream {
  // last checkpoint before herdr: ids must match herdr's patterns, sizes finite (secrev)
  if (!isSessionName(opts.session) || !isPaneId(opts.pane) ||
    !Number.isFinite(opts.cols) || !Number.isFinite(opts.rows)) throw new Error("bad_request");
  if (opts.reach !== undefined && !validReachRoot(opts.reach.root)) throw new Error("bad_request"); // the TRUSTED dataDir decides, never a per-call value
  const env = childEnv(process.env);
  if (opts.reach !== undefined) env.XDG_CONFIG_HOME = opts.reach.root;
  const cols = clampSize(opts.cols);
  const rows = clampSize(opts.rows);
  const args = [
    "--session", opts.session,
    "terminal", "session", opts.mode, opts.pane,
    "--cols", String(cols), "--rows", String(rows),
  ];
  if (opts.mode === "control" && opts.takeover) args.push("--takeover");
  let child: ChildProcess | undefined;
  try {
    child = spawn(opts.bin, args, {
      env,
      stdio: [opts.mode === "observe" ? "ignore" : "pipe", "pipe", "ignore"], // herdr stderr is never surfaced
    });
  } catch {
    child = undefined; // [af2-edge A1-6] a synchronous spawn throw must become a closed stream, never an uncaught error
  }
  // async EPIPE on a dead child's stdin must never crash the server (secrev Medium)
  child?.stdin?.on("error", () => finish("closed"));

  const frameCbs = new Set<(f: TermFrame) => void>();
  const closeCbs = new Set<(reason: string) => void>();
  let buf = "";
  let closed = false;
  let closeReason: string | null = null;

  const killChild = () => {
    if (child === undefined) return;
    try {
      child.kill();
    } catch {
      /* already dead */
    }
    // a hung child that ignores SIGTERM must not outlive its stream (fix r2:
    // finish() and kill() share this path)
    const t = setTimeout(() => {
      if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 2000);
    t.unref();
  };

  const finish = (reason: string) => {
    if (closed) return;
    closed = true;
    closeReason = reason;
    killChild();
    for (const cb of closeCbs) {
      try {
        cb(reason);
      } catch {
        /* one throwing consumer must not kill the process */
      }
    }
  };

  const handleLine = (line: string) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // ignore malformed lines
    }
    if (typeof m !== "object" || m === null) return;
    if (m.type === "terminal.frame" && typeof m.bytes === "string") {
      const f: TermFrame = {
        seq: Number(m.seq) || 0,
        full: m.full === true,
        width: Number(m.width) || 0,
        height: Number(m.height) || 0,
        bytes: m.bytes,
      };
      for (const cb of frameCbs) {
        try {
          cb(f);
        } catch {
          /* one throwing consumer must not kill the process */
        }
      }
    } else if (m.type === "terminal.closed") {
      finish(typeof m.reason === "string" ? m.reason : "closed");
    }
  };

  if (child === undefined) {
    queueMicrotask(() => finish("error")); // let the caller attach its onClose first
  } else {
    child.stdout?.setEncoding("utf8"); // a multi-byte char split across chunks must not be mangled (M6)
    child.stdout?.on("data", (chunk: string) => {
      if (closed) return;
      buf += chunk;
      for (;;) {
        const idx = buf.indexOf("\n");
        if (idx < 0) break;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleLine(line);
        if (closed) return;
      }
      if (buf.length > (opts.reach !== undefined ? CONTAINER_MAX_LINE : MAX_LINE)) finish("line_too_long");
    });
    child.stdout?.on("error", () => finish("closed"));
    child.on("error", () => finish("error"));
    child.on("close", () => finish(closeReason ?? "closed"));
  }

  const writeLine = (o: object) => {
    if (closed) return;
    const stdin = child?.stdin;
    // M6: over-limit input is dropped, not queued; a child that stops reading stdin ends the stream
    if (!stdin || stdin.writableLength > MAX_STDIN_QUEUED) {
      finish("closed");
      return;
    }
    try {
      stdin.write(JSON.stringify(o) + "\n");
    } catch {
      finish("closed");
    }
  };

  return {
    onFrame(cb) {
      frameCbs.add(cb);
    },
    onClose(cb) {
      closeCbs.add(cb);
    },
    input(data) {
      if (opts.mode !== "control") throw new Error("observe");
      writeLine({ type: "terminal.input", text: data });
    },
    resize(cols, rows) {
      if (opts.mode !== "control") throw new Error("observe");
      writeLine({ type: "terminal.resize", cols: clampSize(cols), rows: clampSize(rows) });
    },
    release() {
      if (opts.mode !== "control") return; // observe holds no controller lease
      writeLine({ type: "terminal.release" });
    },
    kill() {
      killChild();
    },
  };
}
