// Shared WebSocket fault injector for e2e pages. Installs Playwright's page-level routeWebSocket (which replaces the
// context stream guard, so the throwaway-session term.open guard is repeated here) and records every JSON message the
// page sends and receives. It can take the socket down/up, kick it, or drop/hold individual server frame types
// (e.g. "list", "settings", "diag", "tree", "usage") while keeping the rest of the socket alive.
//
// Call installWsFault(page) BEFORE the page's first navigation. `sent` records page messages before any guard or
// onSend refusal, so a test can prove that Home sent no term.open/session.start/per-session work.sub.
import type { Page, WebSocketRoute } from "playwright-core";
import { PREFIX } from "./harness.ts";

const THROWAWAY = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`);

/** Return a replacement frame (object or raw string), false/null to drop, or undefined to forward unchanged. */
export type WsRewrite = (msg: Record<string, unknown>) => Record<string, unknown> | string | false | null | undefined;

export interface WsFaultOptions {
  rewrite?: WsRewrite;
  /** Called for every parsed page message after recording and after the term.open guard; return false to withhold it. */
  onSend?: (msg: Record<string, unknown>) => boolean | void;
}

export interface WsFault {
  /** Every JSON message the page sent, as received from the browser (also the ones blocked or withheld). */
  readonly sent: Record<string, unknown>[];
  /** Every JSON server frame actually delivered to the page (after rewrite, drop and hold filters). */
  readonly received: Record<string, unknown>[];
  /** Session names of term.open messages the throwaway guard dropped. */
  readonly blocked: string[];
  /** Close all live sockets and refuse new ones until up(). */
  down(): Promise<void>;
  /** Allow connections again. */
  up(): void;
  /** Close all live sockets without staying down (the page reconnects). */
  kick(): Promise<void>;
  /** Hold server frames of a type (or all when called without a type) until release() or discard(). */
  hold(types?: string | string[]): void;
  /** Stop holding and deliver all held frames in order. */
  release(): void;
  /** Drop all held frames without delivering them; the hold rules stay in place. */
  discard(): void;
  /** Drop server frames of a type from now on. */
  drop(types: string | string[]): void;
  /** Stop dropping/holding the given types (or all types without an argument). */
  allow(types?: string | string[]): void;
  isDown(): boolean;
  /** Number of frames currently held. */
  heldCount(): number;
}

interface Live { pageWs: WebSocketRoute; serverWs: WebSocketRoute; closed: boolean }
interface Held { live: Live; payload: string; record?: Record<string, unknown>; type?: string }

const parseObject = (m: string | Buffer): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(String(m)) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
};

export async function installWsFault(page: Page, opts: WsFaultOptions = {}): Promise<WsFault> {
  const sent: Record<string, unknown>[] = [];
  const received: Record<string, unknown>[] = [];
  const blocked: string[] = [];
  const live = new Set<Live>();
  let held: Held[] = [];
  let down = false;
  let holdAll = false;
  const holdTypes = new Set<string>();
  const dropTypes = new Set<string>();

  const deliver = (entry: Live, payload: string, record?: Record<string, unknown>) => {
    if (entry.closed) return;
    try {
      entry.pageWs.send(payload);
    } catch {
      return;
    }
    if (record !== undefined) received.push(record);
  };

  const closeLive = async () => {
    const all = [...live];
    live.clear();
    for (const l of all) {
      l.closed = true;
      try { await l.serverWs.close(); } catch { /* already gone */ }
      try { await l.pageWs.close(); } catch { /* already gone */ }
    }
  };

  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    if (down) {
      try { ws.close(); } catch { /* already closed */ }
      return;
    }
    const server = ws.connectToServer();
    const entry: Live = { pageWs: ws, serverWs: server, closed: false };
    live.add(entry);
    ws.onClose(() => {
      entry.closed = true;
      live.delete(entry);
      try { void server.close(); } catch { /* gone */ }
    });
    server.onClose((code, reason) => {
      entry.closed = true;
      live.delete(entry);
      try { void ws.close({ code, reason }); } catch { /* gone */ }
    });

    ws.onMessage((m) => {
      const obj = parseObject(m);
      if (obj === undefined) {
        try { server.send(m); } catch { /* gone */ }
        return;
      }
      sent.push(obj);
      if (obj.t === "term.open" && !THROWAWAY.test(String(obj.session ?? ""))) {
        blocked.push(String(obj.session ?? "undefined"));
        return; // never touch a session that is not this run's throwaway
      }
      if (opts.onSend?.(obj) === false) return;
      try { server.send(String(m)); } catch { /* gone */ }
    });

    server.onMessage((m) => {
      const raw = String(m);
      const obj = parseObject(m);
      if (obj === undefined) {
        try { ws.send(m); } catch { /* gone */ }
        return;
      }
      let payload = raw;
      let record: Record<string, unknown> = obj;
      const rewritten = opts.rewrite?.(obj);
      if (rewritten !== undefined) {
        if (rewritten === false || rewritten === null) return;
        if (typeof rewritten === "string") {
          payload = rewritten;
          record = parseObject(rewritten) ?? obj;
        } else {
          payload = JSON.stringify(rewritten);
          record = rewritten;
        }
      }
      const type = typeof record.t === "string" ? record.t : undefined;
      if (type !== undefined && dropTypes.has(type)) return;
      if (holdAll || (type !== undefined && holdTypes.has(type))) {
        held.push({ live: entry, payload, record, ...(type !== undefined ? { type } : {}) });
        return;
      }
      deliver(entry, payload, record);
    });
  });

  const addTypes = (set: Set<string>, types?: string | string[]) => {
    if (types === undefined) return;
    for (const t of Array.isArray(types) ? types : [types]) if (t !== "") set.add(t);
  };
  const removeTypes = (set: Set<string>, types: string | string[]) => {
    for (const t of Array.isArray(types) ? types : [types]) set.delete(t);
  };

  return {
    sent, received, blocked,
    async down() {
      down = true;
      await closeLive();
    },
    up() { down = false; },
    async kick() { await closeLive(); },
    hold(types) {
      if (types === undefined) holdAll = true;
      else addTypes(holdTypes, types);
    },
    release() {
      holdAll = false;
      holdTypes.clear();
      const q = held;
      held = [];
      for (const h of q) {
        if (h.type !== undefined && dropTypes.has(h.type)) continue;
        deliver(h.live, h.payload, h.record);
      }
    },
    discard() { held = []; },
    drop(types) { addTypes(dropTypes, types); },
    allow(types) {
      if (types === undefined) {
        dropTypes.clear();
        holdTypes.clear();
        holdAll = false;
      } else {
        removeTypes(dropTypes, types);
        removeTypes(holdTypes, types);
      }
    },
    isDown: () => down,
    heldCount: () => held.length,
  };
}
