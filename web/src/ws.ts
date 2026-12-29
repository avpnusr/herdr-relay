// The WebSocket client: auto-reconnect with exponential backoff.
// After every (re)connect it replays ONLY the read subscriptions (`list.sub`, `settings.sub`, `tree.sub`, `work.sub`, `needs.sub`) plus `activity.sub`, `push.sub` and `view` (device state). Terminal messages
// (`term.*`) are never replayed and never queued while offline: control must be taken again by a click
// (spec "Keystrokes must never land in the wrong place"), and input typed while disconnected is dropped.
import type { ClientMsg, ServerMsg } from "../../src/shared/protocol.ts";

export type ConnState = "connecting" | "open" | "closed";

export interface ConnectOpts {
  /** Default: the same origin as the page, `/ws`. */
  url?: string;
  onMsg(m: ServerMsg): void;
  onState(s: ConnState): void;
  /** Asked on every `onopen`: the subscriptions to restore. Anything but the subscriptions, `push.sub` and `view` is ignored. Default: none. */
  replay?: () => ClientMsg[];
  /** Injectable for tests. */
  WebSocketCtor?: typeof WebSocket;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
  random?: () => number;
}

export interface Connection {
  /** True if the message was written to the socket; false if it was dropped (offline). Nothing is queued. */
  send(m: ClientMsg): boolean;
  close(): void;
  /** Immediate manual retry: fresh socket now, replaying the read subscriptions. */
  reconnect(): void;
}

const MIN_BACKOFF = 500;
const MAX_BACKOFF = 15_000;

/** The only messages that survive a reconnect. */
export const isReplayable = (m: ClientMsg): boolean => m.t === "list.sub" || m.t === "tree.sub" || m.t === "settings.sub" || m.t === "usage.sub" || m.t === "activity.sub" || m.t === "push.sub" || m.t === "ideas.sub" || m.t === "work.sub" || m.t === "needs.sub" || m.t === "view"; // ideas.unsub, add, set and drop never are

export function connect(opts: ConnectOpts): Connection {
  const WS = opts.WebSocketCtor ?? WebSocket;
  const timeout = opts.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const ctimeout = opts.clearTimeout ?? ((t: unknown) => clearTimeout(t as Parameters<typeof clearTimeout>[0]));
  const rand = opts.random ?? Math.random;
  const url = opts.url ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

  let ws: InstanceType<typeof WebSocket> | undefined;
  let wsOpen = false;
  let timer: unknown;
  let attempt = 0;
  let stopped = false;

  const schedule = () => {
    if (stopped) return;
    opts.onState("connecting");
    const base = Math.min(MAX_BACKOFF, MIN_BACKOFF * 2 ** attempt++);
    const delay = base * (0.5 + rand() / 2); // jitter even at the cap: no lockstep after a server restart
    timer = timeout(() => { timer = undefined; open(); }, delay);
  };
  const open = () => {
    if (stopped) return;
    opts.onState("connecting");
    const sock: InstanceType<typeof WebSocket> = new WS(url);
    ws = sock;
    sock.onopen = () => {
      wsOpen = true;
      attempt = 0;
      opts.onState("open");
      for (const m of opts.replay?.() ?? []) if (isReplayable(m)) sock.send(JSON.stringify(m));
    };
    sock.onmessage = (ev: { data: unknown }) => {
      if (stopped) return;
      let m: unknown;
      try { m = JSON.parse(String((ev as MessageEvent).data)); } catch { return; } // the server sends no garbage, but stay up anyway
      if (typeof m !== "object" || m === null || Array.isArray(m)) return;
      opts.onMsg(m as ServerMsg);
    };
    sock.onclose = () => {
      wsOpen = false;
      if (ws === sock) ws = undefined;
      if (stopped) return;
      opts.onState("closed");
      schedule();
    };
    sock.onerror = () => { /* onclose always follows */ };
  };
  const detach = () => {
    const sock = ws;
    ws = undefined;
    wsOpen = false;
    if (sock !== undefined) {
      sock.onclose = null; // the retry, not the dying socket, owns the next step
      sock.close();
    }
  };
  open();

  return {
    send(m: ClientMsg) {
      if (!wsOpen || ws === undefined) return false; // offline: dropped, the replay of the subscriptions restores the reads
      ws.send(JSON.stringify(m));
      return true;
    },
    close() {
      stopped = true;
      if (timer !== undefined) ctimeout(timer);
      timer = undefined;
      detach();
      opts.onState("closed");
    },
    reconnect() {
      if (stopped) return;
      if (timer !== undefined) ctimeout(timer);
      timer = undefined;
      attempt = 0; // a human pressed the button: give it a fresh start
      detach();
      open();
    },
  };
}
