// [lc90-t5b] The server's client for the model-switch unix socket of one running pi.
// The agent's answers are hostile: every line is bounded, parsed with the strict shared
// parser (parseLinkMessage + parseModelList), and the socket and its directory must be
// ours. The server keeps a settled pending switch's connection open until applied/failed;
// closing it makes the extension drop the pending switch (lc90 P2-3).
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { LINK_MESSAGE_MAX, LINK_REQUEST_MAX, parseLinkMessage, type LinkMember, type LinkMessage, type LinkPending, type LinkRef, type LinkRequest, type LinkThinking } from "../shared/modellink.ts";
import { parseModelList, type ModelList } from "../shared/models.ts";
import { markerPending, type ThreadPending } from "../shared/teamfeed.ts";
import type { ModelSwitchCode } from "../shared/protocol.ts";
import type { Hub } from "./hub.ts";

export const LINK_GET_TIMEOUT_MS = 3_000;
export const LINK_SET_TIMEOUT_MS = 10_000;
export const MODEL_PENDING_MAX = 32;

/** Same 3-line derivation as deploy/model-switch/model-switch.ts linkPath (pinned by a test). */
export const linkPath = (dir: string, session: string, pane: string): string =>
  join(dir, `${createHash("sha256").update(`${session}\0${pane}`).digest("hex").slice(0, 16)}.sock`);

export interface ModelWireState {
  readonly link: string;
  readonly session: string | null;
  readonly current: LinkRef | null;
  readonly thinking: LinkThinking;
  readonly busy: boolean;
  readonly tokens: number | null;
  readonly pending?: LinkPending;
  /** [lc94-p5a] the extension's membership report; server-internal, never sent to the browser */
  readonly member?: LinkMember;
  readonly list: ModelList;
}

export interface ModelTarget { session: string; pane: string; instance: string; gen: string }
export interface ModelPendingView { id: string; to: LinkRef; when: "settled"; at: number }
export type ModelGetResult =
  | { ok: true; state: ModelWireState; pending?: ModelPendingView }
  | { ok: false; code: ModelSwitchCode };

export type ModelSetEvent =
  | { kind: "pending"; id: string; to: LinkRef; when: "settled"; at: number }
  | { kind: "applied"; id: string; current: LinkRef; thinking: LinkThinking }
  | { kind: "failed"; id: string; code: ModelSwitchCode; current?: LinkRef | null };

export interface ModelSetInput extends ModelTarget { id: string; from: LinkRef; to: LinkRef; when: "now" | "settled" }

export interface ModelLinkService {
  get(fp: string, t: ModelTarget): Promise<ModelGetResult>;
  /** Resolves when the switch is final (or refused); onEvent gets pending (settled) then the final event. */
  set(input: ModelSetInput, cb: { fp: string; onEvent: (ev: ModelSetEvent) => void }): Promise<void>;
  cancel(input: ModelTarget & { id: string }, fp: string): Promise<ModelSwitchCode>;
  /** [lc94-p5c] cancel whatever settled switch waits on this pane (whatever its id). */
  cancelPane?(session: string, pane: string, fp: string): Promise<ModelSwitchCode>;
  /** The pending settled switch this server holds for a pane (feed's PaneModel.pending). */
  pendingOf(session: string, pane: string): ThreadPending | undefined;
  close(): void;
}

type WireClose = "closed" | "hostile";
interface WireConn {
  send(req: LinkRequest): boolean;
  onLine(cb: (line: string) => void): void;
  onClose(cb: (why: WireClose) => void): void;
  close(): void;
}

function parseWireLine(line: string): LinkMessage<ModelList> | undefined {
  const msg = parseLinkMessage(line, parseModelList);
  if (msg === undefined) return undefined;
  if (msg.t === "state") {
    const extra = msg.dropped ?? 0;
    if (extra === 0) return msg;
    const dropped = (msg.list.dropped ?? 0) + extra;
    return { ...msg, list: Object.freeze({ ...msg.list, dropped }) };
  }
  return msg;
}

function stateOf(msg: Extract<LinkMessage<ModelList>, { t: "state" }>): ModelWireState {
  return {
    link: msg.link, session: msg.session, current: msg.current, thinking: msg.thinking, busy: msg.busy, tokens: msg.tokens,
    ...(msg.pending !== undefined ? { pending: msg.pending } : {}),
    ...(msg.member !== undefined ? { member: msg.member } : {}), list: msg.list,
  };
}

