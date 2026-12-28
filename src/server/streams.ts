// Stream manager: one `herdr terminal session observe|control` child per
// (connection, pane), relayed to the browser. Security rules from the spec:
// - every spawn is gated by hub.paneExists(session, pane, instance) — a stale
//   instance (herdr restart) can never address a pane (H1);
// - single controller lease per pane, the lease id grows with every takeover,
//   input/resize from a stale lease or a non-holder are dropped silently (H3);
// - control is never auto-respawned: it always comes back as observe;
// - per-connection backpressure: when the browser stops reading and the queued
//   bytes pass the high-water mark, only that pane's child is killed, the client
//   gets term.resync, and the child respawns (as observe) once the buffer drains,
//   rate-limited per pane per minute, then the stream is closed as "paused".
import { openStream, type TermStream } from "./herdr/stream.ts";
import type { Hub } from "./hub.ts";
import type { Audit } from "./audit.ts";
import { clampSize, isPaneId, isSessionName } from "./ids.ts";
import { livePtySize, type PtySize } from "./ptysize.ts";
import { createCodeAuditLimiter } from "./lifecycle.ts";
import type { ServerMsg, ErrorCode, SessionTree } from "../shared/protocol.ts";

export interface StreamLimits {
  perConnection: number;
  global: number;
  highWaterBytes: number;
  respawnPerMin: number;
}

export const DEFAULT_STREAM_LIMITS: StreamLimits = {
  perConnection: 4,
  global: 16,
  highWaterBytes: 1_048_576,
  respawnPerMin: 6,
}; // the 8 MB stdout line cap lives in herdr/stream.ts (MAX_LINE)

const DRAIN_POLL_MS = 25;
const RESPAWN_WINDOW_MS = 60_000;
const INPUT_CAP_BYTES = 1_048_576; // spec: one paste <= 1 MB, enforced in BYTES
const FALLBACK_SIZE = { cols: 80, rows: 24 };
// Observe is asked generously wide: herdr crops frames to the requested width, so a
// narrower request hides the right edge of a wider pty (task 0 f, proven). 320 columns
// cost ~1.6x wider xterm buffers (~19 MB worst case per terminal, up to 4 live).
const OBSERVE_COLS = 320;

export interface ConnStreams {
  /** true only once the stream is actually registered (valid ids, pane exists, caps ok). */
  open(sid: number, session: string, pane: string, instance: string): boolean;
  control(sid: number, takeover: boolean, fill?: "use" | "idle"): void;
  input(sid: number, lease: number, data: string): void;
  resize(sid: number, lease: number, cols: number, rows: number): void;
  release(sid: number): void;
  close(sid: number): void;
  dispose(): void;
}

export interface StreamManager {
  connection(browserFp: string, send: (m: ServerMsg) => void, bufferedAmount: () => number): ConnStreams;
  closeAll(): void;
}

interface ConnRec {
  fp: string;
  send: (m: ServerMsg) => void;
  bufferedAmount: () => number;
  streams: Map<number, StreamRec>;
  disposed: boolean;
}

interface StreamRec {
  conn: ConnRec;
  sid: number;
  session: string;
  pane: string;
  instance: string;
  term: TermStream | null;
  mode: "observe" | "control";
  waitingDrain: boolean;
  drainTimer: NodeJS.Timeout | null;
  confirmPending?: boolean; // a control child awaits its first frame (term.mode is sent then)
  pendingLease?: number; // the lease to confirm on the first frame
  pendingAudit?: "take_control" | "takeover"; // audited when the first frame confirms it
  pendingSizeSource?: "pty" | "applied" | "estimate" // audited with the pending audit event
  pendingFill?: "use" | "idle"; // this pending lease is only for the size
  sizeLookup?: boolean; // a pty size lookup is in flight: duplicate control starts are ignored
  lookupTakeover?: boolean; // a takeover arrived during the lookup: the in-flight control must spawn with --takeover
  lookupFill?: "use" | "idle"; // a size ask arrived during the lookup; undefined = a Take control ask
  fillWait?: boolean; // this stream lost / was refused the size and waits for term.fit free
  controlSeq?: number; // bumped by release/close: an in-flight control start must not grant control
}

