// Service probe for restore: is a herdr-webui already listening on this machine's loopback (or the configured
// host, if that is one of our own interface addresses)? A plain TCP connect, no data is ever sent.
import net from "node:net";
import os from "node:os";

const WILDCARDS = new Set(["0.0.0.0", "::", ""]);
const LOOPBACK_NAMES = new Set(["127.0.0.1", "::1", "localhost"]);

const defaultConnect = (host: string, port: number, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), ms);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });

const defaultLocalAddrs = (): string[] => {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a?.address) out.push(a.address);
  }
  return out;
};

export async function serviceRunning(o: { port: number; host?: string; timeoutMs?: number; connect?: (host: string, port: number, ms: number) => Promise<boolean>; localAddrs?: () => string[] }): Promise<boolean> {
  const targets: string[] = ["127.0.0.1", "::1"];
  const host = o.host;
  if (host !== undefined && !WILDCARDS.has(host) && !LOOPBACK_NAMES.has(host)) {
    const local = new Set((o.localAddrs ?? defaultLocalAddrs)());
    if (local.has(host)) targets.push(host);
  }
  const connect = o.connect ?? defaultConnect;
  const ms = o.timeoutMs ?? 1000;
  // the timeout is ours, not the connect's: even an injected hung connect must resolve false after ms
  const withTimeout = (p: Promise<boolean>): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      p.then((ok) => { clearTimeout(timer); resolve(ok === true); }, () => { clearTimeout(timer); resolve(false); });
    });
  return new Promise<boolean>((resolve) => {
    let pending = targets.length;
    let done = false;
    const settle = (v: boolean): void => {
      if (done) return;
      done = true;
      resolve(v);
    };
    for (const target of targets) {
      withTimeout(Promise.resolve().then(() => connect(target, o.port, ms)))
        .then((ok) => { if (ok) settle(true); })
        .catch(() => { /* a failing connect is just "not running there" */ })
        .finally(() => { pending--; if (pending === 0) settle(false); });
    }
  });
}
