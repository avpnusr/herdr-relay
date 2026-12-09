// herdr Unix-socket adapter: newline-delimited JSON request/response plus events.
// The path is lstat-checked before connect: must be a socket, owned by the user,
// under the herdr config root (spec: security model "Spawning herdr").
import { connect, type Socket } from "node:net";
import { lstat } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { PROC_ROOT_RE, validReachRoot } from "./cli.ts";
import { resolve as pathResolve } from "node:path";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BUF = 8 * 1024 * 1024; // an unterminated line must not grow memory without limit
const CODE_RE = /^[a-z_]{1,40}$/; // herdr's error code, never arbitrary text

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** The herdr config root, ONE rule for every consumer (socket check, session dir):
 * XDG_CONFIG_HOME when set and absolute, else HOME/.config; "" when neither derives. */
export function herdrConfigRoot(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  if (typeof xdg === "string" && isAbsolute(xdg)) {
    if (PROC_ROOT_RE.test(pathResolve(xdg))) throw new Error("failed"); // [A2+reviews] nothing under /proc, on the RESOLVED path (self/root/task/cwd, //, /./)
    if (/\/r\/[0-9a-f]{8}$/.test(xdg) && !validReachRoot(xdg)) throw new Error("failed"); // [T6-fix m2 + BUG #6] a reach-shaped root (the SHORT <dataDir>/r/<hex> shape) is checked against the TRUSTED dataDir
    return xdg;
  }
  if (!env.HOME) return "";
  return resolve(env.HOME, ".config");
}

/** The lstat trust boundary for herdr sockets: must be a socket, owned by the user, under the config root. */
export async function checkSocketPath(path: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const root = herdrConfigRoot(env);
  if (!root) throw new Error("failed"); // neither XDG_CONFIG_HOME nor HOME: fail closed
  const cfgDir = resolve(root, "herdr");
  const abs = resolve(path);
  if (abs !== cfgDir && !abs.startsWith(cfgDir + sep)) throw new Error("failed");
  let st;
  try {
    st = await lstat(abs);
  } catch {
    throw new Error("failed");
  }
  if (!st.isSocket()) throw new Error("failed");
  const uid = process.getuid?.();
  if (uid === undefined || st.uid !== uid) throw new Error("failed");
}

/**
 * One request over a FRESH connection, closed after the reply. Real herdr (0.9.5,
 * e2e-verified) closes the API socket after every response: one request per
 * connection. Use this for ping and session.snapshot; use HerdrSocket only for a
 * long-lived events.subscribe connection.
 *
 * With `opts.ack`, a failure AFTER the request line was written to the socket rejects
 * `unconfirmed` (it may have reached herdr: never auto-resend); before the write
 * (path check, refused connect, write error) it stays `failed`. Without `opts` the
 * behaviour is byte-for-byte unchanged. A herdr error reply keeps its code in both
 * modes. No Error ever carries the request's params.
 */
export function requestOnce<T = unknown>(path: string, method: string, params?: object, env?: NodeJS.ProcessEnv, opts?: { ack?: boolean; timeoutMs?: number; maxBuf?: number }): Promise<T> {
  const ack = opts?.ack === true;
  const timeoutMs = opts?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxBuf = opts?.maxBuf ?? MAX_BUF; // [T6-fix2 O2] a reach env caps a container's line at 1 MiB (the hub passes it); hosts keep 8 MiB
  return (async () => {
    await checkSocketPath(path, env);
    return await new Promise<T>((resolveReq, rejectReq) => {
      const s = connect(path);
      s.setEncoding("utf8");
      s.setNoDelay(true);
      let buf = "";
      let settled = false;
      let written = false; // the request line reached the kernel: the write callback reported no error
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          s.destroy();
          rejectReq(new Error(ack && written ? "unconfirmed" : "failed"));
        }
      }, timeoutMs);
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        s.destroy();
        fn();
      };
      const lost = (): Error => new Error(ack && written ? "unconfirmed" : "failed");
      s.on("connect", () => s.write(JSON.stringify({ id: "req_1", method, params: params ?? {} }) + "\n", (err) => {
        if (!err && !settled) written = true;
      }));
      s.on("data", (d) => {
        buf += d;
        if (buf.length > maxBuf) return finish(() => rejectReq(lost()));
        const i = buf.indexOf("\n");
        if (i < 0) return;
        let m: any;
        try {
          m = JSON.parse(buf.slice(0, i));
        } catch {
          return finish(() => rejectReq(lost()));
        }
        if (typeof m !== "object" || m === null || m.id === undefined) return finish(() => rejectReq(lost()));
        if (m.error) {
          const c = m.error?.code;
          return finish(() => rejectReq(new Error(typeof c === "string" && CODE_RE.test(c) ? c : "failed")));
        }
        finish(() => resolveReq(m.result as T));
      });
      s.on("error", () => finish(() => rejectReq(lost())));
      s.on("close", () => finish(() => rejectReq(lost())));
    });
  })();
}

export class HerdrSocket {
  private readonly path: string;
  private sock: Socket | null = null;
  private connectPromise: Promise<Socket> | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private eventHandlers = new Set<(e: unknown) => void>();
  private lostHandlers = new Set<() => void>();
  private dead = false;
  private lost = false; // single-shot: after a connection was up and dropped, never reconnect; the caller (hub) rebuilds

