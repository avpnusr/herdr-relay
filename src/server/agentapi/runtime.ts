// w114e39fb-b8b: one composition of the agent API per Relay process (design 7, 11; A22, A26, A33, A39).
// Everything external is injected: the clock, the host session list, the queue/work stores, WireGuard and the listener.
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { CliSession } from "../herdr/cli.ts";
import { queueDir, readQueue, readRecord, readTeam, queueCliInstalled, OTHER_PROJECT_RECORD, UNUSABLE_RECORD, type Team } from "../queuefile.ts";
import type { WorkStore } from "../workstore.ts";
import type { Assign, QueueBy, QueueEntry } from "../../shared/queue.ts";
import { chainsOf } from "../../shared/work.ts";
import { WORK_ASSIGN_ID_RE } from "../../shared/work.ts";
import { workState } from "../../shared/workstate.ts";
import { REQUEST_ID_RE } from "../../shared/agentapi.ts";
import { carriesToken, type AgentsChangeAnswer, type AgentsChangeReason, type AgentsClientMsg, type AgentsListen, type AgentsPaused, type AgentsResultMsg, type AgentsStateMsg } from "../../shared/agentui.ts";
import { createReleases, type ReleaseDeps } from "./release.ts";
import { createApproval, type AgentApproval, type ApprovalDeps, type RecoveryResult } from "./approval.ts";
import { createAgentStore, readListen, type AgentAuditInput, type AgentCredential, type AgentIntegration, type AgentListen, type AgentSession, type AgentStore, type AgentStoreOptions, type IntegrationsFile, type LastUseEntry, type StoredRequestRecord, type StoreUseResult, type StoreWriteResult, type StoreMaintainResult, type Tombstone, type RequestRecord } from "./store.ts";
import { startAgentListener, type ListenerDeps, type ListenerStart, type WireGuardReader } from "./listener.ts";
import { createOwnerApi, type OwnerApi, type OwnerGrantableSession, type OwnerSwitch, type OwnerSwitchPause, type OwnerSwitchResult } from "./ownerapi.ts";
import { createAgentService, type AgentService, type ServiceResult } from "./service.ts";
import { createRestHandler, type RestDeps } from "./rest.ts";
import { createRemote } from "./remote.ts";
import { createLimits } from "./limits.ts";
import { eligibleNow, endSession, fsStatDir, type Eligibility, type StatDir } from "./identity.ts";
import type { RequestWorkFacts } from "./views.ts";
import type { SessionTree } from "../../shared/protocol.ts";

const defaultUid = (): number => process.getuid?.() ?? 0;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const safeNow = (now: () => number): number => {
  const t = now();
  return Number.isSafeInteger(t) && t >= 0 ? t : 0;
};

export interface RuntimeLogFields { [k: string]: string | number }

export interface RuntimeDeps {
  readonly configDir: string;
  readonly dataDir: string;
  readonly home: string;
  readonly uid?: number;
  readonly gid?: number;
  readonly now?: () => number;
  /** The host's own `herdr session list` result. */
  readonly hostSessions?: () => readonly CliSession[];
  /** Or a bounded async loader (main wires herdr session list); refreshed on start and on an interval. */
  readonly loadHostSessions?: () => Promise<readonly CliSession[]>;
  readonly hostSessionsRefreshMs?: number;
  /** The host's own session tree for eligibility (never the merged hub list). */
  readonly tree: ApprovalDeps["tree"];
  /** Types a queue text or a Stop into a pane (the hub's prompt). */
  readonly prompt: ApprovalDeps["prompt"];
  /** The budget's paused sessions; undefined = unknown, and unknown delivers nothing. */
  readonly pausedSessions: () => Set<string> | undefined;
  /** A member whose model is being changed. */
  readonly paused: (session: string, pane: string) => boolean;
  readonly isContainer: (session: string) => boolean;
  /** The PROJECT folder of the session's team record. herdr's `session_dir` is its own folder, not this one. */
  readonly projectDir: (session: string) => string | undefined;
  /** The members who can be chosen as reviewer. */
  readonly reviewers: (session: AgentSession) => readonly { key: string; name: string; role: string }[] | undefined;
  readonly promptLimiter?: ApprovalDeps["promptLimiter"];
  readonly workAudit?: ApprovalDeps["workAudit"];
  readonly hideSessions?: readonly string[];
  readonly sessions?: () => readonly { readonly name: string; readonly state: string }[];
  readonly work: WorkStore;
  readonly stat?: StatDir;
  readonly proxyHost?: string;
  readonly isWireGuard?: WireGuardReader;
  readonly readListen?: typeof readListen;
  readonly loginFp?: () => string | undefined;
  readonly verifyLoginToken?: (token: string) => boolean | Promise<boolean>;
  /** The work service's answer for one assignment (history, chain, digest, parts); undefined = unreadable. */
  readonly workFacts: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  /** Optional seams for tests; production uses the real dependencies. */
  readonly listenerDeps?: Partial<ListenerDeps>;
  readonly restDeps?: Partial<RestDeps>;
  readonly storeOptions?: Partial<AgentStoreOptions>;
  readonly switchTimeoutMs?: number;
  /** A40: the port Turn on uses when none is saved (tests take a free one; a live Relay may hold 8788). */
  readonly defaultPort?: number;
  /** The work service's records and the blob store: what a release is made from. */
  readonly results: Pick<ReleaseDeps, "assigns" | "lookup" | "workDir">;
  /** A new request waits for the owner (push). Not called for a replayed submit. */
  readonly onPending?: () => void;
  readonly cleanupTimeoutMs?: number;
  readonly log?: (event: string, fields: RuntimeLogFields) => void;
  readonly emit?: (msg: AgentsStateMsg) => void;
  /** Fixed events only for queue/work internals. */
}

export interface RuntimeGate {
  ready(): boolean;
}