const openWire = (path: string, connectTimeoutMs: number): Promise<{ ok: true; conn: WireConn } | { ok: false; code: "not_loaded" | "failed" }> =>
  new Promise((resolve) => {
    const socket: Socket = createConnection(path);
    let connected = false;
    let settled = false;
    let byCaller = false;
    let closeWhy: WireClose | undefined;
    let lineCb: ((line: string) => void) | undefined;
    let closeCb: ((why: WireClose) => void) | undefined;
    let closeDelivered = false;
    const buffered: string[] = [];
    let buf: import("node:buffer").Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let timer: NodeJS.Timeout | undefined;

    const fireClose = (why: WireClose): void => {
      if (closeWhy !== undefined) return;
      closeWhy = why;
      if (closeCb !== undefined && !closeDelivered) { closeDelivered = true; closeCb(why); }
    };
    const hostile = (): void => {
      if (byCaller) return;
      byCaller = true;
      try { socket.destroy(); } catch { /* already gone */ }
      fireClose("hostile");
    };

    const conn: WireConn = {
      send(req) {
        if (byCaller || closeWhy !== undefined || socket.destroyed) return false;
        const text = `${JSON.stringify(req)}\n`;
        if (Buffer.byteLength(text, "utf8") > LINK_REQUEST_MAX + 1) return false;
        try { socket.write(text); return true; } catch { return false; }
      },
      onLine(cb) {
        lineCb = cb;
        for (const line of buffered.splice(0)) cb(line);
      },
      onClose(cb) {
        closeCb = cb;
        if (closeWhy !== undefined && !closeDelivered) { closeDelivered = true; cb(closeWhy); }
      },
      close() {
        byCaller = true;
        try { socket.destroy(); } catch { /* already gone */ }
      },
    };

    socket.on("connect", () => {
      if (settled) return;
      connected = true;
      settled = true;
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      socket.unref();
      resolve({ ok: true, conn });
    });
    socket.on("data", (chunk: Buffer) => {
      if (byCaller) return;
      buf = buf.length === 0 ? chunk : (Buffer.concat([buf, chunk]) as typeof buf);
      for (;;) {
        const nl = buf.indexOf(10);
        if (nl < 0) {
          if (buf.length > LINK_MESSAGE_MAX) hostile();
          return;
        }
        if (nl > LINK_MESSAGE_MAX) { hostile(); return; }
        const line = buf.toString("utf8", 0, nl);
        buf = buf.subarray(nl + 1);
        if (lineCb !== undefined) lineCb(line);
        else if (buffered.length < 4) buffered.push(line);
        else { hostile(); return; }
        if (byCaller) return;
      }
    });
    const onEnd = (): void => {
      if (byCaller) return;
      if (!connected) {
        if (!settled) {
          settled = true;
          if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
          try { socket.destroy(); } catch { /* already gone */ }
          resolve({ ok: false, code: "not_loaded" });
        }
        return;
      }
      fireClose("closed");
    };
    socket.on("error", onEnd);
    socket.on("close", onEnd);
    timer = setTimeout(() => {
      if (settled || connected) return;
      settled = true;
      byCaller = true;
      try { socket.destroy(); } catch { /* already gone */ }
      resolve({ ok: false, code: "failed" });
    }, connectTimeoutMs);
  });

interface PendingRecord {
  id: string; to: LinkRef; when: "settled"; at: number;
  session: string; pane: string; instance: string; gen: string; link: string; conn: WireConn;
  finalize: (ev: ModelSetEvent) => void;
}