  constructor(path: string, env?: NodeJS.ProcessEnv, maxBuf?: number) {
    this.path = path;
    this.env = env;
    this.maxBuf = maxBuf ?? MAX_BUF; // [T6-fix2 O2] a container's events socket: 1 MiB (the hub passes it)
  }

  private env?: NodeJS.ProcessEnv;
  private maxBuf: number;

  private checkPath(): Promise<void> {
    return checkSocketPath(this.path, this.env);
  }

  private ensureConnected(): Promise<Socket> {
    if (this.dead || this.lost) return Promise.reject(new Error("failed"));
    if (this.sock) return Promise.resolve(this.sock);
    if (!this.connectPromise) {
      this.connectPromise = (async () => {
        await this.checkPath();
        return await new Promise<Socket>((resolveSock, rejectSock) => {
          const s = connect(this.path);
          s.setEncoding("utf8");
          s.setNoDelay(true);
          let settled = false;
          s.on("connect", () => {
            settled = true;
            this.sock = s;
            resolveSock(s);
          });
          s.on("data", (d) => this.onData(d.toString()));
          s.on("error", () => {
            // end exactly like 'close': do NOT clear this.sock here; handleClose owns that
            this.handleClose();
            if (!settled) {
              settled = true;
              rejectSock(new Error("failed"));
            }
          });
          s.on("close", () => this.handleClose());
        });
      })();
    }
    return this.connectPromise;
  }

  private onData(d: string): void {
    this.buf += d;
    if (this.buf.length > this.maxBuf) {
      try {
        this.sock?.destroy();
      } catch {
        /* already gone */
      }
      this.handleClose();
      return;
    }
    let idx: number;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // ignore malformed lines
      }
      if (typeof m === "object" && m !== null) this.handleMsg(m);
    }
  }

  private handleMsg(m: any): void {
    if (m.id !== undefined) {
      const p = this.pending.get(String(m.id));
      if (!p) return; // late reply to a timed-out/failed request: dropped, never an event
      this.pending.delete(String(m.id));
      clearTimeout(p.timer);
      if (m.error) {
        const c = m.error?.code;
        p.reject(new Error(typeof c === "string" && CODE_RE.test(c) ? c : "failed"));
      } else {
        p.resolve(m.result);
      }
      return;
    }
    // Event lines have no id: {event, data} (M0 FACT). events_lost means resubscribe + re-read.
    if (m.event === "events_lost" || m.type === "events_lost") {
      for (const cb of this.lostHandlers) {
        try {
          cb();
        } catch {
          /* one throwing consumer must not kill the process */
        }
      }
    }
    for (const cb of this.eventHandlers) {
      try {
        cb(m);
      } catch {
        /* one throwing consumer must not kill the process */
      }
    }
  }

  private handleClose(): void {
    // end like 'close' for every caller: reject pending, fire onLost, reset the
    // cached connect promise so nothing stays silently stale (Review Focus 4)
    const had = this.sock !== null;
    this.sock = null;
    this.connectPromise = null;
    this.lost = true; // single-shot: this instance never reconnects; the hub rebuilds
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("failed"));
    }
    this.pending.clear();
    if (had) {
      for (const cb of this.lostHandlers) {
        try {
          cb();
        } catch {
          /* one throwing consumer must not kill the process */
        }
      }
    }
  }

  async request<T = unknown>(method: string, params?: object): Promise<T> {
    const s = await this.ensureConnected();
    const id = `req_${this.nextId++}`;
    return new Promise<T>((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error("failed"));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolveReq as (v: any) => void, reject: rejectReq, timer });
      s.write(JSON.stringify({ id, method, params: params ?? {} }) + "\n");
    });
  }

  // params: {subscriptions:[{type:'pane.created'},...]} (M0 FACT). Returns an unsubscribe fn.
  // onLost fires EXACTLY ONCE per subscription: the request rejection and the
  // connection close both want to report the loss, and a double call makes the
  // hub's resubscribe logic loop (I4).
  subscribe(subs: object[], onEvent: (e: unknown) => void, onLost: () => void): () => void {
    this.eventHandlers.add(onEvent);
    let fired = false;
    const lost = () => {
      if (fired) return;
      fired = true;
      this.eventHandlers.delete(onEvent);
      this.lostHandlers.delete(lost);
      onLost();
    };
    this.lostHandlers.add(lost);
    void this.request("events.subscribe", { subscriptions: subs }).catch(() => lost());
    return () => {
      // closing the socket IS the unsubscribe: herdr ends any connection after its
      // one reply, so an events.unsubscribe request would just kill the connection.
      // Disarm onLost too: a swapped-out subscription whose events.subscribe request
      // is still pending must not report a loss and tear down the NEW subscription.
      fired = true;
      this.eventHandlers.delete(onEvent);
      this.lostHandlers.delete(lost);
    };
  }

  close(): void {
    this.dead = true;
    try {
      this.sock?.destroy();
    } catch {
      /* already gone */
    }
    this.handleClose();
  }
}