export interface AgentRuntime {
  /** One forwarding AgentStore shared by approval, service and owner API (P2-4). */
  readonly store: AgentStore;
  readonly approval: AgentApproval;
  readonly service: AgentService;
  readonly restHandler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
  readonly owner: OwnerApi;
  readonly switch: OwnerSwitch;
  readonly gate: RuntimeGate;
  readonly workFacts: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  readonly extLabel: (requestId: string) => string | undefined;
  readonly grantableSessions: () => readonly OwnerGrantableSession[];
  readonly state: () => AgentsStateMsg;
  /** Was Integrations ever set up? Asked of the file: a failed start loads no store, and that is not "never". */
  readonly configured: () => boolean;
  readonly message: (msg: AgentsClientMsg, login?: string) => Promise<AgentsStateMsg | import("../../shared/agentui.ts").AgentsRequestMsg | AgentsResultMsg>;
  readonly change: (body: unknown, login?: string) => Promise<AgentsChangeAnswer>;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly recover: () => RecoveryResult;
  readonly tick: (session?: string) => RecoveryResult;
  readonly ready: () => boolean;
  readonly off: (login?: string) => Promise<AgentsResultMsg>;
  readonly sessionCreating: (name: string) => void;
  readonly sessionDeleted: (name: string) => void;
  readonly refreshSessions: () => Promise<void>;
  readonly subscribe: (fn: (msg: AgentsStateMsg) => void) => () => void;
  readonly activeListener: () => { readonly port: number; readonly listen: AgentListen; readonly proxy: boolean } | undefined;
}

export const DEFAULT_AGENT_PORT = 8788;
const ZERO_RECOVERY: RecoveryResult = { settled: 0, closed: 0, held: 0, dropped: 0, pending: 0, failed: 0 };

export function proxyFacts(proxyHost: string | undefined, isWireGuard: WireGuardReader): import("../../shared/agentui.ts").AgentsProxy {
  if (typeof proxyHost !== "string" || proxyHost === "") return { usable: false, why: "not_specific" };
  if (proxyHost === "0.0.0.0" || proxyHost === "::" || proxyHost === "::0") return { usable: false, why: "wildcard" };
  if (proxyHost === "127.0.0.1" || proxyHost === "::1" || proxyHost === "localhost" || proxyHost.startsWith("127.")) return { usable: false, why: "loopback" };
  if (!/^[0-9a-fA-F:.]+$/.test(proxyHost) || !proxyHost.includes(".") && !proxyHost.includes(":")) return { usable: false, why: "not_specific" };
  let wg = false;
  try { wg = isWireGuard(proxyHost) === true; } catch { wg = false; }
  if (!wg) return { usable: false, why: "not_wireguard" };
  return { address: proxyHost, usable: true };
}

/** Real WireGuard check from /sys/class/net/<if>/uevent (DEVTYPE=wireguard), no network call. */
export function wireGuardReaderFromSys(env: {
  readonly interfaces?: () => ReturnType<typeof networkInterfaces>;
  readonly readUevent?: (iface: string) => string | undefined;
} = {}): WireGuardReader {
  const ifaces = env.interfaces ?? networkInterfaces;
  const readUevent = env.readUevent ?? ((iface: string): string | undefined => {
    if (!/^[A-Za-z0-9_.:-]{1,32}$/.test(iface)) return undefined;
    try { return readFileSync(`/sys/class/net/${iface}/uevent`, "utf8"); } catch { return undefined; }
  });
  return (address: string): boolean => {
    if (typeof address !== "string" || address === "") return false;
    let map: ReturnType<typeof networkInterfaces>;
    try { map = ifaces(); } catch { return false; }
    if (map === null || typeof map !== "object") return false;
    const wanted = address.toLowerCase();
    for (const [name, list] of Object.entries(map)) {
      for (const info of list ?? []) {
        let a = String(info?.address ?? "").toLowerCase();
        if (a.startsWith("::ffff:")) a = a.slice(7);
        if (a !== wanted) continue;
        const text = readUevent(name);
        if (typeof text !== "string") return false;
        for (const line of text.split("\n")) if (line.trim() === "DEVTYPE=wireguard") return true;
        return false;
      }
    }
    return false;
  };
}

const HEX64_RE = /^[0-9a-f]{64}$/;
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const CONN_RE = /^[a-z][a-z0-9_]{0,31}$/;
const safeEvent = (s: string): boolean => CONN_RE.test(s);
const safeFields = (f: RuntimeLogFields | undefined): RuntimeLogFields => {
  const out: RuntimeLogFields = {};
  if (f === null || typeof f !== "object") return out;
  for (const [k, v] of Object.entries(f)) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(k)) continue;
    if (typeof v === "string" && /^[A-Za-z0-9_.:-]{0,64}$/.test(v)) out[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
};

const listenKey = (l: AgentListen | undefined): string => {
  if (l === undefined) return "";
  const proxies = Array.isArray(l.proxies) ? l.proxies.slice().sort() : [];
  return JSON.stringify([l.port, l.publicName ?? "", proxies]);
};
const listenEq = (a: AgentListen, b: AgentListen): boolean => listenKey(a) === listenKey(b);