export function createModelLink(o: {
  hub: Pick<Hub, "modelGate" | "agentSessionPath">;
  linkDir: string;
  now: () => number;
  uid?: number;
  getTimeoutMs?: number;
  setTimeoutMs?: number;
}): ModelLinkService {
  const uid = o.uid ?? process.getuid?.() ?? -1;
  const getMs = o.getTimeoutMs ?? LINK_GET_TIMEOUT_MS;
  const setMs = o.setTimeoutMs ?? LINK_SET_TIMEOUT_MS;
  const pendingById = new Map<string, PendingRecord>();
  const pendingByPane = new Map<string, PendingRecord>();
  let pendingSlots = 0;

  const paneKey = (session: string, pane: string): string => `${session}\0${pane}`;
  const idKey = (session: string, pane: string, id: string): string => `${session}\0${pane}\0${id}`;

  const addPending = (rec: PendingRecord): void => {
    pendingById.set(idKey(rec.session, rec.pane, rec.id), rec);
    pendingByPane.set(paneKey(rec.session, rec.pane), rec);
  };
  const removePending = (rec: PendingRecord): void => {
    const ik = idKey(rec.session, rec.pane, rec.id);
    if (pendingById.get(ik) === rec) pendingById.delete(ik);
    const pk = paneKey(rec.session, rec.pane);
    if (pendingByPane.get(pk) === rec) pendingByPane.delete(pk);
  };
  const releaseSlot = (): void => { pendingSlots = Math.max(0, pendingSlots - 1); };

  const checkedPath = (session: string, pane: string): string | undefined => {
    try {
      const d = lstatSync(o.linkDir);
      if (d.isSymbolicLink() || !d.isDirectory() || d.uid !== uid || (d.mode & 0o077) !== 0) return undefined;
      const path = linkPath(o.linkDir, session, pane);
      const s = lstatSync(path);
      if (s.isSymbolicLink() || !s.isSocket() || s.uid !== uid) return undefined;
      return path;
    } catch {
      return undefined;
    }
  };

  const precheck = (session: string, pane: string, instance: string, gen: string): { ok: true; expected: string; path: string } | { ok: false; code: ModelSwitchCode } => {
    const gate = o.hub.modelGate(session, pane, instance, gen);
    if (!gate.ok) return { ok: false, code: gate.code };
    const expected = o.hub.agentSessionPath(session, pane, instance);
    if (expected === undefined) return { ok: false, code: "not_loaded" };
    const path = checkedPath(session, pane);
    if (path === undefined) return { ok: false, code: "not_loaded" };
    return { ok: true, expected, path };
  };

  return {
    async get(_fp, t) {
      const pre = precheck(t.session, t.pane, t.instance, t.gen);
      if (!pre.ok) return { ok: false, code: pre.code };
      const opened = await openWire(pre.path, getMs);
      if (!opened.ok) return { ok: false, code: opened.code };
      const conn = opened.conn;
      return await new Promise<ModelGetResult>((resolve) => {
        let done = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (r: ModelGetResult): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          conn.close();
          resolve(r);
        };
        conn.onLine((line) => {
          if (done) return;
          const msg = parseWireLine(line);
          if (msg === undefined || msg.t !== "state") return finish({ ok: false, code: "failed" });
          const state = stateOf(msg);
          if (state.session === null || state.session !== pre.expected) return finish({ ok: false, code: "not_loaded" });
          const rec = pendingByPane.get(paneKey(t.session, t.pane));
          const pending = rec !== undefined ? { id: rec.id, to: rec.to, when: rec.when, at: rec.at } : undefined;
          finish({ ok: true, state, ...(pending !== undefined ? { pending } : {}) });
        });
        conn.onClose(() => finish({ ok: false, code: "failed" }));
        timer = setTimeout(() => finish({ ok: false, code: "failed" }), getMs);
        if (!conn.send({ t: "get" })) finish({ ok: false, code: "failed" });
      });
    },

    async set(input, cb) {
      await new Promise<void>((resolve) => {
        let done = false;
        let finalized = false;
        let stage: "get" | "set" | "pending" = "get";
        let slotHeld = false;
        let timer: NodeJS.Timeout | undefined;
        let conn: WireConn | undefined;
        let pendingRec: PendingRecord | undefined;

        const clearTimer = (): void => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
        const finalize = (ev: ModelSetEvent): void => {
          if (finalized) return;
          finalized = true;
          clearTimer();
          if (pendingRec !== undefined) { removePending(pendingRec); pendingRec = undefined; }
          if (slotHeld) { slotHeld = false; releaseSlot(); }
          conn?.close();
          cb.onEvent(ev);
          if (!done) { done = true; resolve(); }
        };
        const fail = (code: ModelSwitchCode, current?: LinkRef | null): void =>
          finalize({ kind: "failed", id: input.id, code, ...(current !== undefined ? { current } : {}) });
        const armTimeout = (ms: number): void => {
          clearTimer();
          timer = setTimeout(() => finalize({ kind: "failed", id: input.id, code: "unconfirmed" }), ms);
        };
        const unclear = (): ModelSwitchCode => stage === "get" ? "failed" : "unconfirmed";
        const start = async (): Promise<void> => {
          const pre = precheck(input.session, input.pane, input.instance, input.gen);
          if (!pre.ok) return fail(pre.code);
          if (input.when === "settled") {
            if (pendingSlots >= MODEL_PENDING_MAX) return fail("limit");
            pendingSlots++;
            slotHeld = true;
          }
          if (finalized) return;
          const opened = await openWire(pre.path, getMs);
          if (finalized) { if (opened.ok) opened.conn.close(); return; }
          if (!opened.ok) return fail(opened.code);
          conn = opened.conn;
          conn.onLine((line) => {
            if (finalized) return;
            const msg = parseWireLine(line);
            if (msg === undefined) return fail(unclear());
            if (stage === "get") {
              if (msg.t !== "state") return fail("failed");
              const state = stateOf(msg);
              if (state.session === null || state.session !== pre.expected) return fail("not_loaded"); // nothing sent
              stage = "set";
              if (!conn!.send({ t: "set", id: input.id, link: state.link, from: input.from, to: input.to, when: input.when })) return fail("failed");
              armTimeout(setMs);
              return;
            }
            if (msg.t === "pending") {
              if (input.when !== "settled" || stage !== "set" || msg.id !== input.id) return fail("unconfirmed");
              stage = "pending";
              clearTimer();
              const at = o.now();
              const rec: PendingRecord = {
                id: input.id, to: input.to, when: "settled", at,
                session: input.session, pane: input.pane, instance: input.instance, gen: input.gen, link: "", conn: conn!,
                finalize: (ev) => finalize(ev),
              };
              pendingRec = rec;
              addPending(rec);
              cb.onEvent({ kind: "pending", id: input.id, to: input.to, when: "settled", at });
              return;
            }
            if (msg.t === "applied") {
              if (msg.id !== input.id) return fail("unconfirmed");
              if (msg.current.provider !== input.to.provider || msg.current.model !== input.to.model) return fail("unconfirmed", msg.current);
              return finalize({ kind: "applied", id: msg.id, current: msg.current, thinking: msg.thinking });
            }
            if (msg.t === "failed") {
              if (msg.id !== input.id) return fail("unconfirmed");
              return fail(msg.code, msg.current);
            }
            return fail("unconfirmed");
          });
          conn.onClose(() => fail(stage === "pending" ? "lost" : stage === "set" ? "unconfirmed" : "failed"));
          timer = setTimeout(() => fail("failed"), getMs);
          if (!conn.send({ t: "get" })) fail("failed");
        };
        void start().catch(() => fail(stage === "get" ? "failed" : "unconfirmed"));
      });
    },

    async cancel(input, _fp) {
      const rec = pendingByPane.get(paneKey(input.session, input.pane));
      if (rec === undefined || rec.id !== input.id) return "changed";
      const pre = precheck(input.session, input.pane, input.instance, input.gen);
      if (!pre.ok) return pre.code;
      const opened = await openWire(pre.path, getMs);
      if (!opened.ok) return opened.code;
      const conn = opened.conn;
      return await new Promise<ModelSwitchCode>((resolve) => {
        let done = false;
        let stage: "get" | "cancel" = "get";
        let timer: NodeJS.Timeout | undefined;
        const finish = (code: ModelSwitchCode): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          conn.close();
          resolve(code);
        };
        conn.onLine((line) => {
          if (done) return;
          const msg = parseWireLine(line);
          if (msg === undefined) return finish("failed");
          if (stage === "get") {
            if (msg.t !== "state") return finish("failed");
            const state = stateOf(msg);
            if (state.session === null || state.session !== pre.expected) return finish("not_loaded");
            stage = "cancel";
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => finish("failed"), setMs);
            if (!conn.send({ t: "cancel", id: input.id, link: state.link })) finish("failed");
            return;
          }
          if (msg.t === "failed" && msg.id === input.id) return finish(msg.code);
          return finish("failed");
        });
        conn.onClose(() => finish(stage === "get" ? "failed" : "lost"));
        timer = setTimeout(() => finish("failed"), getMs);
        if (!conn.send({ t: "get" })) finish("failed");
      });
    },

    async cancelPane(session, pane, fp) {
      const rec = pendingByPane.get(paneKey(session, pane));
      if (rec === undefined) return "changed";
      const pre = precheck(session, pane, rec.instance, rec.gen);
      if (!pre.ok) return pre.code;
      const opened = await openWire(pre.path, getMs);
      if (!opened.ok) return opened.code;
      const conn = opened.conn;
      return await new Promise<ModelSwitchCode>((resolve) => {
        let done = false;
        let stage: "get" | "cancel" = "get";
        let timer: NodeJS.Timeout | undefined;
        const finish = (code: ModelSwitchCode): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          conn.close();
          resolve(code);
        };
        conn.onLine((line) => {
          if (done) return;
          const msg = parseWireLine(line);
          if (msg === undefined) return finish("failed");
          if (stage === "get") {
            if (msg.t !== "state") return finish("failed");
            const state = stateOf(msg);
            if (state.session === null || state.session !== pre.expected) return finish("not_loaded");
            stage = "cancel";
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => finish("failed"), setMs);
            if (!conn.send({ t: "cancel", id: rec.id, link: state.link })) finish("failed");
            return;
          }
          if (msg.t === "failed" && msg.id === rec.id) return finish(msg.code);
          return finish("failed");
        });
        conn.onClose(() => finish(stage === "get" ? "failed" : "lost"));
        timer = setTimeout(() => finish("failed"), getMs);
        if (!conn.send({ t: "get" })) finish("failed");
      });
    },

    pendingOf(session, pane) {
      const rec = pendingByPane.get(paneKey(session, pane));
      if (rec === undefined) return undefined;
      return markerPending({ provider: rec.to.provider, model: rec.to.model, at: rec.at });
    },

    close() {
      for (const rec of [...pendingById.values()]) rec.finalize({ kind: "failed", id: rec.id, code: "lost" });
      pendingById.clear();
      pendingByPane.clear();
      pendingSlots = 0;
    },
  };
}