export const FILL_HOLD_MS = 2000;
export function refuses(
  h: { fill?: "use" | "idle"; at: number; confirmed?: boolean } | undefined,
  sameConn: boolean,
  takeover: boolean,
  fill: "use" | "idle" | undefined,
  now: number,
): "control" | "fit" | undefined {
  if (h === undefined) return undefined;
  if (sameConn) return fill !== undefined && h.fill === undefined ? "control" : undefined; // never downgrade our own typing
  if (takeover) return undefined;
  if (h.fill === undefined) return "control"; // somebody pressed Take control: left alone
  if (h.confirmed === false && fill !== undefined) return "fit"; // an unconfirmed size lease is never displaced by another size ask
  if (fill === undefined) return undefined; // Take control beats a size lease
  if (fill === "idle") return "fit";
  return h.fill === "use" && now - h.at < FILL_HOLD_MS ? "fit" : undefined;
}

export function createStreamManager(deps: { bin: string; hub: Hub; audit: Audit; limits?: Partial<StreamLimits>; livePtySize?: (session: string, pane: string) => Promise<PtySize | undefined>; reachOf?: (session: string) => import("./herdr/cli.ts").Reach | undefined; /** [T10] the container sizer: resolves to a promise for a container session, undefined = a host session (livePtySize as today). */ containerSize?: (session: string, pane: string) => Promise<PtySize | undefined> | undefined; /** [lc58 N1] the owner's input log: absent = not tracked. */ onInput?: (session: string, pane: string) => void }): StreamManager {
  const limits = { ...DEFAULT_STREAM_LIMITS, ...(deps.limits ?? {}) };
  const { hub, audit } = deps;
  const internalAudit = createCodeAuditLimiter(audit, () => Date.now()); // [af2-edge-r rev2+3] internal_error: 1/s per source, error name only
  const auditInternal = (e: unknown, source: "stream"): void => {
    internalAudit("internal_error", { name: e instanceof Error ? e.name : "unknown", code: source });
  };
  const hostSize = deps.livePtySize ?? ((session: string, pane: string) => livePtySize(deps.bin, session, pane));
  // [T10] the sizer pick: a container session goes through the container sizer (the
  // NSpid mapping), a host session through livePtySize - NEVER the host variant for a
  // container session (the container pid would hit an unrelated host process)
  const sizeFn = (session: string, pane: string): Promise<PtySize | undefined> => {
    const container = deps.containerSize?.(session, pane);
    if (container !== undefined) return container;
    return hostSize(session, pane);
  };
  const conns = new Set<ConnRec>();
  const controllers = new Map<string, { conn: ConnRec; sid: number; lease: number; fill?: "use" | "idle"; at: number; confirmed: boolean }>(); // keyed by pane; the holder is the connection, NOT the fp (two tabs share fp and sid numbering)
  const leaseCounters = new Map<string, number>();
  const respawnTimes = new Map<string, number[]>();
  const refusedAt = new Map<string, number>(); // pane -> last take_control_refused audit (rate-limited: a busy pane cannot flood the journal)
  const fitAuditTimes = new Map<string, number[]>(); // pane -> fit_resize audit times inside the last second (at most FIVE per second)
  const FIT_AUDIT_PER_SEC = 5;
  const treeUnsubs = new Map<string, () => void>();
  // the size the SERVER last applied through control (spawn or fit_resize), keyed by
  // session+INSTANCE+pane: a restart reuses pane ids for DIFFERENT ptys. It feeds ONLY
  // control respawns and lives only while the lease is held: a stale entry from an
  // earlier control cropped a later, externally widened pty (task 0 f2, proven).
  const appliedSizes = new Map<string, { cols: number; rows: number }>();
  const sizeKey = (st: StreamRec) => `${st.session}\u0000${st.instance}\u0000${st.pane}`;
  let globalCount = 0;

  const paneKey = (s: { session: string; pane: string }) => `${s.session}\u0000${s.pane}`;

  const REFUSED_AUDIT_GAP_MS = 30_000; // at most one refusal line per pane per gap, like the respawn limiter
  const auditRefused = (st: StreamRec, conn: ConnRec) => {
    const key = paneKey(st);
    const now = Date.now();
    if (refusedAt.get(key) !== undefined && now - refusedAt.get(key)! < REFUSED_AUDIT_GAP_MS) return;
    refusedAt.set(key, now);
    audit.log("take_control_refused", { session: st.session, pane: st.pane }, conn.fp);
  };

  const killTerm = (st: StreamRec) => {
    const term = st.term;
    st.term = null; // identity guard: the stale child's close/frame events are dropped
    try {
      term?.kill();
    } catch {
      /* already dead */
    }
  };

  const releaseLeaseIfHeld = (st: StreamRec) => {
    const holder = controllers.get(paneKey(st));
    if (holder && holder.conn === st.conn && holder.sid === st.sid) {
      controllers.delete(paneKey(st));
      appliedSizes.delete(sizeKey(st)); // stale the moment control ends (task 0 f2)
    }
  };

  const removeStream = (st: StreamRec) => {
    if (st.drainTimer) {
      clearInterval(st.drainTimer);
      st.drainTimer = null;
    }
    if (st.conn.streams.get(st.sid) === st) {
      st.conn.streams.delete(st.sid);
      globalCount--;
    }
    releaseLeaseIfHeld(st);
    // M5: prune the per-session and per-pane bookkeeping when the last stream for it
    // goes - no map grows with every pane ever opened. appliedSizes goes with the
    // lease in releaseLeaseIfHeld: the entry may be stale the moment control ends.
    const sessionUsed = [...conns].some((c) => [...c.streams.values()].some((x) => x.session === st.session));
    if (!sessionUsed) {
      treeUnsubs.get(st.session)?.();
      treeUnsubs.delete(st.session);
    }
    const key = paneKey(st);
    const paneUsed = [...conns].some((c) => [...c.streams.values()].some((x) => paneKey(x) === key));
    if (!paneUsed) {
      leaseCounters.delete(key);
      respawnTimes.delete(key);
      refusedAt.delete(key);
      fitAuditTimes.delete(key);
    }
  };

  const freed = (key: string): void => {
    if (controllers.has(key)) return;
    for (const c of conns) {
      if (c.disposed) continue;
      for (const st of c.streams.values()) {
        if (paneKey(st) !== key || st.fillWait !== true) continue;
        st.fillWait = undefined;
        c.send({ t: "term.fit", sid: st.sid, state: "free" });
      }
    }
  };

  // [af2-host P2-1] one failure path for a spawn that throws outside open/control: audit
  // (rate-limited, error name only), drop the child/stream/slot and tell the client
  const failStream = (st: StreamRec, e: unknown): void => {
    auditInternal(e, "stream");
    killTerm(st);
    const key = paneKey(st);
    removeStream(st);
    freed(key);
    st.conn.send({ t: "term.closed", sid: st.sid, reason: "error" });
  };

  const fitElsewhere = (st: StreamRec): void => {
    if (st.conn.disposed || st.conn.streams.get(st.sid) !== st) return;
    st.fillWait = true;
    st.conn.send({ t: "term.fit", sid: st.sid, state: "elsewhere" });
  };

  const spawnSize = (st: StreamRec): { cols: number; rows: number } => {
    // observe NEVER uses appliedSizes (task 0 f2): a stale entry from an earlier
    // control lease cropped a pty that was widened afterwards. Frames are
    // cropped/padded to the request, so always ask generously wide; rows still
    // come from the snapshot (I3). Control sizes come from the caller (pty first).
    return { cols: OBSERVE_COLS, rows: hub.paneSize(st.session, st.pane)?.rows ?? FALLBACK_SIZE.rows };
  };

  const spawnStream = (st: StreamRec, mode: "observe" | "control", takeover: boolean, size?: { cols: number; rows: number }) => {
    killTerm(st); // guard: whatever child is still recorded must die before a new one spawns
    const sz = size ?? spawnSize(st);
    if (mode === "control") appliedSizes.set(sizeKey(st), sz); // the server applies this
    st.mode = mode;
    const reach = deps.reachOf?.(st.session);
    const term = openStream({
      bin: deps.bin, session: st.session, pane: st.pane, mode, takeover,
      cols: sz.cols, rows: sz.rows,
      ...(reach !== undefined ? { reach } : {}), // a container session's reach (m7: cfgRootOf read ONCE)
    });
    st.term = term;
    // identity guard: after killTerm + respawn, a stale child's late close/frame
    // events must never run the natural-death path (demote/remove) on the new stream
    term.onFrame((f) => {
      if (st.term !== term) return;
      onFrame(st, f);
    });
    term.onClose((reason) => {
      if (st.term !== term) return;
      onChildClose(st, reason);
    });
    if (mode === "control") term.onClose(() => { freed(paneKey(st)); });
  };

  const demoteToObserve = (st: StreamRec) => {
    st.confirmPending = false; // a displaced holder must never confirm its observe respawn as control
    st.pendingLease = undefined;
    st.pendingAudit = undefined;
    st.pendingSizeSource = undefined;
    st.pendingFill = undefined;
    releaseLeaseIfHeld(st);
    if (st.mode !== "observe") {
      st.mode = "observe";
      st.conn.send({ t: "term.mode", sid: st.sid, mode: "observe" });
      audit.log("demote", { session: st.session, pane: st.pane }, st.conn.fp);
    }
  };

  const respawnAsObserveIfPaneAlive = (st: StreamRec) => {
    if (st.conn.disposed || st.conn.streams.get(st.sid) !== st || st.waitingDrain) return;
    const cur = hub.instanceOf(st.session);
    if (cur !== st.instance) {
      // never adopt the current instance (H1): the stream ends with a reason the client can show
      removeStream(st);
      st.conn.send({ t: "term.closed", sid: st.sid, reason: "instance" });
      return;
    }
    if (cur && hub.paneExists(st.session, st.pane, cur)) {
      try {
        spawnStream(st, "observe", false);
      } catch (e) {
        failStream(st, e); // [af2-host P2-1] a throw here ends the stream cleanly, never an escaped reject
      }
    } else {
      removeStream(st);
      st.conn.send({ t: "term.closed", sid: st.sid });
    }
  };

  const onFrame = (st: StreamRec, f: { seq: number; full: boolean; width: number; height: number; bytes: string }) => {
    if (st.conn.disposed || st.conn.streams.get(st.sid) !== st) return;
    if (st.confirmPending) {
      // control is only confirmed when herdr actually attaches (the child's first
      // frame); a refusal before it never showed the client "Controlling" (I2)
      st.confirmPending = false;
      const lease = st.pendingLease;
      st.pendingLease = undefined;
      const auditEvent = st.pendingAudit;
      st.pendingAudit = undefined;
      const sizeSource = st.pendingSizeSource;
      st.pendingSizeSource = undefined;
      const pendingFill = st.pendingFill;
      st.pendingFill = undefined;
      const holder = controllers.get(paneKey(st));
      if (lease !== undefined && holder && holder.conn === st.conn && holder.sid === st.sid && holder.lease === lease) holder.confirmed = true;
      if (lease !== undefined) st.conn.send({ t: "term.mode", sid: st.sid, mode: "control", lease, ...(pendingFill !== undefined ? { fill: true as const } : {}) });
      // [lc58] NO onInput here: the web UI's fill view takes the lease by itself (no typing), only accepted input counts
      if (auditEvent !== undefined) audit.log(auditEvent, { session: st.session, pane: st.pane, lease: lease ?? 0, size_source: sizeSource!, ...(pendingFill !== undefined ? { fit: 1 } : {}) }, st.conn.fp); // set with pendingAudit, cleared together
    }
    st.conn.send({ t: "term.frame", sid: st.sid, seq: f.seq, full: f.full, width: f.width, height: f.height, bytes: f.bytes });
    if (!st.waitingDrain && st.conn.bufferedAmount() > limits.highWaterBytes) {
      // slow reader: only this pane's child dies; the client resyncs
      st.waitingDrain = true;
      killTerm(st);
      st.conn.send({ t: "term.resync", sid: st.sid });
      st.drainTimer = setInterval(() => void checkDrain(st), DRAIN_POLL_MS);
    }
  };

  const checkDrain = (st: StreamRec) => {
    if (st.conn.disposed || st.conn.streams.get(st.sid) !== st || !st.waitingDrain) {
      if (st.drainTimer) clearInterval(st.drainTimer);
      st.drainTimer = null;
      return;
    }
    // a drain is satisfied at a quarter of the high-water mark: other panes may
    // legitimately keep the connection buffer above zero forever (M2)
    if (st.conn.bufferedAmount() > limits.highWaterBytes / 4) return;
    if (st.drainTimer) clearInterval(st.drainTimer);
    st.drainTimer = null;
    st.waitingDrain = false;
    const key = paneKey(st);
    const nowMs = Date.now();
    const times = (respawnTimes.get(key) ?? []).filter((t) => nowMs - t < RESPAWN_WINDOW_MS);
    const cur = hub.instanceOf(st.session);
    if (times.length >= limits.respawnPerMin || !cur || !hub.paneExists(st.session, st.pane, cur)) {
      // rate-limited (or pane gone): this pane is done for now
      demoteToObserve(st);
      removeStream(st);
      freed(key); // the lease is gone: tell a waiting device (no child close will come for a slow-reader kill)
      st.conn.send({ t: "term.closed", sid: st.sid, reason: "paused" });
      return;
    }
    if (cur !== st.instance) {
      // herdr restarted during the backpressure wait: never adopt the new instance (H1)
      removeStream(st);
      freed(key);
      st.conn.send({ t: "term.closed", sid: st.sid, reason: "instance" });
      return;
    }
    times.push(nowMs);
    respawnTimes.set(key, times);
    const wasControl = st.mode === "control";
    if (wasControl) demoteToObserve(st); // never auto-respawn control
    try {
      spawnStream(st, "observe", false);
    } catch (e) {
      failStream(st, e); // [af2-edge-r rev2+3] a throw in the drain timer must end the stream cleanly, never escape
      return;
    }
    if (wasControl) freed(key); // the lease was released above; the killed child's close already ran too early
  };

  const onChildClose = (st: StreamRec, reason: string): void => {
    st.term = null;
    if (st.conn.disposed || st.conn.streams.get(st.sid) !== st) return;
    if (st.mode === "control" && st.confirmPending && /attached client/.test(reason)) {
      // herdr refused the attach (an external client holds it): busy with ref, so the
      // client can offer Take over; the stream stays observe and keeps rendering (I2)
      st.confirmPending = false;
      st.pendingLease = undefined;
      st.pendingSizeSource = undefined;
      st.pendingFill = undefined;
      st.pendingAudit = undefined;
      st.fillWait = undefined;
      st.mode = "observe"; // without a demote message: the client never saw control
      releaseLeaseIfHeld(st);
      respawnAsObserveIfPaneAlive(st);
      st.conn.send({ t: "error", code: "busy", ref: String(st.sid) });
      auditRefused(st, st.conn); // rate-limited with the other refusal sites: a spamming client cannot flood the journal
      return;
    }
    if (st.mode === "control") {
      // control never comes back on its own: demote, then continue as observe
      st.confirmPending = false;
      st.pendingLease = undefined;
      st.pendingSizeSource = undefined;
      st.pendingFill = undefined;
      st.fillWait = undefined;
      demoteToObserve(st);
      respawnAsObserveIfPaneAlive(st);
    } else {
      removeStream(st);
      st.conn.send({ t: "term.closed", sid: st.sid, reason });
    }
  };

  const closeInternal = (st: StreamRec, notify: boolean) => {
    const key = paneKey(st);
    const hadChild = st.term !== null;
    st.controlSeq = (st.controlSeq ?? 0) + 1; // an in-flight control start for this stream is cancelled
    if (st.drainTimer) {
      clearInterval(st.drainTimer);
      st.drainTimer = null;
    }
    st.waitingDrain = false;
    killTerm(st);
    removeStream(st);
    if (!hadChild) freed(key); // no child close will run later; tell a waiting device the lease is gone
    if (notify) st.conn.send({ t: "term.closed", sid: st.sid });
  };

  // Hub tree changes: instance changed (herdr restart) or the pane vanished.
  const onTreeChange = (session: string, t: unknown) => {
    if ((t as { disconnected?: true })?.disconnected === true) return; // children die on their own
    // prune the session's applied sizes of OTHER instances: a restart reuses pane ids
    // for different ptys, and the stale sizes would otherwise linger forever
    const treeInst = (t as SessionTree).instance;
    if (typeof treeInst === "string") {
      for (const key of [...appliedSizes.keys()]) {
        const [s, inst] = key.split("\u0000");
        if (s === session && inst !== treeInst) appliedSizes.delete(key);
      }
    }
    const cur = hub.instanceOf(session);
    for (const conn of [...conns]) {
      for (const st of [...conn.streams.values()]) {
        if (st.session !== session || st.waitingDrain) continue;
        if (cur && st.instance === cur && hub.paneExists(session, st.pane, cur)) continue;
        if (st.mode === "control" && cur && hub.paneExists(session, st.pane, cur)) {
          // instance change: demote, then close with a reason the client can show.
          // A control stream must NEVER adopt the new instance (H1): pane ids are
          // restored after a restart, so adoption could land input on another pty.
          demoteToObserve(st);
          killTerm(st);
          closeInternal(st, false);
          st.conn.send({ t: "term.closed", sid: st.sid, reason: "instance" });
        } else {
          closeInternal(st, true); // observe stream or a gone pane: term.closed
        }
      }
    }
  };

  const watchTree = (session: string) => {
    if (!treeUnsubs.has(session)) {
      treeUnsubs.set(session, hub.onTree(session, (t) => onTreeChange(session, t)));
    }
  };

  const findHolderStream = (key: string): StreamRec | undefined => {
    const holder = controllers.get(key);
    if (!holder) return undefined;
    const st = holder.conn.streams.get(holder.sid);
    return st && paneKey(st) === key ? st : undefined;
  };

  const makeConnection = (fp: string, send: (m: ServerMsg) => void, bufferedAmount: () => number): ConnStreams => {
    const conn: ConnRec = { fp, send, bufferedAmount, streams: new Map(), disposed: false };
    conns.add(conn);
    const err = (sid: number, code: ErrorCode): false => {
      send({ t: "error", code, ref: String(sid) });
      return false;
    };

    return {
      open(sid, session, pane, instance) {
        if (conn.disposed) return false;
        const existing = conn.streams.get(sid);
        if (existing) closeInternal(existing, false); // a re-open replaces the stream
        if (!isSessionName(session) || !isPaneId(pane)) return err(sid, "not_found");
        const sum = hub.sessions().find((s) => s.name === session);
        if (sum?.state === "incompatible") return err(sid, "incompatible");
        if (!hub.paneExists(session, pane, instance)) return err(sid, "not_found");
        if (conn.streams.size >= limits.perConnection || globalCount >= limits.global) return err(sid, "limit");
        const st: StreamRec = {
          conn, sid, session, pane, instance, term: null,
          mode: "observe", waitingDrain: false, drainTimer: null,
        };
        conn.streams.set(sid, st);
        globalCount++;
        watchTree(session);
        try {
          spawnStream(st, "observe", false);
        } catch (e) {
          // [af2-edge-r rev2+3] a failed start never leaves a dead stream or a slot behind
          auditInternal(e, "stream");
          killTerm(st);
          const key = paneKey(st);
          removeStream(st);
          freed(key);
          send({ t: "term.closed", sid, reason: "error" });
          return err(sid, "failed");
        }
        return true;
      },

      control(sid, takeover, fill) {
        if (conn.disposed) return;
        const st = conn.streams.get(sid);
        if (!st) return err(sid, "not_found");
        if (st.waitingDrain) return err(sid, "busy"); // a resync is in flight: no orphan control child
        if (st.sizeLookup) {
          if (takeover) {
            st.lookupTakeover = true; // the dedupe must not lose a takeover: the in-flight lookup spawns with it
            st.lookupFill = undefined;
          } else if (st.lookupFill !== undefined) {
            if (fill === undefined) st.lookupFill = undefined; // explicit Take control upgrades a size ask
            else st.lookupFill = fill; // another size ask: use the latest word
          }
          return;
        }
        const key = paneKey(st);
        const holder = controllers.get(key);
        // [lc120-s1fix P2-4] the holder repeating its own size ask only changes its kind/hold:
        // no lookup, no kill, no respawn and no audit line. A dead child (term null) or a
        // waitingDrain (checked above) falls through to the normal path.
        if (
          fill !== undefined && holder !== undefined && holder.conn === conn && holder.sid === sid &&
          holder.fill !== undefined && st.mode === "control" && st.term !== null
        ) {
          holder.fill = fill;
          if (fill === "use") holder.at = Date.now();
          // [lc120-s1fix2 P2-1] a confirmed holder that missed its grant gets the same
          // lease again; an unconfirmed one gets no answer (its first frame will confirm).
          if (holder.confirmed === true) st.conn.send({ t: "term.mode", sid, mode: "control", lease: holder.lease, fill: true });
          return;
        }
        // [lc120-s1fix2 P1] plain Take control on the same stream while its size child is
        // unconfirmed: upgrade the pending lease in place. Respawning without --takeover
        // would be refused by our own dying child; respawning with it could throw out an
        // external client. The running child confirms as real control or is refused busy.
        if (
          fill === undefined && !takeover && holder !== undefined && holder.conn === conn && holder.sid === sid &&
          holder.fill !== undefined && holder.confirmed === false && st.mode === "control" && st.term !== null
        ) {
          delete holder.fill;
          st.pendingFill = undefined;
          return;
        }
        const sameConn = holder !== undefined && holder.conn === conn;
        // [lc120-s1fix P1-2] another stream on the same connection asking for size while the
        // holder lease is unconfirmed must not displace it either; a same-stream repeat is above.
        if (fill !== undefined && sameConn && holder !== undefined && holder.sid !== sid && holder.fill !== undefined && holder.confirmed === false) {
          fitElsewhere(st);
          return;
        }
        const why = refuses(holder, sameConn, takeover, fill, Date.now());
        if (why !== undefined) {
          if (why === "fit") {
            fitElsewhere(st);
          } else {
            if (fill !== undefined) st.fillWait = true; // a size ask waits for the holder to leave
            if (holder !== undefined && holder.conn !== conn) auditRefused(st, conn);
            return err(sid, "busy");
          }
          return;
        }
        // H1: only the instance the browser opened may be controlled, never the current one
        const cur = hub.instanceOf(st.session);
        if (!cur || cur !== st.instance || !hub.paneExists(st.session, st.pane, cur)) return err(sid, "not_found");
        // control must apply the pane's REAL pty size, not an estimate:
        // the lookup is async (one process-info + one stty, never a loop), so EVERY guard
        // above is re-checked after the await below - the connection may be disposed, the
        // stream replaced or closed, the pane gone, or a takeover may have raced.
        st.sizeLookup = true;
        st.lookupFill = fill;
        const seqAtStart = st.controlSeq ?? 0;
        void (async () => {
          try {
            let pty: PtySize | undefined;
            try {
              pty = await sizeFn(st.session, st.pane);
            } catch {
              pty = undefined;
            }
            const take = takeover || st.lookupTakeover === true; // a Take over clicked during the lookup is merged in
            const askedFill = take ? undefined : st.lookupFill;
            st.lookupTakeover = undefined; // consumed before any guard can return, so it never leaks into a later spawn
            st.lookupFill = undefined;
            if (conn.disposed || conn.streams.get(sid) !== st) return; // the await raced a death/replacement
            if ((st.controlSeq ?? 0) !== seqAtStart) return; // a release/close during the await cancels the pending control
            if (st.waitingDrain) return err(sid, "busy");
            const holder2 = controllers.get(key);
            const same2 = holder2 !== undefined && holder2.conn === conn;
            const why2 = refuses(holder2, same2, take, askedFill, Date.now());
            if (why2 !== undefined) {
              if (why2 === "fit") {
                fitElsewhere(st);
              } else {
                if (askedFill !== undefined) st.fillWait = true;
                if (holder2 !== undefined && holder2.conn !== conn) auditRefused(st, conn); // same line as the pre-await refusal, rate-limited with it
                return err(sid, "busy"); // a race refused the ask
              }
              return;
            }
            const cur2 = hub.instanceOf(st.session);
            if (!cur2 || cur2 !== st.instance || !hub.paneExists(st.session, st.pane, cur2)) return err(sid, "not_found");
            // [BUG #10] the applied size (what the SERVER last fitted - spawn or
            // fit_resize, alive exactly while a lease is held) BEATS the pty read on a
            // re-take: the container pty read can lag the fit (the resize races the
            // child the re-take then kills) and the pane would end at the stale size
            // while the page believes its fill. A FIRST take has no entry (the pty read
            // or the estimate, as before).
            const applied = appliedSizes.get(sizeKey(st));
            let size: PtySize | undefined = applied;
            let source: "pty" | "applied" | "estimate" = "applied";
            if (!size) {
              size = pty;
              source = "pty";
              if (!size) {
                size = hub.paneSize(st.session, st.pane) ?? FALLBACK_SIZE;
                source = "estimate";
              }
            }
            const displacedFill = holder2 !== undefined && holder2.fill !== undefined && (holder2.conn !== conn || holder2.sid !== sid);
            const holderUnconfirmed = holder2 !== undefined && holder2.fill !== undefined && holder2.confirmed !== true; // a Take control double tap keeps --takeover
            if (holder2 && (holder2.conn !== conn || holder2.sid !== sid)) {
              const prev = findHolderStream(key);
              if (prev) {
                demoteToObserve(prev);
                if (holder2.fill !== undefined) {
                  prev.fillWait = true;
                  prev.conn.send({ t: "term.fit", sid: prev.sid, state: "elsewhere" });
                }
                killTerm(prev);
                respawnAsObserveIfPaneAlive(prev);
              }
            }
            const lease = (leaseCounters.get(key) ?? 0) + 1;
            leaseCounters.set(key, lease);
            controllers.set(key, { conn, sid, lease, ...(askedFill !== undefined ? { fill: askedFill } : {}), at: Date.now(), confirmed: false });
            // when the previous attached client was the server's own child (this stream
            // was controlling, or the holder is ANY sid of this connection - two views of
            // one pane), the respawn MUST pass --takeover: the SIGTERMed child releases
            // asynchronously and a plain control would be refused (double tap, release
            // then control) (I2, NEW-5). [lc120-s1fix P1-2] never for an unconfirmed
            // previous lease: its child may be about to be refused by an external client,
            // and --takeover would throw that client out without the user asking.
            const ownPrev = st.mode === "control" || (holder2 !== undefined && holder2.conn === conn);
            // [lc120-s1fix2 sec P2-1] a pending own size lease (release before the first
            // frame, then a size ask) is unconfirmed: never pass --takeover for it. A
            // double tap on Take control (no pendingFill) keeps --takeover.
            const ownUnconfirmed = st.confirmPending === true && (askedFill !== undefined || st.pendingFill !== undefined);
            const forceTakeover = take || ((ownPrev || displacedFill) && !holderUnconfirmed && !ownUnconfirmed);
            st.confirmPending = true; // term.mode control is sent on the child's FIRST frame
            st.pendingLease = lease;
            st.pendingAudit = take ? "takeover" : "take_control"; // audited on confirmation
            st.pendingFill = askedFill;
            st.pendingSizeSource = source;
            st.fillWait = undefined;
            spawnStream(st, "control", forceTakeover, size);
          } catch (e) {
            // [af2-edge A1-6] a synchronous throw (e.g. spawn failure) never escapes as an unhandled rejection
            auditInternal(e, "stream"); // [af2-edge-r rev2+3] rate-limited, error name only
            st.confirmPending = false;
            st.pendingLease = undefined;
            st.pendingAudit = undefined;
            st.pendingSizeSource = undefined;
            st.pendingFill = undefined;
            releaseLeaseIfHeld(st);
            if (st.mode === "control") st.mode = "observe";
            const alive = !conn.disposed && conn.streams.get(sid) === st;
            killTerm(st);
            const key = paneKey(st);
            removeStream(st);
            freed(key);
            if (alive) {
              err(sid, "failed");
              send({ t: "term.closed", sid, reason: "error" });
            }
          } finally {
            st.sizeLookup = false; // the slot is free for the next control start
          }
        })();
      },

      input(sid, lease, data) {
        if (conn.disposed) return;
        const st = conn.streams.get(sid);
        if (!st || st.mode !== "control" || !st.term || st.waitingDrain) return;
        const holder = controllers.get(paneKey(st));
        if (!holder || holder.conn !== conn || holder.sid !== sid || holder.lease !== lease) return; // dropped silently
        if (holder.confirmed !== true) return; // [af2-edge A1-5] herdr has not attached yet: never type
        if (holder.fill !== undefined) return; // fail closed: a size lease can never type
        if (Buffer.byteLength(data, "utf8") > INPUT_CAP_BYTES) return; // spec: one paste <= 1 MB
        try { deps.onInput?.(st.session, st.pane); } catch { /* the log must never break the terminal */ }
        try {
          st.term.input(data);
        } catch {
          /* child gone */
        }
      },

      resize(sid, lease, cols, rows) {
        if (conn.disposed) return;
        const st = conn.streams.get(sid);
        if (!st || st.mode !== "control" || !st.term || st.waitingDrain) return;
        const holder = controllers.get(paneKey(st));
        if (!holder || holder.conn !== conn || holder.sid !== sid || holder.lease !== lease) return;
        if (holder.confirmed !== true) return; // [af2-edge A1-5] a lease herdr has not confirmed never resizes
        const c = clampSize(cols);
        const r = clampSize(rows);
        try {
          st.term.resize(c, r);
          appliedSizes.set(sizeKey(st), { cols: c, rows: r }); // the server applied this size
        } catch {
          /* child gone */
        }
        // [af2-edge-r rev1] up to five fit_resize lines per pane per second, every accepted resize inside the budget
        const key = paneKey(st);
        const nowMs = Date.now();
        const times = (fitAuditTimes.get(key) ?? []).filter((t) => nowMs - t < 1000);
        if (times.length < FIT_AUDIT_PER_SEC) {
          times.push(nowMs);
          audit.log("fit_resize", { session: st.session, pane: st.pane, cols: c, rows: r }, conn.fp);
        }
        fitAuditTimes.set(key, times);
      },

      release(sid) {
        if (conn.disposed) return;
        const st = conn.streams.get(sid);
        if (!st) return;
        st.controlSeq = (st.controlSeq ?? 0) + 1; // an in-flight control start is cancelled by the release
        if (st.mode !== "control") return;
        const holder = controllers.get(paneKey(st));
        if (!holder || holder.conn !== conn || holder.sid !== sid) return;
        controllers.delete(paneKey(st));
        appliedSizes.delete(sizeKey(st)); // dropped on release (task 0 f2)
        audit.log("release", { session: st.session, pane: st.pane }, conn.fp);
        try {
          st.term?.release();
        } catch {
          /* child gone; the demote path below runs on its close */
        }
        // the child exits on terminal.release; onChildClose demotes and respawns observe
      },

      close(sid) {
        const st = conn.streams.get(sid);
        if (!st) return;
        closeInternal(st, false);
      },

      dispose() {
        if (conn.disposed) return;
        conn.disposed = true;
        for (const st of [...conn.streams.values()]) closeInternal(st, false);
        conns.delete(conn);
      },
    };
  };

  return {
    connection: makeConnection,
    closeAll() {
      for (const conn of [...conns]) {
        conn.disposed = true;
        for (const st of [...conn.streams.values()]) closeInternal(st, false);
        conns.delete(conn);
      }
    },
  };
}