export function createAgentRuntime(d: RuntimeDeps): AgentRuntime {
  const uid = d.uid ?? defaultUid();
  const gid = d.gid ?? process.getgid?.() ?? 0;
  const clock = d.now ?? Date.now;
  const log = (event: string, fields?: RuntimeLogFields): void => {
    try { d.log?.(safeEvent(event) ? event : "agent_runtime", safeFields(fields)); } catch { /* log never breaks the runtime */ }
  };
  // the store and the owner surface write their fixed lines through the same filter
  const partsLog = (event: string, fields: Readonly<Record<string, string | number | boolean>>): void => log(event, fields as RuntimeLogFields);
  const stat = d.stat ?? fsStatDir;
  const readListenFn = d.readListen ?? readListen;
  const readFile = (): ReturnType<typeof readListen> => {
    try { return readListenFn(d.configDir, uid); } catch { return { ok: false, reason: "unreadable" }; }
  };
  const isWG: WireGuardReader = d.isWireGuard ?? wireGuardReaderFromSys();
  const loginFpRaw = (): string | undefined => {
    try { const v = d.loginFp?.(); return typeof v === "string" && HEX64_RE.test(v) ? v : undefined; } catch { return undefined; }
  };

  let cur: AgentStore | undefined;
  let active: Extract<ListenerStart, { ok: true }> | undefined;
  let activeListen: AgentListen | undefined;
  let pendingTurnOn: AgentsListen | undefined;
  let pausedReason: AgentsPaused | undefined;
  // "changed outside Relay": shown until the owner saves a change that was made after it was found
  let foreignSeen = 0;
  let foreignCleared = 0;
  const foreignFound = (): void => { foreignSeen++; };
  let generation = 0;
  let started = false;
  let stopped = false;
  let hostTimer: NodeJS.Timeout | undefined;
  let hostRefreshStarted = false;
  let refreshing = false;
  let sentState: string | undefined;
  let recovered = false;
  let loadError: "files" | "write_failed" | undefined;
  const subs = new Set<(msg: AgentsStateMsg) => void>();
  let emit: () => void = () => {};

  const markForeign = (r: StoreWriteResult): StoreWriteResult => {
    if (r.ok && r.foreignChanged) foreignFound();
    return r;
  };
  const missingWrite = (): StoreWriteResult => ({ ok: false, reason: "missing" });
  const missingUse = (): StoreUseResult => ({ ok: false, reason: "missing" });
  const missingMaintain = (): StoreMaintainResult => ({ ok: false, reason: "missing" });

  // P2-4: the ONE store object approval, service and owner API hold; it forwards to the current store.
  const store: AgentStore = {
    // Nothing loaded (the start did not get that far): the file says whether there is something we cannot show.
    offReason: () => {
      if (cur !== undefined) return cur.offReason();
      const f = readFile();
      if (!f.ok) return f.reason;
      return f.value.on ? "unreadable" : "missing";
    },
    unsaved: () => { try { return cur?.unsaved() === true; } catch { return false; } },
    ahead: () => { try { return cur?.ahead() === true; } catch { return false; } },
    switchState: () => {
      try {
        if (cur !== undefined) return cur.switchState();
        const f = readFile();
        return f.ok ? f.value : undefined;
      } catch { return undefined; }
    },
    switchOff: () => { try { return cur === undefined ? missingWrite() : markForeign(cur.switchOff()); } catch { return missingWrite(); } },
    integrations: () => { try { return cur?.integrations(); } catch { return undefined; } },
    initializeIntegrations: (v) => { try { return cur === undefined ? missingWrite() : markForeign(cur.initializeIntegrations(v)); } catch { return missingWrite(); } },
    putIntegrations: (v, c) => { try { return cur === undefined ? missingWrite() : markForeign(cur.putIntegrations(v, c)); } catch { return missingWrite(); } },
    restrictIntegrations: (v, c) => { try { return cur === undefined ? missingWrite() : markForeign(cur.restrictIntegrations(v, c)); } catch { return missingWrite(); } },
    flush: () => { try { return cur === undefined ? missingWrite() : markForeign(cur.flush()); } catch { return missingWrite(); } },
    revokeIntegration: (id, at) => { try { return cur === undefined ? missingWrite() : markForeign(cur.revokeIntegration(id, at)); } catch { return missingWrite(); } },
    deleteIntegration: (id, at) => { try { return cur === undefined ? missingWrite() : markForeign(cur.deleteIntegration(id, at)); } catch { return missingWrite(); } },
    revokeCredential: (id, lookup, at) => { try { return cur === undefined ? missingWrite() : markForeign(cur.revokeCredential(id, lookup, at)); } catch { return missingWrite(); } },
    requests: () => { try { return cur?.requests() ?? []; } catch { return []; } },
    request: (id) => { try { return cur?.request(id); } catch { return undefined; } },
    requestByKey: (integration, sid, key) => { try { return cur?.requestByKey(integration, sid, key); } catch { return undefined; } },
    requestContent: (id) => { try { return cur?.requestContent(id); } catch { return undefined; } },
    credential: (lookup) => { try { return cur?.credential(lookup); } catch { return undefined; } },
    createRequest: (r) => { try { return cur === undefined ? missingWrite() : markForeign(cur.createRequest(r)); } catch { return missingWrite(); } },
    updateRequest: (h) => { try { return cur === undefined ? missingWrite() : markForeign(cur.updateRequest(h)); } catch { return missingWrite(); } },
    removeRequest: (id) => { try { return cur === undefined ? missingWrite() : markForeign(cur.removeRequest(id)); } catch { return missingWrite(); } },
    tombstoneRequest: (id, now) => { try { return cur === undefined ? missingWrite() : markForeign(cur.tombstoneRequest(id, now)); } catch { return missingWrite(); } },
    tombstone: (integration, sid, key, now) => { try { return cur?.tombstone(integration, sid, key, now); } catch { return undefined; } },
    tombstones: (integration) => { try { return cur?.tombstones(integration) ?? []; } catch { return []; } },
    deleteTombstones: (integration) => { try { return cur === undefined ? missingWrite() : markForeign(cur.deleteTombstones(integration)); } catch { return missingWrite(); } },
    maintain: (now) => { try { return cur === undefined ? missingMaintain() : cur.maintain(now); } catch { return missingMaintain(); } },
    appendAudit: (input, now) => { try { return cur === undefined ? missingWrite() : cur.appendAudit(input, now); } catch { return missingWrite(); } },
    readAudit: (now) => { try { return cur?.readAudit(now) ?? []; } catch { return []; } },
    lastUse: () => { try { return cur?.lastUse() ?? []; } catch { return []; } },
    recordUse: (lookup, peer, now) => { try { return cur === undefined ? missingUse() : cur.recordUse(lookup, peer, now); } catch { return missingUse(); } },
  };

  // Host session facts: the host's own list, never the merged hub list.
  let hostList: readonly CliSession[] = [];
  const normalizeCli = (raw: unknown): CliSession[] => {
    const out: CliSession[] = [];
    if (!Array.isArray(raw)) return out;
    for (const x of raw) {
      if (x === null || typeof x !== "object") continue;
      const o = x as Record<string, unknown>;
      if (typeof o.name !== "string" || typeof o.directory !== "string" || typeof o.socket !== "string") continue;
      out.push({
        name: o.name, running: o.running === true, directory: o.directory, socket: o.socket, default: o.default === true,
      });
    }
    return out;
  };
  const listed = (): readonly CliSession[] => {
    if (d.hostSessions !== undefined) {
      try { return d.hostSessions(); } catch { return []; }
    }
    return hostList;
  };
  const refreshSessions = async (): Promise<void> => {
    if (d.loadHostSessions === undefined) {
      if (d.hostSessions !== undefined) { hostList = d.hostSessions(); }
      return;
    }
    if (refreshing) return; // a slow answer must not be overtaken by the next one
    refreshing = true;
    try {
      const raw = await d.loadHostSessions();
      const next = normalizeCli(raw);
      const oldKey = hostList.map((x) => `${x.name}:${x.running}:${x.directory}`).join("|");
      hostList = next;
      const newKey = hostList.map((x) => `${x.name}:${x.running}:${x.directory}`).join("|");
      if (oldKey !== newKey && started) emit();
    } catch { /* keep last known list */ }
    finally { refreshing = false; }
  };
  const stopHostRefresh = (): void => {
    if (hostTimer !== undefined) { clearInterval(hostTimer); hostTimer = undefined; }
    hostRefreshStarted = false;
  };
  const startHostRefresh = (): void => {
    if (hostRefreshStarted) return;
    if (d.loadHostSessions === undefined) {
      if (d.hostSessions !== undefined) { try { hostList = d.hostSessions(); } catch { hostList = []; } }
      return;
    }
    hostRefreshStarted = true;
    void refreshSessions();
    const ms = d.hostSessionsRefreshMs ?? 5000;
    if (ms > 0) {
      hostTimer = setInterval(() => { void refreshSessions(); }, ms);
      hostTimer.unref?.();
    }
  };

  const hostsByName = (): Map<string, CliSession> => {
    const map = new Map<string, CliSession>();
    for (const h of listed()) if (!map.has(h.name)) map.set(h.name, h);
    return map;
  };

  const hidden = (name: string): boolean => {
    const list = d.hideSessions ?? [];
    return list.some((p) => typeof p === "string" && p.length > 0 && name.startsWith(p));
  };
  const projectDirOf = (name: string): string | undefined => {
    try {
      if (!queueCliInstalled(d.home)) return undefined;
      const dir = d.projectDir(name);
      return typeof dir === "string" && dir !== "" ? dir : undefined;
    } catch { return undefined; }
  };
  const readyIn = (name: string, running: boolean, projectDir: string): Eligibility => {
    try {
      return eligibleNow({
        name, running, container: d.isContainer(name), projectDir,
        tree: d.tree(name), home: d.home, hideSessions: d.hideSessions ?? [], uid,
      });
    } catch { return "not_ready"; }
  };
  const eligibleStored = (s: AgentSession): Eligibility => {
    const host = listed().find((h) => h.name === s.name);
    return host === undefined ? "not_ready" : readyIn(s.name, host.running, s.dir);
  };

  const grantableSessions = (): readonly OwnerGrantableSession[] => {
    const out: OwnerGrantableSession[] = [];
    for (const h of listed()) {
      if (!h.running || hidden(h.name) || d.isContainer(h.name)) continue;
      const dir = projectDirOf(h.name);
      if (dir === undefined) continue;
      out.push({ name: h.name, ready: readyIn(h.name, true, dir) === "ready", projectDir: dir, herdrDir: h.directory });
    }
    return out;
  };

  const extLabel = (requestId: string): string | undefined => {
    try {
      if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return undefined;
      const rec = store.request(requestId);
      if (rec === undefined) return undefined;
      const ints = store.integrations();
      const int = ints?.integrations.find((x) => x.id === rec.integration);
      const label = int?.label;
      if (typeof label === "string" && label.length >= 1 && label.length <= 80 && !UNSAFE_RE.test(label) && !carriesToken(label)) return label;
      return "Assistant";
    } catch { return undefined; }
  };

  const workFacts = (session: AgentSession, assignment: string): RequestWorkFacts | undefined => {
    try { return d.workFacts(session, assignment); } catch { return undefined; }
  };

  // Approval (created once, A39/P2-4) and service share the forwarding store. Record and team come from
  // approval's own reading of the STORED project folder.
  const approval: AgentApproval = createApproval({
    store, home: d.home, now: clock, loginFp: () => apiLoginFp(), uid, gid, stat, work: d.work,
    tree: d.tree, prompt: d.prompt, paused: d.paused, pausedSessions: d.pausedSessions, isContainer: d.isContainer,
    ...(d.promptLimiter !== undefined ? { promptLimiter: d.promptLimiter } : {}),
    ...(d.workAudit !== undefined ? { workAudit: d.workAudit } : {}),
    ...(d.sessions !== undefined ? { sessions: d.sessions } : {}),
    listed,
    ready: () => ready(),
    workFacts,
  });

  const releases = createReleases({
    store: () => store, now: clock, loginFp: () => apiLoginFp(), home: d.home, listed, uid, stat,
    work: workFacts, ...d.results,
  });

  let owner!: OwnerApi;
  let service: AgentService;
  let restHandler: ReturnType<typeof createRestHandler>;
  let remote: ReturnType<typeof createRemote>;

  const apiLoginFp = (): string | undefined => {
    if (!ready()) return undefined;
    const fp = loginFpRaw();
    return fp;
  };

  // [w114e39fb-m2] `/mcp` and the sign-in server stand in front of the REST handler; local REST never waits for them.
  const listenerHandler: ListenerDeps["handler"] = (req, res) => (req.url ?? "").startsWith("/api/")
    ? restHandler(req, res)
    : remote.route(req, res).then((taken) => (taken ? undefined : restHandler(req, res)));

  /** Puts the settings in memory on disk, reporting a file changed outside Relay; nothing loaded is nothing to write. */
  const writeMemory = (s: AgentStore): boolean => {
    try { return s.switchState() === undefined || markForeign(s.flush()).ok; } catch { return false; }
  };
  // The listener reads the file before it loads the store, so memory goes there first, under the port lock.
  // Without the lock nothing is written: the start then says why.
  const reassert = async (port: number): Promise<boolean> => {
    if (cur?.switchState() === undefined) return true;
    let close: (() => Promise<void>) | undefined;
    if (active === undefined) {
      const locked = await raceTimeout(bindLock(port), d.cleanupTimeoutMs ?? 2000);
      if (locked.timedOut || locked.value.kind !== "ok") return true;
      close = locked.value.close;
    }
    try { return writeMemory(cur); } finally { await close?.().catch(() => {}); }
  };

  // Listener start helper: bind before loading the store (A26); turnOn loads a new store and drops unsent.
  const startListener = async (
    kind: "normal" | "turnOn" | "replace",
    opts: { turnOn?: AgentsListen; replace?: AgentsListen },
    opGen: number,
  ): Promise<{ readonly ok: true; readonly res: Extract<ListenerStart, { ok: true }> } | { readonly ok: false; readonly res: Extract<ListenerStart, { ok: false }> }> => {
    loadError = undefined;
    let gaveUp = false;
    const loadStore = (): void => {
      // [w114e39fb-b15] the new store reads the disk: memory goes there first, or a file changed outside Relay is loaded
      if (cur !== undefined && !writeMemory(cur)) { loadError = "write_failed"; throw new Error("ahead"); }
      const s = createAgentStore({ configDir: d.configDir, dataDir: d.dataDir, uid, now: clock, log: partsLog, ...d.storeOptions });
      cur = s;
      const off = s.offReason();
      if (off !== undefined && off !== "missing") { loadError = "files"; throw new Error("files"); }
      if (kind === "turnOn" && s.integrations() !== undefined) {
        let u: { failed: number } | undefined;
        try { u = approval.dropUnsent("all"); } catch { u = { failed: 1 }; }
        if (u.failed > 0) { loadError = "write_failed"; throw new Error("write_failed"); }
      }
    };
    const deps: ListenerDeps = {
      configDir: d.configDir, uid, handler: listenerHandler, proxyHost: d.proxyHost, isWireGuard: isWG,
      readListen: readListenFn,
      log: () => log("agent_listener_error"),
      ...(d.listenerDeps ?? {}),
      // a start that was given up must not put its store in place when it gets this far after all
      loadStore: async () => {
        await d.listenerDeps?.loadStore?.();
        if (gaveUp || opGen !== generation) throw new Error("late");
        loadStore();
      },
    };
    let p: Promise<ListenerStart>;
    try {
      p = startAgentListener(deps, {
        ...(opts.turnOn !== undefined ? { turnOn: opts.turnOn } : {}),
        ...(opts.replace !== undefined ? { replace: opts.replace } : {}),
      });
    } catch { p = Promise.resolve({ ok: false, reason: "failed" }); }
    const timeoutMs = d.switchTimeoutMs ?? 2000;
    const timed = await raceTimeout(p, timeoutMs);
    if (timed.timedOut) {
      gaveUp = true;
      p.then((r) => { if (r.ok) void r.close().catch(() => {}); }, () => {});
      return { ok: false, res: { ok: false, reason: "failed" } };
    }
    if (timed.value.ok) {
      if (opGen !== generation) { await timed.value.close().catch(() => {}); return { ok: false, res: { ok: false, reason: "listen_changed" } }; }
      return { ok: true, res: timed.value };
    }
    return { ok: false, res: timed.value };
  };

  const raceTimeout = <T>(p: Promise<T>, ms: number): Promise<{ timedOut: false; value: T } | { timedOut: true }> => {
    if (!(ms > 0)) return p.then((value) => ({ timedOut: false as const, value }), () => ({ timedOut: true as const }));
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve({ timedOut: true });
      }, ms);
      timer.unref?.();
      p.then((value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      }, () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ timedOut: true });
      });
    });
  };

  const failReason = (r: Extract<ListenerStart, { ok: false }> | undefined, loadFail?: "files" | "write_failed"): AgentsChangeReason => {
    if (loadFail !== undefined) return loadFail;
    if (r === undefined) return "failed";
    switch (r.reason) {
      case "port_in_use": return "port_in_use";
      case "proxy_unavailable": return "proxy_refused";
      case "off": return "off";
      case "already_on": return "changed";
      case "listen_changed": return "changed";
      case "unavailable": return r.storeReason === "missing" ? "off" : "files";
      default: return "failed";
    }
  };
  const pauseFor = (reason: AgentsChangeReason): void => {
    if (reason === "port_in_use") pausedReason = "port_in_use";
    else if (reason === "proxy_refused") pausedReason = "proxy_unavailable";
    else if (reason === "files") pausedReason = "files";
    else if (reason === "write_failed") pausedReason = "write_failed";
    else if (reason === "failed") pausedReason = "not_started";
  };

  const afterReady = (): void => {
    if (!ready()) return;
    if (!recovered) {
      recovered = true;
      let r: RecoveryResult | undefined;
      try { r = approval.recover(); } catch { r = undefined; }
      if (r !== undefined && r.failed > 0) {
        pausedReason = "write_failed";
        log("agent_recover_failed", { failed: r.failed });
      }
    }
    if (!ready()) return;
    let t: RecoveryResult | undefined;
    try { t = approval.tick(); } catch { t = undefined; }
    if (t !== undefined && (t.settled || t.closed || t.held || t.dropped || t.pending)) emit();
  };

  // Pushes go out for changes only, also for the ones that come from the work (the tick looks).
  emit = (): void => {
    if (subs.size === 0 && d.emit === undefined) return;
    try {
      const st = owner.state();
      const key = JSON.stringify(st);
      if (key === sentState) return;
      sentState = key;
      for (const fn of subs) { try { fn(st); } catch { /* push never breaks */ } }
      try { d.emit?.(st); } catch { /* push never breaks */ }
    } catch { /* never break a write */ }
  };

  function ready(): boolean {
    try {
      if (stopped || !started) return false;
      if (active === undefined || cur === undefined) return false;
      if (pausedReason !== undefined) return false;
      if (cur.offReason() !== undefined) return false;
      const ints = cur.integrations();
      if (ints === undefined || ints.on !== true) return false;
      const fp = loginFpRaw();
      if (fp === undefined || ints.loginFp !== fp) return false;
      if (activeListen === undefined || !listenEq(activeListen, ints.listen)) return false;
      return true;
    } catch { return false; }
  }

  const bindLock = (port: number): Promise<{ readonly kind: "ok"; readonly close: () => Promise<void> } | { readonly kind: "port_in_use" | "failed" }> => {
    return new Promise((resolve) => {
      const srv = createServer();
      const close = (): Promise<void> => new Promise((res) => { try { srv.close(() => res()); } catch { res(); } });
      let done = false;
      const finish = (kind: "ok" | "port_in_use" | "failed") => {
        if (done) return;
        done = true;
        if (kind === "ok") resolve({ kind, close });
        else { try { srv.close(); } catch { /* ignore */ } resolve({ kind }); }
      };
      srv.once("error", (e: NodeJS.ErrnoException) => finish(e.code === "EADDRINUSE" ? "port_in_use" : "failed"));
      srv.once("listening", () => finish("ok"));
      try { srv.listen({ host: "127.0.0.1", port, exclusive: true }); } catch { finish("failed"); }
    });
  };

  // The store under the port lock (A26/A39), without listening: for a process whose start never got that far.
  // Without the lock nothing is loaded and nothing is written (A2).
  const load = async (port?: number): Promise<"port_in_use" | "files" | undefined> => {
    if (cur !== undefined || stopped) return undefined;
    const first = readFile();
    if (!first.ok && first.reason !== "missing") return "files";
    const at = port ?? (first.ok ? first.value.listen.port : undefined);
    if (at === undefined) return undefined; // never set up and no port chosen: there is nothing to load
    const locked = await raceTimeout(bindLock(at), d.cleanupTimeoutMs ?? 2000);
    if (locked.timedOut || locked.value.kind !== "ok") return "port_in_use";
    try {
      if (cur !== undefined) return undefined;
      const second = readFile();
      cur = createAgentStore({ configDir: d.configDir, dataDir: d.dataDir, uid, now: clock, log: partsLog, ...d.storeOptions });
      if (second.ok && !second.value.on && cur.offReason() === undefined) {
        try {
          const u = approval.dropUnsent("all");
          if (u.failed > 0) log("agent_off_cleanup_failed", { failed: u.failed });
        } catch { log("agent_off_cleanup_failed", { failed: 1 }); }
      }
      return undefined;
    } catch {
      return "files";
    } finally {
      await locked.value.close().catch(() => {});
    }
  };

  const switchObj: OwnerSwitch = {
    load,
    on: async (loginFp: string): Promise<OwnerSwitchResult> => {
      if (typeof loginFp !== "string" || !HEX64_RE.test(loginFp)) return { ok: false, reason: "bad_request" };
      const opGen = ++generation;
      if (cur?.ahead() === true) { pausedReason = "write_failed"; return { ok: false, reason: "write_failed" }; }
      const held = cur?.switchState();
      if (held !== undefined && !(await reassert(held.listen.port))) return { ok: false, reason: "write_failed" };
      const first = readFile();
      let firstListen: AgentsListen;
      if (!first.ok) {
        if (first.reason !== "missing") return { ok: false, reason: "files" };
        // A40: with no listen block saved, Turn on uses port 8788 with no proxies and saves it.
        firstListen = { port: d.defaultPort ?? DEFAULT_AGENT_PORT, proxies: [] };
      } else {
        if (first.value.on) return { ok: false, reason: "changed" };
        firstListen = first.value.listen;
      }
      pendingTurnOn = firstListen;
      const r = await startListener("turnOn", { turnOn: firstListen }, opGen);
      pendingTurnOn = undefined;
      if (!r.ok) return { ok: false, reason: failReason(r.res, loadError) };
      // Second read right before writing `on` (A26): still off and the same listen block.
      const second = readFile();
      let secondListen: AgentsListen | undefined;
      if (second.ok) {
        if (second.value.on) { await r.res.close().catch(() => {}); return { ok: false, reason: "changed" }; }
        secondListen = second.value.listen;
      } else if (second.reason === "missing") {
        secondListen = firstListen;
      } else {
        await r.res.close().catch(() => {});
        return { ok: false, reason: "files" };
      }
      if (!listenEq(secondListen, firstListen)) {
        await r.res.close().catch(() => {});
        return { ok: false, reason: "changed" };
      }
      const s = cur;
      if (s === undefined || (s.offReason() !== undefined && s.offReason() !== "missing")) { await r.res.close().catch(() => {}); return { ok: false, reason: "files" }; }
      // [w114e39fb-m2] remote sign-ins from before must not work again once Integrations is on
      await remote.reread();
      const ended = await remote.endAll();
      if (ended === "write_failed") { await r.res.close().catch(() => {}); return { ok: false, reason: "write_failed" }; }
      const ints = s.integrations();
      let w: StoreWriteResult;
      if (ints === undefined) {
        const init: IntegrationsFile = {
          v: 1, on: true, remote: false, loginFp,
          listen: { port: firstListen.port, proxies: [...firstListen.proxies], ...(firstListen.publicName !== undefined ? { publicName: firstListen.publicName } : {}) },
          sessions: [], integrations: [],
        };
        w = s.initializeIntegrations(init);
      } else {
        const next = clone(ints) as IntegrationsFile;
        next.on = true;
        // a sign-in file that cannot be read cannot be ended: the owner turns remote access on again, which checks it
        if (ended === "files") next.remote = false;
        next.loginFp = loginFp;
        next.listen = { port: firstListen.port, proxies: [...firstListen.proxies], ...(firstListen.publicName !== undefined ? { publicName: firstListen.publicName } : {}) };
        w = s.putIntegrations(next, ints.counter);
      }
      if (!w.ok) {
        await r.res.close().catch(() => {});
        return { ok: false, reason: w.reason === "write_failed" ? "write_failed" : "files" };
      }
      if (w.foreignChanged) foreignFound();
      active = r.res;
      activeListen = r.res.listen;
      pausedReason = undefined;
      startHostRefresh();
      afterReady();
      emit();
      return { ok: true };
    },
    off: async (): Promise<OwnerSwitchResult> => {
      ++generation;
      const a = active;
      active = undefined;
      activeListen = undefined;
      stopHostRefresh();
      if (a !== undefined) { try { await a.close(); } catch { /* already closing */ } }
      if (cur === undefined) return { ok: false, reason: pausedReason === "port_in_use" ? "port_in_use" : "failed" };
      let w: StoreWriteResult;
      try { w = cur.switchOff(); } catch { w = { ok: false, reason: "missing" }; }
      // off in memory, saved or not: the old pause must not block the next Turn on
      if (cur.switchState()?.on === false) pausedReason = undefined;
      if (w.ok && w.foreignChanged) foreignFound();
      if (!w.ok) {
        const reason: AgentsChangeReason = w.reason === "write_failed" ? "write_failed" : w.reason === "missing" ? "off" : "failed";
        return { ok: false, reason };
      }
      pausedReason = undefined;
      // turning on ends them again and refuses if it cannot, so a failure here gives nothing back
      await remote.endAll().catch(() => {});
      emit();
      return { ok: true };
    },
    paused: (): OwnerSwitchPause | AgentsPaused | undefined => {
      let p = pausedReason;
      if (p === undefined && started && !stopped) {
        try {
          const ints = cur?.integrations();
          if (active !== undefined && ints?.on === true) {
            const fp = loginFpRaw();
            if (fp === undefined || ints.loginFp !== fp) p = "login_changed";
          }
        } catch { /* keep unknown */ }
      }
      const out: { paused?: AgentsPaused; notice?: "foreign_change" } = {};
      if (p !== undefined) out.paused = p;
      if (foreignSeen > foreignCleared) out.notice = "foreign_change";
      if (out.paused === undefined && out.notice === undefined) return undefined;
      return out;
    },
    restartListener: async (listen: AgentsListen): Promise<OwnerSwitchResult> => {
      if (listen === null || typeof listen !== "object") return { ok: false, reason: "bad_request" };
      const opGen = ++generation;
      if (cur?.ahead() === true || !(await reassert(listen.port))) {
        // [lc135] also when a listener is left running that no longer matches the file: it serves nobody
        if (!ready()) pausedReason = "write_failed";
        return { ok: false, reason: "write_failed" };
      }
      const old = active;
      const oldListen = activeListen;
      if (old !== undefined && oldListen !== undefined && oldListen.port === listen.port) {
        await old.close().catch(() => {});
        active = undefined;
        activeListen = undefined;
        const r = await startListener("replace", { replace: listen }, opGen);
        if (r.ok) {
          active = r.res;
          activeListen = r.res.listen;
          pausedReason = undefined;
          startHostRefresh();
          afterReady();
          emit();
          return { ok: true };
        }
        const reason = failReason(r.res, loadError);
        // Same port: try to bring the previous listener back before reporting the failure.
        if (oldListen !== undefined && opGen === generation) {
          const back = await startListener("replace", { replace: oldListen }, opGen);
          if (back.ok && opGen === generation) {
            active = back.res;
            activeListen = back.res.listen;
            pausedReason = undefined;
            emit();
            return { ok: false, reason };
          }
        }
        pauseFor(reason);
        return { ok: false, reason };
      }
      const r = await startListener("replace", { replace: listen }, opGen);
      if (!r.ok) {
        const reason = failReason(r.res, loadError);
        if (!ready()) pauseFor(reason);
        emit();
        return { ok: false, reason };
      }
      if (old !== undefined) { try { await old.close(); } catch { /* ignore */ } }
      active = r.res;
      activeListen = r.res.listen;
      pausedReason = undefined;
      startHostRefresh();
      afterReady();
      emit();
      return { ok: true };
    },
  };

  const grantable = (): readonly OwnerGrantableSession[] => grantableSessions();

  service = createAgentService({
    store, now: clock, loginFp: () => apiLoginFp(), home: d.home, uid, stat,
    sessions: () => listed(), eligible: eligibleStored, work: workFacts,
    cancelRunning: approval.cancelRunning, releasable: releases.releasable,
  });
  const baseService = service;
  service = {
    listSessions: (caller, limit, cursor) => baseService.listSessions(caller, limit, cursor),
    submit: async (caller, sid, key, body) => {
      const r = await baseService.submit(caller, sid, key, body);
      if (r.ok) {
        emit();
        if (r.replayed !== true) { try { d.onPending?.(); } catch { /* push never breaks a request */ } }
      }
      return r;
    },
    getRequest: (caller, id) => baseService.getRequest(caller, id), // a read: the tick pushes what it changed
    cancel: async (caller, id) => { const r = await baseService.cancel(caller, id); if (r.ok) emit(); return r; },
    selfRevoke: async (caller) => { const r = await baseService.selfRevoke(caller); if (r.ok) emit(); return r; },
  };

  // [b12] REST and `/mcp` count on the same limits (design 5.5)
  const limits = createLimits();
  remote = createRemote({
    configDir: d.configDir, uid, now: clock, store: () => store, loginFp: () => apiLoginFp(), service, held: () => cur !== undefined,
    verifyLoginToken: d.verifyLoginToken ?? (() => false), download: releases.download, limits, log: (event) => log(event),
  });

  owner = createOwnerApi({
    log: partsLog,
    store: () => store,
    approval, now: clock,
    loginFp: () => loginFpRaw(),
    verifyLoginToken: d.verifyLoginToken ?? (() => false),
    sessions: grantable,
    home: d.home, listed,
    proxy: () => proxyFacts(d.proxyHost, isWG),
    switch: switchObj,
    work: workFacts,
    release: releases.owner, releasable: releases.releasable,
    reviewers: d.reviewers,
    remote,
  });

  restHandler = createRestHandler({
    service, store, now: clock, loginFp: () => apiLoginFp(), download: releases.download, limits, ...(d.restDeps ?? {}),
  });

  const syncRemote = async (): Promise<void> => {
    try { await remote.sync(); } catch { log("agent_remote_failed"); }
  };

  const start = async (): Promise<void> => {
    if (started) return;
    started = true;
    stopped = false;
    const first = readFile();
    if (first.ok && first.value.on) startHostRefresh(); // off: no session list calls
    if (!first.ok) {
      // No listen lock is known (A39): do not load the store, so no clean-up runs without it.
      if (first.reason !== "missing") { pausedReason = "files"; emit(); }
      return;
    }
    if (first.value.on) {
      const opGen = ++generation;
      const r = await startListener("normal", {}, opGen);
      if (!r.ok) {
        const reason = failReason(r.res, loadError);
        pauseFor(reason);
        log("agent_start_failed", { reason });
        // [sec1 P1-2] the port can still be ours: then Turn off and Remove access work without a restart
        if (reason !== "port_in_use") await load();
        emit();
        return;
      }
      if (opGen !== generation) { await r.res.close().catch(() => {}); return; }
      active = r.res;
      activeListen = r.res.listen;
      pausedReason = undefined;
      afterReady();
      await syncRemote();
      emit();
      return;
    }
    // Off: clean up only while holding the listen port lock (A39). Another process holds it: leave
    // the clean-up to it and load nothing.
    if ((await load()) !== undefined) log("agent_off_cleanup_skipped", {});
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    ++generation;
    stopHostRefresh();
    const a = active;
    active = undefined;
    activeListen = undefined;
    if (a !== undefined) { try { await a.close(); } catch { /* closing */ } }
    try { await remote.close(); } catch { /* closing */ }
    if (cur !== undefined) { try { if (cur.unsaved()) cur.flush(); } catch { /* keep unsaved in memory */ } }
  };

  const recover = (): RecoveryResult => {
    if (!ready()) return { ...ZERO_RECOVERY };
    recovered = true;
    try {
      const r = approval.recover();
      if (r.failed > 0) {
        pausedReason = "write_failed";
        log("agent_recover_failed", { failed: r.failed });
      }
      if (r.settled || r.closed || r.held || r.dropped || r.pending) emit();
      return r;
    } catch { return { ...ZERO_RECOVERY }; }
  };

  const runTick = (session?: string): RecoveryResult => {
    if (!ready()) return { ...ZERO_RECOVERY };
    if (!recovered) {
      recovered = true;
      try {
        const r = approval.recover(session);
        if (r.failed > 0) {
          pausedReason = "write_failed";
          log("agent_recover_failed", { failed: r.failed });
        }
      } catch { /* tick below reports */ }
    }
    if (!ready()) return { ...ZERO_RECOVERY };
    try {
      const t = approval.tick(session);
      if (t.failed > 0) log("agent_tick_failed", { failed: t.failed });
      return t;
    } catch { return { ...ZERO_RECOVERY }; }
  };
  // shortcut: while a page is open every tick builds the whole owner state, and each finished row without a release
  // walks the history (releasable); keep the chains per `assigns` array if that shows.
  const tick = (session?: string): RecoveryResult => {
    remote.flush();
    const r = runTick(session);
    emit();
    return r;
  };

  const endsForName = (name: string): void => {
    if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) return;
    try {
      const ints = cur?.integrations();
      if (ints === undefined) return;
      let n = 0;
      const at = safeNow(clock);
      for (const s of ints.sessions) {
        if (s.name !== name || s.endedAt !== null) continue;
        if (endSession(store, s.sid, at)) n++;
      }
      if (n > 0) {
        try { approval.tick(name); } catch { /* next tick */ }
        emit();
      }
    } catch { /* best effort lifecycle hook */ }
  };

  const off = async (login?: string): Promise<AgentsResultMsg> => {
    try {
      const op = randomBytes(8).toString("hex");
      const r = await owner.message({ t: "agents.off", op }, login);
      emit();
      return r as AgentsResultMsg;
    } catch {
      return { t: "agents.result", op: "0000000000000000", ok: false, code: "failed" } as AgentsResultMsg;
    }
  };

  emit = ((orig: () => void) => () => {
    if (owner !== undefined) orig();
  })(emit);

  return {
    store, approval, service, restHandler, owner, switch: switchObj,
    gate: { ready },
    workFacts, extLabel,
    grantableSessions: grantable,
    state: () => owner.state(),
    configured: () => {
      try { if (cur?.integrations() !== undefined) return true; } catch { /* the file decides */ }
      const f = readFile();
      return f.ok || f.reason !== "missing";
    },
    message: async (msg, login) => {
      const mark = foreignSeen;
      const r = await owner.message(msg, login);
      if (msg.t !== "agents.sub" && msg.t !== "agents.request") {
        if (r.t === "agents.result" && r.ok) foreignCleared = mark;
        await syncRemote();
        emit();
      }
      return r;
    },
    change: async (body, login) => {
      const mark = foreignSeen;
      const r = await owner.change(body, login);
      if (r.ok) { foreignCleared = mark; await syncRemote(); emit(); }
      return r;
    },
    start, stop, recover, tick,
    ready,
    off,
    sessionCreating: (name) => { endsForName(name); },
    sessionDeleted: (name) => { endsForName(name); },
    refreshSessions,
    // a new listener has its own picture of the state: the next push goes out whatever was sent last
    subscribe: (fn) => { subs.add(fn); sentState = undefined; return () => { subs.delete(fn); }; },
    activeListener: () => (active === undefined || activeListen === undefined ? undefined : { port: active.port, listen: activeListen, proxy: active.proxy }),
  };
}
